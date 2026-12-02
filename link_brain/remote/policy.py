"""路径白名单：远程客户端能读到什么，全在这里定。

三道防护（照「只读根」的做法），任何一道不过就拒：
1. **规范形**：只收 vault 内的相对路径，`/` 分隔、逐段干净——拒绝空串、NUL、`\\`、`:`（盘符 / 备用数据流）、
   开头 `/`、空段、`.` / `..`、段尾的点或空格（Windows 会悄悄去掉）、设备名（CON / NUL …）。
   不做「帮你改对」：大小写 / 斜杠变体一律拒，客户端用 list / search 给出的原样路径。
2. **规则**（只看字符串）：
   - 永远禁止：任何以 `.` 开头的段（`.obsidian/**`、`.git`、`.env` …）、回收站（两种布局的都算）、
     归档根里除下面三种以外的一切（数据库、日志、problems.jsonl、catalog-data.json、raw、meta.json …）。
     1202 隐藏布局：**只精确放行当前布局的归档根**这一个点号段（它后面再有点号段照旧拒），不是当前布局的那个归档目录
     当内部目录拒；附件全文在可见的 `_attachments/<source>/<id>/全文/*.md`，只在隐藏布局下放行。
   - `@xhs`（小红书收藏库）开放：`Web/Xiaohongshu/**` 的笔记 + 每篇 `<归档根>/xiaohongshu/<id>/` 下的
     `derived/agent.md`（机读版）、`derived/attachments/*.md`（附件全文）、`notes.json`（批注）。
   - 用户加的文件夹：它下面的文本文件。
   - 库外的本机文件夹（设置里填绝对路径）：以虚拟路径 `@ext/<名字>/…` 出现，规则和库内文件夹完全一样
     （同样三道防护，第三道的「真路径」换成那个文件夹的真路径）；不收盘符根、家目录根、包含或位于 vault 内的路径。
   - 只读文本：`.md` / `.markdown` / `.txt`（外加上面那一个 notes.json）；`.txt` 文件名像密钥的也拒。
   - 图片（只给 read_asset，另走 `asset_rule`）：只开放 `@xhs` 每篇 `<归档根>/xiaohongshu/<id>/raw/vNNNN/assets/`
     下的 `.webp / .jpg / .jpeg / .png / .gif`（扩展名小写）。用户加的文件夹里的图片默认不开（`USER_FOLDER_IMAGES`）。
3. **文件系统**：`lstat` 必须是普通文件（不是符号链接 / 联接点）、只有一个硬链接；
   `realpath` 的结果必须和「vault 真路径 + 规范形」**逐字相等**——父目录里藏着链接 / 联接点、
   大小写不同、8.3 短名，都会让两者对不上而被拒。
"""

from __future__ import annotations

import os
import re
import stat
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

from .. import layout
from .config import XHS

EXT = "@ext"            # 库外文件夹的虚拟顶层

XHS_VISIBLE = "Web/Xiaohongshu"
XHS_SOURCE = "xiaohongshu"
# 两种布局的归档 / 回收站目录 + 隐藏布局的附件目录：不许整个开放（check_folder / 候选文件夹）
INTERNAL_TOP = set(layout.ARCHIVE_NAMES) | set(layout.TRASH_NAMES) | {layout.ATTACHMENTS_DIRNAME}
TEXT_EXT = {".md", ".markdown", ".txt"}
MAX_READ_BYTES = 30 * 1024 * 1024
IMAGE_EXT = {".webp": "image/webp", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif"}
USER_FOLDER_IMAGES = False      # 用户加的文件夹里的图片开不开：默认不开（待主审定）

_ID = r"[A-Za-z0-9_-]{1,64}"
_SRC = r"(?:xiaohongshu|bilibili)"   # 1101：B 站收藏也在收藏库里（recent 会列出来），机读版 / 原图同样开放
# 归档根之后的那段（归档根本身按当前布局单独核，见 Policy.archive_name）
_ARCHIVE_FILE = re.compile(rf"^{_SRC}/{_ID}/(derived/agent\.md|derived/attachments/[^/]+\.md|notes\.json)$")
_ARCHIVE_ASSET = re.compile(rf"^{_SRC}/{_ID}/raw/v[0-9]{{4}}/assets/[^/]+\.(webp|jpg|jpeg|png|gif)$")
_ARCHIVE_DIR = re.compile(rf"^({_SRC}(/{_ID}(/derived(/attachments)?)?)?)?$")
# 隐藏布局的附件全文（可见目录 _attachments/<source>/<id>/全文/*.md）：原件 pdf / docx 不是文本，照旧不开放
_ATT_FILE = re.compile(rf"^{_SRC}/{_ID}/{re.escape(layout.FULLTEXT_DIRNAME)}/[^/]+\.md$")
_ATT_DIR = re.compile(rf"^({_SRC}(/{_ID}(/{re.escape(layout.FULLTEXT_DIRNAME)})?)?)?$")
_RESERVED = re.compile(r"^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$", re.I)
_SECRETISH = re.compile(r"(api[-_ ]?key|secret|passw|token|credential|cookie|密码|密钥|口令)", re.I)


class Denied(Exception):
    """路径不给读。code 是给客户端看的短码，message 是一句人话（不回显任何路径以外的东西）。"""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def canonical(rel: object, *, allow_root: bool = False) -> str:
    """第一道：只认规范形，返回原样字符串；不合格抛 Denied。"""
    if not isinstance(rel, str):
        raise Denied("INVALID_PATH", "路径要是字符串")
    if rel == "":
        if allow_root:
            return ""
        raise Denied("INVALID_PATH", "路径不能为空")
    if len(rel) > 1024 or "\x00" in rel:
        raise Denied("INVALID_PATH", "路径不合法")
    if "\\" in rel:
        raise Denied("INVALID_PATH", "路径用 / 分隔，照 list / search 给出的原样写")
    if ":" in rel or rel.startswith("/") or rel.startswith("~"):
        raise Denied("INVALID_PATH", "只收 vault 里的相对路径，不收绝对路径")
    for seg in rel.split("/"):
        if seg in ("", ".", ".."):
            raise Denied("INVALID_PATH", "路径里不能有空段、. 或 ..")
        if seg != seg.strip() or seg.endswith("."):
            raise Denied("INVALID_PATH", "路径段不能以空格或点结尾")
        if _RESERVED.match(seg) or any(ord(ch) < 32 for ch in seg):
            raise Denied("INVALID_PATH", "路径不合法")
    return rel


@dataclass(frozen=True)
class Policy:
    root: Path              # vault 真路径（realpath 过）
    folders: tuple[str, ...]
    externals: tuple[tuple[str, str], ...] = ()   # 库外文件夹：(名字, 真路径)；在 folders 里以 "@ext/名字" 出现

    @property
    def ext_map(self) -> dict[str, str]:
        return dict(self.externals)

    def abspath(self, rel: str) -> Path:
        """规范形相对路径 → 磁盘路径（`@ext/名字/…` 换成库外文件夹）。只做映射，不做任何检查。"""
        segs = rel.split("/") if rel else []
        if segs and segs[0] == EXT:
            base = self.ext_map.get(segs[1]) if len(segs) > 1 else None
            if not base:
                raise Denied("NOT_SHARED", "不在开放的文件夹里")
            return Path(base).joinpath(*segs[2:])
        return self.root.joinpath(*segs) if segs else self.root

    def rel_for_abs(self, path: str) -> str | None:
        """本机绝对路径 → 规范形相对路径（vault 内或某个库外文件夹内）；都不在 → None。"""
        real = os.path.realpath(path)
        nreal = os.path.normcase(real)
        for label, base in [("", str(self.root))] + [(EXT + "/" + n, b) for n, b in self.externals]:
            nb = os.path.normcase(base)
            if nreal == nb:
                return label
            if nreal.startswith(nb.rstrip(os.sep) + os.sep):
                tail = real[len(base.rstrip(os.sep)) + 1:].replace("\\", "/")
                return (label + "/" + tail) if label else tail
        return None

    @classmethod
    def build(cls, vault: str | os.PathLike, folders: Iterable[str]) -> "Policy":
        root = Path(os.path.realpath(vault))
        keep: list[str] = []
        ext: list[tuple[str, str]] = []
        for f in folders:
            if f == XHS:
                keep.append(XHS)
                continue
            try:
                if is_external(f):
                    real = check_external(root, f)
                    if any(os.path.normcase(real) == os.path.normcase(b) for _, b in ext):
                        continue
                    label = external_label(real, {n for n, _ in ext})
                    ext.append((label, real))
                    keep.append(EXT + "/" + label)
                else:
                    keep.append(check_folder(root, f))
            except Denied:
                continue
        return cls(root=root, folders=tuple(dict.fromkeys(keep)), externals=tuple(ext))

    @property
    def xhs(self) -> bool:
        return XHS in self.folders

    # 1202：当前布局的归档根名（`_archive` / `._archive`）、隐藏布局下才有的可见附件目录
    @property
    def archive_name(self) -> str:
        return layout.names(self.root)[0]

    @property
    def xhs_archive(self) -> str:
        return f"{self.archive_name}/{XHS_SOURCE}"

    @property
    def attachments_open(self) -> bool:
        return self.xhs and layout.kind(self.root) == layout.HIDDEN

    def _archive_tail(self, segs: list[str]) -> str | None:
        """rel 在当前布局的归档根里 → 根后面那段（可能是 ""）；不在 → None。根后面再有点号段一律算不在（交给点号规则拒）。"""
        if segs[0] != self.archive_name or any(s.startswith(".") for s in segs[1:]):
            return None
        return "/".join(segs[1:])

    def _attachments_tail(self, segs: list[str]) -> str | None:
        if segs[0] != layout.ATTACHMENTS_DIRNAME or not self.attachments_open or any(s.startswith(".") for s in segs[1:]):
            return None
        return "/".join(segs[1:])

    @property
    def user_folders(self) -> tuple[str, ...]:
        return tuple(f for f in self.folders if f != XHS)

    def roots(self) -> list[str]:
        """开放的根（list 不给路径时列它们）。"""
        out: list[str] = []
        if self.xhs:
            out += [XHS_VISIBLE, self.xhs_archive]
        if self.attachments_open:
            out.append(f"{layout.ATTACHMENTS_DIRNAME}/{XHS_SOURCE}")
        out += [f for f in self.user_folders if f not in out]
        return out

    # —— 第二道：只看字符串 ——
    def file_rule(self, rel: str) -> None:
        segs = rel.split("/")
        tail = self._archive_tail(segs)
        if tail is not None:
            if self.xhs and _ARCHIVE_FILE.match(tail):
                return
            raise Denied("FORBIDDEN", "归档目录里只开放每篇的机读版、附件全文和批注")
        tail = self._attachments_tail(segs)
        if tail is not None:
            if _ATT_FILE.match(tail):
                return
            raise Denied("FORBIDDEN", "附件目录里只开放每篇附件的全文（.md）")
        if any(s.startswith(".") for s in segs):
            raise Denied("FORBIDDEN", "隐藏目录和文件（.obsidian 等）永远不开放")
        if segs[0] in INTERNAL_TOP:
            raise Denied("FORBIDDEN", "这个目录是程序内部状态，不开放")
        ext = os.path.splitext(segs[-1])[1].lower()
        if ext not in TEXT_EXT:
            raise Denied("NOT_TEXT", "只开放文本文件（.md / .markdown / .txt）")
        if ext == ".txt" and _SECRETISH.search(segs[-1]):
            raise Denied("FORBIDDEN", "文件名像密钥 / 口令文件，不开放")
        if self.xhs and rel.startswith(XHS_VISIBLE + "/"):
            return
        if any(rel.startswith(f + "/") for f in self.user_folders):
            return
        raise Denied("NOT_SHARED", "不在开放的文件夹里")

    def asset_rule(self, rel: str) -> None:
        """图片（read_asset）的第二道：只看字符串。和 file_rule 互不相通：图片路径 read 读不到，文本路径 read_asset 读不到。"""
        segs = rel.split("/")
        tail = self._archive_tail(segs)
        ext = os.path.splitext(segs[-1])[1]
        if any(s.startswith(".") for s in (segs if tail is None else segs[1:])):
            raise Denied("FORBIDDEN", "隐藏目录和文件（.obsidian 等）永远不开放")
        if ext not in IMAGE_EXT:
            raise Denied("NOT_IMAGE", "只开放图片（.webp / .jpg / .jpeg / .png / .gif，扩展名小写）")
        if tail is not None:
            if self.xhs and _ARCHIVE_ASSET.match(tail):
                return
            raise Denied("FORBIDDEN", "归档目录里只开放每篇收藏 raw/vNNNN/assets/ 下的原图")
        if segs[0] in INTERNAL_TOP:
            raise Denied("FORBIDDEN", "这个目录是程序内部状态，不开放")
        if USER_FOLDER_IMAGES and any(rel.startswith(f + "/") for f in self.user_folders):
            return
        raise Denied("NOT_SHARED", "只开放收藏对象里的图片（read 结果 images 给出的路径）")

    def dir_rule(self, rel: str) -> bool:
        """这个目录能不能在 list 里出现 / 被列（祖先目录也算，只露出通往开放文件夹的那一支）。"""
        if rel == "":
            return True
        segs = rel.split("/")
        tail = self._archive_tail(segs)
        if tail is not None:
            return self.xhs and bool(_ARCHIVE_DIR.match(tail))
        tail = self._attachments_tail(segs)
        if tail is not None:
            return bool(_ATT_DIR.match(tail))
        if any(s.startswith(".") for s in segs):
            return False
        if segs[0] in INTERNAL_TOP:
            return False
        for root in ([XHS_VISIBLE] if self.xhs else []) + list(self.user_folders):
            if rel == root or rel.startswith(root + "/") or root.startswith(rel + "/"):
                return True
        return False

    def inside_open_dir(self, rel: str) -> bool:
        """rel 本身在某个开放文件夹之内（而不只是它的祖先）。"""
        if self.xhs and (rel == XHS_VISIBLE or rel.startswith(XHS_VISIBLE + "/")):
            return True
        segs = rel.split("/")
        tail = self._archive_tail(segs)
        if self.xhs and tail is not None and _ARCHIVE_DIR.match(tail) and rel.startswith(self.xhs_archive):
            return True
        att = self._attachments_tail(segs)
        if att is not None and _ATT_DIR.match(att) and rel.startswith(f"{layout.ATTACHMENTS_DIRNAME}/{XHS_SOURCE}"):
            return True
        return any(rel == f or rel.startswith(f + "/") for f in self.user_folders)

    # —— 第三道：文件系统 ——
    def _real_ok(self, rel: str, want_dir: bool) -> Path:
        cand = self.abspath(rel)
        try:
            st = os.lstat(cand)
        except OSError:
            raise Denied("NOT_FOUND", "没有这个文件") from None
        if stat.S_ISLNK(st.st_mode) or _is_reparse(st):
            raise Denied("FORBIDDEN", "不跟随链接")
        if want_dir and not stat.S_ISDIR(st.st_mode):
            raise Denied("NOT_FOUND", "不是文件夹")
        if not want_dir:
            if not stat.S_ISREG(st.st_mode):
                raise Denied("NOT_FOUND", "不是普通文件")
            if getattr(st, "st_nlink", 1) > 1:
                raise Denied("FORBIDDEN", "不读有多个硬链接的文件")
        try:
            real = os.path.realpath(cand, strict=True)
        except (OSError, ValueError):
            raise Denied("NOT_FOUND", "没有这个文件") from None
        expected = str(cand)
        if real != expected:
            # 大小写变体、8.3 短名、父目录里的链接 / 联接点：真路径和规范形对不上
            raise Denied("FORBIDDEN", "路径和磁盘上的真实路径不一致（大小写 / 链接），照 list 给出的原样写")
        return cand

    def resolve_file(self, rel: object) -> Path:
        rel = canonical(rel)
        self.file_rule(rel)
        return self._real_ok(rel, want_dir=False)

    def resolve_asset(self, rel: object) -> Path:
        rel = canonical(rel)
        self.asset_rule(rel)
        return self._real_ok(rel, want_dir=False)

    def allowed_asset(self, rel: str) -> bool:
        """图片清单过滤用：规范形 + 规则（不碰磁盘）。"""
        try:
            canonical(rel)
            self.asset_rule(rel)
            return True
        except Denied:
            return False

    def resolve_dir(self, rel: object) -> tuple[str, Path]:
        rel = canonical(rel, allow_root=True)
        if not self.dir_rule(rel):
            raise Denied("NOT_SHARED", "不在开放的文件夹里")
        return rel, self._real_ok(rel, want_dir=True)

    def allowed_file(self, rel: str) -> bool:
        """搜索结果过滤用：规范形 + 规则（不碰磁盘）。"""
        try:
            canonical(rel)
            self.file_rule(rel)
            return True
        except Denied:
            return False


_LINK_TAGS = {0xA000000C, 0xA0000003}   # IO_REPARSE_TAG_SYMLINK / IO_REPARSE_TAG_MOUNT_POINT（联接点）


def _is_reparse(st: os.stat_result) -> bool:
    """符号链接 / 联接点。云盘占位文件（OneDrive 等）也是重解析点但不是链接，不拦——真跳走了第三道 realpath 也会拦。"""
    attrs = getattr(st, "st_file_attributes", 0) or 0
    if not attrs & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400):
        return False
    tag = getattr(st, "st_reparse_tag", None)
    return tag is None or tag in _LINK_TAGS


def check_folder(root: str | os.PathLike, rel: object) -> str:
    """用户在设置里加的文件夹：规范形、不是内部 / 隐藏目录、真实存在、不是链接（含父目录）。返回规范形。"""
    rel = canonical(rel)
    segs = rel.split("/")
    if any(s.startswith(".") for s in segs):
        raise Denied("FORBIDDEN", "隐藏目录（.obsidian 等）不能开放")
    if segs[0] in INTERNAL_TOP:
        raise Denied("FORBIDDEN", "归档 / 回收站 / 附件目录是程序内部目录，不能整个开放")
    root = Path(os.path.realpath(root))
    probe = Policy(root=root, folders=(rel,))
    probe._real_ok(rel, want_dir=True)
    return rel


def candidate_folders(root: str | os.PathLike, *, max_depth: int = 2, limit: int = 500) -> list[str]:
    """设置页「添加文件夹」的候选：vault 里现有的文件夹（不含隐藏 / 内部目录、不跟链接），按路径排序。"""
    root = Path(os.path.realpath(root))
    out: list[str] = []
    stack: list[tuple[str, int]] = [("", 0)]
    while stack and len(out) < limit:
        rel, depth = stack.pop()
        base = root.joinpath(*rel.split("/")) if rel else root
        try:
            entries = sorted(os.scandir(base), key=lambda e: e.name, reverse=True)
        except OSError:
            continue
        for e in entries:
            name = e.name
            if name.startswith(".") or (not rel and name in INTERNAL_TOP):
                continue
            try:
                if e.is_symlink() or not e.is_dir(follow_symlinks=False) or _is_reparse(e.stat(follow_symlinks=False)):
                    continue
            except OSError:
                continue
            child = f"{rel}/{name}" if rel else name
            try:
                canonical(child)
            except Denied:
                continue
            out.append(child)
            if depth + 1 < max_depth:
                stack.append((child, depth + 1))
    return sorted(out)[:limit]


def is_external(entry: object) -> bool:
    """设置里的一项是不是库外绝对路径（C:\\… / C:/… / \\\\server\\share / 以 / 开头的 POSIX 路径）。"""
    if not isinstance(entry, str):
        return False
    return bool(re.match(r"^[A-Za-z]:[\\/]", entry)) or entry.startswith("\\\\") or (os.name != "nt" and entry.startswith("/"))


def check_external(vault_root: str | os.PathLike, path: str) -> str:
    """库外文件夹：存在、是文件夹、本身不是链接 / 联接点、路径里没有隐藏段；不收盘符根 / 家目录根 / 和 vault 互相包含的。
    返回真路径（之后第三道防护按它逐字比对）。"""
    if not isinstance(path, str) or not path.strip() or "\x00" in path or len(path) > 1024:
        raise Denied("INVALID_PATH", "路径不合法")
    path = path.strip()
    try:
        st = os.lstat(path)
    except OSError:
        raise Denied("NOT_FOUND", "没有这个文件夹") from None
    if stat.S_ISLNK(st.st_mode) or _is_reparse(st):
        raise Denied("FORBIDDEN", "不开放链接 / 联接点，填它指向的真实文件夹")
    if not stat.S_ISDIR(st.st_mode):
        raise Denied("NOT_FOUND", "不是文件夹")
    real = os.path.realpath(path)
    parts = [p for p in re.split(r"[\\/]+", os.path.splitdrive(real)[1]) if p]
    if not parts:
        raise Denied("FORBIDDEN", "不能开放整个盘")
    if any(p.startswith(".") for p in parts):
        raise Denied("FORBIDDEN", "隐藏目录不能开放")
    nreal = os.path.normcase(real)
    if nreal == os.path.normcase(os.path.realpath(Path.home())):
        raise Denied("FORBIDDEN", "不能开放整个用户目录，选里面具体的文件夹")
    nv = os.path.normcase(os.path.realpath(vault_root))
    if nreal == nv or nreal.startswith(nv + os.sep):
        raise Denied("FORBIDDEN", "这个文件夹在库里：直接在库内文件夹里勾选")
    if nv.startswith(nreal.rstrip(os.sep) + os.sep):
        raise Denied("FORBIDDEN", "这个文件夹包含整个库（会绕过库内的规则），选更具体的文件夹")
    return real


def external_label(real: str, used: set[str]) -> str:
    base = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", os.path.basename(real.rstrip("\\/")) or "folder").strip(" .") or "folder"
    try:
        canonical(base)
    except Denied:
        base = "folder"
    label, n = base, 2
    while label in used:
        label, n = f"{base}-{n}", n + 1
    return label
