"""`read` / `search` 子命令。

`read`：默认打印 `meta.json`；`--brief` 打印标题+概要（≤5 行；有小模型 summary 就用它，
没有则退回正文前 120 字）；
`--full` 打印整个 `derived/agent.md`（Lot 3）。
`search`：按标题/正文 LIKE 查询，每条一行 `item_id | title | 1行概要 | tags | 日期`。

`--json`：给主模型用的机器可读版（`catch` 也复用同一份 `item_payload`），
结构见 `docs/FORMAT.md` §10。
"""

from __future__ import annotations

import errno
import json
import os
import sys
from pathlib import Path
from typing import Any

from . import domain, index as index_mod, llm as llm_mod, storage
from .adapters import xiaohongshu as xhs

EXIT_OK = 0
EXIT_ERROR = 1


def dump_json(payload: Any) -> None:
    """机器可读输出统一走 stdout 的**原始字节**，按 UTF-8 编。

    Windows 控制台默认 GBK：`print()` 一碰到 emoji / ‼ 这种字（小红书标题里到处是）
    就 UnicodeEncodeError，调用方拿到的是崩溃而不是 JSON。写 buffer 绕开 locale。
    Obsidian 关掉后 stdout 管道可能已断开（BrokenPipeError / EPIPE / EINVAL）：静默收尾，不让退出崩溃。
    """
    line = json.dumps(payload, ensure_ascii=False) + "\n"
    try:
        buffer = getattr(sys.stdout, "buffer", None)
        if buffer is None:  # pytest 的 capsys 之类没有 buffer
            sys.stdout.write(line)
            return
        sys.stdout.flush()
        buffer.write(line.encode("utf-8"))
        buffer.flush()
    except OSError as exc:
        if isinstance(exc, BrokenPipeError) or exc.errno in (errno.EPIPE, errno.EINVAL):
            try:
                fd = sys.stdout.fileno()
                if isinstance(fd, int) and not isinstance(fd, bool) and fd >= 0:
                    devnull = os.open(os.devnull, os.O_WRONLY)
                    try:
                        os.dup2(devnull, fd)
                    finally:
                        os.close(devnull)
            except (OSError, ValueError, AttributeError):
                pass
            return
        raise


def outcome(payload: dict[str, Any] | None, *, ok: bool, message: str, code: str | None = None) -> dict[str, Any]:
    """CONVENTIONS §1 的统一外形（批次 D 地基）：在 payload 上补 ok / code / message，**不改旧键**（返回新 dict，不动原对象）。

    - ok：这次做成没有（和退出码一致：0 ↔ True；部分完成按 §1.2 也算 0）；
    - code：§2 的故障码，成功为空串；不传就沿用 payload 里已有的 code（RISK_HOLD 之类），都没有 = ''；
    - message：一句能直接给人看的话，插件 run() 结束提示只用它。
    新 CLI 的最后一行 JSON 一律 `dump_json(outcome(...))`：stdout 只有这一行，人话进度走 stderr，退出码 0 / 1 / 2。
    """
    base = dict(payload or {})
    existing = base.get("code")
    base["ok"] = bool(ok)
    base["code"] = str(code) if code is not None else (str(existing) if existing not in (None, "") else "")
    base["message"] = str(message or "")
    return base


def _one_line(text: str | None, limit: int = 120) -> str:
    text = (text or "").strip()
    text = " ".join(text.split())  # 折叠换行/空白成一行
    return text[:limit]


def _resolve_source_id(conn, target: str) -> tuple[str, str] | None:
    """target 是 item_id（`xhs-<id>`）或 URL/短链/分享文本 → `(source, source_id)`。"""
    parsed_id = domain.parse_item_id(target)
    if parsed_id:
        row = index_mod.get_object(conn, target)
        if row:
            return row["source"], row["source_id"]
        return parsed_id
    try:
        from . import sources
        found = sources.detect(target)   # 1029：小红书 / B 站都经来源接口认
        if found:
            parsed = found[0][0].parse(found[0][1])
            return parsed["source"], parsed["source_id"]
        parsed = xhs.parse_input(target)
        return xhs.SOURCE, parsed["note_id"]
    except Exception:  # noqa: BLE001 - 不是能解析的链接，就当作原始 item_id 再试一次
        return None


# --------------------------------------------------------------------------
# 机器可读的对象摘要（catch / read --brief --json 共用）
# --------------------------------------------------------------------------


def _attachments_payload(
    note: dict[str, Any], meta: dict[str, Any], source_key: str, source_id: str
) -> dict[str, Any]:
    """附件：一个总状态 + 每个附件一条（下过字节的给绝对路径）。"""
    from . import attachments as attachments_mod

    report = attachments_mod.inventory(storage.object_dir(source_key, source_id), meta)
    return {"status": report["status"], "items": report["files"], "missing": report["missing"]}


def item_payload(source_key: str, source_id: str, *, status: str | None = None) -> dict[str, Any]:
    """一个已归档对象 → 给主模型看的 dict。路径一律绝对路径（调用方 cwd 不确定）。

    `status` 是 `catch` 用来区分 new / hit 的；`read --json` 不传就没有这个键。
    """
    object_dir = storage.object_dir(source_key, source_id)
    meta = storage.read_json(object_dir / "meta.json")

    source_path = storage.raw_dir(source_key, source_id, meta["current_version"]) / "source.json"
    note = (storage.read_json(source_path).get("note") or {}) if source_path.exists() else {}

    extracted = llm_mod.extracted_data(llm_mod.load_extracted(source_key, source_id)) or {}
    summary = _one_line(extracted.get("summary") or note.get("body") or "", 120)

    visible_rel = meta.get("visible_note")
    visible_path: Path | None = storage.vault_root() / visible_rel if visible_rel else None
    if visible_path is not None and not visible_path.exists():
        visible_path = None

    tags: list[str] = []
    if visible_path is not None:
        # 可见 md 的 frontmatter 才是权威：原帖 hashtag + 小模型建议 + Owner 手写都在里面
        from .render import existing_tags

        tags = existing_tags(visible_path.read_text(encoding="utf-8"))
    if not tags:
        for tag in [*(note.get("hashtags") or []), *(extracted.get("tags") or [])]:
            if tag and tag not in tags:
                tags.append(tag)

    agent_md = object_dir / "derived" / "agent.md"

    payload: dict[str, Any] = {"item_id": meta["item_id"]}
    if status is not None:
        payload["status"] = status
    payload.update(
        title=meta.get("title"),
        summary=summary,
        tags=tags,
        kind=meta.get("kind"),
        visible_note=str(visible_path) if visible_path else None,
        agent_md=str(agent_md) if agent_md.exists() else None,
        attachments=_attachments_payload(note, meta, source_key, source_id),
        url=meta.get("canonical_url"),
    )
    # canonical 只当去重键；直接点它现在会 404（小红书要 xsec_token），
    # 所以再给一个能真正打开的地址，调用方要给人看链接就用这个
    from .render import source_open_url

    payload["open_url"] = source_open_url(note, meta)
    return payload


# --------------------------------------------------------------------------
# 子命令
# --------------------------------------------------------------------------


def run(args) -> int:
    as_json = getattr(args, "json", False)
    conn = index_mod.connect()
    try:
        resolved = _resolve_source_id(conn, args.target)
        if resolved is None:
            print(f"解析不出对象: {args.target}", file=sys.stderr)
            return EXIT_ERROR
        source, source_id = resolved
        object_dir = storage.object_dir(source, source_id)
        meta_path = object_dir / "meta.json"
        if not meta_path.exists():
            print(f"没有归档过: {args.target}", file=sys.stderr)
            return EXIT_ERROR
        meta = storage.read_json(meta_path)

        if getattr(args, "brief", False):
            if as_json:
                dump_json(item_payload(source, source_id))
                return EXIT_OK
            raw_dir = storage.raw_dir(source, source_id, meta["current_version"])
            source_path = raw_dir / "source.json"
            body = ""
            if source_path.exists():
                body = (storage.read_json(source_path).get("note") or {}).get("body") or ""
            extracted = llm_mod.extracted_data(llm_mod.load_extracted(source, source_id))
            summary = _one_line((extracted or {}).get("summary") or body, 120)
            title = meta.get("title") or "（无标题）"
            print(f"# {title}")
            print(summary or "（无概要）")
            return EXIT_OK

        if getattr(args, "full", False):
            agent_md_path = object_dir / "derived" / "agent.md"
            if not agent_md_path.exists():
                print(f"还没渲染过 agent.md（先跑 render {meta['item_id']}）", file=sys.stderr)
                return EXIT_ERROR
            text = agent_md_path.read_text(encoding="utf-8")
            if as_json:
                dump_json(
                    {
                        "item_id": meta["item_id"],
                        "agent_md": str(agent_md_path),
                        "markdown": text,
                    }
                )
                return EXIT_OK
            print(text)
            return EXIT_OK

        print(json.dumps(meta, ensure_ascii=False, indent=2))
        return EXIT_OK
    finally:
        conn.close()


def run_search(args) -> int:
    from .retrieval import search
    result = search(args.query, args.limit)
    if getattr(args, "json", False):
        dump_json(result)
    else:
        for row in result["results"]:
            print(f"{row['item_id']} | {row['title']} | {_one_line(row.get('summary'), 60)} | {','.join(row['tags']) or '(无)'} | {row['first_archived']}")
    return EXIT_OK
