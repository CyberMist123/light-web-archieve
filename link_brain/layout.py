"""归档布局（1202）：可见 `_archive/` `_trash/` 和隐藏 `._archive/` `._trash/` 两种，按库里实际有哪个目录自动认。

- 可见布局（默认，新库也是它）：现状。手机经同步插件能读（RELEASE-BAR P7）。
- 隐藏布局（可选）：两个目录名前面加点，Obsidian 不再把几万个后台文件收进索引；对象内部 `source/id/raw/vNNNN/...`
  一点不变。附件原件和全文 md 挪到可见的 `_attachments/<source>/<id>/`，PDF 照旧用 Obsidian 自带查看器打开。
- 怎么认：库根下有 `._archive` 就是隐藏，有 `_archive` 就是可见，两个都没有 = 新库 = 可见；**两个都在 = 冲突**，
  后端拒绝写入（`storage.ensure_writable`），登记一条 `NEEDS_HUMAN.ARCHIVE_LAYOUT_CONFLICT`，插件状态栏提示。

这是全仓**唯一**写出这几个目录名的地方（另外只有迁移器 `archive_layout.py` 和测试）。别的代码一律经
`storage.archive_root()` / `trash_root()` / `archive_rel()` / `trash_rel()` / `attachments_dir()` 取路径，
数据库和 JSON 里存的旧前缀经 `rebase()` 换成当前布局再用。守卫在 `tests/test_guards.py`「写死的归档目录名」。
"""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path

VISIBLE = "visible"
HIDDEN = "hidden"
CONFLICT = "conflict"
LAYOUTS = (VISIBLE, HIDDEN)

# 布局 → (归档目录名, 回收站目录名)
DIRNAMES = {VISIBLE: ("_archive", "_trash"), HIDDEN: ("._archive", "._trash")}
ARCHIVE_NAMES = tuple(DIRNAMES[k][0] for k in LAYOUTS)
TRASH_NAMES = tuple(DIRNAMES[k][1] for k in LAYOUTS)
ATTACHMENTS_DIRNAME = "_attachments"     # 隐藏布局下附件原件的可见目录（库根下）
FULLTEXT_DIRNAME = "全文"                # 隐藏布局下附件全文：_attachments/<source>/<id>/全文/<doc_id>.md
CONFLICT_CODE = "NEEDS_HUMAN.ARCHIVE_LAYOUT_CONFLICT"

_TTL_S = 0.0                             # 两次 is_dir 只要几十微秒；不缓存，避免建库 / 切换布局后 2 秒内读到旧布局


class LayoutConflict(RuntimeError):
    """库里 `_archive` 和 `._archive` 同时在：不知道该写哪边，拒绝写入。"""

    code = CONFLICT_CODE

    def __init__(self, vault: Path | str | None = None):
        where = f"（{vault}）" if vault else ""
        super().__init__(f"收藏库里 {ARCHIVE_NAMES[0]} 和 {ARCHIVE_NAMES[1]} 同时存在{where}，程序不知道该用哪一份，"
                         "已停止写入：先用 archive-layout --dry-run 看清楚两边各有什么，留下一份后再继续")


def detect(vault: Path | str) -> str:
    """只看磁盘：visible / hidden / conflict。"""
    v = Path(vault)
    vis = (v / ARCHIVE_NAMES[0]).is_dir()
    hid = (v / ARCHIVE_NAMES[1]).is_dir()
    if vis and hid:
        return CONFLICT
    return HIDDEN if hid else VISIBLE


def kind(vault: Path | str) -> str:
    """当前布局：visible / hidden / conflict。"""
    return detect(vault)


def invalidate(vault: Path | str | None = None) -> None:
    """保留接口（现无进程内缓存）。"""
    return None


def names(vault: Path | str, layout: str | None = None) -> tuple[str, str]:
    """(归档目录名, 回收站目录名)。冲突时按可见布局给（只用于读；写由 storage.ensure_writable 拦）。"""
    k = layout or kind(vault)
    return DIRNAMES.get(k, DIRNAMES[VISIBLE])


def rebase(rel: str, vault: Path | str, layout: str | None = None) -> str:
    """库相对路径（正斜杠）里打头的归档 / 回收站目录名换成当前布局的；别的路径原样。
    数据库 / tombstones / 旧 JSON 里存的是写入时的布局，读的时候经它，迁移前后、回退后都能找到文件。"""
    s = str(rel or "")
    if not s:
        return s
    head, sep, tail = s.replace("\\", "/").partition("/")
    arc, trash = names(vault, layout)
    if head in ARCHIVE_NAMES:
        return arc + sep + tail
    if head in TRASH_NAMES:
        return trash + sep + tail
    return s


def is_archive_head(segment: str) -> bool:
    return segment in ARCHIVE_NAMES


def is_trash_head(segment: str) -> bool:
    return segment in TRASH_NAMES
