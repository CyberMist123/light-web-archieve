"""1126 收藏页签歇一歇：11-14～11-25 每晚切到「收藏」就弹验证、自动解除后重发撞限频报「刚同步过」退出 0。

- actionlog.collect_pause：收藏页签（读收藏 / 专辑列表 / 开专辑）72 小时内被拦 1 次歇 20 小时、≥2 次照倍数歇；
- 没人看着时 sync-favorites 不读列表（不冲掉之前的状态、登记一条要人过验证），人点的照读；
- 一天读收藏列表的次数有上限（不管谁点的，限频挡回来的不算）；
- 没人看着时 albums sync 也不进收藏页签（点名的专辑照开）。
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta

import pytest

from link_brain import actionlog, albums, favorites, problems, sync_state
from link_brain.sources.xiaohongshu import night_captcha

from test_fav_incremental_1011 import Reader, _fav, _ids, _run, _snapshot  # noqa: F401
from test_night_sync import env  # noqa: F401 - env 是 fixture

NOW = datetime(2026, 11, 26, 4, 0).astimezone()


def _row(action, hours_ago, code="CAPTCHA_REQUIRED", ok=False, now=NOW):
    return {"ts": (now - timedelta(hours=hours_ago)).isoformat(timespec="seconds"), "action": action,
            "ok": ok, "code": code}


def _write_log(rows):
    p = actionlog.path()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")


# ---------------------------------------------------------------- 纯逻辑

def test_collect_pause_rules():
    assert actionlog.collect_pause([], NOW) == ("", None)
    # 只算收藏页签那一家、只算被拦（限频 / 成功不算）
    other = [_row("comments", 1), _row("favorites", 1, code="RATE_LIMITED"), _row("favorites", 1, ok=True, code="")]
    assert actionlog.collect_pause(other, NOW) == ("", None)
    why, until = actionlog.collect_pause([_row("boards", 2)], NOW)
    assert "1 次" in why and until == NOW - timedelta(hours=2) + timedelta(hours=20)
    assert actionlog.collect_pause([_row("favorites", 21)], NOW) == ("", None), "被拦 1 次歇 20 小时，第二晚照常"
    # 11-23～11-25 那样：72 小时内 5 次 → 从最后一次起歇 24×4 小时
    rows = [_row("favorites", h) for h in (58, 57, 48, 47)] + [_row("board_notes", 24)]
    why, until = actionlog.collect_pause(rows, NOW)
    assert "5 次" in why and until == NOW - timedelta(hours=24) + timedelta(hours=96)
    assert actionlog.collect_pause([_row("favorites", 80)], NOW) == ("", None), "72 小时外的不算"


# ---------------------------------------------------------------- 读收藏

@pytest.fixture
def recent_captchas():
    now = datetime.now().astimezone()
    _write_log([_row("favorites", 30, now=now), _row("favorites", 6, now=now)])


def test_unattended_sync_skips_list_and_asks_for_verification(env, monkeypatch, capsys, recent_captchas):
    _snapshot(_ids(3, "aaaaaaaaaaaaaaaa"))
    monkeypatch.setenv(night_captcha.ENV_UNATTENDED, "nightly")
    sync_state.record("finished", payload={"favorites": 3, "synced": 0, "items": []})   # 之前成功过
    before = sync_state.load()
    reader = Reader(monkeypatch, lambda m, body: pytest.fail("歇着时不许读收藏列表"))
    code, out = _run(capsys)
    assert code == 0 and reader.fav_calls() == [] and env.fetched == []
    assert "收藏页签" in out["paused"] and "打开验证" in out["paused"]
    st = sync_state.load()
    assert st["last_success"] == before["last_success"] and "收藏页签" in st["message"], "这次没读：不改上次成功、照实说"
    rows = [r for r in problems.load() if r.get("step") == "sync.favorites" and not r.get("resolved_at")]
    assert [r["code"] for r in rows] == ["NEEDS_HUMAN.CAPTCHA_REQUIRED"]
    assert not rows[0].get("notified") and env.alerts == [], "夜里只进列表，不当场推（作者 1011：别叫醒她）"


def test_attended_sync_still_reads_while_paused(env, monkeypatch, capsys, recent_captchas):
    _snapshot(_ids(3, "aaaaaaaaaaaaaaaa"))
    monkeypatch.delenv(night_captcha.ENV_UNATTENDED, raising=False)
    monkeypatch.setenv("LWA_FAV_READS_PER_DAY", "0")
    reader = Reader(monkeypatch, lambda m, body: {"nickname": "alice", "items": [], "incremental": True,
                                                  "partial": False, "stop_reason": "known_streak"})
    code, out = _run(capsys)
    assert reader.fav_calls(), "人点的「立即同步」不受歇着管"
    assert not out.get("paused")


def test_from_snapshot_is_not_paused(env, monkeypatch, capsys, recent_captchas):
    old = _ids(2, "aaaaaaaaaaaaaaaa")
    _snapshot(old)
    monkeypatch.setenv(night_captcha.ENV_UNATTENDED, "nightly")
    Reader(monkeypatch, lambda m, body: pytest.fail("按名单补抓不读列表"))
    code, out = _run(capsys, from_snapshot=True)
    assert code == 0 and sorted(env.fetched) == sorted(old)


def test_daily_read_cap(env, monkeypatch, capsys):
    now = datetime.now().astimezone()
    _snapshot(_ids(3, "aaaaaaaaaaaaaaaa"))
    monkeypatch.setenv("LWA_FAV_READS_PER_DAY", "3")
    _write_log([_row("favorites", h, ok=True, code="", now=now) for h in (20, 10)]
               + [_row("favorites", 1, code="RATE_LIMITED", now=now), _row("favorites", 30, ok=True, code="", now=now)])
    assert favorites.reads_today() == 2 and favorites.read_cap_reason() == ""
    _write_log([_row("favorites", h, ok=True, code="", now=now) for h in (20, 10, 2)])
    reader = Reader(monkeypatch, lambda m, body: pytest.fail("今天读够了不许再读"))
    code, out = _run(capsys)
    assert code == 0 and reader.fav_calls() == [] and "上限 3 次" in out["paused"]
    assert not [r for r in problems.load() if r.get("step") == "sync.favorites" and not r.get("resolved_at")], \
        "读够了不是要人处理的事"


# ---------------------------------------------------------------- 专辑

def test_unattended_albums_skip_while_paused(monkeypatch):
    calls = []
    monkeypatch.setattr(albums.accounts, "api", lambda m, r, **k: calls.append(r) or {})
    monkeypatch.setattr(albums.accounts, "check_risk_hold", lambda: None)
    monkeypatch.setattr(actionlog, "collect_pause", lambda *a, **k: ("收藏页签 72 小时内被小红书拦了 1 次", NOW))
    monkeypatch.setenv(night_captcha.ENV_UNATTENDED, "nightly")
    code, out = albums.sync(max_boards=6, sleep=lambda s: None)
    assert code == 0 and calls == [] and "收藏页签" in out["stopped"]


def test_quiet_report_lists_without_pushing_then_pushes_once_later(env):
    problems.report("sync.favorites", "NEEDS_HUMAN.CAPTCHA_REQUIRED", "夜里登记", quiet=True)
    assert env.alerts == [] and [r["code"] for r in problems.load() if not r.get("resolved_at")] \
        == ["NEEDS_HUMAN.CAPTCHA_REQUIRED"]
    problems.report("sync.favorites", "NEEDS_HUMAN.CAPTCHA_REQUIRED", "白天又登记")
    assert len(env.alerts) == 1


def test_partial_favorites_read_resolves_collect_captcha_but_zero_does_not(env, monkeypatch, capsys):
    """1202：真进收藏页签读回非空列表（哪怕只读到一截变成 FAVORITES_SUSPICIOUS）就清掉旧的验证卡；读回 0 条不清。"""
    old = _ids(3, "aaaaaaaaaaaaaaaa")
    _snapshot(old)
    problems.report("sync.favorites", "NEEDS_HUMAN.CAPTCHA_REQUIRED", "之前收藏页签被拦过")

    # 1) 读回 0 条（疑似限流/没加载出）：验证卡照旧留着
    monkeypatch.delenv(night_captcha.ENV_UNATTENDED, raising=False)
    monkeypatch.setenv("LWA_FAV_READS_PER_DAY", "0")
    Reader(monkeypatch, lambda m, body: {"nickname": "alice", "items": [],
                                         "partial": True, "stop_reason": "stalled"})
    code, _ = _run(capsys, full=True)
    assert code == favorites.EXIT_PARTIAL
    open_codes = [r["code"] for r in problems.load() if r.get("step") == "sync.favorites" and not r.get("resolved_at")]
    assert "NEEDS_HUMAN.CAPTCHA_REQUIRED" in open_codes

    # 2) 真读收藏页签并拿回非空数据，即使 partial=True 标了 FAVORITES_SUSPICIOUS，也要清掉旧验证卡
    Reader(monkeypatch, lambda m, body: {"nickname": "alice", "items": [_fav(old[0])],
                                         "partial": True, "stop_reason": "budget"})
    code, _ = _run(capsys, full=True)
    assert code == favorites.EXIT_PARTIAL
    open_codes = [r["code"] for r in problems.load() if r.get("step") == "sync.favorites" and not r.get("resolved_at")]
    assert "NEEDS_HUMAN.CAPTCHA_REQUIRED" not in open_codes
    assert "TRANSIENT.FAVORITES_SUSPICIOUS" in open_codes


def test_manual_verify_clears_collect_captcha_but_account_ok_does_not(env, monkeypatch):
    """1202：人工打开验证窗口确认解封时清掉收藏页签验证卡；无人值守 account_ok（只看主页）不误清。"""
    from link_brain.sources.xiaohongshu import accounts

    problems.report("sync.favorites", "NEEDS_HUMAN.CAPTCHA_REQUIRED", "收藏页签要人过验证")
    sync_state.account_ok()
    open_codes = [r["code"] for r in problems.load() if r.get("step") == "sync.favorites" and not r.get("resolved_at")]
    assert "NEEDS_HUMAN.CAPTCHA_REQUIRED" in open_codes

    monkeypatch.setattr(accounts, "ensure_reader",
                        lambda: {"risk_hold": {"code": "CAPTCHA_REQUIRED"}, "verifying": False})
    monkeypatch.setattr(accounts, "api", lambda m, route, **kw: (
        {"result": "opened"} if route == "/api/v1/verify/window"
        else {"risk_hold": None, "verifying": False, "verify_result": "cleared"}
    ))
    monkeypatch.setattr(accounts, "_hold_cleared_row", lambda msg: {"state": "ready", "message": msg})
    monkeypatch.setattr(accounts.time, "sleep", lambda _: None)
    out = accounts.open_verify(wait=True)
    assert out["state"] == "ready"
    open_codes = [r["code"] for r in problems.load() if r.get("step") == "sync.favorites" and not r.get("resolved_at")]
    assert "NEEDS_HUMAN.CAPTCHA_REQUIRED" not in open_codes
