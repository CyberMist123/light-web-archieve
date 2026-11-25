"""Unchanged rendering preserves mtimes and comment fetch never invokes vision."""
import os
from types import SimpleNamespace
import pytest
from link_brain import storage, render, catalog, cli, attachments, pdftext, vision, ingest
from test_render import setup_env, _get_item_id


@pytest.mark.parametrize("writer", [storage.write_text_if_changed, catalog._write_if_changed])
@pytest.mark.parametrize("text", ["中文\n", "正文\r\n评论\r末行\n"])
def test_byte_comparison_preserves_mtime(tmp_path, writer, text):
    path = tmp_path / "note.md"
    assert writer(path, text)
    os.utime(path, ns=(1234567890000000000, 1234567890000000000))
    before = path.stat().st_mtime_ns
    assert not writer(path, text)
    assert path.stat().st_mtime_ns == before
    assert writer(path, text + "changed")
    assert path.read_bytes() == (text + "changed").encode("utf-8")


def test_render_object_preserves_both_mtimes_with_carriage_return(tmp_path, monkeypatch):
    setup_env(tmp_path, monkeypatch)
    cli.main(["ingest", "https://example.invalid/share"])
    _, source, sid = _get_item_id(tmp_path)
    original = render.render_agent_md
    monkeypatch.setattr(render, "render_agent_md", lambda **kw: original(**kw) + "\r\n评论\r末行\n")
    result = render.render_object(source, sid)
    paths = [storage.vault_root() / result["visible_note"], storage.derived_dir(source, sid) / "agent.md"]
    for path in paths:
        os.utime(path, ns=(1234567890000000000, 1234567890000000000))
    before = [(p.read_bytes(), p.stat().st_mtime_ns) for p in paths]
    render.render_object(source, sid)
    assert [(p.read_bytes(), p.stat().st_mtime_ns) for p in paths] == before


@pytest.mark.parametrize("status, expected", [("already", 0), ("backoff", 0), ("conversion_failed", 0), ("ok", 1)])
def test_pdf2md_only_renders_new_conversion(tmp_path, monkeypatch, status, expected):
    setup_env(tmp_path, monkeypatch)
    cli.main(["ingest", "https://example.invalid/share"])
    item, _, _ = _get_item_id(tmp_path)
    monkeypatch.setattr(pdftext, "convert_object_attachments", lambda *a, **kw: [{"status": status, "path": "test.md", "method": "text", "note": "test"}])
    calls = []
    monkeypatch.setattr(render, "render_object", lambda *a: calls.append(a))
    monkeypatch.setattr(catalog, "build", lambda: None)
    pdftext.run(SimpleNamespace(target=item))
    assert len(calls) == expected


@pytest.mark.parametrize("converted, expected", [("already", 0), ("ok", 1)])
def test_attachments_all_skips_unchanged_but_renders_conversion(tmp_path, monkeypatch, converted, expected):
    setup_env(tmp_path, monkeypatch)
    cli.main(["ingest", "https://example.invalid/share"])
    item, source, sid = _get_item_id(tmp_path)
    monkeypatch.setattr(attachments, "download_for_object", lambda *a, **kw: {"item_id": item, "results": []})
    monkeypatch.setattr(pdftext, "convert_object_attachments", lambda *a, **kw: [{"status": converted}])
    monkeypatch.setattr(attachments, "_rebuild_catalog", lambda *a: True)
    calls = []
    monkeypatch.setattr(render, "render_object", lambda *a: calls.append(a))
    assert attachments._run(SimpleNamespace(all=True)) == 0
    assert len(calls) == expected


def test_manual_comments_do_not_run_vision(tmp_path, monkeypatch):
    setup_env(tmp_path, monkeypatch)
    cli.main(["ingest", "https://example.invalid/share"])
    item, _, _ = _get_item_id(tmp_path)
    monkeypatch.setattr(vision, "build_vision", lambda *a, **kw: pytest.fail("comments must not run vision"))
    ingest.fetch_comments(item)
