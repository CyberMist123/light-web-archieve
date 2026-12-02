"""vault 路径解析 + RAW 版本管理 + 原子写 + 跨入口文件锁（CONVENTIONS §6.4 / §6.5）。

RAW 不可变：`raw/v0001/` 一旦写完就不再打开写。任何修正写 `v0002`。
"""

from __future__ import annotations

import contextlib
import errno
import functools
import hashlib
import json
import os
import secrets
import shutil
import sys
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path

from . import INDEX_DB_NAME, VAULT_DIRNAME, VISIBLE_SUBDIR
from . import layout

ENV_VAULT = "LINK_BRAIN_VAULT"


def repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def link_brain_home() -> Path:
    """程序自己的状态目录：`$LINK_BRAIN_HOME`，默认 `~/.link-brain`（锁、日志、读取组件、用户配置都住这里）。"""
    return Path(os.environ.get("LINK_BRAIN_HOME") or str(Path.home() / ".link-brain"))


def user_config_path() -> Path:
    return link_brain_home() / "config.json"


_USER_CONFIG_CACHE: dict = {}


def user_config() -> dict:
    """`~/.link-brain/config.json`（第 5 批）：不属于某个 vault 的用户级设置，如 `vault`（收藏库位置）、
    `gemini_keys_cmd` / `gemini_keys_file`（夜跑精细识图的 key 来源）、`xhs_tool_dir`（读取组件目录）。
    没有文件 / 读不动 / 不是对象 = 空字典（fail-open）。按 mtime 缓存，vault_root() 频繁调用也不反复读盘。"""
    p = user_config_path()
    try:
        st = p.stat()
    except OSError:
        return {}
    key = (str(p), st.st_mtime_ns, st.st_size)
    if _USER_CONFIG_CACHE.get("key") == key:
        return dict(_USER_CONFIG_CACHE["data"])
    try:
        data = json.loads(p.read_text("utf-8-sig"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    _USER_CONFIG_CACHE.update(key=key, data=data)
    return dict(data)


def vault_root() -> Path:
    """vault 根目录（第 5 批：程序位置和收藏库位置解耦）。

    顺序：环境变量 LINK_BRAIN_VAULT → `~/.link-brain/config.json` 的 `vault` → 旧默认「程序目录/vault」
    （作者本机现状不变）。插件调用时总会传 LINK_BRAIN_VAULT；计划任务 / 命令行靠后两者。"""
    override = os.environ.get(ENV_VAULT)
    if override:
        return Path(override).resolve()
    configured = user_config().get("vault")
    if isinstance(configured, str) and configured.strip():
        return Path(os.path.expandvars(configured.strip())).expanduser().resolve()
    return repo_root() / VAULT_DIRNAME


def archive_root(vault: Path | None = None) -> Path:
    """归档根（1202）：可见布局 `vault/_archive`，隐藏布局 `vault/._archive`，按库里实际有哪个目录认（layout.kind）。
    后端所有归档路径都从这里（或下面几个薄包装）出，别再自己拼目录名。"""
    v = Path(vault) if vault is not None else vault_root()
    return v / layout.names(v)[0]


def trash_root(vault: Path | None = None) -> Path:
    """回收站根：`_trash` / `._trash`，跟着归档布局走。"""
    v = Path(vault) if vault is not None else vault_root()
    return v / layout.names(v)[1]


def archive_rel(vault: Path | None = None) -> str:
    """归档根的库相对写法（`_archive` / `._archive`）：拼进 catalog-data / 笔记 / 回收站记录这类库相对路径用。"""
    return layout.names(Path(vault) if vault is not None else vault_root())[0]


def trash_rel(vault: Path | None = None) -> str:
    return layout.names(Path(vault) if vault is not None else vault_root())[1]


def archive_layout(vault: Path | None = None) -> str:
    """'visible' / 'hidden' / 'conflict'。"""
    return layout.kind(Path(vault) if vault is not None else vault_root())


def vault_path(rel: str, vault: Path | None = None) -> Path:
    """库相对路径 → 绝对路径；打头的旧归档 / 回收站目录名换成当前布局（数据库、tombstones、旧 JSON 里存的路径读出来先过它）。"""
    v = Path(vault) if vault is not None else vault_root()
    return v / layout.rebase(rel, v)


def rel_in_layout(rel: str, vault: Path | None = None) -> str:
    """同上，只换前缀、返回库相对写法。"""
    return layout.rebase(rel, Path(vault) if vault is not None else vault_root())


MIGRATING_MARKER = ".lwa-archive-layout-migrating.json"   # 迁移器在库根留的运行标记（点号开头，Obsidian 不显示）


def ensure_writable(vault: Path | None = None) -> None:
    """写归档之前的闸（1202）：两种布局的目录同时在 → LayoutConflict；迁移器正在搬 → LayoutConflict 同码。
    CLI 入口统一调一次（cli.main），迁移器自己设 LINK_BRAIN_LAYOUT_MIGRATOR 跳过标记那一条。"""
    v = Path(vault) if vault is not None else vault_root()
    if layout.kind(v) == layout.CONFLICT:
        raise layout.LayoutConflict(v)
    if (v / MIGRATING_MARKER).exists() and not os.environ.get("LINK_BRAIN_LAYOUT_MIGRATOR"):
        err = layout.LayoutConflict(v)
        err.args = ("归档布局迁移正在进行（或上次中断没收尾）：等它做完，或再跑一次 archive-layout 接着做完",)
        raise err


def attachments_dir(source: str, source_id: str, *, fulltext: bool = False, vault: Path | None = None) -> Path:
    """附件原件 / 全文 md 放哪（1202）。下载、PDF / Word 转 Markdown、渲染、MCP、问收藏一律经它。
    - 可见布局（现状，不搬）：原件 `_archive/<source>/<id>/attachments/`，全文 `…/derived/attachments/`；
    - 隐藏布局：放可见目录，原件 `_attachments/<source>/<id>/`，全文 `_attachments/<source>/<id>/全文/`，
      笔记里照旧是 Obsidian 双链，PDF 用 Obsidian 自带查看器打开。"""
    v = Path(vault) if vault is not None else vault_root()
    if layout.kind(v) == layout.HIDDEN:
        base = v / layout.ATTACHMENTS_DIRNAME / source / source_id
        return base / layout.FULLTEXT_DIRNAME if fulltext else base
    obj = archive_root(v) / source / source_id
    return obj / "derived" / "attachments" if fulltext else obj / "attachments"


def attachments_dir_of(object_dir: Path, *, fulltext: bool = False) -> Path:
    """按对象目录（`<归档根>/<source>/<id>`）取附件目录：调用方手里只有 object_dir 时用。
    隐藏布局（`._archive/<source>/<id>`）走库根 `_attachments/`；可见布局或独立对象目录保留在对象目录内。"""
    o = Path(object_dir)
    if o.parent.parent.name == layout.DIRNAMES[layout.HIDDEN][0]:
        return attachments_dir(o.parent.name, o.name, fulltext=fulltext, vault=o.parent.parent.parent)
    return (o / "derived" / "attachments") if fulltext else (o / "attachments")


def attachments_rel(source: str, source_id: str, *, fulltext: bool = False, vault: Path | None = None) -> str:
    """附件目录的库相对写法（正斜杠）：渲染双链、MCP 路径用。"""
    v = Path(vault) if vault is not None else vault_root()
    return attachments_dir(source, source_id, fulltext=fulltext, vault=v).relative_to(v).as_posix()


def _move_children(src: Path, dst: Path) -> int:
    """src 下的文件逐个挪到 dst（同卷 rename，不重写字节）；目标已有同名文件的跳过（续跑时已挪过）。返回挪了几个。"""
    if not src.is_dir():
        return 0
    n = 0
    for f in sorted(src.iterdir()):
        if not f.is_file():
            continue
        target = dst / f.name
        if target.exists():
            continue
        dst.mkdir(parents=True, exist_ok=True)
        os.replace(f, target)
        n += 1
    return n


def _rmdir_empty_up(d: Path, stop: Path) -> None:
    """从 d 往上删空目录，到 stop（不含）为止。"""
    d, stop = Path(d), Path(stop)
    while d != stop and stop in d.parents:
        try:
            d.rmdir()
        except OSError:
            return
        d = d.parent


def export_attachments(source: str, source_id: str, dest_obj: Path, *, vault: Path | None = None) -> int:
    """隐藏布局：把这篇放在 `_attachments/<source>/<id>/` 的附件收回到一个对象目录里的可见布局位置
    （`attachments/`、`derived/attachments/`）。删进回收站时用：回收站里的对象永远是自带附件的完整一份，
    跟布局无关。可见布局下附件本来就在对象目录里，什么也不做。幂等。返回挪了几个文件。"""
    v = Path(vault) if vault is not None else vault_root()
    if layout.kind(v) != layout.HIDDEN:
        return 0
    full = attachments_dir(source, source_id, fulltext=True, vault=v)
    orig = attachments_dir(source, source_id, vault=v)
    n = _move_children(full, Path(dest_obj) / "derived" / "attachments")
    n += _move_children(orig, Path(dest_obj) / "attachments")
    _rmdir_empty_up(full, v)
    _rmdir_empty_up(orig, v)
    return n


def import_attachments(source: str, source_id: str, src_obj: Path, *, vault: Path | None = None) -> int:
    """export_attachments 的反向：隐藏布局下把对象目录里 `attachments/`、`derived/attachments/` 的文件
    挪到可见的 `_attachments/<source>/<id>/`（从回收站恢复、迁移到隐藏布局时用）。可见布局下不动。幂等。"""
    v = Path(vault) if vault is not None else vault_root()
    if layout.kind(v) != layout.HIDDEN:
        return 0
    o = Path(src_obj)
    n = _move_children(o / "attachments", attachments_dir(source, source_id, vault=v))
    n += _move_children(o / "derived" / "attachments", attachments_dir(source, source_id, fulltext=True, vault=v))
    for d in (o / "attachments", o / "derived" / "attachments"):
        try:
            d.rmdir()
        except OSError:
            pass
    return n


def index_db_path() -> Path:
    return archive_root() / INDEX_DB_NAME


def visible_dir(source: str | None = None) -> Path:
    """可见笔记目录。不传来源 = 小红书那层（`Web/Xiaohongshu`，老调用方不变）；传来源 → 来源自己声明的 `visible_subdir`
    （1029 B 站：`Web/Bilibili`），没声明的退回默认。"""
    if source:
        from . import sources
        try:
            sub = getattr(sources.get(source), "visible_subdir", None)
        except sources.SourceError:
            sub = None
        if sub:
            return vault_root().joinpath(*sub)
    return vault_root().joinpath(*VISIBLE_SUBDIR)


def visible_root() -> Path:
    """所有来源可见笔记的公共上层（`Web/`）：按 item_id 找用户改过名 / 挪过位置的笔记时从这里扫。"""
    return vault_root().joinpath(*VISIBLE_SUBDIR[:1])


def object_dir(source: str, source_id: str) -> Path:
    """`<归档根>/<source>/<source_id>/`（归档根见 archive_root）"""
    return archive_root() / source / source_id


def raw_dir(source: str, source_id: str, version: int) -> Path:
    return object_dir(source, source_id) / "raw" / version_name(version)


def derived_dir(source: str, source_id: str) -> Path:
    return object_dir(source, source_id) / "derived"


def version_name(version: int) -> str:
    return f"v{version:04d}"


STAGING_PREFIX = ".staging-"          # raw/.staging-<时间>-<pid>-<随机>/：写一半的 RAW，不是版本（点号开头，Obsidian 不显示）
STAGING_STALE_S = 6 * 3600            # 超过这么久没发布的暂存目录当作上次崩了留下的，下次同一篇入库 / 自愈时清掉


def version_dirs(source: str, source_id: str) -> dict[int, Path]:
    """raw/ 下所有名字是 vNNNN 的目录（含老代码留下的半截），号 → 路径。"""
    base = object_dir(source, source_id) / "raw"
    if not base.is_dir():
        return {}
    out: dict[int, Path] = {}
    for child in base.iterdir():
        if child.is_dir() and child.name.startswith("v") and child.name[1:].isdigit():
            out[int(child.name[1:])] = child
    return out


def is_complete_version(path: Path) -> bool:
    """一个版本目录算「完整」= manifest.json 在（1025 第二波 PR④：它在改名发布前就写好了，所以 vNNNN 一出现就是完整的）。"""
    return (path / "manifest.json").is_file()


def existing_versions(source: str, source_id: str) -> list[int]:
    """已有的**完整**版本号（升序）。1025 起只认带 manifest.json 的目录：老代码崩在下载中留下的半截 vNNNN 不算版本、
    不进 meta.versions、重建索引时也不收（它们一个字节都不动，doctor 报个数）。"""
    return sorted(v for v, p in version_dirs(source, source_id).items() if is_complete_version(p))


def incomplete_versions(source: str, source_id: str) -> list[int]:
    """老的半截版本目录（没有 manifest.json）。只报数，不动。"""
    return sorted(v for v, p in version_dirs(source, source_id).items() if not is_complete_version(p))


def next_version(source: str, source_id: str) -> int:
    """下一个版本号 = 所有 vNNNN 目录（含半截）里最大的 + 1：号码永不复用。"""
    dirs = version_dirs(source, source_id)
    return (max(dirs) + 1) if dirs else 1


def ensure_raw_dir(source: str, source_id: str, version: int) -> Path:
    """创建 raw/vNNNN/assets/ 并返回 raw 版本目录。已存在则拒绝（RAW 不可变）。
    （旧写法：先占号再往里写，崩了留半截。新代码用 stage_version + publish；ingest 的两处在第二波 PR⑤ 换。）"""
    ensure_writable()
    target = raw_dir(source, source_id, version)
    if target.exists():
        raise FileExistsError(f"RAW 版本已存在，不可覆写: {target}")
    (target / "assets").mkdir(parents=True)
    return target


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def _hardlink_replace(src_file: Path, dst_file: Path) -> bool:
    """将 dst_file 原子替换为指向 src_file 的硬链接；同一文件或不支持硬链接时返回 False。"""
    if not src_file.is_file() or not dst_file.is_file():
        return False
    try:
        s1 = src_file.stat()
        s2 = dst_file.stat()
    except OSError:
        return False
    if s1.st_size != s2.st_size or s1.st_dev != s2.st_dev:
        return False
    if s1.st_ino and s1.st_ino == s2.st_ino:
        return False
    tmp = dst_file.parent / f".hl-{os.getpid()}-{secrets.token_hex(4)}"
    try:
        os.link(src_file, tmp)
        os.replace(tmp, dst_file)
        return True
    except OSError:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        return False


def _raw_media_files(vdir: Path) -> list[Path]:
    """收集单个 raw/vNNNN 目录下可硬链接复用的媒体/附件文件（跳过 JSON 元数据）。"""
    out: list[Path] = []
    assets_dir = vdir / "assets"
    if assets_dir.is_dir():
        for fp in sorted(assets_dir.iterdir()):
            if fp.is_file():
                out.append(fp)
    for fp in sorted(vdir.iterdir()):
        if fp.is_file() and fp.suffix.lower() != ".json":
            out.append(fp)
    return out


def dedupe_staged_assets(source: str, source_id: str, staged_dir: Path) -> tuple[int, int]:
    """发布新 RAW 版本前，将与旧版本同体积且同 SHA-256 的媒体文件替换为硬链接复用。"""
    assets_dir = staged_dir / "assets"
    if not assets_dir.is_dir():
        return (0, 0)
    staged_files = [fp for fp in sorted(assets_dir.iterdir()) if fp.is_file()]
    if not staged_files:
        return (0, 0)
    staged_sizes = set()
    for fp in staged_files:
        try:
            sz = fp.stat().st_size
            if sz > 0:
                staged_sizes.add(sz)
        except OSError:
            continue
    if not staged_sizes:
        return (0, 0)

    obj = object_dir(source, source_id)
    by_size: dict[int, list[tuple[Path, str | None]]] = {}
    for _, vdir in sorted(version_dirs(source, source_id).items()):
        if not is_complete_version(vdir):
            continue
        manifest_shas: dict[Path, str] = {}
        try:
            man = json.loads((vdir / "manifest.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            man = {}
        for m in man.get("media") or []:
            if not isinstance(m, dict) or m.get("download_status") != "ok":
                continue
            sha = str(m.get("sha256") or "").strip().lower()
            rel = str(m.get("file") or "").strip()
            if not sha or not rel:
                continue
            resolved = (obj / rel) if rel.startswith("raw/") else (vdir / rel)
            manifest_shas[resolved.resolve()] = sha
        for fp in _raw_media_files(vdir):
            try:
                sz = fp.stat().st_size
            except OSError:
                continue
            if sz not in staged_sizes:
                continue
            by_size.setdefault(sz, []).append((fp, manifest_shas.get(fp.resolve())))

    if not by_size:
        return (0, 0)

    hashed_prior: dict[Path, str] = {}
    linked = 0
    saved = 0
    for new_f in staged_files:
        try:
            sz = new_f.stat().st_size
        except OSError:
            continue
        cands = by_size.get(sz)
        if not cands:
            continue
        try:
            new_sha = _sha256_file(new_f)
        except OSError:
            continue
        for old_f, man_sha in cands:
            if man_sha and man_sha != new_sha:
                continue
            old_sha = hashed_prior.get(old_f)
            if old_sha is None:
                try:
                    old_sha = _sha256_file(old_f)
                except OSError:
                    continue
                hashed_prior[old_f] = old_sha
            if old_sha == new_sha and _hardlink_replace(old_f, new_f):
                linked += 1
                saved += sz
                break
    return (linked, saved)


def dedupe_object_raw_assets(obj_dir: Path) -> tuple[int, int]:
    """扫描单个对象目录下所有已完成的 raw/vNNNN，将内容完全相同却多份落盘的文件转为硬链接。"""
    raw_root = obj_dir / "raw"
    if not raw_root.is_dir():
        return (0, 0)
    versions: list[tuple[int, Path]] = []
    for p in raw_root.iterdir():
        if p.is_dir() and p.name.startswith("v") and p.name[1:].isdigit() and is_complete_version(p):
            versions.append((int(p.name[1:]), p))
    if len(versions) < 2:
        return (0, 0)
    versions.sort(key=lambda kv: kv[0])

    # 先按字节数预筛选：在全部版本里只出现 1 次的体积绝无可能重复，免去大视频无效算 hash
    per_size: dict[int, int] = {}
    all_files: list[tuple[int, Path]] = []
    for _, vdir in versions:
        for fp in _raw_media_files(vdir):
            try:
                sz = fp.stat().st_size
            except OSError:
                continue
            if sz <= 0:
                continue
            per_size[sz] = per_size.get(sz, 0) + 1
            all_files.append((sz, fp))

    if not any(cnt >= 2 for cnt in per_size.values()):
        return (0, 0)

    seen: dict[tuple[int, str], tuple[Path, int]] = {}
    linked = 0
    saved = 0
    for sz, fp in all_files:
        if per_size.get(sz, 0) < 2:
            continue
        try:
            sha = _sha256_file(fp)
            ino = fp.stat().st_ino
        except OSError:
            continue
        key = (sz, sha)
        prev = seen.get(key)
        if prev is None:
            seen[key] = (fp, ino)
            continue
        canon_fp, canon_ino = prev
        if ino and canon_ino and ino == canon_ino:
            continue
        if _hardlink_replace(canon_fp, fp):
            linked += 1
            saved += sz
    return (linked, saved)


class Staging:
    """一次 RAW 写入的暂存目录（stage_version 给的）。往 `path` 里写全部文件，最后 `publish()` 一次改名成 vNNNN。"""

    def __init__(self, source: str, source_id: str, path: Path):
        self.source, self.source_id, self.path = source, source_id, path
        self.version: int | None = None

    @property
    def published(self) -> bool:
        return self.version is not None

    def publish(self, finalize=None, *, retries: int = 6) -> int:
        """发布：定版本号 → `finalize(version)`（返回 manifest 内容则由这里写成 manifest.json；返回 None 表示调用方已写好）
        → 原子改名成 raw/vNNNN。返回版本号。

        - 号 = 现有最大 vNNNN + 1（含半截，永不复用）；两个进程同时发布同一篇时后到的那个改名会撞上已存在的目录，
          重新取号再试（finalize 会再调一次，拿到新号）。
        - Windows 上目录被杀毒 / 同步软件短暂开着时 os.rename 会 PermissionError：稍等重试 `retries` 次，还不行就抛，
          暂存留着等下次清，meta 不动 = 这次没入库，如实报失败。
        - 改名前 manifest.json 必须在，不然抛 RuntimeError（防止又发出一个半截版本）。
        """
        if self.published:
            raise RuntimeError(f"这份暂存已经发布成 {version_name(self.version)}")
        if not self.path.is_dir():
            raise FileNotFoundError(f"暂存目录不在了：{self.path}")
        try:
            dedupe_staged_assets(self.source, self.source_id, self.path)
        except OSError:
            pass
        for attempt in range(max(1, retries) + 20):
            version = next_version(self.source, self.source_id)
            manifest = finalize(version) if finalize is not None else None
            if manifest is not None:
                write_json(self.path / "manifest.json", manifest)
            if not is_complete_version(self.path):
                raise RuntimeError("发布前 manifest.json 必须写好（RAW 版本一出现就得是完整的）")
            target = raw_dir(self.source, self.source_id, version)
            try:
                os.rename(self.path, target)
            except FileExistsError:
                continue                         # 别人刚发了这个号：重新取号
            except OSError as exc:
                if exc.errno in (getattr(errno, "ENOTEMPTY", -1), errno.EEXIST):
                    continue                     # POSIX 上目标目录已存在（非空）
                if isinstance(exc, PermissionError) and attempt < retries:
                    time.sleep(0.05 * (attempt + 1))
                    continue
                raise
            self.version = version
            return version
        raise RuntimeError(f"发布 RAW 版本一直撞号 / 被占：{self.path}")


def _staging_dirs(obj: Path) -> list[Path]:
    base = obj / "raw"
    try:
        return sorted(p for p in base.iterdir() if p.is_dir() and p.name.startswith(STAGING_PREFIX))
    except OSError:
        return []


def sweep_staging(obj: Path, *, older_than_s: float = STAGING_STALE_S, now: float | None = None) -> list[Path]:
    """清掉这篇对象 raw/ 下过期（mtime 早于 older_than_s）的暂存目录。返回清掉的；清不掉的（被占）留着下次。"""
    now = time.time() if now is None else now
    removed: list[Path] = []
    for p in _staging_dirs(obj):
        try:
            if now - p.stat().st_mtime < older_than_s:
                continue
            shutil.rmtree(p)
            removed.append(p)
        except OSError:
            continue
    return removed


@contextlib.contextmanager
def stage_version(source: str, source_id: str):
    """新 RAW 版本的写法（1025 第二波 PR④）：

        with storage.stage_version(src, sid) as stg:
            ... 往 stg.path 里写 source.json / assets / ...
            version = stg.publish(lambda v: manifest_for(v))   # 写 manifest.json → 改名成 vNNNN
        meta = storage.update_json(...)                           # ★ 提交点在 with 外或内都行

    退出 with 时没发布（抓取 / 下载中崩了、判重决定不写、抓的时候被删）→ 暂存目录整个删掉，磁盘上不留版本。
    进来时顺手清掉这篇 6 小时前的过期暂存。暂存目录不占版本号。
    """
    ensure_writable()
    obj = object_dir(source, source_id)
    sweep_staging(obj)
    (obj / "raw").mkdir(parents=True, exist_ok=True)
    name = f"{STAGING_PREFIX}{datetime.now().strftime('%Y%m%dT%H%M%S')}-{os.getpid()}-{secrets.token_hex(3)}"
    path = obj / "raw" / name
    (path / "assets").mkdir(parents=True)
    stg = Staging(source, source_id, path)
    try:
        yield stg
    finally:
        if not stg.published:
            shutil.rmtree(path, ignore_errors=True)


def probe_object(conn, source: str, source_id: str):
    """把「在不在索引 / 有没有 meta / 有没有墓碑 / 有哪些完整版本」查成一个 domain.Probe，交给 domain.lookup 判断。
    conn 是 index.connect() 给的；None 时只看磁盘（in_index / tombstoned 都当 False）。"""
    from . import domain
    in_index = tombstoned = False
    if conn is not None:
        try:
            item_id = domain.item_id(source, source_id)
        except ValueError:
            item_id = ""
        in_index = conn.execute("SELECT 1 FROM objects WHERE item_id = ?", (item_id,)).fetchone() is not None
        tombstoned = conn.execute("SELECT 1 FROM tombstones WHERE source = ? AND source_id = ?",
                                  (source, source_id)).fetchone() is not None
    return domain.Probe(in_index=in_index, has_meta=(object_dir(source, source_id) / "meta.json").is_file(),
                        tombstoned=tombstoned, complete_versions=tuple(existing_versions(source, source_id)))


def raw_health(root: Path | None = None) -> dict[str, int]:
    """全库扫一遍 raw/：几篇有老的半截版本、几个过期暂存目录（doctor 报数用；只读）。"""
    root = root or archive_root()
    half = stale = 0
    now = time.time()
    try:
        source_dirs = [d for d in root.iterdir() if d.is_dir() and not d.name.startswith((".", "_"))]
    except OSError:
        return {"objects_with_incomplete_versions": 0, "stale_staging_dirs": 0}
    for sd in source_dirs:
        try:
            objs = [o for o in sd.iterdir() if o.is_dir()]
        except OSError:
            continue
        for obj in objs:
            base = obj / "raw"
            try:
                children = list(base.iterdir())
            except OSError:
                continue
            if any(c.is_dir() and c.name.startswith("v") and c.name[1:].isdigit() and not is_complete_version(c) for c in children):
                half += 1
            for c in children:
                if c.is_dir() and c.name.startswith(STAGING_PREFIX):
                    try:
                        if now - c.stat().st_mtime >= STAGING_STALE_S:
                            stale += 1
                    except OSError:
                        pass
    return {"objects_with_incomplete_versions": half, "stale_staging_dirs": stale}


# 原子写替换一直被拒时允许「原地覆写」的派生文件（能整份重生成的）：页面（md / 页面脚本 / 样式）、
# 对象的 derived/ 下、_archive/ 根上的目录数据。其余（meta.json、notes.json、raw/、设置…）都是真相文件。
_IN_PLACE_SUFFIXES = {".md", ".js", ".css"}
_IN_PLACE_ARCHIVE_FILES = {"catalog-data.json", "trash-data.json", "problems-summary.json"}


def _is_index_file(p: Path) -> bool:
    """用户手写的 `索引.md`（库根默认名，或设置 indexFile 指的那份）：真相文件，不是能重生成的页面。"""
    if p.name == "索引.md":
        return True
    try:
        from .indextree import index_path
        return p.resolve() == index_path().resolve()
    except Exception:  # noqa: BLE001 - 设置读不动：只按默认名挡
        return False


def in_place_fallback_ok(path: Path) -> bool:
    p = Path(path)
    if p.suffix.lower() in _IN_PLACE_SUFFIXES:
        return not (p.suffix.lower() == ".md" and _is_index_file(p))  # 1024 返修：索引.md 不走原地覆写（复审 meta 中2）
    if "derived" in p.parent.parts:
        return True
    return layout.is_archive_head(p.parent.name) and p.name in _IN_PLACE_ARCHIVE_FILES


def atomic_write_bytes(path: Path, data: bytes) -> Path:
    """原子写（审计 io-11 / raw-1）：同目录临时文件 → fsync → os.replace。

    进程写到一半被杀（计划任务上限、lwa 超时、关 Obsidian 带走子进程）时，
    目标文件要么是旧的完整内容、要么是新的完整内容，不会留半截。
    Windows 上目标正被别的进程（Obsidian / 同步软件）短暂打开时 os.replace 会 PermissionError，稍等重试几次。
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        for attempt in range(6):
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                if attempt == 5:
                    # 1011：Obsidian 渲染进程会长期开着某些 md（不带 FILE_SHARE_DELETE），替换永远被拒——
                    # 目录页因此从 10-10 13:59 起一直没更新、夜跑 catalog 天天崩。退而原地覆写（它允许共享写）；
                    # 失去「不留半截」保证，所以只给能整份重生成的派生文件（1024：meta.json / notes.json 这些
                    # 真相文件写不上就抛错，由调用方如实报，不冒险留半截）。
                    if not path.exists() or not in_place_fallback_ok(path):
                        raise
                    with open(path, "r+b") as out:
                        out.write(data)
                        out.truncate()
                        out.flush()
                        os.fsync(out.fileno())
                    os.unlink(tmp)
                    break
                time.sleep(0.05 * (attempt + 1))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return path


def atomic_write_text(path: Path, text: str) -> Path:
    return atomic_write_bytes(path, text.encode("utf-8"))


def write_text_if_changed(path: Path, text: str) -> bool:
    """Only replace changed UTF-8 bytes; preserve mtime when content is identical."""
    try:
        if path.read_bytes() == text.encode("utf-8"):
            return False
    except FileNotFoundError:
        pass
    atomic_write_text(path, text)
    return True


def write_json(path: Path, payload) -> Path:
    return atomic_write_text(
        path, json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=False) + "\n"
    )


def read_json(path: Path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def read_jsonl(path: Path) -> tuple[list[dict], int]:
    """读 append-only jsonl：(各行 dict, 跳过的坏行数)。没有文件 = ([], 0)；别的 OSError 照抛。

    按字节读、逐行解码：写到一半崩了，行尾截在汉字中间，只丢那一行（和 JSON 坏行一样跳过并计数），
    不拖累整份文件。空行不算坏行；不是 dict 的行算坏行。"""
    try:
        data = Path(path).read_bytes()
    except FileNotFoundError:
        return [], 0
    rows: list[dict] = []
    bad = 0
    for raw in data.splitlines():
        if not raw.strip():
            continue
        try:
            row = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            bad += 1
            continue
        if isinstance(row, dict):
            rows.append(row)
        else:
            bad += 1
    return rows, bad


def obj_lock_name(item_id: str) -> str:
    """单篇锁的名字：同一篇的 meta.json 读改写都在这把锁里（1024）。"""
    return f"obj-{item_id}"


def update_json(path: Path, fn, *, lock_name: str, wait_s: float = 60, missing_ok: bool = False):
    """读改写一个 JSON 文件（1024）：拿锁 → 重读 → fn 改 → 原子写。返回写后的内容。

    fn(data) 原地改 data（也可以返回一个新 dict 代替）；**只改自己负责的键**，别拿手上的旧副本整份写回。
    内容没变就不写。文件不存在：missing_ok=False 抛 FileNotFoundError；True 则从 {} 开始。
    拿不到锁抛 LockBusy；写不上照原样抛（真相文件没有原地覆写退路）。"""
    path = Path(path)
    with file_lock(lock_name, wait_s=wait_s, owner=lock_name):
        try:
            data = read_json(path)
        except FileNotFoundError:
            if not missing_ok:
                raise
            data = {}
        before = json.dumps(data, ensure_ascii=False, sort_keys=True)
        result = fn(data)
        if result is not None:
            data = result
        if path.exists() and json.dumps(data, ensure_ascii=False, sort_keys=True) == before:
            return data
        write_json(path, data)
        return data


# ---------------------------------------------------------------------------
# 跨入口文件锁（CONVENTIONS §6.4）：O_EXCL 建锁文件 + 心跳 + 陈旧判定。
# 从 accounts.py 的账号锁抽出来；账号锁是它的一个实例（accounts.account_session）。
# 锁文件内容 = {pid, owner, started, heartbeat, heartbeat_ts}；同一进程可重入。
# 陈旧 = 持有进程确认已退出，或心跳停了 stale_s 秒（拒绝访问打不开的进程按心跳判，不当死）。
# ---------------------------------------------------------------------------

LOCK_STALE_SECONDS = 10 * 60
LOCK_HEARTBEAT_SECONDS = 60
_HELD: dict[str, dict] = {}
_HELD_GUARD = threading.Lock()


class LockBusy(RuntimeError):
    """wait_s 内拿不到锁。`holder` = 锁文件内容（pid / owner / started / heartbeat）。"""

    def __init__(self, name: str, holder: dict | None = None):
        self.name = name
        self.holder = holder or {}
        owner = self.holder.get("owner") or "别的任务"
        super().__init__(f"「{name}」正被「{owner}」占用，稍后再试")


def locks_dir() -> Path:
    """具名锁住这里：`$LINK_BRAIN_HOME/locks`（默认 ~/.link-brain/locks），不进 vault（vault 会被同步到别处）。"""
    return link_brain_home() / "locks"


def pid_state(pid) -> str:
    """'alive' / 'dead' / 'unknown'。只有确认进程不在了才是 dead。

    Windows 上 OpenProcess 失败不一定是进程没了：拒绝访问（别的用户 / 会话、提权进程）也会失败。
    那种情况算 unknown，交给心跳判陈旧，别把别人活着的锁当垃圾接管。"""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return "dead"
    if pid <= 0:
        return "dead"
    if os.name == "nt":
        import ctypes
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        h = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            err = ctypes.get_last_error()
            return "dead" if err == 87 else "unknown"  # 87 = ERROR_INVALID_PARAMETER：没有这个进程
        try:
            code = ctypes.c_ulong()
            if not k32.GetExitCodeProcess(h, ctypes.byref(code)):
                return "unknown"
            return "alive" if code.value == 259 else "dead"  # 259 = STILL_ACTIVE
        finally:
            k32.CloseHandle(h)
    try:
        os.kill(pid, 0)
        return "alive"
    except ProcessLookupError:
        return "dead"
    except OSError:
        return "unknown"


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


class FileLock:
    """一把具体的锁（一个锁文件）。进程内状态按路径登记在 _HELD 里，所以对象可以随用随建。"""

    def __init__(self, path: Path, *, name: str | None = None, stale_s: float | None = None,
                 heartbeat_s: float | None = None, pid_state_fn=None, poll_s: float = 0.5):
        self.path = Path(path)
        self.poll_s = poll_s  # 等锁时多久再试一次（账号锁一等就是几分钟，用 5 秒；目录重建这种秒级的用 0.5 秒）
        self.name = name or self.path.stem
        self.stale_s = LOCK_STALE_SECONDS if stale_s is None else stale_s
        self.heartbeat_s = LOCK_HEARTBEAT_SECONDS if heartbeat_s is None else heartbeat_s
        self.pid_state = pid_state_fn or pid_state
        self.key = os.path.normcase(os.path.abspath(str(self.path)))

    # -- 进程内状态 --
    def state(self) -> dict:
        with _HELD_GUARD:
            # 1024：mutex 是进程内的线程锁——重入只认「同一个线程」，别的线程在这里排队（远程服务多线程）
            return _HELD.setdefault(self.key, {"count": 0, "stop": None, "thread": None, "owner": "",
                                               "started": "", "lost": False, "mutex": threading.RLock()})

    @property
    def lost(self) -> bool:
        return bool(self.state().get("lost"))

    # -- 锁文件 --
    def read(self) -> tuple[str | None, dict | None]:
        try:
            raw = self.path.read_text("utf-8")
        except FileNotFoundError:
            return None, None
        except OSError:
            return "", None  # 正在被改写（Windows 上 replace 那一瞬）：当它还在
        try:
            data = json.loads(raw)
        except ValueError:
            return raw, None
        return raw, data if isinstance(data, dict) else None

    def is_stale(self, info: dict | None) -> bool:
        if not info:
            try:
                return time.time() - self.path.stat().st_mtime > 60  # 写坏的锁文件：放一分钟再当垃圾
            except OSError:
                return False
        pid = info.get("pid")
        if pid == os.getpid() and not self.state()["count"]:
            return True  # 本进程以前没放掉的
        if self.pid_state(pid) == "dead":
            return True
        beat = info.get("heartbeat_ts")
        if not isinstance(beat, (int, float)):
            try:
                beat = datetime.fromisoformat(str(info.get("heartbeat"))).timestamp()
            except ValueError:
                beat = 0
        return time.time() - beat > self.stale_s

    def holder(self) -> dict | None:
        """别的活进程正占着 → 锁内容；没人占 / 陈旧锁 / 本进程自己 → None。"""
        raw, info = self.read()
        if raw is None:
            return None
        if self.is_stale(info):
            return None
        if info and info.get("pid") == os.getpid():
            return None
        return info or {"owner": "另一个任务"}

    def _payload(self, owner: str, started: str) -> str:
        return json.dumps({"pid": os.getpid(), "owner": owner, "started": started,
                           "heartbeat": _now_iso(), "heartbeat_ts": time.time()}, ensure_ascii=False)

    def try_take(self, owner: str) -> bool:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        started = _now_iso()
        for _ in range(2):
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            except FileExistsError:
                raw, info = self.read()
                if raw is None:
                    continue  # 刚被放掉
                if not self.is_stale(info):
                    return False
                # 陈旧锁：先挪走再抢。os.rename 只有一个进程能成功；挪到手的内容和刚才判陈旧的不一样
                # （别人抢先换上了新锁）就原样放回去。
                aside = self.path.with_name(f"{self.path.name}.{os.getpid()}.stale")
                try:
                    os.rename(self.path, aside)
                except OSError:
                    return False
                try:
                    moved = aside.read_text("utf-8")
                except OSError:
                    moved = raw
                if moved != raw:
                    try:
                        os.rename(aside, self.path)
                    except OSError:
                        pass
                    return False
                aside.unlink(missing_ok=True)
                print(f"[lock] 接管陈旧的锁「{self.name}」（{(info or {}).get('owner')} pid={(info or {}).get('pid')}）",
                      file=sys.stderr)
                continue
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(self._payload(owner, started))
            self.state()["started"] = started
            return True
        return False

    def _heartbeat(self, stop: threading.Event, owner: str, every: float) -> None:
        while not stop.wait(every):
            raw, info = self.read()
            if raw == "":
                continue  # 正在被改写的那一瞬，下一拍再看
            if not info or info.get("pid") != os.getpid():
                # 锁被当成陈旧的接管了（笔记本睡过 10 分钟等）：不去抢回来，但标记 lost，让持有方停手。
                self.state()["lost"] = True
                print(f"[lock] 锁「{self.name}」被别的任务接管了：本任务做完手上这一步就停", file=sys.stderr)
                return
            try:
                atomic_write_text(self.path, self._payload(owner, self.state().get("started") or _now_iso()))
            except OSError:
                pass  # 这一拍没写上，陈旧判定的余量够下一拍补

    def release(self) -> None:
        st = self.state()
        stop = st.get("stop")
        if stop:
            stop.set()
        _, info = self.read()
        if info and info.get("pid") == os.getpid():
            try:
                self.path.unlink()
            except OSError:
                pass
        st.update(stop=None, thread=None, owner="", lost=False)

    # -- 1009：「我在等」标记。后台补跑这类可以晚点做的活拿锁前先看有没有别人在等，有就让（polite）。
    def _want_path(self, pid: int | None = None) -> Path:
        return self.path.with_name(f"{self.path.name}.want-{pid or os.getpid()}")

    def _announce(self, owner: str) -> Path | None:
        p = self._want_path()
        try:
            atomic_write_text(p, json.dumps({"pid": os.getpid(), "owner": owner, "ts": time.time()}, ensure_ascii=False))
            return p
        except OSError:
            return None

    def wanted_by_others(self) -> list[dict]:
        """别的活进程正在等这把锁（它们留了「我在等」标记）。死进程 / 两小时前的旧标记顺手清掉。"""
        out = []
        try:
            marks = list(self.path.parent.glob(self.path.name + ".want-*"))
        except OSError:
            return out
        for p in marks:
            try:
                info = json.loads(p.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            pid = info.get("pid") if isinstance(info, dict) else None
            if pid == os.getpid():
                continue
            ts = info.get("ts") if isinstance(info.get("ts"), (int, float)) else 0
            if self.pid_state(pid) == "dead" or time.time() - ts > 2 * 3600:
                try:
                    p.unlink()
                except OSError:
                    pass
                continue
            out.append(info)
        return out

    @contextlib.contextmanager
    def hold(self, owner: str = "", wait_s: float = 0, on_wait=None, *, polite: bool = False):
        """拿锁（同一进程可重入）。wait_s 内拿不到 → LockBusy。on_wait(holder, 剩余秒) 第一次要等时调一次。

        1009：要等的时候留一个「我在等」标记（拿到锁 / 放弃时撤掉）；polite=True（后台补跑）的一方看到别人的标记就先不抢、
        自己也不留标记——同步、夜跑、导入这些用户在等结果的活优先。"""
        owner = owner or f"pid {os.getpid()}"
        st = self.state()
        deadline = time.monotonic() + max(0.0, float(wait_s or 0))
        mutex = st["mutex"]
        told = False
        got = mutex.acquire(blocking=False)
        if not got and wait_s and wait_s > 0:
            # 同进程别的线程拿着：先告诉调用方「在等」（插件据此显示在等号），再排队等（1024 返修，复审 meta 低）
            if on_wait:
                on_wait({"pid": os.getpid(), "owner": st.get("owner") or "本进程的另一个任务",
                         "started": st.get("started", "")}, float(wait_s))
                told = True
            got = mutex.acquire(timeout=max(0.0, deadline - time.monotonic()))
        if not got:
            raise LockBusy(self.name, {"pid": os.getpid(), "owner": st.get("owner") or "本进程的另一个任务",
                                       "started": st.get("started", "")})
        try:
            with _HELD_GUARD:
                nested = bool(st["count"])
                if nested:
                    st["count"] += 1
            if nested:
                try:
                    yield self
                finally:
                    with _HELD_GUARD:
                        st["count"] -= 1
                return
            yield from self._hold_file(st, owner, deadline, None if told else on_wait, polite)
        finally:
            mutex.release()

    def _hold_file(self, st: dict, owner: str, deadline: float, on_wait, polite: bool):
        """本线程第一次拿：抢锁文件 + 起心跳（已在 mutex 里，同进程别的线程进不来）。"""
        told = False
        want: Path | None = None
        try:
            while not ((not polite or not self.wanted_by_others()) and self.try_take(owner)):
                left = deadline - time.monotonic()
                if left <= 0:
                    raise LockBusy(self.name, self.holder())
                if want is None and not polite:
                    want = self._announce(owner)
                if not told and on_wait:
                    on_wait(self.holder() or {}, left)
                    told = True
                time.sleep(min(self.poll_s, max(0.05, left)))
        finally:
            if want is not None:
                try:
                    want.unlink()
                except OSError:
                    pass
        stop = threading.Event()
        thread = threading.Thread(target=self._heartbeat, args=(stop, owner, self.heartbeat_s), daemon=True,
                                  name=f"lock-heartbeat-{self.name}")
        with _HELD_GUARD:
            st.update(count=1, stop=stop, thread=thread, owner=owner, lost=False)
        thread.start()
        try:
            yield self
        finally:
            with _HELD_GUARD:
                st["count"] = 0
            self.release()


def file_lock(name: str, wait_s: float = 0, *, owner: str = "", path: Path | None = None, **kw):
    """`with storage.file_lock("catalog-build", wait_s=120): ...`——跨进程互斥（同一进程可重入）。

    锁文件默认 `locks_dir()/<name>.lock`；wait_s 内拿不到抛 LockBusy。kw 透传给 FileLock（stale_s 等）。"""
    lock = FileLock(path or (locks_dir() / f"{name}.lock"), name=name, **kw)
    return lock.hold(owner or name, wait_s)


def locked(name: str, wait_s: float = 0):
    """装饰器版：整个函数在锁里跑（catalog.build 用：只在函数外面加一行，不动函数体）。"""
    def deco(fn):
        @functools.wraps(fn)
        def wrapper(*a, **k):
            with file_lock(name, wait_s=wait_s, owner=f"{fn.__module__}.{fn.__name__}"):
                return fn(*a, **k)
        return wrapper
    return deco
