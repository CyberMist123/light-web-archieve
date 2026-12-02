"""1202 归档布局迁移器单测（BRIEF §1.7 & §1.9）：
- dry-run 报告目录/附件/文件/字段数与迁移后仍失效引用，且零写盘；
- 可见 → 隐藏 → 可见 往返：文件树、非路径正文、所有非 SQLite 文件逐字节一致，SQLite 表行一致，媒体字节与 inode 不变；
- 中途中断后续跑（rename_dirs 后、move_attachments 后）；
- 迁移后新增收藏、附件与批注，再回退到可见布局不丢新数据；
- 存在活跃写入者时拒绝执行。
全部用合成数据，不碰真库。"""

from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

import pytest

from link_brain import archive_layout, catalog, cli, index as index_mod, layout, remove, render, storage
from tests.test_archive_layout import _mk_synthetic_item


def _snapshot_tree(vault: Path) -> tuple[set[str], dict[str, bytes]]:
    files: dict[str, bytes] = {}
    dirs: set[str] = set()
    for p in sorted(vault.rglob("*")):
        rel = p.relative_to(vault).as_posix()
        if p.is_dir():
            dirs.add(rel)
        elif p.is_file():
            files[rel] = p.read_bytes()
    return dirs, files


def _dump_db_rows(db_path: Path) -> dict[str, list[dict]]:
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        out = {}
        for tbl in ("objects", "sources", "relations", "tombstones"):
            rows = [dict(r) for r in conn.execute(f"SELECT * FROM {tbl}")]
            for r in rows:
                r.pop("id", None)
            out[tbl] = rows
        return out
    finally:
        conn.close()


def _build_rich_visible_vault(vault: Path) -> dict[str, Path]:
    vault.mkdir(parents=True, exist_ok=True)
    # 1. 小红书（带附件 + 正文里讨论路径）
    obj1, meta1 = _mk_synthetic_item(vault, "xiaohongshu", "s1", with_attachment=True)
    src1_p = obj1 / "raw" / "v0001" / "source.json"
    src1 = storage.read_json(src1_p)
    src1["note"]["body"] = "正文里讨论 _archive/discussion/sample.md 这个写法，迁移器绝不能改这句。"
    storage.write_json(src1_p, src1)
    # 2. B 站
    _mk_synthetic_item(vault, "bilibili", "BV1synth02", with_attachment=False)
    # 3. 要进回收站的一篇
    _mk_synthetic_item(vault, "xiaohongshu", "s3trash", with_attachment=False)

    r1 = render.render_object("xiaohongshu", "s1", llm=False)
    r2 = render.render_object("bilibili", "BV1synth02", llm=False)
    render.render_object("xiaohongshu", "s3trash", llm=False)

    # 给 s1 加上用户手写留言（提到 _archive）和 notes.json 批注（提到 _archive）
    note1 = vault / r1["visible_note"]
    t1 = note1.read_text(encoding="utf-8")
    t1 = t1.replace(
        "<!-- link-brain:comments:end -->",
        "> 用户留言：这里提到 _archive/user-comment.txt 不要动\n<!-- link-brain:comments:end -->",
    )
    note1.write_text(t1, encoding="utf-8")
    storage.write_json(obj1 / "notes.json", {
        "starred": True,
        "annotations": [{"id": "a1", "ts": "2026-01-03T00:00:00Z", "text": "批注里提到 _archive/annot-keep.md 不能动"}],
    })

    # 用户个人 Wiki（正文讨论路径，不应被改写）
    pwiki = vault / "PersonalWiki" / "笔记.md"
    pwiki.parent.mkdir(parents=True, exist_ok=True)
    pwiki.write_text("# 个人笔记\n\n这里写着 _archive/wiki-prose.md 讨论路径。\n", encoding="utf-8")

    # 建目录，然后删 s3trash 进回收站，再刷回收站和目录
    catalog.build(vault)
    conn = index_mod.connect()
    try:
        remove.delete_item(conn, "xhs-s3trash")
    finally:
        conn.close()
    remove.publish_trash(vault)
    catalog.build(vault)

    # 问收藏会话与历史（含机器嵌入图与用户提问正文）
    arc = storage.archive_root(vault)
    att_file = str((vault / "_archive" / "xiaohongshu" / "s1" / "attachments" / "手册.pdf").resolve())
    att_md = str((vault / "_archive" / "xiaohongshu" / "s1" / "derived" / "attachments" / "doc1.md").resolve())
    storage.write_json(arc / "chat-session.json", {
        "id": "conv1",
        "turns": [
            {"role": "user", "content": "请解释 _archive/user-question.md 这个路径"},
            {
                "role": "assistant",
                "content": "看图：![[_archive/xiaohongshu/s1/raw/v0001/assets/image-001.png|360]]\n说明里提及 _archive/prose 不动。",
                "sources": [{
                    "id": "xhs-s1",
                    "cover": "_archive/xiaohongshu/s1/raw/v0001/assets/image-001.png",
                    "agent_md": "_archive/xiaohongshu/s1/derived/agent.md",
                    "attachments": [{"file": att_file, "markdown": att_md}],
                }],
            },
        ],
    })
    return {"note1": note1, "note2": vault / r2["visible_note"], "pwiki": pwiki}


def test_dry_run_reports_changes_and_broken_refs_without_writing(tmp_path, monkeypatch, capsys):
    vault = tmp_path / "vault"
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))
    paths = _build_rich_visible_vault(vault)

    # 额外在用户 Wiki 里放一个手写双链 + 在笔记内容里放一个缺失媒体，验证 dry-run 能指出「迁移后仍失效」
    paths["pwiki"].write_text(
        paths["pwiki"].read_text(encoding="utf-8") + "\n手写双链 [[_archive/xiaohongshu/s1/derived/agent.md]]\n",
        encoding="utf-8",
    )
    n1_txt = paths["note1"].read_text(encoding="utf-8").replace(
        "<!-- link-brain:content:end -->",
        '<img src="../../_archive/xiaohongshu/s1/raw/v0001/assets/ghost.png">\n<!-- link-brain:content:end -->',
    )
    paths["note1"].write_text(n1_txt, encoding="utf-8")

    before_dirs, before_files = _snapshot_tree(vault)
    rc = cli.main(["archive-layout", "--to", "hidden", "--dry-run", "--vault", str(vault)])
    assert rc == cli.EXIT_OK
    out = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert out["ok"] is True and out["dry_run"] is True
    assert len(out["dir_moves"]) == 2
    assert len(out["attachment_moves"]) == 2
    assert out["total_files_to_change"] >= 5
    assert out["total_fields_to_change"] >= 10
    reasons = [b["reason"] for b in out["broken_after"]]
    assert any("目标媒体文件不存在" in r for r in reasons)
    assert any("手写归档引用" in r for r in reasons)

    # dry-run 不写任何东西
    after_dirs, after_files = _snapshot_tree(vault)
    assert after_dirs == before_dirs
    assert after_files == before_files


def test_round_trip_visible_hidden_visible_byte_identical(tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    log_dir = tmp_path / "logs"
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))
    paths = _build_rich_visible_vault(vault)

    img_vis = vault / "_archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets" / "image-001.png"
    pdf_vis = vault / "_archive" / "xiaohongshu" / "s1" / "attachments" / "手册.pdf"
    img_ino = img_vis.stat().st_ino
    pdf_ino = pdf_vis.stat().st_ino
    img_bytes = img_vis.read_bytes()
    pdf_bytes = pdf_vis.read_bytes()

    before_dirs, before_files = _snapshot_tree(vault)
    before_db = _dump_db_rows(vault / "_archive" / "index.db")

    # 1. visible -> hidden
    res_hid = archive_layout.migrate("hidden", vault=vault, log_dir=log_dir)
    assert res_hid["ok"] is True
    assert layout.detect(vault) == layout.HIDDEN
    assert not (vault / "_archive").exists()
    assert not (vault / "_trash").exists()
    assert not (vault / storage.MIGRATING_MARKER).exists()
    assert Path(res_hid["log_file"]).is_file()
    assert not Path(res_hid["log_file"]).is_relative_to(vault)

    # 媒体和附件字节与 inode 保持不变
    img_hid = vault / "._archive" / "xiaohongshu" / "s1" / "raw" / "v0001" / "assets" / "image-001.png"
    pdf_hid = vault / "_attachments" / "xiaohongshu" / "s1" / "手册.pdf"
    ft_hid = vault / "_attachments" / "xiaohongshu" / "s1" / "全文" / "doc1.md"
    assert img_hid.read_bytes() == img_bytes and img_hid.stat().st_ino == img_ino
    assert pdf_hid.read_bytes() == pdf_bytes and pdf_hid.stat().st_ino == pdf_ino
    assert ft_hid.is_file()

    # 用户文本一个字不动，机器字段已切换
    n1_hid = paths["note1"].read_text(encoding="utf-8")
    assert "_archive/discussion/sample.md" in n1_hid
    assert "_archive/user-comment.txt" in n1_hid
    assert 'src="../../._archive/xiaohongshu/s1/raw/v0001/assets/image-001.png"' in n1_hid
    assert '<a class="lb-agent-link" data-lb-agent="._archive/xiaohongshu/s1/derived/agent.md">机读版</a>' in n1_hid
    assert "[[_attachments/xiaohongshu/s1/手册.pdf|" in n1_hid
    assert "[[_attachments/xiaohongshu/s1/全文/doc1.md|全文]]" in n1_hid
    assert 'notePath: "._archive/xiaohongshu/s1/notes.json"' in n1_hid
    assert "_archive/wiki-prose.md" in paths["pwiki"].read_text(encoding="utf-8")
    assert "_archive/annot-keep.md" in (vault / "._archive" / "xiaohongshu" / "s1" / "notes.json").read_text(encoding="utf-8")

    chat_hid = json.loads((vault / "._archive" / "chat-session.json").read_text(encoding="utf-8"))
    assert chat_hid["turns"][0]["content"] == "请解释 _archive/user-question.md 这个路径"
    assert "![[._archive/xiaohongshu/s1/raw/v0001/assets/image-001.png|360]]" in chat_hid["turns"][1]["content"]
    assert "_archive/prose" in chat_hid["turns"][1]["content"]
    assert chat_hid["turns"][1]["sources"][0]["agent_md"] == "._archive/xiaohongshu/s1/derived/agent.md"
    assert "_attachments" in chat_hid["turns"][1]["sources"][0]["attachments"][0]["file"]

    hid_db = _dump_db_rows(vault / "._archive" / "index.db")
    assert all(r["object_dir"].startswith("._archive/") for r in hid_db["objects"])
    assert all(r["raw_dir"].startswith("._archive/") for r in hid_db["sources"])
    assert all(r["trash_dir"].startswith("._trash/") for r in hid_db["tombstones"])

    # 2. hidden -> visible
    res_vis = archive_layout.migrate("visible", vault=vault, log_dir=log_dir)
    assert res_vis["ok"] is True
    assert layout.detect(vault) == layout.VISIBLE
    assert not (vault / "._archive").exists()
    assert not (vault / "._trash").exists()
    assert not (vault / "_attachments").exists()

    after_dirs, after_files = _snapshot_tree(vault)
    assert after_dirs == before_dirs
    assert set(after_files.keys()) == set(before_files.keys())
    for rel, orig_bytes in before_files.items():
        if rel.endswith(".db") or rel.endswith((".db-wal", ".db-shm")):
            continue
        assert after_files[rel] == orig_bytes, f"往返后字节不一致：{rel}"
    assert _dump_db_rows(vault / "_archive" / "index.db") == before_db


@pytest.mark.parametrize("fail_step", ["rename_dirs", "move_attachments", "rewrite_notes"])
def test_resume_after_mid_migration_interruption(tmp_path, monkeypatch, fail_step):
    vault = tmp_path / "vault"
    log_dir = tmp_path / "logs"
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))
    paths = _build_rich_visible_vault(vault)

    with pytest.raises(RuntimeError, match="simulated interruption"):
        archive_layout.migrate("hidden", vault=vault, log_dir=log_dir, _fail_after_step=fail_step)

    marker = vault / storage.MIGRATING_MARKER
    assert marker.is_file()
    # 模拟上次进程已死
    mk = json.loads(marker.read_text(encoding="utf-8"))
    mk["pid"] = 99999999
    marker.write_text(json.dumps(mk), encoding="utf-8")

    # 中断期间拒绝其他写入
    with pytest.raises(layout.LayoutConflict):
        storage.ensure_writable(vault)

    # 再次运行同一方向：从断点续跑并完成
    res = archive_layout.migrate("hidden", vault=vault, log_dir=log_dir)
    assert res["ok"] is True and res["resumed"] is True
    assert not marker.exists()
    assert layout.detect(vault) == layout.HIDDEN
    assert (vault / "_attachments" / "xiaohongshu" / "s1" / "手册.pdf").is_file()
    assert (vault / "_attachments" / "xiaohongshu" / "s1" / "全文" / "doc1.md").is_file()
    assert 'notePath: "._archive/xiaohongshu/s1/notes.json"' in paths["note1"].read_text(encoding="utf-8")
    hid_db = _dump_db_rows(vault / "._archive" / "index.db")
    assert all(r["object_dir"].startswith("._archive/") for r in hid_db["objects"])


def test_rollback_preserves_new_items_and_annotations(tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    log_dir = tmp_path / "logs"
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))
    _build_rich_visible_vault(vault)

    # 先迁到 hidden
    assert archive_layout.migrate("hidden", vault=vault, log_dir=log_dir)["ok"] is True

    # 迁移后在 hidden 布局下新增收藏 s_new（带附件）和一条新批注
    _mk_synthetic_item(vault, "xiaohongshu", "snew99", with_attachment=True)
    r_new = render.render_object("xiaohongshu", "snew99", llm=False)
    catalog.build(vault)

    n1_notes_p = vault / "._archive" / "xiaohongshu" / "s1" / "notes.json"
    n1_notes = json.loads(n1_notes_p.read_text(encoding="utf-8"))
    n1_notes["annotations"].append({"id": "a_new", "ts": "2026-12-02T00:00:00Z", "text": "隐藏布局下新写的批注"})
    storage.write_json(n1_notes_p, n1_notes)

    # 反向回退到 visible
    res = archive_layout.migrate("visible", vault=vault, log_dir=log_dir)
    assert res["ok"] is True
    assert layout.detect(vault) == layout.VISIBLE
    assert not (vault / "_attachments").exists()

    # 新增收藏与批注完好无损且路径全回 visible
    n1_back = json.loads((vault / "_archive" / "xiaohongshu" / "s1" / "notes.json").read_text(encoding="utf-8"))
    assert any(a["id"] == "a_new" for a in n1_back["annotations"])
    assert (vault / "_archive" / "xiaohongshu" / "snew99" / "attachments" / "手册.pdf").is_file()
    assert (vault / "_archive" / "xiaohongshu" / "snew99" / "derived" / "attachments" / "doc1.md").is_file()
    new_md = (vault / r_new["visible_note"]).read_text(encoding="utf-8")
    assert 'src="../../_archive/xiaohongshu/snew99/' in new_md
    assert "[[_archive/xiaohongshu/snew99/derived/agent.md|机读版]]" in new_md
    assert "[[_archive/xiaohongshu/snew99/attachments/手册.pdf|" in new_md
    assert 'notePath: "_archive/xiaohongshu/snew99/notes.json"' in new_md
    db_rows = _dump_db_rows(vault / "_archive" / "index.db")
    ids = {r["item_id"] for r in db_rows["objects"]}
    assert {"xhs-s1", "bili-BV1synth02", "xhs-snew99"}.issubset(ids)
    assert all(r["object_dir"].startswith("_archive/") for r in db_rows["objects"])


def test_refuses_when_active_writer_running(tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    monkeypatch.setenv("LINK_BRAIN_VAULT", str(vault))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "home"))
    _build_rich_visible_vault(vault)

    # 写入一个活跃锁文件并模拟其 pid 存活
    ldir = storage.locks_dir()
    ldir.mkdir(parents=True, exist_ok=True)
    storage.write_json(ldir / "catalog-build.lock", {"pid": 424242, "owner": "catalog-build"})
    monkeypatch.setattr(archive_layout, "_pid_alive", lambda pid, created=None: int(pid or 0) == 424242)

    res = archive_layout.migrate("hidden", vault=vault, log_dir=tmp_path / "logs")
    assert res["ok"] is False and res["code"] == "TRANSIENT.BUSY"
    assert layout.detect(vault) == layout.VISIBLE

    # 移除锁后测试运行中的 sync-status.json
    (ldir / "catalog-build.lock").unlink()
    storage.write_json(vault / "_archive" / "sync-status.json", {"state": "running", "pid": 424242, "trigger": "manual"})
    res2 = archive_layout.migrate("hidden", vault=vault, log_dir=tmp_path / "logs")
    assert res2["ok"] is False and res2["code"] == "TRANSIENT.BUSY"
    assert layout.detect(vault) == layout.VISIBLE
