"""1127：claude CLI 加 --no-session-persistence 不留垃圾会话；多版本 RAW 同内容媒体硬链接复用。"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from link_brain import ai_config, storage, text_stream  # noqa: E402


def _sha(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest().lower()


def test_claude_cli_disables_session_persistence():
    preset = ai_config.cli_preset("claude")
    assert preset is not None
    assert "--no-session-persistence" in preset["command"]

    hardened = text_stream.harden_command(["claude", "-p"])
    assert hardened.count("--no-session-persistence") == 1

    again = text_stream.harden_command(list(hardened))
    assert again.count("--no-session-persistence") == 1


def test_publish_hardlinks_identical_assets_across_versions(tmp_path, monkeypatch):
    monkeypatch.setenv(storage.ENV_VAULT, str(tmp_path))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / ".lbhome"))

    src, sid = "bilibili", "BV000000synth"
    same_bytes = b"VIDEO-DATA-" * 4096
    v1_other = b"COVER-V1-" * 128
    v2_other = b"COVER-V2-" * 128  # 同长度不同内容

    with storage.stage_version(src, sid) as stg:
        (stg.path / "source.json").write_text("{}", encoding="utf-8")
        (stg.path / "assets" / "video.mp4").write_bytes(same_bytes)
        (stg.path / "assets" / "cover.jpg").write_bytes(v1_other)
        v1 = stg.publish(
            lambda v: {
                "version": v,
                "media": [
                    {"role": "video", "file": f"raw/{storage.version_name(v)}/assets/video.mp4", "download_status": "ok", "sha256": _sha(same_bytes)},
                    {"role": "cover", "file": f"raw/{storage.version_name(v)}/assets/cover.jpg", "download_status": "ok", "sha256": _sha(v1_other)},
                ],
            }
        )

    assert v1 == 1
    p1_video = storage.raw_dir(src, sid, 1) / "assets" / "video.mp4"
    p1_cover = storage.raw_dir(src, sid, 1) / "assets" / "cover.jpg"

    with storage.stage_version(src, sid) as stg:
        (stg.path / "source.json").write_text("{}", encoding="utf-8")
        (stg.path / "assets" / "video.mp4").write_bytes(same_bytes)
        (stg.path / "assets" / "cover.jpg").write_bytes(v2_other)
        v2 = stg.publish(
            lambda v: {
                "version": v,
                "media": [
                    {"role": "video", "file": f"raw/{storage.version_name(v)}/assets/video.mp4", "download_status": "ok", "sha256": _sha(same_bytes)},
                    {"role": "cover", "file": f"raw/{storage.version_name(v)}/assets/cover.jpg", "download_status": "ok", "sha256": _sha(v2_other)},
                ],
            }
        )

    assert v2 == 2
    p2_video = storage.raw_dir(src, sid, 2) / "assets" / "video.mp4"
    p2_cover = storage.raw_dir(src, sid, 2) / "assets" / "cover.jpg"

    assert p2_video.stat().st_ino == p1_video.stat().st_ino
    assert p2_video.read_bytes() == same_bytes
    assert p2_cover.stat().st_ino != p1_cover.stat().st_ino
    assert p2_cover.read_bytes() == v2_other


def test_dedupe_object_raw_assets_retrofits_existing_versions(tmp_path):
    obj = tmp_path / "_archive" / "xiaohongshu" / "0000000000000000deadbeef"
    v1 = obj / "raw" / "v0001"
    v2 = obj / "raw" / "v0002"
    (v1 / "assets").mkdir(parents=True)
    (v2 / "assets").mkdir(parents=True)

    blob_same = b"IMG-SAME-" * 1024
    blob_a = b"AAA-DIFF-" * 200
    blob_b = b"BBB-DIFF-" * 200

    f1 = v1 / "assets" / "image-001.webp"
    f2 = v2 / "assets" / "image-001.webp"
    d1 = v1 / "assets" / "image-002.webp"
    d2 = v2 / "assets" / "image-002.webp"

    f1.write_bytes(blob_same)
    f2.write_bytes(blob_same)
    d1.write_bytes(blob_a)
    d2.write_bytes(blob_b)
    (v1 / "manifest.json").write_text(json.dumps({"version": 1, "media": []}), encoding="utf-8")
    (v2 / "manifest.json").write_text(json.dumps({"version": 2, "media": []}), encoding="utf-8")

    assert f1.stat().st_ino != f2.stat().st_ino
    linked, saved = storage.dedupe_object_raw_assets(obj)
    assert linked == 1
    assert saved == len(blob_same)
    assert f1.stat().st_ino == f2.stat().st_ino
    assert d1.stat().st_ino != d2.stat().st_ino
    assert d1.read_bytes() == blob_a and d2.read_bytes() == blob_b

    # 幂等：再次扫描不会重复计入
    linked2, saved2 = storage.dedupe_object_raw_assets(obj)
    assert (linked2, saved2) == (0, 0)
