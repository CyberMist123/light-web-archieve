"""个人 Wiki 11-10：正文里贴图 / 传附件（pwiki attach）。conftest 已把 vault 指到 tmp；只用合成内容。"""
import base64
import io
import json
import sys

from link_brain import personal_wiki as pw

B = lambda b: base64.b64encode(b).decode("ascii")  # noqa: E731


def run_cli(argv, monkeypatch, capsys, stdin=""):
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(stdin.encode("utf-8")), encoding="utf-8"))
    code = pw.main_fast(argv)
    out = capsys.readouterr().out.strip().splitlines()
    return code, json.loads(out[-1])


def test_attach_saves_under_month_folder_and_never_overwrites():
    a = pw.attach_file("报告 (终版).pdf", B(b"%PDF-1.4 x"))
    assert a["path"].startswith(pw.ATTACH_DIR + "/") and a["path"].endswith("/报告-终版.pdf"), a
    assert not a["image"] and a["size"] == 10
    f = pw.wiki_dir() / a["path"]
    assert f.read_bytes() == b"%PDF-1.4 x"
    b = pw.attach_file("报告 (终版).pdf", B(b"second"))
    assert b["name"] == "报告-终版-2.pdf" and f.read_bytes() == b"%PDF-1.4 x"


def test_pasted_image_without_name_gets_a_name_and_is_image():
    a = pw.attach_file("image.png", B(b"\x89PNG"))
    assert a["image"] and a["name"] == "image.png"
    c = pw.attach_file(".png", B(b"\x89PNG"))
    assert c["image"] and c["name"].startswith("粘贴-")


def test_attachments_are_not_pages():
    pw.create_page("页")
    pw.attach_file("note.md", B("---\nid: pw-x\ntitle: 不是页\n---\n".encode("utf-8")))
    assert [p["title"] for p in pw.list_pages()] == ["页"]


def test_refuses_executables_bad_base64_empty_and_traversal(monkeypatch, capsys):
    for name, data in (("run.exe", B(b"MZ")), ("x.pdf", "not base64!!"), ("x.pdf", "")):
        code, j = run_cli(["attach"], monkeypatch, capsys, json.dumps({"name": name, "data": data}))
        assert code == 2 and not j["ok"] and j["code"] == "BAD_ARGS", j
    a = pw.attach_file("../../evil.txt", B(b"x"))
    assert a["path"].count("/") == 2 and (pw.wiki_dir() / a["path"]).exists()


def test_cli_attach_roundtrip(monkeypatch, capsys):
    code, j = run_cli(["attach"], monkeypatch, capsys, json.dumps({"name": "a.docx", "data": B(b"PK")}))
    assert code == 0 and j["ok"] and j["path"].endswith("/a.docx"), j
