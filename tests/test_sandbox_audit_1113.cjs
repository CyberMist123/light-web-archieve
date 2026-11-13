// 1113 沙盒全链路体检回归单测（不起真进程）：
//   1. 首次启用缺失后端时，startup() 先把 backendInstalling 置真再打开设置页（避免 01-06 卡片同时拉起失败红框）；
//      已经在插件设置页里时不再叠右上角重复 Notice；
//   2. 非独占短查询（spawnPy exclusive:false）并发上限为 3，避免设置页打开瞬间拉起近十棵 Python 进程树；带 input 或独占调用不受排队阻塞；
//   3. 网页端（remote-ui）未开启时状态文案直接落「○ 没开」，不永久卡在「读取中…」；
//   4. 目录页 B 站多 P 折叠保留任意分 P 的星标、标签与分 P 标题摘要，且缓存页挂回（onReuse/onAdopt）重置 leaving=false。
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), assert = require('assert/strict');
const { EventEmitter } = require('events');
const { makeDom } = require('./_fakedom.cjs');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_DIR = path.join(ROOT, 'obsidian-plugins', 'link-brain-actions');
process.env.LINK_BRAIN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-audit1113-home-'));

// ── 1. onboarding startup 顺序与重复 Notice 抑制 ──
{
  const makeOnboarding = require(path.join(PLUGIN_DIR, 'onboarding-ui.js'));
  const notified = [];
  let installingAtOpen = null;
  let installingNow = false;
  let finishInstall = null;
  const tabObj = { id: 'link-brain-actions' };
  const fakePlugin = {
    manifest: { id: 'link-brain-actions' },
    settings: { vaultSubdir: '', onboarding: {} },
    settingTab: tabObj,
    app: {
      vault: { adapter: { exists: async () => false } },
      setting: { activeTab: tabObj },
    },
    currentBackend: () => ({ mode: 'missing', exe: null }),
    lbPath: p => p,
    saveSettings: async () => {},
    notify: m => notified.push(m),
    backendMissingText: () => '没找到后端',
    copyText: () => {},
    openSetupPage: () => { installingAtOpen = installingNow; },
    homeUI: () => ({
      state: () => ({}),
      backendInstalling: () => installingNow,
      installBackend: () => new Promise(resolve => { installingNow = true; finishInstall = resolve; }),
      firstRun: async () => {},
    }),
  };
  const ob = makeOnboarding({
    Notice: class { constructor(m) { notified.push(m); } },
    Setting: class {},
  }, fakePlugin);
  (async () => {
    const pStart = ob.startup();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(installingAtOpen, true, 'openSetupPage 触发渲染时 backendInstalling 必须已为 true');
    assert.equal(notified.length, 0, '已在当前插件设置页内时不应再叠发右上角通知');
    finishInstall({ ok: true });
    await pStart;

    // ── 2. spawnPy 非独占并发上限 = 2 ──
    let active = 0, peak = 0;
    const pending = [];
    function fakeSpawn() {
      const c = new EventEmitter();
      c.pid = 9000 + pending.length;
      c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdout.setEncoding = () => {};
      c.stdin = new EventEmitter(); c.stdin.write = () => {}; c.stdin.end = () => {};
      active++;
      if (active > peak) peak = active;
      pending.push(() => { active--; c.stdout.emit('data', Buffer.from('{"ok":true}\n')); c.emit('close', 0); });
      return c;
    }
    const obsidianStub = { Plugin: class {}, PluginSettingTab: class {}, Modal: class {}, Setting: class {}, Notice: class {}, Menu: class {}, TFile: class {}, MarkdownView: class {} };
    const ctx = {
      module: { exports: {} }, process, setTimeout, clearTimeout, console, Buffer, navigator: {}, window: {},
      require: n => n === 'obsidian' ? obsidianStub : n === 'child_process' ? { spawn: fakeSpawn } : require(n),
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(PLUGIN_DIR, 'main.js'), 'utf8'), ctx);
    const Plugin = ctx.module.exports;
    const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-audit1113-vault-'));
    const p = new Plugin();
    p.manifest = { id: 'link-brain-actions', version: '0.2.5', dir: '.obsidian/plugins/link-brain-actions' };
    p.app = { vault: { adapter: { getBasePath: () => tmpVault, exists: async () => false, list: async () => ({ folders: [] }) }, configDir: '.obsidian' }, workspace: {} };
    p.settings = Plugin.mergeSettings({ backendCommand: 'fake-link-brain' });
    p.vaultRoot = tmpVault;
    p.collectionRoot = tmpVault;
    p.currentBackend = () => ({ mode: 'cli', exe: 'fake-link-brain', prefix: [], cwd: tmpVault, detail: 'fake-link-brain' });

    const jobs = [1, 2, 3, 4, 5, 6].map(i => p.runPy(['doctor', '--json', String(i)], { exclusive: false, timeoutMs: 5000 }));
    await new Promise(r => setTimeout(r, 15));
    assert.equal(active, 3, '6 个并发只读查询同时最多跑 3 个');
    assert.equal(peak, 3, '峰值并发不超过 3');
    // 带 input 的写调用（如 pwiki save）不受探针队列阻塞
    const writeJob = p.runPy(['pwiki', 'save'], { input: 'body', timeoutMs: 5000 });
    await new Promise(r => setTimeout(r, 10));
    assert.equal(active, 4, '带 stdin 的写调用直通不被只读探针队列堵住');
    while (pending.length) {
      const fn = pending.shift();
      fn();
      await new Promise(r => setTimeout(r, 10));
    }
    await Promise.all([...jobs, writeJob]);

    // ── 3. remote-ui 未开启时不卡「读取中…」 ──
    const remoteSrc = fs.readFileSync(path.join(PLUGIN_DIR, 'remote-ui.js'), 'utf8');
    assert.ok(remoteSrc.includes("!status ? (!s().enabled ? '○ 没开' : '读取中…')"), '网页端未开启且未探活时应直接显示 ○ 没开');

    // ── 4. catalog-view 多 P 折叠与 leaving 复位 + wiki-view 拆段 Ctrl+Z 不吞后半段 ──
    const catSrc = fs.readFileSync(path.join(ROOT, 'link_brain', 'assets', 'catalog-view.js'), 'utf8');
    assert.ok(catSrc.includes('starred: g.some(([, x]) => !!x.starred)'), 'B 站多 P 折叠卡应保留分 P 星标');
    assert.ok(catSrc.includes('_partIds: g.map(([, x]) => x.id)'), 'B 站多 P 折叠卡应记录 _partIds');
    assert.ok(/onReuse:\s*\(\)\s*=>\s*\{\s*leaving\s*=\s*false;/.test(catSrc), 'onReuse 挂回时必须重置 leaving = false');
    const wikiSrc = fs.readFileSync(path.join(ROOT, 'link_brain', 'assets', 'wiki-view.js'), 'utf8');
    assert.ok(wikiSrc.includes('closeEditor(); undoPage(E.p); return;'), 'Wiki 未改动块编辑框按 Ctrl+Z 必须先 closeEditor() 丢弃未提交拆段尾块再 undoPage，不能 commitEditor 吞后半段');

    console.log('sandbox audit 1113 regression checks passed');
  })().catch(e => { console.error(e); process.exit(1); });
}
