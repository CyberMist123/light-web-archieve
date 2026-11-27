# 2026-11-27 修复 CLI 会话残留、多版本媒体硬链接去重与目录首屏非阻塞状态读取（`fix/perf-and-dedupe-1127`）

## 起因

1. **命令行模型调用持续残留一次性会话文件**：`ai_config.py` / `text_stream.py` 的 `claude -p` 预设和加固规则缺少 `--no-session-persistence`，后台或问答命令行调用结束后会在用户会话目录持续写盘留下一次性会话文件，久而久之拖慢并挤爆关联插件与工具扫描。
2. **多版本 RAW 同内容媒体重复占盘**：`storage.Staging.publish()` 发布 `raw/vNNNN` 时无条件落盘全部媒体副本，跨版本同体积同内容（SHA-256 一致）的视频/图片未复用，既多占硬盘空间又拉高库内文件体积开销。
3. **目录首屏先阻塞等待状态 JSON 读取**：`catalog-view.js` 拿到目录数据后，渲染卡片前先 `await Promise.all([refreshProblems(), refreshBili()])`，如果启动期或文件系统正忙，卡片绘制会跟着状态文件 I/O 一起排队等待。

## 改了什么

| 入口 | 改动 | 回归用例 |
|---|---|---|
| `link_brain/ai_config.py`、`link_brain/text_stream.py` | `CLI_PRESETS["claude"]` 与 `harden_command()` 自动补齐 `--no-session-persistence`（幂等不重复追加） | `tests/test_perf_and_dedupe_1127.py`、`tests/test_recall_table_1017.py`、`tests/test_text_stream_web_1026.py` |
| `link_brain/storage.py` | 新增 `dedupe_staged_assets`（`Staging.publish()` 时对与既有完整版本同体积同 SHA-256 的媒体改为硬链接）与 `dedupe_object_raw_assets`（按体积预筛后对齐旧多版本重复媒体硬链接） | `tests/test_perf_and_dedupe_1127.py`、`tests/test_raw_staging.py` |
| `link_brain/assets/catalog-view.js` | 首屏先发起 `statusReady = Promise.all([refreshProblems(), refreshBili()])` 并立刻渲染分类与卡片，在 `LB.keep(...)` 前再 `await statusReady` | `tests/run-node.cjs --unit catalog startup open_unreconciled test_assets_syntax ...` |

## 实测

- `npm run build:check`：`main.js 是最新的构建产物`。
- `python -m pytest tests/test_perf_and_dedupe_1127.py tests/test_recall_table_1017.py tests/test_text_stream_web_1026.py tests/test_raw_staging.py tests/test_guards.py tests/test_tokens_1027.py -q`：`76 passed`。
- `node tests/run-node.cjs --unit catalog startup open_unreconciled test_assets_syntax test_batch4_ui test_batch6_report_ui test_batch9_synclog_ui`：`31 passed, 0 failed, 0 skipped (31 files)`。

## 待作者：一步

1. 关闭并重新打开一次 Obsidian，实测冷启动速度与直接进入收藏目录页的手感。
