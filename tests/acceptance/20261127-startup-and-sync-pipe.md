# 2026-11-27 修复重开 Obsidian 目录页空白、关窗断管炸同步及顶栏文案拼接（`fix/startup-and-sync-pipe-1127`）

## 起因

1. **关掉 Obsidian 撞断后台同步**：`spawnPy` 给长任务开启了 `detached: true` + `unref()`，但仍挂着父子 `stdout`/`stderr` 管道；关掉 Obsidian 后父端管道关闭，`sync-favorites`（经 `contextlib.redirect_stdout(sys.stderr)` 打印休息提示或 `read.dump_json` 收尾写入）继续向失效管道写字节，Windows 抛出 `OSError: [Errno 22] Invalid argument` / `BrokenPipeError`，被同步循环当成异常收尾、记为「同步未完成」。
2. **目录顶栏拼出矛盾状态「同步中 · 同步未完成，请打开账…」**：手动同步失败写完 `sync-status.json` 后、`sync-log.jsonl` 尚未写 `finished_at`（或进程未写完收尾）期间，`syncRunOpen()` 仅按时间窗口返回未关闭的 `manual` 行；`catalog-view.js` 将 `failed` 改为 `state: 'running'` 并保留原 `message`，`syncPhase` 又在找不到 `n/m` 时截取失败提示拼在「同步中」后面。
3. **重开 Obsidian 目录页每次空白、需要手动重载**：Obsidian 按列表顺序启用社区插件，`link-brain-actions` 在最后；旧 `onload()` 在 `loadData()` 和 `locateCollection()` 之前先调 `pageHost.attach()`，异步读完设置后再由 `noteTools.attach()` 触发第二次 `post-processor-change`。Obsidian 每次 `rerender(true)` 会先清空段落容器再等下一帧 `onRender`，若恰好撞上启动加载遮罩隐藏工作区（`offsetParent === null` / `offsetWidth === 0`），`onRender` 直接早退并清掉调度句柄，导致已清空的目录页面一直停留空白直到手动重载。

## 改了什么

| 入口 | 改动 | 回归用例 |
|---|---|---|
| `link_brain/cli.py`、`link_brain/read.py` | 为带真实系统 fd 的 `stdout`/`stderr` 包裹 `_SafeStdStream` / `_SafeBinStream`（不碰 `pytest` 无 `fileno()` 的内存流），遇到 `BrokenPipeError` / `EPIPE` / `EINVAL` 时将底层 fd 重定向到 `os.devnull` 并静默后续写入；`dump_json` 同步兜底 | `tests/test_broken_pipe_1127.py` |
| `obsidian-plugins/link-brain-actions/main.src.js`、`link_brain/assets/catalog-view.js` | `syncRunOpen` 对 `trigger === 'manual'` 若 `fetch_done` 为真或 `fetch_pid`/`pid` 已不在则判为已结束（返回 `null`）；`catalog-view.js` 仅对非 `manual` 多步后台同步做 `partialFail` 收尾并清空旧失败文本，`syncPhase` 显示「同步中（后台收尾）」并过滤失败措辞 | `tests/test_startup_and_sync_pipe_1127.cjs` |
| `obsidian-plugins/link-brain-actions/page-host.js`、`obsidian-plugins/link-brain-actions/main.src.js` | 保持 `lb-page-core` 逐字不变；`runOnce` 在执行页面脚本前等待 `plugin._readyPromise` 并在等待期卸载时跳过；`onload()` 先完成 `_readyPromise`（`loadData` + `locateCollection`）再同同步帧挂载 `pageHost.attach()` 与 `noteTools.attach()`；新增 `ensureOpenPagesRendered()`，在 `onLayoutReady`、短延迟巡检与 `active-leaf-change` 时对已脱离启动遮罩且仍空白的 `lb-page` 预览页调 `previewMode.rerender(true)` 补画，并在 `onunload()` 清理定时器；重编 `main.js` | `tests/test_startup_and_sync_pipe_1127.cjs`、`tests/test_page_host.cjs`、`tests/test_plugin_foundation.cjs`、`tests/test_plugin_mobile_1102.cjs`、`npm run build:check` |

## 实测

- `npm run build:check`：`main.js 是最新的构建产物`。
- `node tests/run-node.cjs --unit`：`114 passed, 0 failed, 0 skipped (114 files)`（含 `tests/test_startup_and_sync_pipe_1127.cjs`）。
- `python -m pytest tests/test_broken_pipe_1127.py tests/test_guards.py tests/test_tokens_1027.py -q`：`53 passed`。
- `node tests/run-node.cjs --ui catalog_host_ui`：`1 passed, 0 failed, 0 skipped`（外壳 Playwright 真实渲染通过；其余整套 UI 用例本轮未跑）。

## 体验预算

- `onload()` 在 `_readyPromise` 读本地配置后同帧挂载处理器，避免启动期双轮重绘；已有 `.lb-page-host` 或进行中的块被 `ensureOpenPagesRendered()` 跳过，0 次额外重排或重绘。
- 对 `manual` 结束后的空闲态与常规文件，无额外进程扫描或磁盘写入。

## 待作者：一步

1. 在 Obsidian 里重载一次插件（或重启 Obsidian 加载最新 `main.js`）后，再次彻底关闭 Obsidian 并重新打开，确认收藏目录页直接画出来、无需手动重载。
