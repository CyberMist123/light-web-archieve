"""当场自愈（Owner 10-04 定的标准）：非风控的问题当场修，不留到第二天。

「凌晨跑完出 bug 应该当场修复；实际报错都应该显示；期待风控以外的报错是 0。」——所以：
- 各步骤先在**自己那次运行里**换策略重试（识图第二层换参数 → 换模型、概要换模型、向量退避重试、附件转换当场再转、
  转写服务没起当场拉起、附件下载带退避重试；见 docs/ERRORS.md 的对照表）；
- 夜跑收尾再跑一轮「自愈轮」（`run(since=…, auto=True)`）：本次运行新登记、还没解决的非风控问题，各跑一遍对应的修复动作；
  修好的由各模块自己 `problems.resolve`（或这里在退出 0 时代为 resolve），剩下的写清「试过什么、为什么没好、下一步」；
- 面板（problems-ui.js）每条非风控问题一个「现在修」（`run(key=…)`），顶部「全部修一遍」（`run()`）。

绝不碰的：风控 / 登录 / 验证码 / 熔断（NEEDS_HUMAN 账号类）——保持人工入口；自愈轮也绝不重读收藏列表
（10-04 一晚读三次撞了滑块），碰号的动作（补下附件）只在号没出事、离上次开那一篇超过 20 分钟时才跑。

每个修复动作 = 一个 `python -m link_brain …` 子进程（限时，超时整棵结束、放过读取服务，同 enrich.run_limited），
少数几步（检查读取服务）在本进程里做。动作表见 ACTIONS / plan()；新增故障码时在 plan() 里给它一个动作，
并登记到 docs/ERRORS.md（CONVENTIONS §2）。
"""

from __future__ import annotations
from .errtext import errtext

import os
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Callable

from . import problems, storage

# 夜跑几点开始（等待类问题「等到几点」用）；计划任务改了时间可以用环境变量跟上
NIGHTLY_AT = os.environ.get("LINK_BRAIN_NIGHTLY_AT", "04:00")
ROUND_CUTOFF = (6, 50)        # 自愈轮不把夜跑拖过 07:00：06:50 之后不再开新的修复
ROUND_WINDOW_END_HOUR = 12    # 夜跑在中午之前走到自愈轮才看 06:50 这条线（下午手动跑的夜跑不受限）
ROUND_MAX_ROWS = 40           # 一轮最多修这么多组（防一晚几百条把时间全吃掉）
DEFAULT_BUDGET_S = {"key": 20 * 60, "all": 15 * 60, "auto": 30 * 60}
ATTACHMENT_REOPEN_MIN = 20    # 同一篇 20 分钟内重开附件页容易被软限流
LIST_REREAD_MIN = 30          # 读收藏自律间隔（读取服务自己还有 10 分钟限频）
RUNNING_STALE_MIN = 45        # 「正在修」超过这么久还没结论：当它没在修（进程被关了）
SELF_STEP = "nightly.problems-repair"


@dataclass(frozen=True)
class Action:
    name: str
    what: str                                   # 给人看：这个动作做什么
    minutes: int                                # 预计几分钟（面板「正在修 / 预计 N 分钟」）
    argv: Callable[[str | None], list[str]] | None = None   # python -m link_brain 后面的参数；None = 本进程里做
    account: bool = False                       # 碰号（经读取服务开页）
    next_hint: str = "点「复制报错」发给作者"     # 修不好时的下一步
    resolves_self: bool = True                  # 命令自己会 resolve 对应问题；False = 退出 0 由这里代为 resolve


def _item(i: str | None) -> str:
    return str(i or "")


ACTIONS: dict[str, Action] = {a.name: a for a in (
    Action("enrich", "重跑这篇的识图和概要（识图 / 概要会当场换参数、换模型）", 4,
           lambda i: ["enrich", "--item", _item(i)],
           next_hint="到设置里点「测试」看识图 / 归档摘要模型能不能用，好了再点「现在修」"),
    Action("enrich_pending", "补跑所有待补的识图 / 概要", 10, lambda i: ["enrich", "--pending", "--budget-min", "9"],
           next_hint="到设置里点「测试」看识图 / 归档摘要模型能不能用"),
    Action("refine_item", "放弃了的图重新精细识别（换参数 → 换模型）", 4,
           lambda i: ["vision", "--refine-mark", _item(i), "--retry-failed", "--now"],
           next_hint="笔记里用的是第一层识图结果；要更准可以在设置里换精细识别模型后再点「现在修」"),
    Action("refine_run", "补跑待精细识别的图", 8, lambda i: ["vision", "--refine", "--limit", "10"],
           next_hint="到设置里点「测试」看识图接口能不能用"),
    Action("vision_upgrade", "补跑识图第一层", 10, lambda i: ["vision", "--upgrade", "--limit", "10"],
           next_hint="到设置里点「测试」看识图接口能不能用"),
    Action("convert", "重新把附件转成全文", 3, lambda i: ["pdf2md", _item(i), "--force"],
           next_hint="原件已保存：打开原件看看能不能正常打开（有密码 / 损坏的转不了）"),
    Action("attachments", "重新下这篇的附件", 8, lambda i: ["attachments", _item(i), "--budget-min", "7"], account=True,
           next_hint="打开这篇笔记，在小红书里手动下载附件后拖进来（「挂附件」）"),
    Action("attachments_all", "补下缺的附件", 12, lambda i: ["attachments", "--all", "--budget-min", "10"], account=True,
           next_hint="看「附件」那几条各自的原因", resolves_self=False),
    Action("audit", "重数还缺几个附件", 1, lambda i: ["attachments", "--audit"], resolves_self=False),
    Action("transcribe", "拉起转写服务后重转这条视频", 4, lambda i: ["videos", _item(i), "--transcribe"],
           next_hint="确认语音识别能用（设置 → 测试语音识别；CapsWriter 服务端开着）"),
    Action("screen", "重读一次视频画面字幕", 3, lambda i: ["videos", _item(i), "--transcribe", "--rescreen"],
           next_hint="这条视频没有人声、画面上也没认出字，正文和视频本身已存好，不用处理"),
    Action("videos_all", "补转写视频", 10, lambda i: ["videos", "--all", "--transcribe"],
           next_hint="确认语音识别能用（设置 → 测试语音识别）", resolves_self=False),
    Action("embed", "重建语义索引（取向量带退避重试）", 4, lambda i: ["embed"],
           next_hint="到设置里确认千问兼容接口的 key 可用（向量索引跟着它走）"),
    Action("catalog", "重写目录页", 2, lambda i: ["catalog"], resolves_self=False),
    Action("reader", "检查读取服务，没在跑就拉起", 1, None,
           next_hint="打开「账号与同步」看读取组件状态"),
    Action("comments_fill", "接着读没读全的评论区（一次一篇，约 9 分钟）", 10,
           lambda i: ["comments", "--fill-pending", "--limit", "1", "--budget-min", "10"], account=True,
           next_hint="评论区太长就先这样；要全量可以手动 comments <item_id>", resolves_self=False),
    Action("comments_fill_item", "再续读一次这篇的评论（只展开缺口那几楼，约 9 分钟）", 10,
           lambda i: ["comments", _item(i), "--fill"], account=True,
           next_hint="原站显示的回复数比能看到的多（删了 / 被折叠）时读多少次都一样，不想看就隐藏这条"),
    Action("restore", "按存档重写这篇笔记（改坏的那版先存快照，可撤销）", 1,
           lambda i: ["restore", _item(i), "--json"],
           next_hint="打开这篇，⋯ 菜单「从快照找回…」看看改坏前的样子"),
    Action("sync", "重新同步收藏（会读一次收藏列表）", 20,
           lambda i: ["sync-favorites", "--limit", "0", "--budget-min", "18"], account=True,
           next_hint="隔 30 分钟以上再点，或等下次夜跑"),
)}

# nightly.<步骤> 的问题 → 动作（夜跑那一步超时 / 崩了：把那一步的活补跑一小段）
NIGHTLY_STEP_ACTION = {
    "catalog": "catalog", "catalog-final": "catalog", "enrich-pending": "enrich_pending",
    "vision-upgrade": "vision_upgrade", "vision-refine": "refine_run", "videos-transcribe": "videos_all",
    "embed": "embed", "attachments-all": "attachments_all", "attachments-audit": "audit",
    "sync-favorites": "sync", "comments-fill-pending": "comments_fill",
}


# --------------------------------------------------------------------------
# 时间
# --------------------------------------------------------------------------

def _now() -> datetime:
    return datetime.now().astimezone()


def _parse(ts: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(ts)).astimezone()
    except (TypeError, ValueError):
        return None


def next_nightly(after: datetime) -> datetime:
    """after 之后的下一次夜跑时刻（默认每天 04:00）。"""
    try:
        hh, mm = (int(x) for x in NIGHTLY_AT.split(":", 1))
    except ValueError:
        hh, mm = 4, 0
    at = after.replace(hour=hh, minute=mm, second=0, microsecond=0)
    return at if at > after else at + timedelta(days=1)


def _hm(dt: datetime | None) -> str:
    return dt.strftime("%m-%d %H:%M") if dt else ""


# --------------------------------------------------------------------------
# 每条问题 → 修复计划
# --------------------------------------------------------------------------

def _run(action: str, *, auto: bool = True) -> dict[str, Any]:
    return {"kind": "run", "action": action, "auto": auto}


def _wait(until: datetime, why: str) -> dict[str, Any]:
    return {"kind": "wait", "action": None, "auto": False, "wait_until": until.isoformat(timespec="seconds"), "why": why}


def _manual(next_step: str) -> dict[str, Any]:
    return {"kind": "manual", "action": None, "auto": False, "next": next_step}


HUMAN = {"kind": "human", "action": None, "auto": False}
NONE = {"kind": "none", "action": None, "auto": False}


def _last_list_read() -> datetime | None:
    """上次读收藏列表结束的时刻（sync-status.json 的 updated_at；正在跑就是现在）。"""
    try:
        from . import sync_state
        st = sync_state.load()
    except Exception:  # noqa: BLE001
        return None
    if st.get("state") == "running":
        return _now()
    return _parse(st.get("updated_at"))


def plan(row: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    """这条问题怎么修：kind = run（有动作，auto=夜跑自愈轮会自动跑）/ wait（必须等，带等到几点、为什么）/
    human（风控 / 登录 / key 这类要人处理，走原来的按钮）/ manual（没有自动动作，写下一步）/ none（未开启，不是问题）。"""
    now = now or _now()
    try:
        cls, sub = problems.classify(row.get("code") or ""), problems.subcode(row.get("code") or "")
    except problems.BadCode:
        return _manual("故障码认不出来：点「复制报错」发给作者")
    step = str(row.get("step") or "")
    item = row.get("item_id")
    transient = cls == "TRANSIENT"
    if cls == "SKIPPED":
        return dict(NONE)
    if step == "render.check" and sub == "NOTE_DAMAGED":   # 只认这个码；别的码照通用规则（账号类永远 human）
        return _restore_plan(row, now)
    if step.startswith("ai.") and (transient or sub in ("AUTH_FAILED", "QUOTA_EXCEEDED")):
        # 1008：AI 接口故障归并的那一条（ai_health）。key / 欠费要人先换 key（面板保留「打开设置」），换好点「现在修」= 补跑；
        # 断网 / 限流 / 服务挂这类临时的，自愈轮自动补
        name = {"ai.summary": "enrich_pending", "ai.vision": "enrich_pending", "ai.refine": "refine_run",
                "ai.embed": "embed"}.get(step)
        if not name:
            return _manual("问答接口出错：到设置里点「测试」看文本 AI 能不能用")
        return _run(name, auto=transient)
    if sub == "ARCHIVE_LAYOUT_CONFLICT":   # 1202：两种布局的归档目录同时在 / 迁移没做完——自愈轮不碰，写清下一步
        from . import layout
        return _manual(f"收藏库里 {layout.ARCHIVE_NAMES[0]} 和 {layout.ARCHIVE_NAMES[1]} 同时存在（或归档布局迁移没做完）："
                       "先跑 python -m link_brain archive-layout --dry-run 看清两边，再按说明续跑或回退")
    if cls == "NEEDS_HUMAN":
        if sub == "STUCK":  # 连着几天自动重试没好：按那一步的动作修（各篇一起）
            inner = plan({**row, "code": "TRANSIENT.RETRY_EXHAUSTED"}, now)
            return {**inner, "auto": False, "group": True} if inner["kind"] == "run" else inner
        return dict(HUMAN)
    if step == SELF_STEP:
        return _manual("自愈轮自己出了错：点「复制报错」发给作者")
    if sub == "NIGHT_CAPTCHA":
        # 1011：夜里撞的验证码先不叫用户——冷却后自查归 night_captcha（夜跑 / 后台补评论里），自愈轮绝不开页、不清熔断
        return _wait(next_nightly(now), "夜里弹了验证（不是掉登录）：冷却后自己再看一眼，没事就自动恢复；"
                                        "连着两晚都还在才叫你。想现在处理就在设置里点「打开验证」")
    if sub == "XHS_RATE_LIMITED":
        # 1015：小红书限频冷却——读取组件到点自己放行一次自探、成功自动解除；自愈轮绝不开页、不清熔断
        until = None
        try:
            from . import accounts
            until = accounts.rate_limit_until(accounts._hold_file())
        except Exception:  # noqa: BLE001 - 读不到就按登记时刻 + 2 小时说
            until = None
        until = until or (_parse(row.get("ts")) or now) + timedelta(hours=2)
        return _wait(until, "小红书说访问太频繁（限频，不是封号）：冷却到点自己再试一次，成功就自动恢复，不用处理")
    if sub == "STEP_ARGS":
        return _manual("程序和夜跑脚本版本对不上：更新程序或夜跑脚本后自动恢复")
    if sub == "NOTE_GONE":
        return _manual("原帖已删除或不可见，本地存档还在，不用处理")
    if sub == "NOTE_RESTRICTED":
        # 1011：网页版要用户亲手过一下验证才给看——自愈轮绝不替用户开页 / 过验证；按钮是「打开验证」（problems-ui.fixesFor）
        return _manual("点「打开验证」，在弹出的窗口里过一下这篇的验证、看到笔记后关窗；过了自动补抓评论 / 附件")
    if sub in ("CHECKSUM_MISMATCH", "BAD_PACKAGE", "DISK_FULL"):
        return _manual("在设置 →「开始」里重新安装一次（磁盘不够先腾出空间）")

    if step in ("sync.favorites", "nightly.sync-favorites"):
        if sub == "FAVORITES_SUSPICIOUS":
            until = next_nightly(_parse(row.get("ts")) or now)
            if now < until:
                return _wait(until, "今晚已经读到一截收藏列表，同一晚再读容易撞安全验证；读到的新收藏已入档")
        if sub == "RATE_LIMITED":
            return _wait((_parse(row.get("ts")) or now) + timedelta(minutes=10), "收藏每 10 分钟最多读一次")
        last = _last_list_read()
        if last and now < last + timedelta(minutes=LIST_REREAD_MIN):
            return _wait(last + timedelta(minutes=LIST_REREAD_MIN), "刚读过收藏列表，隔 30 分钟再读，别撞安全验证")
        return _run("sync", auto=False)  # 夜跑已经按规矩重试过一次了：自愈轮不再读列表，只给「现在修」
    if step == "ingest":
        if item:
            return _wait(next_nightly(now), "网页那侧拦了；同一晚再开页容易被限流，夜里的附件补查会再看")
        return _run("reader")
    if step == "attachments.download":
        if not item:
            return _run("attachments_all")
        last = _parse(row.get("ts")) or now
        if now < last + timedelta(minutes=ATTACHMENT_REOPEN_MIN):
            return {**_run("attachments"), "not_before": (last + timedelta(minutes=ATTACHMENT_REOPEN_MIN)).isoformat(timespec="seconds")}
        return _run("attachments")
    if step == "attachments.recheck" or step.startswith("nightly.attachments-recheck"):
        return _recheck_plan(row, now)
    if step == "attachments.convert":
        return _run("convert", auto=transient) if item else _manual("看附件那几条各自的原因")
    if step in ("enrich.summary", "vision.layer1"):
        return _run("enrich", auto=transient) if item else _run("enrich_pending", auto=transient)
    if step == "vision.refine":
        if item and sub == "MODEL_OUTPUT_INVALID":
            # 1017 作者裁决：精细识别没过、退回第一层不是故障——不再登记；旧行在面板读取 / 补跑时自动收成已解决
            # （vision.retire_refine_problems），机读版里那张图标「识图存疑…以原图为准」
            return _manual("不是故障：这张图的识图已在机读版标「识图存疑」，以原图为准；这条下次打开面板自动消")
        return _run("refine_item", auto=False) if item else _run("refine_run", auto=transient)
    if step == "videos.transcribe":
        if not item:
            return _run("videos_all", auto=transient)
        if sub in ("NO_SPEECH", "NO_AUDIO"):
            return _run("screen", auto=False)
        return _run("transcribe", auto=transient)
    if step == "embed":
        return _run("embed", auto=transient)
    if step == "remote":
        return _manual("到 设置 → 远程阅读 关掉再打开一次")
    if step == "comments.fill":
        # 1009：连着几次补不上才登记的（已放弃）：「再试一次」= 续读这篇一次；自愈轮不自动跑（同一篇反复开页伤号）
        return _run("comments_fill_item", auto=False) if item else _run("comments_fill", auto=transient)
    if step == "nightly.gemini-keys" or sub == "SECRET_TIMEOUT":
        return _manual("精细识图今晚已退回设置里的模型；检查密码库能不能解锁")
    if step == "nightly.sync-check":
        return _wait(next_nightly(now), "列不出进程、没法确认同步在不在跑，那晚夜跑没起；下一晚正常起来就自动消")
    if step == "nightly.run":
        if sub == "INTERRUPTED":
            return _wait(next_nightly(now), "记的是上一晚夜跑被打断；今晚夜跑走完就自动消")
        return _manual("夜跑自己出错：看夜跑日志，点「复制报错」发给作者")
    if step.startswith("nightly."):
        name = NIGHTLY_STEP_ACTION.get(step[len("nightly."):])
        if name == "sync":
            return plan({**row, "step": "sync.favorites"}, now)
        if name:
            return _run(name, auto=transient)
    return _manual("没有自动修复动作：看原因处理；拿不准就点「复制报错」发给作者")


RESTORE_QUIET_H = 24
# 夜里自愈开关（默认关）：主审在真库只读 `restore --scan --json` 确认 0 误报后再打开（LINK_BRAIN_AUTO_RESTORE=1）。
ENV_AUTO_RESTORE = "LINK_BRAIN_AUTO_RESTORE"


def auto_restore_enabled() -> bool:
    return os.environ.get(ENV_AUTO_RESTORE, "").strip() in ("1", "true", "on", "yes")


def _restore_plan(row: dict[str, Any], now: datetime) -> dict[str, Any]:
    """批次 D · F1-d：笔记页被改坏。24 小时没动才自动恢复（别和用户正在改的打架）；自动恢复失败过就不再自动。"""
    if row.get("action") == "gave_up" or row.get("repair_state") == "failed":
        return _run("restore", auto=False)
    mtime = None
    try:
        from . import restore as restore_mod
        _, vis = restore_mod.resolve(row.get("item_id"))
        if vis.is_file():
            mtime = datetime.fromtimestamp(vis.stat().st_mtime).astimezone()
    except Exception:  # noqa: BLE001 - 认不出 / 读不了就按「现在可修」给，夜里也试一次
        mtime = None
    if mtime is not None and now - mtime < timedelta(hours=RESTORE_QUIET_H):
        # action 留着：自愈轮不跑 wait，面板点名「现在修」照样能跑（_select 的 key 分支认它）
        return {**_wait(mtime + timedelta(hours=RESTORE_QUIET_H), "你最近在改这篇，24 小时没动再自动恢复（可先点「现在修」）"),
                "action": "restore"}
    return _run("restore", auto=auto_restore_enabled())


def _gave_up_retried(row: dict[str, Any]) -> bool:
    """已放弃（PERMANENT）且当场修过没好：「全部修一遍」不再拿它花钱（10-08 04:38 那轮把 2 张图又付费重跑了一遍）。
    第一次照样重试（10-04 的设计：PERMANENT 也再试一次）；免费的 convert / screen 也一样只试一次——再试也是同一个结论。"""
    try:
        return problems.classify(row.get("code") or "") == "PERMANENT" and row.get("repair_state") == "failed"
    except problems.BadCode:
        return False


def _recheck_plan(row: dict[str, Any], now: datetime) -> dict[str, Any]:
    """1008（B3-P5）：附件没查清的状态句按真实情况写——它在补查队列里排第几、今晚轮不轮得到、昨晚为什么没跑，
    几晚没进展就照实说「已经 N 晚没进展」；不再每天往后滚一天写「等到明早 04:00」。"""
    item = row.get("item_id")
    eta: dict[str, Any] = {}
    if item:
        try:
            from . import attachments
            eta = attachments.recheck_eta(item)
        except Exception:  # noqa: BLE001 - 算不出来就按老说法
            eta = {}
    first = _parse(row.get("ts")) or now
    stalled = (now.date() - first.date()).days
    prefix = f"已经 {stalled} 晚没进展：" if stalled >= 2 else ""
    if eta.get("queue") == "tail":
        if eta.get("skipped"):
            why = f"游客看不到这篇，要用登录号看一眼；碰号的补查最近没跑（{eta['skipped']}），号处理好后的第一晚自动看，你不用另外做什么"
        else:
            why = (f"游客看不到这篇，要用登录号看一眼：排在第 {eta['pos']} 篇，号正常的晚上每晚看 5 篇，"
                   f"预计 {eta['when']} 轮到")
    elif eta.get("queue") == "guest":
        why = f"排在游客补查第 {eta['pos']} 篇（不用你的号），预计 {eta['when']} 轮到"
    else:
        return {**_wait(next_nightly(now), prefix + "网页那侧没查清；夜里的附件补查会再看"), "plain": True}
    until = next_nightly(now)
    try:
        month, day = (int(x) for x in str(eta.get("when") or "").split("-"))
        cand = until.replace(month=month, day=day)
        if cand < until:
            cand = cand.replace(year=cand.year + 1)
        until = cand
    except (TypeError, ValueError):
        pass
    return {**_wait(until, prefix + why), "plain": True}


def describe(row: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    """面板要的几项：repairable（给不给「现在修」）、repair_kind、repair_what、repair_minutes、status_text（一句话状态）。"""
    now = now or _now()
    p = plan(row, now)
    act = ACTIONS.get(p.get("action") or "")
    out: dict[str, Any] = {"repairable": p["kind"] == "run", "repair_kind": p["kind"], "repair_auto": bool(p.get("auto")),
                           "repair_what": act.what if act else "", "repair_minutes": act.minutes if act else 0,
                           "status_text": ""}
    at = _parse(row.get("repair_at"))
    if row.get("repair_state") == "running" and at and now < at + timedelta(minutes=RUNNING_STALE_MIN):
        out["status_text"] = f"正在修 / 预计 {int(row.get('repair_eta_min') or (act.minutes if act else 5))} 分钟"
        out["repairing"] = True
    elif p["kind"] == "wait":
        out["status_text"] = p["why"] if p.get("plain") else f"等到 {_hm(_parse(p['wait_until']))}：{p['why']}"
        out["wait_until"] = p["wait_until"]
    elif p["kind"] == "manual":
        out["status_text"] = "要你看一眼：" + p["next"]
    elif p["kind"] == "run" and act:
        permanent = str(row.get("code") or "").startswith("PERMANENT.")
        tries = int(row.get("count") or 1) + (1 if row.get("repair_state") == "failed" else 0)
        if permanent and act.name != "screen" and (row.get("repair_state") == "failed" or tries >= 2):
            # 1008：已放弃的别再劝用户点——说实话：同样原因失败过几次、再点多半一样、可以隐藏
            out["status_text"] = f"同样的原因已失败 {tries} 次，再点「再试一次」多半一样；不想看到就点「隐藏」"
        elif row.get("repair_state") == "failed":
            out["status_text"] = f"当场修过没好（{_hm(at)}）：可以再点「现在修」"
        elif act.name == "screen":
            # PERMANENT.NO_SPEECH / NO_AUDIO 是结论不是故障（读出字幕的根本不登记）：说清楚不用管，想再读一次字幕才点
            out["status_text"] = "正文和视频都已存好，不用处理；想再读一次画面字幕可以点「现在修」"
        else:
            out["status_text"] = f"待修复：点「现在修」当场修（约 {act.minutes} 分钟）"
    return out


# --------------------------------------------------------------------------
# 执行
# --------------------------------------------------------------------------

def _child_run(argv: list[str], timeout: float) -> tuple[int | None, str, bool]:
    """跑一个修复子进程：python -m link_brain …；超时整棵结束（放过读取服务）。返回 (退出码, stderr 尾巴, 是否超时)。"""
    from . import enrich
    return enrich.run_limited([sys.executable, "-m", "link_brain", *argv], timeout)


def _reader_check(timeout: float) -> tuple[int, str, bool]:
    from . import accounts
    try:
        accounts.ensure_reader(wait=min(40.0, max(5.0, timeout)))
    except Exception as exc:  # noqa: BLE001
        return 1, errtext(exc), False
    problems.resolve("ingest", None)
    return 0, "", False


def _risk_hold() -> bool:
    """号现在是不是在风控暂停里。查不出来按「在」算（安全闸门失败即关）：碰号的修复宁可这轮不跑。"""
    try:
        from . import accounts
        return bool(accounts.risk_hold())
    except Exception as exc:  # noqa: BLE001
        print(f"[repair] 查不到风控状态（{errtext(exc)}），按风控中处理：碰号的修复这轮不跑", file=sys.stderr)
        return True


def _tail(text: str) -> str:
    lines = [x.strip() for x in str(text or "").splitlines() if x.strip()]
    return lines[-1][:120] if lines else ""


def _select(rows: list[dict[str, Any]], *, key: str | None, since: str | None, auto: bool,
            now: datetime) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    picked: list[tuple[dict[str, Any], dict[str, Any]]] = []
    since_dt = _parse(since) if since else None
    fold_code = key[len(problems.FOLD_PREFIX):] if key and str(key).startswith(problems.FOLD_PREFIX) else None
    target = next((r for r in rows if r["key"] == key), None) if (key and not fold_code) else None
    for r in rows:
        if r.get("step") == SELF_STEP:
            continue
        p = plan(r, now)
        if key:
            if fold_code:
                if (r.get("code") == fold_code and r.get("item_id")
                        and not r.get("hidden") and not problems.is_hidden(r) and p["kind"] == "run"):
                    picked.append((r, p))
                continue
            if target is None:
                break
            if r["key"] == key and (p["kind"] == "run" or (p["kind"] == "wait" and p.get("action") == "restore")):
                picked.append((r, p))
            elif target.get("code") == "NEEDS_HUMAN.STUCK" and r.get("step") == target.get("step") \
                    and p["kind"] == "run":
                picked.append((r, p))  # 「连续几天没修好」= 那一步各篇一起修
            continue
        if p["kind"] != "run" or p.get("group"):
            continue
        if r.get("hidden") or problems.is_hidden(r):
            continue  # 1008：用户隐藏了的，只在点名单条时才跑
        if r.get("minor") or problems.is_minor(r):
            continue  # 1011：轻微的（楼中楼只缺 ≤2 条）不进列表，「全部修一遍」也不为它开页
        if _gave_up_retried(r):
            continue  # 1008：已放弃、当场修过没好的不再进「全部修一遍」（同样原因再跑多半一样，还花钱）；点名单条照样跑
        if auto:
            ts = _parse(r.get("ts"))
            if not p.get("auto") or (since_dt and (ts is None or ts < since_dt)):
                continue
        elif p["action"] == "sync":
            continue  # 「全部修一遍」不顺手读收藏列表：要读就单独点那一条
        picked.append((r, p))
    return picked


def run(*, key: str | None = None, since: str | None = None, auto: bool = False, allow_account: bool = True,
        budget_seconds: float | None = None, execute: Callable[[list[str], float], tuple] | None = None,
        clock: Callable[[], float] = time.monotonic, now_fn: Callable[[], datetime] | None = None) -> dict[str, Any]:
    """跑一轮修复。key = 只修这一条（面板「现在修」）；auto = 夜跑自愈轮（只跑能自动跑的、since 之后登记的）；
    都不给 = 面板「全部修一遍」。返回 {ok, ran, fixed, left, message, results:[{key, status, message}]}。"""
    now_fn = now_fn or _now
    execute = execute or _child_run
    mode = "key" if key else "auto" if auto else "all"
    budget = DEFAULT_BUDGET_S[mode] if budget_seconds is None else max(0.0, float(budget_seconds))
    deadline = clock() + budget
    start = now_fn()
    if auto and start.hour < ROUND_WINDOW_END_HOUR:
        # 夜跑不拖过 07:00：06:50 之后不再开新的修复（夜跑拖到早上才走到这里的，自愈轮整轮让给「现在修」）
        cutoff = start.replace(hour=ROUND_CUTOFF[0], minute=ROUND_CUTOFF[1], second=0, microsecond=0)
        deadline = min(deadline, clock() + max(0.0, (cutoff - start).total_seconds()))
    results: list[dict[str, Any]] = []
    lock = storage.file_lock("problem-repair", wait_s=0, owner="repair")
    try:
        lock.__enter__()
    except storage.LockBusy:
        return {"ok": False, "ran": True, "fixed": 0, "left": 0, "results": [],
                "message": "另一轮修复正在跑（夜跑自愈轮或面板），等它跑完再点"}
    try:
        try:   # 批次 D · F1-d：先只读扫一遍改坏的笔记，登记 / 解除 render.check
            from . import restore as restore_mod
            restore_mod.scan(report=True)
        except Exception as exc:  # noqa: BLE001 - 扫描出错不挡这一轮
            print(f"[repair] 笔记页检查没做完：{exc}", file=sys.stderr)
        rows = problems.load()
        picked = _select(rows, key=key, since=since, auto=auto, now=start)
        if key and not picked:
            row = next((r for r in rows if r["key"] == key), None)
            msg = "这条已经好了" if row is None else _not_runnable(row, plan(row, start))
            return {"ok": row is None, "ran": True, "fixed": 0, "left": 0 if row is None else 1, "message": msg,
                    "results": [] if row is None else [{"key": key, "status": "not_runnable", "message": msg}]}
        log_id = _open_log() if picked else None
        groups: dict[tuple[str, str], list[tuple[dict[str, Any], dict[str, Any]]]] = {}
        for r, p in picked:
            groups.setdefault((p["action"], str(r.get("item_id") or "")), []).append((r, p))
        for n, ((name, item), members) in enumerate(groups.items()):
            act = ACTIONS[name]
            if n >= ROUND_MAX_ROWS:
                results += [_res(r, "deferred", "这一轮修的条数到上限了，可以再点一次「全部修一遍」") for r, _ in members]
                continue
            remaining = deadline - clock()
            if remaining < 30:
                results += [_res(r, "deferred", "这一轮的时间用完了（夜跑不拖过 07:00），可以点「现在修」") for r, _ in members]
                continue
            if act.account and (not allow_account or _risk_hold()):
                why = "号要人处理（风控 / 掉登录），碰号的修复先不跑；处理好账号后点「现在修」"
                for r, _ in members:
                    problems.annotate(r, repair_state="failed", repair_at=_iso(now_fn()), repair_note=why)
                    results.append(_res(r, "skipped", why))
                continue
            not_before = max((_parse(p.get("not_before")) for _, p in members if p.get("not_before")),
                             default=None)
            if not_before and now_fn() < not_before:
                why = f"离上次开这一篇不到 {ATTACHMENT_REOPEN_MIN} 分钟，{_hm(not_before)} 之后再开（别被限流）"
                results += [_res(r, "waiting", why) for r, _ in members]
                continue
            for r, _ in members:
                problems.annotate(r, repair_state="running", repair_at=_iso(now_fn()), repair_eta_min=act.minutes)
            timeout = min(remaining, max(120.0, act.minutes * 60 * 2 + 60))
            try:
                if act.argv is None:
                    code, err, timed_out = _reader_check(timeout)
                else:
                    code, err, timed_out = execute(act.argv(item or None), timeout)
            except Exception as exc:  # noqa: BLE001 - 一个动作炸了不带走这一轮
                code, err, timed_out = 1, errtext(exc), False
            folded = problems._fold(problems._read_rows())
            for r, _ in members:
                fresh = folded.get(r["key"])
                if fresh and not fresh.get("resolved_at") and code == 0 and not act.resolves_self:
                    problems.resolve(r["step"], r.get("item_id"), r["code"])
                    fresh = None
                if not fresh or fresh.get("resolved_at"):
                    results.append(_res(r, "resolved", f"已修好：{act.what}"))
                    continue
                if fresh.get("ts") != r.get("ts"):
                    why = str(fresh.get("reason") or "")[:100]  # 这次又登记了一回：用新原因
                else:
                    why = ("到了这一轮的时限还没跑完" if timed_out else _tail(err)
                           or ("跑完了但问题还在" if code == 0 else f"退出码 {code}"))
                note = f"已试：{act.what}（{now_fn():%H:%M}）；没好：{why}；下一步：{act.next_hint}"
                problems.annotate(r, repair_state="failed", repair_at=_iso(now_fn()), repair_note=note)
                results.append(_res(r, "unresolved", note))
    finally:
        _close_log(locals().get("log_id"), results)
        lock.__exit__(None, None, None)
    fixed = sum(1 for x in results if x["status"] == "resolved")
    left = len(results) - fixed
    if not results:
        msg = "没有要当场修的问题" if not key else "这条现在不用修"
        if not key:
            # 1103 作者（虚拟机）：修复区写「⚠ 1 件要你处理」，点了却回「没有要当场修的问题」——两边说的不是一回事：
            # 要你处理的（扫码 / 验证这类）本来就不归自动修。和「当前状态」同一个计数（problems.summary），照实说出来
            try:
                waiting = int(problems.summary().get("needs_human") or 0)
            except Exception:  # noqa: BLE001 - 计数读不到就只说没修的
                waiting = 0
            if waiting:
                msg = f"能自动修的没有；还有 {waiting} 件要你自己处理（扫码 / 验证这类，系统不替你点）：到「问题记录」里看是哪件"
    else:
        msg = f"自愈：修好 {fixed} 条" + (f"，还剩 {left} 条（每条都写了试过什么、为什么没好、下一步）" if left else "")
    return {"ok": left == 0, "ran": True, "fixed": fixed, "left": left, "message": msg, "results": results}


def _open_log() -> str | None:
    """10-04：自愈也进同步记录。面板点的 / 手动跑的这一轮自己开一行（来源「自愈」），修复子进程带着编号并进来；
    夜跑里的自愈轮已经有编号（包内夜跑）或有没收尾的夜跑行（仓外脚本）时并进那一行，不另开。记不上不挡修复。"""
    try:
        import os

        from . import synclog
        if os.environ.get(synclog.ENV_RUN):
            return None
        rows = synclog.load(limit=5)
        if any(not r.get("finished_at") for r in rows):
            return None  # 有一次同步还没收尾（夜跑正在跑这一轮）：不另开一行
        rid = synclog.begin("repair", own=True)
        if rid:
            os.environ[synclog.ENV_RUN] = rid
        return rid
    except Exception:  # noqa: BLE001
        return None


def _close_log(rid: str | None, results: list[dict[str, Any]]) -> None:
    try:
        import os

        from . import synclog
        for x in results:
            if x.get("status") == "unresolved":
                synclog.error("repair." + str(x.get("step") or ""), x.get("message") or "", "")
        if rid:
            os.environ.pop(synclog.ENV_RUN, None)
            synclog.flush()
            synclog.end(rid, exit_code=0)
        elif results:
            synclog.flush()
    except Exception:  # noqa: BLE001
        pass


def _iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def _res(row: dict[str, Any], status: str, message: str) -> dict[str, Any]:
    return {"key": row["key"], "step": row.get("step"), "item_id": row.get("item_id"), "status": status,
            "message": message}


def _not_runnable(row: dict[str, Any], p: dict[str, Any]) -> str:
    if p["kind"] == "wait":
        return f"要等到 {_hm(_parse(p['wait_until']))}：{p['why']}"
    if p["kind"] == "human":
        return "这条要你处理（风控 / 登录 / key），用它旁边的按钮"
    if p["kind"] == "manual":
        return "没有自动修复动作：" + p["next"]
    return "这条不是问题（没开 / 没配），不用修"
