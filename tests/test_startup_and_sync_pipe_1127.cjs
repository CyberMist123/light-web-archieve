// 1127：三件事同测：
// 1) manual 同步失败/进程已死时，syncRunOpen() 不继续返回打开的运行行，catalog-view 不拼接「同步中 · 同步未完成，请打开账…」；
// 2) 冷启动 onload() 先等 _readyPromise（settings + locateCollection）就绪再同帧挂 pageHost + noteTools，且 pageHost.runOnce 等 _readyPromise（被卸载则跳过）；
// 3) Obsidian 启动遮罩导致 offsetParent===null 清空预览区后，ensureOpenPagesRendered() 在可见时自动 rerender(true) 补画。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { asset, makeDom, makeApp, makeWorkspace, dataviewBlock, ROOT } = require('./_fakedom.cjs');
const { makeObsidian } = require('./_fakeobsidian.cjs');

const LIB = asset('lb-page-lib.js');
const SEARCH = asset('catalog-search.js');
const CATALOG = asset('catalog-view.js');
const HOST_FILE = path.join(ROOT, 'obsidian-plugins', 'link-brain-actions', 'page-host.js');
const MAIN_JS = path.join(ROOT, 'obsidian-plugins', 'link-brain-actions', 'main.js');
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

function loadBuiltPlugin(dom, obs, { extraRequire = null } = {}) {
  const ctx = {
    module: { exports: {} }, process, setTimeout, clearTimeout, setInterval, clearInterval, console, Buffer, URL,
    document: dom.document, window: { confirm: () => false },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    require: n => {
      if (extraRequire) { const r = extraRequire(n); if (r !== undefined) return r; }
      if (n === 'obsidian') return obs;
      if (n === 'electron' || n === '@electron/remote') return { shell: { openPath: async () => '', openExternal: async () => {}, showItemInFolder() {} }, webUtils: {} };
      if (n === 'child_process') return { spawn() { throw new Error('测试里不许起进程'); } };
      return require(n);
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(MAIN_JS, 'utf8'), ctx, { filename: 'main.js' });
  return ctx.module.exports;
}

async function testSyncRunOpenAndCatalogHeader() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-syncrun-'));
  try {
    fs.mkdirSync(path.join(vault, '_archive'), { recursive: true });
    const dom = makeDom();
    const obs = makeObsidian(dom.document, { notices: [] });
    const Plugin = loadBuiltPlugin(dom, obs);
    const p = new Plugin({ workspace: makeWorkspace(), vault: { configDir: '.obsidian', adapter: { getBasePath: () => vault } } }, { id: 'link-brain-actions', dir: '.obsidian/plugins/link-brain-actions' });
    p.lbRoot = '';
    const aliveSet = new Set([process.pid]);
    p.pidAlive = pid => aliveSet.has(Number(pid));

    const logFile = path.join(vault, '_archive', 'sync-log.jsonl');
    const nowIso = new Date().toISOString();

    // 1a. manual + 死 pid → syncRunOpen 返回 null
    fs.writeFileSync(logFile, JSON.stringify({ run_id: 'r-dead', trigger: 'manual', fetch_pid: 9999991, fetch_done: false, finished_at: null, updated_at: nowIso }) + '\n');
    p._syncLogTail = null;
    assert.equal(p.syncRunOpen(), null, 'manual 进程已死时不该再报打开中');

    // 1b. manual + fetch_done: true → syncRunOpen 返回 null
    fs.writeFileSync(logFile, JSON.stringify({ run_id: 'r-done', trigger: 'manual', fetch_pid: process.pid, fetch_done: true, finished_at: null, updated_at: nowIso }) + '\n');
    p._syncLogTail = null;
    assert.equal(p.syncRunOpen(), null, 'manual 抓取已标 fetch_done 时不报打开中');

    // 1c. manual + 活 pid + fetch_done: false → syncRunOpen 返回该行
    fs.writeFileSync(logFile, JSON.stringify({ run_id: 'r-live', trigger: 'manual', fetch_pid: process.pid, fetch_done: false, finished_at: null, updated_at: nowIso }) + '\n');
    p._syncLogTail = null;
    assert.equal(p.syncRunOpen()?.run_id, 'r-live', 'manual 真实在跑时正常返回');

    // 1d. nightly + finished_at: null（多步夜跑，收藏段跑完在补评论/附件）→ 仍返回运行行
    fs.writeFileSync(logFile, JSON.stringify({ run_id: 'r-nightly', trigger: 'nightly', fetch_pid: 9999991, fetch_done: true, finished_at: null, updated_at: nowIso }) + '\n');
    p._syncLogTail = null;
    assert.equal(p.syncRunOpen()?.run_id, 'r-nightly', '多步夜跑在收尾期间仍返回打开行');

    // 2. catalog-view.js 顶栏状态：不出现「同步中 · 同步未完成，请打开账…」
    let currentOpenRun = null;
    const catDom = makeDom();
    const { app, V } = makeApp({
      files: {
        '_archive/catalog-data.json': JSON.stringify({ built_at: nowIso, items: [], categories: [], hidden_cats: [] }),
        '_archive/sync-status.json': JSON.stringify({ state: 'failed', code: '', message: '同步未完成，请打开账号 / 同步查看详情并重试', updated_at: nowIso }),
        '_archive/problems-summary.json': JSON.stringify({ needs_human: 0, auto: 0, gave_up: 0, skipped: 0, sync: { state: 'failed', message: '同步未完成，请打开账号 / 同步查看详情并重试', updated_at: nowIso } }),
        '_archive/catalog-state.json': JSON.stringify({ checked_at: nowIso }),
      },
      plugin: {
        settings: { hiddenCats: [] },
        syncRunOpen: () => currentOpenRun,
        openLibraryPage() {},
        refreshProblemSummary: async () => null,
      },
    });
    const code = LIB + '\n' + SEARCH + '\n' + CATALOG;
    const block = dataviewBlock({ dom: catDom, app, code });

    // 2a. syncRunOpen() === null → 不亮「同步中」
    currentOpenRun = null;
    await block.run();
    await tick(30);
    let syncingEl = block.section.querySelector('.lbc-syncing');
    assert.equal(syncingEl.hidden, true, 'syncRunOpen=null 时 failed 状态不显示同步中');
    assert.ok(!block.section.querySelector('.lbc-sub')?.textContent?.includes('同步未完成'), '顶栏不拼接失败文案');

    // 2b. 即使传入未关的 manual 行 + failed，也不强转同步中
    currentOpenRun = { run_id: 'r-m', trigger: 'manual', finished_at: null };
    V.set('_archive/sync-status.json', JSON.stringify({ state: 'failed', code: '', message: '同步未完成，请打开账号 / 同步查看详情并重试', updated_at: nowIso }));
    await tick(450);
    syncingEl = block.section.querySelector('.lbc-syncing');
    assert.equal(syncingEl.hidden, true, 'manual failed 不伪装为同步中');

    // 2c. nightly 收尾（failed 抓取段 + 夜跑后续阶段）→ 明确写「同步中（后台收尾）」，绝不拼出「同步中 · 同步未完成…」
    currentOpenRun = { run_id: 'r-n', trigger: 'nightly', finished_at: null };
    V.set('_archive/sync-status.json', JSON.stringify({ state: 'failed', code: '', message: '同步未完成，请打开账号 / 同步查看详情并重试', progress: '', updated_at: nowIso }));
    await tick(450);
    syncingEl = block.section.querySelector('.lbc-syncing');
    assert.equal(syncingEl.hidden, false, 'nightly 后续阶段仍在运行应显示同步中');
    assert.equal(syncingEl.textContent, '· 同步中（后台收尾）');
    assert.ok(!syncingEl.textContent.includes('未完成'), '绝不出现「同步中 · 同步未完成」：' + syncingEl.textContent);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
}

async function testColdStartAndEnsureRendered() {
  const dom = makeDom();
  const obs = makeObsidian(dom.document, { notices: [] });
  const Plugin = loadBuiltPlugin(dom, obs);

  // 记录 registerMarkdownCodeBlockProcessor 与 registerMarkdownPostProcessor 的先后与 settings 状态
  const events = [];
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-cold-'));
  try {
    fs.mkdirSync(path.join(vaultDir, '_archive'), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, '_archive', 'catalog-data.json'), '{}');

    let readyLayoutCb = null;
    const ws = makeWorkspace();
    ws.onLayoutReady = cb => { readyLayoutCb = cb; };

    const app = {
      workspace: ws,
      vault: {
        configDir: '.obsidian',
        adapter: {
          getBasePath: () => vaultDir,
          exists: async p => fs.existsSync(path.join(vaultDir, p)),
          list: async () => ({ files: [], folders: [] }),
          read: async () => { throw new Error('ENOENT'); },
        },
        getAbstractFileByPath: () => null,
        getMarkdownFiles: () => [],
      },
      metadataCache: { getFileCache: () => null },
      plugins: { manifests: {}, enabledPlugins: new Set(), plugins: {} },
    };

    const p = new Plugin(app, { id: 'link-brain-actions', dir: '.obsidian/plugins/link-brain-actions', version: '0.4.2' });
    p.registerMarkdownCodeBlockProcessor = lang => {
      events.push({ kind: 'codeblock', lang, hasSettings: !!p.settings, portal: p.settings?.catalogLayout?.portalUrl || '', lbRoot: p.lbRoot });
    };
    p.registerMarkdownPostProcessor = () => {
      events.push({ kind: 'postproc', hasSettings: !!p.settings, lbRoot: p.lbRoot });
    };
    p.loadData = async () => {
      await tick(25);
      return { catalogColumns: 4, catalogLayout: { portalUrl: 'https://example.test/portal' }, setup: { selected: ['ai_text'], aiSynced: true }, pageFormats: ['lb-page', 'dataviewjs'] };
    };
    p.saveData = async () => {};

    await p.onload();
    assert.equal(events.length, 2, '只触发一轮注册（codeblock + postproc）');
    assert.equal(events[0].kind, 'codeblock');
    assert.equal(events[1].kind, 'postproc');
    assert.ok(events[0].hasSettings && events[0].portal === 'https://example.test/portal', 'pageHost.attach 时 settings 已完整就绪');
    assert.strictEqual(events[0].lbRoot, '', 'pageHost.attach 时 locateCollection 已完成');
    p.unloading = true;
    p.onunload();
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }

  // 测试 page-host runOnce 等 _readyPromise，并在 waiting 期间 child 被卸时直接跳过执行
  {
    const hostFactory = require(HOST_FILE);
    const { app, V } = makeApp({ files: { '_archive/test-cold.js': `globalThis.__coldRuns = (globalThis.__coldRuns || 0) + 1; globalThis.__coldCols = app.plugins?.plugins?.['lb']?.settings?.catalogColumns || 0;` } });
    const hDom = makeDom();
    let releaseReady;
    const readyPromise = new Promise(r => { releaseReady = r; });
    const fakePlugin = {
      app,
      _readyPromise: readyPromise,
      settings: null,
      registerMarkdownCodeBlockProcessor() {},
    };
    app.plugins.plugins['lb'] = fakePlugin;
    globalThis.__coldRuns = 0;
    globalThis.__coldCols = 0;

    const host = hostFactory(obs, fakePlugin);
    const ctx = { sourcePath: '目录.md', addChild(c) { c.load(); } };
    const el1 = hDom.document.body.createEl('div');
    const proc1 = host.process('test-cold.js', el1, ctx);
    await tick(10);
    assert.equal(globalThis.__coldRuns, 0, '_readyPromise 未完成前绝不提前跑页面脚本');

    // 第二个块在等待期被卸载 → 放行后直接跳过，不执行脚本也不报错
    const el2 = hDom.document.body.createEl('div');
    let child2 = null;
    const ctx2 = { sourcePath: '目录.md', addChild(c) { child2 = c; c.load(); } };
    const proc2 = host.process('test-cold.js', el2, ctx2);
    await tick(5);
    child2.unload();

    fakePlugin.settings = { catalogColumns: 5 };
    releaseReady();
    const [e1, e2] = await Promise.all([proc1, proc2]);
    assert.equal(globalThis.__coldRuns, 1, '仅存活块执行一次，被卸块直接跳过');
    assert.equal(globalThis.__coldCols, 5, '脚本运行时已拿到 settings');
    assert.equal(e2.lastError, null);
    assert.ok(!el2.querySelector('.lb-page-fail'));
    void e1; void V;
  }

  // 测试 ensureOpenPagesRendered：遮罩期跳过、可见后自动补画、已有内容与编辑态不动
  {
    const hDom = makeDom();
    const mkView = (file, { mode = 'preview', rendered = false, visible = true } = {}) => {
      const containerEl = hDom.document.body.createDiv();
      const reading = containerEl.createDiv({ cls: 'markdown-reading-view' });
      if (rendered) reading.createDiv({ cls: 'lb-page-host' });
      Object.defineProperty(reading, 'offsetParent', { configurable: true, get: () => (visible ? hDom.document.body : null) });
      Object.defineProperty(reading, 'offsetWidth', { configurable: true, get: () => (visible ? 1100 : 0) });
      let rerenderCalls = 0;
      const leaf = {
        view: {
          file,
          containerEl,
          getMode: () => mode,
          previewMode: { containerEl: reading, rerender(full) { if (full) rerenderCalls++; } },
        },
        rerenders: () => rerenderCalls,
        setVisible(v) { visible = v; },
      };
      return leaf;
    };

    const fBlank = { path: '目录.md', extension: 'md' };
    const fMounted = { path: '星标.md', extension: 'md' };
    const fSource = { path: '问收藏.md', extension: 'md' };
    const fPlain = { path: '普通笔记.md', extension: 'md' };
    const leafBlank = mkView(fBlank, { rendered: false, visible: false });
    const leafMounted = mkView(fMounted, { rendered: true, visible: true });
    const leafSource = mkView(fSource, { mode: 'source', rendered: false, visible: true });
    const leafPlain = mkView(fPlain, { rendered: false, visible: true });

    const fmMap = new Map([
      [fBlank, { 'lb-page': 'catalog' }],
      [fMounted, { 'lb-page': 'starred' }],
      [fSource, { 'lb-page': 'chat' }],
      [fPlain, {}],
    ]);

    const p = new Plugin({
      workspace: { getLeavesOfType: () => [leafBlank, leafMounted, leafSource, leafPlain] },
      metadataCache: { getFileCache: f => ({ frontmatter: fmMap.get(f) }) },
      vault: { adapter: { getBasePath: () => os.tmpdir() } },
    }, {});
    p.pageHost = { live: new Set() };

    assert.equal(await p.ensureOpenPagesRendered(), 0, '启动遮罩隐藏期间（offsetParent===null）先不重绘');
    assert.equal(leafBlank.rerenders(), 0);

    leafBlank.setVisible(true);
    assert.equal(await p.ensureOpenPagesRendered(), 1, '遮罩退掉可见后自动补画空掉的 lb-page 目录页');
    assert.equal(leafBlank.rerenders(), 1);
    assert.equal(leafMounted.rerenders(), 0, '已画出 .lb-page-host 的页不重复重绘');
    assert.equal(leafSource.rerenders(), 0, '源码模式页不重绘');
    assert.equal(leafPlain.rerenders(), 0, '普通笔记不重绘');
  }
}

(async () => {
  await testSyncRunOpenAndCatalogHeader();
  await testColdStartAndEnsureRendered();
  console.log('PASS startup and sync pipe 1127: manual dead/done syncRunOpen returns null, catalog header never stitches 同步中 + 同步未完成, onload waits for settings/locateCollection before single-turn pageHost+noteTools attach, and ensureOpenPagesRendered heals splash-aborted lb-page previews');
})().catch(e => { console.error(e); process.exit(1); });
