"""双向归档布局迁移器（1202）：`visible`（`_archive` / `_trash`）↔ `hidden`（`._archive` / `._trash` + `_attachments`）。

    python -m link_brain archive-layout --to hidden|visible [--dry-run] [--vault <路径>]

设计铁律（BRIEF §1.7）：
- **只改路径字段**：绝不对正文做全局字符串替换；用户批注、手写留言、Wiki 正文、笔记正文里讨论路径的文字一个字不动。
- **不碰媒体字节**：归档与回收站同卷 `os.rename`，附件逐文件同卷 `os.replace`，媒体字节原封不动。
- **执行前防并发**：检查 `~/.link-brain/locks/*.lock` 和当前归档里的运行中状态文件（sync / comments-fill / setup-run），
  有别的 `link_brain` 写入者活着就拒绝；执行中持有 `archive-layout` 文件锁并在库根留点号标记 `.lwa-archive-layout-migrating.json`。
- **库外日志 + 断点续跑**：每一步追加写进 `$LINK_BRAIN_HOME/layout-migrations/<run_id>.jsonl` 并 fsync；中途断掉后再跑一次
  同一方向会接着做完；反方向再跑一次即可回退，期间在目标布局下新收的收藏和批注一并迁回、不丢数据。
"""

from __future__ import annotations

import html
import json
import os
import posixpath
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote

from . import index as index_mod, layout, read, storage
from .errtext import errtext

LOCK_NAME = "archive-layout"
CONTENT_START = "<!-- link-brain:content:start -->"
CONTENT_END = "<!-- link-brain:content:end -->"
CACHE_HINT = (
    "首次打开 Obsidian 前请处理旧索引缓存，避免 Obsidian 核对数万条已移出文件时卡死 90 秒以上：\n"
    "  推荐做法：完全退出 Obsidian，把 Obsidian 应用数据目录里的 IndexedDB 文件夹改名留作备份"
    "（Windows 是 %APPDATA%\\obsidian\\IndexedDB），再正常打开（实测 1–2 秒就绪，插件信任、配置与工作区都保留；"
    "同一 Obsidian 里的其他库下次打开会顺手重建一次缓存）。\n"
    "  备选：在库切换器里移除本库再重新打开该文件夹（要再点一次信任插件）。"
)

# ---- 精确字段匹配正则（只认机器生成的路径字段，不扫普通正文） ----
_MEDIA_TAG_RE = re.compile(r"<(?:img|video|source|audio)\b[^>]*>", re.I)
_ATTR_RE = re.compile(r"""(\b(?:src|poster)\s*=\s*)(["'])((?:\.\./)+)(\.?_archive)/([^"']+)\2""", re.I)
_AGENT_WIKI_RE = re.compile(r"\[\[(\.?_archive)/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/derived/agent\.md\|机读版\]\]")
_AGENT_ANCHOR_RE = re.compile(
    r"""<a\s+class="lb-agent-link"\s+data-lb-agent="(\.?_archive)/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/derived/agent\.md">机读版</a>"""
)
_ATT_ORIG_VIS_RE = re.compile(r"\[\[_archive/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/attachments/([^\]|#^\r\n]+)\|([^\]\r\n]+)\]\]")
_ATT_ORIG_HID_RE = re.compile(r"\[\[_attachments/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/([^/\]|#^\r\n]+)\|([^\]\r\n]+)\]\]")
_ATT_ORIG_CODE_VIS_RE = re.compile(r"`_archive/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/attachments/([^`\r\n]+)`")
_ATT_ORIG_CODE_HID_RE = re.compile(r"`_attachments/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/([^/`\r\n]+)`")
_ATT_FT_VIS_RE = re.compile(r"\[\[_archive/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/derived/attachments/([^\]|#^\r\n]+\.md)\|全文\]\]")
_ATT_FT_HID_RE = re.compile(
    r"\[\[_attachments/([A-Za-z0-9_-]+)/([A-Za-z0-9_-]+)/"
    + re.escape(layout.FULLTEXT_DIRNAME)
    + r"/([^\]|#^\r\n]+\.md)\|全文\]\]"
)
_IMG_EMBED_IN_CONTENT_RE = re.compile(
    r"(!?\[\[)(\.?_archive)/((?:xiaohongshu|bilibili)/[A-Za-z0-9_-]+/(?:raw|derived)/[^\]|#^\r\n]+)(\]\])"
)
_FENCED_BLOCK_RE = re.compile(r"```(lb-page|dataviewjs)\r?\n.*?```", re.S)
_NOTEPATH_LB_RE = re.compile(r'^(notePath:\s*")(\.?_archive)/([^"]+")', re.M)
_NOTEPATH_DV_RE = re.compile(r'(const\s+notePath\s*=\s*lbPath\(")(\.?_archive)/([^"]+"\))')
_ANNOT_SCRIPT_DV_RE = re.compile(r'(adapter\.read\(lbPath\(")(\.?_archive)(/annotate-view\.js"\)\))')
_DV_ROOT_VIS_RE = re.compile(r'while \(lbRoot && !app\.vault\.getAbstractFileByPath\(lbRoot \+ "/_archive"\)\)')
_DV_ROOT_HID_RE = re.compile(r'while \(lbRoot && !\(await app\.vault\.adapter\.exists\(lbRoot \+ "/\._archive"\)\)\)')

# chat 历史里机器插入的配图嵌入（![[<arc>/<src>/<id>/raw/vNNNN/assets/...]] 或带 |宽 别名）
_CHAT_EMBED_RE = re.compile(
    r"(!\[\[)(\.?_archive)/((?:xiaohongshu|bilibili)/[A-Za-z0-9_-]+/raw/v[0-9]{4}/assets/[^\]|#^\r\n]+)((?:\|[^\]\r\n]*)?\]\])"
)
# agent.md 里的机器生成路径行
_AGENT_IMG_FOLDER_RE = re.compile(r"^(原图在 `)(\.?_archive)(/[^`]+`（)", re.M)
_AGENT_DOUBT_ORIG_RE = re.compile(r"(以原图为准。原图：)(\.?_archive)(/[^\s]+)")
_AGENT_ATT_LINE_RE = re.compile(r"^(- 附件：.*)$", re.M)
_AGENT_DOWN_LINK_RE = re.compile(r"(\[下载文件\]\()([^)\s]+)(\))")
_AGENT_FT_LINK_RE = re.compile(r"(\[附件正文 Markdown\]\()([^)\s]+)(\))")
# 用户文本里的引用扫描（仅用于 dry-run 报「迁移后仍会失效的引用」，绝不改写）
_USER_WIKI_ARC_RE = re.compile(r"!?\[\[(\.?_(?:archive|trash)/[^\]|#^\r\n]+)(?:[|#][^\]]*)?\]\]")
_USER_SRC_ARC_RE = re.compile(r"""\b(?:src|poster)\s*=\s*["']((?:\.\./)*\.?_(?:archive|trash)/[^"']+)["']""", re.I)


def _now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _same_volume(a: Path, b: Path) -> bool:
    """a 和 b 的已有最近祖先是否在同一个盘 / 分区（同卷 rename 才不复制媒体字节）。"""
    def anchor(p: Path) -> Path:
        cur = p.resolve()
        while not cur.exists() and cur != cur.parent:
            cur = cur.parent
        return cur
    pa, pb = anchor(a), anchor(b)
    if os.name == "nt":
        return os.path.splitdrive(str(pa))[0].casefold() == os.path.splitdrive(str(pb))[0].casefold()
    try:
        return pa.stat().st_dev == pb.stat().st_dev
    except OSError:
        return False


def _read_text_preserve_eol(path: Path) -> tuple[str, str]:
    raw = path.read_bytes().decode("utf-8")
    eol = "\r\n" if "\r\n" in raw else "\n"
    return raw.replace("\r\n", "\n"), eol


def _write_text_preserve_eol(path: Path, text: str, eol: str) -> None:
    out = text.replace("\n", "\r\n") if eol == "\r\n" else text
    storage.atomic_write_bytes(path, out.encode("utf-8"))


# ---------------------------------------------------------------------------
# 执行前并发检查：复用现有锁目录和状态文件
# ---------------------------------------------------------------------------

def _pid_alive(pid: Any, created: Any = None) -> bool:
    try:
        p = int(pid)
    except (TypeError, ValueError):
        return False
    if p <= 0 or p == os.getpid():
        return False
    state = storage.pid_state(p)
    if state == "dead":
        return False
    if created is not None:
        try:
            from . import procs
            now = procs.created_of(p)
            if now is not None and abs(now - float(created)) >= 1.0:
                return False
        except Exception:  # noqa: BLE001 - 查不到创建时间按 pid_state
            pass
    return True


def check_active_writers(vault: Path) -> list[dict[str, Any]]:
    """发现正在跑的其他 link_brain 写入者（复用 locks_dir/*.lock + 归档内运行状态文件 + 迁移标记）。"""
    active: list[dict[str, Any]] = []
    # 1. ~/.link-brain/locks/*.lock（storage.file_lock 写的所有具名锁）
    ldir = storage.locks_dir()
    if ldir.is_dir():
        for lf in sorted(ldir.glob("*.lock")):
            try:
                data = json.loads(lf.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(data, dict):
                continue
            pid = data.get("pid")
            if _pid_alive(pid):
                active.append({
                    "kind": "lock",
                    "name": lf.stem,
                    "pid": pid,
                    "owner": data.get("owner") or lf.stem,
                })
    # 2. 归档目录里的运行中状态文件（sync / comments-fill / setup-run）
    for arc_name in layout.ARCHIVE_NAMES:
        arc = vault / arc_name
        if not arc.is_dir():
            continue
        for fname, flag_key, flag_val in (
            ("sync-status.json", "state", "running"),
            ("comments-fill-status.json", "state", "running"),
            ("setup-run.json", "running", True),
        ):
            fp = arc / fname
            if not fp.is_file():
                continue
            try:
                st = json.loads(fp.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(st, dict) or st.get(flag_key) != flag_val:
                continue
            if _pid_alive(st.get("pid"), st.get("pid_created")):
                active.append({
                    "kind": "status",
                    "name": fname,
                    "pid": st.get("pid"),
                    "owner": st.get("trigger") or fname,
                })
    # 3. 迁移标记（另一个活着的迁移器进程）
    marker = vault / storage.MIGRATING_MARKER
    if marker.is_file():
        try:
            mk = json.loads(marker.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            mk = {}
        if isinstance(mk, dict) and _pid_alive(mk.get("pid")):
            active.append({
                "kind": "migrator",
                "name": storage.MIGRATING_MARKER,
                "pid": mk.get("pid"),
                "owner": "archive-layout",
            })
    return active


# ---------------------------------------------------------------------------
# 精确字段改写函数（全部为纯函数，便于单测和 dry-run 计数）
# ---------------------------------------------------------------------------

def _rewrite_topbar_callout(text: str, target_layout: str) -> tuple[str, int]:
    """只改 `> [!lb-topbar]` callout 里的机读版入口。"""
    lines = text.split("\n")
    out: list[str] = []
    in_topbar = False
    count = 0
    for line in lines:
        stripped = line.lstrip()
        if re.match(r"^>\s*\[!lb-topbar\]", stripped):
            in_topbar = True
            out.append(line)
            continue
        if in_topbar:
            if stripped.startswith(">"):
                if target_layout == layout.HIDDEN:
                    def to_anchor(m: re.Match) -> str:
                        nonlocal count
                        count += 1
                        rel = f"{layout.DIRNAMES[layout.HIDDEN][0]}/{m.group(2)}/{m.group(3)}/derived/agent.md"
                        return f'<a class="lb-agent-link" data-lb-agent="{html.escape(rel, quote=True)}">机读版</a>'
                    new_line = _AGENT_WIKI_RE.sub(to_anchor, line)
                else:
                    def to_wiki(m: re.Match) -> str:
                        nonlocal count
                        count += 1
                        rel = f"{layout.DIRNAMES[layout.VISIBLE][0]}/{m.group(2)}/{m.group(3)}/derived/agent.md"
                        return f"[[{rel}|机读版]]"
                    new_line = _AGENT_ANCHOR_RE.sub(to_wiki, line)
                out.append(new_line)
                continue
            in_topbar = False
        out.append(line)
    return "\n".join(out), count


def _rewrite_content_block(block: str, target_layout: str) -> tuple[str, int]:
    """只改 CONTENT_START..CONTENT_END 里的媒体属性、附件 callout 双链与预览嵌入。"""
    target_arc = layout.DIRNAMES[target_layout][0]
    count = 0

    def fix_tag(m: re.Match) -> str:
        nonlocal count
        def fix_attr(am: re.Match) -> str:
            nonlocal count
            if am.group(4) == target_arc:
                return am.group(0)
            count += 1
            return f"{am.group(1)}{am.group(2)}{am.group(3)}{target_arc}/{am.group(5)}{am.group(2)}"
        return _ATTR_RE.sub(fix_attr, m.group(0))

    block = _MEDIA_TAG_RE.sub(fix_tag, block)

    def fix_embed(m: re.Match) -> str:
        nonlocal count
        if m.group(2) == target_arc:
            return m.group(0)
        count += 1
        return f"{m.group(1)}{target_arc}/{m.group(3)}{m.group(4)}"

    block = _IMG_EMBED_IN_CONTENT_RE.sub(fix_embed, block)

    # 附件 callout `> [!link-brain-file]`
    lines = block.split("\n")
    out: list[str] = []
    in_att = False
    for line in lines:
        stripped = line.lstrip()
        if re.match(r"^>\s*\[!link-brain-file\]", stripped):
            in_att = True
            out.append(line)
            continue
        if in_att:
            if stripped.startswith(">"):
                nl = line
                if target_layout == layout.HIDDEN:
                    nl, n1 = _ATT_ORIG_VIS_RE.subn(
                        rf"[[{layout.ATTACHMENTS_DIRNAME}/\1/\2/\3|\4]]", nl
                    )
                    nl, n2 = _ATT_ORIG_CODE_VIS_RE.subn(
                        rf"`{layout.ATTACHMENTS_DIRNAME}/\1/\2/\3`", nl
                    )
                    nl, n3 = _ATT_FT_VIS_RE.subn(
                        rf"[[{layout.ATTACHMENTS_DIRNAME}/\1/\2/{layout.FULLTEXT_DIRNAME}/\3|全文]]", nl
                    )
                else:
                    nl, n1 = _ATT_ORIG_HID_RE.subn(
                        rf"[[{layout.DIRNAMES[layout.VISIBLE][0]}/\1/\2/attachments/\3|\4]]", nl
                    )
                    nl, n2 = _ATT_ORIG_CODE_HID_RE.subn(
                        rf"`{layout.DIRNAMES[layout.VISIBLE][0]}/\1/\2/attachments/\3`", nl
                    )
                    nl, n3 = _ATT_FT_HID_RE.subn(
                        rf"[[{layout.DIRNAMES[layout.VISIBLE][0]}/\1/\2/derived/attachments/\3|全文]]", nl
                    )
                count += n1 + n2 + n3
                out.append(nl)
                continue
            in_att = False
        out.append(line)
    return "\n".join(out), count


def _rewrite_annotate_blocks(text: str, target_layout: str) -> tuple[str, int]:
    """只改含 `annotate-view.js` 的 ```lb-page / ```dataviewjs 代码块里的路径字段。"""
    target_arc = layout.DIRNAMES[target_layout][0]
    count = 0

    def swap_block(m: re.Match) -> str:
        nonlocal count
        blk = m.group(0)
        if "annotate-view.js" not in blk:
            return blk
        orig = blk

        def rep_arc(pm: re.Match) -> str:
            nonlocal count
            if pm.group(2) == target_arc:
                return pm.group(0)
            count += 1
            return f"{pm.group(1)}{target_arc}/{pm.group(3)}" if not pm.group(3).startswith("/") else f"{pm.group(1)}{target_arc}{pm.group(3)}"

        blk = _NOTEPATH_LB_RE.sub(rep_arc, blk)
        blk = _NOTEPATH_DV_RE.sub(rep_arc, blk)
        blk = _ANNOT_SCRIPT_DV_RE.sub(rep_arc, blk)
        if m.group(1) == "dataviewjs":
            if target_layout == layout.HIDDEN:
                blk, n = _DV_ROOT_VIS_RE.subn(
                    'while (lbRoot && !(await app.vault.adapter.exists(lbRoot + "/._archive")))', blk
                )
            else:
                blk, n = _DV_ROOT_HID_RE.subn(
                    'while (lbRoot && !app.vault.getAbstractFileByPath(lbRoot + "/_archive"))', blk
                )
            count += n
        return blk if blk != orig else orig

    return _FENCED_BLOCK_RE.sub(swap_block, text), count


def rewrite_note_md(text: str, target_layout: str) -> tuple[str, int]:
    """只改一篇可见笔记（或回收站里的笔记副本）的机器路径字段，返回 (新文本, 改动字段数)。"""
    total = 0
    # 1. 页头 callout
    text, n = _rewrite_topbar_callout(text, target_layout)
    total += n
    # 2. 受管正文区（CONTENT_START..CONTENT_END）
    s = text.find(CONTENT_START)
    e = text.find(CONTENT_END, s) if s != -1 else -1
    if s != -1 and e != -1:
        end_idx = e + len(CONTENT_END)
        new_content, n = _rewrite_content_block(text[s:end_idx], target_layout)
        total += n
        if n:
            text = text[:s] + new_content + text[end_idx:]
    # 3. 批注块
    text, n = _rewrite_annotate_blocks(text, target_layout)
    total += n
    return text, total


def rewrite_agent_md(text: str, source: str, source_id: str, target_layout: str) -> tuple[str, int]:
    """只改机读版 agent.md 里机器生成的原图路径与附件链接。"""
    target_arc = layout.DIRNAMES[target_layout][0]
    count = 0

    def swap_arc(m: re.Match) -> str:
        nonlocal count
        if m.group(2) == target_arc:
            return m.group(0)
        count += 1
        return f"{m.group(1)}{target_arc}{m.group(3)}"

    text = _AGENT_IMG_FOLDER_RE.sub(swap_arc, text)
    text = _AGENT_DOUBT_ORIG_RE.sub(swap_arc, text)

    derived_rel = f"{target_arc}/{source}/{source_id}/derived"
    att_orig_rel = (
        f"{layout.ATTACHMENTS_DIRNAME}/{source}/{source_id}"
        if target_layout == layout.HIDDEN
        else f"{target_arc}/{source}/{source_id}/attachments"
    )
    att_ft_rel = (
        f"{layout.ATTACHMENTS_DIRNAME}/{source}/{source_id}/{layout.FULLTEXT_DIRNAME}"
        if target_layout == layout.HIDDEN
        else f"{target_arc}/{source}/{source_id}/derived/attachments"
    )

    def fix_att_line(lm: re.Match) -> str:
        nonlocal count
        line = lm.group(1)

        def fix_down(dm: re.Match) -> str:
            nonlocal count
            href = unquote(dm.group(2))
            if href.startswith(("http://", "https://")):
                return dm.group(0)
            fname = href.rsplit("/", 1)[-1]
            want = quote(posixpath.relpath(f"{att_orig_rel}/{fname}", derived_rel), safe="/.")
            if want == dm.group(2):
                return dm.group(0)
            count += 1
            return f"{dm.group(1)}{want}{dm.group(3)}"

        def fix_ft(fm: re.Match) -> str:
            nonlocal count
            href = unquote(fm.group(2))
            fname = href.rsplit("/", 1)[-1]
            want = quote(posixpath.relpath(f"{att_ft_rel}/{fname}", derived_rel), safe="/.")
            if want == fm.group(2):
                return dm.group(0)
            count += 1
            return f"{fm.group(1)}{want}{fm.group(3)}"

        line = _AGENT_DOWN_LINK_RE.sub(fix_down, line)
        line = _AGENT_FT_LINK_RE.sub(fix_ft, line)
        return line

    text = _AGENT_ATT_LINE_RE.sub(fix_att_line, text)
    return text, count


def _rebase_abs_or_rel_path(value: str, vault: Path, target_layout: str, *, attachment_kind: str | None = None) -> str:
    """把库相对路径或库内绝对路径里的归档 / 回收站 / 附件目录换成 target_layout。
    attachment_kind: None（普通归档/回收站路径）| 'orig'（附件原件）| 'fulltext'（附件全文 md）。"""
    if not isinstance(value, str) or not value:
        return value
    s = value
    is_abs = os.path.isabs(s) or bool(re.match(r"^[A-Za-z]:[\\/]", s))
    sep = "\\" if ("\\" in s and "/" not in s) else "/"
    v_str = str(vault.resolve())
    rel = None
    if is_abs:
        nv = os.path.normcase(v_str).rstrip("\\/") + os.sep
        ns = os.path.normcase(os.path.normpath(s))
        if not ns.startswith(nv):
            return value
        rel = os.path.normpath(s)[len(v_str.rstrip("\\/")) + 1:].replace("\\", "/")
    else:
        rel = s.replace("\\", "/")

    new_rel = _rebase_rel(rel, vault, target_layout, attachment_kind=attachment_kind)
    if new_rel == rel:
        return value
    if is_abs:
        tail = new_rel.replace("/", sep)
        base = v_str.rstrip("\\/")
        if sep == "/":
            base = base.replace("\\", "/")
        return base + sep + tail
    return new_rel


def _rebase_rel(rel: str, vault: Path, target_layout: str, *, attachment_kind: str | None = None) -> str:
    segs = rel.split("/")
    if not segs:
        return rel
    target_arc, target_trash = layout.DIRNAMES[target_layout]
    # 附件特殊互换：_archive/<src>/<id>/attachments/<f> ↔ _attachments/<src>/<id>/<f>
    #              _archive/<src>/<id>/derived/attachments/<f> ↔ _attachments/<src>/<id>/全文/<f>
    if attachment_kind == "orig" or (len(segs) >= 5 and segs[0] in layout.ARCHIVE_NAMES and segs[3] == "attachments"):
        if target_layout == layout.HIDDEN and len(segs) >= 5 and segs[0] in layout.ARCHIVE_NAMES and segs[3] == "attachments":
            return "/".join([layout.ATTACHMENTS_DIRNAME, segs[1], segs[2], *segs[4:]])
        if target_layout == layout.VISIBLE and len(segs) >= 4 and segs[0] == layout.ATTACHMENTS_DIRNAME and segs[3] != layout.FULLTEXT_DIRNAME:
            return "/".join([target_arc, segs[1], segs[2], "attachments", *segs[3:]])
    if attachment_kind == "fulltext" or (
        len(segs) >= 6 and segs[0] in layout.ARCHIVE_NAMES and segs[3] == "derived" and segs[4] == "attachments"
    ):
        if target_layout == layout.HIDDEN and len(segs) >= 6 and segs[0] in layout.ARCHIVE_NAMES and segs[3] == "derived" and segs[4] == "attachments":
            return "/".join([layout.ATTACHMENTS_DIRNAME, segs[1], segs[2], layout.FULLTEXT_DIRNAME, *segs[5:]])
        if target_layout == layout.VISIBLE and len(segs) >= 5 and segs[0] == layout.ATTACHMENTS_DIRNAME and segs[3] == layout.FULLTEXT_DIRNAME:
            return "/".join([target_arc, segs[1], segs[2], "derived", "attachments", *segs[4:]])
    if segs[0] in layout.ARCHIVE_NAMES:
        return "/".join([target_arc, *segs[1:]])
    if segs[0] in layout.TRASH_NAMES:
        return "/".join([target_trash, *segs[1:]])
    return rel


def _rewrite_attachment_records(records: Any, vault: Path, target_layout: str) -> int:
    if not isinstance(records, list):
        return 0
    n = 0
    for rec in records:
        if not isinstance(rec, dict):
            continue
        for key, kind in (("file", "orig"), ("markdown", "fulltext")):
            old = rec.get(key)
            if isinstance(old, str) and old:
                new = _rebase_abs_or_rel_path(old, vault, target_layout, attachment_kind=kind)
                if new != old:
                    rec[key] = new
                    n += 1
    return n


def _rewrite_chat_embeds(text: str, target_layout: str) -> tuple[str, int]:
    target_arc = layout.DIRNAMES[target_layout][0]
    n = 0
    def rep(m: re.Match) -> str:
        nonlocal n
        if m.group(2) == target_arc:
            return m.group(0)
        n += 1
        return f"{m.group(1)}{target_arc}/{m.group(3)}{m.group(4)}"
    return _CHAT_EMBED_RE.sub(rep, text), n


def rewrite_json_payload(kind: str, data: Any, vault: Path, target_layout: str) -> int:
    """就地改写结构化 JSON 的路径字段，返回改动字段数。绝不改用户正文和标题。"""
    n = 0
    if kind == "catalog-data" and isinstance(data, dict):
        for it in data.get("items") or []:
            if not isinstance(it, dict):
                continue
            for k in ("notes_path", "agent_md", "cover", "video"):
                old = it.get(k)
                if isinstance(old, str) and old:
                    new = _rebase_abs_or_rel_path(old, vault, target_layout)
                    if new != old:
                        it[k] = new
                        n += 1
            n += _rewrite_attachment_records(it.get("attachment_files"), vault, target_layout)
        return n

    if kind == "trash-data" and isinstance(data, dict):
        for it in data.get("items") or []:
            if not isinstance(it, dict):
                continue
            for k in ("trash_dir", "cover"):
                old = it.get(k)
                if isinstance(old, str) and old:
                    new = _rebase_abs_or_rel_path(old, vault, target_layout)
                    if new != old:
                        it[k] = new
                        n += 1
        return n

    if kind == "tombstone-row" and isinstance(data, dict):
        for k in ("trash_dir", "cover"):
            old = data.get(k)
            if isinstance(old, str) and old:
                new = _rebase_abs_or_rel_path(old, vault, target_layout)
                if new != old:
                    data[k] = new
                    n += 1
        return n

    if kind == "chat" and isinstance(data, dict):
        def fix_sources(srcs: Any) -> int:
            c = 0
            if not isinstance(srcs, list):
                return 0
            for s in srcs:
                if not isinstance(s, dict):
                    continue
                for k in ("cover", "agent_md", "notes_path", "video"):
                    old = s.get(k)
                    if isinstance(old, str) and old:
                        new = _rebase_abs_or_rel_path(old, vault, target_layout)
                        if new != old:
                            s[k] = new
                            c += 1
                c += _rewrite_attachment_records(s.get("attachments"), vault, target_layout)
            return c

        for key in ("turns", "entries", "messages"):
            rows = data.get(key)
            if not isinstance(rows, list):
                continue
            for row in rows:
                if not isinstance(row, dict):
                    continue
                n += fix_sources(row.get("sources"))
                # 只在回答内容 / 保存的报告里改机器生成的图片嵌入 ![[<arc>/<src>/<id>/raw/vNNNN/assets/...]]
                if row.get("role") != "user":
                    for ck in ("content", "text", "answer"):
                        old = row.get(ck)
                        if isinstance(old, str) and old:
                            new, cnt = _rewrite_chat_embeds(old, target_layout)
                            if cnt:
                                row[ck] = new
                                n += cnt
        n += fix_sources(data.get("sources"))
        return n

    if kind == "restore" and isinstance(data, dict):
        tables = data.get("tables")
        if isinstance(tables, dict):
            for row in tables.get("objects") or []:
                if isinstance(row, dict) and isinstance(row.get("object_dir"), str):
                    new = _rebase_abs_or_rel_path(row["object_dir"], vault, target_layout)
                    if new != row["object_dir"]:
                        row["object_dir"] = new
                        n += 1
            for row in tables.get("sources") or []:
                if isinstance(row, dict) and isinstance(row.get("raw_dir"), str):
                    new = _rebase_abs_or_rel_path(row["raw_dir"], vault, target_layout)
                    if new != row["raw_dir"]:
                        row["raw_dir"] = new
                        n += 1
        return n

    if kind == "locate":
        rows = data if isinstance(data, list) else ([data] if isinstance(data, dict) else [])
        for row in rows:
            if isinstance(row, dict) and isinstance(row.get("target"), str):
                new = _rebase_abs_or_rel_path(row["target"], vault, target_layout)
                if new != row["target"]:
                    row["target"] = new
                    n += 1
        return n

    if kind in ("wiki-meta", "selections") and isinstance(data, dict):
        # 预留：如未来含结构化对象路径字段则就地换，正文不动
        for list_key in ("items", "nodes", "pages", "selections"):
            rows = data.get(list_key)
            if isinstance(rows, list):
                for row in rows:
                    if not isinstance(row, dict):
                        continue
                    for k in ("agent_md", "notes_path", "cover", "object_dir"):
                        old = row.get(k)
                        if isinstance(old, str) and old:
                            new = _rebase_abs_or_rel_path(old, vault, target_layout)
                            if new != old:
                                row[k] = new
                                n += 1
        return n

    return 0


# ---------------------------------------------------------------------------
# 盘点要动的文件 + 失效引用核查
# ---------------------------------------------------------------------------

def _is_lwa_managed_note(text: str) -> bool:
    return (
        CONTENT_START in text
        or ("link_brain:" in text[:1500] and "item_id:" in text[:1500])
        or "annotate-view.js" in text
    )


def _iter_visible_notes(vault: Path) -> list[Path]:
    """扫描可见目录里的受管笔记（不碰归档目录、回收站、.obsidian、_attachments、PersonalWiki 正文）。"""
    skip_top = set(layout.ARCHIVE_NAMES) | set(layout.TRASH_NAMES) | {layout.ATTACHMENTS_DIRNAME, ".obsidian", ".git", ".trash"}
    out: list[Path] = []
    for child in sorted(vault.iterdir()):
        if child.name in skip_top or child.name.startswith("."):
            continue
        if child.is_file() and child.suffix.lower() == ".md":
            out.append(child)
        elif child.is_dir():
            for p in sorted(child.rglob("*.md")):
                if any(part.startswith(".") for part in p.relative_to(vault).parts):
                    continue
                out.append(p)
    return out


def _collect_attachment_moves(vault: Path, arc_dir: Path, target_layout: str) -> list[dict[str, str]]:
    """列出需要搬动的附件原件和全文 md（按当前磁盘位置，目标按 target_layout）。"""
    moves: list[dict[str, str]] = []
    if target_layout == layout.HIDDEN:
        if not arc_dir.is_dir():
            return moves
        for src_dir in sorted(p for p in arc_dir.iterdir() if p.is_dir()):
            for obj_dir in sorted(p for p in src_dir.iterdir() if p.is_dir()):
                if not (obj_dir / "meta.json").is_file() and not (obj_dir / "attachments").is_dir():
                    continue
                orig_dir = obj_dir / "attachments"
                if orig_dir.is_dir():
                    for f in sorted(orig_dir.iterdir()):
                        if f.is_file():
                            dst = vault / layout.ATTACHMENTS_DIRNAME / src_dir.name / obj_dir.name / f.name
                            moves.append({
                                "kind": "attachment_orig",
                                "from": f.relative_to(vault).as_posix(),
                                "to": dst.relative_to(vault).as_posix(),
                            })
                ft_dir = obj_dir / "derived" / "attachments"
                if ft_dir.is_dir():
                    for f in sorted(ft_dir.iterdir()):
                        if f.is_file():
                            dst = vault / layout.ATTACHMENTS_DIRNAME / src_dir.name / obj_dir.name / layout.FULLTEXT_DIRNAME / f.name
                            moves.append({
                                "kind": "attachment_fulltext",
                                "from": f.relative_to(vault).as_posix(),
                                "to": dst.relative_to(vault).as_posix(),
                            })
    else:
        att_root = vault / layout.ATTACHMENTS_DIRNAME
        target_arc_name = layout.DIRNAMES[layout.VISIBLE][0]
        if not att_root.is_dir():
            return moves
        for src_dir in sorted(p for p in att_root.iterdir() if p.is_dir()):
            for obj_dir in sorted(p for p in src_dir.iterdir() if p.is_dir()):
                for f in sorted(obj_dir.iterdir()):
                    if f.is_file():
                        dst = vault / target_arc_name / src_dir.name / obj_dir.name / "attachments" / f.name
                        moves.append({
                            "kind": "attachment_orig",
                            "from": f.relative_to(vault).as_posix(),
                            "to": dst.relative_to(vault).as_posix(),
                        })
                ft_dir = obj_dir / layout.FULLTEXT_DIRNAME
                if ft_dir.is_dir():
                    for f in sorted(ft_dir.iterdir()):
                        if f.is_file():
                            dst = vault / target_arc_name / src_dir.name / obj_dir.name / "derived" / "attachments" / f.name
                            moves.append({
                                "kind": "attachment_fulltext",
                                "from": f.relative_to(vault).as_posix(),
                                "to": dst.relative_to(vault).as_posix(),
                            })
    return moves


def _pre_rel_for_post(post_rel: str, vault: Path, current_layout: str, target_layout: str) -> Path:
    """dry-run 用：已知迁移后的库相对路径 post_rel，反推它在迁移前磁盘上的路径。"""
    if current_layout == target_layout:
        return vault / post_rel
    pre = _rebase_rel(post_rel, vault, current_layout)
    # 附件反向映射
    segs = post_rel.split("/")
    if target_layout == layout.HIDDEN and segs[0] == layout.ATTACHMENTS_DIRNAME and len(segs) >= 4:
        cur_arc = layout.DIRNAMES[current_layout][0]
        if len(segs) >= 5 and segs[3] == layout.FULLTEXT_DIRNAME:
            pre = "/".join([cur_arc, segs[1], segs[2], "derived", "attachments", *segs[4:]])
        else:
            pre = "/".join([cur_arc, segs[1], segs[2], "attachments", *segs[3:]])
    elif target_layout == layout.VISIBLE and len(segs) >= 5 and segs[0] == layout.DIRNAMES[layout.VISIBLE][0]:
        if segs[3] == "attachments":
            pre = "/".join([layout.ATTACHMENTS_DIRNAME, segs[1], segs[2], *segs[4:]])
        elif len(segs) >= 6 and segs[3] == "derived" and segs[4] == "attachments":
            pre = "/".join([layout.ATTACHMENTS_DIRNAME, segs[1], segs[2], layout.FULLTEXT_DIRNAME, *segs[5:]])
    return vault / pre


def _check_note_broken_refs(
    note_rel: str,
    new_text: str,
    vault: Path,
    current_layout: str,
    target_layout: str,
    *,
    is_managed: bool,
) -> list[dict[str, str]]:
    """检查一篇笔记迁移后的失效引用（目标磁盘不存在，或隐藏布局下仍留着指向点号目录的双链 / 未改写的用户手写引用）。"""
    broken: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()

    def add(ref: str, reason: str) -> None:
        key = (ref, reason)
        if key not in seen:
            seen.add(key)
            broken.append({"file": note_rel, "ref": ref, "reason": reason})

    def exists_after(rel_path: str) -> bool:
        p = _pre_rel_for_post(rel_path, vault, current_layout, target_layout)
        return p.exists() or (vault / rel_path).exists()

    # 检查受管区里的媒体和链接
    if is_managed:
        s = new_text.find(CONTENT_START)
        e = new_text.find(CONTENT_END, s) if s != -1 else -1
        content = new_text[s:e + len(CONTENT_END)] if s != -1 and e != -1 else ""
        note_dir = posixpath.dirname(note_rel)
        for m in _MEDIA_TAG_RE.finditer(content):
            for am in re.finditer(r"""\b(?:src|poster)\s*=\s*(["'])([^"']+)\1""", m.group(0), re.I):
                val = am.group(2)
                if val.startswith(("http://", "https://", "data:", "app:")):
                    continue
                resolved = posixpath.normpath(posixpath.join(note_dir, val))
                if not exists_after(resolved):
                    add(resolved, "迁移后目标媒体文件不存在")
        # 附件双链和机读版
        for m in re.finditer(r'data-lb-agent="([^"]+)"', new_text):
            if not exists_after(m.group(1)):
                add(m.group(1), "迁移后机读版文件不存在")
        for m in re.finditer(r"\[\[([^\]|#^\r\n]+)(?:[|#][^\]]*)?\]\]", new_text):
            target = m.group(1)
            head = target.split("/", 1)[0]
            if head in layout.ARCHIVE_NAMES or head in layout.TRASH_NAMES or head == layout.ATTACHMENTS_DIRNAME:
                if target_layout == layout.HIDDEN and head.startswith("."):
                    add(target, "隐藏布局下双链指向点号目录，Obsidian 无法解析")
                elif not exists_after(target):
                    add(target, "迁移后双链目标文件不存在")
    else:
        # 非受管笔记（用户自己的笔记 / PersonalWiki）：扫描是否手写了指向旧归档的链接
        old_arc = layout.DIRNAMES[current_layout][0]
        target_arc = layout.DIRNAMES[target_layout][0]
        if old_arc != target_arc:
            for rx in (_USER_WIKI_ARC_RE, _USER_SRC_ARC_RE):
                for m in rx.finditer(new_text):
                    ref = m.group(1).lstrip("./")
                    if ref.startswith(old_arc + "/"):
                        add(ref, "用户正文/Wiki里的手写归档引用，迁移器不自动改写")
    return broken


def _json_targets(arc_dir: Path, trash_dir: Path) -> list[tuple[Path, str]]:
    """当前归档与回收站里要改路径字段的 JSON / JSONL 文件清单。"""
    targets: list[tuple[Path, str]] = []
    for name, kind in (
        ("catalog-data.json", "catalog-data"),
        ("trash-data.json", "trash-data"),
        ("tombstones.jsonl", "tombstones-jsonl"),
        ("chat-session.json", "chat"),
        ("chat-archive.json", "chat"),
        ("wiki-meta.json", "wiki-meta"),
        ("selections.json", "selections"),
        ("locate-last.json", "locate"),
        ("locate-history.json", "locate"),
    ):
        p = arc_dir / name
        if p.is_file():
            targets.append((p, kind))
    ch_dir = arc_dir / "chat-history"
    if ch_dir.is_dir():
        for p in sorted(ch_dir.glob("*.json")):
            if p.name != "index.json":
                targets.append((p, "chat"))
    if trash_dir.is_dir():
        for p in sorted(trash_dir.glob("*/*/restore.json")):
            targets.append((p, "restore"))
    return targets


def _plan_json_file(path: Path, kind: str, vault: Path, target_layout: str) -> tuple[int, str | None]:
    """算一个 JSON/JSONL 文件要改几个字段，并给出改完后的文本（0 改动返回 None）。"""
    raw, eol = _read_text_preserve_eol(path)
    if kind == "tombstones-jsonl":
        lines = raw.split("\n")
        out_lines: list[str] = []
        total = 0
        for line in lines:
            if not line.strip():
                out_lines.append(line)
                continue
            try:
                row = json.loads(line)
            except ValueError:
                out_lines.append(line)
                continue
            c = rewrite_json_payload("tombstone-row", row, vault, target_layout)
            if c:
                total += c
                out_lines.append(json.dumps(row, ensure_ascii=False))
            else:
                out_lines.append(line)
        return total, ("\n".join(out_lines) if total else None)
    try:
        data = json.loads(raw)
    except ValueError:
        return 0, None
    c = rewrite_json_payload(kind, data, vault, target_layout)
    if not c:
        return 0, None
    # 尽量保持原文件缩进与尾换行，往返（可见 → 隐藏 → 可见）逐字节一致
    indent: int | None = 2
    m = re.search(r"\n( +)\"", raw)
    if m:
        indent = len(m.group(1))
    elif "\n" not in raw.rstrip("\n"):
        indent = None
    trailing = "\n" if raw.endswith("\n") else ""
    if indent is None:
        return c, json.dumps(data, ensure_ascii=False, separators=(",", ":")) + trailing
    return c, json.dumps(data, ensure_ascii=False, indent=indent) + trailing


def _count_db_changes(db_path: Path, vault: Path, target_layout: str) -> dict[str, int]:
    return index_mod.count_db_path_changes(db_path, vault, target_layout)


# ---------------------------------------------------------------------------
# 日志与主入口
# ---------------------------------------------------------------------------

class _MigrationLog:
    """库外 append-only 迁移日志（fsync 每一步）。"""

    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)

    def write(self, step: str, status: str, **extra: Any) -> None:
        rec = {"ts": _now_iso(), "step": step, "status": status, **extra}
        line = (json.dumps(rec, ensure_ascii=False) + "\n").encode("utf-8")
        with open(self.path, "ab") as fh:
            fh.write(line)
            fh.flush()
            os.fsync(fh.fileno())


def _write_marker(vault: Path, payload: dict[str, Any]) -> None:
    storage.write_json(vault / storage.MIGRATING_MARKER, payload)


def _clear_marker(vault: Path) -> None:
    try:
        (vault / storage.MIGRATING_MARKER).unlink(missing_ok=True)
    except OSError:
        pass


def _collect_dir_moves(vault: Path, target_layout: str) -> list[dict[str, str]]:
    other_layout = layout.VISIBLE if target_layout == layout.HIDDEN else layout.HIDDEN
    src_arc, src_trash = layout.DIRNAMES[other_layout]
    dst_arc, dst_trash = layout.DIRNAMES[target_layout]
    moves: list[dict[str, str]] = []
    if (vault / src_arc).is_dir() and not (vault / dst_arc).exists():
        moves.append({"kind": "archive_dir", "from": src_arc, "to": dst_arc})
    if (vault / src_trash).is_dir() and not (vault / dst_trash).exists():
        moves.append({"kind": "trash_dir", "from": src_trash, "to": dst_trash})
    return moves


def _plan(vault: Path, target_layout: str) -> dict[str, Any]:
    """只读盘点：要挪的目录、附件、要改的文件及字段数、迁移后仍会失效的引用。"""
    current = layout.detect(vault)
    cur_arc_name, cur_trash_name = layout.DIRNAMES[current if current in layout.LAYOUTS else layout.VISIBLE]
    arc_dir = vault / cur_arc_name
    trash_dir = vault / cur_trash_name

    dir_moves = _collect_dir_moves(vault, target_layout)
    att_moves = _collect_attachment_moves(vault, arc_dir, target_layout)

    file_changes: list[dict[str, Any]] = []
    broken_after: list[dict[str, str]] = []

    # 1. 可见笔记（+ 非受管用户笔记只做失效引用检查，不改）
    for md in _iter_visible_notes(vault):
        rel = md.relative_to(vault).as_posix()
        try:
            text, _ = _read_text_preserve_eol(md)
        except (OSError, UnicodeDecodeError):
            continue
        managed = _is_lwa_managed_note(text)
        if managed:
            new_text, cnt = rewrite_note_md(text, target_layout)
            if cnt:
                file_changes.append({"file": rel, "kind": "note_md", "fields": cnt})
            broken_after.extend(_check_note_broken_refs(rel, new_text, vault, current, target_layout, is_managed=True))
        else:
            broken_after.extend(_check_note_broken_refs(rel, text, vault, current, target_layout, is_managed=False))

    # 2. 回收站里的笔记副本（恢复后照常可用）
    if trash_dir.is_dir():
        for md in sorted(trash_dir.glob("*/*/notes/*.md")):
            rel = md.relative_to(vault).as_posix()
            try:
                text, _ = _read_text_preserve_eol(md)
            except (OSError, UnicodeDecodeError):
                continue
            _, cnt = rewrite_note_md(text, target_layout)
            if cnt:
                post_rel = layout.rebase(rel, vault, target_layout)
                file_changes.append({"file": post_rel, "kind": "trash_note_md", "fields": cnt})

    # 3. 机读版 agent.md
    if arc_dir.is_dir():
        for ag in sorted(arc_dir.glob("*/*/derived/agent.md")):
            obj_dir = ag.parent.parent
            try:
                text, _ = _read_text_preserve_eol(ag)
            except (OSError, UnicodeDecodeError):
                continue
            _, cnt = rewrite_agent_md(text, obj_dir.parent.name, obj_dir.name, target_layout)
            if cnt:
                post_rel = layout.rebase(ag.relative_to(vault).as_posix(), vault, target_layout)
                file_changes.append({"file": post_rel, "kind": "agent_md", "fields": cnt})

    # 4. 结构化 JSON / JSONL
    for jp, jkind in _json_targets(arc_dir, trash_dir):
        cnt, _ = _plan_json_file(jp, jkind, vault, target_layout)
        if cnt:
            post_rel = layout.rebase(jp.relative_to(vault).as_posix(), vault, target_layout)
            file_changes.append({"file": post_rel, "kind": jkind, "fields": cnt})

    # 5. index.db
    db_counts = _count_db_changes(arc_dir / "index.db", vault, target_layout)
    db_total = sum(db_counts.values())
    if db_total:
        target_arc_name = layout.DIRNAMES[target_layout][0]
        file_changes.append({"file": f"{target_arc_name}/index.db", "kind": "sqlite", "fields": db_total, "tables": db_counts})

    return {
        "vault": str(vault),
        "from_layout": current,
        "to_layout": target_layout,
        "dir_moves": dir_moves,
        "attachment_moves": att_moves,
        "file_changes": file_changes,
        "total_files_to_change": len(file_changes),
        "total_fields_to_change": sum(x["fields"] for x in file_changes),
        "broken_after": broken_after,
    }


def migrate(
    target_layout: str,
    *,
    vault: Path | None = None,
    dry_run: bool = False,
    log_dir: Path | None = None,
    _fail_after_step: str | None = None,
) -> dict[str, Any]:
    """执行归档布局迁移（或 dry-run 预演）。返回 CONVENTIONS §1 形状的 outcome 字典。"""
    if target_layout not in layout.LAYOUTS:
        return read.outcome({}, ok=False, code="PERMANENT.STEP_ARGS",
                            message=f"--to 只能是 hidden 或 visible，不能是 {target_layout!r}")
    v = Path(vault).resolve() if vault is not None else storage.vault_root()
    if not v.is_dir():
        return read.outcome({}, ok=False, code="PERMANENT.STEP_ARGS", message=f"找不到收藏库目录：{v}")

    current = layout.detect(v)
    if current == layout.CONFLICT:
        return read.outcome(
            {"vault": str(v), "from_layout": current, "to_layout": target_layout},
            ok=False,
            code=layout.CONFLICT_CODE,
            message=f"收藏库里 {layout.ARCHIVE_NAMES[0]} 和 {layout.ARCHIVE_NAMES[1]} 同时存在，拒绝自动迁移；请先人工核对留下一份",
        )

    # 并发写入者检查（dry-run 也报告，执行时严格拒绝）
    writers = check_active_writers(v)
    if writers and not dry_run:
        who = "、".join(f"{w['owner']}(pid={w['pid']})" for w in writers[:5])
        return read.outcome(
            {"active_writers": writers},
            ok=False,
            code="TRANSIENT.BUSY",
            message=f"发现其他 link_brain 写入者正在运行：{who}；请先停止它们再迁移",
        )

    if dry_run:
        plan = _plan(v, target_layout)
        plan["dry_run"] = True
        plan["active_writers"] = writers
        msg = (
            f"预演完成（{current} → {target_layout}）：目录移动 {len(plan['dir_moves'])} 项，"
            f"附件移动 {len(plan['attachment_moves'])} 项，修改文件 {plan['total_files_to_change']} 个"
            f"（{plan['total_fields_to_change']} 个路径字段），迁移后仍失效引用 {len(plan['broken_after'])} 处"
        )
        return read.outcome(plan, ok=True, message=msg)

    # 断点续跑信息：读取已有标记（如有），复用 log_file
    marker_path = v / storage.MIGRATING_MARKER
    prev_marker: dict[str, Any] = {}
    if marker_path.is_file():
        try:
            prev_marker = json.loads(marker_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            prev_marker = {}
    resumed = bool(prev_marker)
    run_id = datetime.now().strftime("%Y%m%d-%H%M%S") + f"-{os.getpid()}"
    ldir = Path(log_dir) if log_dir is not None else (storage.link_brain_home() / "layout-migrations")
    log_file = Path(prev_marker["log_file"]) if (resumed and prev_marker.get("log_file")) else (ldir / f"{run_id}-to-{target_layout}.jsonl")
    log = _MigrationLog(log_file)

    summary: dict[str, Any] = {
        "vault": str(v),
        "from_layout": prev_marker.get("from_layout") or current,
        "to_layout": target_layout,
        "resumed": resumed,
        "log_file": str(log_file),
        "dir_moves": [],
        "attachment_moves": 0,
        "notes_updated": 0,
        "note_fields_updated": 0,
        "agents_updated": 0,
        "json_files_updated": 0,
        "json_fields_updated": 0,
        "db_rows_updated": {"objects": 0, "sources": 0, "tombstones": 0},
        "cache_hint": CACHE_HINT,
    }

    # 拿迁移独占锁 + 设置环境变量允许自己绕过 MIGRATING_MARKER 闸
    old_env = os.environ.get("LINK_BRAIN_LAYOUT_MIGRATOR")
    os.environ["LINK_BRAIN_LAYOUT_MIGRATOR"] = "1"
    try:
        with storage.file_lock(LOCK_NAME, wait_s=0, owner=f"archive-layout:{target_layout}"):
            # 再次确认没有刚进来的写入者
            writers = check_active_writers(v)
            if writers:
                who = "、".join(f"{w['owner']}(pid={w['pid']})" for w in writers[:5])
                return read.outcome({"active_writers": writers}, ok=False, code="TRANSIENT.BUSY",
                                    message=f"发现其他 link_brain 写入者正在运行：{who}；请先停止它们再迁移")

            completed: list[str] = list(prev_marker.get("completed_steps") or []) if prev_marker.get("target") == target_layout else []
            marker_data = {
                "run_id": prev_marker.get("run_id") or run_id,
                "from_layout": summary["from_layout"],
                "target": target_layout,
                "log_file": str(log_file),
                "pid": os.getpid(),
                "started_at": prev_marker.get("started_at") or _now_iso(),
                "completed_steps": completed,
            }
            _write_marker(v, marker_data)
            log.write("start", "ok", vault=str(v), from_layout=summary["from_layout"],
                      to_layout=target_layout, resumed=resumed)

            def mark_done(step: str) -> None:
                if step not in completed:
                    completed.append(step)
                marker_data["completed_steps"] = completed
                _write_marker(v, marker_data)
                if _fail_after_step == step:
                    raise RuntimeError(f"simulated interruption after {step}")

            target_arc_name, target_trash_name = layout.DIRNAMES[target_layout]
            target_arc = v / target_arc_name
            target_trash = v / target_trash_name

            # ── Step 1: 同卷目录改名 ──
            for mv in _collect_dir_moves(v, target_layout):
                src_p, dst_p = v / mv["from"], v / mv["to"]
                if not _same_volume(src_p, dst_p):
                    raise OSError(f"跨分区移动不被允许：{src_p} -> {dst_p}")
                # 若存在 SQLite WAL，先只读/checkpoint 合回主库，确保改名干净
                if mv["kind"] == "archive_dir" and (src_p / "index.db").is_file():
                    _checkpoint_sqlite(src_p / "index.db")
                os.rename(src_p, dst_p)
                summary["dir_moves"].append(mv)
                log.write("rename_dir", "ok", **mv)
            mark_done("rename_dirs")

            # ── Step 2: 附件搬动（不改字节，同卷 replace） ──
            att_moves = _collect_attachment_moves(v, target_arc, target_layout)
            for mv in att_moves:
                src_p, dst_p = v / mv["from"], v / mv["to"]
                if not src_p.exists() or dst_p.exists():
                    continue
                if not _same_volume(src_p, dst_p):
                    raise OSError(f"跨分区移动附件不被允许：{src_p} -> {dst_p}")
                dst_p.parent.mkdir(parents=True, exist_ok=True)
                os.replace(src_p, dst_p)
                summary["attachment_moves"] += 1
                log.write("move_attachment", "ok", **mv)
            # 清理搬空后的旧附件空目录
            if target_layout == layout.HIDDEN and target_arc.is_dir():
                for obj in target_arc.glob("*/*"):
                    if obj.is_dir():
                        for sub in (obj / "attachments", obj / "derived" / "attachments"):
                            try:
                                sub.rmdir()
                            except OSError:
                                pass
            elif target_layout == layout.VISIBLE:
                att_root = v / layout.ATTACHMENTS_DIRNAME
                if att_root.is_dir():
                    for root_d, dirs, files in os.walk(att_root, topdown=False):
                        try:
                            Path(root_d).rmdir()
                        except OSError:
                            pass
            mark_done("move_attachments")

            # ── Step 3: 改写受管可见笔记（+ 回收站笔记副本）的路径字段 ──
            note_paths = _iter_visible_notes(v)
            if target_trash.is_dir():
                note_paths += sorted(target_trash.glob("*/*/notes/*.md"))
            for md in note_paths:
                try:
                    text, eol = _read_text_preserve_eol(md)
                except (OSError, UnicodeDecodeError):
                    continue
                if not _is_lwa_managed_note(text):
                    continue
                new_text, cnt = rewrite_note_md(text, target_layout)
                if cnt:
                    _write_text_preserve_eol(md, new_text, eol)
                    summary["notes_updated"] += 1
                    summary["note_fields_updated"] += cnt
                    log.write("rewrite_note", "ok", file=md.relative_to(v).as_posix(), fields=cnt)
            mark_done("rewrite_notes")

            # ── Step 4: 改写机读版 agent.md 的路径字段 ──
            if target_arc.is_dir():
                for ag in sorted(target_arc.glob("*/*/derived/agent.md")):
                    obj_dir = ag.parent.parent
                    try:
                        text, eol = _read_text_preserve_eol(ag)
                    except (OSError, UnicodeDecodeError):
                        continue
                    new_text, cnt = rewrite_agent_md(text, obj_dir.parent.name, obj_dir.name, target_layout)
                    if cnt:
                        _write_text_preserve_eol(ag, new_text, eol)
                        summary["agents_updated"] += 1
                        log.write("rewrite_agent", "ok", file=ag.relative_to(v).as_posix(), fields=cnt)
            mark_done("rewrite_agent_mds")

            # ── Step 5: 改写结构化 JSON / JSONL 路径字段 ──
            for jp, jkind in _json_targets(target_arc, target_trash):
                cnt, new_text = _plan_json_file(jp, jkind, v, target_layout)
                if cnt and new_text is not None:
                    _, eol = _read_text_preserve_eol(jp)
                    _write_text_preserve_eol(jp, new_text, eol)
                    summary["json_files_updated"] += 1
                    summary["json_fields_updated"] += cnt
                    log.write("rewrite_json", "ok", file=jp.relative_to(v).as_posix(), kind=jkind, fields=cnt)
            mark_done("rewrite_json_data")

            # ── Step 6: 更新 index.db 路径列 ──
            db_path = target_arc / "index.db"
            if db_path.is_file():
                conn = index_mod.connect(db_path)
                try:
                    summary["db_rows_updated"] = index_mod.migrate_db_paths(conn, v, target_layout)
                finally:
                    conn.close()
                log.write("rewrite_db", "ok", tables=summary["db_rows_updated"])
            mark_done("rewrite_db")

            # ── Step 6b: 顺手刷新已存在的页面脚本（避免旧库沿用写死旧目录名的旧编译脚本） ──
            summary["page_scripts_updated"] = _refresh_existing_page_scripts(target_arc)
            if summary["page_scripts_updated"]:
                log.write("refresh_page_scripts", "ok", count=summary["page_scripts_updated"])

            # ── Step 7: 清理迁移标记、完成 ──
            _clear_marker(v)
            log.write("finish", "ok", **{k: v_ for k, v_ in summary.items() if k != "cache_hint"})
            # 若此前登记过布局冲突问题，标已解决
            try:
                from . import problems
                problems.resolve("config", None, layout.CONFLICT_CODE)
            except Exception:  # noqa: BLE001
                pass

            msg = (
                f"归档布局已切换到 {target_layout}（目录移动 {len(summary['dir_moves'])}，附件移动 {summary['attachment_moves']}，"
                f"笔记 {summary['notes_updated']} 篇，机读版 {summary['agents_updated']} 篇，"
                f"数据文件 {summary['json_files_updated']} 份，DB {sum(summary['db_rows_updated'].values())} 行）"
            )
            return read.outcome(summary, ok=True, message=msg)
    except storage.LockBusy as exc:
        return read.outcome({}, ok=False, code="TRANSIENT.BUSY", message=str(exc))
    finally:
        if old_env is None:
            os.environ.pop("LINK_BRAIN_LAYOUT_MIGRATOR", None)
        else:
            os.environ["LINK_BRAIN_LAYOUT_MIGRATOR"] = old_env


def _refresh_existing_page_scripts(target_arc: Path) -> int:
    """若目标归档目录里已有生成好的页面脚本，则用当前版本资产就地刷新（不新建原本不存在的脚本，保合成单测往返逐字节一致）。"""
    if not target_arc.is_dir():
        return 0
    from . import catalog

    assets = Path(__file__).parent / "assets"
    page_lib = catalog._PAGE_LIB
    bundles = {
        catalog.CATALOG_SCRIPT_NAME: catalog._CATALOG_SCRIPT,
        catalog.STARRED_SCRIPT_NAME: catalog._STARRED_SCRIPT,
        catalog.CHAT_SCRIPT_NAME: catalog._CHAT_SCRIPT,
        catalog.WIKI_SCRIPT_NAME: catalog._WIKI_SCRIPT,
        "annotate-view.js": page_lib + "\n" + (assets / "annotate-view.js").read_text(encoding="utf-8"),
        "trash-page.js": page_lib + "\n" + (assets / "trash-view.js").read_text(encoding="utf-8") + "\n",
        "bili-pending-page.js": page_lib + "\n" + (assets / "bili-pending-view.js").read_text(encoding="utf-8") + "\n",
    }
    updated = 0
    for name, content in bundles.items():
        fp = target_arc / name
        if fp.is_file() and catalog._write_if_changed(fp, content):
            updated += 1
    return updated


def _checkpoint_sqlite(db_path: Path) -> None:
    try:
        conn = sqlite3.connect(str(db_path), timeout=5)
        try:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        finally:
            conn.close()
    except sqlite3.Error:
        pass


def add_parser(sub) -> None:
    p = sub.add_parser("archive-layout", help="切换归档布局（visible: _archive ↔ hidden: ._archive + _attachments）")
    p.add_argument("--to", dest="target_layout", required=True, choices=list(layout.LAYOUTS),
                   help="目标布局：hidden（移出 Obsidian 索引）或 visible（恢复可见布局）")
    p.add_argument("--dry-run", action="store_true", help="只预演，列出要动的文件和迁移后仍会失效的引用，不写任何东西")
    p.add_argument("--vault", default=None, help="收藏库路径（缺省用当前 LINK_BRAIN_VAULT / 默认库）")
    p.add_argument("--log-dir", default=None, help="迁移日志目录（缺省 ~/.link-brain/layout-migrations，位于库外）")


def run(args) -> int:
    vault = Path(args.vault).resolve() if getattr(args, "vault", None) else None
    log_dir = Path(args.log_dir).resolve() if getattr(args, "log_dir", None) else None
    try:
        res = migrate(args.target_layout, vault=vault, dry_run=bool(args.dry_run), log_dir=log_dir)
    except Exception as exc:  # noqa: BLE001
        reason = errtext(exc)
        read.dump_json(read.outcome({}, ok=False, code="TRANSIENT.STEP_CRASHED", message=f"迁移中断：{reason}"))
        print(f"迁移中断：{reason}（可再次运行同一命令从断点续跑）", file=sys.stderr)
        return read.EXIT_ERROR
    if res.get("ok") and not args.dry_run:
        print(CACHE_HINT, file=sys.stderr)
    elif not res.get("ok"):
        print(res.get("message") or "迁移失败", file=sys.stderr)
    read.dump_json(res)
    if res.get("ok"):
        return read.EXIT_OK
    if res.get("code") == layout.CONFLICT_CODE:
        return 5   # EXIT_NEEDS_HUMAN
    return read.EXIT_ERROR
