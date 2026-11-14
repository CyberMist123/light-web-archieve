// 1114 可选外部站点快捷入口（data.json 设了 http(s) portalUrl 才出按钮；未设时零改动）
'use strict';
const assert = require('node:assert/strict');
const { asset, makeDom, makeApp, dataviewBlock } = require('./_fakedom.cjs');
const { item, catalogData, openCatalog } = require('./_fake_l1.cjs');

const sample = () => [item('p1', '设计海报配色笔记', { cats: ['设计'] })];

(async () => {
  // 1. 默认未配置 portalUrl：不渲染 .lb-portal-jump
  {
    const plugin = { settings: { hiddenCats: [] }, openManageMenu() {} };
    const P = await openCatalog({ data: catalogData(sample()), plugin });
    assert.equal(P.$('.lb-portal-jump'), null);
    assert.deepEqual(P.$$('.lbc-jumps button').map(b => b.textContent), ['问收藏', 'WIKI']);
  }

  // 2. 配置 portalUrl + portalLabel：目录页与问收藏页顶栏渲染按钮并支持热更新与安全协议校验
  {
    const opened = [];
    const plugin = {
      settings: {
        hiddenCats: [],
        portalUrl: 'https://portal.example.test/atlas',
        portalLabel: '漫游窗 ↗',
      },
      openExternal(u) { opened.push(u); },
      openManageMenu() {},
    };
    const P = await openCatalog({ data: catalogData(sample()), plugin });

    const btn = P.$('.lbc-jumps .lb-portal-jump');
    assert.ok(btn, '目录页顶栏出现外部站点按钮');
    assert.equal(btn.textContent, '漫游窗 ↗');
    btn.click();
    assert.deepEqual(opened, ['https://portal.example.test/atlas']);

    // 动态改为非 http(s) 协议时自动移除，拒绝 javascript: 协议
    plugin.settings.portalUrl = 'javascript:alert(1)';
    P.app.workspace.trigger('link-brain:settings');
    assert.equal(P.$('.lbc-jumps .lb-portal-jump'), null);

    // 问收藏页同样渲染
    plugin.settings.portalUrl = 'https://portal.example.test/window';
    plugin.settings.portalLabel = '外部画册 ↗';
    const data = catalogData(sample());
    const made = makeApp({
      files: { '_archive/catalog-data.json': JSON.stringify(data), '_archive/sync-status.json': '{}' },
      plugin,
    });
    const dom = makeDom();
    const C = dataviewBlock({
      dom,
      app: made.app,
      code: asset('lb-page-lib.js') + '\n' + asset('catalog-search.js') + '\n' + asset('chat-view.js'),
    });
    await C.run();
    const cBtn = C.section.querySelector('.lbchat-jumps .lb-portal-jump');
    assert.ok(cBtn, '问收藏页顶栏出现外部站点按钮');
    assert.equal(cBtn.textContent, '外部画册 ↗');
    cBtn.click();
    assert.equal(opened[1], 'https://portal.example.test/window');
  }

  console.log('PASS test_portal_jump_1114');
})();
