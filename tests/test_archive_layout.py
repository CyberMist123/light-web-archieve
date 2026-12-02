"""1202 归档布局（可见 _archive / 隐藏 ._archive）：根函数、附件目录、冲突拒写、policy、渲染、回收恢复、MCP。
全部用合成数据，不碰真库。"""

from __future__ import annotations

import json
import os
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image

from link_brain import catalog, cli, index as index_mod, layout, mcp_tools, problems, remove, render, repair, storage
from link_brain.remote.config import XHS
from link_brain.remote.policy import Denied, Policy


def _png_bytes(color=(120, 160, 200), size=(20, 20)) -> bytes:
    buf = BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _mk_synthetic_item(vault: Path, source: str = "xiaohongshu", sid: str = "synth01", *, with_attachment: bool = True):
    obj = storage.object_dir(source, sid)
    raw = obj / "raw" / "v0001"
    (raw / "assets").mkdir(parents=True, exist_ok=True)
    img_name = "cover-001.png" if source == "bilibili" else "image-001.png"
    (raw / "assets" / img_name).write_bytes(_png_bytes())
    item_id = ("bili-" if source == "bilibili" else "xhs-") + sid
    meta = {
        "item_id": item_id,
        "source": source,
        "source_id": sid,
        "canonical_url": f"https://example.invalid/{source}/{sid}",
        "kind": "video" if source == "bilibili" else "image_post",
        "title": f"合成测试笔记 {sid}",
        "author": {"nickname": "测试作者", "user_id": "u001"},
        "published_at": "2026-01-01T00:00:00+00:00",
        "first_archived_at": "2026-01-02T00:00:00+00:00",
        "last_checked_at": "2026-01-02T00:00:00+00:00",
        "current_version": 1,
        "images_complete": True,
        "comments_complete": True,
        "attachments_status": "none",
    }
    source_doc = {
        "source": source,
        "source_id": sid,
        "note": {
            "title": meta["title"],
            "body": f"这是合成正文内容，关键词 synthword-{sid}。",
            "author": meta["author"],
            "hashtags": ["合成标签"],
            "attachments": [{"doc_id": "doc1", "name": "手册.pdf", "status": "downloaded"}] if with_attachment else [],
        },
        "comments": [],
    }
    manifest = {
        "version": 1,
        "media": [{"role": "video_cover" if source == "bilibili" else "note_image",
                   "file": f"raw/v0001/assets/{img_name}", "mime": "image/png",
                   "download_status": "ok", "width": 20, "height": 20}],
    }
    storage.write_json(obj / "meta.json", meta)
    storage.write_json(raw / "source.json", source_doc)
    storage.write_json(raw / "manifest.json", manifest)
    if with_attachment:
        att_dir = storage.attachments_dir(source, sid, vault=vault)
        att_dir.mkdir(parents=True, exist_ok=True)
        (att_dir / "手册.pdf").write_bytes(b"%PDF-1.4\n%synthetic\n")
        ft_dir = storage.attachments_dir(source, sid, fulltext=True, vault=vault)
        ft_dir.mkdir(parents=True, exist_ok=True)
        (ft_dir / "doc1.md").write_text("# 手册全文\n\n合成附件正文 attword。", encoding="utf-8")
        storage.write_json(obj / "attachments.json", {
            "files": [{"doc_id": "doc1", "name": "手册.pdf", "file": "手册.pdf", "bytes": 20, "sha256": "0" * 64}]
        })
    conn = index_mod.connect()
    try:
        index_mod.upsert_object(conn, meta, source_doc)
        index_mod.add_source_version(
            conn, item_id=item_id, version=1, raw_dir=raw,
            captured_at=meta["first_archived_at"], adapter="synthetic",
            input_url=meta["canonical_url"], input_kind="url", source_sha256="a" * 64,
        )
    finally:
        conn.close()
    return obj, meta


def test_layout_detect_and_roots(tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    vault.mkdir()
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))

    # 新库默认可见布局（P7 承诺）
    assert layout.kind(vault) == layout.VISIBLE
    assert storage.archive_root(vault) == vault / "_archive"
    assert storage.trash_root(vault) == vault / "_trash"
    assert storage.archive_rel(vault) == "_archive"
    assert storage.trash_rel(vault) == "_trash"

    # 仅 ._archive → 隐藏布局
    (vault / "._archive").mkdir()
    assert layout.kind(vault) == layout.HIDDEN
    assert storage.archive_root(vault) == vault / "._archive"
    assert storage.trash_root(vault) == vault / "._trash"
    assert storage.archive_rel(vault) == "._archive"
    assert storage.trash_rel(vault) == "._trash"
    assert layout.rebase("_archive/xiaohongshu/a", vault) == "._archive/xiaohongshu/a"
    assert layout.rebase("_trash/xiaohongshu/a", vault) == "._trash/xiaohongshu/a"
    assert layout.rebase("Web/Xiaohongshu/note.md", vault) == "Web/Xiaohongshu/note.md"

    # 两个都在 → 冲突
    (vault / "_archive").mkdir()
    assert layout.kind(vault) == layout.CONFLICT


def test_attachments_dir_both_layouts(tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    vault.mkdir()
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))

    # 可见布局保持原位
    assert storage.attachments_dir("xiaohongshu", "s1", vault=vault) == vault / "_archive" / "xiaohongshu" / "s1" / "attachments"
    assert storage.attachments_dir("xiaohongshu", "s1", fulltext=True, vault=vault) == vault / "_archive" / "xiaohongshu" / "s1" / "derived" / "attachments"
    assert storage.attachments_rel("xiaohongshu", "s1", vault=vault) == "_archive/xiaohongshu/s1/attachments"
    assert storage.attachments_rel("xiaohongshu", "s1", fulltext=True, vault=vault) == "_archive/xiaohongshu/s1/derived/attachments"
    obj_vis = vault / "_archive" / "xiaohongshu" / "s1"
    assert storage.attachments_dir_of(obj_vis) == vault / "_archive" / "xiaohongshu" / "s1" / "attachments"
    assert storage.attachments_dir_of(obj_vis, fulltext=True) == vault / "_archive" / "xiaohongshu" / "s1" / "derived" / "attachments"

    # 隐藏布局放可见的 _attachments/<source>/<id>/ 及 .../全文/
    (vault / "._archive").mkdir()
    assert storage.attachments_dir("xiaohongshu", "s1", vault=vault) == vault / "_attachments" / "xiaohongshu" / "s1"
    assert storage.attachments_dir("xiaohongshu", "s1", fulltext=True, vault=vault) == vault / "_attachments" / "xiaohongshu" / "s1" / "全文"
    assert storage.attachments_rel("xiaohongshu", "s1", vault=vault) == "_attachments/xiaohongshu/s1"
    assert storage.attachments_rel("xiaohongshu", "s1", fulltext=True, vault=vault) == "_attachments/xiaohongshu/s1/全文"
    obj_hid = vault / "._archive" / "xiaohongshu" / "s1"
    assert storage.attachments_dir_of(obj_hid) == vault / "_attachments" / "xiaohongshu" / "s1"
    assert storage.attachments_dir_of(obj_hid, fulltext=True) == vault / "_attachments" / "xiaohongshu" / "s1" / "全文"


def test_conflict_refuses_writes(tmp_path, monkeypatch, capsys):
    vault = tmp_path / "vault"
    (vault / "_archive").mkdir(parents=True)
    (vault / "._archive").mkdir(parents=True)
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))

    with pytest.raises(layout.LayoutConflict):
        storage.ensure_writable(vault)
    with pytest.raises(layout.LayoutConflict):
        catalog.build(vault)
    with pytest.raises(layout.LayoutConflict):
        storage.ensure_raw_dir("xiaohongshu", "s1", 1)

    rc = cli.main(["catalog"])
    assert rc == cli.EXIT_NEEDS_HUMAN
    out = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert out["ok"] is False
    assert out["code"] == layout.CONFLICT_CODE

    rows = problems.load()
    assert any(r["code"] == layout.CONFLICT_CODE for r in rows)
    plan = repair.plan(rows[0])
    assert plan["kind"] == "manual"

    # 只读 problems list 在冲突时仍可查
    rc_list = cli.main(["problems", "list"])
    assert rc_list == cli.EXIT_OK


def test_policy_visible_and_hidden(tmp_path):
    # 可见布局
    vis = tmp_path / "vis"
    (vis / "_archive" / "xiaohongshu" / "s1" / "derived" / "attachments").mkdir(parents=True)
    (vis / "_archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets").mkdir(parents=True)
    (vis / "_archive" / "xiaohongshu" / "s1" / "derived" / "agent.md").write_text("hi", encoding="utf-8")
    (vis / "_archive" / "xiaohongshu" / "s1" / "derived" / "attachments" / "d1.md").write_text("ft", encoding="utf-8")
    (vis / "_archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets" / "image-001.png").write_bytes(_png_bytes())
    p_vis = Policy.build(vis, [XHS])
    assert p_vis.allowed_file("_archive/xiaohongshu/s1/derived/agent.md")
    assert p_vis.allowed_file("_archive/xiaohongshu/s1/derived/attachments/d1.md")
    assert p_vis.allowed_asset("_archive/xiaohongshu/s1/raw/v0001/assets/image-001.png")
    assert not p_vis.allowed_file("._archive/xiaohongshu/s1/derived/agent.md")
    assert not p_vis.allowed_file("_attachments/xiaohongshu/s1/全文/d1.md")

    # 隐藏布局
    hid = tmp_path / "hid"
    (hid / "._archive" / "xiaohongshu" / "s1" / "derived").mkdir(parents=True)
    (hid / "._archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets").mkdir(parents=True)
    (hid / "._archive" / "bilibili" / "BV1test" / "derived").mkdir(parents=True)
    (hid / "._archive" / "bilibili" / "BV1test" / "raw" / "v0001" / "assets").mkdir(parents=True)
    (hid / "_attachments" / "xiaohongshu" / "s1" / "全文").mkdir(parents=True)
    (hid / "._trash" / "xiaohongshu" / "s1").mkdir(parents=True)
    (hid / ".obsidian").mkdir(parents=True)

    (hid / "._archive" / "xiaohongshu" / "s1" / "derived" / "agent.md").write_text("hi", encoding="utf-8")
    (hid / "._archive" / "xiaohongshu" / "s1" / "notes.json").write_text("{}", encoding="utf-8")
    (hid / "._archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets" / "image-001.png").write_bytes(_png_bytes())
    (hid / "._archive" / "bilibili" / "BV1test" / "derived" / "agent.md").write_text("bili", encoding="utf-8")
    (hid / "._archive" / "bilibili" / "BV1test" / "raw" / "v0001" / "assets" / "cover-001.png").write_bytes(_png_bytes())
    (hid / "_attachments" / "xiaohongshu" / "s1" / "全文" / "d1.md").write_text("ft", encoding="utf-8")
    (hid / "_attachments" / "xiaohongshu" / "s1" / "guide.pdf").write_bytes(b"%PDF-1.4")
    (hid / "._archive" / "index.db").write_bytes(b"sqlite")
    (hid / "._archive" / "xiaohongshu" / "s1" / ".env").write_text("SECRET=1", encoding="utf-8")
    (hid / "._trash" / "xiaohongshu" / "s1" / "note.md").write_text("trash", encoding="utf-8")
    (hid / ".obsidian" / "app.json").write_text("{}", encoding="utf-8")

    p_hid = Policy.build(hid, [XHS])
    assert p_hid.resolve_file("._archive/xiaohongshu/s1/derived/agent.md").is_file()
    assert p_hid.resolve_file("._archive/xiaohongshu/s1/notes.json").is_file()
    assert p_hid.resolve_file("._archive/bilibili/BV1test/derived/agent.md").is_file()
    assert p_hid.resolve_file("_attachments/xiaohongshu/s1/全文/d1.md").is_file()
    assert p_hid.resolve_asset("._archive/xiaohongshu/s1/raw/v0001/assets/image-001.png").is_file()
    assert p_hid.resolve_asset("._archive/bilibili/BV1test/raw/v0001/assets/cover-001.png").is_file()

    # 严守边界：其他点号段、数据库、.env、._trash、非文本附件、非当前布局 _archive 一律拒
    for bad in [
        ".obsidian/app.json",
        "._archive/index.db",
        "._archive/catalog-data.json",
        "._archive/xiaohongshu/s1/.env",
        "._archive/xiaohongshu/s1/meta.json",
        "._trash/xiaohongshu/s1/note.md",
        "_attachments/xiaohongshu/s1/guide.pdf",
        "_attachments/xiaohongshu/s1/.secret.md",
        "_archive/xiaohongshu/s1/derived/agent.md",
    ]:
        with pytest.raises(Denied):
            p_hid.resolve_file(bad)

    for bad_img in [
        "._archive/xiaohongshu/s1/raw/v0001/assets/.secret.png",
        "_archive/xiaohongshu/s1/raw/v0001/assets/image-001.png",
        "._trash/xiaohongshu/s1/cover.png",
    ]:
        with pytest.raises(Denied):
            p_hid.resolve_asset(bad_img)

    # 硬链接仍拒绝
    hl = hid / "._archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets" / "image-002.png"
    os.link(hid / "._archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets" / "image-001.png", hl)
    with pytest.raises(Denied) as ei:
        p_hid.resolve_asset("._archive/xiaohongshu/s1/raw/v0001/assets/image-002.png")
    assert ei.value.code == "FORBIDDEN"


def test_render_paths_both_layouts(tmp_path, monkeypatch):
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))

    # 可见布局
    vis = tmp_path / "vis"
    vis.mkdir()
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vis))
    _mk_synthetic_item(vis, "xiaohongshu", "s1", with_attachment=True)
    res_vis = render.render_object("xiaohongshu", "s1", llm=False)
    md_vis = (vis / res_vis["visible_note"]).read_text(encoding="utf-8")
    assert 'src="../../_archive/xiaohongshu/s1/raw/v0001/assets/image-001.png"' in md_vis
    assert "[[_archive/xiaohongshu/s1/derived/agent.md|机读版]]" in md_vis
    assert "[[_archive/xiaohongshu/s1/attachments/手册.pdf|" in md_vis
    assert "[[_archive/xiaohongshu/s1/derived/attachments/doc1.md|全文]]" in md_vis
    assert 'notePath: "_archive/xiaohongshu/s1/notes.json"' in md_vis

    # 隐藏布局
    hid = tmp_path / "hid"
    (hid / "._archive").mkdir(parents=True)
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(hid))
    _mk_synthetic_item(hid, "xiaohongshu", "s1", with_attachment=True)
    res_hid = render.render_object("xiaohongshu", "s1", llm=False)
    md_hid = (hid / res_hid["visible_note"]).read_text(encoding="utf-8")
    assert 'src="../../._archive/xiaohongshu/s1/raw/v0001/assets/image-001.png"' in md_hid
    assert '<a class="lb-agent-link" data-lb-agent="._archive/xiaohongshu/s1/derived/agent.md">机读版</a>' in md_hid
    assert "[[._archive/" not in md_hid
    assert "[[_attachments/xiaohongshu/s1/手册.pdf|" in md_hid
    assert "[[_attachments/xiaohongshu/s1/全文/doc1.md|全文]]" in md_hid
    assert 'notePath: "._archive/xiaohongshu/s1/notes.json"' in md_hid
    agent_hid = Path(res_hid["agent_md"]).read_text(encoding="utf-8")
    assert "_attachments/xiaohongshu/s1/" in agent_hid


def test_remove_and_restore_hidden_with_attachments(tmp_path, monkeypatch):
    hid = tmp_path / "hid"
    (hid / "._archive").mkdir(parents=True)
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(hid))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))

    _mk_synthetic_item(hid, "xiaohongshu", "s1", with_attachment=True)
    render.render_object("xiaohongshu", "s1", llm=False)
    catalog.build(hid)

    conn = index_mod.connect()
    try:
        out = remove.delete_item(conn, "xhs-s1")
        assert out["status"] == "deleted"
        assert not (hid / "_attachments" / "xiaohongshu" / "s1" / "手册.pdf").exists()
        assert (hid / "._trash" / "xiaohongshu" / "s1" / "object" / "attachments" / "手册.pdf").is_file()
        assert (hid / "._trash" / "xiaohongshu" / "s1" / "object" / "derived" / "attachments" / "doc1.md").is_file()

        remove.publish_trash(hid)
        tdata = json.loads((hid / "._archive" / "trash-data.json").read_text(encoding="utf-8"))
        assert len(tdata["items"]) == 1
        assert tdata["items"][0]["trash_dir"] == "._trash/xiaohongshu/s1"
        assert tdata["items"][0]["cover"].startswith("._trash/xiaohongshu/s1/object/")

        res = remove.restore_item(conn, "xhs-s1")
        assert res["status"] == "restored"
        assert (hid / "_attachments" / "xiaohongshu" / "s1" / "手册.pdf").is_file()
        assert (hid / "_attachments" / "xiaohongshu" / "s1" / "全文" / "doc1.md").is_file()
        assert not (hid / "._archive" / "xiaohongshu" / "s1" / "attachments").exists()
    finally:
        conn.close()


def test_mcp_read_and_image_hidden_xhs_and_bili(tmp_path, monkeypatch):
    hid = tmp_path / "hid"
    (hid / "._archive").mkdir(parents=True)
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(hid))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))

    _mk_synthetic_item(hid, "xiaohongshu", "s1", with_attachment=True)
    _mk_synthetic_item(hid, "bilibili", "BV1synth02", with_attachment=False)
    render.render_object("xiaohongshu", "s1", llm=False)
    render.render_object("bilibili", "BV1synth02", llm=False)
    catalog.build(hid)

    pol = Policy.build(hid, [XHS])
    ctx = mcp_tools.Ctx(policy=pol, local=True, who="test")

    r_xhs = mcp_tools.read(ctx, {"id": "s1"})
    assert "合成附件正文 attword" in r_xhs["text"]
    assert r_xhs["images"] and r_xhs["images"][0]["path"].startswith("._archive/xiaohongshu/s1/")
    img_xhs = mcp_tools.image(ctx, {"path": r_xhs["images"][0]["path"]})
    assert img_xhs["bytes"] and img_xhs["mime"] == "image/png"

    r_bili = mcp_tools.read(ctx, {"id": "BV1synth02"})
    assert r_bili["images"] and r_bili["images"][0]["path"].startswith("._archive/bilibili/BV1synth02/")
    img_bili = mcp_tools.image(ctx, {"path": r_bili["images"][0]["path"]})
    assert img_bili["bytes"] and img_bili["mime"] == "image/png"


def test_no_hardcoded_archive_dirnames():
    from tests.tools import archive_literals

    v = archive_literals.violations()
    assert v == {}, f"发现未走归档根函数的写死目录名：{v}"
