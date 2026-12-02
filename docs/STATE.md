# Current State

- 2026-12-02（`feat/hidden-archive-1202`，未部署、未合并）：新增可选隐藏归档布局（`._archive/` + `._trash/` + 可见 `_attachments/<source>/<id>/` 与 `全文/<doc_id>.md`），新库默认仍为可见布局 `_archive/`（保 P7 手机承诺）；前后端归档根/附件目录收敛至唯一入口，双目录冲突拒写并登记 `NEEDS_HUMAN.ARCHIVE_LAYOUT_CONFLICT` + 状态栏提示；新增双向可续跑可回退迁移器 `archive-layout`、隐藏媒体阅读视图/实时预览改写（可见布局零开销）、明确清单状态文件 1s 轮询器与两种布局统一的机读版只读自定义视图（`link-brain-agent-view`）。
- 2026-12-02 **已部署**（`fix/subcomments-20floors-1202`，未推送；配合读取组件 `sub20-60ph-1202` 与 `commentFloors=20`）：① `comment_fill.survey()` 默认跳过前 N 楼缺口超过 `AUTO_SKIP_MISSING`（300，可用 `LWA_FILL_MAX_MISSING` 调或 `--only`/手动传入 `max_missing=0`）的测试用超大热帖，让后台专注补齐普通帖（并改按缺口从小到大优先清小缺口）；② `adapter._detail_kwargs()` 为常规非全量抓评论设默认 `comment_budget_s=240`，防新入库热帖单篇卡死 10 分钟；③ 读取组件默认楼中楼展开上限调至 20 楼、收藏页签滑块不再连坐冻结楼中楼 12 小时及删除 `sub-per-hour.json`（稳态按 60 次/小时跑）。
- 2026-12-02 **已部署**（`fix/fav-incremental-and-fill-1202`，未推送）：① 解决收藏全量 7 分钟预算/HTTP 461 死循环与漏抓平衡：取消默认按天自动全量（`FULL_MAX_DAYS = 0`，设 `LWA_FAV_FULL_MAX_DAYS>0` 可恢复），增量已知缓冲调高到 `STOP_KNOWN_DEFAULT = 30`，`mode == "full"` 只读到一截且读回非空时清掉 `full_next` 防止永久卡死，`--from-snapshot` 改认 `max(full_at, at)` 7 天内有效；② 堵住 `comment_fill.note_failure()` 无限重开死帖漏洞：失败开页照记 `history` 计入 `DAILY_OPENS_PER_NOTE`，已 `stuck` 帖慢速重试再败时刷新 `stuck_at` 并递增 `stuck_rounds`（3→7→14 天退避），`_settle()` 同步清理 `stuck_rounds`。
- 2026-11-27 **已部署**（`fix/perf-and-dedupe-1127`；未推送；更新 `vault\_archive` 目录/星标页面脚本并执行本机库瘦身清理）：① `ai_config.py` / `text_stream.py` 给 `claude -p` 预设和加固规则加上 `--no-session-persistence`，不再每次命令行调用都残留一次性会话文件；② `storage.py` 为 `Staging.publish()` 增加跨版本同内容媒体硬链接去重（`dedupe_staged_assets`）与既有对象清理入口 `dedupe_object_raw_assets`（按体积预筛后核 SHA-256）；③ `catalog-view.js` 首屏不再阻塞等待 `refreshProblems` / `refreshBili` 才画卡片；④ 作者授权下完成本机收藏库启动卡顿根治与瘦身。验收见 `tests/acceptance/20261127-perf-and-dedupe.md`。
- 2026-11-27 **已部署**（`fix/startup-and-sync-pipe-1127`；未推送；更新插件三件套与 `vault\_archive` 页面脚本）：一并修复三处联动故障——① 关掉 Obsidian 后 detached 子进程写失效管道触发 Windows `OSError: [Errno 22]` 炸断后台同步：`cli.py` 对真实 fd 的 `stdout`/`stderr` 装断管保护（`_SafeStdStream` 遇 `BrokenPipeError`/`EPIPE`/`EINVAL` 自动把 fd 切到 `os.devnull` 并静默），`read.dump_json` 同步兜底；② 目录顶栏拼出「同步中 · 同步未完成，请打开账…」：`main.src.js` `syncRunOpen` 核验 `manual` 的 `fetch_done` / 存活 pid，`catalog-view.js` 不再把结束的 `manual` 强制写成「同步中」并清掉收尾阶段的失败旧文案；③ 每次重开 Obsidian 目录页空白要手动重载：`main.src.js` `onload` 等 `_readyPromise`（配置与仓根）就绪后同帧挂载 `pageHost` + `noteTools`（`page-host.js` `runOnce` 对齐 `_readyPromise` 与卸载检查），并由 `ensureOpenPagesRendered()` 在 `onLayoutReady` / 遮罩退掉 / `active-leaf-change` 自动巡检补画被 Obsidian 启动 `offsetParent === null` 提前退出的 `lb-page` 预览块。验收见 `tests/acceptance/20261127-startup-and-sync-pipe.md`。
- 2026-11-27 **已部署**（`fix/open-note-reconcile-1127`；未推送；更新插件三件套与 `vault\_archive` 页面脚本，未打断正在跑的收藏同步）：修复点击刚同步入库卡片弹出英文 `File already exists.`——根因为 Windows `fs.watch` 偶发漏掉原子写后的新 `.md` 文件（磁盘已存在但未进 Obsidian `vault.fileMap`），旧代码回退 `openLinkText` 被 Obsidian 当成新建双链调 `vault.create` 撞名报错。`lb-page-lib.js` 新增 `resolveFile` / `openNote`（未进内存索引但磁盘存在时先 `adapter.reconcileInternalFile` 再 `leaf.openFile`，真缺失时提示中文错误且不建空白 `.md`），`catalog-view.js` / `trash-view.js` / `chat-view.js` / `wiki-view.js` 与插件 `main.src.js`（`resolveVaultFile` / `openVaultNote` / `openArchiveSource` / `ingestInbox`）、`problems-ui.js`、`report-ui.js`、`note-tools.js` 同步接入并重编 `main.js`。验收见 `tests/acceptance/20261127-open-reconcile.md`。
- 2026-11-26 01:40 **已部署** main 69ca443（本地 ff `claude/sync-calm-1126`，**未推送**；插件三件套与 vault 一致、没动页面；仓外 `~/.link-brain/comments-fill.cmd`、`mention-notify.cmd` 改用 `.venv`，旧件 `.bak-1126`；后台补评论在号锁放下后停掉旧进程、经 LwaCommentsFill 用新代码重起）**同步歇一歇**：查明收藏同步自 11-01 起基本没读成（切到收藏页签就弹验证，1028 自动解除重发撞限频、报「刚同步过」退出 0，两晚提醒没触发）。收藏页签撞验证不再自动解除；没人看着时被拦过就歇并登记一条要人过验证；一天最多读 4 次；全量 14 天一次；补评论白开 3 次就停、同一篇一天最多 3 次；细分标签模型挂了不再让夜跑 exit=1；登录自检改用 `.venv`；夜里歇着时登记的「需要验证」只进列表不推。另把 11-14 起主树未提交、已在线上的 8 个文件落成一笔。离线测试全绿，验收见 `tests/acceptance/20261126-sync-calm.md`（含待作者 4 步）。
- 2026-11-25 **本机后端修复（未推送）**：相同 UTF-8 字节不改写可见笔记 / agent.md；附件无下载 / 转换成功时跳过重渲；评论补抓与验证后仅纯渲染、保留实际状态提示。真库只读 2104 篇 / 4208 个 Markdown，4192 个不写、16 个既有差异，零落盘；关库过夜再开待观察。验收见 `tests/acceptance/20261125-reindex.md`。
- 2026-11-16 20:21 **已部署** main 4491d29（本地 ff `claude/wiki-diary-hotkey-1116`，**未推送**；插件三件套拷进 vault，旧件备份 `~/.link-brain/plugin-bak-1116-deploy`；只重写 `_archive/wiki-page.js`，没跑整套 catalog）：Wiki 一键跳当日日记快捷键——新命令「Wiki：打开今天的日记」默认 Mod+Shift+D（插件留 `pendingWikiDiary` 单子 30 秒有效 + `link-brain:wiki-diary` 事件，页面首画 / onReuse / 事件三处接，数据没读完不接防重复建），设置 ③ 加「Wiki 日记快捷键」录键行（写的就是 Obsidian hotkeyManager / hotkeys.json；Esc 取消、Backspace 清空、被别的命令占了不改并点名、可回默认）。主树里 11-14 起未提交的问题面板 / 后端 7 个源文件原样保留（线上就是它们；核过当时线上 main.js = HEAD + 这些源的构建），这次 main.js 用合并后源码 + 它们重建。验证：`build`，node 全套 147 过 / 0 挂。**待作者**：Obsidian 重载插件后按 Ctrl+Shift+D、设置 ③ 改一次键。
- 2026-11-14 22:42 **已部署**（本地 ff `feat/portal-link-1114`，**未推送**；页面脚本写回 `vault\_archive\*.js`，插件 `data.json` 配入外部入口）：收藏库顶栏可选外部站点快捷入口（`LB.portalJump` / `portalInfo` / `openPortal`）——`data.json` 未设 `portalUrl` 时零渲染、不改任何默认布局；配置 `http(s)` `portalUrl` + `portalLabel` 后在目录页、星标页、问收藏页顶栏跳转区及个人 Wiki 首页 / `···` 菜单渲染一键外跳按钮，并随 `link-brain:settings` 热更新。新增单测 `tests/test_portal_jump_1114.cjs`，`test_catalog_plus_1021` / `test_wiki_view_1029` / `test_wiki_view_1031` / `pytest test_guards` / `privacy_gate --all` 全绿。
- 2026-11-13 23:48 **已部署** main 13912a7（本地 ff `fix/sandbox-audit-1113`，**未推送**；插件三件套拷进 vault、旧件备份 `~/.link-brain/plugin-bak-1113-deploy`，`catalog` 重写页面脚本，2104 篇）：开源前洁净沙盒体检与三轮体验打磨——① 首次开启插件 80ms 进设置页、先后台拉起 `installBackend` 再渲染（消除 4 红框与重复弹窗）、`spawnPy` 非独占短探针限流、网页端未开显示「○ 没开」、B 站新库前置报错写 `last-sync.json`、随包 `imageio-ffmpeg` 兜底抽帧转写、目录退回滚动恢复与多 P 折叠保星标、Wiki 未改块 `Ctrl+Z` 撤整页；② 新库默认 `BIG_CATS` 换成 10 个通用分类；③ 目录顶栏加单行 `分类 ∨`（清幽灵筛选、外移救活二级子类胶囊）、去掉索引编辑旁重复分类 wiki、侧栏平台与收藏墙联动及 B 站待选合并直达、懒人安装跑完「去看收藏 →」、首日保种子词 + 非默认收藏夹名兜底归类 + 首跑/B 站同步后衔接 AI 补归类；④ Wiki 目录顶栏一键「日记」（留未归类、零弹窗防跳滚）、修新建页误生子页 / 连字符飘高 / 收起右栏时工具条右溢出、解锁多级子页拖排嵌套与索引编辑子类顺滑拖拽，外加待办勾选、环绕图层级、`[[` 联想与 `![[...]]` 嵌图、问收藏追问排除源 `avoid` / 改提问胶囊、B 站笔记映射与视频控件唤醒 / 批注 `★` 保焦点等 9 处修复。验证：`build:check`，node 单测 110/110，pytest `test_guards` 等相关全过，`privacy_gate --all` 过。**待作者**：Obsidian 重载插件后看目录 `分类 ∨`、Wiki 一键「日记」与子页拖动。
- 2026-11-10 19:40 **已部署** main f28429f（本地 ff `claude/wiki-fold-indent-1110`，**未推送**；插件没改，`catalog` 重写页面脚本）：作者实测后再改一轮——编辑工具条只留 列表 / 待办 | B I U 高亮 ⊘清除格式 | 附件（正文 / H1–H3 / 删除线 / 色点去掉，已有字色照样显示）；分屏（中等宽度）收起左栏时右栏回到右边；页头引用数算附件；图片悬停出 靠左 / 居中 / 靠右（文字绕排）/ 原大、拖角改大小，存成 `![名|右|300](…)`（Obsidian 认宽度、不认并排）。验证：test_wiki_view_1029/1031 过，静态快照看过排版。**待作者**：Obsidian 里拖图片角、点靠右。
- 2026-11-10 18:55 **已部署** main 4f29937（本地 ff `claude/wiki-fold-indent-1110`，**未推送**；插件没改，`catalog` 重写页面脚本）：Wiki 左右栏都能收起（字钮「收起」/「展开大纲」，记住）；正文 Tab / Shift+Tab 全角缩进、回车沿用、Shift+Enter 段内换行；加粗 / 斜体 / 下划线 / 删除线 / 高亮 / 6 种字色（工具条第二行 + Ctrl+B/I/U）；贴图 / 拖文件 / 「附件」钮 → 新后端 `pwiki attach` 存 `PersonalWiki/附件/<年-月>/`，附件和收藏引用一套编号、右栏同列、页头引用数算附件；GitHub 链接渲染成 owner/repo，点开走内置网页浏览器，`gh:` 补全；去掉文件夹大号编号和页头标签胶囊。验证：test_wiki_view_1029/1031 过，pytest（主树 .venv）wiki 相关全过，静态快照看过排版。**待作者**：Obsidian 里实测（贴截图、拖 PDF、点 GitHub 链接——要先开核心插件「网页浏览器」）。
- 2026-11-05 03:45 **已部署**（本地合并 `claude/installer-1103`，**未推送**；只改后端，插件三件套不变）：虚拟机第二次复测——`setup run` 在 Obsidian 关掉后确实接着跑了（detached 生效），但同步仍失败。reader.log 说明：上一轮关浏览器卡住、读取服务 `taskkill /T` 失败留下的 chrome 还占着 `xhs-profile`，这轮读取服务「browser launch hung >1m30s」自己退出 → sync-favorites DISCONNECTED 退 5 → pipeline 当成号的事记 NEEDS_HUMAN、专辑 / 评论按「要你处理」跳过。修：`accounts.ensure_reader` 确认服务不在时拉起前 `_kill_profile_browsers()`（只杀命令行带本账号目录的 chrome；服务应答时不走这条路）；pipeline 同步退 5 按子命令结果 code 分开——READER_DOWN_CODES 归 `TRANSIENT.DISCONNECTED`（插件给「重试」）、文字说「读取组件在这一步没起来」、顺手 `ensure_reader` 一次；不在这一轮重读收藏。新用例两条。**虚拟机里后端**：本机 `uv build` 的 wheel 直接 `--reinstall-package` 进 `~/.link-brain/py`（版本号还是 0.2.5，和 Release 不同一份；发 v0.2.6 时回填校验值）。读取组件本体（Go，不在本仓）的 `taskkill /T pid: exit status 1` 没动，记一笔。**待 GPT**：虚拟机里再点一次「一键装好 / 跑完」看同步能不能走完，再走「同步中重开 Obsidian」。
- 2026-11-06 **已部署**（本地 main，**未推送**）：Wiki 目录多级——每页右边悬停出 ＋，在这页下面加子页（标签 `上级/<id>` 挂上级，目录缩进、可折叠，TAGS 里不显示；上级删了子页回原处）；标题含「日记」的页点 ＋ 直接建今天日期那篇（已有就打开）。后端 `pwiki create --tag`。`catalog` 重写页面脚本。验证：test_wiki_view_1029/1031 过；pytest 本机没装没跑。**待作者**：Obsidian 里点一下日记的 ＋。
- 2026-11-05 03:15 **已部署**（本地合并 `claude/installer-1103`，**未推送**）：GPT 在虚拟机走首次安装 → 扫码 → 自动同步 → **同步中重开 Obsidian 整轮失败**（`D:\lwa-vm\shots-1105\验收报告-1105.md`）。根因：Electron/libuv 把插件直接起的子进程放进「父进程退出就全杀」的 Job，`setup run`（pid 9484）跟着 Obsidian 死、`setup-run.json` 停在 running/sync；它起的同步孙进程按 SILENT_BREAKAWAY 活下来但管道断了，写进度 `OSError: [Errno 22]`，同步记成失败。宿主机实验证实 detached + unref 的子进程在父进程退出后存活。修：`spawnPy` 的 exclusive 任务（一键装好 / 同步 / 抓评论）detached + unref（管道照旧，Obsidian 关掉后 Python `stdout_emit` 切日志文件）；账号卡查询超时 1 分钟后自动浅查一次（升级后机器忙时一直停在「超过 20 秒没有结果」）。`tests/test_spawnpy.cjs` 补断言。node 107/107。部署：三件套拷进 vault（备份 `~/.link-brain/plugin-bak-1105c-deploy`）和共享盘。顺带：D 盘被虚拟机快照占满（0 字节）导致提交失败、虚拟机被暂停；删了孤儿 `.sav`（6.4 GB）后恢复，Win11 ISO（9.1 GB，作者定删）留给作者自己删；快照「已登录-1104」（44 GB）还在。**待作者 / GPT**：虚拟机换新三件套后再走一遍「同步中重开 Obsidian」（预期：setup run 接着跑、重开后续画、不失败）；小红书专辑在 `setup run` 同步之后的「读小红书专辑」那一步自动读（这轮没跑到）。
- 2026-11-05 01:55 **已部署** main 50ab305 = 本地合并 `claude/installer-1103` `c978529`（**未推送**）：GPT 只读审查（提示词 `docs/CODEX-REVIEW-PROMPT-1105.local.md`，报告作者转来）逐条核实后修的一批——后端自举：已有入口但跑不起来 → 删掉坏的重装、自检过了也重新定位、另一个窗口持锁时等它装完；超时杀树先等 `plugin.killTree` 做完；语音转文字：设置④ / 教程推荐 / 懒人卡片三个入口都接同一个后台下载，待办 `setup.asrPending` 落盘、取消撤掉、重开接着装，下载期间取消不把 mode 合回来；扫码后「跑完接着同步」只在这一轮已过「确认登录」时排、落盘 `setup.syncAfterRun`、本轮已同步不多跑、重开补跑；点「登录」浏览器目录还没有时等 300 秒；读取组件 / OCR 安装跨库一把锁；续画带 detail、状态栏同步篇数、教程异步判断回看 guideDone。新用例 `tests/test_install_followups_1105.cjs/.py`。部署：插件三件套拷进 vault（备份 `~/.link-brain/plugin-bak-1105b-deploy`）和 `D:\lwa-vm\share\link-brain-actions`；页面脚本没变，没跑 `catalog`。验证：build:check；node 107/107；pytest 相关文件过（`test_procs` live 杀树那条本机一直红）。**没在虚拟机复验**。GPT 报告里没动的：B4（Python 补丁与插件整文件写的交错窗口）、B7（老库页面迁移与重渲笔记的覆盖窗口）、「刚刚确认」时间不走、usage TTL 排队、教程翻页监听累积。**待作者**：虚拟机从「干净系统」快照按 GPT 第四遍清单走（1、2、5、6、9、10、11 这几步是这次改到的）。
- 2026-11-05 01:25 **已部署** main 1dae435 = 本地合并 `claude/installer-1103`（PR #91，v0.2.5；**未推送**，作者说「同步 github」才推）+ 1105 两处修复 `12b40e7`：①装后端超时杀树改走插件 `killTree`（§6.2 禁止自己 `taskkill /T`，PR 91 八个 pytest 全红的根因 `test_procs::test_no_taskkill_tree_left_in_code`）；②首轮结束「装好了，还没同步」是成功却 `ms:0` 常驻，盖住设置页导航（虚拟机截图 26 / 27），改成只有没成的才常驻。部署：插件三件套拷进 vault（旧文件备份 `~/.link-brain/plugin-bak-1105-deploy`）和虚拟机共享盘 `D:\lwa-vm\share\link-brain-actions`（同一份，`插件版本.txt` 已更新）；`.venv` 用 `uv pip install -e . --no-deps` 刷新元数据后 `link-brain version` 报 0.2.5；`catalog` 重写（2079 篇，昨天 2081）。验证：node 单测 106/106、`build:check`、pytest `test_procs` 守卫 + `test_setup_run_1009` + `test_vc_runtime_1103`。**待作者**：Obsidian 重载插件看设置页 / 目录页；虚拟机从「干净系统」快照再走一遍（先让 GPT 按 `docs/CODEX-REVIEW-PROMPT-1105.local.md` 审一遍阻断事由）。
- 2026-11-04 20:27 **已部署** main fad0161（PR #93）：问收藏来源里「我保存的」那一行点不开（`openSavedInline` 对 NodeList 调 `filter`，真浏览器里抛错；加静态守卫 `tests/test_nodelist_guard_1104.cjs`）；开着两栏时从目录点开的笔记放到另一栏、目录不跳走，只有一栏照旧（`LB.otherPane()`）。顺带部署了已合进 main 的 PR #90（插件打成单个 main.js）。主工作树 ff、插件三件套拷进 vault（旧插件文件备份 `~/.link-brain/plugin-bak-1104-deploy`）、`catalog` 重写页面脚本（2081 篇）。**待作者**：Obsidian 重载插件，问收藏点一下「我保存的」、双栏点一下目录卡片。

- 2026-11-02（`claude/kind-ramanujan-rc0zqa`，未部署；云端 Linux 只跑了离线测试）**桌面插件打成单个 main.js**（解决上一步留下的「BRAT 装的桌面版只有页面能显示」）：`tools/build_plugin.cjs` 改成整个 `main.src.js` 交给 esbuild（`format:'cjs'`、`platform:'node'`，`obsidian` / `electron` / `@electron/remote` / Node 内置 external，`.css` 用 text loader），不再手拼 IIFE 前缀，`LBPageHost` / `LBNoteCss` 两个全局名没了。`main.src.js` 里 21 处按插件目录路径 `require` 改成顶部 `LB_MODULES` 表里的 `require('./xxx.js')`（esbuild 包成第一次调用才执行的函数，手机上照样一个 Node 模块都不碰），删了「先删 require 缓存再加载」那段（重载插件会重新执行 main.js）；`note-actions.js` 用打进来的 `note.css`；`library-ui.js` 的 `fs/promises` 用到时才 require。单测：vm 跑 main.js 取顶层名字的几个用例改从 `module.exports` 取（补导出 `mergeSettings` / `selectKillPids` / `LinkBrainSettingTab` / `externalSyncText` / `ConfirmModal` / `cleanLinks` / `parseCatsText` / `serializeCats` / `LB_MODULES` / `noteCssText`），钉源码文本的断言改钉 `main.src.js`，挂载点用例改成替换 `LB_MODULES`；`doctor.PLUGIN_FILES` 只剩 `main.js` / `manifest.json` / `styles.css`。新用例 `tests/test_plugin_single_file_1102.cjs`（插件目录只有三个文件、按路径 require 一律报错，桌面 onload 照样加载 28 条命令、设置页、8 个 onload 模块和 13 个按需模块）。**待作者**：Obsidian 桌面真机加载一次（设置页 / 首次引导 / 图片导航 / 笔记页动作），BRAT 真装一次，手机真机再看一眼。

- 2026-11-02（同一分支第二步，作者定方案一：只装一个插件）**同一个插件手机上也装**：manifest `isDesktopOnly:false`；`main.js` 改成构建产物——源 `main.src.js`，`npm run build`（`tools/build_plugin.cjs`，esbuild 0.25.10）把 `page-host.js` 打成 IIFE（`LBPageHost`）放在前面、`main.src.js` 原样跟在后面（顶层名字不变，单测照旧 vm 跑 main.js；打包段的 `use strict` 挪进 IIFE）；CI 先 `npm run build:check`。`main.src.js` 顶上 `path` / `fs` 改成首次读属性才 require 的代理、`spawn` 调用时才 require、下载文件夹默认值没有 Node 就留空——手机上加载 main.js 不碰任何 Node 模块。`onload` 遇到 `app.isMobile` 走 `onloadMobile`：只注册 lb-page 处理器 + 经 `vault.adapter` 读 `note.css` 注入 head，不加命令 / 设置页 / 状态栏、不读 data.json；`onunload` 只拆这两样。页面侧 `lb-page-lib` 的 `provider()` 在手机上返回 null（和以前「手机上没有插件」一模一样的只读路：按钮不画，或 `LB.need` / `LB.ensure` 说「手机上只能看…」），笔记里的「现在抓全部评论」入口本来就只在桌面插件加的 `body.lb-actions-on` 下显示。`pageBlock=dataviewjs` 只留作兜底，没有设置页开关。新用例 `tests/test_plugin_mobile_1102.cjs`（没有 child_process 等的假环境里加载 / onload / onunload 不抛、只注册处理器、打进去的处理器能跑页面、手机上 provider 为 null、桌面照旧）。`doctor.PLUGIN_FILES` 不再要 `page-host.js`（打进 main.js 了）；守卫只扫 `main.src.js`（构建产物跳过）。顺手：合进作者修好的 main（6c0d389），`test_python_path` 托管目录那条预期改成 `path.win32.join`（Linux 上本来就红）。**待作者**：手机真机装一次（打开目录 / 问收藏 / 一篇笔记的批注）。补：`note.css` 也当字符串打进 main.js（`LBNoteCss`，手机上不再读插件目录——BRAT 只下 main.js / manifest.json / styles.css）；`python-release.yml` 发版前跑 `build:check`，并把插件 main.js / manifest.json / styles.css 挂到同一个 Release（BRAT 用）。**还没解决**：桌面端 main.js 运行时按路径加载另外 20 来个 ui 文件，BRAT 装的插件目录里没有它们（桌面只有 lb-page 页面能显示），要么也打进 main.js，要么 BRAT 先不对外。

- 2026-11-02（`claude/beautiful-lovelace-tpdv2a`，未部署；云端 Linux 只跑了离线测试 + 外壳 Chromium）P8 去掉最后一个硬依赖 Dataview：①插件新文件 `page-host.js`，`onload` 最前面 `registerMarkdownCodeBlockProcessor('lb-page', …)`：块内容 = 脚本名 + `名字: JSON` 参数（以 Path 结尾的补仓根前缀），找仓根 → 读 / 复用已编译的 `_archive/<脚本>` → 给 Dataview 同样大小的 `dv`（container / component / current / page / el / paragraph / `__lbCodeVer`）+ `app` 跑；`.md` 变了 2.5 秒防抖重跑、`component.render()` 立即重跑、`link-brain:refresh-pages` 全部重跑；读不到 / 抛错只在这一块画 `.lb-page-fail`；块卸载 / 插件卸载（`detach`）逐个清。载入核心唯一源 `assets/page-bootstrap.js` 的 `lb-page-core`，插件里是逐字副本（`tools/sync_tokens.py` 拷，`tests/test_page_host.cjs` 锁）。②后端 `catalog._page_bootstrap(script, params, mode)` 默认写 ` ```lb-page `，`page_block_mode()` = 环境变量 `LINK_BRAIN_PAGE_BLOCK` > 插件设置 `pageBlock` > `lb-page`，`dataviewjs` 照旧写旧引导；目录 / 星标 / 问收藏 / Wiki / B 站挑选 / 回收站（脚本挪到 `_archive/trash-page.js`，md 不再烤整段）/ 笔记批注块（`render.annotate_block`）全换。旧库：`catalog build` 重写页面 md，笔记里的批注块由 `migrate_note_blocks` 只换那一块（`page-blocks.json` 记做过的写法，换了写法才再扫），夜跑 `catalog` 两步都会触发；`problems repair` 只在有目录类问题时跑 `catalog`，不保证触发。③Dataview 降为不需要：`doctor` 去掉那一行、`setup` 删 `dataview` 组件（老设置里的 id 当退役项）、`pipeline.needs_you` 逻辑留着但 Dataview 不进去、`catalog` 不再附「JS 查询没开」；插件删 `DATAVIEW_HINT` / `dataviewBanner` / 启动和设置页提示 / home-ui 的 Dataview 行，只留 `legacyPageHint`：打开的页面或笔记里还是我们的旧 dataviewjs 块、Dataview 又不可用时，这次打开 Obsidian 提示一次「刷新目录」。④`mdsafe` 两边把 ` ```lb-page ` 围栏也换成 text（不可信文本不能借它跑 `_archive` 里的页面脚本）。⑤各 view 的「外层代码块隐形 / overflow 放开」CSS 对 `.block-language-lb-page` / `.cm-lang-lb-page` 各加一份。验证：pytest 全过；`node tests/run-node.cjs --unit` 新增 `test_page_host.cjs` 10 条全过，其余 6 条红在 main 上同样红（时区 / Windows 路径）；UI 层外壳默认走处理器，`catalog_host_ui` 吸顶 / 重跑不失焦照过，其余 15 条红在 main 上同一处红（没有 msedge、外壳老问题）。**待作者**：Obsidian 真机看目录 / 问收藏 / Wiki / 回收站 / B 站挑选 / 笔记批注块（阅读视图 + 实时预览）、关掉 Dataview 再看、手机端怎么办（见 PR）。

- 2026-11-02（`claude/awesome-newton-08kqfq`，未部署）安装路线第 1、2 步——发布地基：①新工作流 `.github/workflows/python-release.yml`：推 `v<版本>` 标签（或手动填版本号）→ 先核对 标签 = `pyproject.toml` = 插件 `manifest.json` 三处版本不等就失败 → `python -m build` 出 wheel + sdist → 装进临时 venv 跑 `link-brain version` 核对 → `uv pip compile --generate-hashes` 出带 sha256 的 `requirements.lock` → `SHA256SUMS` → 四样发成 GitHub Release（不发 PyPI）。②版本只有一个来源：以 `pyproject.toml` 为准（wheel 元数据 / importlib.metadata 都从它来），`link_brain.__version__` 改读包元数据、没装时退回读 pyproject、都读不到给 "0"；`mcp_server.SERVER_VERSION` 跟它；`tests/test_guards.py::test_version_single_source` 守 pyproject = manifest = `__version__`；CLI 新 `version` 子命令，stdout 一行 `{ok, code, message, version, python, executable}`，不建 parser、不 import read（依赖装坏了也要能答）。③装成 wheel 后读不到仓库文件的三处：`problems._plugin_version` 有仓库才读 manifest、否则用 `__version__`；`docs/deep-report.md` 全文搬进 `link_brain/assets/`（原位留指路牌，package-data 加 `assets/*.md`）；`accounts.tool_roots` 的 `repo_root()/tools` 存在才列。其余 `repo_root()` 都是 cwd / PYTHONPATH / 程序目录身份用途，没动。验证：Linux 容器 `pip install -e .[dev]` + `python -m pytest -q` 全绿；`node tests/run-node.cjs --unit` 98/99（`test_l4_contracts.cjs` 的命令表 6 条断言在 main 上同样红，插件 10-31 加了命令没改断言）；UI 层 15 挂全是 msedge 不存在；wheel 装进干净 venv `link-brain version` / `import link_brain.wiki` 读到随包的 deep-report.md。没验：Windows；工作流本身要推一次标签才真跑过。
- 2026-11-02（`claude/sharp-rubin-c2a57r`，未部署、未在 Windows 上验）P8 托管模式——插件装进任意一个 Obsidian 库、机器上没有 Python 也能自己装好后端（docs/SETUP-CONTRACT.md「11-02 托管模式」）。新文件 `obsidian-plugins/link-brain-actions/backend-install.js`：`ensureBackend` 五步（下载 uv 0.13.6 → `uv python install 3.12` → `uv venv ~/.link-brain/py` → `uv pip install --require-hashes` lock + wheel → `link-brain version` 自检），`.part` 续传 + sha256 对上才改名，每步 `onProgress`，失败 `{ok:false, code, message}` 不抛；`--upgrade` 装到 `py-<版本>/`、自检过了才切 `config.json.backend_dir`、上一版留一份，`rollbackBackend` 切回。`main.js`：`pickBackend` 顺序 仓库 → 托管目录 `link-brain(.exe)` → PATH；`whichCommand` 托管目录是固定候选；`pickPython` 退回裸 python 前先找，只找到 WindowsApps 别名桩 = 没有 Python（起进程前就说「找不到 Python…一键装好」）。`onboarding-ui`：`needsOnboarding()` 后端缺失也返回 true；启动时缺后端先自装再走首次自动跑；设置页顶部提示多了「一键装好」。设置页 ⑥ 后台程序：托管模式下「后端命令」「Python 路径」只读、加「更新后端」「退回上一版后端」。Python：`deps.python_exe` 加托管环境一档（`pythonPath` → `~/.link-brain/py` → 源码仓库才猜 `.venv` → 当前解释器）；`components._pip_install` 有 `~/.link-brain/bin/uv` 就用 uv，失败按输出分 `PERMANENT.BAD_PACKAGE` / `TRANSIENT.NETWORK`。**待**：① LWA 自己的 Release v0.2.0（wheel + requirements.lock + SHA256SUMS，另一个会话的发布工作流）发出来后回填 `BACKEND_RELEASE.wheelSha256 / lockSha256`，为空时「一键装好」如实说「还没发布」；② 干净 Windows 上走一遍（PR 描述有逐条步骤）。pytest / node 单测全过（`test_l4_contracts.cjs` 在 main 上本来就红：命令表 7≠6，不是本分支的）。

- 2026-10-31 23:25 **已部署** main cd69ae3（catalog 重建，回收站.md 已带新脚本）回收站分小红书 / B 站（两个平台都有东西才出切换）、每行可勾、全选、批量恢复 / 彻底删除（一次 trashAction 带全部 id，删前确认）。截图自查用真回收站数据（58 篇，B 站 20）。问收藏 / Wiki 页头位置是 Wiki 会话 3cbbff1 改的，没动（主工作树 chat-view.js 有它未提交改动）。
- 2026-10-31 23:08 **已部署** main 565fd31（note-tools.js / note.css 拷进 vault，515 篇 B 站笔记重渲 0 失败，catalog 重建）她 10-31 晚第三轮：控制行不画篇数、三组间多空、专辑下拉后摆 5 个常用专辑（「挑摆在栏上的专辑…」自定，存 LB.state）；B 站卡片 16:9 等高网格（只看 B 站少一列）；B 站笔记去顶栏、标题即原文外链、左栏默认 60% 视频右下角拖柄改宽（存 localStorage，双击还原）、视频按真实比例去灰底；发弹幕框去「弹幕时间」行；归档笔记阅读视图 Esc 回目录。待她：重启 Obsidian 在真实入口看样式；同步那趟进程已不在（多半是重启 Obsidian 结束的），再点「立即同步」接着下。
- 2026-10-31 22:50 **已部署** main 1b7135c（`claude/cranky-kilby-8be317`；danmaku.js / note-tools.js / note.css 拷进 vault，catalog 重建，516 篇 B 站笔记重渲 0 失败）她 10-31 晚：B 站视频笔记批注框 = 「发弹幕…」（去掉「记在当前时间」的勾，一律带当前时间）；标题下「分 P　P1 P2…」（只列已入库的同一 BV，读 catalog-data.json）；B 站笔记不挂「原帖有 N 条评论…现在抓」（来源无 comments_fill 就不给）；目录页 B 站卡片去视频角标、作者 / 点赞行（小红书不变）；有结果时网格上的「去问收藏搜」提示行去掉（空状态保留）。待她：重载插件 / 重启 Obsidian 后在真实入口看一眼；没在 Obsidian 里验。
- 2026-10-31 22:30 **已部署** main 9720fe2（`claude/cranky-kilby-8be317`；settings-v6.js 拷进 vault）B 站多 P：不多于 5 P 的收藏同步时拆成每 P 一篇（P1 = BV 号，其余 `BV_pN`，标题「原标题 · PN 分 P 标题」），多于 5 P 的在挑选页「多 P 视频」一节勾；设置页同步时「上次」那行改成实时进度。下载引擎照旧 yt-dlp（看过 BBDown：正式版停在 2024-08，不换）。实机：`ingest BV1U741187qC?p=2` 视频 20 秒 + ai-zh / ai-en 字幕 + 弹幕齐，标题、page=2、cid 对。待作者：重开一趟「立即同步」让拆开的 P 进队列（正在跑的那趟是旧计划，不含多 P）；同一 BV 的几 P 笔记互链没做。
- 2026-10-31 22:02 **已部署** main 39ed60d（`claude/keen-heisenberg-bd1725`）目录页页头和问收藏 / Wiki 对齐（小号标题 + 三页切换 + 40px 方框按钮，筛选行去掉「问收藏 → | Wiki →」）；插件没改，catalog 已重建（2059 篇）。
- 2026-10-31（`claude/keen-heisenberg-bd1725`，未部署）作者（经 Wiki 会话转）：「应该和问收藏这里对齐（都是方型的框）。目录页也是。」目录页页头照问收藏 / Wiki 页那一套：标题改成小号刻线字（34px，窄 30 / 26）靠左、和右上角按钮顶对齐，后面紧跟「浏览收藏 / 问收藏 / Wiki」三页切换（`.lb-page-nav`，透明底，当前页白底小卡）；「编排 / 管理」改成 40px 方框（1px 线、圆角 10、淡阴影）。筛选行里的「问收藏 → | Wiki →」（'ask' 块）去掉，存过的布局读的时候丢掉；窄屏计数行不再被挤成竖排。
- 2026-10-31 22:0x **已部署** main 8f8ecc7 个人 Wiki 按作者反馈：页头和问收藏对齐（小号标题 + 三页切换 + 右边 AI · 历史 · … 方形框）；AI 整理改成页头「AI」打开的底部对话框（选中 / 那一节 / 整页 / 按思路搭框架），格式条去掉「AI 改」；目录 sticky 失效时滚动中拉回（pinToc）；Wiki 相关文案 / 提示词 / MCP pwiki 说明里的「作者」改成不分性别的说法。catalog 已重建（插件没变）；没在作者 Obsidian 里点过。目录页页头对齐已转给目录页会话。

- 2026-10-31 21:3x **已部署** main 9ef9aa8 个人 Wiki「按我的思路搭框架」（让 AI 改第二块）：写思路 → AI 出计划可改 → 按节用问收藏的检索 → 只许引编号、原话逐字核对 → 作者的字不动只往节下补、相反说法单列 → 逐处勾选存。`link_brain/wiki_plan.py`（pwiki plan / fill）；插件 main.js 拷进 vault（plan / fill 不排写盘队列）；等目录页会话的 index classify 跑完后 catalog 已重建。真库只读实测一次（3 节 10 篇收藏，原话全对上）；没在作者 Obsidian 里点过（待作者）。

- 2026-10-31 21:23 **已部署** main d073350（`claude/keen-heisenberg-bd1725`：目录页页头一行 / 专辑下拉 + 分类全自动；插件没改，catalog 已重建）。部署后手动 `index classify`：新归 25 篇、未归类 36 → 17、不到 1 分钱；自动写进 索引.md 10 个分类（游戏/游戏 下 代号鸢 26 · 博德之门3 10 · 空洞骑士 10，工程/前端设计 下 人机恋前端 24 · Obsidian装修 12，其他技能/生活/论文写作 23，AI/ai提示词/人机恋 20，职业/职业规划/面试技巧 20，人文/心理/亲密关系 12，AI/ai功能/语音通话 11），已归类 2037 / 2054。opencode 又有 3 次 180 秒超时（streak 1，页面不挂警告，还剩 1 篇没归，夜跑再跑）。
- 2026-10-31 21:30 **已部署** main 523ebbf（`claude/cranky-kilby-8be317`）B 站同步报 MISSING_DEPENDENCY：yt-dlp 没进 pyproject、只手装在系统 Python，插件用程序目录 .venv 起同步就找不到 `yt_dlp`。修：pyproject / doctor 加 yt-dlp；`run_sync` 开跑前查 yt-dlp / ffmpeg（不连网，缺了只改 last-sync 的停下原因）；停下原因去类名 / 码 / 退出码 / 路径。作者同意后 `uv pip install yt-dlp` 进 .venv（2026.10.26）。待作者：点一次「立即同步」看能从 1/819 接着下。
- 2026-10-31（`claude/keen-heisenberg-bd1725`，未部署）作者：「索引分类倾向于打标——全自动，之后再手动调整；有新增就默认放入；懒人，不要出现这么多东西」「≥10 篇才建」。①按内容归类跑完（夜跑 catch-up / 页面拉起的后台归类都走 `indexai.run`）后 `indextree.auto_adopt`：「建议新增」够 `AUTO_ADOPT_MIN=10` 篇的照「加进索引」写进 索引.md，每条只自动加一次（`index-overrides.json` 的 `auto_adopted`），作者删掉的不加回来；index-data 带 `auto_adopted`（最近一批、还在树里的）。真库现有 109 条建议里 ≥10 篇的 10 条，部署后第一次归类时写进去（取代 10-11「AI 不往树里建子类」）。②归类临时失败记 `last_error.streak`，第一次不挂警告（下次自己再跑），连着两次才在顶条说原因（看得见的字，不再藏在悬停里、⚠ 不再重复）。③索引编辑顶条只剩一行：整理分类 · 已归类 x / y · 未归类 · 要作者点的状态 · AI 新建了哪几个（点名字看那一类）· 「⋯ 更多」· 完成；建议新增胶囊排 / 草稿横幅 / 说明行 / 写法提醒都收进「⋯ 更多」（草稿那项写明比现在多归还是少归几篇）。
- 2026-10-31 21:05 作者：「读专辑那一步要做、至少跑通」。主工作树手动 `albums sync --max 2`（距上次读收藏约 2 小时）：专辑列表 52 个，开了 2 个（9 篇 / 2 篇，没读全 0、没撞风控），`_archive/albums.json` 第一次写出；重跑 catalog，小红书 11 篇带上专辑。夜跑脚本（仓外）打开 4a「albums sync --max 6 --budget-min 25」，原件留 `.bak-20261031`；52 个专辑每晚 6 个，约 9 晚看完一轮。
- 2026-10-31（`claude/keen-heisenberg-bd1725`，未部署）作者 10-31 晚对目录页页头：①窗口两栏并排时那一行折成两行 → 搜索那一列吃掉剩下的宽度（150–340px，靠右和「问收藏 / Wiki」一起），放不下就逐级收紧（`fitFreeGaps` 量了加 `.lbc-top.is-squeeze-1..4`：空隙 → 范围篇数 → 字小一号 → 箭头 / 边栏钮），合成数据 + 作者的真布局在 680–1280 宽（外壳视口）都是一行，选了小红书（多出 专辑 / 图文 / 视频）840 起一行；②「瀑布流 / 分类 Wiki」开关和分类 Wiki 那页删掉（'view' 块从 MOD_IDS 去掉，存过的布局读时丢掉；LB.state 里 view: 'wiki' 当瀑布流；分类 wiki 在索引编辑里每个分类后面；手机上因此没有索引编辑入口）；③「问收藏→ | Wiki→」合成一颗细线胶囊（`.lbc-jumps`）；⑤专辑改一颗「专辑 ▾」下拉、只列当前来源的：两个来源时选了来源才出、紧跟来源下拉；B 站 = 收藏夹名；小红书现在没数据（`_archive/albums.json` 不存在——夜跑 `albums sync` 那一步 1019 起一直注释着），点开说缺什么；选了 B 站不出「附件」。顺手去掉侧栏平台切换上的 aria-label（违反不用悬停气泡的规矩，test_catalog_interactions 因此红）。④索引编辑的拆分方案先发给作者，没改。
- 2026-10-31 21:08 **已部署** main 0fd31c5 个人 Wiki「让 AI 改」重做第一块（作者：「ai 是对 wiki 整体改，不是单行。还有选中段落不方便」）：范围 = 光标所在那一节 / 拖选的几段 / 整页，范围锁住；`<replacement>` 外框协议 + 中文开场白兜底；按字 / 词比、逐处勾选、「用选中的 N 处」一次存（kind=ai），Ctrl+Z 一步撤；别处改行会重新定位，原文变了作废。catalog 已重建（插件没变）；走查台真调文本 AI 通过，没在作者 Obsidian 里点过（待作者）。第二块（按思路出计划 → 每节检索 → 只引编号 + 原话核对）未开工。

- 2026-10-31 20:28 **已部署** main 6dae7fb（`claude/wiki-fix-1031-3de85e`；插件 main.js 拷进 vault、catalog 已重建 wiki-page.js；真库 pwiki 轻入口 0.26 秒）个人 Wiki 整理（作者：「程序不通……完全的半成品」「编辑不要巨大的黑框」「让 ai 改接上」「拖动会跑到下面」「目录不方便隐藏」）：编辑改成原地改（列表按条、记号不显示、Enter 下一条 / 空条结束列表 / 段首打记号换样子 / 段间 ＋ / Ctrl+Z；修 Ctrl+Enter 把字插错位置）；普通保存不锁页、`pwiki` 轻入口 1.5→0.25 秒；让 AI 改一段 / 整页 / 搭框架（`wiki_ai.py`，用设置里的文本 AI，只回建议，真调 opencode 走查通过）；目录只展开当前文件夹、整栏收起、读到哪高亮、拖到别的文件夹 = 换文件夹、新页排进 order；Ctrl+F 搜正文、回车开页；删除可撤销 / 最近删除找回；问收藏和 MCP（`pwiki` 工具）能读 Wiki（`personal_wiki_search.py`，纯解析拆到 `wiki_page.py` 不扩 import 环）。规格见 docs/WIKI-SPEC.md。浏览器测试台 + 真 pwiki 走查过；没在作者的 Obsidian 里点过（待作者：重新加载应用后点一遍）。

- 2026-10-31（`worktree-agent-a5ede062e58b937bb`，未部署）作者：目录页侧栏分平台看。SYNC / OVERVIEW 小标题行右边各一个「小红书 / B 站」（同一个 `sidePlat`，存 LB.state，默认小红书；库里只有一个平台不出）。B 站那一面只读 `_archive/bilibili-sync/last-sync.json`（文件监听 300ms 防抖）：上次同步、这次新下 / 失败 / 多 P、同步中 n/m、进程没了 = 停在第几条 + 原因，「手动同步 · 不定时 · 去同步 →」（插件新 `openBiliSync` = `openSetupPage('sync-bili')`，focusSection 落点在藏着的平台页里先切过去），没有下次同步；OVERVIEW 只数当前平台；Token 选 B 站时藏（编排时照常显示）。最近导入三列定宽（时间 44px · 标题占满 · 分类 5em 左对齐省略），折起来那一行 = 列表第一行同一套。测试新 `test_catalog_side_plat_1031.cjs`；Obsidian 真机待作者。

- 2026-10-31（`worktree-agent-a96dabe8f2ce18e3c`，未部署）作者：「弹幕直接复用批注」。作者自己的弹幕 = notes.json 里带 `video_t`（秒）的批注：B 站视频笔记的批注框下面多一个「记在当前时间」的勾（默认勾，取开始写那一刻的播放位置；没开始播 / 勾掉不带），写盘走批注原来的 persist；列表里带时间的前面「▶ 1:05」，点了跳过去播；批注框存完发 `link-brain:annotations`，`danmaku.js` 只读 notes.json + 听这个事件，白色滚动带细框飘。视频下面那条「发弹幕」框和 `danmaku-mine.json` 去掉，一次性迁移 `python -m link_brain.migrate_danmaku_mine [--dry-run]`（转成批注、原文件改名 `.migrated`；真库 10-31 只有 1 个文件，部署时跑）。画面右下角（原生控制条上方）「弹」字开关：动鼠标出现、静止 2 秒淡出、关着带斜杠；全屏时工具行不显示就靠它。高级弹幕 mode 7 按坐标 / 起始透明度 / 停留秒数静态显示（不做移动旋转）。测试 `test_danmaku_1031.cjs`、新 `test_annot_video_t_1031.cjs`、`test_migrate_danmaku_mine_1031.py`、真 Edge `tests/ui/danmaku_annot_ui.cjs`；Obsidian 真机待作者。

- 2026-10-31（`worktree-agent-afebaf26fa4b63b5c`，未部署、没真连 B 站）B 站手动同步进设置页：①画质 `max|1080|720`（默认 max，`LWA_BILI_QUALITY`），max 排除杜比视界、同分辨率 AV1 > HEVC > AVC（yt-dlp 选择器在假格式表上验过）；②**电视端无水印片源**（新 `sources/bilibili/tvapi.py`：电视端扫码 `bilibili login --tv`，token 在 `~/.link-brain/bilibili/tv-token.json`；`x/tv/playurl` 取流 → 分段下 → ffmpeg -c copy；字幕 / 弹幕 / 封面照旧 yt-dlp `--skip-download`；拿不到一律退回网页流；aid / cid 从 yt-dlp info 的 `_old_archive_ids` 和弹幕地址补，不靠 412 的 view 接口；参考 nilaoda/BBDown、LOVAHE/BBDownT 源码，只读未运行）；③`--no-danmaku`（弹幕记 skipped）；④dry-run 带 `estimate`（体积按库里实测每分钟字节、速度按实测耗时或 130–430 KB/s × 路数）；⑤断点续跑：每条写 `last-sync.json` 进度，`bilibili last` 说「上次停在第 N/M 条、为什么」（10-29 那轮 349/849 被关机结束），进程没了的临时目录开跑即清；⑥待选清单 / 提示只提醒多 P，超时长 / 失效挪「明细」；`--max-duration 0` = 不限。设置页① B 站卡：网页 + 电视端两行状态、扫码弹窗（`--qr-png`）、画质 / 时长上限 / 路数 / 弹幕 / 无水印选项（`settings.bilibili`）、「预估」「立即同步」（状态栏「下载 B 站收藏」，能停止）、上次摘要。待作者：真扫码、真 4K / 电视端下载各点一次。
- 2026-10-31（`worktree-agent-a3909b6e8cfac8c54`，未部署）作者：B 站视频要能看弹幕、能本地发。新 `obsidian-plugins/link-brain-actions/danmaku.js`（media-nav 给正文视频装工具行时按相对路径 require，doctor 必需文件加它）：只认 B 站来源（item_id `bili-<BV>` → meta.json → 当前版本 manifest 的 danmaku XML），画面上叠滚动 / 顶部 / 底部弹幕，跟 currentTime 走（暂停停、拖进度条重排、倍速跟着变、全屏照样在）；按时间索引 + 只建屏幕上的节点（回收复用）+ 每帧只改 transform。工具行「弹幕」「弹幕设置」（透明度 / 字号 / 显示区域 / 速度 / 屏蔽三种），设置存 `settings.media.danmaku`；点一下画面按 D 开关（全屏里也行）。视频下面一条发弹幕：立刻带细框飘出来，存 `_archive/bilibili/<BV>/danmaku-mine.json`（只存本机，格式进 FORMAT）。小红书视频不出这些。插件 isDesktopOnly，手机上没有。`tests/test_danmaku_1031.cjs`；Obsidian 真机待作者。
- 2026-10-29：修复楼中楼 300011/300013 导致正文丢失、全局账号暂停：读取器保留正文及首屏评论，楼中楼单独冷却 24 小时（1029 作者改：72→24）；已存在的同类熔断迁移为楼中楼冷却，账号资料不变。后端补评论读取同一冷却期限，设置页显示自动恢复而非扫码。已部署并热重载当前 Obsidian 插件；真实设置页确认显示“楼中楼自动恢复中”、无登录/检查按钮，修复区“没有要你处理的”。在线服务无全局熔断，楼中楼冷却至 11-01 09:49。Python 全套、Go 全套、模拟安全页跳转回归通过；真实外站收录未重试。

- 2026-10-29 02:xx（`feat/bilibili-phase1`）作者：「今晚按收藏夹名当专辑都同步下载；超过 1 小时的只放链接告诉我是啥，之后让我选」。加 `bilibili sync`（`link_brain/sources/bilibili/sync.py`）：登录态 → 列自己全部收藏夹（含私密）→ 逐个 `favorites.sync_folder`（快照 + 关系表）→ 跨收藏夹按 BV 去重 → 失效 / 非视频 / 多 P / 超时长（默认 3600 秒，`--allow BV` 放行）只记清单，其余逐条走阶段一入库（ingest_kind=favorite）；收藏夹名经 `note_albums`（capabilities 加 albums）成目录「专辑」；结果写 `_archive/bilibili-sync/last-sync.json` 和可见的 `Web/Bilibili/B站待选清单.md`。每条单独 try，登录失效 / 风控 / 缺依赖整批停，磁盘余量 < 10 GB 停；再跑只补没入库的。多 P 下载、取消收藏处理、定时留批次 B/C。
- 2026-10-29 00:12 **已部署**（读取组件换 exe）楼中楼额度实测：120 档 42 分钟点满 120 次、150 档 58 分钟点到 129 次，都没撞限频（卡在自己的节奏：同篇 45 分钟、连跑 60 歇 30、每点歇 4–9 秒）。读取组件从部署那版的源码（reader 仓 2d55e2c，非本仓补丁）只改 subLimitMax 120→150 重编，空闲时只停读取服务进程换 exe，旧的留 link-brain-reader.exe.bak-1029-cap120；Python 侧 SUB_LIMIT_MAX=150（6f985b1）。**本仓 reader/link-brain-reader.patch 还没跟上这个常量**。作者：150 跑一整夜看能跑多少（本机看护脚本拉起补评论、记每小时点击，到 09:00）。
- 2026-10-29（`feat/bilibili-phase1`，未部署）B 站阶段一：新来源 `bilibili`（`link_brain/sources/bilibili/`，item_id 前缀 `bili`）——一条 BV 链接 / 光 BV 号经 `ingest` / `catch` 入库，yt-dlp 下到独立临时目录 → 视频（ffprobe 验）/ 字幕 SRT / 弹幕 XML / 封面逐项验真后进 RAW，manifest 新角色 `subtitle` / `danmaku`、新状态 `unavailable`；站点字幕写成 `derived/transcript.json`（engine bilibili-cc；无字幕 `no_subtitle`，夜跑不起 ASR）；可见笔记按来源分目录 `Web/Bilibili`；登录态是 `~/.link-brain/bilibili/cookies.txt`（`bilibili login` 扫码），不进 vault。任务书首选的 PyPI `bili23-downloader` 3.0.0 实测是占位实现（parse 不初始化 WBI key 直接报错、download/字幕/弹幕是空函数，非 ScottSloan 官方发布），弃用；本机出口 IP 被 B 站风控（`/video/BV…` 空壳页、view 接口 412），用随包生成的 yt-dlp 插件走 `/zh-Hans/video/…` 页面 + `--http-chunk-size 10M`（CDN 567）。实机（匿名）：BV16ixE6DEu6 视频 31.5MB 1080p h264+aac 173s、弹幕 460 条、封面、笔记、标题检索命中、二次导入 HIT；字幕 `unavailable`（未登录）。登录态实机：作者扫码一次（二维码过期自动换码、`--qr-png` 另存图片），之后每次新进程 `bilibili status` 都是已登录；`ingest BV16ixE6DEu6 --refresh` 出 v0002 补到 zh 字幕（61 条、合法时间戳），字幕里一句在 `search` 命中；再 `catch` 仍 HIT；登录态下新导 BV1imnd6gEHz 一次成（视频 58MB 1080p、zh 字幕 46 条、弹幕 1200 条）。vault 全文无 SESSDATA / bili_jct。已知代价：refresh 补字幕会重下视频成 v0002（RAW 不可变），「只补缺项」留阶段二。`tests/test_bilibili_source.py` 20 个用例。
- 2026-10-29 01:xx（`claude/bilibili-phase2-favorites-73955f`）B 站第二阶段批次 A 的只读部分（只加新文件，不碰阶段一的文件）：`link_brain/sources/bilibili/favorites.py` 列收藏夹（`list-all`）、逐页读收藏夹（`resource/list`，ps≤20 按 has_more）、每页原子写检查点、断页 / 限流 / 总数不符记 `partial` 和缺页并保住上次完整快照（`_archive/bilibili-sync/folders/<owner>-<media>.json` + `.last-complete.json`）、无权限 / 不存在 / 合法空分开、`diff_snapshot` 四类（部分扫描不出 unfavorited，骤减待核实）、关系表 `relations.json`（键 owner+media+BV，不删行）、收藏夹链接解析；登录按阶段一契约延迟 import，没有就匿名只读。实测（匿名）：公开收藏夹 204 条 11 页，分页只给 201 条（3 页各 19 条），`resource/ids` 给全 204 → 核对后补占位才算完整；分轮读续上；合法空收藏夹 / 私密收藏夹判对。兼容性表 `docs/bilibili-phase2-compat.md`。没接 cli / 同步记录 / 对象 meta，私密收藏夹和两夹共有 BV 待登录后真号验。
- 2026-10-28 23:4x（`claude/card-badge-1028`）作者：卡片左上的选中圈出来时压着「文件」角标。改成圈出来（悬停 / 聚焦 / 选中 / 多选态 / 触屏常显）时角标挪到圈右边（left 46px）、「文件」前的小图标收起；圈不在时照旧。浏览器外壳里量过：改前角标左沿 389.7 落在圈里（圈右沿 419.7），改后 425.7。test_assets_syntax / arrange_1027 / catalog_host_c4 / page_lib_foundation 过。
- 2026-10-29 00:12 **已部署**（读取组件换 exe）楼中楼额度实测：120 档 42 分钟点满 120 次、150 档 58 分钟点到 129 次，都没撞限频（卡在自己的节奏：同篇 45 分钟、连跑 60 歇 30、每点歇 4–9 秒）。读取组件从部署那版的源码（reader 仓 2d55e2c，非本仓补丁）只改 subLimitMax 120→150 重编，空闲时只停读取服务进程换 exe，旧的留 link-brain-reader.exe.bak-1029-cap120；Python 侧 SUB_LIMIT_MAX=150（6f985b1）。**本仓 reader/link-brain-reader.patch 还没跟上这个常量**。作者：150 跑一整夜看能跑多少（本机看护脚本拉起补评论、记每小时点击，到 09:00）。
- 2026-10-28 夜（`fix/sync-batch1-1028`，PR 到 main，未合并、未部署）1028 审查第一批（只改 Python + 插件 JS，不动 reader/）：A7 夜跑让路只看 nightly.STEPS 的 Step.account（guest-only 补查 / index catch-up 不再白等）；A6 sub_quota 和读取组件的闸同口径（risk-hold.json / rate-limit-strikes.json 关着就 0，expand 篇不开）；A5 ensure_reader 10 分钟最多拉一次（reader-spawn.txt 跨进程）、等号上限按墙钟；B2 fill_one 全程心跳线程、STALE_MIN 收回 15、状态文件写 stale_min 给插件、夜跑预留把歇 5 分钟算进去、set_auto_clear_deadline 不够就不自动解熔断；A1 普通重抓评论并集合并（merge_refresh）、这次 0 楼不发布新版本；#4 --detach 透传 --only/--floors/--limit/--budget-min；B1 熔断提示按起因说；#8 等号时 survey 最多 10 分钟一次；A3 Python 兜底 logged_in=false 且无熔断时 15 分钟深查一次。测试：新 tests/test_sync_batch1_1028.py 12 条 + 相关 15 个文件 187 passed（Linux 容器，没碰号）；node test_comment_fill_status / test_home_ui 过；test_problems_batch4 / test_remote_mcp 的 3 条在 main 上同样失败（环境问题，与本批无关）。
- 2026-10-28 23:4x（`claude/card-badge-1028`）作者：卡片左上的选中圈出来时压着「文件」角标。改成圈出来（悬停 / 聚焦 / 选中 / 多选态 / 触屏常显）时角标挪到圈右边（left 46px）、「文件」前的小图标收起；圈不在时照旧。浏览器外壳里量过：改前角标左沿 389.7 落在圈里（圈右沿 419.7），改后 425.7。test_assets_syntax / arrange_1027 / catalog_host_c4 / page_lib_foundation 过。
- 2026-10-28 23:3x（`fix/catalog-node-tests-1028`）node 测试转绿：test_catalog_interactions 的吸顶区 / 主题行断言跟上页头积木（main 上一直卡在第 108 行，PR #84 的 node CI 因此红）；catalog_ui_smoke 星标页 390 宽横滚是真 bug——窄屏规则只挂在 is-side-narrow（有边栏才有），补 @media(max-width:760px) 同款；ui/catalog_arrange_ui、catalog_scene_1026_ui 块数 16→17（专辑积木），拖边吸到类型|专辑的第 23 格。CI 那套 run-node --unit 91/91；全量 node 只剩 ui/catalog_fast_open_ui 性能压线（main 上同样 82ms vs 门槛 81ms，机器忙时更差），没动。
- 2026-10-28 21:5x（`claude/albums-board-1028`）补评论干等 bug：account_wait_reason 把读取服务登录完留下的 state=success 当「正在扫码 / 验证」（BUSY），20:15 登录后补跑一直等。改成只认 state=waiting 或 verifying（和 accounts 其它地方一致）。楼中楼每小时极限实测：sub-per-hour.json 60（21:02）→ 90（22:02）→ 120（23:02），撞 300013 读取服务自动删回 30；因这个 bug 前 50 分钟没点。
- 2026-10-28 21:0x（`claude/albums-board-1028`）后台补评论「已经在跑」误判：13:33 停掉的补跑 pid 被 svchost 复用，状态一直 running，7 小时没人拉起。read_status 加心跳超时（updated_at 超过 STALE_MIN=15 分钟 = 停了）。另记：`comments --detach` 不带 --only / --floors（spawn_worker argv 固定），指定篇要前台跑。作者那条「跑路」帖：50 楼抓到 60 楼一级、161 条回复，前 50 楼缺 843 条回复（楼中楼每小时 30 次额度用完 sub_paused），已挂 --only --floors 50 --until-done 续读。
- 2026-10-28（`claude/albums-board-1028`）作者：「熔断 → 停 5 分钟 → 即刻继续」。20:32 读专辑时验证框只停在「题库加载中」就判了 CAPTCHA_REQUIRED，作者开验证窗口时框已没了（no_captcha_seen）。accounts.api 撞验证类熔断：歇 LWA_CAPTCHA_PAUSE_S（300）秒 → risk/clear → 同一请求重发；check_risk_hold 遇验证类熔断歇满 5 分钟（从 since 算）就解除放行；每进程最多 LWA_CAPTCHA_AUTO_MAX（3）次，再撞照旧停车；掉登录 / ACCOUNT_RISK 不动。测试默认关（conftest 设 0）。碰熔断的 24 个测试文件过。
- 2026-10-28（`claude/albums-board-1028`，未部署）作者：目录页「附件」右边要能直接选专辑。专辑从「我的收藏 / Tag」那块挪成自己的积木 `albums`（编排里叫「专辑」，默认在类型后面：types 18/5 · albums 23/4 · picks 27/4 · sort 31/3 · view 34/3 · search 37/7 · ask 44/4）；篇数多的前 4 个直接平铺成标签（再多一个以内也全平铺），更多的收进「专辑 ▾」；没读过专辑是一颗灰的「专辑 ▾」说明。test_catalog_arrange_1027 过；test_catalog_interactions 的专辑段单独抽出来跑过——整文件在 main 上本来就卡在第 108 行（吸顶区子节点旧断言），catalog_ui_smoke 第 53 行也是 main 上就红，都没动。
- 2026-10-28（`claude/albums-board-1028`，未部署）作者问「能不能只同步特定专辑」：`albums sync --board 名字或id`（可多次）只开点名的专辑，本地列表认得就不进收藏页签读列表；每个专辑报还没进库的几篇（`missing` / 点名时给 `missing_ids`，只报不抓——抓帖仍走收藏同步的额度和熔断）。只跑了 test_albums_1019 + test_shared_sources，没碰号。待作者：白天在号空闲时跑一次 `albums sync --board 测试`。
- 2026-10-28 15:41 已部署 98675d9（`claude/settings-1028`）作者「编排像搭积木」：页头拆成 11 小块、48 格、页头块有自己的起点（空地放哪在哪、吸边出对齐线）、点一下只选中、块里也能拖；白底小工具条指着 / 选中才出；× 进备选；存为样式（锁住）/ 换样式 / 恢复默认 / 改名（settings.catalogStyles / catalogStyleCur）；点标题字就地改；修了 main 上就有的「拖列边没反应」（保存回读盖掉）和键盘调宽丢焦点；旧布局读时换算。问收藏：操作条到来源下面、「追问 · 新问题」、右栏不画回到报告条、目录楷体 / 去 H2。目录页 node + 浏览器测试、问收藏相关测试过；没在 Obsidian 真机验。回滚：标签 snapshot/pre-arrange-1028 + ~/.link-brain/plugin-snapshot-pre-arrange-1028
- 2026-10-28 13:28 已部署 55aebea（`claude/settings-1028`，含前一晚的读取服务修复 c475cf3）作者：① 索引条加「退出索引编辑 ×」② 设置页窄屏锚点条整块吸顶（吸住时量出离可见顶边的差，往上伸满，不再露字）③ 页顶「懒人安装」（一键装好从 ⑥ 挪来，只留一处）④ ⑤ 加「在 Telegram 里能做什么」（发链接入库 / 在 TG 里问收藏 / 批注 @ 它）。相关单测过；没在 Obsidian 真机验
- 2026-10-27 傍晚（`claude/catalog-tweak-1027` 合了 `claude/login-state-1027`，未部署）作者：「账号卡说已登录（刚刚确认），同步却说未登录」。根因：设置页浅查只问读取服务 /login/session 记得的 logged_in（上次真查的结果），插件按问的时刻写「刚刚确认」；浅查读到 true 还 account_ok() 把掉登录问题关掉、同步状态改回 ready。修：浅查带回 checked_at、同步状态里更新的掉登录优先、浅查不再清问题、「N 分钟 / 小时前确认」按真查时刻。另：只显示要你动手的问题（角标 / 修复当前状态 / 一键装好跑完只留结果）；直立中文字面挪进 brandFontCss（守卫）
- 2026-10-27 晚（`claude/catalog-tweak-1027`）作者纠正：目录页就要雕刻字 + Cormorant 斜体数字，只是要统一、大小别差太多；设置页朴素统一。→ 边栏四块恢复花字、数字并成三档（大 34 / 行尾 15 / 小 13，上次 / 下次同步、Token、概览一样大）；计数行恢复 Cormorant；设置页单字体改成只给元素换字（不重定义样式集变量）；模版改成两张面孔 + 不靠脚本的深色
- 2026-10-27 傍晚（`claude/catalog-tweak-1027`）作者要统一的设计模版：`docs/style-guide.html`（只用样式集名字，浅 / 深 / 窄屏验过）+ `tools/style_audit.py` 生成的 `docs/STYLE-DEVIATIONS.md`（A 字体 46 · B 字号 305 · C 颜色 86 处，先列不改）
- 2026-10-27 下午（`claude/catalog-tweak-1027`，未部署）作者看完部署后的目录页 / 设置页：① 设置页边距放宽、只用一种字体（标题 / 序号 / PREFERENCES 都改正文字）② 编排时拉虚线边框改大小：下边框调高（边栏四块，存 options.h，双击恢复）、左右边框调宽（同列边）③ 最近导入去掉「查看全部」：默认折成一行，点开在框里往下滚、滚到底接着出 ④ 同步：藏「立即同步 / 查看同步记录」，「每天 18:00 · 改」就地展开同步时间编辑器 ⑤ Token 费用块里切 天 / 周（近 7 天）/ 月，后台每日上限直接下拉改 ⑥ 边栏四块只留雕刻小标题 + 正文字，计数行不再斜体 ⑦「最新在前」弹层加 主题 / 分类 两行 ⑧ 索引树悬停「改名 / ＋子类」、树底「＋ 加分类」，索引条两行并一行。node 91 + 页面 30 + pytest 全过；没在 Obsidian 真机验
- 2026-10-27（分支 `worktree-agent-a2c01daae7e3cb0c0`，**未部署**；已合样式集分支 e4cb38d）目录页就地编排重做：八个模块平级、拖到任何位置 / 拖边调宽 / × 与 ＋ / 模块里展开「调整」/「Aa 样式」走共享令牌，布局存 `catalogLayout.modules + theme`（旧 side/top 自动换算）；Token 费用从同步拆出；管理菜单去掉改标题 / 每行几列；目录标题丢失根因修在 `saveMerged`（串行 + 登记改过的键 + 改标题回读核对）；index edit 加 `add`。验收 `tests/acceptance/20261027-catalog-arrange.md`，Obsidian 里待作者看。
- 2026-10-27（设置页六组，`worktree-agent-aaba3a47ff38efb0f`，已合样式集分支，未部署）照 design-1027 第三版把设置页重做成一页六组（账号登录 · 收藏与同步 · 目录与批注 · 高级功能 · CLI 与外接 MCP · 修复，左边锚点、组底「＋ 更多」、说明进 ⓘ、改了就存）：同步时间自动存 + 「同步」开关；④每项一个下拉对上双重门禁；AI 控制台（usage.summary 加 series，折线只画真花了钱的）；key 只一个入口，修了「换一个 key」换不掉坏 key；删死代码和没人读的默认键（作者 data.json 里的不动）。验收清单 tests/acceptance/20261027-settings.md（Obsidian 里待作者）。
- 2026-10-27（样式集，`worktree-agent-a49a665ba0f6c6ee3`，未部署）作者要一套统一的样式（不是一种字体）：新 `link_brain/assets/lb-tokens.css` 是唯一源——字体四套（标题 Cinzel / 中文衬线 / 数字 Cormorant / 正文无衬线）、字号八档（都乘 `--lb-scale`）、黑白颜色（映射 Obsidian 主题变量）、间距六档、圆角 / 胶囊 / 控件高、作者能改的倍数和卡片间距，外加 `.lb-btn / .lb-btn-pill / .lb-input / .lb-label / .lb-num / .lb-kicker`；`python tools/sync_tokens.py` 拷进 lb-page-lib（页面，手机也有）、插件 styles.css（设置页）、link-brain.css / note.css（笔记页），`tests/test_tokens_1027.py` 锁逐字相同。「Aa 样式」接口：页面 `LB.applyTheme(theme?, el?)`、插件 `plugin.applyTheme(theme?, el?)`（同一段换算，lb-theme.js 是副本，`tests/test_tokens_1027.cjs`）。问收藏 / 回收站 / 共用规则 / 大标题 / 笔记页正文字体换成变量（倍数 1 时外观不变）；笔记页局部量改名 `--lbn-*`；守卫「写死的字体栈」加基线。目录页、设置页由各自的线接（CONVENTIONS §9）。
- 2026-10-26（`claude/walk1026-core`，未部署）作者看这周问题记录：① 不再有「登错号」——登哪个号就同步哪个号，全量名单记下是谁的号、按名单补抓照名单的号记 favorited_by，换号的一截不合进旧名单（10-26 18:21 那次就是 momo 登着被钉在 Mac！上拦掉，24 号起没收进新帖）；② summaryAI 写 inherit 却自带 Gemini 接口时，以前把 gemini 模型名发给 DeepSeek → HTTP 400（夜跑 index catch-up 细分标签 / 归类失败、概要每次先撞 400），改成按自己的接口走；③ 命令面板：日常命令名简短，维护命令统一「维护：」开头，侧边两个维护图标换成「目录」「导入网址」（录屏 00:26）。
- 2026-10-26（问收藏第三轮：作者录屏 04 / 05 / 06「问这篇」，`worktree-agent-a11b426d9e89b8a9e`，未部署）① 发问即出气泡（先画、写盘排写链后面），问题下面写阶段 + 秒数，出字后回答顶上一行状态；② 正在答时历史 / 清空照常能切，后台那一问接着答、答完进它自己那段，输入框上面「后台还在回答 · 回去看 / 停止」（只有隐私模式那段还拦）；③ 修整页暂存再挂回新视图后 root / pane / 外层滚动区还指着旧容器（问这篇落在「已保存」不生效、输入框高度不再跟窗口算、够不着）；④ 报告动作挪到报告顶上（目录 / 来源 / 编辑 / 复制 / 导出 / 存成笔记 / 书签），报告不给「展开细节」，存上旁边「已保存 · 打开」，报告字号调大、目录跳转后补两帧；⑤ 右栏证据条「← 回到报告 · ‹ 上一条 · 来源 N · 图X / 评论第 N 楼（i/n）· 下一条 ›」，找不到原帖开着给「再找一次」，「可能相关」打开后回到报告落回原位；⑥ 问这篇：来源做成输入框里一枚小条、气泡和回答都能回到这篇，命令名改白话。`tests/test_chat_bg_1026.cjs`（main 上 5 段全红），验收 `tests/acceptance/20261026-ask-flow.md`。Obsidian 真机待作者
- 2026-10-26（问收藏点引用跳原帖，`fix/cite-jump-1026`，未部署）作者：点 [来源N] 跳图片 / 评论 / 原文时灵时不灵，[来源1] 太多。① 报告模式按图拆图片文字后几张图共用一个段号，点哪张都落封面 → 拆完重编段号、asset 按文件名对；② 右栏复用，换帖时等的是上一篇的 `.lb-note`（locate-last waitMs 0）→ 等到右栏文件是这篇、内容是打开后才画的、`data-lb-item` 对上；③ 连点互相覆盖 → 请求号贯穿打开 / 等待 / 定位 / 提示，打开串行、最后一次为准；④ 只试第一段、打分全 0 也硬跳封面 → 写了段号只认那段（不存在 / 同号消不了歧义就不定位），没段号只在唯一明确时定位，失败一句话说原因、只开原帖；⑤ 胶囊改来源号小上标，同段相同 (来源, 段号) 只留一个；`CORE_RULES` 改为一段一个主要证据。悬停卡片和点击同一份结果；来源标题只打开不定位。用例 `tests/test_cite_jump_1026.cjs`；Obsidian 真机待作者，见 `tests/acceptance/20261026-cite-jump.md`。

- 2026-10-26（分支 worktree-agent-a4a10d6a1cd8f04ad，录屏场景 07 / 08 设置部分，**未部署**）设置页按要做的事重排：状态 + ① 收藏与同步 ② 内容、目录及管理 ③ 识别与问答 ④ 模型与费用 ⑤ 外部 AI 接入 ⑥ 高级 / 修复，技术细项进各组「高级」折叠；状态行整行可点、落到可编辑控件并闪一下（`settings-v6.focusSection`）；自动同步时间只有一个编辑器 `syncTimeEditor`（落点 `data-section="sync-time"`，入口 `plugin.openSyncTime()`，`openSyncSettings` / `openSetupPage('schedule')` 都落到它，旧的定时弹窗删了），首次设置离开「同步」一步自动存未保存的改动；花费三种看法（`usage.summary` 加 models / free / unpriced_models / recent，`pricing.bill_of` 判 free / paid / unpriced），`ai_routes` 单价写 null 的记「未计价」；MCP 卡三段 + 开没开。pytest + node 全绿；Obsidian 待作者看。
- 2026-10-26（分支 worktree-agent-a36829a14c2552d08，录屏 06 场：媒体全屏 / 快照恢复 / 抓全部评论，**未部署**）① 媒体真全屏：media-nav 新 `fullscreen`（requestFullscreen，不支持退回 `.lb-fs-fallback` 铺满窗口），全屏整块而不是 <video>，笔记页视频「全屏」/ 双击、大图 ⛶ / F（Esc 先退全屏）、连播「⛶ 全屏」（切下一条不掉出全屏），退出把滚动位置放回；② 从快照找回：根因是「恢复前」快照就是那份坏页面（NOTE_BLOCK_SPLIT）被原样写回；新 `restore --from-snapshot`（坏的只取作者写的、按存档重新排版，好的原样写回，先存快照可撤销），`--list` 每份带 summary / how；③ 抓全部评论：根因是翻到底的篇被浅续读冲回「没读全」、游标退回（真库 22 篇，`remember_reached_end` 一次性补记）；`fetch_report` 照实报已抓楼数 / 总数 / 翻没翻到底 / 缺口原因 / 失败原因，「接着补抓」从停下的地方接着，楼按 `floor_key` 去重。「问这篇」不在本批。待作者：Obsidian 里看全屏、点一遍从快照找回、真号热门帖抓到最后一页。
- 2026-10-26（分支 worktree-agent-aab03ca9492d99f71，**未部署**）作者的录屏场景 02 / 03 / 08（首页部分），只动 `catalog-view.js` 和测试：①窄窗口分类行放不下就换行居中（不裁）、「编排 / 管理」窄了退到标题上面一行、长标题按页头宽度缩字、标题下「数据较旧」能折行（390 宽原来横向滚 69px）；②编排扩到页头三块（标题与 Logo / 分类行 / 筛选条：↑↓ 换序、隐藏；筛选条隐藏只藏筛选项，搜索常在）+ 内容区（边栏放左 / 右），托盘挪到收藏墙上面并加侧栏宽度 / 区块间距 / 卡片密度三档，写进 `catalogLayout` 的 top / sideRight / sideW / gap / density（默认值不写，恢复默认 = null）；③字号 / 数字字体收成几个令牌；已收藏星改白底小圆黑星；④筛选条拆维度叠加：范围（单选）· 类型 图文 / 视频 / 附件（组内单选）· Tag ▾ · 平台 ▾（两个以上平台才出，按 id 前缀）· 排序；Wiki / 最近导入全部里改筛选回瀑布流，换视图不清筛选；⑤RECENT「查看全部」= 按导入时间的完整列表，50 条一页；⑥Wiki 页 = 长期研究主题（标 [wiki] 的分类：打开 / 看帖子 / 生成）+ 未归类兜底队列，分类行的未归类 0 篇也留着；分类树（索引编辑）从 Wiki 页 / 管理进；⑦「管理」页面自己拼分组菜单（整理分类 / 回收站与删除 / 外观与其它），回收站带篇数，「删除一个分类」说清帖子去哪；删帖提示带「打开回收站」；⑧SYNC 去掉齿轮：上次同步 → 同步记录，下次同步 → `openSyncTime()`（没有就 `openSetupPage('schedule')`），下面「立即同步 · 查看同步记录」。顺带修了干净 HEAD 上就挂的 8 个页面用例（catalog_ui_smoke / catalog_host / catalog_plus_side 是 390 宽真横溢，已修代码；catalog_plus / index_tree / index_inplace / index_outline 是 1023 藏入口后用例过期；catalog_first_render 比到了卡内斜体小字的光栅差）；catalog_fast_open 的「≤ 改前 70%」在干净 HEAD 上也随机挂，放到 80% 并取 5 次中位数。node 112 过 / 1 跳（UI 29 过），pytest 全过（2484，2 skip）

- 2026-10-26（第二波 PR⑥b，`codex/wave2-pr6b`，未部署）：小红书附件取件、探测、口令、节奏成本及账号包装搬入来源包；共享层保留本地记录、转换、挂载、问题登记、队列 / 对账 / 状态和命令骨架，经 `sources.get` 的可选 attachments 能力调取件，旧名转发。删除三条 import 豁免，最大环仍 77，守卫基线只减；旧测试仅迁 monkeypatch 目标和对应导入。未接 after_commit，入库后补抓时机不变。Windows 原生悉尼时区 pytest：main 2482 / 分支 2484 passed，各 2 skipped，退出 0；Node 两边 82 文件全过。显式 IANA TZ 在 Windows 上两边同 8 条时区失败，无新增。红线输出与测试清单见 `tests/acceptance/20261026-wave2-pr6b.md`；不开 PR、不合并。

- 2026-10-26（直接推 main，作者新规：不开 PR、本地全量 + node 绿就推）：合入 Codex 的 PR⑥a（render / catalog / actionlog 走来源接口，原 #71）；账号面板关窗后熔断还在时给「没看到验证，恢复」按钮（原 #82）；Codex 复审 #46 查出的下载计划请求头问题——每条任务用自己的头，小红书只给图片带 UA / Referer、语音视频照旧不带。全量 2465 passed、node 82。
- 2026-10-26（第二波 PR⑥a，`codex/wave2-pr6a`，未部署）：render / catalog / actionlog 改经 sources 分派；小红书包承接评论缺口文字、链接清理、专辑、条目标记与动作路由，删除六条共享层 import 豁免；保留现有 Markdown、目录与日志文案。脱敏样本逐字对比及多来源替身测试见 `tests/test_shared_sources.py`；不涉及 attachments 搬家、入库或收藏同步。验证：Windows 原生悉尼时区 pytest 全量退出 0（2328 passed、2 个原有 skip），Node unit 82 文件全过；显式 IANA TZ 在 Windows Python 上的时区差异已在 PR 说明。

- 2026-10-25（分支 claude/project-thread-s0uo97-pr5c，第二波 PR⑤c，**未部署**）入库收尾统一：新 `ingest.after_commit`（新写了版本 → 标识图 / 概要待办 + 本地渲染；已在库只在可见 md 丢了时补渲染；失败返回一行字不回退），catch 和收藏同步都改用它；`project` 作为 `ingest_url` 参数在提交那一次和 meta 一起写，删掉 catch 的 `_set_project`（原来入库后再单独改一次 meta）。import 契约：小红书 favorites → render 这条迁走。
- 2026-10-25（分支 claude/project-thread-s0uo97-pr5b，第二波 PR⑤b，**未部署**）`ingest_url` 只认来源接口：认来源 `ingest.recognize`、抓 `src.fetch`（小红书的重试抓取 / 网页探附件 / 登录号补看从 ingest 搬进 `sources/xiaohongshu`）、规范化 / 指纹 / 下载计划 / `meta_fields` 都问来源；通用下载 `download_plan`；评论续读那一族（`_merge_fill` / `_reuse_media` / `_finish_fill` …）搬进小红书 `comment_fill`，经能力 `comments_fill` 调；catch 解析改走 `recognize`；`index.latest_source_sha256` 指纹问来源。ingest 的旧名字留转发，返回 dict 的键不变。新 `tests/test_ingest_pipeline.py` 用假来源跑通整条入库。收尾统一（after_commit、catch / 收藏同步）留给 ⑤c。
- 2026-10-26（zcode 第五轮 #62–#66 #68–#70 #72–#81 只加测试，未改产品代码）给 reader_install / sources.__init__ / sources.xiaohongshu.__init__ / secret_box / agentmd / posttags / recall_core / remote_store / playlist / provenance / indexai / sync_schedule / answer_check / answer_prompt / mcp_server / actionlog / voice / setup.backfill 各补一组用例（`tests/test_<模块>_cover.py`）。另放宽 `test_gap_is_measured_from_the_end_of_a_long_page` 的计时余量（Windows CI 慢机器偶发红）。#77 报的疑似 bug（answer_prompt 图目录 OCR 兜底不跳全角括号行）核过不是 bug：要跳的标记行都是半角。
- 2026-10-26（zcode 第四轮 #47–#60 只加测试；**本条修 6 处小 bug，未部署**）给 mdsafe / places / ask_followup / recall_table / ask_turns / rerank / keyprobe / setup.common / setup.pipeline / mention / screentext / watch / export_bundle / note_print 各补一组用例。zcode 报的疑似 bug 修了 6 处：一键装好时后台补评论没拉起来，这一步原来照样标「成功」、总结果也算成功，现在标失败（`setup/pipeline.py`）；@ 批注送 AI 时 meta.json 是合法 JSON 但不是对象，原来整个 pending 崩，现在当没有 meta（`mention.py`）；精排接口 output 不是对象时原来漏出 AttributeError、兜底接不住，现在抛 RerankError（`rerank.py`）；`latest_for_who` 选最后一轮改按时刻比，不按字符串（+10:00 / +11:00 混着时会选错）（`ask_turns.py`）；`watch` 的「N 小时前」从 1 小时起算（原来 60–119 分钟一直显示分钟）；删掉 `recall_table.apply_judge` 里没用到的两行。用例 `tests/test_r4_bugfix_1026.py`，修前红。
- 2026-10-25（zcode 第三轮 #34–#41、#43、#44；**不改行为、不用部署**）文档与测试补齐：FORMAT 补 catalog-data.json 全字段表，source.json / manifest role / meta 示例补缺的字段（avatar 标「当前代码不写」）；给 ocrtext / pickfolder / docconv / setup.sysinfo / pricing / crawl 各补一组用例（只加测试文件；pickfolder 的 PowerShell 分支用例 monkeypatch `os.name`，Linux 上也跑）；新加 `test_refresh_after_restore_relabel.py`（恢复快照、改来源后都会标脏并刷新目录）；删掉没人调用的 `retrieval._rrf`。
- 2026-10-25（分支 claude/project-thread-s0uo97-pr3，第二波 PR③，**未部署**）小红书 9 个文件整文件搬进 `link_brain/sources/xiaohongshu/`（adapter / accounts / favorites / fav_counts / comment_fill / restricted / albums / night_captcha / reader_install），旧路径留 `sys.modules` 别名转发；碰号闸和后台补评论 worker 的程序目录改问 `storage.repo_root()`；`fav_counts` 只数有 meta 的对象目录；新 `.importlinter` + `tests/tools/import_scan.py`，守卫在 `tests/test_guards.py`（共享 → 小红书 24 条、小红书 → AI / 目录 6 条进基线，最大环 78）。部署后待作者看「检查账号」还是绿的。
- 2026-10-25（zcode 第二轮 #23 #24 #26–#32，外加 #33；**不改行为、不用部署**）测试与报错文字收口：给 errtext / saved_sources / indexedit / evidence_pack / ai_routes 各补一组用例（只加测试文件）；`test_deps_p0fix.py` 两处无效转义加 `r`；nightly / synclog / 媒体与安装（vision、visual、asr、docconv、pdftext、setup/*）/ 其余 10 个模块里 `{type(e).__name__}: {e}` 一律换成 `{errtext(e)}`（普通异常输出不变，ExceptionGroup 会展开真因），「手拼异常文字」基线随之变小；#33 修 `test_catalog_plus_side_1021.cjs` 在悉尼 00:00–00:09 必红（新条目时间不早于样本的 00:09）。
- 2026-10-25 读取组件第一个预编译件发布：Release `reader-v0.2.0`（Actions 手动跑发布工作流，标签建在 main fdf4a34），`reader_install.RELEASE_URL / RELEASE_SHA256` 回填，`setup` 的读取组件一行从「手动放 exe」变成「点安装下载并校验」；内置地址和校验和成对用（只给一半不凑）。云端用真实地址装过一次（5 个文件进 bin）、改一位校验和被拒。**未部署**；reader/README 的「预编译件」一段待作者点头。

- 2026-10-25（分支 zcode/t2-atomic-write，**未部署**，不改行为、不用部署）最后两处手写原子写迁走（CONVENTIONS §6.5 收尾）：`crawl.write_status`、`remote/secret_box.save` 的「写 `.tmp` 再 `os.replace`」各 3 行换成 `storage.atomic_write_text`（同目录临时文件 + fsync + 被占重试）；对外语义不变——write_status 照旧吞 OSError（写不进就算了），save 照旧失败删旧副本返回 False（`tests/test_atomic_write_leftovers.py` 先红后绿：迁移前 storage 抛 OSError 时两处都不走 storage，写失败用例红）。守卫「手写原子写」正则补上 `with_suffix(".tmp")` / `NamedTemporaryFile(` / 双引号 `.tmp"`（旧正则只认单引号），基线重写后该规则变 `{}`，其余规则未动；scan 自测加 `test_scanner_catches_hand_rolled_atomic_writes`。无新故障码。

- 2026-10-25（分支 feat/sources-contract，未部署，草稿 PR 待审）第二波 PR②：建立 sources 来源接口 / 延迟注册表和小红书薄接层；五类异常改为同对象别名，catch / ingest 只改 except 接口；保留原解析、归一化与下载流程。来源契约覆盖旧函数对照和下载清单，停车入口实测 error → blocked。PR⑥ 等 PR⑤ 合并和补充细则后再做。验收见 tests/acceptance/20261025-wave2-pr2-sources.md。

- 2026-10-25（分支 claude/project-thread-s0uo97-pr5，第二波 PR⑤a，**未部署**；基于 PR④ #16）ingest 写新版本改走暂存发布：抓取 / 下图在锁外写进 `raw/.staging-…`，提交那一小段（复查墓碑 / 是否已在库 / 内容是否没变 → `Staging.publish` → 写 meta → 写索引）在单篇锁里（`ingest._commit_version`）；评论续读同样。崩在「发布之后、写 meta 之前」留下的孤儿版本、或 index.db 丢了行，再入库时 `_adopt` 用磁盘上的完整版本补 meta / 索引，不联网（返回 `adopted: true`；孤儿版本按新帖、只是索引丢了按已在库）。在库判断改走 `storage.probe_object` + `domain.lookup`，墓碑查询收进 `index.get_tombstone`（守卫「在库 / 墓碑判断」ingest 清零）。`tests/test_ingest_commit.py` 10 条，其中 4 条修前红（下载中崩了留半截 / 孤儿版本被重抓成 v0002 / 抓的时候被删仍发布 / 并发出两个版本）。通用九步 + 搬进小红书包是 ⑤b，等 PR③。
- 2026-10-25（分支 claude/project-thread-s0uo97-pr4，第二波 PR④ RAW 暂存发布，**未部署**；叠在 PR① #14 上）`storage.stage_version` / `Staging.publish`：新 RAW 版本先写 `raw/.staging-…/`，manifest 写好后一次 rename 成 `vNNNN`，退出没发布就整个删掉；`existing_versions` 只认带 manifest.json 的目录（老半截不算版本、不动、doctor 报数），`next_version` 含半截取最大 + 1（号不复用），撞号重取、Windows 改名被占重试；`probe_object` 把在索引 / 有 meta / 有墓碑 / 完整版本查成 `domain.Probe`；`raw_health` + doctor「RAW 版本」行（可选项，只报数）。`videos backfill` 改走暂存（下载中崩了不留版本，`tests/test_raw_staging.py` 修前红）；`remove.delete_item` 整段在单篇锁里（等 30 秒，LockBusy 按这一条失败报）。ingest 的两处写版本留给 PR⑤。FORMAT §1 RAW 版本规则补「先暂存再发布 / 只有带 manifest 的才算版本 / 号不复用」。无新故障码。

- 2026-10-25（分支 claude/project-thread-s0uo97-pr1，第二波 PR① 规则收口，**未部署**；叠在 PR⓪ #13 上）新 `link_brain/domain.py`（纯函数、不 import 任何 link_brain 模块）：身份 `item_id / parse_item_id / short_id`（PREFIX 表，加来源加一行）；在库判断 `Probe / lookup / needs_fetch / write_decision`（PR④ 的 `storage.probe_object` 来填，本 PR 只定规则）；收藏口径 `is_favorite / account_key / collected_by / via`；meta 字段归属 `FIELD_OWNER / FETCH_OWNED / merge_meta`（车 1 的实现原样挪来，`attachments_status` 归 ATTACH、`comment_load` 归 FETCH、预留 `space`）。全仓 18 个文件里拼 / 切 `xhs-` 前缀的 40 处改走 domain（每处只改那一行）；`provenance.py` 留转发，`relabel` 改成单篇锁里 `update_json`；`catalog.py` 的 `src` 改走 domain 并多一个 `via`；`fav_counts` 用 `is_favorite`；`favorites.tag_account` 去重键用 `account_key`；`agentmd.chatter_report` 扫所有已注册来源。**唯一行为变化**：TG 发来的人工分享 `collected_by` 从「聊天分享」变 `fable`（1023 作者定；目录「来源 ▾」里少一组，存过「聊天分享」筛选的会落回默认）。守卫新加「item_id 前缀」「在库 / 墓碑判断」两条，「收藏判断」allowed 改 domain。测试 `tests/test_domain.py`。**没做**（按设计留给后面 PR）：`catalog` 账号筛选键改 user_id、墓碑 SQL 改 `domain.lookup`（PR④⑤）、JS 侧身份规则。

- 2026-10-25（分支 claude/project-thread-s0uo97，第二波 PR⓪，只动测试和文档，**不改行为、不用部署**）守卫合一：五处源码扫描守卫（`test_single_source.py` 整个文件、`test_errtext.py` 的 BASELINE、`test_problems_alert_exit.py` 的扫描、`test_file_lock.py` 的手写原子写、`test_hardening_1001.py` 的本机路径）合成 `tests/test_guards.py` 一个文件 + `tests/guards-baseline.json` 一份基线（规则 → 文件 → 命中数，只许减；`python tests/test_guards.py --write` 重写）。顺手把「手写原子写」「本机路径」从只扫几个点名文件改成扫全部（新进基线：crawl.py、remote/secret_box.py 各 1 处 `os.replace(tmp`）。手拼异常文字 119 处与旧基线逐文件相等。CONVENTIONS §7 第 9 条、TEST-MAP、ARCH-AUDIT §10 同步改。
- 2026-10-25（分支 claude/project-thread-alcmno，**未部署**，PR 待审）开源前 P1：① `docs/ARCHITECTURE.md` 一页人读版（五层 / 进程模型 / 真相 vs 派生文件表）；② 问题记录旁路并回后删不掉 → 放同名 `.merged` 标记，之后不读、不再并、不挡压实，能删时连标记一起删（`tests/test_problems_merged_marker_1025.py`）；③ FORMAT.md 补 `tombstones.jsonl` / `problems.pending/` / `eid`；④ 读取组件预编译发布工作流 `reader-release.yml`（上游基线钉在 `reader/UPSTREAM`，打 `reader-v*` 标签 → Windows x64 zip + sha256 → Release；本地已验证补丁可打、go vet 过、交叉编译成功）；⑤ 版本号统一 0.2.0（pyproject / `__version__` 对齐插件 manifest）、新增 `CHANGELOG.md`。**没动** README（预编译件的装法那几行要作者点头再改）、`两栏布局-给GPT的需求与问题.md`（另一线程处理）；守卫合并交第二波线程。

- 2026-10-25（分支 claude/project-thread-m5vghd，**未部署**，PR 待审）开源前 P0 三件：① `pyproject` 把 `mcp` 封顶 `<2`（2.x 接口变了，适配器 / 远程服务直接抛错，干净机器上实测）；② 插件 ↔ 后端握手：`catalog-data.schema` + 页面 `LB.schemaIssue` 对不上就在标题下说「刷新目录 / 更新插件」，守卫 `test_build_writes_schema_and_page_lib_agrees`；③ CI `.github/workflows/test.yml`：pytest ubuntu + windows（机器时区钉到和测试样本一致的 Australia/Sydney）、node 单测、PR 隐私闸（文件类型 + 密钥特征，`privacy_gate.py --base`）。顺带让测试在别的时区 / 平台上能跑：conftest 钉 `TZ=Australia/Sydney`（测试样本的时间戳是 +10 / +11；第一版误钉东八区，CI 第一跑就红了两条同步记录用例），5 条 Windows 专属用例 skipif，pymupdf importorskip。**没动** README、`两栏布局-给GPT的需求与问题.md`（带本机路径，建议从公开仓拿掉，要作者定）。 返修（Codex 审）：隐私闸的邮箱跳过改成只有 CI 入口 `--base … --skip-email` 才认，环境变量 `LWA_GATE_SKIP_EMAIL` 作废；目录页 / 问收藏页先查 `schema` 再读 `items`，格式号对不上就停（`LB.schemaBlocks`），不再边提示边解析；追问锁源测试改 `tmp_path`，去掉 Windows 专属 skip。

- 2026-10-23 按最初截图继续还原：保留原字体和标题尺寸；较窄页头去掉左侧多余预留，让篇数 / 更新时间仍在标题右侧；分类 tag 单行铺开。当前 Obsidian 恢复 SYNC / RECENT / OVERVIEW 顺序及全部折叠、Wiki / 今日新增 / 搜索 111，已读回布局。自由编排及字体 / 段间距调整仍未部署。

- 2026-10-23 按 Owner 要求撤下临时样式预览，保留原版标题、字体及布局；仅部署 b686740 分类 tag 单行（收紧间距、窄屏可横向滚动），当前 Obsidian 调试截图和位置读取确认 15 个分类同一行。自由拖放尚未部署。

- 2026-10-23 已部署 a535c82 插件启动修复：保存过目录编排的 catalogLayout 对象替换默认 null，避免 mergeSettings 在加载设置时抛错。针对性回归在 worktree 和 main 通过；当前 Obsidian 实际重新启用成功（onload 33ms），布局及设置页已读取。完整 Node 回归耗时过长已中止，不计全量通过。

- 2026-10-22 **已部署** main d23cbbb（分支已并入并删除）目录页 Collection+ 第 5 段**编排**（作者定：模块可拖动排序、隐藏，布局存插件设置，只桌面生效）：右上角「编排」胶囊（管理左边）→ 边栏三块（最近导入 / 同步与用量 / 概览）头上出黑色操作条（⠿ 按住拖 · ↑ ↓ · 隐藏），边栏顶部出托盘（+ 隐藏的模块 · 恢复默认 · 完成），Esc 退出；编排时模块本身点不动。布局 = 插件设置 `catalogLayout {side:[{id,hidden}]}`（null = 默认），400ms 存一次并广播 catalog-prefs；全隐藏 = 边栏整列让开、墙铺满。**只编排边栏**：页头 / 分类 / 控制行是一整块吸顶，拆开会破坏吸顶与返回滚动位置；原型的叠放 / 调宽 / 列数不做。手机 / 星标页没有编排；没插件照样能排、提示下次恢复默认。`tests/ui/catalog_arrange_ui.cjs`（真拖放）。
- 2026-10-22 05:20 **已部署** main 0e96620（分支 ui/catalog-collection-plus）目录页 Collection+ 第 4 段 Token 费用，作者选 A：**1016 已有账本**（`usage.py`，`_archive/usage/YYYY-MM.jsonl` + pricing.json 折算）所以不新建 usage-ledger.jsonl——加 `usage.month_summary()`（本月按功能折人民币，没账返回 None），`catalog.build` 写进 catalog-data `usage_month {month, cost_cny, by_feature, calls, unpriced, as_of}`（fail-open），边栏 SYNC「Token 费用 · 本月」显示「约 ¥x.xx」、悬停按功能明细，没账「—」；`tests/test_catalog.py::test_build_writes_usage_month`。第 5 段编排未做（待作者定）。
- 2026-10-22 01:51 **已部署** main b19be7e：目录页 Collection+ 第 1–3 段（上面两条 ui/catalog-collection-plus 的内容）ff 进 main 并重建目录（字体落 _archive/fonts）。待作者在 Obsidian 真机看：字体 / 范围单选 / 列表视图 / 主题增删 / 边栏折叠收起 / 吸顶 / 齿轮落设置。第 4 段 Token 费用（A 记账本 / B 估算）与第 5 段编排待作者定。
- 2026-10-22 00:10（分支 ui/catalog-collection-plus，**未部署**，没推）目录页改版 Collection+ 第 1、2 段（设计交接包 `_handoff/collection-plus-handoff/`，不进 git）：①**视觉骨架**——令牌映射 Obsidian 变量、界面只有黑白（新页头 / 控制行 / 卡片不再用强调色）；Cinzel 900 雕刻斜体大标题（data-text 刻线层，改标题设置时跟着换）+ 标题右侧底对齐的篇数 / 更新（Cormorant 斜体，问题 / 同步中 / 数据较旧照旧跟在后面）；字体随包（`link_brain/assets/fonts/` + OFL，`catalog.build` 拷进 `_archive/fonts/`，页面 @font-face 走 getResourcePath + lbPath，离线可用）；「…」换成右上角「管理」胶囊；分类行只放全部 + 一级分类 + 未归类（居中换行）；控制行 = 边栏钮（先只画、存状态）+ 范围标签 + 前两个星标主题 + 来源 / 专辑 ▾，右边排序胶囊（字跟状态）· 瀑布流 / 列表 / 索引 · 34px 搜索胶囊 · 问收藏 →；「浏览收藏」导航去掉；卡片：无封面 = 柔和文字封面、悬停左上错 3px + 实心投影、首字头像、主题小胶囊、★ / 勾选圈 30px 白底细线（已收藏黑底白星常显，替掉 1015 的小黄星）；窄屏吸住时只露搜索那一行起。②**交互**——范围单选（旧状态里叠加的只留一个）；「列表」视图（新，表格五列、和瀑布流同一份结果、点行打开、存 LB.state）；星标主题行（选中主题才出：全部主题 / 各主题 / + 新主题行内输入 → 插件 run topic add，× 点两次 → topic remove，结果如实提示；没插件不出建删入口）。收藏墙外面套了 `.lbc-board`（`.lbc-side` 空着给第 3 段边栏）。测试：新增 `tests/test_catalog_plus_1021.cjs`、`tests/ui/catalog_plus_ui.cjs`、pytest 字体发布；旧用例按新结构改（catalog_host_ui 那两条勾选位移是 1019 起就红着的旧断言，改成量离吸顶区底边）。**待作者**：Obsidian 里打开目录页看一眼（字体 / 深浅色 / 窄窗），点范围标签、列表、建一个主题再删掉。**第 3 段（10-22，同分支，未部署）左侧边栏 + 吸顶**：收藏墙左边一列（4/12，间距 40）三块——RECENT 最近导入（按 ts 最新 6 篇：今天 HH:MM、否则 M/D，标题单行省略、分类小字，点行打开，多选模式下也是打开）、SYNC 同步与用量（上次 = sync-status 的 last_success，下次 / 频率 = 插件 getSyncSchedule() 的 next_run / summary，Cormorant 30px；从上次到下次的 3px 时间进度 +「还有 x 小时 x 分」；同步中换成真实进度「同步中 x/y」（done/total → live 收藏已入库 → progress）；失败 / 阻塞显示原因、点开问题列表；今日新增；Token 费用读 catalog-data.usage_month.cost_cny，没有就「—」+ 悬停「还没有用量记录」；齿轮 = 插件现成的 openSetupPage('schedule') → 设置页「收藏与同步」s-xhs 段，插件没改）、OVERVIEW 概览（默认折叠：全部 / 近 7 天 / 已收藏 / 在用分类 48px + 近 14 天每日导入黑细柱、今天加粗标数）。每块点小标题折成一行摘要、点摘要展开（折叠状态 sideFold 存 LB.state）；小标题 Cinzel 700 11px 字距 .26em + 中文小字 + 1px 横线 + 6px 折线箭头。吸顶：边栏 sticky 在页头底下（--lbc-top-h / --lbc-side-top / --lbc-pane-h 由 paintStickyTop 量 .lbc-top 和滚动容器写到 .lbc-wrap，ResizeObserver 加看 .lbc-top / 滚动容器 / 边栏），超高自己滚、无滚动条、没到底底部 56px 渐隐；只有收藏墙随页面滚，返回后滚动位置照旧。同步状态文件变了只重画 SYNC、数据变了只重画 RECENT / OVERVIEW（签名没变不动 DOM），不碰收藏墙和输入框；边栏内容第一帧之后才填（不占首开）。手机 / 星标页 / 页面宽 < 760 / 「索引」视图不出边栏（边栏钮也藏）。测试：新增 `tests/test_catalog_plus_side_1021.cjs`、`tests/ui/catalog_plus_side_ui.cjs`；旧页面用例里按「整宽收藏墙」量几何的几条（fast_open 逐列对比、first_render 悬停裁切、host 的 3 列 / 第三列、plus 列表宽、index_outline 第 5 张卡）改成按边栏收起开或按实际列数取，batch6「页面不出现上次同步」收窄到标题区。**待作者**：Obsidian 里打开目录页：看边栏三块（深浅色）、点小标题折叠 / 点摘要展开、点控制行最左的钮收起再展开、往下滚确认只有收藏墙在动、点齿轮看是否落到「收藏与同步」、点开一篇再返回看滚动位置。第 4 段 Token 费用（后端月度累计）、第 5 段编排没做。
- 2026-10-22 00:30（分支 wt/cite-jump1021）作者 1021：**问收藏点引用要跳到正文那一处（Gemini 式索引对照）**。根因：0926 daf79d1 把插件 openArchiveSource 收到的证据段整段丢掉了，点 [来源N] 只开笔记。两档一起做：①插件 locateOnePassage——只跳页面挑好的第一段证据，不出「上一处/下一处」条、只滚原帖自己的滚动区（scrollWithinNote，不碰工作区）、原句包临时 span 亮 6 秒（不用 <mark>）；正文/文字稿按 <p data-p=段序号>、评论按 <article data-cid=楼号> 锚点直达（render 起带；旧渲染或对不上退回 24 字逐字原文找，短句整句匹配），图片按文件名切轮播（评论图也认），找不到就只开原帖。②段号引用：送模型的每段证据标 [段k · 正文/图片文字 图N/评论区 cN]，CORE_RULES 要求事实写 [来源N 段k]（拿不准只写 [来源N]）；locate_excerpts 每段带 seg、正文段按 offset 算 paras；所有认 [来源N] 的正则（ask.CITE_ANY / answer_prompt / answer_check / ask_followup / chat-view 导出与陈列版）都认 [来源N 段k]。页面：胶囊仍只显示 [来源N]，data-seg 记段号，点了把那一段排第一交给插件；没段号按点击那句上下文挑；悬停胶囊出原文小卡（标题 · 段k · 来源类型 · 原文前几行，lbchat-citepop）。测试：tests/test_cite_jump_1021.py（渲染锚点 / seg·paras / 正则）、tests/test_cite_seg_1021.cjs（胶囊）、tests/ui/cite_jump_1021.cjs（真浏览器：锚点直达、退回原文、评论展开、图片切张、文字稿、外层不滚、悬停小卡）。部署后需 `render --all` 旧笔记才有锚点（没跑也能用，走原文匹配）。
- 2026-10-20 04:40（分支 wt/report1020d，**待部署**：03:30–07:00 窗口内不部署）作者 1020：①**部署后页面还是旧代码**（作者点「帖里」没反应、输入框还是旧样子）——页面切回来时 reuseDom 直接复用旧 DOM、新脚本不跑；page-bootstrap 把脚本版本放进 dv.__lbCodeVer，lb-page-lib keep 记下、reuseDom 版本不同就拆旧页重画（test_page_code_version_1020）；②**报告没放评论区的图、没放全**：评论区证据以前只给一段 ≤400 字窗口 → 报告模式评论区占一半、取 3 段，每篇 ≥5000 字、按 ≥3 篇给预算、输出上限 8000；`[看图：来源N 评论cX的图N]` 映射评论区图（按证据片段 images↔assets），报告里的配图留在同一行（board_images）、页面当这一条的配图（比封面准），自带配图的不算「薄条目」；跨多张图的图片文字按张拆开标图号（split_ocr_by_image）；通用规矩「全篇 ≤3 张」在报告里改写；陈列格式改「盘全不挑、按贴合度分组（不贴的单独一组说明差别）、截图清单逐项、评论区点名合一行」+ 一段编造内容的示例。③**样例校准**：Opus 子代理按同一批材料给 4 题（放松游戏 / 播客 / AI 群聊 / 养生）写标准答案（作者 workdesk 私有，不进仓），DeepSeek 对象覆盖 25% → 36–37%，配图 8 → 26 处；剩下差在 DeepSeek 写到 ~3000 字就收、取舍偏严，再往上要两步法（逐篇抽对象 → 汇总）。
- 2026-10-20 03:15（分支 wt/composer1020）作者 1020 四条：①**点「帖里」没高亮到原句**——原来只认名字 / 引号原话，名字多是模型起的、帖里是转述，拿作者两份真报告离线测只对上 15/35；改成两字片段 idf 加权覆盖率（+ 名字 / 原话原样出现加分），同两份 35/35；只把重合最多的那一句包进临时 span（不用 <mark>，那是划重点）、6 秒拆掉；②**输入框悬空不贴底**——根因是上一版跳转用 scrollIntoView，把 Obsidian 工作区外框一起卷了上去；改成只滚原帖自己的滚动区（boardScrollWithin），轮播只横向切；③**输入框照 Codex 重排**：输入区独占一行，下面一排工具（左「回答 · 报告」，右模型 ⌄ / 麦克风 / 发送），「追问 · 新对话 / 收起来源 · 清空上下文」做成连在输入卡顶上的灰色窄条（全隐藏时不出）；④**目录看不到**——右侧开着原帖时这一栏 < 1080，目录只剩页头右上角一个小字；对话区左边加竖排「目录」浮签，点了在旁边弹出目录浮动板。
- 2026-10-20 03:05 **已部署** main 8afac70（作者 1020「批注 @Fable 传到 TG、Fable 也能回」）：`mention.py`——`note notify` 扫全库没送过的 @ 批注交给通知命令（`LINK_BRAIN_NOTIFY_CMD` / `~/.link-brain/notify-cmd.txt`，stdin 一个 JSON），成功才记账 `mention-notified.json`、只送一次；`note reply` 让 AI 回进同一个 notes.json（`reply_to`、`author`，ts 用前端同款 UTC Z），批注框里排在被回那条下面、缩进（`tests/test_annot_reply_1020.cjs`）；`prune-comments` 清掉 system 留在正文留言层的「收好了」（已清 31 篇）。作者本机：计划任务 LwaMentionNotify 每 15 分钟跑 `note notify`，通知命令 → Fluffy lwa.py --tell-fable → 口袋面板 inbox（下次心跳带给 Fable）。
- 2026-10-20 03:00（分支 wt/board1020c）陈列版第三轮（作者 1020）：①「先看这几个」同一篇的合成一张卡（占两格，左封面右列名字）；②只有名字 / 「同上，评论区点名」的薄条目，同一篇连着的合成一行（封面缩小，名字 + 短注并排，废话注不显示），连着出自同一篇的条目后面不再重复封面（留同宽空位）；陈列格式要求评论区只点名的同一篇写一行、别写「同上」；笔记里薄条目并成一行；③点「帖里 / 借鉴」那段字 → 右侧打开原帖并跳到那一处（只改页面脚本 boardLocate：按引号原话 / 名字 / 期数数字在正文段落、评论文字里找，收起的评论自动展开；图片读那篇 agent.md「### 第N张（…· image-00N.webp）」的识别文字，命中就把轮播切到第 N 张；找不到就只打开原帖、不出「上一处 / 下一处」栏）。
- 2026-10-20 02:40（分支 wt/board1020b）陈列版第二轮（作者 1020：「牛逼」+ 四条）：①**报告内容变薄**——拿作者那问「推荐有趣的播客」对比 10-18 普通回答：陈列格式逼每条写「借鉴」，播客只能编「睡前听」，挤掉了单集 / 数字 / 原话 / 评论区；判定只送读 3 篇。改：BOARD_FORMAT「帖里」要具体（期数、数字、「」原话、评论区）可两三句，「借鉴」只写有依据的、没有就省，评论区只点名的归「评论区还提到」，每篇点名的都列；报告模式判「沾边」的也送读（≤SELECT_HARD_MAX）。真库只读重跑同一问：3 篇 17 个 → 6 篇 33 个，凭空借鉴 0。②整张卡（图 + 字）点了都开原帖，去掉「无链接 · 看原帖」；「先看这几个」同一篇封面不连出。③分类导航移出正文，进左侧目录 / 目录浮动板：先看这几个 → 分类 → 条目，点了跳过去。④存成笔记：封面只在开头「出处」排一次（以前每条都嵌、同篇连出七八张），[来源N] 全换成双链，网址写成链接、没有就不写，frontmatter 加 sources / tags。
- 2026-10-20 01:55 **已部署** main c1761cf（读取组件 reader-17 dlhang1020 已换 exe，旧 exe 留 .bak-1020-reader16）：①**标谁收的**（作者 1020）——`provenance.py` 定来源：作者自己的收藏 / 作者在 TG 发给 Fable 的「聊天分享」/ Fable 收的「fable」/ CC、GPT 按项目（`catch --project`）；`relabel` 改错的；目录行加 `src`，目录页默认只看作者自己的收藏，「来源 ▾」切（`tests/ui/catalog_source_ui.cjs`）；`browse` 行标〈来源〉②**附件下载遇读取服务超时 / 断开 / 卡住同一趟不再重试**（1019 一份附件 3×240 秒干等，服务早卡死、看门狗 15 分钟收场）③读取组件 reader-17：下载那趟开页限时 45 秒、之后 CDP 调用全绑 3 分钟 ctx，卡住回 BROWSER_STUCK。UI 层 catalog_host_ui / chat_b2_ui 两项在 main 上本来就挂（非本批）。
- 2026-10-20 02:00（分支 wt/report1020）问收藏页作者 1020 反馈：①**判定选篇的输出不再流到回答区**（回答前冒出一堆「1|deep_read|…」）——recall_table.judge 调用时 _ON_DELTA 置空；②**「回答 · 报告」开关**放在模型下拉旁（偏好 chat-prefs.json report），选报告 = 问题前加 `/报告` 发给后端（ask.REPORT_MARK → 陈列版、直接答、非陈列技能换 wiki）；技能不再自动出陈列；调研对比去掉「深度报告」说法；③输入框左边的 + 去掉（导入在浏览收藏页）；④输入框上方并成一行：左「追问 · 新对话」（追问 = 接着这段、只在留下的来源里答；新对话 = 重新搜、这段进历史；「接着这段但重新搜」的 keepThread 不再出现在界面，隐私模式照旧不开新段），右「收起来源」（右侧开着才有）+「清空上下文」，不再写「改为……」；⑤「其他相关」改叫「可能相关」；⑥修 ee70b11 带进来的回归：对话轮次 content-visibility 把 mermaid「放大看」关在那一轮里。
- 2026-10-20（分支 wt/recall1019）问收藏两件（作者 1019）：①**「可能相关」不再凑满 80**——首屏窗口从「各路保底名次直接进」改成「有证据才进」（`recall_core._evident` / `GATE`，`WINDOW_GATE=False` 回退）：原词 BM25 相对分 + 查询词 idf 覆盖率、扩词路前 20、语义贴近第一名（只靠语义的更严）、语义前 3 名、追问继承照留；判定模型判「无关」的不再进「其他相关」。真库 53+12 题：金标进首屏 0.951→0.939，首屏中位 80→26（数据见 BENCH 10-20）。②**报告型技能陈列版**（作者借鉴 CC 深度报告那份灵感板）：技能 frontmatter `lwa.layout: board`（wiki 汇总 / 灵感陈列 / 旅行攻略打开，调研对比保持表格）→ 作答照 `skills.BOARD_FORMAT` 写、网址只留帖里逐字出现的（`ask.unseen_links`），问收藏页 `renderBoard` 解析成分模块陈列：「先看这几个」大封面、每条左封面右「帖里 / 借鉴 / 网址 / 出处」，点封面右侧开原帖；「存成笔记」写进库里 `报告/`（封面嵌图、出处双链）。页面测试 `tests/ui/chat_board_ui.cjs`（宽 / 暗 / 窄截图）。
- 2026-10-19 01:50 **已部署** main 818b305 / b532bf1（读取组件 reader-16 b288c12 已换 exe；LwaMcp 已重启）小红书专辑：读取组件 GET /api/v1/boards（收藏 → 专辑子页签，和读收藏共用限频）+ GET /api/v1/boards/notes?board_id=（直接开专辑页滚到底）；`albums sync`（列表一天最多一次、距上次进收藏页签 ≥30 分钟；每次 ≤--max 个专辑，没看过 → 篇数变了 → 没读全 → 7 天没看，之间歇 LWA_FETCH_REST）存 `_archive/albums.json`；目录项 `albums`（和 tags 分开）；MCP search / CLI browse 加 album 过滤，行里带 albums。另：CLI `item`（只取一段 / 第 N 张原图路径），给 TG 端 lwa --full --part / --image。**没真号实跑**：01:24 后台补评论撞滑块熔断；夜跑那步写好但先注释掉，待作者：白天解除后手动 albums sync --max 2 验过再开。
- 2026-10-18 22:55 **已部署** main 58828f0（LwaMcp 已重启）MCP 轻目录（作者 / Fable 1018：先自己翻一圈、感兴趣才读全文，别让检索替作者筛）：search 不给 query = 按入库时间新→旧翻全库；新过滤 added_on / added_since / added_until（入库日期 = 首次归档那天）和 tag（tags + hashtags，整词优先、无则包含），这几个筛空就是空（入库给一句、tag 给相近标签）；brief 一页最多 50、概要 ≤120 字、没概要退回正文开头（不调模型）；每行多给 tags、source_url。since / until 描述改正为发帖日期（实现一直是发帖日优先、无则入库）；files 描述指路 search + read(id)。真库实调：10-18 入库 101 篇、tag 播客 6 篇、全库 1068。专辑另做：读取组件加只读探针 GET /api/v1/boards/probe（risk1016 分支 board-probe1018），收藏下有 笔记・1736 / 专辑・50 / 文件・61 三个子页签，专辑数据在 state.board.userBoardList。
- 2026-10-18（分支 wt/settings-v6，基于 1018 WIP ui1018-ai-console，**未部署**）作者批的设置页 v6（设计稿在作者 workdesk 20261018-lwa-settings-v6.html）：不分页签，一页五张卡——**状态**（信号灯 · 账户 · 同步 · API 费用 · 识别 · 读取，点一行跳到下面那张卡；黄灯只两种：掉登录在账户那一行原地扫码，key 欠费 / 失效一句 + 去充值 + 换一个 key）· **小红书**（自动同步时间 · 每天最多新收 · 评论 · 保存视频）· **识别与问答**（本机：识图转文字 · 语音转文字〔+ 按住 CapsLock 说话〕；用 key：按意思搜 · 打标签〔embedAI.mode〕· 概要〔summaryAI.mode，关时记 prevMode〕· 看懂图片〔ai_vision〕；AI 服务图标小片 + 添加 key；问收藏用的模型；每天最多花）· **知识库接入 AI**（照 Claudian 认本机装了的 AI 应用，Claude Code / Claude 桌面版 / Codex 一个开关接上，OpenCode 等给复制设置；可以读取的范围；网页端一行展开远程访问）· **更多**（批注署名 · 每项功能用哪个模型 · 回答长度与提示词 · 目录与写法 · 同步细项 · 附件 · 这台电脑 · 重走首次设置，都是点开原地展开）。第一次用 = 首次设置：「推荐设置，一键开始」（扫码 → 完成，换成 recommended 组里不要 key 的几项）或「自定义」四步（登录 · 同步 · 识别与问答 · 接入其他 AI），走完一口气跑并变成状态页。新后端：`connect status` 多给 apps / not_installed、`connect add|remove codex`（走 codex mcp）、`keys detect`（key 从标准输入读，问各家 /models 认出哪家，给只填空格子的建议）。代码 settings-v6.js（排版接线）+ home-ui setFeature / applyPreset + remote-ui renderConnect part=web|folders。旧落点名照认（滚到卡 / 展开那一行）。pytest 全过、node 76 过、外壳真 Chromium 三主题（tests/ui/l4_settings_ui.cjs 改写）过。待作者：Obsidian 里看一眼。
- 2026-10-18 02:40 **已部署** main（代码 35ef1b9 + 门禁收尾 1 笔；LwaMcp 已重启）问收藏 v2.1 第①②步（作者 1018 口径：回答 = 判断＋导读，不是语料；防御句只在作者问到确实没有的东西时出现）：①**作答层重写** `link_brain/answer_prompt.py`——CORE_RULES + 六个任务模板只拼本题那一个（find / howto / synthesize / survey / adapt / evaluate）、结尾「## 来源导读」每篇一行（写进 `sources[].guide`，顺序 = `turn.ordered_sources`）、隐藏 `<想法>` 块（流式缓住、落 `result.thought`、没写标签 fail-open）、传今天日期、`maxTokens` 按任务、主证据附图目录；撤掉旧提示词里的「缺口单独简述」「相关材料都要照顾到」「约 N 字内」「尽量保留原文措辞」和答案缓存往提示词注入「上次结论可沿用」（只记 `cached`）；作者 data.json 里存的旧默认提示词按相似度判为「没改」不再重复贴。理解层 S1 同一次调用加 `note / task / clues`（扩词缓存 v5）；`strip_shell` 不再把「忘掉」剥成「掉」。自检 `answer_check` 加防御句 / 搬运度 / 逐篇流水账 / 导读覆盖与定位四项，评测 R13–R16 读它们。②**MCP 会话状态** `link_brain/ask_followup.py`：ask 收 `thread_id` / `context`，没带时只在追问句时取同一凭据 15 分钟内最后一轮并写明「接着上一问」，绑不到且指代型不检索；「第 N 篇」锁单篇、「其他」排除上一轮来源和对象并去掉最窄限定、「那 X 呢」换对象；每答返回 `turn{thread_id, ordered_sources, objects, scope}`；本地页面带 `parent_turn_id`，不再按问题原文查全局登记；远程结果剥本机路径、图改「（图：来源N 图M）」+ `images`。顺带：零命中「没有」判定和出目录挪到判定选篇之前（省一次模型调用）。数字见 BENCH 1018：12 题防御句 25→2、导读 0→11/12、字数 −15%；53 题 R1–R8 29/52（阶段 1 31，掉的是引用篇数和细节词，正是新口径砍的）；主审裁决按新口径上线并改门禁基线（R1/R3/R6、R13–R16 不低于 B4，R2/R5 只记录），见 BENCH 1018 末段。待作者：一步——亲手问「ai 做梦设计」「LLM 法务面试」「晚上吃啥」。全量 pytest 过（含修正阶段 1 遗留的 25 条过期用例），node 76 过，UI 22 过。
- 2026-10-17（分支 wt/ask-stage0，**未部署**）问收藏重设计阶段 1（作者：「可检测的回答质量，不是做好就算数」）：①**回答自检** `link_brain/answer_check.py`——每答生成后纯规则跑引用对齐（带 [来源N] 的句子内容词是否真在来源文本里）、缺席回查（说「没找到 / 未披露」的东西是否其实在引用来源全文或「其他相关」里）、说话人（点名的「作者：X」「评论者「X」」必须在来源里）、模板泄漏、水字数、无引用句比例；结果挂 `result["checks"]`，要紧的挂回答末尾「> ⚠ 自检：…」（`retrieval.selfCheck` 可关）；评测 `ask_answer_eval` 新增 R9–R12 读同一份。5 题冒烟就抓到一个真假缺口（T25：回答说「PDF 未披露工伤时限」，自检指出来源里有「工亡、时限」）。②**模型判定选篇（S3）**：送几篇不再由 3/5 硬上限 + 相对分数门槛定，作答模型先看候选逐篇判 deep_read / tentative / reject（`recall_table.judge_select`，和召回表评测同一函数），deep 全送（≤ `SELECT_HARD_MAX`=8）、deep 不到 2 补 2 篇 tentative、证据预算随篇数抬；模型没配 / 失败退回规则；`_select_sources` 小模型重挑在判过后不再跑。③**作者误过滤守卫**（`ask_intent._author_filter`，阶段 0 核对 H03）：昵称是常用词（jieba 词频 ≥300）或仅 2 字必须带称呼线索；无线索的 ≥3 字昵称后面必须是句尾 / 标点 /「的」（「苹果派怎么做」不再按作者筛）。④**目录只给明说要清单的**（`decide_mode` + `_BROWSE_RE`）：「建议我做什么菜」「比较一下」「分组总结」直接答。53 题 A/B 答案级评测（A = 现网 main、B = 本分支）在跑，结果进 BENCH。
- 2026-10-17（分支 wt/ask-stage0）问收藏重设计阶段 0：①**召回表模式**（`link_brain/recall_table.py` + `tests/tools/recall_table.py`）——一问走和生产 `_answer_qa` 同一条选材路（S1 → 过滤 → 宽召回 → core_first → rerank/lead → select_primary → decide_mode），把首屏窗口每篇摆成表（检出路、命中字段与原文段、生产会不会送读、档位），再让作答模型逐篇判深读 / 待定 / 剔除并给理由；带题集时记金标在窗口第几、生产送不送读、模型怎么判、送读里无关率。只读收藏库（复用 ask_answer_eval 的写保护）。作者定的顺序：先用它把「召回准不准、挑得对不对」看清，作答质量另议。②远程 ask 限额 `ASK_PER_HOUR` 改读环境变量 `LWA_ASK_PER_HOUR`（0 = 不限；作者实验期在 LwaMcp 启动脚本里设 0，仓外）。③命令行模型加固补 opencode：`--pure`、剥 `--auto`、`OPENCODE_PERMISSION` 拒 edit/write/patch/bash/webfetch/websearch/task（只读工具不能拒——它的免费层会把没有只读工具的调用判成不在 OpenCode 里用）；Popen 前按 PATH 解 .cmd 垫片。作者设置里加了下拉「OpenCode DS4.1」（`opencode run -m opencode/deepseek-v4.1-flash-free --pure`，免费）。只读核对 + 53 题回归题集 + 基线召回表在作者 workdesk（20261017-ASK-FACTCHECK.md / 20261017-ask-regression-cases.json / recall-table-1017/）。
- 2026-10-17 **已部署** main 4d028fe 第四轮：作者 App 里核实「这些帖子是真的不见了」→ 网页版打不开一律不进问题面板；确认（两天都打不开）后后台不再开；卡片安静角标「原帖打不开了，本地存档还在」（NOTE_GONE），笔记页如实一句、不再给「打开验证」。疑似（只撞一天）的 9 篇照旧隔天后台再开一次。全库核对：非收藏靠链接入的 61 篇，原帖在时入库正文 / 图 / 评论都齐（是否收藏、是否 momo 分享都不影响）。catalog + 10 篇重渲已跑，面板 0 条。
- 2026-10-17 **已部署** main（wt/quiet1017）第三轮：作者 Mac 自己的号点原文链接看得到「找了好久捏。。」、验证窗口里看不到——两边同一个口令，差在号，过验证救不回来；正文附件都在、只差 1 条楼中楼。改：存档已齐（楼中楼缺 ≤2、楼数不缺、附件不缺）的打不开篇不叫作者（面板 / 笔记页都不出）；读取服务 logged_in 不知道时看用号日志对齐账号（10-15 那条限频终于撤了）。真库面板 0 条。
- 2026-10-17 **已部署** main（wt/fold1017）作者 1017 第二轮「号好着却挂 10 篇要验证、和只看一个状态冲突；评论没补全合并一条；修好就消失」：网页版要验证撞见一次只算疑似（不登记、笔记页不出那行、隔 20 小时后台放行再开），两个不同日子都打不开才确认；同一种一篇一条的毛病面板并成一条「N 篇…」、计数算一条，修好一篇撤一篇。插件 problems-ui.js / styles.css 已拷；10 篇疑似受限的笔记已重渲。实跑面板：13 → 0 条（楼中楼窗口修好 3 篇评论；10 篇要验证转疑似、等后台隔天重开）。
- 2026-10-17 02:05 **已部署** main 42b9d36（合 wt/panel1017 + wt/visionhint1017 + wt/catalogfast1017）作者 1017：①号只认一个状态——`problems list/summary` 先对读取服务 /login/session，已登录没熔断就撤掉 login 下所有旧行（含限频冷却、夜里验证；account_ok 以前漏了这两个，冷却那条一直挂着、还显示过期的「等到 10-15 13:44」）；限频冷却不进面板和计数；②面板按「登录验证 / AI 接口 / 拉取没拿全 / 其他 / 未开启」分区，不再有「已放弃」区，缺标题从目录补；③识图存疑（精细识别没过 / 多处看不清 / 识图没成 / OCR 大半没认准）不再进问题面板，写进 vision.json 并在 agent.md 那张图下一句「识图存疑（…），文字仅供参考，以原图为准」；④目录页提速（见下条）。插件 problems-ui.js 已拷进 vault、catalog 已重跑（md 只剩 1.6KB 引导）、render --all --no-vision 重渲。实跑面板：15 → 13 条（登录验证 10 · 拉取没拿全 3）。待作者：Obsidian 里 Ctrl+P 重新加载插件后看一眼目录页打开速度和问题面板。
- 2026-10-17（分支 wt/catalogfast1017，已随 42b9d36 部署）目录页「每次打开都要等约 2 秒」：①md 里不再烤 210KB 页面脚本，只放一小段引导，脚本存 `_archive/catalog-page.js` / `starred-page.js`（Obsidian 不用再把它当 Markdown 解析两遍、藏着的编辑视图不再逐行着色 3400 行 JS、Dataview 不再 direct eval 两遍；同一版本只编译一次）；②首开只同步建看得见的一屏多一点的卡，其余第一帧之后分片补（≤8ms 一片，补完和一次建完一样）；③卡片 SVG 解析一次后 cloneNode（ParseHTML 94→1ms）；④「更新 10/16 22:42」不走 Intl。外壳真库 884 篇（照 Dataview direct eval）：脚本 225→105ms、第一屏封面 400→240ms。部署后要跑一次 catalog 才生成新页。验收 tests/ui/catalog_fast_open_ui.cjs；Obsidian 里待作者：一步。
- 2026-10-16 设置页重做（作者：懒得动、不想看的不放；要确认的、要知道的才放；小白看得懂；不套框）：四个页签 概览 / 同步 / AI / 更多（settings-pages.js），概览只放「需要你留意」（没有就不出，措辞不吓人）+ 账号 + 收藏 + 全部记录；同步明面三项其余折叠；AI 按「每家一行写它管哪些功能」+ 控制台 / 充值 / 拿 key，花费与详细设置折叠；更多 = 接其他 AI / 目录与批注 / 技能 / 附件 / 高级（一键装好）；库里还没收藏时概览换成四步指引（照 MAA：放在哪 → 登录 → AI 帮忙 → 开始同步，guideDone 记走完）；卡片样式压平、去掉左色条；mergeSettings 保留未知键（embedAI 能显示，不写回）；pricing.json 加 Google 控制台。待办 #9：同作者同名两篇是系列重发（不同日期 / 图数），目录卡片标题后带发布日期区分；#36 评论图文字已全路覆盖（向量 2268 块 / 439 篇）；页面测试接上 playwright（node_modules）全跑。
- 2026-10-16 21:55 作者定：向量（embedding）改回阿里云百炼 qwen3.7-text-embedding-flash 1024 维（Gemini 免费档向量每把 key 每天约 1000 块，全库 16771 块要约 5 天），全库重算完 16771/16771（39 分钟）；概要、识图仍走 Gemini 轮 key。远程 MCP（LwaMcp）已重启。key 池判「每天限额」改成只认配额 id 里的 PerDay（ed60d1c）。
- 2026-10-16 20:45 **已部署** main（wt/gemini1016）作者 1016：向量 / 识图 / 每天的概要改用 Gemini 免费 key 轮流用，key 报错再换阿里云百炼。providers 加 keyPool（`"keyPool": "gemini"`；key 来源 LWA_GEMINI_KEYS → ~/.link-brain/config.json 的 gemini_keys_file，一行一把、只本用户可读，夜跑照旧从密码库注入）：401/403/欠费/每天限额 → 这把今天不用；每分钟限额 429 → 歇 65 秒。data.json：summaryAI=gemini-3.5-flash（fallback 百炼 qwen3.7-flash，再不行文本 AI DeepSeek）、visionAI=gemini-3.5-flash（refine 单独配百炼 qwen3.8-max）、embedAI=gemini-embedding-2 1024 维（全坏退词法；换模型要重建向量）。实测：概要 / 识图 / 向量都通；4 把里第 3 把 401（绑定的服务账号被删 / 停用），自动跳过。全库向量重建中（约 200 块 / 分钟，16771 块）。
- 2026-10-17 **已部署** main（wt/resume1017）+ 读取组件 reader-10（risk1016 分支 resume1017，go1.27 编，旧 exe 留 link-brain-reader.exe.bak-1017）：楼中楼断点续展。根因：网页版每次打开楼中楼只带第 1 条，续读每次从头点，一小时 30 次额度（约 300 条）永远够不着之后的回复，日志里「缺 53 → 53」「缺 213 → 213」原地打转。现在续读把每楼存下的最后一条回复（按发帖时间取最晚的）当游标交给读取组件 `expand_resume`，点之前改页面里这楼的 `subCommentCursor`，接着往后拉；并集合并改成新的接在旧的后面；楼中楼这一小时额度用完时补跑先做要多读楼的篇、只剩楼中楼的就等额度，不再白开页。`reader/link-brain-reader.patch` 重导（之前漏了 1016 的楼中楼闸）。续读「多读楼」那趟不点楼中楼（不带游标会从第 1 条重点）。新增 `comments --fill-pending --until-done --only <id,…> --floors 50`：只把指定几篇补到没缺口、不改全局楼数（全局仍 10）。真号实测：卡了 6 次的单楼 215 条回复「从第 161 条接着展开」点 11 次补齐；10 篇 × 50 楼压测在跑。
- 2026-10-23 13:35 **已部署** main e7d0907（1023 A 批界面：边栏字体 / 大数缩放、← 目录恢复、视图只留瀑布流 + Wiki、问收藏标题跟 catalogTitle、回收站红框按钮 + 记录小图标 + 重新导入、图片角标浅色、搜索 ×、批注保存反馈）；插件拷进 vault、catalog 已重建。Obsidian 里没点过（待作者：重载插件后看一遍）。第 2 项（点最近导入）待作者截图确认。
- 2026-10-16 19:10 **已部署** main 2949feb（合 wt/risk1016 + claude/fixes1016-f9f092 + claude/usage-billing-6c2b8c；冲突只在 STATE 与 vision.py——识图备用换模型包进 usage.tag("vision") 一并记账）；插件拷进 vault（旧副本留 workdesk61016-lwa-plugin-before-deploy）；读取组件换成 reader-9（risk1016 dce1064，go1.27 编、go test 全过，旧 exe 留 link-brain-reader.exe.bak-20261016）。熔断（10-15 13:46 300011）仍在，待作者扫码。
- 2026-10-16（分支 wt/risk1016 + 读取组件分支 risk1016，**未部署、读取组件未编译**）风控自动分级 + 用号行为日志：读取组件按 /website-login/error 的 error_code 定级（300013 限频冷却 · 300011 账号异常要人 · 码不认识回首页读登录态再定：仍登录按限频、游客按掉登录），error_code / 触发接口（rejectUrl，如 sub_comments）写进报错与证据；楼中楼闸（每小时 XHS_SUB_PER_HOUR=30 次、24h 内限频过就暂停 24h×次数、熔断 / 自探期间不点，闸关着的楼标 sub_paused 留给续读；XHS_SUB_FLOORS 调展开楼数）。Python：`actionlog`（~/.link-brain/account-actions.jsonl，每次用号一行：行为 / 触发者 / 结果码 / error_code / 触发接口 / 楼中楼点击数），同一种行为 72h 内被拦 ≥2 次暂停 24h×(n−1)；补评论不再永久放弃（3/7/14 天慢速重试，闸关着 / 预算停的不算没进展），连续 60 分钟歇 30 分钟；新命令 `crawl`（抓新收藏 → 补评论 → 补以前收藏 → 补评论 交替）与 `watch`（实时进度黑框，tools/lwa-watch.cmd、tools/lwa-crawl.cmd）。risk-evidence 30 份回放：L1 限频 6（全在楼中楼）· L3 真风控 1（10-15 13:46 300011）· L2 验证码 7 · L0 单篇 14。
- 2026-10-16 修 1016（分支 claude/fixes1016-f9f092，**未部署**）：enrich 没补成的全是接口故障（403 / 欠费）时退 3（原因已登记 ai.summary），夜跑不再记「步骤出错」；概要主模型 403 / 欠费直接换文本 AI（DeepSeek），第一层识图 403 / 欠费 / 审核拦下依次换免费 key（Gemini，夜跑也注入 enrich / vision --upgrade）→ models 里标 vision 的条目 → 精细识别模型，问题面板写「已换用 X」；精细识图复读先切上下段重识、再截到复读前保留有效部分（旧的复读失败给一次机会）；续读报 [NOTE_RESTRICTED] 的改记 note.restricted 并与同篇合并（problems list / 补评论开跑时零开页迁移）。
- 2026-10-16（分支 claude/usage-billing-6c2b8c，**未部署**）设置页「模型与提供商 → 用量与余额」：每家提供商余额（DeepSeek `/user/balance` 实测可查；百炼无 API key 余额接口，只给跳转）、本月花费、key 失效提示 +「控制台」「充值」「看用量」；各功能（识图 / 精细识图 / 概要 / 问收藏 / 扩词 / 向量 / 转写 / 精排 / 整理）今天 / 7 天 / 30 天的篇数、调用、token、金额。统一记账点 `link_brain/usage.py`（账本 `_archive/usage/YYYY-MM.jsonl`，CONVENTIONS §4.9），流式问答加 `stream_options.include_usage`；问题面板 key 失效 / 欠费那条带这家的控制台 / 充值。网址核对见 docs/PROVIDERS.md。Obsidian 里待作者看一眼。
- 2026-10-15 第三批 R3（分支 wt/b3-r3，**未部署**）问收藏查询侧：jieba 精确模式 + 自编停用词表（口语碎片不当核心词）+ 动态 DF 抑制（≥60%）；地名层级表（澳洲 → 悉尼 / 墨尔本 / Chatswood…，国家 → 城市）下级地名单开一路 + 前 40 篇 facet 重排加分，不硬过滤；问答缓存词法比对固定用旧切词。真库 32 题 nomodel：首篇金标 27→29/30，无一掉；作答复验待 MaaS 网关 403 恢复，见 BENCH 1015-R3。
- 2026-10-15 第三批 R1（分支 wt/b3-r1，合了 wt/b3-r2，**未部署**）问收藏证据链：检索后规则选篇（goal + 标题点名 / 追问继承 + BM25 断层 / 语义打平，直接答 1–3 篇，删 11 篇摊薄）、evidence_pack 字段内句窗扩窗 + 全局 8000 字装箱、S1 standalone_query（缓存 v4，switch 换条件 / 追问语义）、survey 目录与深读解耦、零命中加语义复核、rerank 融合调用点（默认关）。千问同口径 32 题规则 27→31，见 BENCH 1015-R1。
- 2026-10-15 第二批 ask 车（分支 wt/b2-ask，**未部署**）问收藏后端：S0 口语壳剥离 + 作者 / 收藏时间 / 类型规则过滤，S1 扩词那次调用顺带 goal/core/entities/relations/constraints/filters/skills（缓存 v3）；「那个」不再误判追问；评论证据带说话人、评论区预留 25% 预算；目录字段分出 comment_ocr / screen / highlights；档位（盘点多 / 找回散 → 目录零 token，其余直接答；找回直接答附「也提到」一行一篇）；turn_id + 展开（ask-turns.json）；技能 `link_brain/_skills` 6 个内置 + `vault/_skills` 用户导入只拷文字；MCP search 命中段 / 来源类型 / 过滤 + skills 工具。答案级验收见 BENCH 1015（规则 23→27/32，LLM 评审 23→24，F01 过）。部署后要重建 catalog + embed。
- 2026-10-15（分支 wt/b2-settings，**未部署**）设置页照 claudian 改版（作者 1015 反馈 13 / D 节）：顶部下划线页签 通用 / 模型与提供商（子页签 AI 功能 · 问收藏模型 · 识图 · 认字 · 语音 · 提示词）/ 技能；每组一张圆角卡片（标题加粗 + 分隔线），行左标题灰说明、右控件。原五栏全部设置项迁入、逐项对照无遗漏（test_settings_layout 清单段）；旧落点名（ai / overview / status / sync / remote / advanced）照认并滚到对应卡片。定时同步卡片新增「每次同步最多收几篇」（sync.perRunLimit，0 = 不限；到上限 deferred_reason=run_limit「下次同步接着收」）和「补评论节奏」（sync.commentFillGap 45 / 90 / 180 分钟，只能比 45 慢），和每天上限、楼数同卡（dailyNewLimit 默认仍 50，作者 data.json 里的临时 150 留不留待作者定）。问收藏模型改勾选列表（不勾 = models[].hidden，不进问收藏页下拉，至少留一个）。技能页读收藏库 `_skills/<id>/SKILL.md`（name / description），刷新 / ＋从本地文件夹导入（只拷文字文件、不执行）、空状态、隐藏列表（settings.skills.hidden）。新文件 skills-ui.js（doctor 必需文件已登记）。
- 2026-10-15（分支 wt/b3-r2，**未接入、默认关**）精排适配器 `link_brain/rerank.py`（qwen3-rerank，DashScope 原生 text-rerank；`rerank.enabled/model/endpoint/topN/timeoutSec`，失败抛 RerankError 由调用方回退 RRF）。诊断 14 题离线 A/B：纯替换 nDCG@5 0.836→0.801（F30/F21 升、F25/F16 降），与现序融合 0.875；建议 R1 接入用融合 + 追问拼上一问，见 BENCH 1015-R2。
- 2026-10-15（分支 wt/b2-misc，**未部署**）识图 HTTP 400 根因 = 百炼内容审核（`data_inspection_failed`）拦的是附带的 OCR 文字，图本身能过：新码 `PERMANENT.CONTENT_FILTERED`，拦文字时去掉 OCR 只发图重试一次；catalog-data 拆出 `catalog-search-index.json`（真库 15.7MB→1.8MB），目录首开不读、第一次搜索懒加载；装 playwright 后 18 个页面测试全过（ui_pages_qa 修 4 处过时），`test_catalog_live_c5` 偶发挂定位为 warmSearch 和挂钟赛跑，改确定性队列。部署后跑一次 catalog 才生成索引文件。

- 2026-10-15（分支 wt/feedback1015 + 读取组件 reader-8 fb1015-ratelimit，**未部署**）作者「点开等你处理无事发生」：10-12 起 5 次 ACCOUNT_RISK 证据全是 `/website-login/error?error_code=300013`（访问频繁）、触发接口全是展开楼中楼 `comment/sub/page`——限频不是风控。读取组件认出 300013 记 `XHS_RATE_LIMITED` 限频冷却（2/4/6 小时，到点放行下一个请求当自探、成功自动清，第 4 次才升级 ACCOUNT_RISK 要人），楼中楼只展开前 10 楼、每次点展开前歇 4–9 秒；Python 侧冷却中一页不开但 TRANSIENT 不推、记 login 一把 key，`captcha-recover` 等冷却到点后放夜跑接着跑，自愈轮绝不开页。问题面板：同一次熔断（起因那条 + RISK_HOLD）只显示 / 计数一条；「现在修」时别的行也没了就整体重画（不再「等你处理 · 0」下挂卡片）。ERRORS 新增 XHS_RATE_LIMITED 一行。

- 2026-10-11（分支 wt/bugs1011b，待部署）作者截图的三件事：①打开笔记先露原始 Markdown——归档笔记在 `WorkspaceLeaf.openFile` 就以阅读视图打开 + CSS 不靠 cssclasses 先藏属性块 / 去 lb-topbar 框 / 没挂类前先遮（最多 1.2 秒）；②三个数一份口径（`fav_counts`：收藏名单 1246 / 已入库 610 / 还差 636，进度条和同步记录同一句「收藏已入库 A/T」，目录页「筛出 n 篇（共 N）」）；③同步记录照真来源说（命令行 / 夜跑 / 定时）、被停那趟「被中断 · 已收 N 篇」（老的 14:57 那趟按入库时间补回 43 篇）、白天跑好了的夜跑报错标「✓ 后来好了」不红。ERRORS 第 19 条；验收记录 tests/acceptance/20261011-bugs1011b.md（Obsidian 里待作者看）。

- 2026-10-11（分支 wt/progress1011，待部署）收藏同步看得见的进度条：`favorites._Live` 往 sync-status.json 写 `live`（今天第几篇 / 每天上限、这一趟新收、库里 a / 收藏 b 还差 n、正在抓的标题、读列表 / 抓取中 / 歇 N 秒 / 收尾、下一篇 next_at、按眼下速度今天额度约几点抓完），只在换阶段时写；进度句从「第 594/1246 条收藏是新的」（列表位置）改成「今天第 35/150 篇 · 《标题》」。插件状态栏「⟳ 同步收藏 今天 35/150 ▬ 歇 77 秒」（命令行 / 计划任务跑的也出，不再一律叫夜跑同步），目录页标题下两行细条，同步完 10 分钟内一行「同步完了 · 新收 N 篇」。验收记录 tests/acceptance/20261011-sync-progress.md（Obsidian 里待作者看一眼）。
- 2026-10-11（分支 wt/restricted1011，待部署）网页版要验证才给看的笔记（约 59 篇：收藏列表里没有、详情页上没有这篇）：读取组件 1011 认出 `NOTE_RESTRICTED`（只是这一篇、不写熔断；看得见的验证 / 安全跳转 / 登录框照旧按风控停），Python 每篇每天最多用标题搜一次新口令（`/api/v1/notes/search-token`）、歇 LWA_FETCH_REST 再开一次；还不行记 `derived/restricted.json` + 问题面板一条 `note.restricted`（不推送），补评论 / 附件 / 碰号补查跳过它；笔记页 / 问题面板「打开验证」= 笔记验证窗口（`note-verify <id> --wait`），过了自动补抓。读取组件源 `~/.xiaohongshu-mcp/src-restricted`（分支 restricted1011），补丁已重导出。验收记录 tests/acceptance/20261011-restricted.md。
- 2026-10-11 夜里撞验证不再 4 点叫醒作者（作者：「正常跑就行」，分支 wt/nightrisk1011 + 读取组件 nightrisk1011，**未部署**）：没人看着（夜跑 / 后台补评论，`LINK_BRAIN_UNATTENDED`）时撞的验证码登记 `TRANSIENT.NIGHT_CAPTCHA` 不推；离线步骤照跑后 `captcha-recover` 冷却 45 分钟自查一次（读取组件 `POST /api/v1/risk/probe`：只认验证码、只开本号主页不点页签不滚、服务端冷却下限 30 分钟、一晚一次），干净自动恢复并接着跑停下的碰号步骤（收藏同步那步改 `--from-snapshot`，不再读列表），还在就安静停，连着两晚才推「小红书弹了验证（不是掉登录）」；掉登录 / 风控跳页照旧。收藏平时增量读（`POST /api/v1/favorites` 带已知 id，连着 20 篇读过的就停），每周日 / 超过 7 天才全量，积压按 `_archive/fav-list.json` 名单补。夜跑脚本新版在 worktree `ops/xhs-fav-sync.new.ps1`（不进 git）。见 ERRORS 第 18 条。

- 2026-10-10 `remote restart` / `disable` 修：停计划任务后按端口停真正在听的 `link_brain remote serve` 及其跑 .ps1 的 pwsh 父进程（只按 PID、不带进程树、不碰读取服务），重启要见到新 PID 才回成功，否则如实失败；真机 restart 旧→新 PID 已换、18061 未受影响。pytest 全量过，node 67 过 / 0 挂 / 13 跳过（无 playwright）。

## 2026-10-11（二）索引：细分标签 + 原地更新（分支 wt/index-tags1011）

- **作者看过 Obsidian 之后**：「大类上分为 3 级分类，但同时也可以细分 tag，一篇可以归属不同的 tag（空气炸锅 + 牛排）；根据 AI 建议刷新目录会闪一下」。
- **两层，标签属于帖子**：树的节点只来自 索引.md（+ 作者点过的「加进索引」），AI 不再往树里建子类；每篇帖子有自己的细分标签（全库一份词表、同义并成一个），
  节点那一行 chips 只是「这个节点的帖子身上有哪些标签」。只看标题 + 标签 + 概要打（一篇 3–6 个），新收的才打；作者在卡片「归类…」里加 / 去掉 = 改帖子的标签（human，AI 压不过）；
  每次改动追加进 post-tags-history.jsonl（谁 / 改前 / 改后 / 时间），任何一步能恢复。真库副本：616 篇打了标签（平均 4.2 个、词表 2049 个、60 组同义并过），
  qwen3.7-flash 打 + 文本 AI 并同义，约 ¥0.06、4 分钟。
- **页面**：选中节点 → 网格上面一行细分 chips（多选 = 同时有、清除），卡片上一行淡字；**原地更新**：索引变了不再整页重摆——篇目没变网格一动不动、树只改数字、滚动不动，
  篇目变了只挪 / 摘那几张卡（`tests/ui/index_inplace_ui.cjs`，在 main 的页面脚本上红、改后绿）。
- 格式见 FORMAT「2026-10-11（二）」；验收记录 tests/acceptance/20261011-index-tags.md。

## 2026-10-11 索引树按内容归类 + 左树右卡（分支 wt/index1011）

- **作者报的**：索引.md 大多只写名字，按字面找标签 / 标题十有八九对不上——10-10 真库 616 篇里 424 篇未归类；「需求：最多3级分类…」一行被当成节点吞了 187 篇；「同步的tag：…」和后面几行零散说明成了节点 / 顶部 tab；「ai前沿消息（不属于ai记忆、人格的放这里）」按「、」拆成两个节点。
- **解析器**：括号 = 说明；`...` / `（其他主题）` = 允许 AI 在这一级建子类；「需求 / 说明 / 备注…：」、像一句话的、树后面比第一级还靠左的零散行 = 说明（不成节点，页面上一行告诉作者）；最多 3 级，第 4 级并进第 3 级当关键词。旧写法照旧。
- **按内容归类**（`link_brain/indexai.py`，作者批了约 ¥1）：文本模型读标题 + 标签 + 概要，从作者的树里挑 1–3 个节点（照抄路径）；节点直接挂 ≥6 篇时细分（作者写了 `...` 的直接挂 AI 建的子类，别的进「建议新增」）；放不进的一起分组起名、写清放哪。缓存按篇内容签名 + 节点签名：保存 索引.md 没实质变化不花钱，新笔记只判自己，新节点只问「哪些属于它」。后台由 `index build` / `catalog build` 拉起（单实例、等作者停手 20 秒、自动上限 ¥3）。有 AI 结果的篇不再按名字字面找；作者手动移到 / 也放进 / 拿掉压过 AI、能撤销。真库副本：**约 ¥0.33、26 秒，未归类 424 → 7 篇**，7 篇都在建议里。
- **目录页「索引」**：左边可折叠的树（篇数、钉住、不露滚动条、AI 建的标出来、空的变淡带删 / 留），右边就是卡片网格；上面一行「未归类 N 篇」· 归类状态 / 花费 / 进度 ·「建议新增」chips（加进索引 = 写进 索引.md，原子写 + 备份）；卡片悬停「归类…」/ 右键 / 多选：移到… / 也放进… / 从这里拿掉。
- 格式见 FORMAT「2026-10-11 索引树按内容归类」；验收记录 tests/acceptance/20261011-index-ai.md（外壳 Chromium，Obsidian 里待作者看）。

## 2026-10-10 索引树 + 节点 wiki（分支 wt/1010-index-tree）

- **作者要的**（10-10 定稿）：一棵自己能随时删改的「索引树」看清收藏分布——最简单的多级列表，渲染成思维导图式的分叉树；AI 先写一版、附写法说明，作者再改。不做白板、主动搜索、每日简报。
- **唯一真相 = 库根 `索引.md`**（设置 `indexFile` 可改）；解析与归类只在 `link_brain/indextree.py`，结果 `_archive/index-data.json`，插件 / 目录页 / MCP 只读它。写法、容错、归类规则、迁移、写回见 FORMAT「2026-10-10 索引树」。
- **第一天不变**：第一次没有 `索引.md` 时按原来的分类（设置「分类」/ BIG_CATS）迁移——第一级就是今天目录页那排分类，每篇的归属和今天一样（真库 601 篇只读试算：599 篇完全一样，2 篇因 tag-vocab 别名归一多进一类：程序员 = 编程、效率 = 效率工具）；「其他」改叫「未归类」。之后有文本 AI 时后台起草一版写 `索引.草稿.md`（不碰 `索引.md`），作者点「用这版」才换（先备份）。
- **目录页**：顶部分类 = 索引第一级；选中大类时下面一行二级小标签（带篇数）；固定入口照旧，多一个「索引」视图（横向分叉树、第二级以下默认收起、点节点筛到那些笔记、窄屏 / 手机退化成缩进列表）；草稿横幅、写法提示、wiki 小标都在这一页。瀑布流 / `.lb-cols` 没动。
- **未归类建议**：AI（或高频标签）给「补标签 / 新建节点」，每条在副本上真算「多归进几篇」；作者点「加入」才写回 `索引.md`（原子写、写前备份、只改那一行或插一行，缩进 / 注释 / 换行风格原样）。
- **节点 wiki v1**：标了 `[wiki]` 的节点，`wiki build "<节点路径>"` 按 `docs/deep-report.md`（collection-deep-report 的方法去掉个人内容收进仓）只读这个节点的机读版，写 `vault/wiki/<节点路径>.md`；先估价再确认；链接只收原帖里写着的；页头「基于 N 篇…之后新增 M 篇」随索引重算。没有能用的文本 AI 时按钮灰掉并说明可让 GPT 经 MCP 写。
- **MCP**：加 `index`（树 / 节点篇目 / 未归类）、`wiki`（列表 / 全文）、`guide`（方法全文），本机 stdio 与远程同一份。
- 文本 AI 取法（起草 / 建议 / wiki 共用 `indextree.text_ai()`）：问收藏正在用的文本 AI；它没有能用的 key 时退到归档摘要模型。
- **插件 / 设置**（rebase 到 2d904d4、设置分栏之后）：`index-ui.js` = onload 第五个挂载点——保存 `索引.md` 1.5 秒防抖重算（开库的 create 事件不算）、起草 / 用这版（先确认）/ 未归类建议弹窗（点「加入」才写）/ 生成 wiki（先估价、带真实进度）；设置 → 收藏与同步 →「目录分类（索引）」= 打开 索引.md · AI 起草 · 未归类建议 · 重新整理目录 + 索引文件路径，原「名称: 关键词」文本框退场（`catalogCats` 只在第一次生成 索引.md 时迁移用）。doctor 必需文件加 index-ui.js。
- 测试：pytest 全量 1346 过 / 2 跳过；node 80 个文件 79 过 / 0 挂 / 1 跳过（UI 层 12 过，跳过的是要真库数据的老 `ui_pages_qa.cjs`）。`test_catalog_live_c5.cjs` 的 warmSearch 计时断言在 main 上也偶发（8 次挂 1 次），和这批无关。验收记录 tests/acceptance/20261010-index-tree.md。
- 部署（10-10 14:00，main 1aca8b3）：插件拷 index-ui.js / main.js / styles.css（data.json 没碰）；刷新目录 616 篇，第一次生成 `索引.md`：10 个大类，和昨天比 599/601 篇归属一样（2 篇因别名多进一类），未归类 159 篇；后台 AI 起草（文本 AI 这次是自己的 key，没退到摘要模型）5 个大类 22 个节点、能归进 400/616，写在 `索引.草稿.md`，没动 `索引.md`。远程 MCP 重启后才有 index / wiki / guide：`remote restart` 停计划任务杀不到 hiddenrun 下面的 pwsh / python，新实例因端口占用退出、旧进程照跑——这次手动停了那两个进程再起任务（另开一项修）。

## 2026-10-10 作者报的四件：目录页回来滚不动 · 抓全部评论给真进度 · 笔记页顶部一行 · 设置页恢复分栏并按新手重写（分支 wt/1010-ui-tabs）

- **目录页回来滚不动**（连播 / 看完笔记回目录，往下滚反复被拉回顶部）：根因 = 笔记钉住时 `media-nav.js` 给预览容器挂的 scroll 监听（笔记顶被滚出上沿就往回滚）换页后不摘；Obsidian 同一标签页换文件复用这个容器，摘下的笔记 rect 全 0、容器顶 78px → 每次滚动都往回拉 78、触发下一次 scroll，一路拉到 0。修 = 笔记一不在容器里监听就摘掉自己（`ensureLockedInView` 也先判）。红线：`tests/ui/catalog_after_note_ui.cjs` 在 9db45ca 上红（3×300 滚轮后 0、记着的 1500 恢复成 0），当前绿（900 / 2400，停手不回拉）。
- **抓全部评论给真进度**：`comments <id> --progress` 一步一个事件（start / lock 号被谁占着 / read 开页读评论区、最多 25 分钟 / merge / media 下新评论图真计数 / render），最后一行照旧是结果；等号等满给一句人话。插件 `fetchAllComments` 带 `--progress --wait-lock-min 10`，笔记页评论区顶上一行 + 细条（note-actions `paintFetch`），底部状态栏「⟳ 抓全部评论 · 读评论区 1:05 / 下图 3/12」；和后台补评论分开。不开 `--progress` 的入口一字不变。
- **笔记页顶部**：插件那一行 =「← 目录　原文↗　机读版」一行很轻的字（← 目录在这一格打开目录页，目录页自己恢复滚动和筛选；去掉「·」和带框的「导出 ▾」）；导出挪进右上角 ⋮ 菜单「导出 ▸」子菜单（PDF / 压缩包）。
- **设置页恢复分栏 + 新手重写**（SETUP-CONTRACT 10-10 修订）：概览 / 收藏与同步 / AI / 连接其他 AI / 高级；每个设置一处、每栏最多一个主按钮、术语换人话（要留的旁边一句解释）、口令为主（令牌只在连接其他 AI 的高级折叠、界面没有 OAuth）、远程访问合到一栏、「还没有网址？」紧挨网址框、AI 一栏先说要不要 AI + 每个功能标价钱 + 去哪弄密钥（`pricing.json` providers 加 `key_url`）、评论两项合一、收藏放在哪只此一处、读不到的块「这一块暂时读不到，点重试」+ 详情、说明一行、「?」只讲规则、子选项跟父开关、开关存失败拨回。后端远程状态 / 断开的提示也改成人话。
- 合并前审查修正四条：设置保存后设置页手里的子对象不再变孤儿（10-09 起「开关改了其实没存上」）；连接其他 AI 读回状态时不冲掉正在打的网址 / 路径、「高级」折叠不重建；本机命令行点「填上它的地址和模型」先确认要花钱；关掉的标签页上的 scroll 监听清掉。
- 测试：pytest 全量；node 78 个文件（UI 层 11 过 / 1 跳过——跳过的是老 `ui_pages_qa.cjs`，要真库数据）。验收记录 tests/acceptance/20261010-ui-tabs.md。

## 2026-10-09 晚反馈批次：评论补齐 + 设置一页（状态 · 功能 · 连接 AI · 高级）+ 连接 AI + 选本机文件夹（分支 wt/1009-fill-setup）

- **评论补齐**（作者：评论楼层 N = 前 N 楼、每楼楼中楼全抓全，读不完后台自动续到补齐）：根因 = 10-08 以前入库的笔记没有 comment_load，续读排程只认 comment_load 里的缺口 → 永远排不上（真库 195 篇 / 5863 条）；夜跑每晚只续 2 篇、总共 3 次。改成按存下的评论现算缺口（设置楼数内）、并集合并（调小不删）、没多拿到不出新版本、图 / 视频引用旧文件；连着 3 次没进展才进问题面板（PERMANENT.COMMENTS_INCOMPLETE）。后台补跑 `comments --fill-pending --until-done`：单实例、每篇自己拿账号锁、篇间 60–180 秒、撞验证 / 掉登录只看内存状态等作者、夜跑时让路、别的任务在等号先让（FileLock「我在等」标记）；进度 `_archive/comments-fill-status.json`，插件状态栏 / 设置页显示；夜跑这一步去掉每晚 2 篇上限、40 分钟没补完转后台；楼数调大 / 同步完 / 打开 Obsidian 自动拉起。
- **设置一页**（作者 10-09 的裁决，SETUP-CONTRACT 顶部）：不再分页、不再分步向导；顶部「状态 · 功能（开关 + AI 原地填 + 一键装好 / 跑完）· 连接 AI」，其余一个「高级」；重复项删到只剩一处；零配置首次按轻量版自动跑一次。后端 `setup run`（装好 → 确认登录 → 同步 → 识图 / 概要 → 目录 → 索引 → 评论补齐转后台）。
- **连接 AI**：五个客户端可勾；Claude Code（`claude mcp add lwa -s user`）/ Claude Desktop（改 claude_desktop_config.json）一键写配置、写前备份、可撤销（`connect add|remove|status`）；claude.ai / ChatGPT 一屏给全；开放文件夹「从库内选…」（FuzzySuggestModal）+「选本机文件夹…」（Electron 拿不到时 `pick-folder` 弹系统对话框，tkinter 置顶 / PowerShell 兜底）。
- **卡片**：轻量版不标任何 AI 角标；接口好了的待补不再上卡片（撤掉 TRANSIENT.AI_PENDING）。插件「停止同步」记手动停止那条漏了 -m link_brain（仓库模式下报错）已补。
- 测试：pytest 全量过（test_ask_eval 在作者真库上的 3 条照旧另算）；node 74 个文件（UI 层 9 过 / 1 跳过）。验收记录 tests/acceptance/20261010-comments-settings.md。

## 2026-10-08 批次 D：界面丝滑度 + 新功能 + 夜跑 / 问题面板 bug（两次上线：21:10 → 932b9f7，23:24 → c464a57）

- **来源**：两轮只读审查（开源门槛 + 界面丝滑度，约 90 条，Owner 逐条批注）+ Owner 当天新提的功能 + 夜跑三个 bug。施工单、裁决与审查原文在作者本机工作区（不进仓）。
- **地基**：lb-page-lib 共享助手（mountHost / LB.say / confirm / showMenu / 手机只读 / 样式挂 head / 颜色变量）、插件 notify / confirm / showMenu / 状态栏、read.outcome；测试架改成复现真实宿主（Dataview 行内 overflow-x、实时预览 :hover overflow、摘离文档即失焦），并证明能抓到旧版的吸顶失效与重跑失焦。
- **目录**：页面挂 host（重跑不打断输入）、吸顶不留缝、按行瀑布流、点星 / 勾选不重排、乐观收藏、边打边搜、空状态三种、计数行拆开跳转、就地「已收藏」、回收站页重写；☆ 未收藏平时隐藏、和选中圈同款对齐（Owner 18:50）。
- **问收藏**：按轮缓存 DOM（保留 / × 不收起）、回答中换页再回来接着出字且追问排队不丢、流式排版、失败可重试、没配 AI 照样列相关收藏、TOC、手机只读。
- **笔记页**：默认钉住且批注框紧贴图片（不缩图）、单栏 / 实时预览重跑不再把半截批注定稿、图片 / 视频预写尺寸、评论缺口说人话 + 现在抓、标签可点回目录、划重点右键、问这篇、视频循环 / 连播入口。
- **设置 / 全局**：「跟随文本 AI」与无 Key 别家条目回落、长任务结束说人话（各命令 JSON 补 ok/code/message）、测试结果留在页上、状态栏、用词统一、命令面板补入口。
- **新功能**：restore（快照 + 可撤销 + 改坏检测；夜里自愈默认关 LINK_BRAIN_AUTO_RESTORE）、图片右键（存原图 / 复制 / 在文件夹中显示）、导出 PDF（系统 Edge / Chrome 无头打印，找不到退网页版）/ 单篇压缩包、playlist + 按标签连播。
- **夜跑 / 问题面板**：已放弃可隐藏 / 恢复；识图复读误判从根上修；附件补查拆游客段（不碰号）/ 收尾段（用号 ≤5）、原帖打不开终态、本地对账、下载跨夜退避、状态文件与真实状态句；撞验证当场通知（不做冷却）；验证窗口打开出事页、没见到验证不自动解除、Owner 亲手「没看到验证，恢复」；读取组件 d7（出事落证据、看不见的验证组件只停本次不熔断、页签点不动 / 列表卡住即停）。
- **本机碰号闸**（22:25 事故后加）：~/.link-brain/account-guard.json 列 allowed_roots 时，只有正式程序目录里的代码能联系读取服务，开发副本 / 一次性脚本一律 DEV_COPY_BLOCKED。
- 测试：pytest 1244 过 / 1 跳过；node 71 过 / 0 挂 / 1 跳过（UI 层 9 过）。真 Obsidian 里只能作者验的列在各验收记录 tests/acceptance/20261008-*.md 的「待作者」节。已知不稳：test_catalog_live_c5.cjs 在全量高负载下偶发超时（单跑稳定过）。
## 2026-10-08 批次 C：回答组织 + 放图 + 目录页收藏 + 导出提示（分支 wt/r03b-ui-prompt）

- **回答组织**（Owner 1008，煮蛋案例「信息全但啰嗦没重点」）：`ask.FORMAT_RULES` 进作答提示词——按问题类型选结构（配方 / 流程：一句结论 → 有序步骤（用量 / 时间 / 温度）→ 要点与避坑 ≤5 条、评论区并入；知识 / 学术：结论先行 → 分点论据 → 对比用表；清单：每项一行；简答：2–4 句）；只有一条来源时引用编号只在小节标题末标一次；不再要求「原文摘录」节（来源窗格有原文），原话内嵌 ≤2 处；原文没披露的只在用户问到时一句说明，不单开「缺口」节。旧尾注「附 1–3 段原文摘录、逐段标[来源N]」已撤。
- **放图**：送给模型的片段标签带身份（`[ocr 图2、图3]` / `[comments c5]`）；模型在步骤或论点下写占位 `[看图：来源N 图M]`（≤3 处），`ask.embed_images` 换成 `![[<vault 内原图路径>|360]]`，只认该来源 vision.json 里真有的图，对不上的占位删掉（模型输出不可信）。
- **目录页收藏**（作者：没法在目录页收藏，非得进正文）：卡片 ★ 常显（淡，悬停 / 已收藏实）；右键菜单「收藏 / 取消收藏」（多选态「收藏选中的 N 篇」）；多选栏「收藏选中」；都走插件 `starNote`，和笔记页同一后端。
- **导出后退不出多选**（作者）：多选栏粘在顶部（滚到下面也能点「退出多选」）并写一句「按 Esc 退出多选」；导出完成的提示末尾也带「按 Esc 退出多选」。
- 未动：原文链接要重登（小红书网页端对未登录浏览器的登录墙，链接本身没变，见卡）；手写识别待 Owner 给例子。

## 2026-10-08 批次 B：agent.md 精简（分支 wt/r04-agentmd）

- **机读版去噪**（作者反馈「乱七八糟的信息太多，AI 读起来累」）：拼法仍在 `render.render_agent_md`，清洗 / 去重 / 限额拆到新模块 `link_brain/agentmd.py`。空节省略不写「（未生成）」；「数据点」「元信息」两节并成标题下一行；外链同 URL 只写一次、没链接的 hint 不写；和概要重复的要点不写。
- **图片**：原图目录节开头写一次，只有识别没把握的图单独给路径；OCR 去二进制装饰串 / 乱码行 / 水印（≥50% 的图都有的短行，开头写一次）；识图描述去掉和 OCR 重复的部分、相似的写「同图N」、≤60 字；每图 ≤150 字、全节 ≤3000 字。图号与资产对应不变。
- **评论**：去水话和小模型标的广告噪音，作者回复 / 值得看 / 带图片文字优先，评论图片只留有文字的；上限 30 条 / 3000 字，末尾计数「另有 N 条评论略去」；楼号用原编号不让号（问答证据身份 R2 不受影响）。
- **视频**：`screentext.extract` 出 v2（帧内保留 OCR 行、每行和全部已留下的行比、去乱码）；机读版画面文字和文字稿交叉去重、≤1500 字；文字稿合并口吃重复、>3000 字分段。旧的 v1 画面文字（一帧一行）渲染时按空格拆块去重，不用重抽。
- 全文软上限约 1 万字，超出依次压评论 → 图片 → 画面文字，正文 / 概要 / 文字稿不动。真库 6 篇只读对照：梗图帖 27.8k → 6.3k，视频帖评论 / 画面文字占比明显下降；长口播帖（17k 字文字稿）基本不变。
- 测试：新 `tests/test_agentmd_1008.py`；`test_llm.py` / `test_render.py` 里断言「（未生成）」、逐图「细节以原图为准」、hint 外链、广告噪音标记的四处改成新行为。**未部署**：存量机读版要等重渲染（`render --all --no-vision`）才换新格式。

## 2026-10-08 批次：AI 接口报错归并 + 轻量版门禁 + 评论缺口如实标与续读（分支 wt/r03-errors-comments）

- **AI 接口故障一个原因一条**（Owner 1008）：`link_brain/ai_health.py`——key 无效 / 欠费 / 断网 / 限流 / 服务挂这类接口侧故障不再按篇登记，归并到 `ai.summary / ai.vision / ai.refine / ai.embed` 一条步骤级问题，原因写全：哪个接口（提供方 + 模型）、key 从哪来（设置 / 密钥文件名 / 环境变量，带尾号 4 位）、HTTP、是 key 坏了还是欠费还是断网、怎么办、影响几篇、补齐约多少 token ≈ 多少钱（按库里实际平均量 × `pricing.json`）。受影响篇记在 `_archive/ai-health.json`，不记这篇失败次数（enrich 子进程退出 4 = 接口侧），同批连着 2 篇撞接口即收手；接口再成功一次这条自动消。换好 key 后这条有「现在修」= 补跑。`problems list` 顺手把老记录里按篇登的几百条折成一条（幂等）。`providers.resolve` 出参多 `keySource`。
- **轻量版门禁**：`setup.selected` 没勾 `ai_text` → 文本 / 概要 / 向量索引按「未开启」处理（`extracted.json` 记 skipped，灰色），没勾 `ai_vision` → 识图不跑；只在插件启动把「已配好 key 的 AI 组件」对齐进 `selected`、置 `setup.aiSynced` 之后生效（`main.js syncSetupSelectionWithAI`），所以升级当晚不会把在用的 AI 关掉；之后以「开始」页的选择为准。
- **评论缺口**：`capture.comment_load`（判停原因 / 读到几楼 / 展开几楼 / 每楼缺多少，只留 `missing>0`，老组件没有则 None）；可见页评论区顶上一行「评论读到 N 楼，楼中楼还缺 M 条（原因，下次同步接着读）」、每楼「还有 N 条回复没拿到（原因）」替代以前假的「展开 N 条回复」；机读版同标；同步记录新一项 `comments`（「评论 ❌」带续读命令）。**续读** `comments <item_id> --fill`：只展开缺口楼（读取组件新参数 `expand_floors`，预算 540 秒），与上一版合并写新 RAW 版本；`comments --fill-pending --limit N --budget-min M` 进夜跑（附件补查之后、enrich 之前，每晚 2 篇），同一篇间隔 ≥ 20 小时、最多 3 次，之后页面写明不再读。
- **读取组件 r03**（`reader/link-brain-reader.patch` 重导，`~/.xiaohongshu-mcp/src` 分支 `r03-comments`）：没按钮且已加载 ≥ 显示数的楼算展开到底（修「陈旧 hasMore=true 被当缺口、floors_expanded 恒 0」）；`expand_floors` / `floors_not_found`；滚到底仍找不到的 id 只进 `floors_not_found` 不算 partial（续读不会死循环）。
- 新 exe `~/.xiaohongshu-mcp/link-brain-reader-new.exe`（sha256 1794c036…b26f6d4）：部署时停 18061 覆盖旧 exe（旧的留 .bak-1008），Python 下次用时自动拉起。
- 遗留照旧：三个基线就坏的页面测试；RELEASE-BAR P13「四个工具」应为六个；R3 重排；9 例真机重跑。

## 2026-10-04 批次：R0–R2 上线 + R1 召回统一 + 界面两批 + 读取组件 F1 / 评论逐楼展开 + 当场自愈

- **检索**：R0 评测双口径、R2 证据身份 / 会话约束 / 单篇深读、R1 宽召回核心（候选不截断、四入口统一、CJK 子词回退、意图分类搭扩词调用）都在 main。真库评测（留出集不调参）：来源池覆盖 0.947 → 1.000，recall@20 0.881 → 0.902；31 题 recall@20 0.878、池 0.986。**未达标**：多词泛问里长尾金标能进池但进不了主要依据（靠 R3 重排）；多篇问题里单篇证据仍只有几百字（「专家版 / 不限字数」是 Owner 的心愿，未动工）。R 批收尾门槛「9 例 Obsidian 真机重跑」仍欠。
- **夜跑三个病根**：①设置页存成新格式后 data.json 没有 embedAI，向量索引丢 key、语义层静默停——embedAI 缺省时借用已配的千问兼容接口；②没人声 / 没音轨的视频一律读画面字幕，读到字就不算问题；③「旧设置已换算」提示在设置存新格式后自动撤。
- **读取组件**（`reader/link-brain-reader.patch` 已按最新源码重新导出）：读收藏判底看 `hasMore`、四级滚法、`partial` 如实报，滚动预算 420 秒（真号实测 1120 条用满 300 秒还差 40 条后放宽）；评论逐楼展开到底、预算轮转（真号实测超长评论区一次请求约 110 次点击、约 550 条回复，前 10 楼每楼至少 61 条或展开完）。Python：`sync-favorites` 读到一截退出 3、当晚不重读、基准只认读全的那次；客户端超时 780 秒。
- **当场自愈**：`link_brain/repair.py`（每个非风控故障码一个修复动作）+ `problems repair`（面板「现在修 / 全部修一遍」、夜跑收尾自愈轮，不重读收藏列表、不过 06:50）；`docs/ERRORS.md` 报错台账。风控 / 登录 / key 类只留人工入口。
- **界面两批**（Owner 10-04 点名）：问收藏页（灰框隐形、内滚动条隐藏、追问绑定当前来源、来源多选 / 命中 / 保留、清空=新对话 + 按天历史 + 隐私模式、已保存只显标题、「我保存的」进召回、不写「作者说」）；笔记正文（视频控件悬停才出、标签无框、滚动条隐藏、不显示属地、「← 目录」）；目录页（悬停选中、右键立即导出、选集给 MCP `lb_selections` / `lb_selection` 与远程 `selections` / `read_selection`、导入时间筛选排序、回顶、Ctrl+F、去掉「没人说话 / 没有音轨」卡片标）。全部只在仿 Obsidian 截图架里看过，真 Obsidian 待作者看。
- 遗留：`ui_pages_qa` / `catalog_ui_smoke` / `evidence_ui` 三个页面测试基线就跑不过；RELEASE-BAR P13「只读四个工具」现为六个；Python 还没认 `comment_load.replies_partial`（评论缺口没进同步记录）——**10-08 已做**，见上。
## 2026-10-03 第 9 批：同步记录 + 灵活定时 + 瀑布流列数 + 目录页入口（分支 batch9-synclog）

- **同步记录**（替换「本周同步情况」窗口；`report week` CLI 保留）：`link_brain/synclog.py` → `vault/_archive/sync-log.jsonl`，一次同步一行（开始 / 结束 / 触发来源 手动·夜跑·定时·命令行·重试 / 新收几篇 / 正文·附件·视频·识图·概要 各成功失败数 / 每篇标题·笔记·失败原因 / 步骤级报错 / 夜跑退出码），storage 锁 `sync-log` 里读改写、只留最近 200 行、每行最多 200 条标题。记录点就在各步骤完成处（`favorites.sync_favorites` 新收 / 抓不到 / 号出事、`attachments._report_downloads` 下到 / 没下好、`pdftext` 转文字成败、`enrich.enrich_one` 补前缺的识图 / 概要补没补上、`videos._report` 转写、`vision --upgrade` 补跑），进程内先攒、`cli.main` 每个命令结束 `finish_command` 并进去——不重扫全库。同一次同步靠 `LINK_BRAIN_SYNC_RUN` 串起来：包内夜跑开一行、每步子进程带编号、收尾记退出码；插件「立即同步」带 `LINK_BRAIN_SYNC_TRIGGER=manual`，命令结束就收尾；仓外夜跑脚本不改也能记：`sync-favorites` 开一行（自动），后面不带编号的步骤并进「8 小时内没收尾的自动行」，`attachments --audit`（最后一步）或下一次开始给它收尾。CLI `synclog list|begin|end|record|retry`。
- 窗口（`report-ui.js`，目录页「N 篇 · 更新」那行点开，插件 `openSyncLog()`，旧名 `openWeekReport` 留作别名）：顶部「立即同步」「改定时」；第一排「一共 N 篇收藏，已入库 M 篇，预计还要 D 天同步完」（第 7 批 `setup backfill`，积压清零不显示）；每次一行「10/03 04:00 夜跑 · 新收 3 · 正文 3 ✅ 附件 2 ✅ 1 ❌」，⬇️ 展开看标题（点了同窗格打开）。有报错的默认展开：原因 +「重试」（`synclog retry --run`：只重跑失败的那几篇 / 那一步——附件 `attachments <id>`、转文字 `pdf2md <id>`、视频 `videos <id> --transcribe`、识图 / 概要 `enrich --item`、抓不到的 `ingest <url>`、离线步骤原命令；收藏同步 / 附件补下这类碰号的步骤级报错不在这里重跑，提示去「立即同步」；结果并回同一行、如实提示几项成了几项没好）；没报错的收起只一行。没后端（手机）直接读 jsonl。
- **灵活定时**：`sync_schedule` 加规则（一次性 / 每周几多选 + 时刻 / 每天一天几次 / 每 1–6 小时 = 每日触发器 + 1 天内重复间隔），`sync-schedule --rules JSON`。我们写的触发器打标 `Id=LWA-n`，读写只动打了标的（一个都没打标时按第 5 批规则认那个旧的每日 / 每周），其余原样保留；写前核对触发器个数和我们那几个的类型；每个新触发器都过 LOCAL_FIX 写本机钟点。`get_schedule` 多给 `rules / mine / summary`（「每周一 08:00 · 每 4 小时一次 · 下次 10/06 08:00」）。旧的 `--set daily/weekly` 改走规则。插件 `setSyncRules`（没任务先 `--install` 再写规则）。组件 `schedule-ui.js`：设置页「定时…」弹窗和「开始」页 ④ 共用；每几小时那条下面写一句风控提醒（不拦）。单测全是假 PowerShell 输出；生成的写脚本过了 PowerShell 语法解析、触发器在内存里建过一遍核对 Id / 重复间隔 / 本地钟点，读脚本在本机真任务上只读跑过；**没在真计划任务上写过**。
- **瀑布流列数**：目录页 / 星标页 Ctrl + 加减号、Ctrl + 滚轮（往上 / 加号 = 卡片变大），2–6 列；键盘只在这一页是当前视图或鼠标在页上时拦（capture 阶段 preventDefault，挡住 Obsidian 整窗缩放），滚轮监听只挂在本页；只改 grid 上的 CSS 变量，卡片不重建；记在插件设置 `catalogColumns`（0 = 按宽度自动）。
- **目录页入口（作者 10-03 拍板）**：「+」= 导入网址 / 立即同步收藏 / 账号登录 / 换号；「…」= 改标题（`catalogTitle`）/ 每行几列（同一个 `catalogColumns`）/ 管理分类 / 回收站 / 导出资料 / 设置 / 刷新目录（小字「重新整理分类」）；「模型与提示词」并进「设置」。改完发 `link-brain:catalog-prefs`，开着的页就地换。搜索卡片：低置信度命中（同义词 / 拼音 / 错字 / 漏字，以后的 semantic 等非 exact 的 kind；结果自带 `match.snippet` / `hit.snippet` 就用它）标题下浅色一行检索到的那段，原词命中只留标题。
- 测试：`tests/test_synclog.py`、`tests/test_sync_schedule.py` 加 6 例、`tests/test_batch9_synclog_ui.cjs`；pytest 862 过；`npm test` 23 过 0 败 4 跳。没在 Obsidian 里点过（待作者：一步）。

## 2026-10-03 第 10 批：问收藏「宁广勿漏」——多路召回 + 扩词默认开 + 批注进检索 + 来源分层可删（分支 batch10-recall）

- **不再丢候选**：`_select_sources` 去掉 `min(count, 5)`；「挑选材料」只排序（挑中的排前，没挑中的照样送 / 照样列），挑空也不再直接答「候选收藏中没有符合」，改为提示作答模型逐条核对。送进作答模型的篇数 `ask.primary_count` = 按字数预算（每篇约 700 字，默认 8000 字 → 11 篇；最少 topK、最多 20）。
- **多路召回**（`ask.recall`，生产和 `tests/tools/ask_eval.py` 共用）：原词 BM25 ∪ 语义（`semantic.query_hits` 改为按篇聚合：每篇取最像那块的分，前 40 篇，相对下限「中位数 + 0.2 ×（第一名 − 中位数）」；以前只看前 80 块）∪ 小模型扩出的每个词一路（BM25 前 30，同属一组取最好名次不累加）∪ 原问题 + 扩词的语义一路；加权 RRF（`retrieval.fuse`，扩词路权重 0.15，真库扫过 0.15–0.5 定的）。候选池 `ask.candidate_pool`：各路前几名保底（词法 40 / 语义 40 / 每个扩词 20），融合顺序补满到 80，**全部回给页面**。
- **扩词默认开**（设置键改名 `retrieval.queryExpand`，默认 true；旧 `expandTerms` 不再读——作者 data.json 里那个 false 是 09-16 走命令行模型慢 15 秒时关的）。作者 10-03 定：不做手工实体别名表，常识交给模型。每问一次文本 AI 接口（设置里的 textAI 本身，不随问答页下拉换成命令行模型；不是 http 就用归档摘要模型；都没有 = 不扩），`noThinking`（千问关 `enable_thinking`，DeepSeek 关 thinking），和这一问的 embedding 并行，最多等 6 秒（超时先答，后台结果照样进缓存）。缓存 `_archive/query-expand-cache.json`（模型 + 问题 → 词，500 条）。扩出的词去掉原词 / 同义词 / 库里没有的 / 全库四成以上都有的。`search-aliases.json` 不动。
- **批注进检索**：`catalog-data.items[].search_fields.notes`（`note.annotation_text`：没删的、非空的批注，一条一行）；词法权重同标签（10）；语义单独成块（≥2 字就成块，改批注只重算那一块）；问收藏按各篇 notes.json 的修改时间现读（`ask._with_live_notes`），不等目录重建；目录页要等下一次 `catalog`。
- **英文按词边界**（`retrieval.has / count / find` ↔ `catalog-search.js termRegex / hasTerm / termIndex`）：字母数字开头的词前面不能紧挨字母数字；4 字母以下的纯字母数字词后面也不能紧挨字母（允许 s / es），长词按词首。`cafeine` 不再命中 `ai`，`dream` 仍命中 `dreaming / dreams`。中文照旧。只在图片文字里中的一两个字母的英文词（超市小票上的「AI I」）算低置信度（`kind: ocrbits`），进「可能相关」——真库目录搜「ai 做梦」那篇超市半价帖从精确结果挪到可能相关（精确 20 → 16 篇）。
- **目录搜索**：保持关键词精确筛选（不接扩词 / 语义：每敲一次回车调模型太重，作者要的「搜广」交给问收藏），结果顶部一行「按关键词筛选。想把同义词、相关内容也找出来 → 去问收藏搜「…」」，点了带着这个词去问收藏（`catalog-view.js` 只加了这 2 行）。`rankItems` 每条多 `row.hit`（懒算）：`{kind: exact|alias|ocrbits|typo|pinyin|gap, confidence: high|low, crossLanguage, term, variant, snippet: {field, label, text, marks}}`，低置信度 = 错字 / 拼音 / 漏字 / 图片里的零散字母 / 换语种的同义词，给另一路做卡片标题下的浅色小字。
- **问收藏页来源**（`chat-view.js`）：「主要依据 · N」（送进模型的，带 [来源N]）+「其他相关 · M」（候选池其余，默认收起）；每条 ×（记在这一轮的 `removed`，随会话存）；删过之后「按剩下的 N 条重新回答」（`answerArchive({sourceIds})` → worker `source_ids` → `ask.answer(source_ids=…)`：只用留下的来源，主要依据在前、其他相关按原顺序补到预算篇数，不重新检索、不挑材料、不撞 / 不记答案缓存）和「恢复删掉的」。结果多 `related`、`expansion`，`sources[].tier`。
- 评测（真库只读，题目在 workdesk 本地）：31 题（第 8 批 22 题 + 作者的失败例 9 题）recall@8 0.825 → 0.878、recall@20 0.668 → 0.894、候选池覆盖 0.633 → 0.972（改前页面最多 8 篇、挑选时 5 篇）；失败例那 9 题候选池覆盖 1.0。语义层不可用时 0.781 / 0.887。合成回归：`tests/test_recall_b10.py`（18 例）、`tests/test_ask_sources_b10.cjs`、搜索回归集加 cafeine / 批注两条；`tests/test_ask_eval.py` 挑选语义改了 2 例。pytest 858 过；`npm test` 23 过 0 败 4 跳。
- 部署：ff 进 main → 拷插件 → `python -m link_brain catalog`（目录带上批注、页面脚本换新）→ `python -m link_brain embed`（只补批注 3 块，1 次接口调用）→ 重载插件。没在 Obsidian 里点过（待作者：一步）。

## 2026-10-03 第 7 批（后端）：「开始」页向导 `setup plan / check / install / estimate / backfill`（分支 batch7-setup）

- 新包 `link_brain/setup/`（契约 `docs/SETUP-CONTRACT.md`），`python -m link_brain setup <子命令>`，输出 §1 形状、退出码 0 成功 · 1 失败 · 5 只能手动（Dataview / 填 key / 发布地址没配 / 别人装的 CapsWriter 缺模型）。
- **plan**：9 项功能（core / reader / dataview / ocr / asr / capslock / ai_text / ai_vision / remote）+ 三个预设，每项带 `disk_mb / ram_mb / basis`。装了的现量（目录和 Python 包按文件逐个 stat、跟着目录联接走；CapsWriter 服务端 / 客户端在跑就读它们的峰值工作集，Windows ctypes 只读查询），没装的按官方包 / 模型解压大小；量不到的用 `components.RAM_MEASURED`（10-03 开发机实测：后端进程 151 MB；PP-OCRv6 识别峰值 medium 672 / small 397 MB，在临时进程里真加载认一张 1080×1440 图量的；CapsWriter 客户端 143 MB；服务端 Qwen3-ASR-1.7B 三个进程峰值之和 2187 MB）。读收藏时开的浏览器没实测（开发中不许起读取服务），按 300 MB 估并写明。
- **check**：只读。status 多一个 `needs_key`（ai_text / ai_vision 没配 key：不算没装好，`all_ready` 不被它拖住，前端放到 ⑤）。`ok` = 没有 failed；`all_ready` = 除 needs_key 外全 ready。
- **install**：stdout 一行一个 `{"type":"progress",…}`，最后一行 `{"type":"result",…,"status","check"}`（装完自己再 check）。core / ocr 缺包用当前 Python 的 pip 补（没有 pip 如实说用 `uv tool install --reinstall`）；ocr 缺 PP-OCRv6 medium 模型时按 rapidocr 自带清单（default_models.yaml 的官方地址 + sha256）下到 `~/.link-brain/models/rapidocr` 并写 `ocr.modelDir`，加载模型认一张测试图自检；reader 调现有 `reader install`（发布地址空 = 手动）；dataview / ai_* / remote 只报怎么手动做。
- **CapsWriter 一键安装**（`setup/capswriter.py`）：官方 v2.6 `CapsWriter-Offline-20260914.zip` + 模型 `Qwen3-ASR-1.7B-q4_k.zip`（可 `--asr-model sensevoice`），地址 / 大小 / sha256 取 GitHub Releases API 的 asset digest（10-03 核对，许可 MIT）。下载到 `~/.link-brain/downloads/`（`.part` 续传，HTTP Range）→ 校验 → 解到 `capswriter.staging-<pid>` → 只改这份新解出来的 `config_server.py`（`addr` 改成 127.0.0.1，上游默认 0.0.0.0 会对局域网开放；选模型）→ 写安装记录 → 整目录一次改名成 `~/.link-brain/capswriter`（中途断掉不会留半截）→ 删下载包 → 写插件设置（`asrAI` 地址端口、`voice.capsWriterDir`；同时在 result 里带 `settings_patch`，插件开着时请它自己 merge 保存，免得被内存里的旧设置盖掉）→ 经 `procs.spawn_detached` 拉起服务端 → 随包 3 秒样例真识别一次。**已装的不管谁装的都不重装、不改文件和设置**：服务端在跑 = ready；没在跑只拉起来自检（别人装的先试计划任务「CapsWriter Server」，和插件同规则）；别人装的缺模型 = 手动。包里中文文件名是 GBK，解压时还原；装前核磁盘空间（新码 `PERMANENT.DISK_FULL`，只出现在命令结果里）。在作者本机只读跑过：detect 认出正在跑的那份，install asr / capslock 都是「没动它」；自检函数对本机服务端真识别出「你好，这是语音识别测试。」。**没在真机上走过一次完整下载安装**（1.5 GB，待作者：一步——找台没装过的 Windows 点一次）。
- **estimate**：价格表 `link_brain/pricing.json`（DeepSeek / 通义千问 / OpenAI / Gemini / OpenAI 转写 / 阿里 Paraformer、Fun-ASR，官方页 10-03 核对，查不到的 whisper-1 记 null；美元按 9-29 人民币中间价 6.7411 换；`~/.link-brain/pricing.json` 可覆盖）。量取自收藏库：概要用 extracted.json 记的 token、识图用 vision.json 每张真调过模型的 tokens、视频用 duration_sec；设置里配的模型在表里就按它算，否则按推荐。作者库（361 篇）算出每 100 篇：概要 qwen3.7-flash ¥0.08（DeepSeek ¥0.75）、识图 qwen3.8-flash ¥0.82、视频转写（用 API 时）¥0.47，问答一次 DeepSeek 约 ¥0.02。
- **backfill**：总数 = sync-status 的 last_favorites，已入库 = favorited_by 不空的篇数，还剩 = 上次同步的 deferred → 退到总数 − 已入库，预计天数 = 还剩 ÷ 每天上限向上取整（0 = 不限 → 1 晚）。
- 另：doctor 必需文件加 `setup-ui.js`（前端 aa62bcc）；pyproject 的 package-data 加 `pricing.json`。测试 `tests/test_setup.py` 26 例（本地假发布包 + 支持 Range 的小 HTTP 服务，不联网）；pytest 822 过。

## 2026-10-03 热修（分支 hotfix-scroll）：目录页 / 问收藏页滚轮偶尔滚不动 + 点来源后问收藏回首行

- 滚不动根因：图片导航（`media-nav.js` 与旧插件 `link-brain-native-media-nav` 同一段）每篇笔记往 `.markdown-preview-view` 挂一个滚轮监听、闭包攥着那篇笔记、到卸载才摘；Obsidian 同一标签页换文件复用这个容器，看过「钉住媒体」的笔记后再回目录页 / 问收藏页，旧监听把滚轮转给已脱离页面的 `.lb-scroll` 并 preventDefault。现在每个预览容器只挂一个监听（新旧两份共用挂点 `__lbMediaWheel`，后来的替换先前的），事件来时才现找容器里此刻钉住的笔记 / 光标下的图片，找不到不拦并清掉残留 `lb-pane-locked`；点图大图加 `defaultPrevented` 判断，两份同开不弹两层。旧插件 manifest 0.0.2。
- 回首行根因：问收藏的对话区是页内滚动容器 `.lbchat-body`，浏览器摘下再挂上元素会把 scrollTop 归零——第一次点「查看」/引用编号时 Obsidian 拆分标签页把本页 DOM 挪进新分栏；Dataview 重跑 `reuseDom` 也是摘下再挂回。现在 chat-view 记 `lastTop`（只记用户滚动），没有用户输入的「归零」不记、滚回原处（在底部跟随的回到底部）；打开来源后、layout-change、重跑挂回、尺寸变化时各确认一次。页头 / 输入框上滚滚轮也滚对话区。
- `lb-page-lib.restoreScroll` 加固：整页任何地方按键、触摸都算用户动了；同一容器新一次恢复先停掉上一次；结束摘监听。
- 测试：`tests/test_scroll_hotfix.cjs`（假 DOM 复现两处，修前失败）；`npm test` 21 过 0 败 4 跳；pytest 796 过；`test_annot_side.cjs` 照过。没在 Obsidian 里点过（待作者：一步）。

## 2026-10-03 问收藏漏查 / 不准复盘（分支 batch8-search）

- 复盘作者的真实提问（10-03 一次会话里连着换话题的 5 问 + 答案缓存和 09-18 验收里的提问，共 14 题 + 8 道工程补题；原题和结果只在本地报告里），逐题只跑检索看漏在哪一环（`tests/tools/ask_eval.py`，读真库只读，不调生成模型）。**主因是追问判断**：`_answer_qa` 以前「问题短于 18 字 + 有对话历史 = 追问」，把候选按上一问的结果重排；作者换话题的短问题全被拖成上一问的东西（换了地方问吃的，前 8 还是上一问那个地方的；换成问某部小说，前 40 条候选全是吃的 → 挑材料挑空 → 答「候选收藏中没有符合」）。单独问时词法和语义其实都排在前 5。次因：跨词的虚字 2-gram（「的减」「宜的」「手的」）让 50 万字的超长附件到处混进前 8。向量层（semantic.db 6695 chunk 全覆盖）本身没问题，**不用重建向量**。
- 改法（`ask.py`）：候选排序抽成 `qa_matches(question, items, terms, sem, history)`（生产和评测共用）——这一问去掉指代词（第二个 / 详细 / 展开…）后还有话题词，且话题词是「标题 / 标签 / 分类里常见」的（`retrieval.term_stats`：小说 CP 名、地名这类大多在标题标签里；属性词如调料 2/24、步骤 0/50 不算）或问题不短 → 新话题，只按这一问检索、上文不掺进来（证据开窗也不再带上文的词）；「那 X 的呢 / 换成 X」这类换主语的省略式追问 → 上一问 + 这一问一起检索、先满足这一问的话题词；没话题（「第二个详细说说」）或只有属性词（「需要哪些调料？」）→ 追问，上一问的结果排前（主语取最近一个自己带话题的提问，不再把所有历史提问拼在一起）。`query_terms` 去掉含虚字的 2-gram 片段和单个虚字，「好吧 / 几个 / 一些」进停用词。挑材料兜底：小模型一篇没挑、但前 topK 里有标题/标签/分类/概要把这一问每个话题词都占了的篇 → 交给作答模型核对（结果带 `selection_kept`），库里真没有（话题词只在评论正文里）照旧答没有。
- 全文覆盖核对：词法 = 标题 / 标签 / 分类 / 概要 / 作者 + 正文 / 评论区（含楼中楼）/ 图片（本地 OCR + 识图，精细识图成功时替代第一层）/ 视频转写（含画面文字）/ 附件转出的 Markdown 全文；语义 chunk = 标题+标签+概要一块 + 正文 / 评论 / 图片 / 转写 / 附件（不含分类和作者，影响可忽略）。两边都没有的：作者自己在笔记里的批注（notes.json，目前 3 条）和留言。
- 评测：真实 22 题 recall@8 0.712 → 0.839（连问那 5 题 0.457 → 0.893），词法-only 0.764；查询向量缓存后复跑 0 次 embedding。合成回归 `tests/test_ask_eval.py` + `tests/fixtures/ask_eval_synthetic.json`（14 例；旧逻辑 0.633、新 0.967）。BENCH.md 有复跑命令。

## 2026-10-03 10-03 小改（第 6 批）：目录页「本周同步情况」+ 机读版外链拆开（分支 batch6-tweaks）

- 目录页标题区：删掉第 4 批加的「上次同步 · 本次新收 · 还剩」那行（`.lbc-syncinfo`）；「N 篇 · 更新 …」那行可点（灰字不变、悬停下划线、提示「看本周同步情况」），点了 `LB.ensure('openWeekReport')`。问题入口照留。
- 「本周同步情况」窗口（新文件 `report-ui.js`，main.js 两行接入，doctor 必需文件已加）：最近 7 天按天一块——新收几篇；正文 / 机读版生成几篇；附件该有的下好几个、还缺几个、PDF/Word 转文字几个；识图 / 概要还差几篇；那天夜跑一句话（有问题带「看问题」→ 问题列表）；还没完成的列标题，点了同一窗格打开笔记（没正文的不给链接）。底部合计 + 「还剩 N 篇收藏逐晚处理」。
- 后端 `python -m link_brain report week [--days 7]`（`link_brain/report.py`）：只读本地（index.db 只读打开，没有就扫 meta.json），不联网。「那天新收」按 meta.json 的 `first_archived_at`（本机时区日历日）；附件「该有」= 有文件编号或已下到的，只是正文提到附件的线索不算；识图 / 概要差不差用 `enrich.needs`（夜跑补处理同一判断）。夜跑走完没有：有包内夜跑日志（`~/.link-brain/nightly.log`）按开始 / 结束标记判；没有（作者本机还在用仓外脚本）不判走没走完，只列那天登记的问题（problems.jsonl，设置换算 / 问收藏 / 远程阅读不算）+ sync-status.json 说得上的那天。
- 机读版（agent.md）「外链」里小模型建议的链接：以前 `- https://x.com（小模型建议：…）` URL 和全角括号粘在一起被 Obsidian 认成一整条链接；现在 `- [x.com](https://x.com) — 小模型建议：…`，URL 先按 `URL_RE`（到空白 / 全角括号 / 中文为止）切干净再去句末半角标点（`render.suggested_link_url / link_label`）。旧笔记要重渲染才更新：`python -m link_brain render --all`（agent.md 全由程序生成，没有手改内容；可见笔记照旧走保护手写的合并逻辑）。
- 远程阅读能看原图（GPT 实测：只回文本时「看得到图片路径 ≠ 看得到图片」，OCR 有小错）：新工具 `read_asset(path)` 回 MCP 图片块 + 一段说明（路径 / 宽高 / 字节）；`read` 读收藏对象里的文本（agent.md / 附件全文 / notes.json / 可见笔记）时带 `images: [{n, path, width, height, role}]`（取当前版本 manifest.json，缺了退回 vision.json，只列读得到的），`include_images=true` 顺带附前 N 张（默认 4、上限 8、一次总 12 MB）。图片白名单另走 `policy.asset_rule`：只开 `_archive/xiaohongshu/<id>/raw/vNNNN/assets/*.{webp,jpg,jpeg,png,gif}`（扩展名小写），规范形 / 文件系统两道照旧；用户开放文件夹里的图默认不开（`USER_FOLDER_IMAGES`，待主审定）；Pillow 打开核实是真图，超 4 MB 或长边 > 2048 等比缩到长边 2048 转 JPEG。read_asset 每次计一次每令牌限速，read 附图第二张起每张再计一次（超了不附、标 RATE_LIMITED）。工具描述写明「OCR / 识图文字只用来找，原图用来判」。测试 `tests/test_remote_images.py` 14 例。
- 测试：`tests/test_report_week.py`、`tests/test_render.py` 加 3 例、`tests/test_batch6_report_ui.cjs`；`test_batch4_ui.cjs` 的同步概况断言改成「那行没了」。pytest 781 过；`npm test` 19 过 0 败 4 跳。没在 Obsidian 里点过（待作者：一步）。

## 2026-10-03 第 5 批（B2 插件侧接线）：后端命令 + LINK_BRAIN_VAULT / 首次引导 / 定时接包内夜跑 / 媒体导航并入 / Dataview 必装（分支 batch5-delivery）

- 后端入口：插件所有 Python 调用（spawnPy / runPy / 问答 worker）走 `pyChild` 一处，每次都带 `LINK_BRAIN_VAULT=<收藏库真路径>`。收藏库上一级或插件目录上两级是 LWA 仓库（有 `link_brain/__init__.py`）= 仓库模式，照旧 `python -m link_brain`、cwd 仓根（作者本机不变）；否则用设置「更多 → 运行环境 → 后端命令」（默认 `link-brain`，PATH 找不到再看 uv 的 `~/.local/bin`；Windows 只认 .exe/.com），调用点的 `-m link_brain` 自动去掉。找不到后端：不起进程，提示「没找到后端程序：先运行 `uv tool install link-brain`」，设置页顶部和启动提示都带「复制安装命令」。
- 首次引导（`onboarding-ui.js`）：这个库没走过引导、后端找得到、收藏库里还没有 `_archive` 才弹（作者本机不弹）。① 收藏存放位置（库根或库内子文件夹；存插件设置，后端命令模式顺手写 `~/.link-brain/config.json` 的 `vault`）② 读取组件（`reader status` 新增 `release_configured`；发布地址没配时按钮写「发布地址还没配置（测试版）」+ 手动放置说明，不调 install）③ 扫码（就是账号卡片）④ AI（跳设置页）。每步可跳过，状态如实；关窗 = 走过，命令面板「打开首次引导」可再来。
- 定时同步：任务名 LinkBrainNightly 优先 → 没有就旧任务 XhsFavSync（作者本机照旧管它）→ 都没有时「开启」= `sync-schedule --install --at <时间> --vault <收藏库>`（每周再 `--set weekly`），「关闭」不起进程。任务名经 env `LINK_BRAIN_SYNC_TASK` 传给 Python，读写逻辑没动。
- 媒体导航：`link-brain-native-media-nav` 的代码原样搬进 `media-nav.js`（只换外壳），main.js 两行接入；旧插件还开着时不接管（避免点图弹两层），设置页提示停用旧插件后重启。旧插件目录保留，manifest 写明已并入。doctor 必需文件加 `onboarding-ui.js`、`media-nav.js`；Dataview 行不再是可选项。
- Dataview：插件读 Obsidian 插件表判断没装 / 没启用 / 没开 JS 查询，启动提示一次、设置页顶部一块、打开目录类页面（页头 lb-page）时页面顶部一块，按钮打开第三方插件页（没开 JS 时打开 Dataview 设置）。
- 测试：`tests/test_batch5_delivery_ui.cjs`（假 spawn / 假 runPy）；`npm test` 18 过 0 败 4 跳；pytest 767 过。没在 Obsidian 里点过（待作者：一步），没在无作者环境的 Windows 上走过安装流程。

## 2026-10-03 第 5 批（A 设置一致）：每日上限默认 / 测试按钮测实际执行器 / 定时触发器只改自己那个 / 设置页同步状态实时刷新（分支 batch5-delivery）

- 4.1 每天最多新抓：插件 `DEFAULT_SETTINGS` 200 → 50，和 `ai_config.DEFAULTS` 一致；规则一份两写（`ai_config.daily_new_limit` / main.js `dailyNewLimitOf`）：**0 = 不限**，空 / 乱填 / 负数 = 50。`favorites._Quota` 不再 `or 0`（以前清空 = 不限）。设置页说明写明 0 的含义；评论楼层说明改成「默认前 10 楼」（和下拉、ai_config 一致）。
- 4.3 测试按钮：「测试文本 AI」按问答页下拉**此刻显示**的模型测（`ask.chat_model_name`：activeModel 在列表里就是它，否则列表第一个——和 chat-view.js 同规则），结果写明测的是哪个；「测试识图」先跑本地 OCR（`vision.run_ocr`）再带着 OCR 文字问识图模型（`visual.understand`），两层分别报；识图模型没配 = 「识图模型没配（原因），只测了本地 OCR：…」（skipped，不算失败）；识图通但 OCR 关 / 失败不报正常（生产里没 OCR 文字识图那层不跑）。
- 4.4 定时（`sync_schedule.get_schedule / set_schedule`）：读全部触发器（JSON），认第一个间隔为 1 的每日 / 每周触发器（启用的优先）；保存只替换它（没有就追加），其余原样写回，写前核对触发器个数和那一个的类型，被别处改过就不动；每周的 DaysOfWeek 按位掩码解（旧代码会拿到数字）；认不出的显示「自定义触发器（…），未改动」、下拉默认「不改动」；时间格式不对直接报错，不拼进 PowerShell。「关闭」照旧 = 停用**整个任务**（关闭 = 不再自动同步；别的触发器也停但不删，改回每天 / 每周恢复），弹窗说明写明。单测全用假 PowerShell 输出（`tests/test_sync_schedule.py`）；读脚本在本机三个真任务上只读跑过、写脚本只做了语法解析，**没在真计划任务上执行过写**。
- 4.5 设置页（和账号弹窗）的「收藏同步」行：开着时监听 `_archive/sync-status.json` / `problems-summary.json`（vault modify / create，300ms 合并），关设置页（`hide()`）/ 关弹窗 / 整页重画时注销；同步中显示后端写的阶段（message），状态里有 `done / total / remaining` 才显示完成数 / 剩余——**后端现在没写这几个数**，所以眼下只有阶段文字。
- 测试：pytest 765 过；`npm test` 17 过 0 败 4 跳（playwright 没装）。`test_settings_layout.cjs` 加了 6–8 节，「一项不少」照过。

## 2026-10-03 第 5 批（B1 打包 Python 侧）：夜跑进包 + 自己注册计划任务 + 收藏库位置解耦 + 读取组件下载（分支 batch5-delivery，插件侧接线另派）

- `python -m link_brain nightly`（`link_brain/nightly.py`）：仓外夜跑脚本第 4 批改好稿的逻辑搬进包。步骤表 `nightly.STEPS`（11 步，限时 / 碰号 / 预留照旧脚本）、总预算 405 分钟、同步 exit 1 等 25 分钟重试一次、碰号步骤 exit 5 后跳过、exit 6 登记 ACCOUNT_BUSY、上一晚没走完登记 INTERRUPTED、同步占号卡住登记 SYNC_STUCK、每步失败登记 / 成功 resolve（`nightly.<步骤>`，slug 和旧脚本一致，问题记录接得上）、附件闸门缺附件退出 2。超时走 `procs.kill_tree`（放过 link-brain-reader 及其浏览器 + xiaohongshu-mcp / xiaohongshu-login；`LINK_BRAIN_KILL_EXCLUDE` 追加）。日志 `~/.link-brain/nightly.log` 边跑边写，>10 MB 转存。精细识图免费 key：环境变量 → `~/.link-brain/config.json` 的 `gemini_keys_cmd`（限时 60 秒、输出不进日志）/ `gemini_keys_file`，只注入那一步；取 key 失败记在 `nightly.gemini-keys`。报警不直调，全走 problems。另一趟夜跑在跑 → 退出 6（文件锁 `nightly`）。`--dry-run` 只打印计划。
- `sync-schedule --install [--at HH:mm] [--vault 路径]` / `--uninstall`：注册 / 删除计划任务 **LinkBrainNightly**（当前用户、普通权限、登录时运行；每天定点、错过尽快补跑、执行时限 7 小时、IgnoreNew、用电池也跑；动作 = 当前解释器旁的 pythonw `-m link_brain nightly --vault <库>`）。名字撞 XhsFavSync 直接拒绝。macOS / Linux 只返回 cron 行和 launchd plist。`sync_schedule.py` 里只追加了这些新函数，触发器读写没动（`--set` 仍按 LINK_BRAIN_SYNC_TASK / XhsFavSync 找任务，插件接线时要决定开源用户的 `--set` 指向 LinkBrainNightly）。
- 收藏库位置：`storage.vault_root()` = LINK_BRAIN_VAULT → `~/.link-brain/config.json` 的 `vault` → 旧默认「程序目录/vault」（作者本机不变）。`link-brain = link_brain.cli:main` 入口本来就有。
- 读取组件：`accounts.tool_dir()`（LINK_BRAIN_XHS_TOOL_DIR → config.json `xhs_tool_dir` → 默认 `~/.xiaohongshu-mcp`）；找 exe 顺序 `~/.link-brain/bin` → 程序目录 tools/ → 组件目录；relatedfile 同（`xhs.relatedfile_exe()`）。`reader install --url <包> --sha256 <hex>`：下载（https / file://）→ 校验 → 解压（防 zip-slip）→ `~/.link-brain/bin`；`reader status` 只看装没装。发布地址常量 `reader_install.RELEASE_URL` 留空。新码 `PERMANENT.CHECKSUM_MISMATCH / BAD_PACKAGE`（只出现在命令结果里）。
- 千问 CSV 默认目录：第 1B 批已删（text_stream 不再去任何作者路径），本批核实无回归。
- 测试：`tests/test_batch5_delivery.py`（假子命令跑夜跑；计划任务只验生成的 PowerShell / cron / launchd；本地 http.server / file:// 假包）。

## 2026-10-02 第 4 批：故障分类接进调用点 + 目录页顶部问题入口（分支 batch4-problems，叠在第 3 批上）

- 页面：目录页顶部「!」升级为问题入口：读 `_archive/problems-summary.json`，要你处理橙色数字、自动处理中 + 已放弃灰色数字、未开启不计数、都为 0 不显示；「· 同步中…」照旧；标题下一行灰字同步概况（上次同步 · 本次新收 N 篇 · 还剩 N 篇逐晚处理）。文件一变只重画这几个字，不重建整页。页面和插件都不再自己查 pid：以 summary 的 sync 段为准；看到「同步中」而插件没在跑任务时，请 Python 跑一次 `problems summary` 核对。
- 点开是问题列表（新文件 `problems-ui.js`，main.js 两行接入，doctor 必需文件已加）：分「等你处理 / 正在自动处理 / 已放弃 / 未开启」四组，每行时间 · 标题 · 标签 · 系统已做什么 · 次数 · 查看；登录 / 验证类带「扫码登录」「打开验证」（`fixFromCatalog(kind)`）；「复制报错」走 `problems export --plugin-version`，复制前已脱敏。卡片按 `it.problems` 出灰色小标（要你处理用醒目色），悬停看原因；状态文案只从 `state_registry` 取。
- 推送口径（主审定）：升级 STUCK 按「步骤」记一条（各篇同一原因连着 3 个日历日 → 一件事，顶部橙色 +1、推一次；这一步各篇都好了才解决）；key 失效 / 欠费（AUTH_FAILED / QUOTA_EXCEEDED）至少在 2 个日历日出现过才推（产品规则「连续几晚没修好」），第一晚只进列表。
- 夜跑脚本（仓外）配合：每步失败 `problems report --step nightly.<步骤>`、成功 `problems resolve`；汇总报警删掉；收藏同步 exit 1（非风控）等 25 分钟自动再试一次。报警出口 lwa-alert.py 加了 kind=problem。

- 17 处 `alert_mod.alert` 全部迁到 `problems.report`；`alert.alert` 改名 `_alert`（模块私有，仓内只有 `problems._push` 调，`tests/test_problems_alert_exit.py` 扫源码守住）。推不推只由 problems 判：NEEDS_HUMAN（掉登录 / 验证 / 风控 / 熔断 / 登错号 / key 失效 / 欠费 / 收藏数可疑）推一次，按「同一步骤 + 同一码」去重；账号类不管哪步撞见都记在 `login`；TRANSIENT / PERMANENT / SKIPPED 只记不推，TRANSIENT 同 key 连续 3 个日历日 → STUCK 推一次。
- 同步：结论由 `sync_state.record` 统一登记 / 解决（读取服务挂了、读收藏 500、连着几篇抓不到 = TRANSIENT；同步成功把收藏同步和账号问题都标已解决）；`account_problem / account_ok` 记 / 清 `login`。账号文案唯一源 = 登记表（`_ACCOUNT_MESSAGES` 删除）。`current()` 把「running 但进程已死」落盘成 INTERRUPTED，页面不再自己判 pid。sync-status.json 新增 `new / deferred` 两个键（旧键不动）。
- 附件转 md：PERMANENT（加密 / 损坏 / 不支持）同一份字节不再转；TRANSIENT（OCR 故障 / 超时）按 `conversion_failed.next_at` 退避 1 / 2 / 4 / 7 个日历日（到那天 0 点起可再转），第二晚的夜跑就会重试。下附件 / 附件补查的失败逐篇 TRANSIENT 登记。
- enrich：连着 3 次没补成不再报警、不再永久放弃——登记 `TRANSIENT.RETRY_EXHAUSTED`（action=gave_up）并按 2 / 4 / 7 天退避自动捡回来；以前已放弃（fails≥3、没有 retry_after）的下一晚就会再试一次。`--pending` 本来就会捡概要失败 / 从没生成过的。问答资料筛选失败记 `SKIPPED.FALLBACK`。
- 给页面：`_archive/problems-summary.json`（计数 + sync 段），catalog-data 顶层 `state_registry`、每篇 `problems`；CLI `problems list`（带 label / hover / group）、`problems resolve`、`problems summary`。契约见 CONVENTIONS §3「第 4 批落地」。
- 设置页收纳（作者拍板的方案）：第一层只留账号卡片 · 收藏同步（说明行 = summary sync 段的「上次 · 新增 N 篇 · 还剩 N 篇」，缺值不显示那段；定时… / 立即同步）· 每天最多新抓 · AI（问收藏用）的文本 AI + 三格 + 测试 · 「其他 AI 能力」一行摘要（点「展开设置」原地展开归档摘要 / 识图 / 视频画面文字 / 语音识别 / CapsLock）· 批注昵称；其余收进可折叠的「更多」（收藏同步细项 → 问答模型 → 外接 MCP → 电脑需求 → 下载文件夹 → 原「高级设置」全部原样）。只挪位置，存储键 / 默认值 / 保存逻辑不变；唯一删掉「搜索收藏 · 打开目录」一行。两处展开状态记在插件对象上（本次 Obsidian 会话内保持，不写 data.json）。`tests/test_settings_layout.cjs` 拿改前的设置项清单逐项对。

## 2026-10-02 第 3 批：用户操作的结果如实反馈 + 问答停止（分支 batch3-feedback）

- 问答：后端阶段（检索收藏 / 挑选材料 / 生成回答）经 `serve.py` 发 `{"type":"phase"}`，页面只显示这些；作答中有「停止」，走 `{"id","type":"cancel"}`：worker 用 `text_stream.CANCEL` 叫停——命令行模型整棵杀（`procs.kill_tree`，跳过读取服务）、HTTP 关流，回 `status=cancelled` 带半截，页面标「已停止生成」且不给收藏 / 导出；排队中的被取消就直接跳过；插件兜底超时也走这条，worker 8 秒不回才 `killTree` 整个 worker。
- 写盘失败如实说：问收藏页收藏回答 / 存判断 / 删 / 编辑 / 清空，批注删除 / 提交 / 编辑都是「写成功才改界面，失败回滚 + 『没保存上，内容还在，可重试：原因』」；批注提交失败撤回那条，重试不重复。
- 删除收藏：`remove.py` 逐条 try、`finally` 重建目录，JSON 加 `ok/code/message`、和退出码一致；页面只摘确认删掉的，没删掉的保持选中并说原因。回收站页头 `lb-page: trash`（`catalog.library_pages` 认旧版无标记页），菜单走 `openLibraryPage('trash')`。
- 投喂回写只把成功的那段链接换成 `[[笔记]]`，附言 / 其他链接原样，整行成功才打勾，导入期间新贴的行不动；附件原因与逐个错误拼接显示；挂附件退出码 2 的提示带原因。
- 人工验收第一轮的返工（作者测的②④不过）：④ 的真根因在 worker：Windows 上读请求线程一直挂着同步读标准输入，预热线程此时载 numpy 等 DLL，DLL 初始化探标准输入被堵、攥着加载锁，新线程起不来——`cli_call` 卡在启动看门狗、提示词送不进命令行模型，直到插件再写一行（第一问空等到超时）。`serve._private_stdin` 让读线程读复制的句柄、进程标准输入换成 NUL（`tests/test_serve_stdin.py` 对照：不修就卡到被杀，修后 0.2 秒）。另外：命令行模型自己退出了、但它起的子进程还活着并拿着输出管道时，读循环会等子进程睡完，插件 150 秒先超时；那时模型已退出，看门狗也不收它的子进程。现 `text_stream._watch_cli` 活着时每秒记一次子孙，模型退出 2 秒管道还没关、或停止 / 超时时模型已退出，就按「记下的 + 父 pid 是它的孤儿」收尾（`procs.kill_leftovers`，pid 和创建时间都对上才杀，跳过读取服务）。插件兜底超时改为 `2 × textAI.timeoutSec + 60` 秒（`answerBackstopMs`），不再比后端短。阶段带真实条数：「检索收藏：共 N 条」「检索收藏：相关 M / 共 N 条」「挑选材料：从 K 条候选里挑」「生成回答：用 S 条材料」。排队那条多「↳ 立即发送」（停掉当前回答、马上问它），× 改叫「取消发送」。
- 验收：`tests/acceptance/20261002-batch3.md`。部署：拷插件 + `python -m link_brain catalog` + 重载 Obsidian（问答 worker 随插件重载重起）。

## 2026-10-02 第 2 批：减摩擦 + 页面状态恢复 + 来源阅读（分支 batch2-smooth）

- 共享前导 `link_brain/assets/lb-page-lib.js`（CONVENTIONS §5）：catalog.py 内联进目录 / 星标 / 问收藏三张页，并拼在 `_archive/annotate-view.js` 前面。Dataview 重跑时数据版本（catalog-data / 批注是 notes.json 的 mtime:size）没变就把旧 DOM 挂回，变了只换数据、卡片按 id 复用；5 MB 解析结果缓存在插件对象 `catalogCache`；页面状态（搜索词、筛选、多选、滚动、问答草稿）存 `sessionStorage['lb:<role>']`，换页回来恢复；藏着的编辑视图看不见时不渲染；`[lb]` 计时埋点。星标不再每次读几百份 notes.json（`note star` 顺手改 catalog-data）；catalog-data 加封面宽高。问收藏页草稿不再写 vault、去掉假进度轮播（只显示「正在生成…」）；来源只由引用编号 / 标题 / 「查看」打开，复用一个右侧窗格，「加入对照 / 退出对照 / 收起来源」是明确按钮，「单篇 / 对照」下拉删除。CapsLock 语音启动挪到窗口开好 3 秒后。验收和改前改后数字见 `tests/acceptance/20261002-batch2.md`。部署：拷 link-brain-actions 插件 + `python -m link_brain catalog`（页面脚本、annotate-view.js、catalog-data 新字段一起换）+ 重载 Obsidian。
## 2026-10-02 第 6 批：远程阅读（MCP，高级）（分支 batch6-remote）

- 新包 `link_brain/remote/`：只读 MCP over HTTP（mcp SDK Streamable HTTP，无状态 + JSON 应答），只监听 127.0.0.1；独立后台服务，不挂在 Obsidian 下——Windows 上「启用」注册计划任务 `LinkBrainRemote`（登录时启动 + 每 5 分钟看门狗，IgnoreNew），「停用」停掉并删除；macOS / Linux 手动 `python -m link_brain remote serve`。配置唯一来源 = 插件 data.json 的 `remote` 段（开关 / 域名 / 端口 / 文件夹），按 mtime 热重载；关掉开关或改端口服务自己退出（计划任务按新端口拉起，设置页也会主动重启）。
- 认证照私人桥的协议做法并收紧：OAuth 动态注册（回调只收 https 或本机 http）+ **强制 PKCE S256** + 口令批准页（scrypt；错 5 次锁 15 分钟）+ 授权码 5 分钟一次性 + 访问令牌 1 小时 / 刷新令牌 90 天轮换；另有「给其他客户端的访问令牌」（不过期、可单个撤销）和「撤销全部访问」。口令 / 令牌在 `~/.link-brain/remote/auth.json`，只存哈希，不进 data.json。Host 只认设置里的域名和本机，Origin 只认这几个来源，不发 CORS 头，每令牌每分钟 120 次。
- 工具只有 search（复用 `retrieval.rank_query` 词法 + 语义，只回白名单路径；用户加的文件夹逐文件匹配）/ read（分页）/ list；没有写入、执行、问答（lb_ask）。白名单三道：规范形（拒 `..`、绝对路径、反斜杠、`:`、空段、段尾点空格、设备名）→ 规则（`.` 开头、`_trash`、`_archive` 里除机读版 / 附件全文 / notes.json 外一律拒，只读 .md/.markdown/.txt）→ 文件系统（非链接 / 非联接点、单硬链接、realpath 与规范形逐字相等，挡住大小写 / 8.3 / 父目录链接）。
- 设置页：`obsidian-plugins/link-brain-actions/remote-ui.js`（整节在「高级设置」末尾），main.js 只两行接入。状态 / 出错原因 / 最近访问来自 `remote status`；新故障码 `NEEDS_HUMAN.PORT_IN_USE`、`PERMANENT.REMOTE_TASK_FAILED`（step `remote`）已登记。
- 部署要点：插件目录多一个 `remote-ui.js`（doctor 已把它列进必需文件）；不开开关什么都不跑。接域名由作者决定（插件不管隧道）。

## 2026-10-02 第 0 批公共件（分支 batch0-base）

- 插件唯一 Python 入口 `spawnPy`/`runPy` + 唯一杀树 `killTree`（跳过 link-brain-reader 及其浏览器，不再 `taskkill /T`）；读取服务经 `cmd /c start` 中转拉起、不再是任何 Python 的子孙（0929 根治）；`storage.file_lock`（账号锁是它的实例，目录重建 / answers.json / sync-quota 加锁）与原子写收口；`cli_call` 默认 180 秒超时杀树；`problems.py` 骨架（问题记录、分类、登记表、推送出口、`problems list|report|export`），未接调用点；`package.json` + `tests/run-node.cjs`。验收见 `tests/acceptance/20261002-batch0.md`。

## 2026-10-02 第 1B 批：provider 接口 + 收编 media.py（分支 batch1b-media）

- `providers.py`（resolve / key 顺序 apiKey→keyFile→env / HTTP 状态→故障码 / 统一返回形状）；`asr.py`（本机 CapsWriter-Offline websocket、OpenAI 兼容 `/audio/transcriptions`、关；长音频按静音切 ≤50 秒段）；`docconv.py`（PDF：pypdfium2 + 本地 rapidocr，Word：python-docx）。仓库外脚本、`LINK_BRAIN_MEDIA_PY`、本机默认 key 目录全删，PyMuPDF（AGPL）不再用。概要走设置里的「归档摘要模型」（summaryAI，默认同文本 AI），没配 = skipped；识图 / 语音 / OCR / 附件转换的失败和跳过都进 `problems.jsonl`。旧的 `mode=media` 配置在 `ai_config.load` 里内存换算（不改 data.json），记一条 `SKIPPED.LEGACY_CONFIG`。设置页每个能力块一个「测试」按钮，调 `selftest text|summary|vision|ocr|asr`。验收见 `tests/acceptance/20261002-batch1b.md`。

## 2026-10-02 第 1 批：搜索找回

- 目录页和 `link-brain search` / MCP `lb_search` 同一套规则（`catalog-search.js` ↔ `retrieval.py`）：原词（含 search-aliases 同义词）命中 = 精确；原词不中才认标题错字、拼音整音节（「西尼」→悉尼，「xin」撞不上 xi·ni，至少两个音节）、漏字，这些整篇放「可能相关」区排在后面；多词 AND；排序分数优先，星标 ×1.15，同分星标在前。整串短语库里没有时拆成库里有的词（「悉尼咖啡」「AI做梦」）。问答 BM25 只在某个词原词一篇都不中时退到拼音整音节（低权）。
- 目录卡片有查询词就显示命中摘录：按第一个有原文命中的词定位，标出来源（正文 / 图片文字 / 附件 / 视频转写 / 评论），关键词高亮；模糊命中写明「拼音相近 / 标题错字 / 漏字」。问收藏页的死代码 runSearch 删除。
- catalog-data：`pinyin` 改成空格分隔的整音节（标点处 `/` 断开），`pinyin_chars` 补 GB2312 一级常用字；图片检索文字在精细识图（refined）成功时用它替代第一层识图，问答检索和 embed 切块随之读到。只读已有 vision.json，不调模型。
- 回归：`tests/fixtures/search_queries.json` + `catalog-data.sample.json`（合成），`tests/test_search_regression.py` 与 `tests/test_catalog_search.cjs` 共用；真数据对照 `tests/tools/search_real.cjs`（读 env LB_REAL_CATALOG，只打印）。
- 部署要点：`python -m link_brain catalog` 重建（页面脚本和新格式数据一起换），再 `python -m link_brain embed` 补精细识图那部分的向量。搜索状态保存 / 恢复不在本批（第 2 批按跨模块约定 §5 统一做）。

## 2026-10-01 现状：防伤号 + 审计修复两批

- **现行做法（以本条为准，下文 0925 以前提到的 18060 / favdump / agent-browser 小号 / sessioncheck 均为历史）**：一个号、一个读取服务 `link-brain-reader`（默认 18061），读取、私密收藏、评论、附件都经它；掉登录或撞验证在 Obsidian「Link Brain Actions」设置页账号卡片扫码 / 打开验证，或 `python -m link_brain login`。目录分组按 tag + 设置里的「目录大类」关键词，`_archive/catalog-overrides.json` 从 0915 起不再读取。
- **批一 `f6adbd6` 防伤号**：读取服务统一识别风控页（登录异常跳转、验证浮层）并持久熔断，之后所有用号开页的请求拒绝，直到人工扫码 / 验证；关浏览器限时、锁看门狗；Python 侧展开 ExceptionGroup、首个风控即停（exit 5），跨进程账号锁（exit 6），任意两次开页间隔 20–40 秒；收藏同步篇间 60–180 秒、连败 3 篇停、默认每天新抓 50 篇、已在库的不重渲，识图 / 概要移到离线 `enrich`；收藏条数骤降报警；命令行模型锁工具、自带 key 不被覆盖；测试不碰真库、不起真浏览器。
- **批二 审计修复（分支 audit-fix-a / audit-fix-b，合入后以 git log 为准）**，b 分支：不可信文本 Markdown 清洗（`link_brain/mdsafe.py` + 插件 `neutralizeMarkdown`：agent.md、附件全文 md、问答回答、导出包、插件渲染都过，Dataview 代码块 / 行内 `=` `$=` 不再可执行）；问收藏把语义层命中的片段当证据（不再只送开头 + 结尾），资料筛选格式不对时退回普通检索（`selection_failed`）；catalog-data.json 去掉重复的 search_text（约 10MB → 5.5MB）；视频转写失败记原因，「没人声 / 没音轨」算完成，同一原因连败 3 次退避 7 天且不再让这步 exit=2；文档漂移更正（本条、TASKBOOK 第 0 节顶部、README）。
- 部署要点：插件 main.js 拷进 vault 后 Obsidian 重载；`python -m link_brain catalog` 重建目录页和数据；`render --all` 重写机读版、`pdf2md --all` 补洗旧附件 md。

## 2026-09-25 一个号、一个读取服务、一键扫码

实测（Owner 主号，同一持久浏览器目录、串行）：私密收藏 1077 条、评论（10 一级 + 7 楼中楼）、附件下载（sha256 与原件一致）全部走 `link-brain-reader`（xiaohongshu-mcp 扩展版，默认 18061）。旧的三套登录（读取 / favdump / agent-browser）合并为一个；agent-browser 附件路径删除。

「经常登录不了」的根因三条，均已修：①扫码等待期间轮询 `/login/status`，该接口每次导航会冲掉二维码（现只轮询内存态 `/login/session`）；②站点下发会话 cookie，浏览器每次调用后关闭即丢登录（现关闭前落盘）；③全新浏览器目录首页不自动弹登录框、游客态无旧 class 标记（现点侧栏「登录」出码，`loggedIn:false`/`guest:true` 满 12s 判游客）。另修：出码失败时浏览器不关、profile 锁不放导致整个服务永久卡死（现 45s 限时 + 任何失败必关）。

防卡住：安全验证（拼图滑块）识别即 `CAPTCHA_REQUIRED` 停车、不重试不自动通过，界面给「打开验证」窗口；收藏 10 分钟限频；扫码中其它请求 409 立即返回；每种错误码在 `accounts.SOLUTIONS` 里配原因、下一步和按钮。开发中短时间连读收藏约 10 次真触发过验证，已据此加限频。

界面：设置页顶部账号卡片（logo · 账号 · 状态胶囊 · 主按钮），收藏同步一行（定时 / 立即同步），AI、常用，其余收进「高级设置」。目录页同步失败显示「! 需要登录 / 需要验证」，点击直达修复。

未完成：扩展版读取组件未公开发布（开源用户暂无下载途径）；Obsidian 原生界面待 Owner 重载插件目视验收。Python 全套测试通过，Node 账号 / 目录 / 语法测试通过（4 个 playwright 用例本机未装 playwright 未跑）。

## 2026-09-24 P0 补验：目录同步状态与扫码反馈

同步结果写入本地 `_archive/sync-status.json`，目录篇数旁展示暂停/失败/进行中/成功；点击打开账号与同步窗口。状态检查先返回本地能力，再逐项验证账号；登录期间打开设置也显示操作状态。扫码页自动更新结果，读取组件暂时返回 500 时继续等待，避免程序提前退出、用户仍对着静态二维码扫码。结果保留在页面及设置区。

实机已读到目录「236 篇」旁的「⚠ 同步暂停 · 登录」以及账号弹窗。实际限量同步返回收藏登录失效，并落盘；测试时禁用 TG 通知。用户第一次扫码未保存成功，读取组件日志显示等待期间 500、最终超时，cookie 文件未更新。正在重新扫码验证；不能据此宣称单账号共用、不会顶号或同步已恢复。生产读取程序及原登录目录未替换。

## 2026-09-24 P0：首次使用与登录入口

新增 `doctor [--json]` 和 `login [xhs|favorites|attachments]`，Obsidian Actions 设置页顶部直接显示能力状态。doctor 区分基础存储、在线读取和可选能力，连接错误不会被判成账号过期；login 复用已有组件、打开扫码、验证结果。读取组件未启动可启动，`--install` 下载官方 Windows x64 程序；不改系统启动项、不替换已有生产服务。附件登录与下载共用目录并只关闭自己的 session；移除收藏/附件的作者绝对路径兜底。README 顶部改为 clone→安装→插件→状态→扫码→首篇归档的 Quick Start。

审计、游客真实 probe、干净环境 smoke 和验收边界见 [CAPABILITIES.md](CAPABILITIES.md)。读取/收藏/附件当前仍是三套能力状态，未宣称共用 session；单账号同会话附件下载尚未实现。私密收藏依赖的修改版组件尚未公开分发，陌生用户没有一键安装途径，界面如实显示可选未配置。实际手机扫码与 Obsidian 原生界面验收未完成。

验证：全套 Python 255 项通过，后续账号用例 15 项与相关回归通过；Node 账号按钮契约、worker、目录交互、静态资源语法通过。真实隔离环境验证官方读取程序下载、启动和二维码返回；真实附件登录态关闭重开保持有效。插件 main.js 已同步到 vault，需重载 Link Brain Actions 才运行新代码。没有改写插件 data.json，没有替换/重启原读取服务，没有提交实际登录态。

## 2026-09-24 Lot D：答案缓存

新增 `link_brain/answer_cache.py`：`vault/_archive/answers.json` 追加式索引（`{version:1, entries:[{id, ts, question, terms, item_ids, item_titles, export_path, first_line, vec?}]}`；vault 整体 gitignored，仓里没有任何回答样例）。`ask` 的 qa 路径模型成功出答后自动记一条（links/github 纯本地清单不记，模型失败不记）；`export_bundle` 带回答导出时按「同一问题 + ts 离 asked_at 最近（24h 内）」回填 `export_path`（vault 相对路径），回填失败不挡导出。写入走同目录临时文件 + `os.replace`；读到坏文件 = 空，写之前把坏文件挪成 `answers.json.corrupt` 留证再重新开始。

撞索引：只对无对话历史的独立提问做（追问依赖本轮上下文）。有语义层（semantic.db 在、查询向量拿得到，与 hybrid 检索共用 LRU，不额外发 HTTP）时，历史问题向量以 base64 float32 存在条目的 `vec` 里，同模型同维度才比，余弦 ≥ **0.80** 命中，且有可比向量时以向量为准不再词法兜底；否则 `cache_terms`（query_terms 去单字、去含虚字的二字切片、去可由 ≥2 个其它词拼出的整句块）Jaccard ≥ **0.60** 且共享 ≥2 词命中。命中时模型输入在【原始材料】前注入「上次问题+日期+当时用的收藏（优先当前标题，已删的用存档标题）+上次回答首句+此后新增的相关收藏（本次实际送进上下文的来源里 item.ts 严格晚于缓存 ts 的，带 [来源N]）」；回答开头由代码加一行 `> 以前问过类似问题（YYYY-MM-DD），本次结合 N 条新材料`（N=0 为「此后没有新增相关收藏，结论沿用」），流式时作为第一个 delta 先发。结果另带 `answer_cache` 元信息。UI / chat-view.js 未改。任何环节异常 = 当全新问题。

验证：`tests/test_answer_cache.py` 31 项（阈值正反例钉住、语义/词法两条路、新增材料筛选、命中/未命中/索引损坏三态、坏索引下模型输入与空索引逐字相同、追问不撞缓存、原子写失败保旧文件、导出回填、probe 入口；全 mock，不打真网）；`tests/conftest.py` 加 autouse 把 answers.json 指到 tmp，测试不碰真 vault。全套 pytest 238 passed。

真机探针（不改 cli.py）：`python -m link_brain.answer_cache list` / `python -m link_brain.answer_cache probe "问题"`（打印历史问题余弦/Jaccard 与是否命中，不调问答模型）。

遗留：真实「问两次相近问题」的端到端未跑（待主审）；0.80 余弦阈值按经验定，本机 `qwen3.7-text-embedding-flash` 上需用 probe 校准；词法兜底对只差地名的问法会误命中（上海/成都吃火锅 0.67）；answers.json 读改写无跨进程锁（serve worker 与 MCP 同时成功出答极小概率丢一条）；条目不设上限（每条约 6KB 含向量）。0921 前端 `writeExport`（答-<ts>.md）已无调用方，现行导出是 export-bundle zip。

## 2026-09-24 Lot E：星标主题

新增 `link_brain/topics.py` + CLI `python -m link_brain topic add "<名>" | list | remove <id|名> | rename <id|名> <新名>`（输出一律 `read.dump_json`；增删改名后默认顺手重建目录，`--no-catalog` 可跳过）。存 `vault/_archive/topics.json`（`[{id, name, keywords, created}]`，id 为 t1/t2…），读写 fail-open：缺/坏 JSON/坏条目 = 没有主题。`add` 走问答同一条模型通路（插件 textAI / answer_model，`text_stream.call`）扩关键词，模型输出当不可信数据：只从回复里抠 JSON 数组、只收 ≤24 字且字符白名单内的字符串、丢单字、casefold 去重、主题名打头、上限 10；模型不可用/输出不合规 → `keywords=[名]`。同名 add 幂等（status=exists，不再调模型）；改名不动关键词。

catalog 重建：`retrieval.score(item, keywords) > 0` 算隶属，写 `items[].topics`（名字列表）+ 顶层 `topics` 顺序表；不进 `retrieval.fields`、不参与检索权重。目录页 `catalog-view.js`：cats 栏下（仍在 sticky `.lbc-top` 内）加一排 `★ 名` 胶囊 chip，单选、再点取消、与大类 AND 叠加，「全部」一并清掉；选中时计数显示 `n / 总数`。没有主题时整行不建。瀑布流 / `.lbc-grid` / `.lbc-cols` 未动，不设 aria-label/title，主题数据走已有的 `lbPath('_archive/catalog-data.json')`，没有新增 vault 路径。

验证：`tests/test_topics.py` 21 项（模型全 mock：fail-open、恶意模型输出、CLI 全动作、catalog 集成、不进检索）；`tests/test_catalog_interactions.cjs` 加了假 DOM 真跑整页脚本的 chip 用例；另用临时脚本对比了 dccf662 版 `catalog-view.js`，无主题时两种数据形态下（初始 + 3 次点击）DOM 完全相同，新 CSS 只命中 `.lbc-topic*`。真 vault 实跑 `topic add "AI 记忆层"`：模型 5.2s 返回 10 个关键词，236 篇中命中 30 篇；Playwright 截图 chip 行正常、点击后 30/236。随后已 `topic remove t1` 恢复成无主题状态（`topics.json` 为 `[]`）。Obsidian 实机未验（待 Owner 过目）。

遗留：关键词没有 CLI 编辑入口（按「不做表单」只给了改名）；泛关键词导致命中过宽时，目前只能删了重建。

## 2026-09-24 Lot B：chunk 索引 + embedding 旁挂 + hybrid 检索

新增 `link_brain/semantic.py`：catalog-data.json 的 items 切 chunk（body/ocr/attachments/transcript/comments 按自然段合并到 200-500 字，另加 title+tags+summary 的 meta 块），存独立 `vault/_archive/semantic.db`（chunks + embeddings 两表，content-hash 增量；不动 index.db / catalog-data.json / ingest 链路）。CLI 新增 `python -m link_brain embed`（增量，`--all` 重算）。Provider 是 OpenAI 兼容 /embeddings；模型/endpoint/dimensions/查询超时在 `assets/llm-config.yaml` 的 `embedding` 节。key 取法与问答一致（env DASHSCOPE_API_KEY 或仓外 CSV），不落盘不打印。实测本机 key 的 MaaS 网关没有 text-embedding-v4（403 Unpurchased）、公网 DashScope 欠费，配置改用网关有的 `qwen3.7-text-embedding-flash`（dimensions=1024 实测可用）。

查询侧：`retrieval.rank_query` 升级 hybrid——semantic.db 存在且 query 向量拿得到（一次 HTTP，超时 5s，LRU 缓存 64 条）时，numpy 暴力余弦扫 chunk、chunk→item 取 max，与 BM25 做 RRF（k=60）混排，语义可召回词法零分的 item；`retrieve_payload` 里命中 chunk 的原文优先充当 excerpts 证据（meta 块不当证据）。fail-open 是硬约束：没 key / 没 semantic.db / numpy 缺失 / HTTP 失败/超时，全部退纯词法，行为与今天一致（有专门测试钉住）。

验证：改动前基线 18 题 recall@8 = 1.0（`vault/_archive/qa-20260924/retrieval-baseline.json`）；改动后词法与 hybrid 双跑数字见同目录 `retrieval-lotb-*.json`。fixtures 新增 8 题 paraphrase 集（`"set":"paraphrase"`，换说法探针，不冒充金标），bench 分开统计并同时输出词法/hybrid 两列。新增 `tests/test_semantic.py` 9 项（全 mock provider，不打真网）；全套 pytest 通过。未碰 assets js / serve.py / mcp。

遗留：夜跑挂载（在仓外 `xhs-fav-sync.ps1` 的 catalog 之后加一行 `python -m link_brain embed`，失败只告警不挡同步）尚未加；cats 检索权重清零等 bench 证明语义接住「搜大类名」再动（押后项照旧）。

## 2026-09-24 Lot C：MCP stdio server

新增 `link_brain/mcp_server.py`（`python -m link_brain.mcp_server` 启动），手写 MCP stdio
JSON-RPC（协议 2024-11-05：initialize / tools/list / tools/call），不加新依赖、不起 HTTP，
不改 `cli.py`（避让并行的 Lot B）。三个 tool：`lb_search`（转发 `retrieval.search`）、
`lb_retrieve`（转发 `retrieval.retrieve_payload`，不调模型）、`lb_ask`（转发 `ask.answer`，
description 里写明会产生模型用量）。stdout 只发协议 JSON（UTF-8 字节直写，绕开 Windows
控制台 GBK，做法照 `read.dump_json`），日志/异常走 stderr；工具异常包成
`isError:true` 的 tool result 或 JSON-RPC error，进程不崩、坏 JSON 输入也不崩。
vault 定位复用 `storage.vault_root()` / `LINK_BRAIN_VAULT`，未加新配置项。

已真实通过：`tests/test_mcp_server.py`（子进程真起 server，握手+tools/list+
lb_search/lb_retrieve 结构校验+空 vault fail-open+坏参数/坏 JSON/未知方法不崩），
`python -m pytest -q` 全套（本机 152 passed）。README 加了「把归档接给你的 AI（MCP）」
一节，含 Claude Code / Claude Desktop / Cursor 配置片段。

已知缺口：lb_ask 只做了「tools/list 里存在、description 标注会调模型」的验收，未跑真实
模型问答（按任务要求不打真网）；未接 Lot B 的 hybrid 检索（Lot B 落地后 lb_search/lb_retrieve
自动受益，因为都是转发现有函数）。

下一步：等 Lot B/D 合入后视情况要不要给 lb_ask 加流式（当前 MCP tools/call 走一次性返回，
`ask.answer` 的 `on_delta` 未接，够用先不加）。

## 2026-09-23 第二轮：钉选与导出规则修正

优先修复钉选：锁住外层阅读视口，图片/视频上的滚轮路由到正文；正文内部滚动隔离。证据跳转改为只滚动轮播或正文容器，避免 scrollIntoView 连带移动整个阅读页。高度在证据条插入后重新测量。无命中时不再显示提示/摘录框；图片证据仅显示第 N 张图。

目录文件角标打开本地附件（多附件显示选择菜单），视频角标交给本机默认播放器。问答导出限定所点问答与该回答引用的来源；不拼入 session 历史。资料包名：提问名_几篇_提问时间.zip；帖文件名：标题_作者_渠道.md。新提问记录 askedAt，旧问题没有时间则显式用“提问时间未记录”，不伪造提问时间。重复导出恢复原按钮，文件名冲突自动加序号；目录和问答均有复制文件包按钮，通过 Windows FileDropList 支持粘贴文件而非文本路径。

定向 Python 命名/重复/原图导出检查、证据定位浏览器检查、实际 wheel 事件的视频固定检查、页面导出重复/复制开关/视频角标检查通过。原生 Obsidian 和外部程序播放/粘贴仍未实机验收。需重载 Actions 与 Native Media Nav 两个插件。

## 2026-09-23 证据定位、图文资料包与侧栏整理

来源引用现在携带字段化摘录进入原生右侧阅读栏；正文、已归档评论、视频转写按连续原文匹配并短暂高亮，图片 OCR 由 vision.json 映射到本地原图。多处证据可前后跳转；无法定位时明确显示未定位并展开摘录（附件正文尚不支持原文件内定位）。旧回答若没有图片标识，会保留摘录回退；新回答返回图片标识。没有新增评论抓取或视频时间点定位。

选帖和回答统一提供 ZIP 资料包：完整 agent.md、原网页链接、本地路径、可选原图；回答包附答案与命中摘录。图片缺失记在包内索引。实际 Ombre 帖测试打包 16 张原图、零缺失，ZIP 可读取。导出从 … 菜单进入所在文件夹。加号移至 Collections 旁；问答 … 进入模型/提示词设置；导出图片选项折叠。

星标只写 notes.json，不再复制/删除正文；根目录 7 份历史副本（含 1 份与原文不同）已完整移动到 星标笔记/历史副本。移动前检查可见笔记内无指向这些旧路径的链接，文件名不变。个人笔记没有移动。移动记录在本任务 outputs/sidebar-moves-20260923.json。CSS 只隐藏本库 _archive、_trash 的文件树项目，数据未删除，回收站入口保留。

验证：全套 Python 171 项通过后，星标行为变更补跑 note/export/evidence 12 项通过；原生 API 模拟阅读分栏、目录交互、浏览器证据定位、亮暗/窄屏/瀑布流/追问/书签编辑/导出选项/挂载路径均通过；媒体浏览器回归通过。已同步插件和 CSS，重建 236 篇目录。仍未进行原生 Obsidian 实机验收；运行中的插件和问答 worker 需重载才生效。临时专题、微信、语音、视频时间点、评论深取未做。

## 2026-09-20 最新修复与交接

用户反馈全屏追问框截断、图片页码/箭头改坏、上下对照入口消失、已收藏不能取消。追问框现按实际pane可见高度计算；媒体按各自pane高度计算，适配右侧上下两篇。问答页增加显式单篇/上下对照入口，首次对照先填右上。图片撤销新增缩略图及下方工具条，恢复居中翻页与单份原计数；视频仍禁翻页覆盖，保留倍速。星标页再次点已收藏或全部返回普通目录。浏览器pane模拟、页面及媒体回归通过，原生实机待用户重载验收。

余项按用户要求交接到 `<作者本机私有工作区>`：＋移标题右侧及图标对齐、AI专属…菜单模型/提示词、语音输入与快捷键、灰色计数在标题内居中、确认多标签筛选意图。不要把这些未做项当完成。

## 2026-09-20 瀑布流滚动修正

根据用户实机反馈，去掉目录固定视口高度和卡片区内部滚动。恢复整页自然向下延伸的瀑布流，顶栏/搜索/分类通过sticky吸顶。目录与星标页已重建；不再采用下文“只有卡片区滚动”的旧方案。

## 2026-09-20 第二轮界面反馈

已部署：视频小图标与文件角标对齐；目录星标仅悬停/键盘聚焦可见（触屏保留可点）；移除卡片三点，右键管理仍可用；「已收藏」进入独立星标收藏.md纯文本目录；移除导航tooltip及清空对话入口。回答空心/实心书签切换收藏，双击正文编辑，追问框下移并增加间距。

媒体：确认用户指的是CSS轮播翻页箭头，已删除该覆盖层而保留视频原生播放控件。视频仅显示视频帧，不再翻到重复封面；倍速按钮点击循环、水平拖动连续调速。图片默认位置锁定，右上pin可解锁；页码点开缩略图，直接跳任意张，前后按钮可首尾循环。改动在 link-brain-native-media-nav 插件，需重载它和Link Brain Actions。

页面亮暗/390px/双路径、星标悬停、书签切换、双击编辑、纯文本目录浏览器验证通过；媒体锁定位置、12张直跳/循环、视频无翻页覆盖、点击及拖动倍速验证通过。实际Obsidian交互仍待用户重载后验收。本轮仅目录Python定向4项及相关Node/浏览器检查；未重复跑不受影响的全套后端。

长评论研究：203篇审计快照的评论图片总数0；默认导入前10楼；reply_limit实际是超过阈值跳过整楼，现有全量适配器100会跳过几百回复楼；Go Comment结构与Python归一化均未保留图片。拟仅对指定帖深取，调高一级楼数与回复跳过阈值、补MCP图片字段、复用现有下载渲染；尚未实际深抓或更改MCP。详细调查在本次任务outputs/长楼层与评论图片调查.md。后续重建目录为202篇，用户期间可能有正常删改，未覆盖其归档操作。

## 2026-09-20 目录和检索交互

后续摘录核查发现：旧窗口会被AI/系统泛词抢占，曾误把Non附件和Ombre图片中已有的做梦机制说成未披露。已将摘录按具体主题、窗口稀有度、命中标题段排序，并保留预算内短作者正文。Non的checkDreamTick门控与Ombre共振设置现可取到；新增4条回归测试，连同相关检索/问答共36项通过。新真实问答见本任务 outputs/dream-search-verified.md，替代此前演示结果。没有重载用户正在查看的页面；运行中的stdio worker须自然退出或重载插件后才使用新Python代码。

已部署源和 vault 页面：目录星标与正文 notes.json 联动并排前、视频/附件/收藏过滤、固定顶栏搜索分类、统一问答入口、底部追问、右上已保存、回答/笔记编辑、来源绝对路径复制。引用及带引用文本块调用原生右分栏并复用，来源「上下对照」复用右侧下栏；阅读区图文评论上下排列。新增可自定快捷键的「跳转目录并搜索收藏」命令。视频中央播放覆盖按钮 CSS 隐藏，底部 controls 保留。

检索取消硬编码600字限制；相关主题也参与重点来源筛选，回答要求原文细节与短摘录，来源返回字段化原文片段和本地正文绝对路径。重点项证据窗口扩大，仍守原有总输入和输出预算。真实做梦主题问答返回1282字、未截断；具体引用结果保存在本次任务 outputs/dream-search.md。

全套pytest通过；随后证据窗口修改后定向30项通过。Node交互、worker、分栏复用测试通过；浏览器页面亮暗/390px/两种挂载路径以及收藏、固定搜索、引用、编辑和保存通过。已复制插件、重建203篇目录并同步CSS。原生Obsidian分栏/视频交互未实机验收，需重载插件再确认；黑色箭头按视频中央覆盖控件处理，是否正是Owner指的箭头尚未实机确认。保留本轮开始前的大量未提交改动，没有混合提交或推送。

## 2026-09-18 六项优化收尾（优先于旧记录）

①回收站：后端/页面/恢复/墓碑与实际删除恢复通过；完整外部夜跑和原生UI未验，标部分。
②视频：27条MP4全部下载、ffprobe均h264，共637.01MiB；新RAW版本引用旧图片、复用其OCR。1条真实本机转写并纳入检索；3条实机播放/拖动和LER验收待做，标部分。
③纯＋样式完成。④BM25、密集原文片段、常驻stdio、DS Flash流式已接通；18题暂定召回94.44%→100%，热首字约1秒，冷2.882秒；没有成功的旧模型速度基线，标部分。⑤Fable --ask/--full CLI完成，共用检索、不调用模型。⑥统一两页工具栏，浏览/问答分开；普通文字直接提问，保存/复制与来源折叠；管理进…，加号保留纯＋。

全套159项pytest通过，随后新增1条转写检索/字数预算/不调模型测试并定向18项通过；共160项。Node交互、worker崩溃重启、浏览器旧回归及新页面亮暗/390px/双路径验证通过。证据在 `vault/_archive/qa-20260918`，截图在本任务 outputs，浏览器截图不是Obsidian实机。已复制插件源并重建页面；运行中的Obsidian须Ctrl+P重新加载才可验证新插件。

Owner已确认手机排除MP4；电脑无Remotely Save配置可代改，手机需在插件的排除路径正则中加入 `\.mp4$`。Obsidian排除文件另加入 `_trash`（LER用 `知识库【小红书】/_trash`）。仅本地提交，无推送；密钥只从Owner指定仓外CSV读取，仓内没有密钥；本轮不做SHA匹配。卡片由CC回写。

## 2026-09-18 六项优化：①回收站

已接通 delete → _trash + tombstones、恢复/彻底删除/清空、手动导入提示和夜跑屏蔽。路径使用 lbPath，插件已复制、目录已重建。真实 vault 删除恢复日志：`vault/_archive/qa-20260918/trash-roundtrip.json`；批注未变，孤儿已移走。新增三条 pytest + 原全套 147 项、两套 Node 通过。外部完整夜跑与 Obsidian 实机尚未验收，因此①暂标部分。仅本地提交；无 SHA 匹配、无密钥变更。①提交 `7d72200`。Obsidian 截图/输入工具分别报 `0x80004002` / `0x80070057`，未完成实机验收。②批量下载前按「问作者」暂停，待确认手机是否排除 MP4。

Owner 设置：Obsidian 重载 Link Brain Actions；排除文件加入 `_trash`（LER 库用 `知识库【小红书】/_trash`）。给 CC 更新卡片的要点：回收站入口；CLI `delete <id>`、`trash restore <id>`、`trash purge <id>`、`trash empty`；彻底删除仍屏蔽同步，恢复解除屏蔽。

## 2026-09-16 本轮收尾与交接（优先于下方旧记录）

Owner 要求：完成难点后交接余项，额度有限；不做 SHA 匹配，不推远端。以下基于当前代码和实测，不沿用旧版“问 AI 仅摘录”的描述。

### 已实现

- 普通文字 Enter 搜收藏，`/问题` Enter 调真实文本模型回答；支持继续追问、折叠来源、正文复制。普通搜索不调用模型。
- 中英文别名（音乐/music/音、菜谱/recipe 等）+ 模糊/拼音搜索；自然语言分词。权重：标题 12、标签 10、正文 7、附件 Markdown 6、OCR 5、评论 3、摘要 2、作者 1。别名为显式词表，并非任意中英文语义翻译。
- 统一界面字体；保留加号，只去其外框；文件图标改 SVG；标签末尾 …、分类右键编辑/隐藏/调整顺序；另有 `vault/收藏搜索.md` 简洁页。
- 正文顶部长链接移至内容下方；机读 Markdown 包含实际附件文件与附件 Markdown 链接。
- 附件面板支持拖入、选择文件、配置下载目录、推荐匹配。打开原网页后监看新下载的同名稳定文件，挂载→转换→重建目录；停止/关闭/超时终止监看。提示用户关闭浏览器标签，不自动关闭用户浏览器。
- `ask --request-stdin` JSON：question/history/include。默认 `delivery.body`；include 可选 links/files；调用方继续传返回 history。文件含真实本地路径和 Markdown 路径，链接取自归档记录，不让模型编造。README、FORMAT 有接口说明。未接入微信账号或新增 HTTP 服务。
- 附件状态逐文件核对，部分下载不再显示全部完成；自动补跑失败保留原因，浏览器自动流程 finally 关闭它自己的会话。
- 仓外 `%USERPROFILE%\.xiaohongshu-mcp\xhs-fav-sync.ps1` 已改 UTF-8、审计附件、传递未完成退出码。此文件不随本仓提交。

### 转 Markdown 的实际链路

`pdftext.py` → `media.py pdf --no-ocr --out` 先抽文字层；乱码/扫描件才逐页 `vision.run_ocr` → `media.py image --ocr` → CMX。当前 OCR 配置 cmx；运行服务源码 `D:\AI\PI-Personal-Instance-OS\mcp\src\cmx_mcp\ocr.py` 默认使用 `D:\AI\models\rapidocr` 的 PP-OCRv6 ONNX。docx 走 media.py 的本地文字提取。没有用本次 Codex 对话逐页转录。

注意：CMX 既有 `/files/recognize` 还可能调用其配置的云端描述服务；`--ocr` 选取 local.text 输出，不等于该服务完全不调用云端。没有改外部 CMX 服务或新增 SHA 逻辑。

PDF 不再静默截断至 50 页；任一页 OCR 失败即报告转换失败，不把部分文字当完整成功。附件文件更新时间晚于 Markdown 会重转，无需 SHA 比较。

### 本机证据与边界

- 160 篇目录；21 个已确认附件均有文件与 Markdown，3 条只有正文线索（无 doc_id）未解决。`python -m link_brain attachments --audit` 可重查。
- 已补转此前缺失的 5 份 Markdown；已从 Downloads 挂载 `扒 system prompt.docx` 并转换、重建目录。
- 真实 PDF 一页 OCR 成功（845 字）；真实模型菜谱问答、追问成功；真实 stdin API 请求返回 WrenWen 的 1 个来源链接和 PDF 文件。
- 实际 Obsidian 曾通过弹窗打开、998 个本地候选扫描、加号边框 0px、无横溢出验证，证据 `vault/_archive/ui-verify.json`。最终代码又已复制到 vault；关闭重开目录可刷新视图，插件最新模块需在 Obsidian 禁用/启用 Link Brain Actions 后加载。
- 新浏览器 DOM 测试覆盖 Enter/AI追问/390px布局、下载监看不误收旧文件、稳定文件挂载与失败反馈。实际浏览器从打开网页到人工下载完成的全流程尚未人工验收。

最终验证：Python 全套 **147 passed**；两组 Node/浏览器测试均 PASS；夜跑 PowerShell 语法解析通过。

### 接手只需做这些（不扩架构）

1. Obsidian 禁用再启用 Link Brain Actions，打开收藏搜索/原目录，按真实使用检查视觉、标签编辑、拖入文件和多轮问答。
2. 对 3 条无 doc_id 的线索人工查看原文；找到附件后拖入对应条目。不要假定有文字提及就一定有可下载附件。
3. 下一次 XhsFavSync 计划执行后核对日志和退出码；新脚本未经历下一次真实夜跑。确认失败/未完成能在设置中看见。
4. 微信等渠道后续调用现有 stdin JSON 接口，只展示 delivery，发送文件时使用 files.path。外网设备不能直接读取本机绝对路径，需要渠道发送器实际上传；这部分本轮未实现。
5. 转换失败已有即时告警/退出码；若需要在关闭弹窗后继续展示转换错误，尚可补附件持久状态。目前持久状态主要记录自动下载错误。


## 2026-09-16 附件：夜跑自动下 + 卡片角标 + 头部未同步 + 头部对称

- **附件角标**（Owner：有文件标有文件、未下载标 logo）：目录卡片右上角 `待补→「📎 未下载」(橙)`、
  `downloaded→「📎 文件」(灰)`；数据来自 catalog-data 的 `attachment` 字段。待补卡右键加「下载附件（要开浏览器）」。
- **头部「X 篇未同步 · 补跑」**：toolbar 显示待补篇数，点击跑 `attachments --all`（headed，会弹浏览器）。
- **夜跑自动下附件**（Owner：登录态脚本能跑，加到夜跑）：`xhs-fav-sync.ps1`（仓外）在 catalog 后加
  `attachments --all` 自动补下（headed agent-browser 小号；任务 LogonType=Interactive，凌晨作者登录会话里能弹窗下）。
  失败不致命；补完仍扫残留记日志。
- **头部对称重排**（Owner：排版丑/不对称）：真因是 `.lbc-sub` 和 `.lbc-import` 各有 margin-left:auto、
  把「更新/全部/今日」挤到中间、左边空一块。改成**左=全部/今日，右=计数·更新+未同步+导入**；
  搜索框去掉 660px 上限填满。
- **大类改单选**（一次一个）、**图片放大 bug**（封面 pointer-events:none 点击穿透开笔记）见上批已修。

catalog-view.js 本地提交（未推 github）；node PASS。

## 2026-09-16 开源上传 + 大类单选 + 图片放大 bug

- **大类筛选改单选**（Owner：标签别同时点，一次一个）：`activeCat` 单值，「全部」或再点当前项清空。
- **修卡片点击被图片放大截走**（Owner 报）：点卡片本应开笔记，却被 Obsidian 阅读视图的**图片放大**抢了——
  封面图 / 小图 `pointer-events:none`，点击穿透到卡片/缩略图容器的 onclick。
- **开源上传**：加 **MIT LICENSE**（© CyberMist）+ README 许可说明；`git push origin main` 推到
  github.com/CyberMist123/light-web-archieve（PUBLIC），一次推 20 个提交，pre-push 密钥闸放行、无泄漏。
  上传前审计确认 git 不跟踪任何 data.json/key/cookie/vault。

## 2026-09-16 反馈批 4（多选退不出 / 旧链接留言 / 删TTS / 大类恢复 / 巡检周期）

- **多选退不出（真因）**：`.lbc-selbar{display:flex}` 盖过 `[hidden]`，`selectMode=false` 后条也不消失。
  修：`.lbc-selbar[hidden]{display:none!important}`。并按 Owner 要求**去掉顶部「多选」按钮**，
  改成**右键菜单「多选删除」**（预选当前卡）；退出靠「退出多选」按钮或 **ESC**（ESC 监听器跨重渲染去重）。
- **旧链接留言清理**：`render.strip_auto_link_comment` + CLI `tidy-comments` 扫全库，去掉纯链接的自动 cmt1。
  实跑清了 4 篇（含「明日方舟×P3」）。只动自动生成、去链接后没剩真话的 cmt1，手写留言不碰。
- **删 TTS**：卡片朗读去掉后 TTS 无消费者 → 删设置页 TTS 段 + `speak()` + tts 配置（不留空壳）。
- **大类误删恢复**：作者在设置里把大类编成一行「生活，娱乐」盖掉了内置 → 把 data.json 的 catalogCats 清空回内置 12 类。
- **巡检周期可设**：`sync_schedule.py` + CLI `sync-schedule [--set daily|weekly|off]`（改 Windows 计划任务
  XhsFavSync 的触发器/启停，PowerShell ScheduledTasks，只换触发器不重建；无需管理员实测通过）。
  设置页加「每晚收藏巡检 · 频率」下拉（每天/每周/关闭，载入当前值）。**巡检本体确认健康**：XhsFavSync daily 04:00。
- 插件 manifest 描述更新到 0.2.0（提瀑布流/大类/模糊检索/问AI/删除/巡检）。

测试：test_remove 加 strip 留言用例；全套 **134 passed + node PASS**。

**Owner 给的后续路线图（还没做，记着）**：① 其他网页导入（B站等，非小红书 adapter）② 视频识别 + 存储
③ 笔记 tag 管理功能（更顺手的批量/全局标签管理）。开源必备的 **LICENSE 还没加**（问过作者用不用 MIT，待作者定）。

## 2026-09-16 反馈批 3（Owner：红按钮 bug / AI 慢 / 回答改小图+原文）

- **多选删除的红按钮文字看不见**（我引入的 bug）：`.lbc-selbar button.mod-warning` 设成了红字红底
  → 改成白字实心红 + 计数「删除选中 (N)」+ 无选中时禁用。
- **AI 检索慢（真因找到）**：不是模型本身——是作者 data.json 里存着旧的 `expandTerms:true`（上一版默认），
  每次问答都多跑一次 ~15s 的「扩检索词」模型调用。改法：`expandTerms` 默认改 False（ai_config + main.js），
  并把作者 data.json 的这个值改掉。实测 `ask "吃鸡的菜谱"` 从 **15.3s → 0.01s**。
- **/问AI 回答改形态**（作者要的）：不再要「我的推断/补充说明」那套分析。qa 默认**纯本地检索**出
  **小图（封面，点击跳笔记/xhs）+ 选取的原文摘录**（`_local_excerpt` 截命中处原文，不改写不概括）；
  **链接不进正文**，只在**复制结果**时按设置附上「正文 + 本地路径 + xhs链接」。
  设置新增「回答形态」：用模型挑摘录(默认关)、摘录字数、复制附 xhs / 本地链接开关、本地链接形式
  （obsidian:// 深链 / [[wikilink]] / vault 路径）。ask.answer 返回 `kind:"cards"` + results[{id,title,cover,note,url,excerpt}]；
  github/links 意图仍走 markdown。DEFAULT_ANSWER_PROMPT 改成「只挑原文摘录、输出 JSON、不分析」（仅 useModel 时用）。

测试：test_ask 的 qa 用例改成卡片（默认无模型 / 开模型挑摘录 / 模型失败退本地）；全套 **133 passed + node PASS**。

## 2026-09-16 反馈批 2（Owner 5 条）

1. **URL 尾巴粘中文识别不出**（真 bug）：分享文案常把「…&xsec_source=pc_share增加的内容」中文直接粘在链接后，
   `URL_RE`（xhs.py）+ 插件 cleanLinks 正则原来不在 CJK 处截断 → 把中文吞进 URL、整条废掉。已给两处正则
   加 CJK / 中文标点 / 全角区排除。实测作者那条 rednote 粘尾链接现在正确截断 + 清参数 + token 完整。
2. **附件短链留言很烦**（图1）：投喂时附言只是分享链接 → 之前在留言层留一条 `「日期 人」<短链>` 的 cmt1 噪音。
   `render._is_link_only` 判定「去掉 URL 和小红书模板句后没剩真话」就不生成 cmt1（留言层留给真正的话）。
3. **卡片 hover 浮框**（图2 那个带尖角的「悬浮的点的字」）：真来源是 **Obsidian 把 `aria-label` 渲染成 tooltip**，
   上轮删 `card.title` 不够——已把卡片 aria-label 也去掉。
4. **右键删除 + 多选删除收藏**（作者要的）：新 `python -m link_brain delete <id...>`（remove.py：删可见笔记 +
   对象目录 + 索引行，外键 cascade，删完顺手重建目录）+ 插件 `deleteItems`。目录页：右键出小菜单
   （编辑标签 / 删除收藏）、toolbar「多选」进多选模式（点卡=勾选、选中描边、「删除选中」批量），
   删除走 window.confirm 二次确认、删完本地从 items 摘掉即时重渲染。**导入按钮保留**（作者上轮说原本挺好）。
5. **检索失败要有 error**：`/问AI` 失败从一行小字改成醒目 error 框（`.lbc-ai-error`，标题「⚠ 检索失败」+
   原因提示「文本 AI 未配置/不通、后端未起」+ 问题保留可重试）。

测试：新 `test_remove.py`（delete 删文件+索引 / 删不存在 / URL 粘中文截断 / catch 认粘尾链接 / 链接-only 附言不留 cmt1）；
`test_catch.py` 已有 rednote 断言；cjs 补 deleteItems 解析。全套 **132 passed + node PASS**。main.js 同步 vault、目录重建。

## 2026-09-16 修正批（Owner 反馈）

- **「+ 导入」按钮恢复**：上一轮误把它从目录页拿掉了，Owner 说原本挺好——已还回 toolbar（连旧插件实例
  缺 openImportModal 时 disable/enable 恢复的逻辑一起）。
- **去掉卡片悬浮 tooltip**：删了 `card.title`（那个 hover 时冒出来带尖角的浮框，作者不要）。
- **补掉真正的漏：catch.py 的 `XHS_HOSTS` 缺 rednote.com**——作者的分享链接大多是 rednote 域，之前
  JS 放行了但 catch 检测不到、投喂得 0 条。已加 `rednote.com`（`test_catch.py` 加断言锁住）。
  （SHORTLINK_HOSTS 只管 xhslink 短链、不用动；xhs.py 的 NOTE_ID_RE 本就认 /discovery/item/。）
- **每晚自动收藏核对无碍**：`XhsFavSync` 计划任务 Ready、昨晚 04:00 跑成功(result=0)、今晚 04:00 再跑；
  夜跑脚本 `清 slate → sync-favorites --extract → catalog 重建 → 附件缺字节质量闸`。我这几轮没碰 favorites.py，
  catalog/llm 改动全 fail-open 兼容，这条链没被连累。

## 2026-09-16 目录大类筛选 + URL 清洗规范 + 导入进度条（本轮追加）

Owner 追加的一批 UI/清洗需求，都做完：
- **URL 清洗按规范**（作者写的 spec）：`xhs.clean_url` / `clean_share_text`（新）+ CLI `python -m link_brain clean`——
  短链 `xhslink.cn/.com` **跟随 redirect 换最终长链**、保留 host+path 原样（不改 /explore、/discovery/item）、
  query 只留 `xsec_token`/`xsec_source`（source/xhsshare/app_platform/share_id/track_code/apptime/author_share/shareRedId 全删）、
  `xsec_token` 完整不截断、**没 token 就如实标 has_token=False 绝不拼裸 note_id**。插件 `cleanLinks` 白名单**补上 rednote.com**
  （作者的分享链接大多是这个域，之前被丢）；「清洗链接」按钮改走 Python（真展开短链）。
- **目录页大类筛选条回来了**（09-16「收藏墙调整」把它藏了）：`catalog-view.js` 顶部小红书式 tab，
  **灰竖线 `│` 分隔**（`.lbc-cat-sep` 用 border 色），多选=**「或」**（命中任一大类即显示），「全部」清空。
  数据用 catalog-data.json 已有的 `cats_order` + 每篇 `cats`。
- **隐藏「+ 导入」按钮**（作者要的）：目录页不再放导入入口（导入仍在命令面板/ribbon/设置里）。
- **导入进度条**：ImportModal 加动态进度条（`importText` 多一个 progress 回调，逐条 done/total 填充）。
- **设置页可编辑大类**：文本框「名称: 关键词1, 关键词2」逐行（好编辑），「载入当前大类」按钮读
  `catalog --print-cats`、「清空用内置」、「重建目录使其生效」三个按钮 + 提示（改完要重建才生效）。
  存 data.json 的 `catalogCats`；`catalog.effective_big_cats()` 读它、空则用内置 `BIG_CATS`（fail-open）。

测试：`test_ask.py` 追加 5 例（clean_url 只留 token+source / 无 token 不伪造 / 跟随短链 / clean_share_text 去重+白名单 /
大类覆盖）；`test_catalog_interactions.cjs` 补 rednote 清洗、parseCatsText/serializeCats、进度回调、expandAndCleanLinks，
删掉已移除的导入按钮那段。全套 **126 passed + node PASS**。main.js 同步 vault、目录已重建（cats_order 12 类）。

## 2026-09-16 知识库 /问AI + 插件设置 + 开源移植（本轮做完）

**/问AI 真接模型了**（不再是「未接入」占位）：
- 后端 `link_brain/ask.py`（新，CLI `python -m link_brain ask "<问题>"`，输出一行 JSON）：
  读整个本地 `catalog-data.json` **自己重新检索**（不依赖页面传来的 shown），只把挑出的少量片段送模型。
  **先规则后模型**：`提取github地址` / `所有…链接` 纯本地出（0 token，给真实计数 + 完整可点链接列表）；
  普通问题可选一次小模型扩检索词 → OR 召回排序 → 取 topK(8) 篇、每篇 ≤fragChars(800) 字、
  总输入 ≤totalCharLimit(8000) 字 → 一次回答。模型调用复用 `llm.call_media_text`（media 模式）
  或自定义 HTTP（httpx，OpenAI 兼容）。实跑 156 篇：`提取github地址` 出 5 个真实地址；
  `AI记忆系统相关…` 命中 20 篇、送 8 篇、返回结构化 markdown（笔记出处 + URL + 分析）。
- 插件 `answerArchive({question})` 改成薄壳：spawn `ask` → 解析 JSON → 用 Obsidian `MarkdownRenderer`
  渲染（`[[笔记]]` / `[原文](url)` 可点）+ **一键复制完整 markdown**（复制不重调模型）+ 材料/命中计数 + usage；
  配了 TTS 才出现「🔊 朗读」。只点「提问」才发请求，打字不花 token。
- **插件设置页**（`LinkBrainSettingTab`）：文本AI（media / 自定义HTTP：endpoint/model/key/maxTokens）、
  识图OCR（cmx/qwen 通路，接 `vision.py`）、TTS（endpoint/model/key/voice）、两类提示词（摘要 / 搜索回答，
  各带默认与恢复）、检索/token 上限。每条接口有「测试」按钮走真实最小调用（`selftest text|ocr` + TTS 朗读），
  **不做空壳**。数据只落 `vault/.obsidian/plugins/link-brain-actions/data.json`（gitignore，key 不进仓/不打印）。
- **摘要提示词真接 `llm.py`**：`extract` 读 data.json 的 `prompts.summary`，留空用内置 INSTRUCTION（fail-open）。

**开源移植（Owner：本来接本机，现在准备开源）**：4 处硬编码本机路径全改成「env 覆盖 + 作者本机兜底」——
`LINK_BRAIN_MEDIA_PY`（llm/vision）、`LINK_BRAIN_AB_PROFILE_PREFS`（attachments 的 agent-browser 小号登录 profile）；
`favorites.py` 的 favdump/profile 本就 env 可覆盖。审计确认 git **没跟踪任何 data.json/key/cookie/vault**。
清单写进 README「本机依赖与环境变量」。没有 media.py 的用户走插件「自定义 HTTP」，浏览器登录/收藏是可选重活。

测试：`tests/test_ask.py`（8 个网络无关：切词/召回/意图/github&links 本地 only/qa 片段限量/模型失败仍列笔记）；
`test_catalog_interactions.cjs` 补 answerArchive 解析 + 设置默认；全套 **121 passed** + node PASS。
main.js 已同步 vault，目录已 `catalog` 重建。**待 Owner 实机**：在插件设置里配好接口（或用默认 media），
开「小红书收藏目录.md」→ 搜索框输 `/问题` 点「提问」验证回答 + 复制。

## 最新交接 2026-09-16

- Owner 追加：AI 回答区支持一键复制完整 Markdown 回答及链接，成功/失败反馈；待随 AI 回答功能实现，详见 TASKBOOK 顶部第7项。

- Owner 提醒额度约剩30%，允许未完工作交其他模型。完整可执行交接放 docs/TASKBOOK.md 顶部。
- 本轮：导入按钮改直调+旧插件恢复+可见错误；目录减密度增加留白；本地数据补原文和真实 GitHub URL（与模型链接线索分开）。源插件已同步 vault，目录已生成。
- 已测：4 个 catalog 测试、node 交互测试（含导入按钮恢复 mock）。未实机验收按钮/视觉。
- 未做：answerArchive 真正接模型；设置页 OCR/识图/TTS/文本接口和两类提示词。当前 / 面板仍未接 AI，不能当作已完成。

## 2026-09-16 目录与导入交互

- 修复 Owner 误清空目录 cssclasses 引起的限宽；重建恢复 lb-catalog，脚本也补 class，目录隐藏属性和文件内联标题。
- 卡片底部显示归档时点赞数；顶部显示目录更新时间；全部/今日新增切换按本地日期过滤。
- 普通搜索支持拼音近似、中文漏字；# 按标签查询（多个标签 OR）；/ 打开 AI 回答面板。
- AI 未接服务：未来插件 `answerArchive({question, items})` 返回文本即可接入，当前页面如实显示未接入。
- 导入插件新增弹窗和批量导入；清洗分享文案、去重、保留 xsec_token，stdout 独立解析；投喂页去掉重复一级标题，导入结果逐条转换，失败保留 URL。
- 正文右栏作者固定，标题/正文/评论独立滚动；单图隐藏原生翻页箭头。已全量生成 156 篇，插件同步至 vault。
- 验证：32 个相关 Python 测试通过；node tests/test_catalog_interactions.cjs 通过。实机截图两次报 SetIsBorderRequired 不支持此接口；已发送重载指令，视觉和真实联网批量导入尚未验收。

## 2026-09-16 收藏墙调整

- 目录隐藏分类条和卡片标签，封面圆角、透明卡片底、标题两行、作者日期弱化，列宽约 210px 随容器调整，解除目录阅读限宽。
- 本地模糊检索覆盖标题、完整概要、正文和当前属性标签；支持分词、非连续字串和英文单字符拼写近似，非 AI 语义检索。
- 右键卡片编辑 tags，直接写回笔记属性；重渲染保留用户标签删除/清空，目录打开时读取 Dataview 当前属性。
- 当前未做其他软件导入；Obsidian 实际窗口铺满效果仍待实机确认。

current_lot: 4
current_main: 5330cbb  # catch + 报警 + 实机反馈那批（docs 提交在它后面）
repo_path: D:\LIGHT WEB ARCHIEVE

## 已真实通过

### Lot 0
- CLI 骨架、FORMAT、公开仓库忽略规则已完成。

### Lot 1
- 小红书 URL/短链/分享文本 → MCP → 不可变 RAW；正文、图片、评论、视频封面等已落盘。

### Lot 2
- SQLite 去重、HIT、refresh、read/search/reindex 已完成。

### Lot 3
- vision OCR、单篇人类 Obsidian note、`derived/agent.md`、rerender 保留手写 comments 层已完成。

### Lot 3b / Issue #2：Obsidian 人类版 UI
当前以 **稳定、可读的人类版** 为准，不继续堆交互实验。

当前保留：
- 宽 note pane：左图右文；pane 变窄、桌面侧栏挤压或手机端：自动单栏。
- 多图：一屏一张的横向 `scroll-snap`，不做缩略图墙。
- 顶部作者：恢复早期简单的紫色圆点 + 作者名，不显示作者 badge，不给每个评论人生成彩色头像。
- 原站评论：不显示日期、地点、总评论数量；评论人名灰色弱化；评论正文优先楷体；楼中楼用轻缩进 + 淡竖线。
- 标签：保留小红书式行内 `#话题`，不使用胶囊底色。
- Reading View + Live Preview 都应用 `.xhs-note` 样式；机器 metadata 与 marker 行继续隐藏。
- `render` 会同步仓库 `link_brain/assets/link-brain.css` 到 vault snippet，避免本地旧 CSS 不更新。

### 本轮明确回滚 / 暂不做
以下实验在 Obsidian 实机上产生错误或体验变差，已经从当前 `main` 撤掉，不应被后续实现误认为当前需求：
- radio/label 图片切页控制。
- 用页内 anchor 实现的左右箭头跳转。
- 双击图片打开小红书网页。
- 帖子作者 `作者` badge。
- 每个评论人的随机/哈希彩色头像。
- 评论区独立滚动、图片/正文强制固定的实验布局。

原因：箭头/切图在 Obsidian 中出现错误跳转，双击外链也受 Obsidian/小红书网页行为影响。当前优先恢复稳定阅读体验。

当前恢复基线来自 `a1f6f3b36a8a69796811f59371238fcd96b109dd` 的 UI 状态；`main` 在此基础上只保留小红书式行内标签，当前提交为 `e80245a60d7c01044fc8d70cea508ffea5ec02e4`。

### Lot 4：小模型派生
- `llm.py`：正文 + 图片 OCR + 带编号评论 → `media.py text`（qwen3.7-flash）→ 固定 JSON →
  schema 校验（失败重试 1 次）→ `derived/extracted.json`。只读本地文件，不重抓网页。
- 概要 / 要点回填 `derived/agent.md`；`read --brief` 优先用模型概要；抽取失败写"（未生成）"，不阻断。
- 标签按 `docs/tag-vocab.yaml`（20 个常用词）归一后并进可见 md 的 `tags:`，**只增不减**。
- 顺手补的两个数据保护：可见 md 的 frontmatter 改用 YAML 解析（Obsidian 会把 `tags: [a, b]`
  改写成块状列表，旧的正则版本读不到、会把 Owner 手写 tag 弄丢）；非 `cssclasses/tags/link_brain`
  的键当作 Owner 手写，rerender 原样保留。
- 模型输出全程当不可信数据：非 http(s) 的"链接"降级成线索、标签只留 Obsidian 合法字符、
  评论编号必须在输入里出现过、渲染前 HTML 转义。`tests/test_llm.py` 里有端到端注入用例。
- 模型 id / 价格在 `link_brain/assets/llm-config.yaml`（不写死在代码里）。
- 5 条样本实跑：JSON 一次成功 5/5，单条平均估算成本 $0.000125，见 `docs/BENCH.md`。
  D 条（原帖没有裸 URL）确实被点出了 `Yinglianchun/Ombre-Brain`。

### 附件（2026-09-04，Owner 点名的最高优先级）
- **元数据这一半做完了，游客可达、没动登录态。** 笔记网页版 SSR 的
  `__INITIAL_STATE__...note.relatedFile` 有 `docId` / 名字 / 页数 / 下载数，MCP 不返回它。
  `ingest` 现在顺手 GET 一次笔记页（`xhs.fetch_related_file`），结果落 `raw/vNNNN/web_raw.json`，
  写成 `attachments[].status="metadata_only"`，人看的笔记里出现一行 📎 卡片，agent.md 的「外链」也带上。
- 顺带修掉了老启发式的误报：网页探测成功且没有 `relatedFile` = 这篇确实没挂文件；
  但页面 200 却没有这条笔记（登录墙/已删/占位页）算探测失败，退回正文线索。
- 样本 A 已 `--refresh` 出 `v0002`（v0001 字节不变），`附件=metadata_only`，
  拿到 `p模式教程-机教版.pdf` / 19 页 / docId `7658854832003020032`。
- **字节也拿到了（2026-09-04 当天打通）**：`python -m link_brain attachments <item_id>` 用
  agent-browser 的小号登录态开 headed 浏览器点下载，字节落对象级 `attachments/`，
  写 `attachments.json`（doc_id / sha256 / 大小），`meta.attachments_status=downloaded`，
  可见 md 的 📎 变成指向本地文件。**`raw/vNNNN/` 一个字节不动。**
- 样本 A 实测：`p模式教程-机教版.pdf` 1,436,001 字节，自动下的 sha256 与手工点击下载完全一致。
- 踩到并记进 `docs/POC-xiaohongshu.md` 第 4b 节的坑：headless 下载 POST 会挂死（必须 headed）、
  Chrome“问保存位置”会让自动点击变成取消、`open <url>` 在登录态小红书页面永不返回、
  Windows 上 `subprocess.run(capture_output, timeout)` 杀不掉 `.cmd` 的子孙进程会假超时。

### 给主模型的摘要通路（2026-09-04，STATE 上一版「下一步 1」）
- `catch "<消息全文>" --origin tg|cmx|cc --actor human`：自己从消息里找小红书链接
  （`xhs.URL_RE` + host 白名单 `xiaohongshu.com`/`xhslink.cn`/`xhslink.com`）→ 逐条 `ingest`
  （命中索引就是 HIT，不联网）→ **stdout 只有一行 JSON**，日志全在 stderr。
  没链接就是 `{"found": 0, "items": []}`，零成本。同一篇在一条消息里出现两次只算一条。
- item 字段：`item_id / status(new|hit|error) / title / summary / tags / kind /
  visible_note / agent_md / attachments / url`，路径全是绝对路径。整条消息当 `--note` 传下去。
  `summary` 用 `derived/extracted.json` 的小模型概要，没有退回正文前 120 字（`--extract` 才花钱调模型）。
- 一条链接抓挂了只让那条变成 `status=error`（带 `error` 文本），其余照常，退出码 1、JSON 照样打全。
- 顺手加了 `read --brief --json`（同一份 item 结构，没有 status 键）、`read --full --json`
  （带整篇 agent.md 的 `markdown`）、`search --json`（只查 SQLite，所以 summary 是正文前 120 字）。
- **不做 HTTP / MCP 服务**（硬约束 8）：TG/CMX 就是 Bash 直调 CLI。结构写死在 `docs/FORMAT.md` §10。
- 机器可读输出走 `read.dump_json`，直接写 stdout 的 UTF-8 字节：Windows 控制台是 GBK，
  `print()` 碰到标题里的 emoji（如「无线水吧台‼️」）会 UnicodeEncodeError 让调用方拿到崩溃而不是 JSON。
  人看的那几条 print 也顺手降成 `errors="replace"`（在 `cli.main` 里），不改编码、中文照常。
- `tests/test_catch.py`：链接检测/白名单、无链接零成本、new→hit 不联网、一条消息两个同篇算一条、
  抓失败仍是合法 JSON、`--json` 三条通路。全套 78 个测试绿。

### 附件链接回归修复（2026-09-04，Owner 实机报的）
- 症状：上个版本的 📎 点得开，附件字节下下来之后点不开了。
- 真因：字节下下来后 href 从 `https://www.xiaohongshu.com/file/<docId>` 换成了本地相对路径，
  而**裸 HTML 里的 `<a href="../../_archive/…">` Obsidian 一律当外部 URL**，本地文件打不开。
  `<img src>` 能显示是另一条通路，别拿它当反证。跟 Lot 3b 第 2 条「原图链接要放 HTML 块外面」同一个坑。
- 修法：`render._attachments_md` 取代 `_attachments_html`，附件行改成 content 层里、
  HTML 容器**外面**的一行 Markdown——本地文件 `📎 [[_archive/…/attachments/x.pdf|x.pdf（19 页 · 已存本地）]]`，
  只有元数据的仍是普通 Markdown 链接指原站。5 篇已 `render --all` 重渲染过。
  **等 Owner 在 Obsidian 里点一下确认。**

### 评论区图片（Owner 问的）
- 现在拿不到，**不是解析漏了**：MCP `get_feed_detail` 返回的评论对象只有
  `id/noteId/content/likeCount/createTime/ipLocation/liked/userInfo/subCommentCount/subComments/showTags`，
  64 条评论里 `pictures`/`picture`/`image` 一个键都没有；全库 6 份 manifest 的 `comment_image` 数都是 0。
- 下载通路其实早写好了（`ingest.download_media` 认 `comment_image` role），数据源一给字段就自动下。
- 真要拿到只能照附件那条路：agent-browser 小号登录态开 headed 浏览器抓评论区（硬约束 10 允许）。
  是独立一个 Lot 的量，且会弹窗口打扰 Owner —— **等 Owner 点头再排**。

### Owner 实机反馈这一轮（2026-09-04 夜 → 09-05）
- **附件点不开**（作者报的）：真因是裸 HTML 里的 `<a href="../../_archive/…">`——Obsidian 一律当外部
  URL，本地文件打不开；`<img src>` 能显示是另一条通路，别拿它当反证。现在附件/原文/机读版是
  content 层最上面一个 callout（`> [!link-brain-file]`，CSS `data-callout="link-brain-file"`），
  **必须在 HTML 容器外面**，本地文件用 `[[vault 路径]]`。
- 那条灰字长这样：`原文 · 机读版 · 附件`。「机读版」直接进 `derived/agent.md`（作者说在 Obsidian 里
  看不到机读视角）。样式按作者要求：**没有灰框、字是灰的**，不写 📎 字符，悬停才变强调色。
- **文件名去掉 `__<id8>`**（作者原话「__080119fe 就这些别写」）。撞名才退回带后缀：判断读对方
  frontmatter 的 `link_brain.item_id`，Owner 手写的同名老文件绝不覆盖。同一对象有两份 md 时
  `merge_existing` 把 tag / 作者手写的 frontmatter 键 / 留言层并起来再删旧的
  （`家克…` 那篇的 `time/finder/from/comment` 就是这么保住的）。
- **收藏链接的形状**：从主页/收藏页复制出来是 `/user/profile/<作者id>/<note_id>`，
  老正则一条都解不出来（前面那截是作者 id）。已加分支 + 回归测试。

### 报警：出事不许不知不觉挂着跑（2026-09-05）
- 三类分开：`AccountBlockedError`（登录态失效/验证码/限流）、`ServiceDownError`（18060 或它的
  浏览器起不来/连不上）、普通 `AdapterError`（这篇没了，批量继续）。前两类 → 退出码 **5** + 报警 + 停车。
- `link_brain/alert.py` 只认环境变量 `LINK_BRAIN_ALERT_CMD`（stdin 收 UTF-8 JSON），
  **公开仓里没有任何推送地址/key**。本机出口是 `cyberlink\Fluffy-SelfHood\tools\scripts\lwa-alert.py`
  = Bark（`bark.mjs`，key 在 `~/.bark/config.json`）+ TG（`tg-mirror.py --send --force`，
  末尾写「Fable 不用处理」）。两条都实测通过。
- anyio 把 `ConnectError` 包进 `ExceptionGroup`，`str()` 只剩「unhandled errors in a TaskGroup」——
  要 `xhs.flatten_exc` 摊开子异常才认得出"连不上 18060"。
- **18060 挂掉的真因是本机内存**，不是掉登录也不是风控：它每次调用都新开一个 Chrome，
  可用物理内存 <1G 时高发 `[launcher] Failed to get the debug url`（2026-09-04 夜实测：
  0.5–0.9G 时连挂 14 条）。所以 ingest 对 ServiceDown **先退避重试 3 次（20s/60s）** 再停车；
  批量脚本另加内存闸（<1.4G 就等）。重启服务只是治标。

### Owner 的 31 条收藏（2026-09-04 夜）
- 源文件 `%USERPROFILE%\Downloads\_.md`，31 条去重后 31 篇。第一轮 17 篇成功落盘，
  14 篇卡在上面那个内存问题；补抓脚本带内存闸在等（会自己跑完再统一 `render --all --extract`）。
- 有附件（`metadata_only`）的 7 篇；只有 P 模式那篇的字节已经在本地。
- `vault/Web/Xiaohongshu/` 里有一个 `20260904-文档体系整理-裁决.md` 不是归档产物，是别的会话丢进来的
  cyberlink 文档，没敢动，等 Owner 处置。

### 2026-09-05 凌晨这一轮做完的
- 31 条收藏全部补抓完（30 篇落盘，`6a74946c…` 那条每次都在 MCP 侧 300s 超时，单独挂着）。
- 附件字节 10 个已下（含 4 个 .docx）；`pdf2md` 把 8 个 PDF 转成 `derived/attachments/<doc_id>.md`，
  坏字形全部 0%——只有子集化字体那份走了逐页 OCR，其余直接抽文字层。
- 原文链接带 `xsec_token`（裸 canonical 会 404，实测验过）；顶部灰字变成
  `原文 · 机读版 · 附件 · 全文`。
- **布局折腾了两轮最后回滚**：想把正文从 HTML 搬出来变 Markdown（为了能划 `==重点==`），
  试过 float、也试过把 grid 建到 sizer 上，Owner 实机两次都说更差，最后 `git checkout 62c9024`
  整体回到作者认可的那版（`.lb-cols` 两栏 grid + 图片 sticky + 正文在 `.lb-detail` 里）。
  **教训写在这里，别再重蹈**：正文一旦是 Markdown，它在 DOM 里必然是 sizer 的直接子节点
  （Obsidian 遇空行闭合 HTML 块），两栏只能靠 sizer 级 grid / float 兜，视觉细节对不齐；
  真要划重点得走 `<mark>` 这条不碰布局的路。
  - **2026-09-15 更新（Owner 拍板，别当回归改回去）**：上面这套 float + 正文 Markdown 已被**刻意换掉**。
    需求：图片左栏 sticky 固定；**作者在正文上方**（右栏顶部，随页滚动）；正文+评论右栏可滑。做法：整块
    `.lb-note` 改成一个**连续 HTML 块（内部无空行）**——`.lb-side`(只有图片) + `.lb-main`(作者→正文→评论)，
    CSS 用 grid（48.5% 1fr）+ `.lb-side{position:sticky}`；**正文从 Markdown 改成 HTML `<p>`**
    （`render._body_html`），因为 Markdown 一遇空行就把容器闭合、两栏立不住（这正是当年 float 的根因）。
    手机宽(600px)收单栏。**全文搜索不受影响**（搜的是文件文本）。
  - **高亮已实现（`<mark>`）**：正文转 HTML 后原生 `==` 不生效，改走 `<mark>`。`highlight <item_id> "原文片段"
    [--remove]` 加/去一处高亮（`render.set_highlight`）；marks 存在 md 里，每次 render 由 `collect_highlights`
    /`reapply_highlights` 从上一版收集、原样贴回，自持久（作者在源码模式手写的 `<mark>` 也认，兼容旧 `==`）。
  - `tests/test_ui_render.py`/`test_render.py`/`test_cli.py` 已同步断言。已 `render --all` 全量重渲染。
  过程中量到两条硬知识：**元素响应不了自己的容器查询**（sizer 自己当容器时 display 改不动、
  子节点规则却生效）；老 `auto-fit(minmax(390px,1fr))` 在 795px 仍是两栏，断点别定在 700/800。

### Lot 6：收藏同步（2026-09-07，✅ 实机验收通过 —— momo 10 条私密收藏全部归档）
- **实机结果**：`python -m link_brain sync-favorites` → `synced=10`（new 9 + hit 1），`vault/Web/Xiaohongshu/` 落 9 篇新收藏 md（各带图片 + 前10楼评论 + 楼中楼 + OCR）。
- **两个关键修**才跑通：① `fetch_detail` 默认改 `full_comments=False`（只前 10 楼+楼中楼；热门笔记滚全评论区在本机负载下超时，Owner 拍板评论主体够）；② streamablehttp 要同时设 `sse_read_timeout`（原来只设 timeout，SSE 响应仍卡 300s）。
- **僵尸浏览器**：18060 每请求开浏览器，残留 chrome 堆积会 `Failed to get the debug url`——干净 slate 就好；nightly 任务开头结尾各清一次。
- **卡了很久的真卡点已解**：`user_profile(tab="fav")` 对私密收藏只回游客视图（`feeds:null`），
  MCP 无法读私密收藏。解法不是 MCP：外部读取器 `favdump.exe`（在 `%USERPROFILE%\.xiaohongshu-mcp`，
  Codex 的 persistent-profile 方案 + 客户端路由点侧边栏「我」→ 收藏 tab）**已实测读到 momo 10 条
  私密收藏**（`guest:false / privacyWall:false`），并且**扫一次后跨无扫码重启持久**
  （headless 连开两次都读到，exit 0）。**关键：读收藏必须 `XHS_HOST=https://www.xiaohongshu.com`**——
  rednote.com 的 web_session 在登录浏览器关掉后被服务端作废，只有 xiaohongshu.com 的会话持久。
- `link_brain/favorites.py`：`fetch_favorites()` subprocess 调 favdump（可用 `LINK_BRAIN_FAVDUMP` /
  `XHS_FAV_HOST` / `XHS_FAV_PROFILE` 覆盖）→ 逐条走**和 `catch` 一样的** `ingest_url(ingest_kind="favorite")`：
  命中索引就是 HIT（不联网、不下载，硬约束 7 去重只认 `xiaohongshu:<note_id>`），未命中才连 18060。
  ServiceDown / 未登录（favdump 退出码 3）→ 停车 + 报警（复用 `alert.py`，公开仓不含推送地址）。
  stdout 只一个 JSON `{"favorites":N,"synced":M,"items":[...]}`，退出码 0/1/5 同 `catch`。
- `sync-favorites --limit N [--extract] [--actor]` 已接进 CLI；`tests/test_favorites.py` 5 个网络无关
  用例（全量遍历、note_id 去重、ServiceDown 停车+报警、未登录整批 blocked、CLI 派发）全绿；
  `python -m pytest -q` 全套 83 个绿。
- **✅ 整批实机通过（2026-09-07 17:xx）**：`sync-favorites` `synced=10`（new 9 + hit 1），9 篇新收藏 md 落 `vault/Web/Xiaohongshu/`，已归档的报 HIT 不重抓。见上「Lot 6」节的两个关键修。
- **每晚调度已挂**（仓库外）：Windows 计划任务 `XhsFavSync` 每天 04:00 跑 `xhs-fav-sync.ps1`（清 slate → sync-favorites → 掉登录才 Bark/TG 报警），脚本在 `%USERPROFILE%\.xiaohongshu-mcp\xhs-fav-sync.ps1`，日志 `~\.xiaohongshu-mcp\fav-sync.log`。

## 已知缺口

- 图片左右箭头暂不作为稳定功能；当前主要用横向滚动 / 触控滑动切图。
- 复杂评论数据仍受 MCP 返回结构限制；V1 不为了 UI 自建额外小红书抓取器。
- 评论图如 MCP 未返回对应媒体字段则无法补抓。
- 附件下载依赖 agent-browser profile 里的**小号登录态**；那个登录掉了就要重扫
  （主号绝不能扫这个 profile——会顶掉 18060 MCP / TG 端，2026-09-04 实际发生过一次）。
- 附件下载要开 headed 浏览器，会在屏幕上弹窗口，跑批量时会打扰 Owner。
- `inbox / resolve / comment` 尚未完成。
- `catch` 只在**第一次**归档时把消息写成留言 cmt1；已经归档过的（HIT）那条消息只进 relations 表，
  不会追加到可见 md 的留言层——那是 Lot 5 `comment` 的活，等 Lot 5 一起接。
- 评论区图片全库为 0，MCP 不返回该字段（见上）。
- PDF 附件还没转成 md。通路是现成的（`media.py pdf`，本地 pymupdf + 扫描页走 CMX OCR），
  但实测 `p模式教程-机教版.pdf` 的文字层字形映射是坏的（人→⼈、：→9、括号→df，子集化字体），
  这类必须退回「页面渲成图 → OCR」。判据用康熙部首 / CJK 兼容区字符占比。
- 附件字节要 headed 浏览器，批量下会在屏幕上弹窗打扰 Owner；还没接进 ingest 自动跑。
- BENCH.md 的「漏正文 / 误删细节 / 广告当信息」三列还空着，等 Owner 人工判定；样本补到 20 条后要重跑。
- token 数是字符估算（`media.py text` 不回传 usage），只能横向比较，不是账单。
- 广告/噪音判定偏激进（C 条 19 条评论标了 12 条噪音）；只影响 agent.md 标注，不删内容。
- 小红书原 hashtag 里带空格的（如 `Operit AI`）仍原样写进 `tags:`，Obsidian 认不了这种 tag；
  只清洗了小模型给的标签，没动原帖的（改原帖 hashtag 会动到 Owner 已有的文件）。
- `vault/Web/Xiaohongshu/家克喜欢催人，我将用魔法打败魔法.md`（没有 `__<id8>` 后缀那个）是
  旧命名留下的重复文件，里面有 Owner 手写的 `time/finder/from/comment`。没敢动，等 Owner 决定
  是并进正式那篇还是删掉。
- Owner Windows 上 Git 已安装，但普通 PowerShell 的 PATH 仍可能找不到 `git`；必要时临时使用 `C:\Program Files\Git\cmd\git.exe`。

## 下一步

按这个顺序做，都不需要再问 Owner 要决定（作者 2026-09-05 凌晨已经拍完板）。

1. **Lot 5 留言层**（主线最后一块）：`comment / inbox / resolve` + `scripts/smoke.py`；
   顺带把 `catch` 在 HIT 时把新消息追加成留言接上（现在只进 relations 表）。
2. **Lot 7 评论图补抓**（Owner 已批，规格见 `docs/TASKBOOK.md` Lot 7）：MCP 没有那个字段，
   走 agent-browser 小号登录态读页面 DOM 拿 URL、httpx 下字节，落**对象级** `comment-media/`，
   不碰已封存的 `raw/`。
3. ~~**目录页 / OB 首页瀑布流**~~ **✅ 代码已做（2026-09-15），改法推翻了 09-07 的方案，等 Owner 装 Dataview 实机验**：
   - **09-15 Owner 拍板：组织轴改成 tag，不是 category 文件夹分组**。理由：文件夹一条笔记只能进一个夹子、
     丢多维信息，移文件还是破坏性的（E2N 就得靠「只在子目录移、不删正文」自保）；tag 不动文件、能加减组合、
     贴合作者习惯、给以后 AI 模糊搜索留轴。**tag 本来就在每篇 frontmatter 里**（Lot 4），直接拿来当筛选轴，
     不再动 `llm.py` 加 category。**上面那套固定分类清单作废，别再照它做。**
   - `catalog.py` 重写成：Python 出 `_archive/catalog-data.json`（封面取 manifest 第一张成功图、
     tag 读可见笔记 frontmatter、概要读 extracted.json、💬/📎/日期/kind 全带），md 页面 `小红书收藏目录.md`
     是一段 **dataviewjs**（读那个 JSON 渲染封面瀑布流 + 点标签**加/减**筛选 + 搜索框；样式 JS 自注入、
     卡片点击用 `openLinkText` 开笔记——绕开「裸 HTML a href 打不开本地笔记」和「md 不跑 script」两个坑）。
   - 硬约束 #8「不做 Obsidian 插件」不违反：用的是**用户装的** Dataview 社区插件，不是自研插件。
   - 实跑 156 篇：全有封面 + tag（1097 个唯一 tag，chip 条按热度显示 top 28、其余折「更多」）；
     `tests/test_catalog.py` 3 个网络无关用例绿，全套仍全绿。
   - **差 Owner 一步（待作者验）**：OB 里装 **Dataview** 插件 + 其设置里打开 **Enable JavaScript Queries**，
     打开 `小红书收藏目录.md` 看封面墙、点标签实时筛。没装/没开 JS 时页面显示的是 dataviewjs 源码。
4. **docx → 文本**：4 个附件是 .docx，`pdf2md` 只吃 PDF。通路加进
   `Fluffy-SelfHood/tools/scripts/media.py`（硬约束 3：不自研，和 pdf 一条路），再让 `pdf2md` 认 .docx。
5. ~~**Lot 6 收藏同步**~~ **代码+读取已通，只差整批实机验收**（见上「Lot 6」节）：
   `get_my_profile(tab="fav")` 走不通（私密收藏回游客视图），已改用外部 `favdump.exe`
   （persistent profile + 客户端路由）。差的一步：机器有 RAM 余量时跑一次
   `python -m link_brain sync-favorites` 落至少 1 篇 md，然后把它挂进每晚调度（仓库外）。
6. **附件自动接线**：ingest 发现 `metadata_only` 就自动下一次字节；批量用 `--no-browser` 跳过 +
   结尾汇总缺哪几篇。
7. **高亮**（等 Owner 说做才做）：唯一可行的是 `<mark>` 这条**不碰布局**的路——给一条命令把作者选中的
   句子写进 content 层，rerender 时按原文匹配贴回去。**不要**再为了高亮去动两栏布局（今晚栽了两次）。
8. **作者头像本地化**（Owner 2026-09-05 看着那个圆点"有点怪"）：`source.json` 的
   `note.author.avatar_url` 一直有（`sns-avatar-qc.rednotecdn.com/avatar/…`），只是没用。
   按附件那套下到**对象级** `author-avatar.<ext>`（不碰已封存的 `raw/`），渲染时优先用它、
   拿不到再退回现在的占位圆点。**别直接在 md 里写远程 URL**——那样每次打开笔记都会去小红书
   CDN 取图，离线看不到、也等于每次阅读都上报一次。
9. Issue #2 的 UI 实机验收：回滚之后再确认一次。
10. `docs/BENCH.md` 最后三列 Owner 说不做 20 条了，以后手工填，不再挡路。

### 明确不做 / 不用管（Owner 2026-09-05 拍板）
- `6a74946c…` 那条笔记每次抓都 300s 超时——**不用管**，别再花时间查。
- `vault/Web/Xiaohongshu/20260904-文档体系整理-裁决.md`（别的会话丢进来的 cyberlink 文档）
  ——**不用管**，别动它。

- 2026-10-27：登录持久化/身份复核修复在 fix/session-policy-1027；离线测试记录见 docs/login-session-policy-1027.md。未部署、未操作真实账号；完整 Reader 补丁导回待验收确认。

- 2026-10-28：登录策略已部署；用户扫码后关闭浏览器再查仍登录且身份一致。完整 Reader 补丁已导回并在干净上游应用验证；未清真实 Profile，详情见 docs/login-session-policy-1027.md。

- 2026-10-29：个人 Wiki（feat/personal-wiki-backend）：后端 `link_brain/personal_wiki.py` + `pwiki` CLI；页面 `link_brain/assets/wiki-view.js`（照 design-1028-wiki 设计稿；写盘只经插件 `wikiCall`，每页一条操作队列）；`Wiki.md` 入口、问收藏 / 回收站导航「Wiki」、插件命令「打开个人 Wiki」。GPT（Codex）审了 6 轮，问题都已修；测试 tests/test_personal_wiki_1029.py、tests/test_wiki_view_1029.cjs。真库已导入 20 页（PersonalWiki/）；10-29 02:20 部署 5ca0d32（ff 进 main、插件拷进 vault、catalog 生成 Wiki.md），作者实际用后（10-29 夜）：引用短 id 对不上已修（真库 14 页改成带前缀 id，页面也认短 id）；关系图照 Quartz 改成力导向、可拖、可缩放、悬停高亮、全局图。规格见 docs/WIKI-SPEC.md。以后统一的前端见 docs/WIKI-UNIFY-LATER.md。

- 2026-10-29：`comments <id> --skip/--unskip` 单篇不补开关（eddd2d7）；已 skip xhs-63e0f512（1029 两次 300011 都在这篇）。

- 2026-10-29：B 站收藏同步并行下载 `bilibili sync --workers N`（或 LWA_BILI_WORKERS）：只并行 yt-dlp（瓶颈是单连接拉 CDN 130–430 KB/s），入库仍一条一条；撞 412/429 或断网自动退回一路。

- 2026-11-01：已部署（main 46c2618，00:13）：无标题小红书的标题去掉话题串、文件名不留 #^[]（Obsidian 链接会断成空笔记）；视频没人说话 / 没音轨不再登记问题；目录页「编排 / 管理」并成「···」（菜单里加每行几列）、标题旁三页切换去掉改放搜索框后面「问收藏 · Wiki」、类型去掉图文；瀑布流角标和选中圈一样高；B 站「弹」挪到控制条最左；批注区摘录 = 人 · 时间 + 灰框原文（划重点时刻记 notes.json highlights）；问收藏页头挪进正文栏（COLLECTIONS 下面 目录 · Wiki，去掉「对话」）、目录悬停框改阴影、钉住贴正文、Ctrl 加减调问答字号。没在 Obsidian 里点过（待作者：重载插件后看一眼）。旧的约 20 篇文件名带 #/[] 的笔记还没重渲。

- 2026-11-01 00:33：已部署（main 841138b）：问收藏撤掉 container-type/cqw（Obsidian 里把整页挤成一窄条），页头和目录框对齐、钉住时正文贴着目录、「对话」真隐藏；目录页计数一行「共 N 篇 · 更新」、··· 无框、搜索和「问收藏 | Wiki」并排、专辑收进下拉、视频 | 附件间距；Wiki 右上无框、AI 说法每种 3 个用 | 隔开；批注区一次划的几行合成一条、Obsidian 引用样式、竖线用荧光笔颜色。真 Chromium + Obsidian 1.14.5 CSS 截图核过，没在 Obsidian 里点过（待作者）。

- 2026-11-01 02:10：已部署（main a5c6968）：照设计交接包（Downloads 里的 collections-design-handoff，没进仓库）统一三页页头（字标 + ＋ ｜ 空间切换胶囊 ｜ meta · 历史 · ··· + 1px 墨线；问收藏不要 ＋）；Wiki 加右栏「本页 + 引用」、左栏「目录 | 关系图」+ 常驻搜索、目录树去编号、TAGS 块、小节 01、「AI 整理本页」挪到面包屑行；目录页搜索下划线、排序纯文字、数字齐线、图标钮 44；目录页来源 / 专辑 / Tag 下拉和「最新在前」同样子；问收藏灰条跟输入框；自查修复（话题串标题、划重点时刻、删除找老副本）。真 Chromium + Obsidian 1.14.5 CSS 截图核过（1440 / 1000 / 800 / 390），没在 Obsidian 里点过（待作者）。

- 2026-11-01 02:27：已部署（main 5d639e3）：去掉「视频 | 附件」中间竖线（和选中下划线叠成粗杠）；页头减黑——当前页浅灰底（不再实心黑）、页头线 / 搜索改浅灰（搜索浅灰圆角）。

- 2026-11-01 03:06：已部署（main 1018d73）：目录页页头复刻 10-23（8d3c1e9 的样子：大号居中刻线标题、计数跟在右下、描边小胶囊「···」、「最新在前」/ 搜索描边胶囊、「问收藏 →」「Wiki →」回到筛选行），卡片角标回 10-30 大小；问收藏 / Wiki 页头改成整齐一排（切换纯文字 + 当前页黑下划线）；问收藏「追问」顶格修复；边栏概览数字居中。筛选篇数、编排 / 管理两颗、瀑布流 / Wiki 切换照作者 10-31 / 11-01 的要求不加回。

- 2026-11-01 03:14：已部署：边栏概览改成整组居中（每格照旧左对齐）。

- 2026-11-01 03:19：已部署（a81730e）：作者定回 02:27 那一版（设计稿页头 + 减黑），10-23 复刻、页头一排、概览居中都撤掉；保留卡片角标回 10-30 大小、问收藏「追问」顶格修复。

- 2026-11-01 03:50：已部署（db7905a，作者当面要求在 03:30–07:00 窗口内部署；本机查过没有 vault 备份计划任务在跑）：Wiki / 问收藏不要页头，右上角只写要跳过去的两页（白底浅阴影小长方形）+ 历史 · ···（问收藏多一个已保存）；Wiki「全部 N 页 · 更新」挪到左栏搜索下面。目录页还是 03:19 那版，待改。

- 2026-11-01 03:53：已部署（3280f8f，作者要求）：目录页页头——COLLECTIONS 缩小靠左、下面一行直体篇数；右上角和问收藏 / Wiki 同样子（两颗白底浅阴影跳转 · 历史 · ···）；不要页头线。三页右上角现在一致。
- 2026-11-01 03:56：已部署（6e8b135，作者要求，03:30–07:00 窗口内；XhsFavSync 为 Ready）：B 站卡片照 B 站首页——封面底栏 ▶播放量 · 时长、标题 15/22 两行、下面「[UP] 名字 · 上传时间」、悬停标题变 B 站蓝；悬停 0.4 秒静音播本地视频，右下角「当前/总时长」。catalog 给 bilibili 条目加 views / duration / pub_at / video（531 条全有）。待她：在 Obsidian 目录页切到 B 站看一眼。
- 2026-11-01 04:22：已部署（e5c6d99，作者要求；当时工具调用被打断但实际跑完了，插件 main.js / settings-v6.js 也已拷进 vault）：同步记录默认不上页面（设置 → 修复 → 后台程序「同步记录和进度」打开才有）；去掉分类行、Tag、我的收藏；筛选行照设计稿；篇数行 Cormorant 斜体老式数字。
- 2026-11-01 04:47：已部署（3ebf1df，作者要求，03:30–07:00 窗口内；XhsFavSync 为 Ready；只动了页面脚本）：编排后筛选行一直挤到最紧一级（点完成重量、编排过后空「专辑」块不占位）；小字筛选和 17px 分页同一条基线；★主题字母用 --lb-font-num；B 站卡片不出勾选圈和收藏星。
- 2026-11-01 05:20：已部署（d288cef，作者要求，03:30–07:00 窗口内；XhsFavSync 为 Ready；只动页面脚本）：筛选行照 0055a14 + 设计稿——整行同一种衬线 15.5px；全部 / 今日新增后面斜体篇数；排序按钮「时间 · 排序 ↓」；连带 Codex 05:01 未提交的改动（右上角 WIKI 大写、跳转按钮标题字体）。没跑测试（作者说别跑）。
- 2026-11-01 05:36：已部署（b3a2e29，作者要求；XhsFavSync 为 Ready；只动页面脚本，没跑测试）：篇数行齐线数字；分页不带篇数；筛选行同一灰、放大镜 17px；右上角跳转钮 14px、··· 和问收藏同一个省略号；B 站多 P 目录里合成一张卡。
- 2026-11-01 06:10：已部署（1387e18，作者要求；XhsFavSync 为 Ready）：合进 claude/bili-guide-1101（首次设置接 B 站、ⓘ 点开说明，冲突的 help() 用它的）；设置页文字 / 收藏库叫法 / 开发者选项 / 后端命令只在生效时出；MCP recent 去同步记录、多 P 合一条、B 站机读版可读；笔记页视频工具行浮左上角、播放收起（link-brain.css 补回并拷进 snippets）；标题下同步进度跟开发者开关；点赞「2万」能解析（缺点赞 261→38）；插件 6 个文件拷进 vault；LwaMcp 旧进程占端口，单独结束 PID 后重启（6:10:46 起）。概要（summaryAI → OpenCode deepseek-v4.1-flash-free）后台补跑中。
- 2026-11-01 06:33：已部署（1f83ef9，作者要求；XhsFavSync 为 Ready）：导入网址认 B 站；电视端取流去 Referer（去水印恢复，BV1MFpG63E26 实测走 tv 1080P）；指纹含电视端标记；点赞「万 / K / M」能解析（小红书缺点赞 0）；筛选行排序格不沉底、块间距统一。插件 main.js 拷进 vault；MCP 没变不重启。后台在用 --refresh 重下 39 + 487 条网页流 B 站视频。
- 2026-11-01 06:51：已部署（676c691，作者要求；XhsFavSync 为 Ready）：★主题那块对齐收藏墙（放不下不对齐）；右键菜单去「给 AI（存成选集）」、B 站卡片「提取封面」；卡片灰色细分标签不显示；设置 ③「点赞数」都显示 / 上千 / 上万不显示；README 补 B 站与第三方引用（未推 GitHub）。插件 main.js、settings-v6.js 拷进 vault。目录 2080 篇（作者自己移了 15 篇进回收站）；B 站重下名单剔掉回收站里的 14 条。
- 2026-11-01 07:24：已部署并推 GitHub（作者「部署，也传 github」）：★主题对齐第一张卡片、排序挨着搜索框、竖线底边对齐文字、边栏开关新图标；B 站设置文案（画质普通 1080P / 大会员 4K·8K、路数提醒、上次同步说人话、挑要下的视频…）；README 最近更新补全。插件 settings-v6.js 拷进 vault；目录 2080 篇。今早两次蓝屏（0x7E、0x133，驱动层）发生在 B 站 2 路同步时，建议先用 1–2 路。
- 2026-11-01（`claude/peaceful-borg-b1a17b`，未部署、没连 B 站）B 站「挑要下的视频」页（`B站挑选.md` + `_archive/bili-pending-page.js`，数据 `bilibili-sync/pending-data.json`）：取代 Markdown 待选清单里打勾 / 命令行 `--allow`；封面卡片（具体时长、分几 P、收藏夹、收藏时间），瀑布流 / 目录切换、按收藏夹筛；点卡片选中（可全选）→ 下载（choose --allow，可当场开始）/ 删除（--deny，进回收站记录，能撤销）/ 不下了（--undo）。设置页 B 站：主按钮「挑要下的视频…」，原挑选弹窗只剩收藏夹开关（「选同步哪些收藏夹…」）；同步完的提示带「挑要下的视频」；待选清单只剩一句话 + 链接；快照多存封面网址。验收：`tests/ui/bili_pending_ui.cjs`（外壳 + 假数据）；待她：Obsidian 里真开一次。
- 2026-11-01 08:53：已部署给作者验收（471e4c4，未推 GitHub）：合进 PR #84（1028 审查第一批 9 项，楼中楼冷却 + 闸都留）、CI 6 处失败修好、README 读取组件预编译版；合进三个会话——AI 设置每行写「现在」能不能用 / 花多少（great-haibt）、接入其他 AI 扩到 18 个应用（jovial-franklin）、B 站「挑要下的视频」封面页 B站挑选.md（peaceful-borg）；最近导入按整行取整、标题下收窄；问收藏小屏输入框压成一行。插件 5 个文件拷进 vault、link-brain.css 进 snippets、bilibili pending 生成了挑选页。
- 2026-11-01 09:06：已部署（6909f51，作者要求）：半栏时筛选行逐级收起保持一行（★主题下拉、筛选面板、排序一段、搜索放大镜）。只动目录页脚本。
- 2026-11-01 14:58 **已部署**（4b8ae80，读取组件换 exe）楼中楼：撞过验证 / 风控（掉登录除外）12 小时内不点（last-risk.json，人点处理也不清），两次点击至少隔「一小时 ÷ 额度」±30%，只拦楼中楼的 300011 不再说「要重新登录」；起因 11-01 08:48 撞拼图 → 09:46 楼中楼 6 分钟连点 30 次 → 10:46 被 300011。读取组件从本仓补丁（c2fc4dd + reader/link-brain-reader.patch）编译，旧的留 link-brain-reader.exe.bak-1101；Release 预编译件没跟上。设置打通：收藏库在 vault 子文件夹时后端按 LINK_BRAIN_OBSIDIAN_DIR / 往上找 data.json（以前悄悄全按默认）；remote.folders 为空时本机 MCP 什么都不开（以前开回收藏库）。LwaMcp 已重启；各 AI 客户端自己拉起的本机 MCP 要重开客户端才换新代码。
- 2026-11-01 15:20 **已部署**（f121069）命令行 `tool`：终端里的 AI（Claude Code / Codex / OpenCode）不接 MCP，跑 `python -m link_brain tool search query=… / read id=… / recent / ask question=…` 就能问收藏，和 MCP 同一张工具表、同一张开放名单，输出 JSON；设置页 ⑤「让其他 AI 读收藏」加「终端里的 AI → 复制给 AI」（带好本机命令和收藏库位置）。老 search / read 留给插件内部用。插件要重载才看到新行。
- 2026-11-02（`claude/determined-cannon-byctez`，未部署；云端 Linux 只跑了离线测试）安装审查第 6 / 7 / 8 步：①`setup run` 的 login 一步把读取组件没起来（`DISCONNECTED` / `TIMEOUT` / `BUSY`：被杀毒隔离、端口被占、崩了）和没装（`NOT_INSTALLED`）与号的事分开——result `code` 分别 `TRANSIENT.DISCONNECTED`（退 1）/ `NEEDS_HUMAN.NOT_INSTALLED`（退 5），message「读取组件没起来，点重试或看 reader.log：…」，插件按钮「重试」（只有号的事才「去扫码 / 验证」）；②关 Obsidian 不再炸掉安装：`stdout_emit` 撞 BrokenPipe / EPIPE 切到 `~/.link-brain/logs/setup-run.log` 接着写，`pipeline.run` 每步状态一变写 `_archive/setup-run.json`（running / pid / started_at / current / stages / result），插件 `onunload` 不杀子进程只提示「安装在后台继续」，重开设置页 / 启动时 pid 活着就续画、死了就「上次没跑完，停在 X 步」+「再跑一次」；③Dataview 这类 check_only + manual 的单列 `needs_you`，不算 failed，其余都成 ok=true、退 0、message 末尾「还要你装 Dataview（打开第三方插件）」；④`reader install` / `_install_reader` 改走 `setup/fetch.py`（.part 续传、分块进度事件、sha256 过了才改名），`reader_install.download / unpack / sha256_of` 变成薄转发，发布地址 + 校验和可被 `LINK_BRAIN_READER_URL/SHA256` 或 config.json `reader_release_url/sha256` 成对覆盖，fetch 加镜像前缀（`LINK_BRAIN_DOWNLOAD_MIRRORS` / config `download_mirrors`，默认空，GitHub Release 地址先试镜像再试原地址，只有网络错才换），校验不过的文案改成「已删掉下载的文件，没安装；再点一次安装会重新下载」；⑤没有 result JSON 时插件提示「安装程序没有返回结果，详情见日志」+「打开日志」（`plugin.openActionLog` 开 `_archive/ob-actions.log`），stderr 尾巴折进 failBox「详情」并写进日志；⑥Windows：插件 `ENV_EXTRA` 加 `PYTHONUTF8=1`，CI `test.yml` 把 PYTHONUTF8 挪成矩阵一维（有 / 无各跑），读取组件装完再检查还不是就绪时提「可能被杀毒软件隔离，去 Windows 安全中心恢复并加入排除」。测试：`tests/test_setup_run_1009.py`（+13 条）、`tests/test_reader_install_cover.py`（+7 条）、`tests/test_home_ui.cjs`（第 5–8 节）；guards 基线 reader_install 那一行减到 0。**云端验不了**：计划任务、杀毒隔离、cp936 控制台、关 Obsidian 后 Windows 上子进程是否真的活着——待作者在 Windows 上点一遍。
- 2026-11-02（`claude/relaxed-curie-xz9s6m`，未部署）依赖安装第 3 步：pyproject 核心只留 httpx / pyyaml / pillow / pypinyin / jieba / rapidfuzz / websockets / qrcode / numpy（`mcp` 也留下——小红书读取组件就是 MCP 服务，适配器用 mcp 客户端调它，挪成 extra 收藏同步就起不来），新 extras `ocr`（rapidocr ≥3.10 起依赖 opencv-python-headless；onnxruntime 按 Python 版本环境标记：3.11/3.12 ≥1.17、3.13 ≥1.20、3.14 ≥1.24.1，PyPI 核过 1.23.x 没有 cp314 wheel）/ `bilibili`（yt-dlp）/ `docs`（pypdfium2、python-docx）/ `full`；`dev` = full + pytest（测试直接 import pypdfium2 等）。依赖清单只剩一个来源：新 `link_brain/extras.py` 读包元数据（没装读后备表），`setup check` 的 core / ocr 和 doctor 的关键依赖都从它推（core 不再被 pypdfium2 / docx / yt-dlp 拖住；doctor 核心缺了判红、功能包没装单列不判红），`tests/test_guards.py` 核 pyproject ↔ 后备表 ↔ 两张表三处一致。缺功能包时 B 站同步 / PDF·Word 转换 / 本地 OCR 的提示统一「要用 X，先装 `uv pip install link-brain[xxx]`」。CI 矩阵加 3.11 / 3.13。jieba 的 py3-none-any wheel 在干净 3.13 venv 打出来验过（命令进 TASKBOOK Lot F2）。云端 Linux 3.13：`pip install -e .[dev]` / `.[full]` 都装得上、pytest / npm test 全过；Windows 上的 onnxruntime 1.20+ 安装、OCR 模型自检、uv tool 装法下的 extras 没验（待作者）。
