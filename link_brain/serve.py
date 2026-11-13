"""单进程 JSON-lines 问答 worker；stdout 只发协议，空闲十分钟退出。

协议（一行一个 JSON）：
  入 {"id", "question", "history", "model", "source_ids"?}      → 出 start · phase* · delta* · result
     source_ids（第 10 批）：「按剩下的重新回答」——只用这些来源作答，不重新检索；result 带 sources（送进模型的）+ related（候选池其余）
     exclude_ids / pin_ids（R2）：本会话排除 / 保留的来源 id（页面每一问都带上）
  入 {"id", "type": "cancel"}（第 3 批「停止」，CONVENTIONS §6.7） → 正在答的那条：杀掉它起的 claude/codex（不碰读取服务）、
     关掉 HTTP 流，回 result status=cancelled（带已生成的半截）；还在排队的那条：轮到时直接回 cancelled。
"""
import json
import queue
import sys
import threading
import traceback
from . import ask, text_stream
from .errtext import errtext


def _warm():
    """进程一起来就载好向量矩阵、打通 embedding 连接，第一问不再付冷启动。失败无所谓。"""
    try:
        from . import semantic
        semantic._load_matrix(semantic.load_config()['model'])
        semantic.query_vector('收藏')
    except Exception:  # noqa: BLE001 - 预热失败不影响问答
        pass


def _private_stdin():
    """拿一份只给读请求线程用的标准输入，进程的标准输入换成 NUL。

    Windows 上读线程一直挂着一个同步 ReadFile 等下一行；这时别的线程载 DLL（预热 import numpy 等），
    DLL 初始化会去探标准输入（GetFileType），被挂着的读堵住，而它手里攥着加载锁 —— 新线程都起不来，
    cli_call 卡在启动看门狗、提示词送不进命令行模型，直到插件再写一行才松开（第 3 批验收④：
    第一问空等到超时）。复制一份句柄专门读，原来的 0 号指向 NUL（dup2 会同步 SetStdHandle），
    DLL 再探就不会被读堵住。别的平台原样用 sys.stdin。"""
    import os
    if os.name != 'nt':
        return sys.stdin
    try:
        fd = os.dup(sys.stdin.fileno())
        nul = os.open(os.devnull, os.O_RDONLY)
        os.dup2(nul, 0)
        os.close(nul)
    except (OSError, ValueError, AttributeError):
        return sys.stdin
    return open(fd, 'r', encoding='utf-8', errors='replace')  # 协议是 UTF-8（插件也设了 PYTHONIOENCODING）


def run(args):
    stdin = _private_stdin()
    incoming = queue.Queue()
    lock = threading.Lock()
    state = {'id': None, 'cancel': None}
    cancelled = set()

    def read():
        for line in stdin:
            try:
                msg = json.loads(line)
            except ValueError:
                msg = None
            if isinstance(msg, dict) and msg.get('type') == 'cancel':
                with lock:
                    if msg.get('id') is not None and msg.get('id') == state['id']:
                        state['cancel'].set()
                    else:
                        cancelled.add(msg.get('id'))
                continue
            incoming.put(line)
        incoming.put(None)
    threading.Thread(target=read, daemon=True).start()
    threading.Thread(target=_warm, daemon=True).start()

    def emit(value):
        print(json.dumps(value, ensure_ascii=False), flush=True)
    crash_open = True  # 起来时不知道上个进程有没有留下没解决的崩溃
    while True:
        try:
            line = incoming.get(timeout=600)
        except queue.Empty:
            return 0
        if line is None:
            return 0
        request = {}
        try:
            request = json.loads(line)
            request_id = request['id']
            with lock:
                if request_id in cancelled:
                    cancelled.discard(request_id)
                    emit({'id': request_id, 'type': 'result', 'result': {'status': 'cancelled', 'markdown': ''}})
                    continue
                ev = threading.Event()
                state.update(id=request_id, cancel=ev)
            token = text_stream.CANCEL.set(ev)
            try:
                emit({'id': request_id, 'type': 'start'})
                result = ask.answer(request['question'], request.get('history'), request.get('include'),
                                    model=request.get('model') or '',
                                    **({'source_ids': request['source_ids']} if request.get('source_ids') is not None else {}),
                                    **{key: request[key] for key in ('exclude_ids', 'pin_ids', 'expand', 'mode', 'thread_id', 'parent_turn_id', 'avoid') if request.get(key)},
                                    **({'expand': {'turn_id': request['turn_id'], 'ids': request.get('expand_ids')}} if request.get('expand_ids') is not None and not request.get('expand') else {}),
                                    on_delta=lambda text: emit({'id': request_id, 'type': 'delta', 'text': text}),
                                    on_phase=lambda text: emit({'id': request_id, 'type': 'phase', 'text': text}))
            finally:
                text_stream.CANCEL.reset(token)
                with lock:
                    state.update(id=None, cancel=None)
            emit({'id': request_id, 'type': 'result', 'result': result})
            if crash_open:
                # 问答跑通了：之前登记的崩溃标已解决（崩一次后只解决一次，不是每问都读问题记录）
                crash_open = False
                try:
                    from . import problems
                    problems.resolve('ask', None, 'TRANSIENT.STEP_CRASHED')
                except Exception as rexc:  # noqa: BLE001
                    print(f'[serve] 问题记录没解决上：{errtext(rexc)}', file=sys.stderr)
        except Exception as exc:
            # A5：原因写给页面（类型 + 前 200 字），堆栈进 stderr（插件留尾巴）；stdout 仍只发协议行
            traceback.print_exc(file=sys.stderr)
            reason = errtext(exc)[:200]
            crash_open = True
            try:  # 1024：崩溃登记进问题记录（step=ask）；登记失败不影响回给页面
                from . import problems
                problems.report('ask', 'TRANSIENT.STEP_CRASHED', f'问收藏出错：{reason}')
            except Exception as rexc:  # noqa: BLE001
                print(f'[serve] 问题记录没写上：{errtext(rexc)}', file=sys.stderr)
            emit({'id': request.get('id'), 'type': 'result', 'result': {
                'status': 'error', 'error_kind': 'crash', 'error': reason,
                'markdown': '问答出错了：' + reason}})
