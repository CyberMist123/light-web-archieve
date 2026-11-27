# 2026-11-27 修复点击刚同步笔记弹出 `File already exists.`（`fix/open-note-reconcile-1127`）

## 起因

- 后台同步在高频写盘（原子写 `.tmp` → `os.replace`）时，Windows `fs.watch` 偶发漏事件，笔记 `.md` 已落盘（`adapter.exists` 为 `true`），但尚未进入 Obsidian 的内存索引 `vault.fileMap`（`vault.getAbstractFileByPath` 返回 `null`）。
- 此时在目录页点开卡片、`catalog-view.js` 落回 `app.workspace.openLinkText(lbPath(note), '', newTab)`；Obsidian `1.15.1` 查不到 `getFirstLinkpathDest` 时误判为「新建双链文件」，调 `fileManager.createNewFile` → `vault.create`，撞上磁盘已存在文件后直接抛出并弹出英文黑框 `File already exists.`（如果文件真缺失还会静默建出空白 `.md`）。

## 改了什么

| 入口 | 改动 | 回归用例 |
|---|---|---|
| `link_brain/assets/lb-page-lib.js` | 新增 `resolveFile` / `openNote`：先按标准化 NFC 路径查 `vault.getAbstractFileByPath`；未命中时若 `adapter.exists` 为真则先调 `adapter.reconcileInternalFile` 对账再走 `leaf.openFile`（双栏进 `otherPane`）；文件真缺失时中文提示「找不到本地笔记文件」且不走 `openLinkText` 建空文件；已有文件含 `#` 时也直接走 `openFile` | `tests/test_open_unreconciled_1127.cjs` |
| `link_brain/assets/catalog-view.js`、`trash-view.js`、`chat-view.js`、`wiki-view.js` | `openItem`、`openFromSide`、`openVaultFile`、回收站恢复「打开」、问收藏「存成笔记」/ 无插件兜底、Wiki 无插件兜底统一走 `LB.openNote` / `LB.resolveFile` | `tests/test_open_unreconciled_1127.cjs`、`tests/test_catalog_other_pane_1104.cjs` |
| `obsidian-plugins/link-brain-actions/main.src.js`、`problems-ui.js`、`report-ui.js`、`note-tools.js` | 插件新增 `resolveVaultFile` / `openVaultNote`，接入 `openArchiveSource`、`ingestInbox`（防 `vault.create` 撞名）、问题面板打开条目、同步记录打开笔记、分 P 链接跳转，并重建 `main.js` | `tests/test_open_unreconciled_1127.cjs`、`npm run build:check` |

## 实测

- `npm run build:check`：`main.js 是最新的构建产物`。
- `node tests/run-node.cjs --unit`：`113 passed, 0 failed, 0 skipped (113 files)`（含 `tests/test_open_unreconciled_1127.cjs`）。
- `python -m pytest tests/test_guards.py tests/test_tokens_1027.py`：`45 passed`。
- UI 层（Playwright 真实浏览器用例）：本轮未跑。

## 体验预算

- 对命中内存索引的既有笔记仍为同步 `getAbstractFileByPath` + `leaf.openFile` / `openOther`，打开延迟无新增开销（0 ms）。
- 仅在 `getAbstractFileByPath` 为 `null` 时按需 `exists` + 单文件 `reconcileInternalFile`。

## 待作者：一步

1. 在 Obsidian 里重载一次 `Link Brain Actions` 插件（或重启 Obsidian），再点击之前点击报错的那张刚同步入库卡片，确认不再弹出英文 `File already exists.` 并正常进入笔记页。
