// 1202 隐藏归档插件层单测：archive-layout / hidden-media / data-watcher / image-actions / danmaku / chat-view / lb-page-lib
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeDom, makeApp, asset, ROOT } = require('./_fakedom.cjs');

const PLUGIN_DIR = path.join(ROOT, 'obsidian-plugins', 'link-brain-actions');
const archiveLayout = require(path.join(PLUGIN_DIR, 'archive-layout.js'));
const hiddenMediaMod = require(path.join(PLUGIN_DIR, 'hidden-media.js'));
const createDataWatcher = require(path.join(PLUGIN_DIR, 'data-watcher.js'));
const imageActionsMod = require(path.join(PLUGIN_DIR, 'image-actions.js'));
const danmakuMod = require(path.join(PLUGIN_DIR, 'danmaku.js'));

async function testArchiveLayout() {
  const mkAdapter = (existing, folders = []) => ({
    exists: async p => existing.has(String(p).replace(/\\/g, '/')),
    list: async () => ({ folders, files: [] }),
  });

  // 空库默认可见布局（P7 手机承诺）
  let det = await archiveLayout.detectLayout(mkAdapter(new Set()), '');
  assert.strictEqual(det.layout, 'visible');
  assert.strictEqual(det.archiveDir, '_archive');
  assert.strictEqual(det.trashDir, '_trash');

  // 仅可见
  det = await archiveLayout.detectLayout(mkAdapter(new Set(['_archive'])), '');
  assert.strictEqual(det.layout, 'visible');

  // 仅隐藏
  det = await archiveLayout.detectLayout(mkAdapter(new Set(['._archive'])), '');
  assert.strictEqual(det.layout, 'hidden');
  assert.strictEqual(det.archiveDir, '._archive');
  assert.strictEqual(det.trashDir, '._trash');

  // 冲突
  det = await archiveLayout.detectLayout(mkAdapter(new Set(['_archive', '._archive'])), '');
  assert.strictEqual(det.layout, 'conflict');
  assert.strictEqual(det.hasVisible, true);
  assert.strictEqual(det.hasHidden, true);

  // 子目录根识别（隐藏布局）
  const subRoot = await archiveLayout.findCollectionRoot(
    mkAdapter(new Set(['MyCol/._archive/catalog-data.json']), ['Notes', 'MyCol'])
  );
  assert.strictEqual(subRoot, 'MyCol');

  // extractArchiveRel：两种布局 + URL 编码 + 拦截越界
  const vis = archiveLayout.extractArchiveRel('app://local/D:/v/_archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg?123');
  assert.deepStrictEqual(vis, {
    archiveDir: '_archive',
    tail: 'xiaohongshu/id1/raw/v0001/assets/image-01.jpg',
    rel: '_archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg',
    source: 'xiaohongshu',
    sourceId: 'id1',
    hidden: false,
  });
  const hid = archiveLayout.extractArchiveRel('app://local/D:/v/._archive/bilibili/BV1xx411c7mD/raw/v0001/assets/%E5%B0%81%E9%9D%A2.jpg');
  assert.strictEqual(hid.archiveDir, '._archive');
  assert.strictEqual(hid.hidden, true);
  assert.strictEqual(hid.source, 'bilibili');
  assert.strictEqual(hid.sourceId, 'BV1xx411c7mD');
  assert.strictEqual(hid.rel, '._archive/bilibili/BV1xx411c7mD/raw/v0001/assets/封面.jpg');
  assert.strictEqual(archiveLayout.extractArchiveRel('app://local/D:/v/._archive/xiaohongshu/../secret'), null);
  assert.strictEqual(archiveLayout.extractArchiveRel('data:image/png;base64,AAA'), null);

  // rebase & isInternalTop
  assert.strictEqual(archiveLayout.rebaseArchivePath('_archive/a/b', '._archive', '._trash'), '._archive/a/b');
  assert.strictEqual(archiveLayout.rebaseArchivePath('._trash/x', '_archive', '_trash'), '_trash/x');
  assert.strictEqual(archiveLayout.rebaseArchivePath('_attachments/a/b', '._archive', '._trash'), '_attachments/a/b');
  assert.strictEqual(archiveLayout.isInternalTop('_attachments'), true);
  assert.strictEqual(archiveLayout.isInternalTop('._archive'), true);
  assert.strictEqual(archiveLayout.isInternalTop('Web'), false);
  assert.strictEqual(archiveLayout.isLegacyDataviewBlock('```dataviewjs\nfoo("._archive/x")\n```'), true);
  console.log('ok  archive-layout.js 布局检测 / 路径解析 / 越界拦截');
}

async function testHiddenMedia() {
  // resolveRelativePath
  assert.strictEqual(
    hiddenMediaMod.resolveRelativePath('Web/Xiaohongshu/note.md', '../../._archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg'),
    '._archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg'
  );
  assert.strictEqual(
    hiddenMediaMod.resolveRelativePath('Web/Xiaohongshu/note.md', 'app://obsidian.md/._archive/xiaohongshu/id1/raw/v0001/assets/a%20b.jpg'),
    '._archive/xiaohongshu/id1/raw/v0001/assets/a b.jpg'
  );
  assert.strictEqual(hiddenMediaMod.resolveRelativePath('Web/note.md', '../../../../outside.jpg'), null);
  assert.strictEqual(hiddenMediaMod.resolveRelativePath('Web/note.md', 'app://local/D:/v/._archive/a.jpg'), null);
  assert.strictEqual(hiddenMediaMod.resolveRelativePath('Web/note.md', 'https://example.com/a.jpg'), null);

  const dom = makeDom();
  const D = dom.document;
  const adapter = { getResourcePath: p => 'app://local/V/' + p };

  // 可见布局路径不改写
  const visWrap = D.createElement('div');
  const visImg = D.createElement('img');
  visImg.setAttribute('src', '../../_archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg');
  visWrap.appendChild(visImg);
  assert.strictEqual(hiddenMediaMod.rewriteContainer(visWrap, 'Web/Xiaohongshu/note.md', adapter), 0);
  assert.strictEqual(visImg.getAttribute('src'), '../../_archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg');

  // 隐藏布局：img + video poster + source src + audio src 全改写，保留 loading="lazy" 与宽高，video.load() 调一次
  const hidWrap = D.createElement('div');
  const img = D.createElement('img');
  img.setAttribute('src', '../../._archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg');
  img.setAttribute('loading', 'lazy');
  img.setAttribute('width', '800');
  hidWrap.appendChild(img);

  let loadCount = 0;
  const video = D.createElement('video');
  video.setAttribute('poster', '../../._archive/bilibili/BV1xx/raw/v0001/assets/cover.jpg');
  video.readyState = 0;
  video.load = () => { loadCount++; };
  const source = D.createElement('source');
  source.setAttribute('src', '../../._archive/bilibili/BV1xx/raw/v0001/assets/video.mp4');
  video.appendChild(source);
  hidWrap.appendChild(video);

  const audio = D.createElement('audio');
  audio.setAttribute('src', '../../._archive/xiaohongshu/id1/raw/v0001/assets/voice.mp3');
  hidWrap.appendChild(audio);

  const n = hiddenMediaMod.rewriteContainer(hidWrap, 'Web/Xiaohongshu/note.md', adapter);
  assert.strictEqual(n, 4);
  assert.strictEqual(img.getAttribute('src'), 'app://local/V/._archive/xiaohongshu/id1/raw/v0001/assets/image-01.jpg');
  assert.strictEqual(img.getAttribute('loading'), 'lazy');
  assert.strictEqual(img.getAttribute('width'), '800');
  assert.strictEqual(video.getAttribute('poster'), 'app://local/V/._archive/bilibili/BV1xx/raw/v0001/assets/cover.jpg');
  assert.strictEqual(source.getAttribute('src'), 'app://local/V/._archive/bilibili/BV1xx/raw/v0001/assets/video.mp4');
  assert.strictEqual(audio.getAttribute('src'), 'app://local/V/._archive/xiaohongshu/id1/raw/v0001/assets/voice.mp3');
  assert.strictEqual(loadCount, 1);
  // 再跑一遍幂等，不再重调 load()
  assert.strictEqual(hiddenMediaMod.rewriteContainer(hidWrap, 'Web/Xiaohongshu/note.md', adapter), 0);
  assert.strictEqual(loadCount, 1);

  // 实时预览 MutationObserver：可见布局不挂，切隐藏后挂上，detach 摘除
  let obsCreated = 0, obsDisconnected = 0, obsCb = null;
  class FakeMO {
    constructor(cb) { obsCreated++; obsCb = cb; }
    observe() {}
    disconnect() { obsDisconnected++; }
  }
  const lpEl = D.createElement('div');
  const lpImg = D.createElement('img');
  lpImg.setAttribute('src', '../../._archive/xiaohongshu/id2/raw/v0001/assets/image-01.jpg');
  lpEl.appendChild(lpImg);
  const plugin = {
    archiveLayout: 'visible',
    registerMarkdownPostProcessor() {},
    registerEvent() {},
    app: {
      vault: { adapter },
      workspace: {
        on: () => ({}),
        iterateAllLeaves: fn => fn({ view: { file: { path: 'Web/Xiaohongshu/a.md' }, containerEl: lpEl, getViewType: () => 'markdown' } }),
      },
    },
  };
  const hm = hiddenMediaMod({}, plugin, { document: D, MutationObserver: FakeMO });
  hm.attach();
  assert.strictEqual(obsCreated, 0, '可见布局不挂 MutationObserver');
  plugin.archiveLayout = 'hidden';
  hm.syncLayout();
  assert.strictEqual(obsCreated, 1, '隐藏布局挂上 MutationObserver');
  await Promise.resolve();
  assert.strictEqual(lpImg.getAttribute('src'), 'app://local/V/._archive/xiaohongshu/id2/raw/v0001/assets/image-01.jpg');
  // 模拟 CM6 实时预览插入新图
  const lpImg2 = D.createElement('img');
  lpImg2.setAttribute('src', '../../._archive/xiaohongshu/id2/raw/v0001/assets/image-02.jpg');
  lpEl.appendChild(lpImg2);
  obsCb([{ addedNodes: [lpImg2] }]);
  await Promise.resolve();
  assert.strictEqual(lpImg2.getAttribute('src'), 'app://local/V/._archive/xiaohongshu/id2/raw/v0001/assets/image-02.jpg');
  hm.detach();
  assert.strictEqual(obsDisconnected, 1, 'detach 断开 MutationObserver');
  console.log('ok  hidden-media.js 阅读视图 + 实时预览 + 可见布局零开销');
}

async function testDataWatcher() {
  const stats = new Map([
    ['._archive/sync-status.json', { mtime: 100, size: 50 }],
    ['._archive/problems-summary.json', { mtime: 100, size: 80 }],
    ['._archive/xiaohongshu/id1/notes.json', { mtime: 200, size: 120 }],
  ]);
  const events = [];
  let timerFn = null, cleared = false;
  const plugin = {
    archivePath: sub => '._archive/' + sub,
    app: {
      vault: { adapter: { stat: async p => stats.get(p) || null } },
      workspace: { trigger: (ev, p, info) => events.push({ ev, p, info }) },
    },
  };
  const dw = createDataWatcher(plugin, {
    intervalMs: 1000,
    setInterval: fn => { timerFn = fn; return { id: 1 }; },
    clearInterval: () => { cleared = true; },
  });
  dw.start();
  await new Promise(r => setImmediate(r));
  assert.strictEqual(dw.size, createDataWatcher.BASE_STATUS_FILES.length);
  assert.strictEqual(events.length, 0, '基线轮询不误发事件');

  // 外部改 sync-status.json → 发事件
  stats.set('._archive/sync-status.json', { mtime: 101, size: 52 });
  await dw.pollOnce();
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].ev, 'link-brain:data-changed');
  assert.strictEqual(events[0].p, '._archive/sync-status.json');

  // 未变化 → 不发事件
  await dw.pollOnce();
  assert.strictEqual(events.length, 1);

  // 动态登记 notes.json（引用计数）
  const off1 = dw.watch('._archive/xiaohongshu/id1/notes.json');
  const off2 = dw.watch('._archive/xiaohongshu/id1/notes.json');
  await new Promise(r => setImmediate(r));
  assert.ok(dw.list().includes('._archive/xiaohongshu/id1/notes.json'));
  off1();
  assert.ok(dw.list().includes('._archive/xiaohongshu/id1/notes.json'), '引用计数 2→1 仍监听');
  stats.set('._archive/xiaohongshu/id1/notes.json', { mtime: 205, size: 140 });
  await dw.pollOnce();
  assert.strictEqual(events.length, 2);
  assert.strictEqual(events[1].p, '._archive/xiaohongshu/id1/notes.json');
  off2();
  assert.ok(!dw.list().includes('._archive/xiaohongshu/id1/notes.json'), '引用计数归 0 自动注销');

  // stop 停表清理
  dw.stop();
  assert.strictEqual(cleared, true);
  assert.strictEqual(dw.size, 0);
  stats.set('._archive/sync-status.json', { mtime: 999, size: 999 });
  assert.deepStrictEqual(await dw.pollOnce(), []);
  console.log('ok  data-watcher.js 固定清单轮询 + 动态 notes.json 引用计数 + 卸载停表');
}

async function testImageActionsAndDanmaku() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lwa-hide-img-'));
  try {
    const rawDir = path.join(tmp, '._archive', 'xiaohongshu', 'id1', 'raw', 'v0001', 'assets');
    const prevDir = path.join(tmp, '._archive', 'xiaohongshu', 'id1', 'derived', 'previews');
    fs.mkdirSync(rawDir, { recursive: true });
    fs.mkdirSync(prevDir, { recursive: true });
    fs.writeFileSync(path.join(tmp, '._archive', 'xiaohongshu', 'id1', 'meta.json'), JSON.stringify({ current_version: 1, title: '测试图' }));
    fs.writeFileSync(path.join(tmp, '._archive', 'xiaohongshu', 'id1', 'raw', 'v0001', 'manifest.json'),
      JSON.stringify({ media: [{ file: 'assets/image-01.heic' }] }));
    fs.writeFileSync(path.join(rawDir, 'image-01.heic'), Buffer.from('HEICRAW'));
    fs.writeFileSync(path.join(prevDir, 'image-01.png'), Buffer.from('PNGPREV'));

    const plugin = {
      lbPath: p => p,
      app: { vault: { adapter: { getBasePath: () => tmp } } },
    };
    const ia = imageActionsMod({}, plugin);
    const info = ia.resolveImageFile('app://local/D:/v/._archive/xiaohongshu/id1/derived/previews/image-01.png?123');
    assert.ok(info, '隐藏布局预览图能反推原图');
    assert.strictEqual(info.file, path.join(rawDir, 'image-01.heic'));
    assert.strictEqual(info.copyFrom, path.join(prevDir, 'image-01.png'));
    assert.strictEqual(ia.resolveImageFile('not-a-url'), null);

    // danmaku sourceIdOf 两种布局
    assert.strictEqual(danmakuMod.sourceIdOf('', 'app://local/V/._archive/bilibili/BV1ab411c7mD/raw/v0001/assets/v.mp4'), 'BV1ab411c7mD');
    assert.strictEqual(danmakuMod.sourceIdOf('', 'app://local/V/_archive/bilibili/BV1ab411c7mD/raw/v0001/assets/v.mp4'), 'BV1ab411c7mD');
    console.log('ok  image-actions.js 与 danmaku.js 支持隐藏布局');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testChatEmbedsAndLbPageLibHidden() {
  const dom = makeDom();
  const D = dom.document;
  const files = {
    '._archive/catalog-data.json': JSON.stringify({ items: [], version: 1 }),
    '._archive/xiaohongshu/id1/notes.json': JSON.stringify({ annotations: [] }),
  };
  const { app } = makeApp({ files });
  // 模拟点号目录：getAbstractFileByPath 返回 null，adapter.stat 可读
  const origGet = app.vault.getAbstractFileByPath.bind(app.vault);
  app.vault.getAbstractFileByPath = p => (String(p).startsWith('._archive') ? null : origGet(p));
  app.vault.adapter.getResourcePath = p => 'app://local/V/' + p;

  const watched = [];
  const plugin = {
    lbRoot: '',
    archiveLayout: 'hidden',
    archiveDir: '._archive',
    trashDir: '._trash',
    dataWatcher: { watch: p => { watched.push(p); return () => { const i = watched.indexOf(p); if (i >= 0) watched.splice(i, 1); }; } },
    watchDataFile(p) { return this.dataWatcher.watch(p); },
    app,
  };
  app.plugins.plugins['link-brain-actions'] = plugin;

  // 在隔离 Function 里运行 lb-page-lib.js（传入隐藏布局的 lbArchiveDir）
  const lbSrc = asset('lb-page-lib.js') + '\nreturn lbPageLib(dv, app, "chat");';
  const dv = {
    container: D.createElement('div'),
    current: () => ({ file: { path: '问收藏.md' } }),
    component: { register: () => {}, registerEvent: () => {} },
  };
  const LB = new Function('dv', 'app', 'lbRoot', 'lbArchiveDir', 'lbTrashDir', 'lbLayout', 'lbPath', 'document', 'window', lbSrc)(
    dv, app, '', '._archive', '._trash', 'hidden', p => p, D, dom.window
  );
  assert.strictEqual(LB.archiveDir, '._archive');
  assert.strictEqual(LB.arcPath('catalog-data.json'), '._archive/catalog-data.json');
  assert.strictEqual(LB.rebaseArchivePath('_archive/a/b'), '._archive/a/b');
  const ver = await LB.data.version('._archive/catalog-data.json');
  assert.ok(ver && ver.includes(':'), '点号目录 version() 经 adapter.stat 返回非空签名');
  assert.strictEqual(LB.data.versionSync('._archive/catalog-data.json'), ver, 'versionSync 读磁盘 stat 缓存不再为 null');

  // onDataChanged 动态 watch
  let hit = 0;
  const off = LB.onDataChanged('._archive/xiaohongshu/id1/notes.json', () => { hit++; }, { watch: true });
  assert.deepStrictEqual(watched, ['._archive/xiaohongshu/id1/notes.json']);
  app.workspace.trigger('link-brain:data-changed', '._archive/xiaohongshu/id1/notes.json', { exists: true });
  assert.strictEqual(hit, 1);
  off();
  assert.deepStrictEqual(watched, []);
  console.log('ok  lb-page-lib.js 隐藏布局 arcPath / versionSync 缓存 / onDataChanged 动态登记');
}

(async () => {
  await testArchiveLayout();
  await testHiddenMedia();
  await testDataWatcher();
  await testImageActionsAndDanmaku();
  await testChatEmbedsAndLbPageLibHidden();
  console.log('PASS hidden archive plugin unit tests (5/5)');
})().catch(e => { console.error(e); process.exit(1); });
