// 1113 开源前沙盒体检（第二轮使用与分类体验）回归：
//   ① 顶栏单行「分类 ∨」（方案 A）：选中分类时「全部」取消伪高亮、按钮显分类名；点「全部」一键清空；二级子类 .lbc-subcats 挂在隐藏的 .lbc-m-cats 之外可见；菜单含「整理分类…」
//   ② 索引编辑：节点行不再渲染鸡肋的 .lbi-wiki-mark / 生成 wiki 按钮
//   ③ 左边栏「小红书 / B 站」与右侧卡片墙来源筛选双向联动（再点恢复全部来源）；B 站待选合并 multi_p + long 且可点直达 openBiliPending
'use strict';
const assert = require('node:assert/strict');
const { tick, item, catalogData, openCatalog } = require('./_fake_l1.cjs');

const BL = '_archive/bilibili-sync/last-sync.json';
const IX = '_archive/index-data.json';

(async () => {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const items = [
    item('xhs-1', '巴斯克烘焙配方', { ts: now.toISOString(), date: today, cats: ['美食'] }),
    item('xhs-2', '手冲咖啡入门', { ts: now.toISOString(), date: today, cats: ['美食'] }),
    item('bili-1', 'Blender硬表面建模', { source: 'bilibili', ts: now.toISOString(), date: today, cats: ['设计'] }),
    item('xhs-3', '随手记', { ts: now.toISOString(), date: today, cats: ['未归类'] }),
  ];
  const indexData = {
    version: 1, roots: ['美食', '设计'],
    nodes: [
      { path: '美食', name: '美食', depth: 1, parent: '', children: ['美食/烘焙', '美食/咖啡'], count: 2, own_count: 0, items: ['xhs-1', 'xhs-2'], wiki: true, line: 1 },
      { path: '美食/烘焙', name: '烘焙', depth: 2, parent: '美食', children: [], count: 1, own_count: 1, items: ['xhs-1'], wiki: false, line: 2 },
      { path: '美食/咖啡', name: '咖啡', depth: 2, parent: '美食', children: [], count: 1, own_count: 1, items: ['xhs-2'], wiki: false, line: 3 },
      { path: '设计', name: '设计', depth: 1, parent: '', children: [], count: 1, own_count: 1, items: ['bili-1'], wiki: false, line: 4 },
    ],
    unclassified: { count: 1, items: ['xhs-3'] },
    wiki: { '美食': { exists: true, stale: false, file: 'wiki/美食.md' } },
  };
  const calls = [];
  const plugin = {
    settings: { hiddenCats: [] },
    running: null,
    async getSyncSchedule() { return { enabled: true, summary: '每天 18:00' }; },
    openBiliSync() { calls.push('bili-sync'); },
    openBiliPending() { calls.push('bili-pending'); },
    openSetupPage(s) { calls.push('setup:' + s); },
  };
  const lastBili = JSON.stringify({
    state: 'done', started_at: now.toISOString(), finished_at: now.toISOString(),
    counts: { downloaded: 1, failed: 0, multi_p: 2, long: 1, hit: 10 }, ok: true,
  });

  const P = await openCatalog({
    data: catalogData(items, { cats_order: ['美食', '设计', '未归类'] }),
    plugin,
    files: { [IX]: JSON.stringify(indexData), [BL]: lastBili, '索引.md': '- 美食 [wiki]\n  - 烘焙\n  - 咖啡\n- 设计\n' },
  });
  await tick(20);

  // ── ① 顶栏「分类 ∨」与「全部」状态、二级子类可见性 ──
  const allBtn = P.$('.lbc-scope-tab[data-scope=""]');
  const catPick = P.$('.lbc-catpick');
  assert.ok(catPick, '控制行有「分类 ∨」按钮');
  assert.equal(catPick.textContent, '分类');
  assert.equal(allBtn.classList.contains('is-active'), true, '未选分类时「全部」高亮');
  assert.equal(catPick.classList.contains('is-active'), false);

  catPick.onclick({ stopPropagation() {} });
  await tick(5);
  const menuTitles = P.menuItems().map(b => b.textContent);
  assert.ok(menuTitles.some(t => t.includes('美食 2')) && menuTitles.some(t => t.includes('未归类 1')) && menuTitles.some(t => t.includes('整理分类…')),
    '菜单含大类、未归类、整理分类…: ' + JSON.stringify(menuTitles));

  // 选中「美食」
  P.menuItems().find(b => b.textContent.includes('美食 2')).onclick();
  await tick(10);
  const catPickAfter = P.$('.lbc-catpick');
  const allBtnAfter = P.$('.lbc-scope-tab[data-scope=""]');
  assert.equal(catPickAfter.textContent, '美食', '选中后按钮显示分类名');
  assert.equal(catPickAfter.classList.contains('is-active'), true, '分类按钮高亮');
  assert.equal(allBtnAfter.classList.contains('is-active'), false, '选中分类后「全部」不再伪高亮');
  assert.deepEqual(P.ids(), ['xhs-1', 'xhs-2'], '卡片墙筛到美食 2 篇');

  const subBar = P.$('.lbc-subcats');
  assert.ok(subBar && !subBar.hidden && subBar.style.display !== 'none', '有二级子类时露出子类胶囊条');
  assert.equal(subBar.parentNode.classList.contains('lbc-m-cats'), false, '子类条不再被藏死在隐藏的 .lbc-m-cats 里');
  assert.ok(subBar.textContent.includes('烘焙') && subBar.textContent.includes('咖啡'), '子类条显示烘焙、咖啡');

  // 点「全部」一键清空分类筛选
  allBtnAfter.onclick();
  await tick(10);
  assert.equal(P.$('.lbc-catpick').textContent, '分类');
  assert.equal(P.$('.lbc-catpick').classList.contains('is-active'), false);
  assert.equal(P.$('.lbc-scope-tab[data-scope=""]').classList.contains('is-active'), true);
  assert.equal(P.ids().length, 4, '点「全部」回到全部 4 篇');

  // ── ② 索引编辑去掉分类旁鸡肋 wiki 标记与按钮 ──
  P.$('.lbc-catpick').onclick({ stopPropagation() {} });
  await tick(5);
  P.menuItems().find(b => b.textContent.includes('整理分类')).onclick();
  await tick(20);
  assert.equal(P.$('.lbc-wrap').classList.contains('is-indexview'), true, '整理分类… 直进索引编辑');
  assert.equal(P.$('.lbi-wiki-mark'), null, '索引树不再渲染小 wiki 灰标');
  assert.equal(P.$('.lbi-wiki-open'), null, '索引树行不再有生成/打开 wiki 按钮');
  P.$('.lbi-tools .lbi-exit').onclick({ stopPropagation() {} });
  await tick(10);

  // ── ③ 左边栏平台切换 ↔ 卡片墙联动 + B 站超长/多 P 待选直达 ──
  const bBtn = P.$('.lbc-mod-sync .lbc-plat-sw [data-plat="bili"]');
  bBtn.onclick({ stopPropagation() {} });
  await tick(10);
  assert.deepEqual(P.ids(), ['bili-1'], '点左边栏 B 站同步筛右侧卡片墙');
  assert.equal(P.$('.lbc-platpick').textContent, 'B站', '顶栏来源下拉同步变成 B站');

  const waitRow = P.$('.lbc-mod-sync [data-act="bili-pending"]');
  assert.ok(waitRow, 'B 站待选行可点击');
  assert.equal(waitRow.querySelector('span').textContent, '待选视频', '合并 multi_p(2) + long(1) 显示待选视频');
  assert.equal(waitRow.querySelector('b').textContent, '3 条');
  waitRow.onclick({ stopPropagation() {} });
  assert.equal(calls.at(-1), 'bili-pending', '点待选行直达 openBiliPending');

  // 再点一次已选中的 B 站，卡片墙恢复全部来源
  P.$('.lbc-mod-sync .lbc-plat-sw [data-plat="bili"]').onclick({ stopPropagation() {} });
  await tick(10);
  assert.equal(P.ids().length, 4, '再点左边栏当前平台恢复全部来源');
  assert.equal(P.$('.lbc-platpick').textContent, '全部来源');

  console.log('PASS catalog ux 1113: Plan A catpick + subcats outside hidden row + clean index wiki + sidebar-wall sync + bili pending link');
})();
