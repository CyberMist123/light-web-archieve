"""补齐零直测模块单测（1114）：link_brain.wiki_page 与 link_brain.sources.xiaohongshu.presentation。"""
from __future__ import annotations

from link_brain import wiki_page
from link_brain.sources.xiaohongshu import presentation


def test_wiki_page_parse_block_tags_extra_and_crlf():
    raw = (
        "---\r\n"
        "id: note-01\r\n"
        "title: \"周末做饭记录\"\r\n"
        "role: invalid_role\r\n"
        "index_tag: \"#美食\"\r\n"
        "tags:\r\n"
        "  - 家常菜\r\n"
        "  - \"#快手\"\r\n"
        "custom_note: |\r\n"
        "  第一行\r\n"
        "\r\n"
        "  第二行\r\n"
        "---\r\n\r\n"
        "```python\r\n"
        "# 代码里的假标题\r\n"
        "- [ ] 代码里的假待办 #假标签 [假引用](lwa:xhs-fake)\r\n"
        "```\r\n\r\n"
        "真正的第一段，提到 [[菜单总表|菜单]] 和 [牛排做法](lwa:xhs-real1) #晚餐。\r\n\r\n"
        "## 准备食材\r\n"
        "- [ ] 买牛排 #采购\r\n"
        "- [x] 解冻黄油\r\n"
    )
    page = wiki_page.parse_page(raw)
    assert page["id"] == "note-01"
    assert page["title"] == "周末做饭记录"
    assert page["role"] == "page"  # 非法 role 自动兜底回 page
    assert page["index_tag"] == "美食"
    assert page["tags"] == ["家常菜", "快手"]
    assert "custom_note: |" in page["extra"] and "" in page["extra"] and "  第二行" in page["extra"]

    d = wiki_page.derive(page)
    assert d["cites"] == ["xhs-real1"]
    assert d["links"] == ["菜单总表"]
    assert d["all_tags"] == ["家常菜", "快手", "晚餐", "采购"]
    assert d["heads"] == [{"level": 2, "text": "准备食材", "line": 7}]
    assert len(d["tasks"]) == 2 and d["open_tasks"] == 1
    assert d["lead"].startswith("真正的第一段，提到 菜单 和 牛排做法")


def test_wiki_page_lead_falls_back_to_first_list_item():
    page = wiki_page.parse_page("## 标题\n\n- [ ] 第一件事 [[子页|别名]]\n- [x] 第二件事\n")
    assert wiki_page.lead_of(page["body"]) == "第一件事 别名"


def test_wiki_page_scan_dir_handles_reserved_and_duplicate_ids(tmp_path):
    (tmp_path / "a.md").write_text("---\nid: CON\ntitle: 设备名冲突\n---\n正文A\n", encoding="utf-8")
    (tmp_path / "b.md").write_text("---\nid: dup-1\ntitle: 第一份\n---\n正文B\n", encoding="utf-8")
    (tmp_path / "c.md").write_text("---\nid: dup-1\n---\n正文C\n", encoding="utf-8")
    out = wiki_page.scan_dir(tmp_path)
    assert len(out) == 3
    assert "CON" not in out
    assert "dup-1" in out and out["dup-1"]["page"]["title"] == "第一份"
    adopted_false = [v["page"] for k, v in out.items() if k.startswith("pf-")]
    assert len(adopted_false) == 2 and all(p.get("adopted") is False for p in adopted_false)
    assert any(p["title"] == "c" for p in adopted_false)


def test_xhs_presentation_gap_and_status_texts():
    c = {"comment_id": "c1", "sub_comment_count": 5, "sub_comments": [{"id": "s1"}]}
    assert "只存了前 10 楼的回复" in presentation.comment_gap_text(c, 4, {}, floor_limit=10, scoped=False)
    assert "只存了全部楼层的回复" in presentation.comment_gap_text(c, 4, {"c1": "not_expanded"}, floor_limit=2000, scoped=False)
    assert "后台在补" in presentation.comment_gap_text(c, 4, {"c1": "not_expanded"}, floor_limit=10, scoped=True)
    assert "删了或被折叠" in presentation.comment_gap_text(c, 2, {"c1": "count_mismatch"})
    assert "已经找不到了" in presentation.comment_gap_text(c, 2, {"c1": "gone"})

    assert presentation.comment_status_text(None, [c], view={"missing": 0}) == ""
    assert presentation.comment_status_text(None, [c], view={"full": {"text": "已读完 20 楼"}}) == "全部评论 · 已读完 20 楼"
    assert "已记进问题面板" in presentation.comment_status_text(
        None, [c], view={"missing": 3, "floors": 10, "why": "按钮没点动", "stuck": True, "attempts": 3}
    )
    assert "后台在补（已续读 1 次）" in presentation.comment_status_text(
        None, [c], view={"missing": 3, "floors": 10, "why": "按钮没点动", "stuck": False, "attempts": 1}
    )
    assert presentation.comment_status_text({}, [c], view=None) == "楼中楼还缺 4 条（只存了前几楼的回复）"


def test_xhs_presentation_link_helpers():
    assert presentation.is_link_only("") is True
    assert presentation.is_link_only("https://www.xiaohongshu.com/explore/123456 先复制这段文字，打开【小红书】浏览笔记！") is True
    assert presentation.is_link_only("这篇讲得很清楚 https://www.xiaohongshu.com/explore/123456") is False

    assert presentation.suggested_link_url("  https://example.com/a/b?x=1）。中文") == "https://example.com/a/b?x=1"
    assert presentation.suggested_link_url("ftp://example.com") == ""

    assert presentation.source_open_url({}, {}) is None
    assert presentation.source_open_url(
        {"xsec_token": "tok1"}, {"canonical_url": "https://www.xiaohongshu.com/explore/abc"}
    ) == "https://www.xiaohongshu.com/explore/abc?xsec_token=tok1&xsec_source=pc_feed"
    assert presentation.source_open_url(
        {}, {"canonical_url": "https://www.xiaohongshu.com/explore/abc", "input_url": "https://www.xiaohongshu.com/explore/abc?xsec_token=tok2&foo=1"}
    ) == "https://www.xiaohongshu.com/explore/abc?xsec_token=tok2&xsec_source=pc_feed"
