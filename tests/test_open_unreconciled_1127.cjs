// 1127：磁盘已有笔记但 Windows fs.watch 漏掉导致不在 Obsidian vault.fileMap 时，点开卡片/来源/问题面板/投喂不应弹 "File already exists." 或误建空文件。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { asset, makeDom, dataviewBlock, ROOT } = require('./_fakedom.cjs');
const { makeObsidian } = require('./_fakeobsidian.cjs');

const LIB = asset('lb-page-lib.js');
const SEARCH = asset('catalog-search.js');
const CATALOG = asset('catalog-view.js');
const DATA = '_archive/catalog-data.json';
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

// 真实复刻 Obsidian 1.15.1 的 vault / fileMap / reconcileInternalFile / openLinkText 行为：
// - disk 存储磁盘文件；fileMap 存储 Obsidian 内存索引（刻意允许只存在 disk、不在 fileMap 的刚落盘文件）
// - openLinkText 查不到 fileMap 时当成未解析双链调 vault.create：若 disk 已有 → 抛 Error('File already exists.')；若 disk 没有 → 误建空白文件
function makeReconcileWorld(dom, initialDisk = {}, reconciledSet = new Set(), { TFileCtor = null } = {}) {
  const disk = new Map(Object.entries(initialDisk));
  const fileMap = new Map();
  const makeTFile = p => {
    const f = TFileCtor ? Object.assign(new TFileCtor(), { path: p }) : { path: p };
    const idx = p.lastIndexOf('/');
    f.name = idx >= 0 ? p.slice(idx + 1) : p;
    f.basename = f.name.replace(/\.[^.]+$/, '');
    f.extension = f.name.includes('.') ? f.name.slice(f.name.lastIndexOf('.') + 1) : '';
    f.parent = { path: idx >= 0 ? p.slice(0, idx) : '/' };
    f.stat = { mtime: 1000, ctime: 1000, size: String(disk.get(p) || '').length };
    return f;
  };
  for (const p of reconciledSet) {
    if (disk.has(p)) fileMap.set(p, makeTFile(p));
  }

  const reconciledCalls = [];
  const openLinkTextCalls = [];
  const alreadyExistsErrors = [];
  const createdBlankFiles = [];
  const vaultCreateCalls = [];
  const notices = [];
  const handlers = {};

  const adapter = {
    async read(p) {
      if (!disk.has(p)) throw new Error('ENOENT ' + p);
      return disk.get(p);
    },
    async write(p, s) {
      disk.set(p, s);
      if (!fileMap.has(p)) fileMap.set(p, makeTFile(p));
    },
    async append(p, s) {
      disk.set(p, (disk.get(p) || '') + s);
    },
    async exists(p) {
      return disk.has(p) || [...disk.keys()].some(k => k.startsWith(p + '/'));
    },
    async stat(p) {
      if (!disk.has(p)) return null;
      return { mtime: 1000, ctime: 1000, size: disk.get(p).length };
    },
    async list(dir) {
      const pre = dir === '/' || dir === '' ? '' : dir.replace(/\/$/, '') + '/';
      const files = new Set(), folders = new Set();
      for (const k of disk.keys()) {
        if (!k.startsWith(pre)) continue;
        const rest = k.slice(pre.length);
        const i = rest.indexOf('/');
        if (i < 0) files.add(k); else folders.add(pre + rest.slice(0, i));
      }
      return { files: [...files], folders: [...folders] };
    },
    async reconcileInternalFile(p) {
      reconciledCalls.push(p);
      if (disk.has(p) && !fileMap.has(p)) fileMap.set(p, makeTFile(p));
    },
    getResourcePath: p => 'app://' + p,
    getBasePath: () => '/fake-vault',
  };

  const vault = {
    adapter,
    configDir: '.obsidian',
    getAbstractFileByPath(p) {
      if (fileMap.has(p)) return fileMap.get(p);
      if (p === '_archive' || [...fileMap.keys()].some(k => k.startsWith(p + '/'))) return { path: p, children: [] };
      return null;
    },
    getMarkdownFiles() {
      return [...fileMap.values()].filter(f => f.path.endsWith('.md'));
    },
    async read(f) { return adapter.read(f.path || f); },
    async cachedRead(f) { return adapter.read(f.path || f); },
    async process(f, fn) { const p = f.path || f; const next = fn(await adapter.read(p)); await adapter.write(p, next); return next; },
    async create(p, content = '') {
      vaultCreateCalls.push(p);
      if (await adapter.exists(p)) {
        const err = new Error('File already exists.');
        alreadyExistsErrors.push(p);
        throw err;
      }
      createdBlankFiles.push(p);
      await adapter.write(p, content);
      return fileMap.get(p);
    },
    on(name, fn) { const ref = { name, fn }; (handlers[name] = handlers[name] || []).push(ref); return ref; },
    offref(ref) { if (ref && handlers[ref.name]) handlers[ref.name] = handlers[ref.name].filter(r => r !== ref); },
    trigger() {},
  };

  const makeLeaf = (name, parent, activeTime = 1, containerEl = null) => {
    const leaf = {
      id: name,
      name,
      parent,
      activeTime,
      opened: [],
      view: { containerEl: containerEl || dom.document.createElement('div'), file: null, getViewType: () => 'markdown' },
      async openFile(f, state) {
        leaf.opened.push([f.path, state || null]);
        leaf.view.file = f;
      },
      getViewState: () => ({ type: 'markdown', state: { file: leaf.view.file?.path, mode: 'preview' } }),
      async setViewState(s) { leaf.viewState = s; },
      detach() { leaf.detached = true; },
    };
    leaf.view.leaf = leaf;
    return leaf;
  };

  const wsHandlers = {};
  const leaves = [];
  const defaultLeaf = makeLeaf('main', { currentTab: 0 }, 10);
  defaultLeaf.parent.children = [defaultLeaf];
  leaves.push(defaultLeaf);
  const workspace = {
    leaves,
    activeLeaf: defaultLeaf,
    on(name, fn) { const ref = { name, fn }; (wsHandlers[name] = wsHandlers[name] || []).push(fn); return ref; },
    offref(ref) { if (ref && wsHandlers[ref.name]) wsHandlers[ref.name] = wsHandlers[ref.name].filter(f => f !== ref.fn); },
    trigger(name, ...a) { for (const fn of [...(wsHandlers[name] || [])]) fn(...a); },
    getLeavesOfType: () => leaves,
    iterateRootLeaves: cb => leaves.forEach(cb),
    iterateAllLeaves: cb => leaves.forEach(cb),
    getLeafById: id => leaves.find(l => l.id === id) || null,
    getMostRecentLeaf: () => workspace.activeLeaf || leaves[0],
    setActiveLeaf(l) { workspace.activeLeaf = l; },
    createLeafBySplit(owner, dir) {
      const splitLeaf = makeLeaf('split-' + leaves.length, { dir }, 5);
      leaves.push(splitLeaf);
      return splitLeaf;
    },
    getLeaf(newLeaf) {
      if (newLeaf) {
        const l = makeLeaf('tab-' + leaves.length, { currentTab: 0 }, 20);
        leaves.push(l);
        return l;
      }
      return workspace.activeLeaf || defaultLeaf;
    },
    async openLinkText(linkpath, sourcePath = '', newLeaf = false) {
      openLinkTextCalls.push([linkpath, sourcePath, newLeaf]);
      const clean = String(linkpath || '').split('#')[0];
      const existing = vault.getAbstractFileByPath(clean);
      if (existing) {
        await workspace.getLeaf(newLeaf).openFile(existing);
        return;
      }
      try {
        const created = await vault.create(clean, '');
        await workspace.getLeaf(newLeaf).openFile(created);
      } catch (err) {
        notices.push(err.message);
      }
    },
    onLayoutReady() {},
  };

  return {
    disk,
    fileMap,
    adapter,
    vault,
    workspace,
    makeLeaf,
    reconciledCalls,
    openLinkTextCalls,
    alreadyExistsErrors,
    createdBlankFiles,
    vaultCreateCalls,
    notices,
    app: {
      vault,
      workspace,
      plugins: { plugins: {}, enablePlugin: async () => {}, disablePlugin: async () => {} },
      metadataCache: { getCache: () => null, getFileCache: () => null },
    },
  };
}

async function testCatalogAndPageLib() {
  delete globalThis.__lbState;
  delete globalThis.__lbNotices;
  const noteA = 'Web/Xiaohongshu/【示例】刚同步好的笔记.md';
  const noteB = 'Web/Xiaohongshu/【示例】双栏打开的笔记.md';
  const noteC = 'Web/Xiaohongshu/【示例】新标签打开笔记.md';
  const noteHash = 'Web/Xiaohongshu/测试#话题.md';
  const noteMissing = 'Web/Xiaohongshu/磁盘真没有的文件.md';

  const catData = {
    built_at: '2026-11-27T20:29:12+11:00',
    schema: 1,
    pinyin_chars: {},
    aliases: [],
    cats_order: ['未分类'],
    cats: [],
    topics: [],
    items: [
      { id: 'xhs-a', title: '刚同步好的笔记', tags: [], cats: [], topics: [], summary: '', search_fields: { body: '刚同步好的笔记' }, note: noteA, ts: '2026-11-27T17:22:06+11:00', cover: '', starred: false },
      { id: 'xhs-b', title: '双栏打开的笔记', tags: [], cats: [], topics: [], summary: '', search_fields: { body: '双栏打开的笔记' }, note: noteB, ts: '2026-11-27T17:21:06+11:00', cover: '', starred: false },
      { id: 'xhs-c', title: '新标签打开笔记', tags: [], cats: [], topics: [], summary: '', search_fields: { body: '新标签打开笔记' }, note: noteC, ts: '2026-11-27T17:20:06+11:00', cover: '', starred: false },
      { id: 'xhs-hash', title: '测试#话题', tags: [], cats: [], topics: [], summary: '', search_fields: { body: '测试#话题' }, note: noteHash, ts: '2026-11-27T17:19:06+11:00', cover: '', starred: false },
      { id: 'xhs-miss', title: '磁盘真没有', tags: [], cats: [], topics: [], summary: '', search_fields: { body: '磁盘真没有' }, note: noteMissing, ts: '2026-11-27T17:18:06+11:00', cover: '', starred: false },
    ],
  };

  const dom = makeDom();
  const W = makeReconcileWorld(dom, {
    [DATA]: JSON.stringify(catData),
    '_archive/sync-status.json': '{}',
    [noteA]: '# A',
    [noteB]: '# B',
    [noteC]: '# C',
    [noteHash]: '# Hash',
  }, new Set([DATA, '_archive/sync-status.json', noteHash]));

  const plugin = { settings: { hiddenCats: [] }, notify: null, openAttachments() {}, openCategories() {}, openLibraryPage() {}, starNote: async (id, on) => ({ starred: on }) };
  W.app.plugins.plugins['link-brain-actions'] = plugin;
  const code = LIB + '\n' + SEARCH + '\n' + CATALOG;
  const block = dataviewBlock({ dom, app: W.app, code });
  // 把目录块所在的 DOM 挂到 activeLeaf（main leaf）里，供 otherPane() 识别
  W.leaves?.[0]?.view?.containerEl?.appendChild(block.section);
  W.workspace.activeLeaf.view.containerEl.appendChild(block.section);
  await block.run();

  const findCard = title => block.section.querySelectorAll('.lbc-card').find(c => c.querySelector('.lbc-ctitle')?.textContent?.includes(title));

  // 1a. 单栏点刚落盘但不在 fileMap 的卡片：先 reconcileInternalFile，再 openFile，0 次 File already exists.
  findCard('刚同步好的笔记').onclick({});
  await tick();
  assert.ok(W.reconciledCalls.includes(noteA), '单栏点击应触发 reconcileInternalFile');
  assert.equal(W.workspace.activeLeaf.opened.at(-1)[0], noteA, '单栏应在当前栏打开该文件');
  assert.equal(W.alreadyExistsErrors.length, 0, '不能弹出 File already exists.');
  assert.equal(W.openLinkTextCalls.length, 0, '对账成功后走 openFile，不走 openLinkText');

  // 1b. 双栏点另一篇不在 fileMap 的卡片：对账后直接在另一栏打开（active:false）
  const rightLeaf = W.makeLeaf('right', { currentTab: 0 }, 99);
  rightLeaf.parent.children = [rightLeaf];
  W.workspace.leaves.push(rightLeaf);
  findCard('双栏打开的笔记').onclick({});
  await tick();
  assert.ok(W.reconciledCalls.includes(noteB), '双栏点击应触发 reconcileInternalFile');
  assert.deepEqual(rightLeaf.opened.at(-1), [noteB, { active: false }], '双栏应打开在另一栏且保持目录焦点');
  assert.equal(W.alreadyExistsErrors.length, 0);

  // 1c. Ctrl+点击不在 fileMap 的第三篇：对账后在新标签打开
  const leavesBeforeCtrl = W.workspace.leaves.length;
  findCard('新标签打开笔记').onclick({ ctrlKey: true });
  await tick();
  assert.ok(W.reconciledCalls.includes(noteC), 'Ctrl 点击也应触发 reconcileInternalFile');
  assert.equal(W.workspace.leaves.length, leavesBeforeCtrl + 1, 'Ctrl 点击应新建标签页打开');
  assert.equal(W.workspace.leaves.at(-1).opened.at(-1)[0], noteC);
  assert.equal(W.alreadyExistsErrors.length, 0);

  // 1d. 侧栏 RECENT（最近导入）点未进 fileMap 的笔记：同样不报错
  W.fileMap.delete(noteA);
  const recentRow = block.section.querySelectorAll('.lbc-rec-row').find(r => r.textContent.includes('刚同步好的笔记'));
  if (recentRow) {
    recentRow.onclick({});
    await tick();
    assert.equal(rightLeaf.opened.at(-1)[0], noteA, '侧栏点击未进索引的笔记也能对账打开');
    assert.equal(W.alreadyExistsErrors.length, 0);
  }

  // 2. 磁盘真没有的文件：给出中文错误提示，绝不调 openLinkText 建空白文件
  block.notices.length = 0;
  findCard('磁盘真没有').onclick({});
  await tick();
  assert.equal(W.createdBlankFiles.length, 0, '磁盘不存在时绝不能静默创建空白 md');
  assert.equal(W.openLinkTextCalls.length, 0, '磁盘不存在时不走 openLinkText');
  assert.ok(block.notices.some(m => String(m).includes('找不到本地笔记文件')), '应给出找不到本地笔记文件的中文提示');

  // 3. 文件名含 #：已在 fileMap 时走 leaf.openFile，不被 openLinkText 当作子路径截断
  findCard('测试#话题').onclick({});
  await tick();
  assert.equal(rightLeaf.opened.at(-1)[0], noteHash, '含 # 文件名应完整打开而非被 openLinkText 截断');
  assert.equal(W.openLinkTextCalls.length, 0);
}

async function testPluginMethods() {
  const dom = makeDom();
  const obs = makeObsidian(dom.document, { notices: [] });
  const inbox = '📥 投喂.md';
  const noteRight = 'Web/Xiaohongshu/【示例】右栏原文.md';
  const noteProb = 'Web/Xiaohongshu/【示例】问题面板打开.md';
  const noteLog = 'Web/Xiaohongshu/【示例】同步记录打开.md';
  const noteMissing = 'Web/Xiaohongshu/【示例】真缺失.md';

  const W = makeReconcileWorld(dom, {
    '_archive/catalog-data.json': JSON.stringify({
      built_at: '2026-11-27T20:00:00+11:00',
      items: [
        { id: 'xhs-p1', title: '问题条', note: noteProb },
        { id: 'xhs-r1', title: '记录条', note: noteLog },
      ],
    }),
    '_archive/problems-summary.json': JSON.stringify({ needs_human: 0, auto: 0, gave_up: 0, skipped: 0 }),
    '_archive/sync-log.jsonl': JSON.stringify({ run_id: 'run1', started_at: '2026-11-27T20:00:00+11:00', finished_at: '2026-11-27T20:01:00+11:00', ok: false, errors: [{ code: 'TRANSIENT.TIMEOUT', reason: '超时' }], items: [{ id: 'xhs-r1', title: '记录条', note: noteLog, ok: true }] }) + '\n',
    [inbox]: '无新链接',
    [noteRight]: '# 原文',
    [noteProb]: '# 问题',
    [noteLog]: '# 记录',
  }, new Set(['_archive/catalog-data.json', '_archive/problems-summary.json', '_archive/sync-log.jsonl']), { TFileCtor: obs.TFile });

  const ctx = {
    module: { exports: {} }, process, setTimeout, clearTimeout, setInterval, clearInterval, console, Buffer, URL,
    document: dom.document, window: { confirm: () => false },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    require: n => {
      if (n === 'obsidian') return obs;
      if (n === 'electron' || n === '@electron/remote') return { shell: { openPath: async () => '', openExternal: async () => {}, showItemInFolder() {} }, webUtils: {} };
      if (n === 'child_process') return { spawn() { throw new Error('测试里不许起进程'); } };
      return require(n);
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'obsidian-plugins/link-brain-actions/main.js'), 'utf8'), ctx, { filename: 'main.js' });
  const Plugin = ctx.module.exports;
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'obsidian-plugins/link-brain-actions/manifest.json'), 'utf8'));
  const p = new Plugin(W.app, { ...manifest, dir: '.obsidian/plugins/link-brain-actions' });
  p.loadData = async () => null;
  p.saveData = async () => {};
  p.lbRoot = '';
  p.settings = {};

  // 4a. openArchiveSource 对未进 fileMap 的原文先对账再开右栏
  const host = dom.document.createElement('div');
  W.workspace.activeLeaf.view.containerEl.appendChild(host);
  await p.openArchiveSource(noteRight, host, false, []);
  assert.ok(W.reconciledCalls.includes(noteRight), 'openArchiveSource 应先对账');
  assert.equal(W.workspace.leaves.at(-1).opened.at(-1)[0], noteRight);

  // 4b. openVaultNote 对未进 fileMap 的笔记先对账再打开；磁盘真缺失抛中文提示且不建空白文件
  await p.openVaultNote(noteProb, false);
  assert.ok(W.reconciledCalls.includes(noteProb), 'openVaultNote 应先对账');
  assert.equal(W.workspace.activeLeaf.opened.at(-1)[0], noteProb);
  await assert.rejects(() => p.openVaultNote(noteMissing, false), /找不到本地笔记文件/);
  assert.equal(W.createdBlankFiles.length, 0);

  // 4c. ingestInbox 当投喂文件在磁盘已存在但未进 fileMap 时，不对 vault.create 撞 File already exists.
  await p.ingestInbox();
  assert.ok(W.reconciledCalls.includes(inbox), 'ingestInbox 应先对账');
  assert.equal(W.vaultCreateCalls.length, 0, '磁盘已有投喂文件时不得再调 vault.create');
  assert.equal(W.alreadyExistsErrors.length, 0);

  // 4d. problems-ui / report-ui / note-tools 的打开入口统一接入 openVaultNote
  const problemsSrc = fs.readFileSync(path.join(ROOT, 'obsidian-plugins/link-brain-actions/problems-ui.js'), 'utf8');
  const reportSrc = fs.readFileSync(path.join(ROOT, 'obsidian-plugins/link-brain-actions/report-ui.js'), 'utf8');
  const noteToolsSrc = fs.readFileSync(path.join(ROOT, 'obsidian-plugins/link-brain-actions/note-tools.js'), 'utf8');
  assert.ok(problemsSrc.includes('plugin.openVaultNote'), 'problems-ui 走 openVaultNote');
  assert.ok(reportSrc.includes('plugin.openVaultNote'), 'report-ui 走 openVaultNote');
  assert.ok(noteToolsSrc.includes('plugin.openVaultNote'), 'note-tools 分 P 跳转走 openVaultNote');

  // 验证 reportUI SyncLogModal 点击条目走 openVaultNote 且不撞 openLinkText
  W.fileMap.delete(noteLog);
  const rui = p.reportUI();
  const rm = rui.open();
  await tick();
  const rLink = rm.contentEl.querySelector('.lb-synclog-title');
  assert.ok(rLink && typeof rLink.onclick === 'function', 'SyncLogModal 应渲染可点击的笔记标题');
  await rLink.onclick({ preventDefault() {} });
  assert.ok(W.reconciledCalls.includes(noteLog), 'SyncLogModal 点笔记应触发 reconcileInternalFile');
  assert.equal(W.workspace.activeLeaf.opened.at(-1)[0], noteLog);
  assert.equal(W.openLinkTextCalls.length, 0);

  // 验证 problemsUI ProblemsModal 点击「查看」走 openVaultNote 且不撞 openLinkText
  W.fileMap.delete(noteProb);
  p.runPy = async args => {
    if (args.includes('list')) {
      return { code: 0, json: { ok: true, problems: [{ key: 'k1', item_id: 'xhs-p1', code: 'PERMANENT.PDF_ENCRYPTED', title: '问题条', reason: 'test', group: 'gave_up', category: 'fetch', ts: '2026-11-27T20:00:00+11:00' }] } };
    }
    return { code: 0, json: { ok: true } };
  };
  const pui = p.problemsUI();
  const pm = pui.open();
  await tick();
  const pBtn = pm.contentEl.querySelector('.lb-problem-open');
  assert.ok(pBtn && typeof pBtn.onclick === 'function', 'ProblemsModal 应渲染「查看」按钮');
  await pBtn.onclick();
  assert.ok(W.reconciledCalls.includes(noteProb), 'ProblemsModal 点「查看」应触发 reconcileInternalFile');
  assert.equal(W.workspace.activeLeaf.opened.at(-1)[0], noteProb);
  assert.equal(W.openLinkTextCalls.length, 0);
}

(async () => {
  await testCatalogAndPageLib();
  await testPluginMethods();
  console.log('PASS open unreconciled 1127: unreconciled on-disk notes reconcile via adapter.reconcileInternalFile and open via leaf.openFile without "File already exists.", missing disk files never create blanks via openLinkText, # filenames stay intact, plugin openArchiveSource / openVaultNote / ingestInbox / problems-ui / report-ui covered');
})().catch(e => { console.error(e); process.exit(1); });
