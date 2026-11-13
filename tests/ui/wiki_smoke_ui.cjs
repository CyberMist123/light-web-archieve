// 1114 个人 Wiki 真浏览器冒烟（Obsidian 外壳 · 真 Chromium · 阅读视图 & 暗色）：
//   ① 左栏「日记」一键新建 / 打开今日「日记 MM-DD」（落在未归类顶层、不套子子弹页、光标落正文编辑框）
//   ② 数字连字符字体（LB Digits Inline 覆盖 U+0030-0039, U+002D）真加载上，2026-11-14 连字符不退回系统粗黑横杠
//   ③ 收起右栏大纲后，段落编辑工具条 .lbw-edbar 完全在视口内（right ≤ innerWidth，0 横向溢出）
//   ④ 目录树真指针拖拽：拖到行中腰（28%–72%）变成子页面（sub/<id>）、拖到上沿调整顺序、拖进自己的后代被拦下
//   ⑤ 右环绕图片（![图|右|180](...)）的像素中心 elementFromPoint 命中图片本身（不被相邻段落遮挡）
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shell = require('../_obsidian_shell.cjs');

function makePage(id, title, { role = 'page', tags = [], order = null, index_tag = '', created = '2026-11-01T10:00:00+11:00', body = '' } = {}) {
  return [
    '---',
    `id: ${id}`,
    `title: ${title}`,
    `role: ${role}`,
    index_tag ? `index_tag: ${index_tag}` : null,
    order && order.length ? `order: ${JSON.stringify(order)}` : null,
    `tags: ${JSON.stringify(tags)}`,
    `created: ${created}`,
    'updated: 2026-11-13T20:00:00+11:00',
    '---',
    '',
    body,
  ].filter(x => x != null).join('\n');
}

(async () => {
  shell.requirePlaywright();
  const browser = await shell.launch();
  const font = f => 'data:font/woff2;base64,' + fs.readFileSync(path.join(shell.ROOT, 'link_brain/assets/fonts', f)).toString('base64');
  const svgImg = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="#89a894"/><circle cx="120" cy="90" r="48" fill="#fff"/></svg>');
  const resources = {
    '_archive/fonts/Cinzel-latin-variable.woff2': font('Cinzel-latin-variable.woff2'),
    '_archive/fonts/CormorantGaramond-Italic-latin-variable.woff2': font('CormorantGaramond-Italic-latin-variable.woff2'),
    'PersonalWiki/附件/demo.svg': svgImg,
  };
  const files = {
    'PersonalWiki/工程.md': makePage('pw-eng', '工程', { role: 'topic', index_tag: 'eng', tags: ['eng'], order: ['pw-a', 'pw-b'], body: '工程笔记总览。\n' }),
    'PersonalWiki/架构思考.md': makePage('pw-a', '架构思考', {
      tags: ['eng'],
      body: '![示意图|右|180](附件/demo.svg)\n\n第一段文字环绕在右浮图片左侧，验证段落盒不会盖住右侧环绕图片的点击区域。\n\n## 细节记录\n\n第二段正文，用来打开行内编辑工具条。\n',
    }),
    'PersonalWiki/检索实验.md': makePage('pw-b', '检索实验', { tags: ['eng'], created: '2026-11-02T10:00:00+11:00', body: '向量与关键词混合检索。\n' }),
    'PersonalWiki/2026-11-12.md': makePage('pw-num', '2026-11-12', { created: '2026-11-12T09:00:00+11:00', body: '数字标题测试页。\n' }),
  };
  const data = shell.makeCatalogData({ n: 8 });

  // 在浏览器侧挂真实可读写 PersonalWiki/*.md 的假 wikiCall（含 SHA-1 前 16 位 hash）
  const pluginInit = p => {
    let seq = 0;
    const sha16 = async text => {
      const bytes = new TextEncoder().encode(String(text ?? '').replace(/\r\n?/g, '\n'));
      if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
        const dig = await crypto.subtle.digest('SHA-1', bytes);
        return [...new Uint8Array(dig)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
      }
      const ml = bytes.length, len = ((ml + 9 + 63) >> 6) << 6;
      const buf = new Uint8Array(len); buf.set(bytes); buf[ml] = 0x80;
      const view = new DataView(buf.buffer);
      view.setUint32(len - 4, (ml * 8) >>> 0); view.setUint32(len - 8, Math.floor(ml * 8 / 4294967296));
      let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
      const w = new Uint32Array(80);
      for (let o = 0; o < len; o += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4);
        for (let i = 16; i < 80; i++) { const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]; w[i] = (x << 1) | (x >>> 31); }
        let a = h0, b = h1, c = h2, d = h3, e = h4;
        for (let i = 0; i < 80; i++) {
          const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
          const k = i < 20 ? 0x5A827999 : i < 40 ? 0x6ED9EBA1 : i < 60 ? 0x8F1BBCDC : 0xCA62C1D6;
          const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
          e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = t;
        }
        h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
      }
      return [h0, h1, h2, h3, h4].map(x => x.toString(16).padStart(8, '0')).join('').slice(0, 16);
    };
    const parseFm = text => {
      const t = String(text).replace(/\r\n?/g, '\n');
      const m = /^---\n([\s\S]*?)\n---\n?/.exec(t);
      const meta = {};
      if (m) for (const line of m[1].split('\n')) {
        const mm = /^([\w-]+):\s*(.*)$/.exec(line);
        if (mm && mm[2].trim()) {
          const v = mm[2].trim();
          try { meta[mm[1]] = /^["[]/.test(v) ? JSON.parse(v) : v; } catch { meta[mm[1]] = v; }
        }
      }
      return { meta, body: m ? t.slice(m[0].length).replace(/^\n+/, '') : t };
    };
    const buildMd = pg => [
      '---', `id: ${pg.id}`, `title: ${pg.title}`, `role: ${pg.role || 'page'}`,
      pg.index_tag ? `index_tag: ${pg.index_tag}` : null,
      pg.order && pg.order.length ? `order: ${JSON.stringify(pg.order)}` : null,
      `tags: ${JSON.stringify(pg.tags || [])}`,
      `created: ${pg.created || '2026-11-14T00:00:00+11:00'}`,
      `updated: 2026-11-14T00:10:00+11:00`, '---', '', pg.body || '',
    ].filter(x => x != null).join('\n');
    const findPath = async id => {
      const list = await window.app.vault.adapter.list('PersonalWiki');
      for (const f of list.files) {
        if (!f.endsWith('.md')) continue;
        const raw = await window.app.vault.adapter.read(f);
        if (parseFm(raw).meta.id === id) return { path: f, raw };
      }
      return null;
    };
    p.wikiCall = async (op, { args = [], input = null } = {}) => {
      window.calls.push(['wikiCall', op, args, input]);
      if (op === 'create') {
        const topic = args.includes('--topic');
        const fi = args.indexOf('--folder');
        const title = args[0];
        const pg = {
          id: 'pw-new-' + (++seq), title, role: topic ? 'topic' : 'page',
          index_tag: topic ? title : '', order: [],
          tags: topic ? [title] : (fi >= 0 ? [args[fi + 1]] : []),
          created: `2026-11-14T00:00:0${seq}+11:00`, body: '',
        };
        const md = buildMd(pg);
        const rel = `PersonalWiki/${title}.md`;
        await window.app.vault.adapter.write(rel, md);
        return { ok: true, message: `已新建《${title}》`, page: { ...pg, file: `${title}.md`, hash: await sha16(md) } };
      }
      if (op === 'save') {
        const hit = await findPath(input.id);
        if (!hit) throw new Error('NOT_FOUND ' + input.id);
        const { meta, body } = parseFm(hit.raw);
        const pg = {
          id: input.id, title: input.title ?? meta.title, role: meta.role || 'page',
          index_tag: meta.index_tag || '', order: input.order ?? meta.order ?? [],
          tags: input.tags ?? meta.tags ?? [], created: meta.created, body: input.body ?? body,
        };
        const md = buildMd(pg);
        const nextPath = `PersonalWiki/${pg.title}.md`;
        if (hit.path !== nextPath) await window.app.vault.adapter.remove(hit.path);
        await window.app.vault.adapter.write(nextPath, md);
        return { ok: true, message: '已保存', changed: true, page: { ...pg, file: `${pg.title}.md`, hash: await sha16(md) } };
      }
      return { ok: true };
    };
  };

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const S = await shell.page(page, { host: 'page-reading', kind: 'wiki', theme: 'light', data, files, resources, plugin: { settings: {} }, pluginInit });
    await page.evaluate(() => document.fonts.ready);
    await S.settle(120);

    // ② LB Digits Inline 字体真加载且包含连字符 U+002D
    const fontInfo = await page.evaluate(() => {
      const faces = [...document.fonts].filter(f => f.family.replace(/"/g, '') === 'LB Digits Inline');
      return { loaded: faces.some(f => f.status === 'loaded'), ranges: faces.map(f => f.unicodeRange) };
    });
    assert.ok(fontInfo.loaded, `LB Digits Inline 真加载上了 ${JSON.stringify(fontInfo)}`);
    assert.ok(fontInfo.ranges.some(r => /2D/i.test(r)), `unicode-range 含连字符 U+002D ${JSON.stringify(fontInfo)}`);

    // ⑤ 打开「架构思考」：验证右环绕图片可被鼠标直接点中（不被后续段落盖住），再测收起右栏后 .lbw-edbar 不出视口
    await page.evaluate(() => {
      const folder = document.querySelector('.lbw-tfold[data-page="pw-eng"]');
      if (folder && !folder.classList.contains('is-open')) folder.querySelector('.lbw-tw')?.click();
    });
    await S.settle(60);
    await page.click('.lbw-tpage[data-page="pw-a"]');
    await S.settle(100);
    const floatHit = await page.evaluate(() => {
      const w = document.querySelector('.lbw-img.is-right');
      if (!w) return null;
      const r = w.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { cls: w.className, w: Math.round(r.width), inside: !!(hit && w.contains(hit)), hitTag: hit && hit.tagName };
    });
    assert.ok(floatHit && floatHit.inside, `右环绕图片中心点直接命中图片而非段落 ${JSON.stringify(floatHit)}`);

    // ③ 收起右栏大纲 → 打开段落编辑 → .lbw-edbar 完全在视口内、无横向溢出
    await page.click('.lbw-rfold');
    await S.settle(60);
    assert.equal(await page.isVisible('[data-railbtn="1"]'), true, '收起右栏后顶部露出「展开大纲」');
    await page.locator('.lbw-doc .lbw-blk').last().click();
    await S.settle(80);
    const barGeo = await page.evaluate(() => {
      const bar = document.querySelector('.lbw-edbar');
      const sc = document.querySelector('.workspace-leaf.mod-active .markdown-preview-view');
      if (!bar) return null;
      const r = bar.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth, hOverflow: sc.scrollWidth - sc.clientWidth };
    });
    assert.ok(barGeo && barGeo.left >= 0 && barGeo.right <= barGeo.vw && barGeo.hOverflow <= 1, `右栏收起后 .lbw-edbar 不越界 ${JSON.stringify(barGeo)}`);
    await page.keyboard.press('Escape');
    await S.settle(60);

    // ④ 目录树拖拽：把「检索实验」(pw-b) 拖到「架构思考」(pw-a) 中腰 → 变成 pw-a 的子页（tags 含 sub/pw-a）；再验证父页拖向子页不会成环
    const rowA = page.locator('.lbw-tpage[data-page="pw-a"]');
    const rowB = page.locator('.lbw-tpage[data-page="pw-b"]');
    await rowB.dragTo(rowA, { targetPosition: { x: 60, y: 14 } });
    await S.settle(150);
    const saveCalls1 = await page.evaluate(() => window.calls.filter(c => c[0] === 'wikiCall' && c[1] === 'save').map(c => c[3]));
    assert.ok(saveCalls1.some(inp => inp.id === 'pw-b' && Array.isArray(inp.tags) && inp.tags.includes('上级/pw-a')), `拖到中腰 = 变成子页面 ${JSON.stringify(saveCalls1)}`);
    const nSavesBeforeCycle = saveCalls1.length;
    await rowA.dragTo(page.locator('.lbw-tpage[data-page="pw-b"]'), { targetPosition: { x: 60, y: 14 } });
    await S.settle(100);
    const saveCalls2 = await page.evaluate(() => window.calls.filter(c => c[0] === 'wikiCall' && c[1] === 'save').map(c => c[3]));
    assert.equal(saveCalls2.length, nSavesBeforeCycle, `父页拖向自己的子页被防环拦下 ${JSON.stringify(saveCalls2)}`);

    // ① 左栏「日记」一键新建并落焦点到正文编辑框，且再次点击直达同一篇、不产生嵌套子页
    await page.click('.lbw-ldiary');
    await S.settle(150);
    const diaryState = await page.evaluate(() => {
      const title = document.querySelector('.lbw-ptitle')?.value || '';
      const active = document.activeElement;
      const diaryRows = [...document.querySelectorAll('.lbw-tpage')].filter(r => /日记\s*\d{2}-\d{2}/.test(r.textContent));
      return {
        title,
        edFocused: !!(active && active.classList.contains('lbw-ed')),
        count: diaryRows.length,
        parAttr: diaryRows[0]?.dataset?.par || '',
        fidAttr: diaryRows[0]?.dataset?.fid || '',
      };
    });
    assert.match(diaryState.title, /^日记 \d{2}-\d{2}$/, `新建今日「日记 MM-DD」 ${JSON.stringify(diaryState)}`);
    assert.equal(diaryState.edFocused, true, '建好后光标直接落在正文编辑框');
    assert.equal(diaryState.count, 1, '只建一篇今日日记');
    assert.equal(diaryState.parAttr, '', '顶层放未归类，不套子页');
    assert.equal(diaryState.fidAttr, '', '不在其它文件夹里');

    await page.keyboard.press('Escape');
    await S.settle(60);
    await page.click('.lbw-tpage[data-page="pw-num"]');
    await S.settle(60);
    await page.click('.lbw-ldiary');
    await S.settle(100);
    const creates = await page.evaluate(() => window.calls.filter(c => c[0] === 'wikiCall' && c[1] === 'create').length);
    assert.equal(creates, 1, '再次点「日记」直接跳回今天这篇，不重复新建');

    const shot = await S.screenshot('wiki-smoke-1114');
    assert.deepEqual(await S.pageErrors(), []);
    console.log('PASS wiki_smoke_ui：左栏一键日记 · LB Digits Inline 连字符加载 · 收起右栏 .lbw-edbar 不越界 · 子页拖拽与防环 · 右环绕图点击命中；截图 ' + shot);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error('FAIL wiki_smoke_ui', e && e.stack || e); process.exit(1); });
