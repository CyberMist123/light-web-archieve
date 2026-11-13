// P0（BUGS-1024 根因）：插件拉起 Python 只认一个解释器——设置「Python 路径」（data.json 的 pythonPath）。
// 断言：
//   1. pickPython：用户配了用配的；没配时程序目录下有 .venv（Windows .venv/Scripts/python.exe，其他 .venv/bin/python）用它；都没有退回 python；
//   2. 仓库模式下所有起进程（runPy / spawnPy）和写给外部客户端的 MCP 命令（mcpArgv）都用这个解释器；
//   3. 旧设置没有 pythonPath：合并后为空串 = 按默认找，不报错。
// 不起真进程（CONVENTIONS §7.5）：child_process 是记账的假 spawn。
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), assert = require('assert/strict');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_DIR = 'obsidian-plugins/link-brain-actions';
// 1102：托管目录（~/.link-brain/py）按真实 HOME 找——作者本机真装了一个，用例要隔离到临时目录，不然「PATH 上有 → 裸 python」会命中托管 python
process.env.LINK_BRAIN_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-pp-home-'));
const obsidianStub = { Plugin: class {}, PluginSettingTab: class {}, Modal: class {}, Setting: class {}, Notice: class {}, Menu: class {}, TFile: class {}, MarkdownView: class {} };

const spawned = [];
function fakeSpawn(exe, args, opts) {
  const c = new EventEmitter();
  c.pid = 7000 + spawned.length;
  c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdout.setEncoding = () => {};
  c.stdin = new EventEmitter(); c.stdin.write = () => {}; c.stdin.end = () => {};
  spawned.push({ exe, args, opts });
  setTimeout(() => { c.stdout.emit('data', Buffer.from('{"ok":true}\n')); c.emit('close', 0); }, 0);
  return c;
}
const context = { module: { exports: {} }, process, setTimeout, clearTimeout, console, Buffer, navigator: {}, window: {},
  require: n => n === 'obsidian' ? obsidianStub : n === 'child_process' ? { spawn: fakeSpawn } : require(n) };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(ROOT, PLUGIN_DIR, 'main.js'), 'utf8') + '\nmodule.exports.__merge = module.exports.mergeSettings;', context);
const Plugin = context.module.exports;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-py-'));
const repo = path.join(tmp, 'repo'), repoVault = path.join(repo, 'vault');
fs.mkdirSync(path.join(repo, 'link_brain'), { recursive: true }); fs.writeFileSync(path.join(repo, 'link_brain', '__init__.py'), '');
fs.mkdirSync(path.join(repoVault, '_archive'), { recursive: true });

function makePlugin(base, saved = {}) {
  const p = new Plugin();
  p.manifest = { id: 'link-brain-actions', version: '0.2.0', dir: '.obsidian/plugins/link-brain-actions' };
  p.app = { vault: { adapter: { getBasePath: () => base, exists: async () => false, list: async () => ({ folders: [] }) }, configDir: '.obsidian' }, workspace: {} };
  p.settings = Plugin.__merge(saved);
  return p;
}

(async () => {
  // ── 1. 纯函数 ──
  assert.equal(typeof Plugin.pickPython, 'function', '要导出 pickPython 给单测');
  const winVenv = path.join('/repo', '.venv', 'Scripts', 'python.exe'), nixVenv = path.join('/repo', '.venv', 'bin', 'python');
  const has = set => f => set.has(f);
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '', platform: 'win32', exists: has(new Set([winVenv])) }), winVenv, '有 .venv 用它');
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '', platform: 'linux', exists: has(new Set([nixVenv])) }), nixVenv, '非 Windows 看 .venv/bin/python');
  // 1102：没 .venv → whichCommand 找 python（托管目录 → PATH）：PATH 上有 → 裸 python（spawn 自己按 PATH 找）；哪都没有 → null = 没有 Python；
  //       Windows 11 只找到商店别名桩 …\Microsoft\WindowsApps\python.exe → 也是 null（起了只弹商店、退出码 9009）
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '', platform: 'win32', exists: () => false }), null, '没 .venv、PATH 也没有 → null（找不到 Python）');
  assert.equal(Plugin.pickPython({ root: null, configured: undefined, platform: 'win32', exists: () => false, which: () => null }), null, '没有程序目录、也找不到 → null');
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '', platform: 'win32', exists: () => false, which: c => (c === 'python' ? 'C:\\Python312\\python.exe' : null) }), 'python', 'PATH 上有 → 裸 python');
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '', platform: 'win32', exists: () => false, which: () => 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe' }), null, '商店别名桩 = 没有 Python');
  assert.equal(Plugin.isWindowsAppsStub('C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\python3.exe'), true);
  assert.equal(Plugin.isWindowsAppsStub('C:\\Python312\\python.exe'), false);
  {   // 托管目录里的 python（不在 PATH 上）→ 给绝对路径
    const mp = Plugin.managedPaths({ platform: 'win32', env: { LINK_BRAIN_HOME: 'C:\\lbhome' }, readFile: () => { throw new Error('no'); } });
    assert.equal(mp.python, path.win32.join('C:\\lbhome', 'py', 'Scripts', 'python.exe'));   // 按 win32 拼，Linux 上跑也一致
    const prevHome = process.env.LINK_BRAIN_HOME; process.env.LINK_BRAIN_HOME = 'C:\\lbhome';
    try { assert.equal(Plugin.pickPython({ root: '/repo', configured: '', platform: 'win32', exists: f => f === mp.python }), mp.python, '托管目录的 python 给绝对路径'); }
    finally { if (prevHome == null) delete process.env.LINK_BRAIN_HOME; else process.env.LINK_BRAIN_HOME = prevHome; }
  }
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '  D:/py311/python.exe ', platform: 'win32', exists: has(new Set([winVenv])) }), 'D:/py311/python.exe', '用户配了用配的（去首尾空白）');
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '"C:/Program Files/Py/python.exe"', platform: 'win32', exists: () => false }), 'C:/Program Files/Py/python.exe', '带引号的路径去掉引号');

  const isRepo = r => r === '/repo';
  let b = Plugin.pickBackend({ candidates: ['/repo'], isRepo, which: () => null, python: 'D:/py311/python.exe' });
  assert.equal(b.mode, 'repo'); assert.equal(b.exe, 'D:/py311/python.exe'); assert.match(b.command, /py311.*-m link_brain/);

  // 1024 返修（复审 python 中1）：相对路径按程序目录解析（不按 Obsidian 的当前目录）；设置页标出找不到的路径
  assert.equal(Plugin.pickPython({ root: '/repo', configured: '.venv/Scripts/python.exe', platform: 'win32', exists: () => false }),
    path.resolve('/repo', '.venv/Scripts/python.exe'), '相对路径按程序目录解析');
  assert.equal(Plugin.pickPython({ root: '/repo', configured: 'python3', platform: 'linux', exists: () => false }), 'python3', '裸命令名照旧交给 PATH');
  assert.equal(typeof Plugin.pythonDesc, 'function', '要导出 pythonDesc 给单测');
  assert.equal(Plugin.pythonDesc('D:/nope/python.exe', () => false), '当前：D:/nope/python.exe（找不到这个文件）');
  assert.equal(Plugin.pythonDesc('D:/py/python.exe', () => true), '当前：D:/py/python.exe');
  assert.equal(Plugin.pythonDesc('python', () => false), '当前：python', '裸命令名不按文件查');

  // ── 2. 旧设置没有 pythonPath ──
  assert.equal(Plugin.__merge({}).pythonPath, '', '默认空 = 按默认找');

  // ── 3. 真走 locateCollection：没 .venv → python；有 .venv → 它；配了 → 配的。起进程和 MCP 命令一致 ──
  // 1113：造一个含假 python 的临时 PATH 目录，不依赖跑测试的宿主机器恰好把全局 python 放进系统 PATH（只有 WindowsApps 桩时也不误挂）
  const fakePathBin = path.join(tmp, 'pathbin');
  fs.mkdirSync(fakePathBin, { recursive: true });
  fs.writeFileSync(path.join(fakePathBin, process.platform === 'win32' ? 'python.exe' : 'python'), '', { mode: 0o755 });
  const origPathKey = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') || 'PATH';
  const origPathVal = process.env[origPathKey];
  process.env[origPathKey] = fakePathBin + (process.platform === 'win32' ? ';' : ':') + (origPathVal || '');
  let p = makePlugin(repoVault);
  try {
    await p.locateCollection();
  } finally {
    if (origPathVal === undefined) delete process.env[origPathKey]; else process.env[origPathKey] = origPathVal;
  }
  assert.equal(p.backend.mode, 'repo'); assert.equal(p.backend.exe, 'python');
  assert.equal(p.mcpArgv()[0], 'python');

  const venvPy = process.platform === 'win32' ? path.join(repo, '.venv', 'Scripts', 'python.exe') : path.join(repo, '.venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(venvPy), { recursive: true }); fs.writeFileSync(venvPy, '');
  p = makePlugin(repoVault);
  await p.locateCollection();
  const realVenv = path.join(fs.realpathSync.native(repo), path.relative(repo, venvPy));
  assert.equal(p.backend.exe, realVenv, '程序目录下有 .venv 就用它');
  spawned.length = 0;
  const r = await p.runPy(['-m', 'link_brain', 'catalog']);
  assert.equal(r.code, 0);
  assert.equal(spawned[0].exe, realVenv, 'runPy 起的就是 .venv 的 python');
  assert.deepEqual([...p.mcpArgv()], [realVenv, '-m', 'link_brain', 'mcp'], '写给外部客户端的 MCP 命令同一个解释器');

  // 这一段走的是真 process.platform：样本得是本平台的绝对路径（D:/… 在 Linux 上算相对路径，会被按程序目录解析）
  const absPy = process.platform === 'win32' ? 'D:/py311/python.exe' : '/opt/py311/bin/python3';
  p = makePlugin(repoVault, { pythonPath: absPy });
  await p.locateCollection();
  assert.equal(p.backend.exe, absPy, '配了用配的');
  assert.equal(p.mcpArgv()[0], absPy);
  spawned.length = 0;
  await p.spawnPy(['-m', 'link_brain', 'doctor']);
  assert.equal(spawned[0].exe, absPy);

  // 没走过 onload（单测 / 早期调用）：照旧 python
  const bare = makePlugin(repoVault);
  assert.equal(bare.currentBackend().exe, 'python');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ok test_python_path');
})().catch(e => { console.error(e); process.exit(1); });
