// Round 3 实机体验与卡手 Bug 回归测试（2026-11-13）
// 覆盖：
//   1. Wiki 一键「日记」（落未归类、第二次直达、日记页点 + 不乱生 2026-MM-DD 子页、文件夹悬停 +、连字符字重 U+002D、展开大纲时工具条不溢出）
//   2. Wiki 子页面任意层级拖拽（挂成子页 + 防环、同父子页重排、拖回未归类）
//   3. Wiki 编辑细节（编辑中点待办一次勾选、列表/待办再点切回普通段、搜结果点开保留搜索词 + × 清空、[[ 补全页名、![[图]] 内嵌、分屏抽屉不盖邻窗）
//   4. 目录「索引编辑」子类拖拽（子元素 dragleave 不闪断、满 3 层自动退化为上下 50/50 排序）
//   5. 问收藏（追问排除来源过滤 chatSources + avoid、新钉入来源自动切回重读全文、编辑提问小条清空不丢 + Esc 取消）
//   6. 笔记工具与媒体（bili 快照/视频体积路径、Web/Bilibili 兜底识别、分屏来源窗按 Esc 不串台、播放中连点倍速不闪退不暂停、点 ★ 不抢批注框失焦、钉住视频跳秒不抖动）
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ROOT, asset, makeDom, makeApp, makeWorkspace, makeMetadataCache, dataviewBlock } = require('./_fakedom.cjs');
const { makeObsidian } = require('./_fakeobsidian.cjs');
const { makePlugin: makeChatPlugin, openChat, src: chatSrc, rel: chatRel } = require('./_fake_L2.cjs');
const { item: catItem, catalogData, openCatalog } = require('./_fake_l1.cjs');

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
const WIKI_CODE = asset('lb-page-lib.js') + '\n' + asset('catalog-search.js') + '\n' + asset('wiki-view.js');
const pyHash = text => crypto.createHash('sha1').update(text.replace(/\r\n?/g, '\n'), 'utf8').digest('hex').slice(0, 16);

const mkWikiPage = (id, title, { role = 'page', tags = [], order = null, index_tag = '', created = '2026-11-01T10:00:00+08:00', body = '' } = {}) => [
  '---', `id: ${id}`, `title: ${title}`, `role: ${role}`,
  index_tag ? `index_tag: ${index_tag}` : null,
  order ? `order: ${JSON.stringify(order)}` : null,
  `tags: ${JSON.stringify(tags)}`,
  `created: ${created}`, 'updated: 2026-11-12T10:00:00+08:00', '---', '', body,
].filter(x => x != null).join('\n');

function fakeMeta(text) {
  const t = String(text || '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(t);
  const meta = {};
  if (m) {
    for (const line of m[1].split('\n')) {
      const mm = /^([\w-]+):\s*(.*)$/.exec(line);
      if (mm && mm[2].trim()) {
        const v = mm[2].trim();
        try { meta[mm[1]] = /^["[]/.test(v) ? JSON.parse(v) : v; } catch { meta[mm[1]] = v; }
      }
    }
  }
  return { meta, body: m ? t.slice(m[0].length).replace(/^\n+/, '') : t };
}

function fakeWikiPlugin() {
  let n = 0;
  const P = {
    calls: [],
    V: null,
    pathOf(id) {
      for (const k of P.V.disk.keys()) {
        if (/^PersonalWiki\/[^/]+\.md$/.test(k) && fakeMeta(P.V.disk.get(k)).meta.id === id) return k;
      }
      return null;
    },
    write(p, pg) {
      const text = mkWikiPage(pg.id, pg.title, {
        role: pg.role, tags: pg.tags, order: pg.order && pg.order.length ? pg.order : null,
        index_tag: pg.index_tag, created: pg.created, body: pg.body,
      });
      const next = `PersonalWiki/${pg.title}.md`;
      if (p && p !== next) P.V.disk.delete(p);
      P.V.set(next, text);
      return { ...pg, file: next.slice(13), hash: pyHash(text) };
    },
    async wikiCall(op, { args = [], input = null } = {}) {
      P.calls.push({ op, args, input });
      await tick(1);
      if (op === 'save') {
        const p = P.pathOf(input.id);
        const text = P.V.disk.get(p);
        const { meta, body } = fakeMeta(text);
        const pg = {
          id: input.id, title: input.title ?? meta.title, role: meta.role || 'page',
          index_tag: meta.index_tag || '', order: input.order ?? meta.order ?? [],
          tags: input.tags ?? meta.tags ?? [], created: meta.created, body: input.body ?? body,
        };
        return { ok: true, message: '已保存', page: P.write(p, pg), changed: true };
      }
      if (op === 'create') {
        const topic = args.includes('--topic');
        const fi = args.indexOf('--folder');
        const pi = args.indexOf('--parent');
        const tags = topic ? [args[0]] : pi > 0 ? [`上级/${args[pi + 1]}`] : fi > 0 ? [args[fi + 1]] : [];
        const pg = {
          id: 'pw-new' + (++n), title: args[0], role: topic ? 'topic' : 'page',
          index_tag: topic ? args[0] : '', order: [], tags,
          created: '2026-11-13T10:00:0' + n + '+08:00', body: '',
        };
        return { ok: true, message: `已新建《${args[0]}》`, page: P.write(null, pg) };
      }
      if (op === 'index') return { ok: true };
      if (op === 'history') return { ok: true, versions: [] };
      throw new Error('unexpected wiki op: ' + op);
    },
  };
  return P;
}

async function openWiki(files = {}, pre = null) {
  delete globalThis.__lbState; delete globalThis.__lbListeners; delete globalThis.__lbWikiDrafts; delete globalThis.__lbPark;
  const plugin = fakeWikiPlugin();
  if (pre) pre(plugin);
  const baseFiles = {
    '_archive/catalog-data.json': JSON.stringify({ built_at: '2026-11-13T09:00:00+08:00', items: [] }),
    'Wiki.md': '---\nlb-page: wiki\n---\n',
    'PersonalWiki/AI OS.md': mkWikiPage('pw-aios', 'AI OS', { role: 'topic', index_tag: 'aios', tags: ['aios'], order: ['pw-mem', 'pw-ui'], body: '' }),
    'PersonalWiki/记忆架构.md': mkWikiPage('pw-mem', '记忆架构', { tags: ['aios'], body: '第一段笔记。\n\n- [ ] 待办甲\n- [ ] 待办乙\n\n![[粘贴-1.png]]\n' }),
    'PersonalWiki/前端想法.md': mkWikiPage('pw-ui', '前端想法', { tags: ['aios'], body: '搜索关键词独特命中词在这里。\n' }),
    'PersonalWiki/子页一.md': mkWikiPage('pw-sub1', '子页一', { tags: ['上级/pw-mem'], created: '2026-11-02T10:00:00+08:00', body: '子页一内容。\n' }),
    'PersonalWiki/子页二.md': mkWikiPage('pw-sub2', '子页二', { tags: ['上级/pw-mem'], created: '2026-11-03T10:00:00+08:00', body: '子页二内容。\n' }),
    'PersonalWiki/附件/2026-11/粘贴-1.png': 'PNGDATA',
    ...files,
  };
  const made = makeApp({ files: baseFiles, plugin, frontmatter: { 'Wiki.md': { 'lb-page': 'wiki' } } });
  plugin.V = made.V;
  const dom = makeDom();
  const A = dataviewBlock({ dom, app: made.app, code: WIKI_CODE });
  await A.run(); await tick(10);
  return { A, dom, plugin, ...made };
}

(async () => {
  // ═══ 1116 快捷键：Wiki 还没开，插件留单子再开页 → 画完直接建好今天的日记；过期单子不动 ═══
  {
    const d = new Date(), pad2 = x => String(x).padStart(2, '0');
    const W = await openWiki({}, p => { p.pendingWikiDiary = Date.now(); });
    await tick(15);
    const cs = W.plugin.calls.filter(c => c.op === 'create');
    assert.equal(cs.length, 1, '快捷键开 Wiki：画完直接建今天的日记');
    assert.deepEqual(cs[0].args, [`日记 ${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`]);
    assert.equal(W.plugin.pendingWikiDiary, undefined);
    const S = await openWiki({}, p => { p.pendingWikiDiary = Date.now() - 60 * 1000; });
    await tick(15);
    assert.equal(S.plugin.calls.filter(c => c.op === 'create').length, 0, '30 秒前的旧单子作废，不会过后突然建日记');
  }
  // ═══ 1. Wiki 一键「日记」+ 截图里的 3 个新建文档毛刺 ═══
  {
    const W = await openWiki();
    const rawCss = asset('wiki-view.js');
    assert.ok(/fontFace\('LB Digits Inline',\s*FONT_FILE,\s*'U\+0030-0039,U\+002D'/.test(rawCss), 'LB Digits Inline 覆盖连字符 U+002D，2026-11-13 不再忽高忽低');
    assert.ok(!rawCss.includes('.lbw:not(.is-mid):not(.has-side):not(.has-rail) .lbw-edbar'), '展开大纲（收起右栏）时工具条不再往右悬出去被裁半截');

    const d = new Date();
    const pad2 = x => String(x).padStart(2, '0');
    const expectTitle = `日记 ${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

    const diaryBtn = W.A.q('.lbw-ldiary');
    assert.ok(diaryBtn && diaryBtn.textContent === '日记', '左栏顶上有轻量「日记」一键入口');
    diaryBtn.click();
    await tick(15);

    const createCalls = W.plugin.calls.filter(c => c.op === 'create');
    assert.equal(createCalls.length, 1, '第一次点「日记」直接新建今日日记，零弹窗');
    assert.deepEqual(createCalls[0].args, [expectTitle], '日记落在未归类（不传 --folder / --parent）');
    assert.equal(W.A.q('.lbw-ptitle')?.value, expectTitle, '建好直接打开今日日记');
    assert.ok(W.A.q('.lbw-ed'), '建好直接落光标进第一段');
    assert.equal(W.A.q('.lbw-modal'), null, '不弹新建弹窗');

    // 再点一次「日记」：直接打开同一篇，不重复建
    W.A.q(`.lbw-tfold[data-page="pw-aios"]`).click();
    await tick(5);
    W.A.q('.lbw-ldiary').click();
    await tick(10);
    assert.equal(W.plugin.calls.filter(c => c.op === 'create').length, 1, '今天已有日记时再点「日记」直达同一篇，不重复新建');
    assert.equal(W.A.q('.lbw-ptitle')?.value, expectTitle);

    // 1116 快捷键「Wiki：打开今天的日记」：已开着的 Wiki 收到事件 → 直达同一篇，不重复建；单子取走即删
    W.A.q(`.lbw-tfold[data-page="pw-aios"]`).click();
    await tick(5);
    W.plugin.pendingWikiDiary = Date.now();
    W.app.workspace.trigger('link-brain:wiki-diary');
    await tick(10);
    assert.equal(W.plugin.calls.filter(c => c.op === 'create').length, 1, '快捷键事件：今天已有日记就直达，不重复新建');
    assert.equal(W.A.q('.lbw-ptitle')?.value, expectTitle, '快捷键事件：打开今日日记');
    assert.equal(W.plugin.pendingWikiDiary, undefined, '快捷键单子取走即删');

    // 在《日记 MM-DD》那行点右侧 +：不再被误判成「日记母本」乱生 2026-MM-DD 子页，而是正常弹子页输入框
    const diaryId = createCalls[0].op === 'create' ? 'pw-new1' : '';
    const diaryRow = W.A.q(`.lbw-tpage[data-page="${diaryId}"]`);
    assert.ok(diaryRow, '未归类自动展开并显示今日日记');
    diaryRow.querySelector('.lbw-tadd').click();
    await tick(10);
    assert.equal(W.plugin.calls.filter(c => c.op === 'create').length, 1, '点《日记 MM-DD》旁的 + 不再静默生出 2026-MM-DD');
    assert.ok(W.A.q('.lbw-modal'), '正常弹出新建子页窗口');
    W.A.qa('.lbw-modal button').find(b => b.textContent === '取消').click();
    await tick(2);

    // 文件夹行悬停也有 +，点了预选该文件夹
    const foldRow = W.A.q('.lbw-tfold[data-page="pw-aios"]');
    const foldPlus = foldRow.querySelector('.lbw-tadd');
    assert.ok(foldPlus, '文件夹行也有 + 新建按钮');
    foldPlus.click();
    await tick(2);
    const sel = W.A.q('.lbw-modal select');
    assert.equal(sel?.value, 'aios', '点文件夹行的 + 自动选中该文件夹');
    W.A.qa('.lbw-modal button').find(b => b.textContent === '取消').click();
  }

  // ═══ 2. Wiki 子页面拖拽：同父重排 · 挂成子页 + 防环 · 拖回未归类 ═══
  {
    const W = await openWiki();
    // 展开 AI OS 与《记忆架构》子页
    W.A.q('.lbw-tfold[data-page="pw-aios"] .lbw-tw').click();
    await tick(2);
    W.A.q('.lbw-tpage[data-page="pw-mem"] .lbw-tsw').click();
    await tick(2);

    const sub1 = W.A.q('.lbw-tpage[data-page="pw-sub1"]');
    const sub2 = W.A.q('.lbw-tpage[data-page="pw-sub2"]');
    assert.equal(sub1.getAttribute('draggable'), 'true', '子页面支持拖拽');
    assert.equal(sub2.getAttribute('draggable'), 'true');

    // 同父子页重排：把 sub2 拖到 sub1 前面
    const fireDrag = (src, dst, overExtra = {}) => {
      src.dispatchEvent(new W.A.window.Event('dragstart', { bubbles: true }));
      const over = new W.A.window.Event('dragover', { bubbles: true, cancelable: true });
      Object.assign(over, { clientY: -5, altKey: false, ...overExtra });
      dst.dispatchEvent(over);
      const drop = new W.A.window.Event('drop', { bubbles: true, cancelable: true });
      dst.dispatchEvent(drop);
      src.dispatchEvent(new W.A.window.Event('dragend', { bubbles: true }));
    };
    fireDrag(sub2, sub1, { clientY: -5 });
    await tick(15);
    assert.deepEqual(fakeMeta(W.V.get('PersonalWiki/记忆架构.md')).meta.order, ['pw-sub2', 'pw-sub1'], '子页上下拖动直接重排父页 order');

    // 防环：不能把父页《记忆架构》拖进自己的子页《子页一》里
    const memRow = W.A.q('.lbw-tpage[data-page="pw-mem"]');
    const sub1Now = W.A.q('.lbw-tpage[data-page="pw-sub1"]');
    memRow.dispatchEvent(new W.A.window.Event('dragstart', { bubbles: true }));
    const cycOver = new W.A.window.Event('dragover', { bubbles: true, cancelable: true });
    Object.assign(cycOver, { altKey: true, clientY: 0 });
    sub1Now.dispatchEvent(cycOver);
    assert.ok(!sub1Now.classList.contains('is-drop-in'), '防环：祖先页不能挂进自己的后代页');
    memRow.dispatchEvent(new W.A.window.Event('dragend', { bubbles: true }));

    // 挂成子页：把《前端想法》按住 Alt（或拖到行中段）落到《记忆架构》上 → 变成它的子页
    const uiRow = W.A.q('.lbw-tpage[data-page="pw-ui"]');
    const memRow2 = W.A.q('.lbw-tpage[data-page="pw-mem"]');
    fireDrag(uiRow, memRow2, { altKey: true, clientY: 0 });
    await tick(15);
    assert.deepEqual(fakeMeta(W.V.get('PersonalWiki/前端想法.md')).meta.tags, ['上级/pw-mem'], '拖到另一页中央/Alt 挂为子页');

    // 把子页《子页一》拖到「未归类」文件夹头 → 解除子页归属回到未归类
    const sub1Again = W.A.q('.lbw-tpage[data-page="pw-sub1"]');
    const looseFold = W.A.q('.lbw-tfold[data-fold="__loose"]');
    fireDrag(sub1Again, looseFold, { clientY: 0 });
    await tick(15);
    assert.deepEqual(fakeMeta(W.V.get('PersonalWiki/子页一.md')).meta.tags, [], '子页拖到未归类直接解除 上级/ 独立出来');
  }

  // ═══ 3. Wiki 编辑细节：编辑中点待办、列表再点切回段落、搜结果保留词 + ×、[[ 补全、![[图]] 内嵌、分屏抽屉 ═══
  {
    const W = await openWiki();
    W.A.q('.lbw-tfold[data-page="pw-aios"] .lbw-tw').click();
    await tick(2);
    W.A.q('.lbw-tpage[data-page="pw-mem"]').click();
    await tick(5);

    // ![[粘贴-1.png]] 渲染为内嵌图片
    assert.ok(W.A.q('.lbw-body .lbw-img img'), '![[粘贴-1.png]] 渲染为内嵌图片而非死文本');

    // 第一段打开编辑时，直接点下面待办复选框 → 第一次点击就勾上，不被 blur 重绘吞掉
    W.A.qa('.lbw-blk')[0].click();
    await tick(2);
    const ed0 = W.A.q('.lbw-ed');
    assert.ok(ed0, '第一段进入编辑态');
    ed0.value = '第一段改了字。';
    ed0.dispatchEvent(new W.A.window.Event('input', { bubbles: true }));
    const cb = W.A.q('.lbw-task input[type="checkbox"]');
    cb.click();
    await tick(15);
    const savedMem = fakeMeta(W.V.get('PersonalWiki/记忆架构.md')).body;
    assert.ok(savedMem.includes('第一段改了字。') && savedMem.includes('- [x] 待办甲'), '编辑中点待办：改动不丢且第一次点击立刻勾上');

    // 工具栏「列表」点一下变列表，再点一下切回普通段落；[[ 弹页面补全
    W.A.qa('.lbw-blk')[0].click();
    await tick(2);
    const ulBtn = W.A.qa('.lbw-edbar button').find(b => b.dataset.lv === 'ul');
    ulBtn.click();
    assert.equal(ulBtn.classList.contains('is-on'), true, '点「列表」切为列表');
    ulBtn.click();
    assert.equal(ulBtn.classList.contains('is-on'), false, '再点激活的「列表」切回普通段落');

    const ta = W.A.q('.lbw-ed');
    ta.value = '参见 [[前';
    ta.selectionStart = ta.selectionEnd = ta.value.length;
    ta.dispatchEvent(new W.A.window.Event('input', { bubbles: true }));
    await tick(2);
    const pop = W.A.q('.lbw-pop');
    assert.ok(pop && pop.textContent.includes('前端想法'), '打 [[ 弹出 Wiki 页面双链补全');
    pop.querySelector('button').click();
    await tick(2);
    assert.ok(ta.value.includes('[[前端想法]]'), '点选补全插入 [[页面名]]');
    ta.dispatchEvent(new W.A.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick(10);

    // 搜索结果点开保留搜索词，点 × 才清空
    const findIn = W.A.q('.lbw-find');
    const findX = W.A.q('.lbw-findx');
    assert.equal(findX.hidden, true);
    findIn.value = '独特命中词';
    findIn.dispatchEvent(new W.A.window.Event('input', { bubbles: true }));
    await tick(2);
    assert.equal(findX.hidden, false, '有搜索词时露出 × 清空钮');
    W.A.q('.lbw-tpage[data-page="pw-ui"]').click();
    await tick(5);
    assert.equal(W.A.q('.lbw-ptitle')?.value, '前端想法');
    assert.equal(W.A.q('.lbw-find')?.value, '独特命中词', '点搜索结果打开页面后保留搜索词，方便连看多篇');
    W.A.q('.lbw-findx').click();
    await tick(2);
    assert.equal(W.A.q('.lbw-find')?.value, '', '点 × 一键清空搜索');

    // 分屏（is-mid 中等宽度，左格宽 760px）打开历史侧栏时，placeDrawers 把侧栏锁在左格右沿内，不飞去整窗最右盖住右侧来源阅读格
    const wrapEl = W.A.q('.lbw');
    wrapEl.classList.add('is-mid');
    wrapEl._rect = { left: 40, top: 0, width: 720, height: 800, right: 760, bottom: 800 };
    W.A.q('.lbw-hbtn[data-hist="1"]').click();
    await tick(5);
    const sideEl = W.A.q('.lbw-side');
    assert.equal(sideEl.hidden, false);
    assert.equal(sideEl.style.left, '360px', '分屏时历史抽屉右沿对齐 Wiki 窗格右界（760-400=360px），不遮挡右边分屏原文');
    assert.equal(sideEl.style.width, '400px');
  }

  // ═══ 4. 目录「索引编辑」子类拖拽：子元素 dragleave 不闪断 + 3 层上限退化为上下 50/50 ═══
  {
    const now = new Date().toISOString();
    const indexData = {
      version: 1,
      roots: ['一级', '待挪分类'],
      nodes: [
        { path: '一级', name: '一级', depth: 1, parent: '', children: ['一级/二级'], count: 1, own_count: 0, items: ['xhs-1'], line: 1 },
        { path: '一级/二级', name: '二级', depth: 2, parent: '一级', children: ['一级/二级/三级'], count: 1, own_count: 0, items: ['xhs-1'], line: 2 },
        { path: '一级/二级/三级', name: '三级', depth: 3, parent: '一级/二级', children: [], count: 1, own_count: 1, items: ['xhs-1'], line: 3 },
        { path: '待挪分类', name: '待挪分类', depth: 1, parent: '', children: [], count: 1, own_count: 1, items: ['xhs-2'], line: 4 },
      ],
      unclassified: { count: 0, items: [] },
    };
    const C = await openCatalog({
      data: catalogData([
        catItem('xhs-1', '测试一', { ts: now, date: '2026-11-13', cats: ['一级'] }),
        catItem('xhs-2', '测试二', { ts: now, date: '2026-11-13', cats: ['待挪分类'] }),
      ], { cats_order: ['一级', '待挪分类'] }),
      plugin: { settings: { hiddenCats: [] }, running: null, async getSyncSchedule() { return { enabled: false }; } },
      files: { '_archive/index-data.json': JSON.stringify(indexData), '索引.md': '- 一级\n  - 二级\n    - 三级\n- 待挪分类\n' },
    });
    await tick(15);

    C.$('.lbc-catpick').onclick({ stopPropagation() {} });
    await tick(5);
    C.menuItems().find(b => b.textContent.includes('整理分类')).onclick();
    await tick(15);
    // 展开所有分类层级以露出「三级」
    for (let k = 0; k < 4; k++) {
      const tw = C.$$('.lbi-fold').find(b => b.getAttribute('aria-expanded') === 'false');
      if (tw) { tw.onclick({ stopPropagation() {} }); await tick(5); }
    }

    const row1 = C.$('.lbi-row[data-path="一级"]');
    const row3 = C.$('.lbi-row[data-path="一级/二级/三级"]');
    const row4 = C.$('.lbi-row[data-path="待挪分类"]');
    assert.ok(row1 && row3 && row4, '三级树与待挪分类已渲染');
    row1._rect = { top: 0, height: 40, left: 0, width: 300, bottom: 40, right: 300 };
    row3._rect = { top: 80, height: 40, left: 0, width: 300, bottom: 120, right: 300 };

    // 开始拖「待挪分类」
    row4.ondragstart({ dataTransfer: { effectAllowed: '', setData() {} } });
    // 移到一级分类中央（50% 高度）→ is-drop-into；划过它内部子元素触发 dragleave 时不清掉 is-drop-into！
    row1.ondragover({ clientY: 20, preventDefault() {}, dataTransfer: {} });
    assert.ok(row1.classList.contains('is-drop-into'), '中央区域高亮放进子级');
    const childSpan = row1.querySelector('span') || row1.children[0];
    row1.ondragleave({ relatedTarget: childSpan });
    assert.ok(row1.classList.contains('is-drop-into'), '鼠标经过行内文字/图标子元素时不闪断 drop 高亮');

    // 移到已满 3 层的「三级」分类中央（clientY=96，占 40% 处 < 50%）→ 不出死区 is-drop-bad，而是顺畅落成 is-drop-before！
    row3.ondragover({ clientY: 96, preventDefault() {}, dataTransfer: {} });
    assert.ok(!row3.classList.contains('is-drop-bad'), '3 层节点中间不再出现 40% 禁放死区');
    assert.ok(row3.classList.contains('is-drop-before'), '上半段自动退化为排在前面');
    row3.ondragover({ clientY: 105, preventDefault() {}, dataTransfer: {} });
    assert.ok(row3.classList.contains('is-drop-after'), '下半段自动退化为排在后面');
    row4.ondragend();
  }

  // ═══ 5. 问收藏：追问排除来源过滤 chatSources + avoid · 新钉入来源自动重读全文 · 编辑小条 Esc 取消 ═══
  {
    const P = makeChatPlugin({
      reply: req => req.mode === 'chat'
        ? { status: 'ok', markdown: '追问回答 [来源2]', sources: [], related: [] }
        : { status: 'ok', markdown: '答：' + req.question + ' [来源1]', sources: [chatSrc('a', 1), chatSrc('b', 2)], related: [chatRel('c', 3), chatRel('d', 4)] },
    });
    const C = await openChat({ plugin: P });
    await C.ask('关西怎么玩');
    assert.equal(P.calls.asks.length, 1);

    // 排除掉主要依据里的 a（点来源行上的 ×）
    const delBtn = C.rowOf('主要a')?.querySelector('.lbchat-src-del');
    assert.ok(delBtn, '有移除来源按钮 .lbchat-src-del');
    await delBtn.onclick();
    await tick(10);

    // 追问第二句：mode 仍为 'chat'（轻量追问），saved 里追问继承的 sources 已剔除 a，且 avoid 传给后端避开《主要a》！
    await C.ask('那吃什么好');
    const call2 = P.calls.asks.at(-1);
    assert.equal(call2.mode, 'chat', '仅排除旧来源时仍走轻量追问');
    assert.ok(Array.isArray(call2.avoid) && call2.avoid.some(t => t.includes('主要a')), 'avoid 明确告知模型避开已排除的那篇');
    assert.deepEqual(C.saved().turns.at(-1).sources.map(s => s.id), ['b'], '已排除的来源不再继承到追问轮次');

    // 在第一轮「可能相关」里点「保留」钉入之前模型没读过正文的 c，再追问 → 自动退出纯对话模式，传 sourceIds 把 c 读进来！
    const pinBtn = C.rowOf('相关c', C.answers()[0])?.querySelector('.lbchat-src-pin');
    assert.ok(pinBtn, '相关来源行有保留按钮');
    await pinBtn.onclick();
    await tick(10);
    await C.ask('结合相关c说说');
    const call3 = P.calls.asks.at(-1);
    assert.notEqual(call3.mode, 'chat', '新钉入未读笔记时自动退出纯对话模式，走完整重读');
    assert.ok(Array.isArray(call3.sourceIds) && call3.sourceIds.includes('c'), 'sourceIds 包含新钉入的 c');

    // 点编辑气泡 → 出小条 → 按 Escape 取消编辑态
    const editBtn = C.qa('.lbchat-user')[0].querySelectorAll('.lbchat-uact')[2];
    editBtn.onclick({ stopPropagation() {} });
    assert.equal(C.q('.lbchat-editchip').hidden, false);
    C.search.onkeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.equal(C.q('.lbchat-editchip').hidden, true, '按 Escape 退出修改提问模式');
  }

  // ═══ 6. note-tools · media-nav · annotate-view ═══
  {
    // 6a. note-tools：bili 归档路径 + Web/Bilibili 兜底 + 分屏来源窗按 Esc 不串台
    const noteToolsFactory = require(path.join(ROOT, 'obsidian-plugins/link-brain-actions/note-tools.js'));
    const dom = makeDom(), D = dom.document;
    const obs = makeObsidian(D, { notices: [] });
    const ws = makeWorkspace();
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-r3-nt-'));
    const biliNote = { path: 'Web/Bilibili/测试视频.md', basename: '测试视频' };
    const biliBare = { path: 'Web/Bilibili/缺id视频.md', basename: '缺id视频' };
    const fm = { [biliNote.path]: { link_brain: { item_id: 'bili-BV1xx411c7mD' } } };
    const opened = [];
    const plugin = {
      lbRoot: '', lbPath: p => p, settings: {},
      app: { workspace: ws, metadataCache: makeMetadataCache(fm), vault: { adapter: { getBasePath: () => base }, cachedRead: async () => '' } },
      registerEvent() {}, register() {}, registerDomEvent(t, ty, fn, o) { t.addEventListener(ty, fn, o); },
      registerMarkdownPostProcessor() {}, addCommand() {}, notify() {},
      openLibraryPage: async (page, leaf) => { opened.push([page, leaf]); },
      runPy: async () => ({ json: { ok: true } }),
    };
    const nt = noteToolsFactory(obs, plugin);
    assert.equal(nt._internals.objectRelOf('bili-BV1xx411c7mD'), '_archive/bilibili/BV1xx411c7mD', 'bili- 前缀映射到 _archive/bilibili/');
    fs.mkdirSync(path.join(base, '_archive/bilibili/BV1xx411c7mD/history'), { recursive: true });
    fs.writeFileSync(path.join(base, '_archive/bilibili/BV1xx411c7mD/history/visible-20261113-120000-restore.txt'), 'snap');
    assert.equal(nt._internals.hasSnapshots(nt.itemOf(biliNote)), true, 'B 站笔记能读到 _archive/bilibili 下的历史快照');
    assert.deepEqual(nt.itemOf(biliBare), { itemId: null, file: biliBare, rel: 'Web/Bilibili/缺id视频.md' }, 'Web/Bilibili 下丢了 item_id 的笔记也能兜底恢复');

    // 分屏右侧来源阅读窗（.lb-source-reader）按 Esc 不把阅读窗顶成第二个目录页
    const readerContainer = D.createElement('div');
    readerContainer.className = 'workspace-leaf-content lb-source-reader';
    const readerLeaf = { view: { file: biliNote, getMode: () => 'preview', containerEl: readerContainer } };
    ws.activeLeaf = readerLeaf;
    const escEv = { type: 'keydown', key: 'Escape', target: D.body, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    nt.escToCatalog(escEv);
    assert.equal(opened.length, 0, '分屏来源窗里按 Esc 不误跳目录页');
    assert.equal(escEv.defaultPrevented, false);

    // 普通主窗格里按 Esc 照常回目录
    readerContainer.className = 'workspace-leaf-content';
    nt.escToCatalog(escEv);
    assert.equal(opened.length, 1, '普通阅读窗按 Esc 照常回目录');

    // 6b. media-nav：播放中连点倍速按钮保持 lb-tools-awake 且 stopPropagation 不暂停视频
    const mediaSrc = fs.readFileSync(path.join(ROOT, 'obsidian-plugins/link-brain-actions/media-nav.js'), 'utf8');
    const mEnv = makeDom();
    const mMod = { exports: {} };
    new Function('require', 'module', 'exports', 'document', 'window', 'Element', 'MutationObserver', 'ResizeObserver', 'innerWidth', 'innerHeight', 'Event', mediaSrc)(
      () => ({}), mMod, mMod.exports, mEnv.document,
      { innerHeight: 800, innerWidth: 1200, getSelection: () => null, addEventListener() {}, removeEventListener() {} },
      mEnv.El, class { observe() {} disconnect() {} }, class { observe() {} disconnect() {} }, 1200, 800, mEnv.Event
    );
    const nav = mMod.exports({ Notice: class {} }, {
      app: { plugins: { enabledPlugins: new Set(), manifests: {} }, workspace: { getLeavesOfType: () => [] }, metadataCache: { getFileCache: () => null } },
      settings: { media: { loop: false } }, saveSettings: async () => {}, register() {}, registerDomEvent(el, t, fn) { el.addEventListener(t, fn); }, registerEvent() {},
    });
    const preview = mEnv.document.body.createEl('div', { cls: 'markdown-reading-view' }).createEl('div', { cls: 'markdown-preview-view xhs-note' });
    const noteEl = preview.createEl('div', { cls: 'lb-note' });
    const mediaEl = noteEl.createEl('div', { cls: 'lb-side' }).createEl('section', { cls: 'lb-media' });
    const carEl = mediaEl.createEl('div', { cls: 'lb-carousel' });
    const vidEl = carEl.createEl('figure', { cls: 'lb-slide' }).createEl('video');
    vidEl.paused = false; vidEl.playbackRate = 1;
    noteEl.createEl('div', { cls: 'lb-main' }).createEl('div', { cls: 'lb-scroll' });
    nav.enhance(carEl);

    mediaEl.dispatchEvent({ type: 'pointermove', pointerType: 'mouse' });
    assert.ok(mediaEl.classList.contains('lb-tools-awake'), '鼠标移动唤醒工具条');
    const speedBtn = mediaEl.querySelector('.lb-video-speed');
    const barEl = mediaEl.querySelector('.lb-media-tools');
    let barStopped = 0;
    speedBtn.onclick({ detail: 1 });
    for (const fn of barEl.listeners.click || []) fn({ target: speedBtn, stopPropagation() { barStopped++; } });
    assert.equal(vidEl.playbackRate, 1.25, '第一次点倍速到 1.25×');
    assert.ok(mediaEl.classList.contains('lb-tools-awake'), '播放中点倍速不立刻收起工具条，能接着连点 1.5× / 2×');
    assert.ok(barStopped >= 1, '工具条点击阻断冒泡，不穿透暂停视频');

    const fullBtn = mediaEl.querySelector('.lb-video-full');
    for (const fn of barEl.listeners.click || []) fn({ target: fullBtn, stopPropagation() {} });
    assert.ok(!mediaEl.classList.contains('lb-tools-awake'), '点全屏等一次性按钮照常收起工具条');

    // 6c. annotate-view：点 ★ mousedown/pointerdown 阻止默认失焦 + 钉住视频 seekTo 不乱滚外层 + readyState===0 兜底跳秒
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    const annotCode = fs.readFileSync(path.join(ROOT, 'link_brain/assets/annotate-view.js'), 'utf8');
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    let metaCb = null, scrolled = 0;
    const mockVideo = {
      readyState: 0, currentTime: 0, paused: true,
      addEventListener(ev, fn) { if (ev === 'loadedmetadata') metaCb = fn; },
      play() { this.paused = false; this.currentTime = 0; if (metaCb) { const f = metaCb; metaCb = null; f(); } return Promise.resolve(); },
      scrollIntoView() { scrolled++; },
      closest(sel) { return sel === '.lb-media-locked' ? {} : null; },
    };
    const mockView = { dataset: {}, isConnected: false, querySelector: sel => (/video/.test(sel) ? mockVideo : null) };
    const mkNode = (tag, cls = '', text = '') => {
      const e = {
        tag, cls, text, children: [], style: {}, value: '', placeholder: '', disabled: false,
        classList: { add(c) { e.cls += ' ' + c; }, remove() {}, toggle() {} },
        createEl(t, o = {}) { const c = mkNode(t, o.cls || '', o.text || ''); c.attr = o.attr || {}; e.children.push(c); return c; },
        setText(t) { e.text = t; }, empty() { e.children = []; }, closest: () => mockView,
        setAttribute() {}, focus() {}, setSelectionRange() {},
        all(sel) { const w = sel.replace(/^\./, ''), out = []; (function wk(n) { for (const c of n.children) { if (c.cls.split(/\s+/).includes(w)) out.push(c); wk(c); } })(e); return out; },
        querySelector(sel) { return e.all(sel)[0] || null; }, querySelectorAll(sel) { return e.all(sel); },
      };
      return e;
    };
    const disk = new Map([['_archive/bilibili/BV1r3/notes.json', JSON.stringify({ starred: false, annotations: [{ id: 'a1', ts: '2026-11-13T10:00:00Z', text: '跳秒测试', video_t: 42.5 }] })]]);
    const dv = { container: mkNode('div'), component: { registerEvent() {} } };
    await new AsyncFunction('dv', 'app', 'itemId', 'notePath', annotCode)(dv, {
      vault: { adapter: { exists: async p => disk.has(p), read: async p => disk.get(p), write: async (p, s) => disk.set(p, s) } },
      plugins: { plugins: { 'link-brain-actions': { starNote: async (_id, next) => ({ starred: next }) } } },
      workspace: { on: () => ({}), trigger() {} },
    }, 'bili-BV1r3', '_archive/bilibili/BV1r3/notes.json');

    const star = dv.container.querySelector('.lba-star');
    let starPrevented = 0, mdPrevented = 0;
    star.onpointerdown({ preventDefault() { starPrevented++; } });
    star.onmousedown({ preventDefault() { mdPrevented++; } });
    assert.equal(starPrevented, 1, '按下 ★ 阻止 pointerdown 默认失焦，写了一半的批注不被误提交');
    assert.equal(mdPrevented, 1, '按下 ★ 阻止 mousedown 默认失焦');

    const vtBtn = dv.container.querySelector('.lba-vt');
    vtBtn.onclick({ stopPropagation() {} });
    assert.equal(mockVideo.currentTime, 42.5, 'readyState===0 的冷视频在 loadedmetadata 后依然精准落到 42.5s');
    assert.equal(scrolled, 0, '视频已钉在左栏时不调 scrollIntoView 晃动页面');
  }

  console.log('PASS round3 ux 1113: 1-click diary + new-doc screenshot fixes + subpage drag/nest/reorder + wiki edit/search/embed/split-drawer + index drag + chat follow-up sync/editchip + bili note-tools/media-nav/annotate');
})().catch(e => { console.error(e); process.exit(1); });
