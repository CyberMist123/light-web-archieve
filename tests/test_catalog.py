"""目录页（封面瀑布流版）：纯程序拼数据，不联网。

验：build() 出 catalog-data.json（封面取 manifest 第一张图、tag 读可见笔记 frontmatter、
概要读 extracted.json），md 页面带 lb-page 块（1102 起；旧写法 dataviewjs 可在设置里留着）。全部走 tmp vault（LINK_BRAIN_VAULT）。
"""

from __future__ import annotations

import json
from pathlib import Path

from link_brain import catalog, storage


def _make_object(vault: Path, source_id: str, *, title: str, tags: list[str], summary: str,
                 stem: str, kind: str = "image") -> None:
    obj = vault / "_archive" / "xiaohongshu" / source_id
    raw = obj / "raw" / "v0001" / "assets"
    raw.mkdir(parents=True, exist_ok=True)
    (raw / "image-001.webp").write_bytes(b"fake")
    visible = f"Web/Xiaohongshu/{stem}.md"
    (obj / "meta.json").write_text(json.dumps({
        "item_id": f"xhs-{source_id}",
        "title": title,
        "visible_note": visible,
        "first_archived_at": "2026-09-10T12:00:00+10:00",
        "current_version": 1,
        "attachments_status": "none",
        "kind": kind,
    }, ensure_ascii=False), encoding="utf-8")
    (obj / "raw" / "v0001" / "manifest.json").write_text(json.dumps({
        "media": [{
            "role": "note_image", "index": 1, "file": "raw/v0001/assets/image-001.webp",
            "mime": "image/webp", "download_status": "ok",
        }],
    }, ensure_ascii=False), encoding="utf-8")
    (obj / "derived").mkdir(parents=True, exist_ok=True)
    (obj / "derived" / "extracted.json").write_text(json.dumps({
        "data": {"summary": summary, "tags": ["兜底tag"]},
    }, ensure_ascii=False), encoding="utf-8")
    note = vault / visible
    note.parent.mkdir(parents=True, exist_ok=True)
    note.write_text(
        "---\ntags: [" + ", ".join(tags) + "]\n---\n\n正文\n",
        encoding="utf-8",
    )


def test_build_emits_data_and_page(tmp_path, monkeypatch):
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _make_object(tmp_path, "a1", title="记忆系统分享", tags=["AI", "记忆"],
                 summary="一段概要", stem="记忆系统分享")

    catalog_path, total, data_path = catalog.build()
    assert total == 1
    assert catalog_path.name == catalog.CATALOG_NAME

    data = json.loads(data_path.read_text(encoding="utf-8"))
    assert data["count"] == 1
    it = data["items"][0]
    assert it["title"] == "记忆系统分享"
    assert it["tags"] == ["AI", "记忆"]  # 来自 frontmatter，不是 extracted 的兜底
    assert it["cover"] == "_archive/xiaohongshu/a1/raw/v0001/assets/image-001.webp"
    assert it["summary"] == "一段概要"
    assert it["note"] == "Web/Xiaohongshu/记忆系统分享.md"

    page = catalog_path.read_text(encoding="utf-8")
    # 1102：md 里是 ```lb-page 块（插件 page-host.js 执行，不要 Dataview）；1017 起页面脚本在 _archive/catalog-page.js
    assert "```lb-page\ncatalog-page.js\n```" in page and "dataviewjs" not in page
    assert "catalog-data.json" in (tmp_path / "_archive" / "catalog-page.js").read_text(encoding="utf-8")


def test_tags_fall_back_to_extracted_when_no_frontmatter(tmp_path, monkeypatch):
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _make_object(tmp_path, "b2", title="无 frontmatter tag", tags=[],
                 summary="x", stem="无fm")
    # 覆盖成没有 tags 的可见笔记
    (tmp_path / "Web" / "Xiaohongshu" / "无fm.md").write_text(
        "---\ncssclasses: [x]\n---\n正文\n", encoding="utf-8")

    _, _, data_path = catalog.build()
    it = json.loads(data_path.read_text(encoding="utf-8"))["items"][0]
    assert it["tags"] == ["兜底tag"]


def test_empty_vault_is_ok(tmp_path, monkeypatch):
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _, total, data_path = catalog.build()
    assert total == 0
    assert json.loads(data_path.read_text(encoding="utf-8"))["items"] == []


def test_explicitly_empty_tags_stay_empty(tmp_path):
    _make_object(tmp_path, 'empty', title='清空标签', tags=[], summary='摘要', stem='清空标签')
    assert catalog.collect(tmp_path)[0]['tags'] == []


def test_collect_carries_hashtags(tmp_path, monkeypatch):
    """批次 D · N9：catalog-data 每篇带原帖话题 hashtags（去掉开头 #，最多 30 个）。"""
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _make_object(tmp_path, "h1", title="悉尼咖啡", tags=["咖啡"], summary="x", stem="悉尼咖啡")
    src = tmp_path / "_archive" / "xiaohongshu" / "h1" / "raw" / "v0001" / "source.json"
    src.write_text(json.dumps({"note": {"hashtags": ["#悉尼生活", "咖啡", " ", "#"] + [f"t{i}" for i in range(40)]}}, ensure_ascii=False), encoding="utf-8")
    _, _, data_path = catalog.build()
    it = json.loads(data_path.read_text(encoding="utf-8"))["items"][0]
    assert it["hashtags"][:2] == ["悉尼生活", "咖啡"]
    assert len(it["hashtags"]) == 30


def test_build_built_at_advances(tmp_path, monkeypatch):
    """F4 + 1023：内容变了 built_at 前进；内容没变不重写 catalog-data（不刷屏），核对时间记在 catalog-state.checked_at。"""
    import time
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _, _, data_path = catalog.build()
    a = json.loads(data_path.read_text(encoding="utf-8"))["built_at"]
    time.sleep(1.1)
    catalog.build()
    assert json.loads(data_path.read_text(encoding="utf-8"))["built_at"] == a
    state = json.loads((tmp_path / "_archive" / catalog.STATE_NAME).read_text(encoding="utf-8"))
    assert state["checked_at"] > a
    _make_object(tmp_path, "b1", title="新来的", tags=[], summary="", stem="新来的")
    catalog.build()
    assert json.loads(data_path.read_text(encoding="utf-8"))["built_at"] > a


def test_build_publishes_fonts_once(tmp_path, monkeypatch):
    """1021 目录页改版：标题 / 数字字体随包发，重建目录时拷进 _archive/fonts/（离线可用）；内容没变不重写。"""
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _make_object(tmp_path, "a1", title="记忆系统分享", tags=["AI"], summary="", stem="记忆系统分享")
    catalog.build()
    fonts = tmp_path / "_archive" / "fonts"
    names = sorted(p.name for p in fonts.iterdir())
    assert "Cinzel-latin-variable.woff2" in names
    assert "CormorantGaramond-Italic-latin-variable.woff2" in names
    assert "OFL-Cinzel.txt" in names and "OFL-CormorantGaramond.txt" in names   # OFL 要求许可证随字体走
    src = catalog._FONTS / "Cinzel-latin-variable.woff2"
    assert (fonts / "Cinzel-latin-variable.woff2").read_bytes() == src.read_bytes()
    # 第二次重建：内容一样 → 一个都不写
    assert catalog.publish_fonts(tmp_path) == []
    # 页面脚本里用归档根函数拼资源路径（不连 Google Fonts，也不写死 _archive 目录名）
    page_js = (tmp_path / "_archive" / "catalog-page.js").read_text(encoding="utf-8")
    assert "fonts/Cinzel-latin-variable.woff2" in page_js and "LB.arcPath(" in page_js
    assert "fonts.googleapis" not in page_js


def test_build_writes_usage_month(tmp_path, monkeypatch):
    """1022 Collection+ 第 4 段 A：目录重建把本月账本折成人民币写进 catalog-data.usage_month；没账 = None（页面「—」）。"""
    import json
    from datetime import datetime, timedelta, timezone
    from link_brain import usage
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _make_object(tmp_path, "a1", title="记忆系统分享", tags=["AI"], summary="", stem="记忆系统分享")
    _, _, data_path = catalog.build()
    assert json.loads(data_path.read_text(encoding="utf-8"))["usage_month"] is None
    now = datetime.now().astimezone()
    bj = timezone(timedelta(hours=8))
    peak = now.astimezone(bj).replace(hour=10, minute=0)    # DeepSeek 高峰价，和 test_usage 同口径
    with usage.tag("ask"):
        usage.record("textAI", {"endpoint": "https://api.deepseek.com/x", "model": "deepseek-flash"},
                     {"prompt_tokens": 1_000_000, "completion_tokens": 0}, now=peak)
    usage.record("embedAI", {"endpoint": "https://dashscope.aliyuncs.com/x", "model": "no-such-model"},
                 {"prompt_tokens": 10, "total_tokens": 10}, now=peak)
    _, _, data_path = catalog.build()
    um = json.loads(data_path.read_text(encoding="utf-8"))["usage_month"]
    assert um["month"] == f"{now:%Y-%m}" and um["calls"] == 2 and um["unpriced"] == 1
    assert um["cost_cny"] > 0 and um["by_feature"] == {"问收藏": um["cost_cny"]}


def test_build_writes_schema_and_page_lib_agrees(tmp_path, monkeypatch):
    """1025 开源前 P0：catalog-data 顶层带 schema（插件 ↔ 后端握手），页面脚本里的 CATALOG_SCHEMA 必须和后端相等。
    改了 catalog-data 字段让页面读不懂时两边一起 +1，这条守着不许只改一边。"""
    import re
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    _make_object(tmp_path, "a1", title="记忆系统分享", tags=["AI"], summary="", stem="记忆系统分享")
    _, _, data_path = catalog.build()
    assert json.loads(data_path.read_text(encoding="utf-8"))["schema"] == catalog.CATALOG_SCHEMA
    lib = (Path(catalog.__file__).parent / "assets" / "lb-page-lib.js").read_text(encoding="utf-8")
    m = re.search(r"const CATALOG_SCHEMA = (\d+);", lib)
    assert m and int(m.group(1)) == catalog.CATALOG_SCHEMA
    assets = Path(catalog.__file__).parent / "assets"
    assert "schemaIssue" in lib and "schemaBlocks" in lib
    # 两个页面都要「先查格式再读 items」：对不上就停，不是只挂一句提示（1025 Codex 审）
    for page in ("catalog-view.js", "chat-view.js"):
        assert "LB.schemaBlocks(" in (assets / page).read_text(encoding="utf-8"), page

