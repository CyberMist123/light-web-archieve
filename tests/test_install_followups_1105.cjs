// 1105（GPT 审查 A3 / A4 / B2 / B5 / C）：首次安装链上「后半段」的交接——
//   1. 语音转文字（约 2 GB）从哪个入口勾上都接同一个后台下载（setChoice / setFeature / applyPreset）；装成后清待办、合补丁；
//   2. 后端还没好时勾上 → 待办记进 data.json（setup.asrPending）；取消勾选撤掉；重开 Obsidian（firstRun）接着装；
//   3. 下载期间取消了勾选 → 结果里的 asrAI.mode 不合进来（路径 / 端口照收）；
//   4. 扫码后「跑完接着同步」记进 data.json（setup.syncAfterRun）；这一轮自己已经同步（result.synced）就不再多跑一轮；关了 Obsidian 下次启动补跑；
//   5. afterLogin：这一轮还没走到「确认登录」就扫上了 → 不另排一轮；走过了才排；
//   6. 续画时正在做的那一步带磁盘里的 detail。
// 不起真进程：child_process 是替身。
'use strict';
const fs = require('fs'), vm = require('vm'), assert = require('assert/strict');
const { EventEmitter } = require('events');
const { makeDom } = require('./_fakedom.cjs');

const dom = makeDom();
const El = dom.document.createElement('div').constructor;
El.prototype.removeClass = function (...c) { this.classList.remove(...c); };
El.prototype.toggleClass = function (c, on) { this.classList.toggle(c, on); };
class FakeSetting {
  constructor(container) {
    this.settingEl = container.createDiv({ cls: 'setting-item' });
    const info = this.settingEl.createDiv({ cls: 'setting-item-info' });
    this.nameEl = info.createDiv({ cls: 'setting-item-name' });
    this.descEl = info.createDiv({ cls: 'setting-item-description' });
    this.controlEl = this.settingEl.createDiv({ cls: 'setting-item-control' });
  }
  setName(n) { this.nameEl.setText(n); return this; }
  setDesc(d) { this.descEl.setText(d); return this; }
  addButton(cb) { const el = this.controlEl.createEl('button'); const b = { buttonEl: el, setButtonText(t) { el.setText(t); return b; }, setDisabled(v) { el.disabled = !!v; return b; }, onClick(f) { el.onclick = f; return b; } }; cb(b); return this; }
  addToggle(cb) { const el = this.controlEl.createEl('div'); const t = { setValue(v) { el.checked = !!v; return t; }, getValue() { return !!el.checked; }, onChange(f) { el.onchange = () => f(el.checked); return t; } }; cb(t); return this; }
}
const notices = [];
const OBS = { Plugin: class {}, PluginSettingTab: class {}, Modal: class {}, Setting: FakeSetting, Notice: class { constructor(m) { notices.push(m); } }, Menu: class {} };
let spawnImpl = () => { throw new Error('测试里不许 spawn 真进程'); };
const context = { module: { exports: {} }, process, setTimeout, clearTimeout, setInterval, clearInterval, document: dom.document, URL, console, Buffer,
  require: n => n === 'obsidian' ? OBS : n === 'child_process' ? { spawn: (...a) => spawnImpl(...a) } : require(n) };
vm.createContext(context);
vm.runInContext(fs.readFileSync('obsidian-plugins/link-brain-actions/main.js', 'utf8'), context);
const Plugin = context.module.exports;
const homeFactory = require('../obsidian-plugins/link-brain-actions/home-ui.js');
const H = homeFactory._internals;
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };

const PLAN = { ok: true, components: [
  { id: 'core', name: '程序', required: true, status: 'ready', depends: [] },
  { id: 'reader', name: '读取组件', required: true, status: 'ready', depends: ['core'] },
  { id: 'ocr', name: '认字', status: 'ready', depends: ['core'] },
  { id: 'asr', name: '语音', status: 'missing', depends: ['core'] },
  { id: 'capslock', name: 'CapsLock', status: 'missing', depends: ['asr'] },
  { id: 'ai_text', name: '问收藏', needs_key: true, depends: ['core'] },
  { id: 'ai_vision', name: '识图', needs_key: true, depends: ['ocr'] }],
  presets: { light: ['core', 'reader', 'ocr'], recommended: ['core', 'reader', 'ocr', 'asr', 'capslock', 'ai_text'] } };

// —— 子进程替身：记下每次的参数；setup install asr → 可控地给结果；setup run → 给 result（synced 可调）——
const runs = [];
let asrResult = null;          // null = 装完就给 ok 结果；函数 = 由测试决定什么时候给
let runSynced = true;
spawnImpl = (exe, args) => {
  const a = Array.from(args);
  runs.push(a);
  const c = new EventEmitter(); c.pid = 4242; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = new EventEmitter(); c.stdin.write = () => {}; c.stdin.end = () => {};
  const ev = o => Buffer.from(JSON.stringify(o) + '\n');
  const give = (o, code) => { c.stdout.emit('data', ev(o)); c.emit('close', code); };
  if (a.includes('plan')) { setTimeout(() => give(PLAN, 0), 0); return c; }
  if (a.includes('install') && a.includes('asr')) {
    const res = { type: 'result', ok: true, code: '', message: '装好了', settings_patch: { asrAI: { mode: 'capswriter', port: '6016' }, voice: { capsWriterDir: 'D:/cw' } } };
    if (asrResult) asrResult(() => give(res, 0)); else setTimeout(() => give(res, 0), 0);
    return c;
  }
  if (a.includes('run')) {
    setTimeout(() => {
      c.stdout.emit('data', ev({ type: 'progress', stage: 'login', label: '确认小红书登录', index: 3, count: 9, state: 'ok', text: '已登录' }));
      give({ type: 'result', ok: true, code: '', message: '都跑完了', stages: [], synced: runSynced }, 0);
    }, 0);
    return c;
  }
  throw new Error('意外的子进程 ' + a.join(' '));
};
function mkPlugin({ selected = ['core', 'reader', 'ocr'], mode = 'managed', setup = {}, files = {} } = {}) {
  const p = new Plugin();
  p.app = { vault: { adapter: { getBasePath: () => 'D:/vault', exists: async f => f in files, read: async f => { if (!(f in files)) throw new Error('ENOENT'); return files[f]; } } }, workspace: { trigger() {} } };
  p.lbPath = x => x; p.repoRoot = 'D:/repo';
  p.settings = { setup: { selected, ...setup }, voice: { capsLock: false }, ocr: { mode: 'local' }, asrAI: { mode: 'off' }, textAI: { mode: 'off' }, visionAI: { mode: 'off' }, sync: { autoAfterLogin: true } };
  p.saved = null; p.saveSettings = async () => { p.saved = JSON.parse(JSON.stringify(p.settings)); };
  p.notices = []; p.notify = (m, o = {}) => p.notices.push({ m, o });
  p.log = async () => {};
  p.mode = mode;
  p.currentBackend = () => ({ mode: p.mode, exe: p.mode === 'missing' ? null : 'D:/h/py/Scripts/link-brain.exe', command: 'link-brain' });
  p.runPy = async args => { if (args.includes('plan')) return { code: 0, json: PLAN }; throw new Error('意外的调用 ' + args.join(' ')); };
  return p;
}
const asrRuns = () => runs.filter(a => a.includes('install') && a.includes('asr')).length;
const setupRuns = () => runs.filter(a => a.includes('run')).length;

(async () => {
  // —— 1. 三个入口都接同一个后台下载 ——
  {
    const p = mkPlugin(); const h = homeFactory(OBS, p);
    runs.length = 0;
    await h.setFeature('asr', true); await flush(12);
    assert.equal(asrRuns(), 1, '设置④ setFeature 勾上语音：起后台下载');
    assert.ok(p.settings.setup.selected.includes('asr'));
    assert.equal(p.settings.asrAI.mode, 'capswriter', '装成且还勾着：补丁里的 mode 合进来');
    assert.equal(p.settings.asrAI.port, '6016');
    assert.equal(p.settings.setup.asrPending, undefined, '装成了清掉待办');
    assert.equal(p.saved.setup.asrPending, undefined, '…而且存了');
    await h.setFeature('asr', true); await flush(4);
    assert.equal(asrRuns(), 1, '已经勾着：不重复起');
  }
  {
    const p = mkPlugin(); const h = homeFactory(OBS, p);
    runs.length = 0;
    await h.applyPreset('recommended'); await flush(12);
    assert.equal(asrRuns(), 1, '教程「推荐设置」applyPreset：也起后台下载');
  }
  {
    const p = mkPlugin(); const h = homeFactory(OBS, p);
    runs.length = 0;
    await h.setChoice('asr', true); await flush(12);
    assert.equal(asrRuns(), 1, '懒人卡片 setChoice：照旧');
  }

  // —— 2. 后端没好时勾上：待办落盘；取消撤掉；重开接着装 ——
  {
    const p = mkPlugin({ mode: 'missing' }); const h = homeFactory(OBS, p);
    runs.length = 0;
    await h.setChoice('asr', true); await flush(6);
    assert.equal(asrRuns(), 0, '后端没好：先不下');
    assert.equal(p.settings.setup.asrPending, true, '待办记进设置'); assert.equal(p.saved.setup.asrPending, true, '…并存盘');
    await h.setChoice('asr', false); await flush(4);
    assert.equal(p.settings.setup.asrPending, undefined, '取消勾选：撤掉待办'); assert.equal(p.saved.setup.asrPending, undefined);
    await h.setChoice('asr', true); await flush(4);
    // 「重开 Obsidian」：按存盘的设置建一个新插件，后端这时有了
    const again = mkPlugin({ mode: 'managed', selected: p.saved.setup.selected, setup: { asrPending: true, firstRunAt: '2026-11-05T00:00:00Z' } });
    const h2 = homeFactory(OBS, again);
    runs.length = 0;
    assert.equal(await h2.firstRun(), 'done-before');
    await flush(12);
    assert.equal(asrRuns(), 1, '重开后接着装');
    assert.equal(again.settings.setup.asrPending, undefined, '装成了清掉待办');
  }

  // —— 3. 下载期间取消勾选：结果里的 mode 不合进来，路径 / 端口照收 ——
  {
    const p = mkPlugin(); const h = homeFactory(OBS, p);
    runs.length = 0;
    let release = null; asrResult = give => { release = give; };
    await h.setChoice('asr', true); await flush(6);
    assert.equal(asrRuns(), 1); assert.ok(release, '下载进行中');
    await h.setChoice('asr', false); await flush(4);
    assert.equal(p.settings.asrAI.mode, 'off');
    release(); await flush(12);
    assert.equal(p.settings.asrAI.mode, 'off', '取消过了：补丁里的 capswriter 不合进来');
    assert.equal(p.settings.asrAI.port, '6016', '端口照收'); assert.equal(p.settings.voice.capsWriterDir, 'D:/cw');
    asrResult = null;
  }

  // —— 4. 扫码后「跑完接着同步」：落盘；本轮已同步就不再多跑；重开补跑 ——
  {
    const p = mkPlugin({ setup: { firstRunAt: '2026-11-05T00:00:00Z' } }); const h = homeFactory(OBS, p);
    runs.length = 0; runSynced = true;
    h.state().syncAfterRun = true; p.settings.setup.syncAfterRun = true;
    await h.runAll({ quiet: true }); await new Promise(r => setTimeout(r, 1700)); await flush(6);
    assert.equal(setupRuns(), 1, '这一轮自己同步了：不再多跑一轮');
    assert.equal(p.settings.setup.syncAfterRun, undefined, '待办清掉'); assert.equal(p.saved.setup.syncAfterRun, undefined);
    runs.length = 0; runSynced = false;
    h.state().syncAfterRun = true;
    await h.runAll({ quiet: true }); await new Promise(r => setTimeout(r, 1700)); await flush(6);
    assert.equal(setupRuns(), 2, '这一轮没同步到：再跑一轮');
  }
  {
    const p = mkPlugin({ setup: { firstRunAt: '2026-11-05T00:00:00Z', syncAfterRun: true } }); const h = homeFactory(OBS, p);
    runs.length = 0; runSynced = true;
    assert.equal(await h.firstRun(), 'sync-after-login', '关 Obsidian 前排着的「接着同步」：重开补跑');
    await flush(12);
    assert.equal(setupRuns(), 1); assert.equal(p.saved.setup.syncAfterRun, undefined, '待办清掉并存盘');
  }

  // —— 5. afterLogin：这一轮还没走到「确认登录」就扫上了 → 不另排；走过了才排（并落盘）——
  {
    const p = mkPlugin({ setup: { firstRunAt: 'x' } });
    const h = homeFactory(OBS, p);
    p.homeUI = () => h;
    p.readSyncStatus = async () => ({});
    p.running = '装好并跑完';
    h.state().run = { state: 'running', stages: { catalog_first: { state: 'ok' }, install: { state: 'running' } }, current: 'install' };
    await p.afterLogin({ id: 'xhs', afterLoginNotice: '登好了' });
    assert.equal(h.state().syncAfterRun, undefined, '还没到登录那一步：这一轮自己会同步');
    assert.equal(p.settings.setup.syncAfterRun, undefined);
    h.state().run = { state: 'running', stages: { login: { state: 'waiting' }, sync: { state: 'skipped' } }, current: 'catalog' };
    await p.afterLogin({ id: 'xhs', afterLoginNotice: '登好了' });
    assert.equal(h.state().syncAfterRun, true, '登录那一步已经过去（等扫码）：跑完接着同步');
    assert.equal(p.saved.setup.syncAfterRun, true, '…并落盘');
    p.running = null;
  }

  // —— 6. 续画：正在做的那一步带磁盘里的 detail ——
  {
    const r = H.runFromState({ running: true, pid: 1, started_at: '2026-11-05T01:00:00+11:00', current: 'install', detail: 'ocr', stages: [{ id: 'catalog_first', label: '生成目录页', state: 'ok', text: '完成' }] }, true);
    assert.equal(r.stages.install.text, 'ocr');
    assert.equal(r.stages.install.state, 'running');
  }
  console.log('PASS install follow-ups (1105): asr from every entry + pending persisted + cancel keeps mode off; syncAfterRun persisted / not doubled; afterLogin stage-aware; resume detail');
})().catch(e => { console.error(e); process.exit(1); });
