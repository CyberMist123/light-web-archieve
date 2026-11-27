"""文本模型调用（问答、主题扩词、归档摘要都走这里）；凭据只读内存，不记录请求或鉴权。

CONVENTIONS §4：`call(instruction, text, cfg, on_delta)` 返回统一形状 R
`{status: ok|failed|skipped, text, code, error, usage, truncated, api_error}`；HTTP 状态翻成故障码。
没配接口 = skipped（SKIPPED.NOT_CONFIGURED），不算失败。模型名、接口地址只认设置，不再从 llm-config.yaml 回落。
"""
import json
import sys
import threading
from contextvars import ContextVar

import httpx

from . import providers

_CLIENT = httpx.Client(timeout=httpx.Timeout(120, connect=15))

# 第 3 批「停止」：调用方（serve.py 的问答 worker）把一个 threading.Event 放进这里；用户点停止 = set()。
# cli_call 到点整棵杀命令行模型（procs.kill_tree，不碰读取服务）；http_call 关掉流。返回 status=cancelled。
CANCEL: ContextVar = ContextVar('lb_text_cancel', default=None)
# 1026 作者：追问（接着聊）时让命令行模型能上网——只在问收藏「追问」里设 True（ask.chat_followup）。打开后：
# claude 放开 WebSearch / WebFetch，codex 加 --search，opencode 放开 websearch / webfetch；Bash / 写文件 / 改文件照旧禁。
# 其余调用（作答、概要、整理……）一律不开：那些提示词里塞着别人帖子的原文，能联网就多了一条被诱导外传的路。
WEB_TOOLS: ContextVar = ContextVar('lb_text_web', default=False)
WEB_TOOL_NAMES = ('WebFetch', 'WebSearch')


def cancelled_result(text=None):
    return providers.result('cancelled', text or None, error='已停止')


# 1001（审计 C-1）：命令行模型吃的是陌生人写的收藏原文和评论，本机 claude / codex 的全局设置又是全权限
# （bypassPermissions / danger-full-access）。这里强制收权，data.json 里存着的旧命令也一并兜住。
CLAUDE_DENIED_TOOLS = ('Bash', 'PowerShell', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch')
# 1021：新版 claude 遇到不认识的工具名直接拒跑（Permission deny rule "MultiEdit" matches no known tool）——
# 已下线的工具名从旧命令里剔掉
CLAUDE_GONE_TOOLS = ('MultiEdit',)
_UNSAFE_FLAGS = ('--dangerously-skip-permissions', '--dangerously-bypass-approvals-and-sandbox', '--full-auto', '--yolo',
                 '--auto')   # --auto = opencode 自动放行所有权限


def _prog(token: str) -> str:
    name = token.strip('"\'').replace('\\', '/').rsplit('/', 1)[-1].lower()
    for ext in ('.exe', '.cmd', '.bat', '.ps1'):
        if name.endswith(ext):
            return name[:-len(ext)]
    return name


def _set_flag(cmd, names, value, insert_at):
    """把 names 里任一写法的参数值改成 value（`--x v` 或 `--x=v`）；没有就在 insert_at 插进去。"""
    for i, tok in enumerate(cmd):
        bare = tok.strip('"\'')
        for name in names:
            if bare == name:
                if i + 1 < len(cmd):
                    cmd[i + 1] = value
                else:
                    cmd.append(value)
                return cmd
            if bare.startswith(name + '='):
                cmd[i] = f'{name}={value}'
                return cmd
    cmd[insert_at:insert_at] = [names[0], value]
    return cmd


def harden_command(cmd, web=None):
    """claude：--permission-mode default + 禁用会动本机的工具 + 不加载任何 MCP；codex：-s read-only。已有同类参数不重复加。
    web（默认读 WEB_TOOLS）：放开联网搜索 / 抓网页（只在追问里），其余禁令不变。"""
    web = WEB_TOOLS.get() if web is None else bool(web)
    cmd = [t for t in cmd if t.strip('"\'') not in _UNSAFE_FLAGS]
    if not cmd:
        return cmd
    prog = _prog(cmd[0])
    if prog == 'claude':
        denied = tuple(t for t in CLAUDE_DENIED_TOOLS if not (web and t in WEB_TOOL_NAMES))
        cmd = _set_flag(cmd, ('--permission-mode',), 'default', len(cmd))
        for i, tok in enumerate(cmd):
            bare = tok.strip('"\'')
            if bare in ('--disallowedTools', '--disallowed-tools') and i + 1 < len(cmd):
                have = {t for t in cmd[i + 1].strip('"\'').replace(',', ' ').split() if t}
                missing = [t for t in denied if t not in have]
                drop = set(CLAUDE_GONE_TOOLS) | (set(WEB_TOOL_NAMES) if web else set())
                if missing or have & drop:
                    cmd[i + 1] = ','.join([*sorted(have - drop), *missing])
                break
        else:
            cmd += ['--disallowedTools', ','.join(denied)]
        if web and not any(t.strip('"\'') in ('--allowedTools', '--allowed-tools') for t in cmd):
            cmd += ['--allowedTools', ','.join(WEB_TOOL_NAMES)]   # -p 不交互：要显式放行，否则问权限就当拒
        if not any(t.strip('"\'') == '--strict-mcp-config' for t in cmd):
            cmd.append('--strict-mcp-config')
        if not any(t.strip('"\'') == '--no-session-persistence' for t in cmd):
            cmd.append('--no-session-persistence')
    elif prog == 'codex':
        at = next((i + 1 for i, t in enumerate(cmd) if t.strip('"\'') == 'exec'), 1)
        cmd = _set_flag(cmd, ('-s', '--sandbox'), 'read-only', at)
        if web and '--search' not in [t.strip('"\'') for t in cmd]:
            cmd.insert(1, '--search')   # codex 的顶层参数（写在 exec 前面）：开原生 web_search；沙箱照旧只读
    elif prog == 'opencode':
        # 1017：opencode run 没有「不要工具」的命令行开关，权限靠环境变量 OPENCODE_PERMISSION（见 cli_env）；
        # 这里只保证不加载外部插件（--pure）、不自动放行权限（--auto 已在 _UNSAFE_FLAGS 里剔掉）
        if not any(t.strip('"\'') == '--pure' for t in cmd):
            cmd.append('--pure')
    return cmd


# opencode 的工具权限（1017）：会动本机 / 出网的一律拒。只读类（read / list / glob / grep）不能拒——
# 它的免费层把「没有只读工具」的调用判成「不在 OpenCode 里用」直接拒答（本机实测）；cwd 已是空临时目录，读不到仓库和收藏。
OPENCODE_DENY = ('edit', 'write', 'patch', 'bash', 'webfetch', 'websearch', 'task')


def cli_env(cmd, web=None):
    """按命令行模型补环境变量：opencode → OPENCODE_PERMISSION 拒掉会动本机 / 出网的工具（已设的不覆盖）。其余原样。
    web（默认读 WEB_TOOLS）：追问里放开 websearch / webfetch。"""
    import json
    import os
    web = WEB_TOOLS.get() if web is None else bool(web)
    env = dict(os.environ)
    if cmd and _prog(cmd[0]) == 'opencode' and not env.get('OPENCODE_PERMISSION'):
        deny = [t for t in OPENCODE_DENY if not (web and t in ('webfetch', 'websearch'))]
        env['OPENCODE_PERMISSION'] = json.dumps({tool: 'deny' for tool in deny})
    return env


CLI_TIMEOUT_DEFAULT = 180  # 秒；cfg['timeoutSec'] 覆盖（CONVENTIONS §6.6）


CLI_EXIT_GRACE = 2.0  # 秒：模型自己退出后，输出管道还没关就当是遗留子进程拿着它


def _watch_cli(proc, limit, cancel, finished, timed_out, stopped, job=None):
    """命令行模型的看门狗：到 limit 秒（timed_out）或用户点停止（stopped）就整棵杀，不碰读取服务。

    模型进程自己先退出、但它起的子进程还活着时（第 3 批验收②④），父链断了 kill_tree 找不到它们：
    启动时立即扫一次 + 活着时定时记子孙 + Windows JobTracker 兜底中间层闪退，退出后按记下的 + 孤儿收尾（procs.kill_leftovers）。
    退出后 CLI_EXIT_GRACE 秒读循环还没结束 = 遗留子进程拿着输出管道，同样收尾，不等到超时。"""
    import time
    from . import procs
    deadline = time.monotonic() + limit
    born = procs.created_of(proc.pid)
    tree = procs.descendants(proc.pid) if proc.poll() is None else {}
    scanned = time.monotonic() if tree else None
    exited = None
    swept = False

    def _merge_job():
        if job is not None:
            for jp in job.pids():
                if jp != proc.pid:
                    tree.setdefault(jp, None)

    while not finished.wait(0.1):
        now = time.monotonic()
        alive = proc.poll() is None
        if alive and (scanned is None or now - scanned >= 0.5):
            tree.update(procs.descendants(proc.pid))
            scanned = now
        hit = timed_out if now >= deadline else stopped if cancel is not None and cancel.is_set() else None
        if hit is not None:
            hit.set()
            _merge_job()
            if alive:
                procs.kill_tree(proc.pid)
            procs.kill_leftovers(proc.pid, born, tree)
            try:
                proc.kill()
            except OSError:
                pass
            return
        if not alive and not swept:
            exited = exited or now
            if now - exited >= CLI_EXIT_GRACE:
                swept = True
                _merge_job()
                if procs.kill_leftovers(proc.pid, born, tree):
                    print('[text_stream] 命令行模型已退出，结束了它留下的子进程', file=sys.stderr)


def cli_call(instruction, text, cfg, on_delta=None):
    """本机命令行模型（0926）：如 `codex exec -` / `claude -p`，用它们自己的登录，不需要 API key。
    提示词走 stdin，stdout 边读边吐。"""
    import subprocess
    cmd = cfg.get('command') or []
    if isinstance(cmd, str):
        import shlex
        cmd = shlex.split(cmd, posix=False)
    if not cmd:
        return providers.skipped('textAI', '命令行模型没有填命令')
    cmd = harden_command(list(cmd))
    # 1017：npm 装的命令行工具（opencode / claude）在 Windows 上是 .cmd 垫片，Popen 不走 PATHEXT 会「找不到命令」；按 PATH 解一次
    import shutil
    resolved_exe = shutil.which(cmd[0])
    if resolved_exe:
        cmd[0] = resolved_exe
    import tempfile
    # 空目录里跑：别让 codex/claude 去翻仓库文件；stderr 进临时文件——它进度日志很多，管道读不及会把进程堵死
    err_file = tempfile.TemporaryFile(mode='w+', encoding='utf-8', errors='replace')
    try:
        proc = subprocess.Popen(cmd, cwd=tempfile.gettempdir(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err_file,
                                text=True, encoding='utf-8', errors='replace', env=cli_env(cmd),
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    except OSError as exc:
        err_file.close()
        return providers.skipped('textAI', f'找不到命令 {cmd[0]}：{exc.strerror or exc}')
    # CONVENTIONS §6.6：超时 = cfg.timeoutSec（默认 180 秒）；到点或用户点停止 → 整棵杀（procs.kill_tree，不碰读取服务），
    # 读 stdout 的循环随管道关闭结束。看门狗是个线程：主线程照常边读边吐。
    try:
        limit = float(cfg.get('timeoutSec') or CLI_TIMEOUT_DEFAULT)
    except (TypeError, ValueError):
        limit = float(CLI_TIMEOUT_DEFAULT)
    from . import procs
    job = procs.JobTracker.attach(proc)
    timed_out = threading.Event()
    stopped = threading.Event()
    finished = threading.Event()
    watchdog = threading.Thread(target=_watch_cli, args=(proc, limit, CANCEL.get(), finished, timed_out, stopped, job),
                                daemon=True)
    watchdog.start()
    chunks = []
    try:
        try:
            proc.stdin.write(instruction + '\n\n' + text)
            proc.stdin.close()
        except OSError:
            pass  # 进程已经退出 / 被看门狗杀了：下面按退出码和输出判
        for line in proc.stdout:
            chunks.append(line)
            if on_delta:
                on_delta(line)
        code = proc.wait()
    finally:
        finished.set()
        job.close()
    err_file.seek(0)
    err = err_file.read()
    err_file.close()
    out = ''.join(chunks).strip()
    if stopped.is_set():
        return cancelled_result(out)
    if timed_out.is_set():
        return providers.result('failed', code='TRANSIENT.STEP_TIMEOUT',
                                error=f'{cmd[0]} 超过 {limit:.0f} 秒没有答完，已停止', api_error=True)
    if code != 0 or not out:
        return providers.result('failed', code='TRANSIENT.SERVICE_BUSY', error=f'{cmd[0]} 失败：{_fail_tail(err or out)}',
                                api_error=True)
    return providers.result('ok', out)


def _fail_tail(text: str) -> str:
    """命令行模型失败时给人看的那句：最后一行有字的（1126：opencode 报错是多行 JSON，以前只剩一个「}」）。
    JSON 里有 message / error 就取它。"""
    import re
    text = (text or '').strip()
    if not text:
        return '无输出'
    m = re.findall(r'"(?:message|error)"\s*:\s*"((?:[^"\\]|\\.){4,})"', text)
    if m:
        return m[-1][:200]
    lines = [ln.strip() for ln in text.splitlines() if len(re.sub(r'[\W_]', '', ln)) >= 4]
    return (lines[-1] if lines else text.splitlines()[-1].strip())[:200]


def call(instruction, text, cfg, on_delta=None, *, cap='textAI', feature=None):
    """按 cfg.mode 分流：cli → 本机命令行；http → OpenAI 兼容流式接口；off / 没配好 → skipped。
    1016：每次真调了接口 / 命令行都记一笔用量（usage.record）；feature 标这次算哪个功能，不给就按 cap 推。"""
    if feature:
        from . import usage
        with usage.tag(feature):
            return call(instruction, text, cfg, on_delta, cap=cap)
    cfg = dict(cfg or {})
    resolved, why = providers.finalize(cap, cfg)
    if resolved is None:
        return providers.skipped(cap, why or '文本 AI 没配置', disabled=cfg.get('mode') == 'off')
    cancel = CANCEL.get()
    if cancel is not None and cancel.is_set():
        return cancelled_result()
    from . import budget, usage
    stop = budget.blocked(resolved)  # 1018：今天花到上限了，后台概要 / 整理不再调要钱的模型（问收藏不拦）
    if stop:
        return stop
    if resolved.get('mode') == 'cli':
        res = cli_call(instruction, text, resolved, on_delta)
    else:
        res = http_call(instruction, text, resolved, on_delta)
    if res.get('status') != 'skipped' and (res.get('status') == 'ok' or res.get('api_error') or res.get('usage')):
        usage.record(cap, resolved, res.get('usage'), ok=res.get('status') == 'ok')
    return res


def http_call(instruction, text, cfg, on_delta=None):
    cfg = dict(cfg)
    if not cfg.get('endpoint'):
        return providers.skipped('textAI', '文本 AI 没填接口地址')
    if not str(cfg.get('model') or '').strip():
        return providers.skipped('textAI', '文本 AI 没填模型名')
    if 'apiKey' not in cfg or cfg.get('keyFile'):
        key, err = providers.resolve_key(cfg)
        if err and not key:
            return providers.result('failed', code='NEEDS_HUMAN.AUTH_FAILED', error=err, api_error=True)
        cfg['apiKey'] = key
    elif cfg.get('keyError') and not cfg.get('apiKey'):
        return providers.result('failed', code='NEEDS_HUMAN.AUTH_FAILED', error=cfg['keyError'], api_error=True)
    headers = {'Content-Type': 'application/json'}
    if cfg.get('apiKey'):
        headers['Authorization'] = 'Bearer ' + str(cfg['apiKey']).strip()
    body = {'model': cfg['model'],
            'messages': [{'role': 'system', 'content': instruction}, {'role': 'user', 'content': text}],
            'max_tokens': int(cfg.get('maxTokens') or 1200), 'stream': True, 'temperature': .3,
            # 1016：流式默认不回 usage；要它在最后一块里带上 token 数（DeepSeek / 百炼 / OpenAI 都认）
            'stream_options': {'include_usage': True}}
    if body['model'].startswith('deepseek'):
        body['thinking'] = {'type': 'enabled' if cfg.get('thinking') else 'disabled'}
        if cfg.get('thinking'):
            body['reasoning_effort'] = 'low'
    if cfg.get('responseFormat'):
        body['response_format'] = cfg['responseFormat']
    if 'generativelanguage.googleapis.com' in str(cfg.get('endpoint') or ''):
        # 1016：Gemini 的 OpenAI 兼容接口用 reasoning_effort 关思考（不认千问的 enable_thinking）；概要 / 扩词都不需要想
        body['reasoning_effort'] = 'low' if cfg.get('thinking') or 'pro' in body['model'] else 'none'
    elif cfg.get('noThinking') and not body['model'].startswith('deepseek'):
        # 第 10 批扩词：千问 3 系列默认先「思考」，一次扩词 20–40 秒；关掉思考（DashScope 兼容接口的 enable_thinking）
        body['enable_thinking'] = False
    try:
        limit = float(cfg.get('timeoutSec') or 120)
    except (TypeError, ValueError):
        limit = 120.0
    chunks = []
    usage = None
    finish_reason = None
    cancel = CANCEL.get()
    finished = threading.Event()
    try:
        with _CLIENT.stream('POST', cfg['endpoint'], headers=headers, json=body,
                            timeout=httpx.Timeout(limit, connect=15)) as response:
            if cancel is not None:
                # 用户点停止：从旁边把流关掉，下面的 iter_lines 立刻抛出 / 结束
                def _watch():
                    while not finished.wait(0.2):
                        if cancel.is_set():
                            try:
                                response.close()
                            except Exception:  # noqa: BLE001
                                pass
                            return
                threading.Thread(target=_watch, daemon=True).start()
            if response.status_code >= 400:
                try:
                    detail = response.read().decode('utf-8', 'replace')[:2000]
                except httpx.HTTPError:
                    detail = ''
                return providers.http_failure(response.status_code, detail)
            for line in response.iter_lines():
                if cancel is not None and cancel.is_set():
                    break
                if not line.startswith('data:'):
                    continue
                data = line[5:].strip()
                if data == '[DONE]':
                    break
                event = json.loads(data)
                if event.get('error'):
                    err = event['error']
                    detail = json.dumps(err, ensure_ascii=False) if not isinstance(err, str) else err
                    code = providers.http_code(int((err or {}).get('code') or 500) if isinstance(err, dict)
                                               and str((err or {}).get('code') or '').isdigit() else 500, detail)
                    return providers.result('failed', ''.join(chunks) or None, code=code,
                                            error='模型流返回错误，回答未完成', api_error=True)
                usage = event.get('usage') or usage
                choice = (event.get('choices') or [{}])[0]
                finish_reason = choice.get('finish_reason') or finish_reason
                delta = (choice.get('delta') or {}).get('content') or ''
                if delta:
                    chunks.append(delta)
                    if on_delta:
                        on_delta(delta)
        if cancel is not None and cancel.is_set():
            return cancelled_result(''.join(chunks))
        return providers.result('ok', ''.join(chunks), usage=usage, truncated=finish_reason == 'length',
                                model=cfg['model'])
    except (httpx.HTTPError, httpx.StreamError, RuntimeError, OSError) as exc:
        if cancel is not None and cancel.is_set():
            return cancelled_result(''.join(chunks))
        if isinstance(exc, httpx.HTTPError):
            return providers.network_failure(exc)
        raise
    except ValueError:
        return providers.result('failed', code='TRANSIENT.HTTP_5XX', error='模型流的数据坏了，回答未完成',
                                api_error=True)
    finally:
        finished.set()
