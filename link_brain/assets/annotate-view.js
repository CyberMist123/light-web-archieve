// 笔记底部批注块（Owner 2026-09-16）。每篇可见笔记末尾烤一段 bootstrap 载入本文件。
// 正文照常渲染在上面，这块只挂最底下；批注/⭐ 都存 sidecar notes.json，绝不写进正文。
// 入参：(dv, app, itemId, notePath)  notePath = _archive/<source>/<source_id>/notes.json
// 自动保存：边打字边存草稿（防丢），失焦 / Ctrl+Enter 落成一条批注。⭐ 收藏走插件跑 Python。
// 第 2 批：catalog.py 写 _archive/annotate-view.js 时在前面拼了共享前导 lb-page-lib.js（CONVENTIONS §5）。
// Dataview 每 2.5 秒（库里任何一篇 md 变了）重跑这块：notes.json 没变 → 上一次的批注框原样留着（正在打的字、光标都在）；
// 变了（另一个窗格 / 手机同步 / ⭐）→ 只重读、重画列表，不重建框。前导不在（单测直接跑本文件）就照旧每次重建。
const LB = typeof lbPageLib === 'function' ? lbPageLib(dv, app, 'annotate') : null;
// 10-03 作者：批注又跑到最底下了。根因：Obsidian 重画左栏 / 重开这篇时，批注框跟着旧左栏被摘下，
// reuseDom 把它挂回本容器（全文最底下）就 return 了，没再挪回左栏。现在复用这条路也照样挪。
// 硬规矩（作者定，别再改）：阅读视图里批注框永远在左栏图片 / 视频下面。tests/test_annot_side.cjs 守着。
// 批次 D · L3（主审裁决 3）：批注框挂在 LB.mountHost 的 host（dv.container 后面的兄弟节点）上，不进 dv.container——
// 单栏笔记 / 实时预览里没有左栏可挪，框留在容器里时 Dataview 重跑清空容器会把它摘下，Chromium 同步发 blur，
// 「失焦即定稿」就把半截字存成一条正式批注、清空输入框（tests/test_annot_1008.cjs 的单栏用例守着）。登记的是 host，框本身记在 view.box。
if (LB && await LB.reuseDom()) { placeUnderImages(dv.container, LB.container?.__lbView?.box || LB.container?.__lbView?.el); return; }
const root = dv.container;
root.classList.add('lba-annot-host');
const mount = (LB && typeof LB.mountHost === 'function') ? LB.mountHost('lba-annot-mount') : root;
const notify = (m) => { try { new Notice(m); } catch { console.log('[annot]', m); } };
const nickname = () => app.plugins.plugins['link-brain-actions']?.settings?.nickname || '';
// 10-03 作者：「@某人 开头 = 留言给某人」是用户自己的设置（给用户的 AI），默认不启用；设置里「批注留言对象」填名字才开。
// 存储字段沿用 to_fable（下游按它读），显示用设置里的名字。
const mention = () => String(app.plugins.plugins['link-brain-actions']?.settings?.annotateMention || '').trim();
const isMention = (t) => { const m = mention(); return !!m && String(t).toLowerCase().startsWith('@' + m.toLowerCase()); };

// 1002：样式放进 document.head（全页共用一份）。原来放在批注块自己的容器里——批注框挪进左栏后，
// Obsidian 卸载底部那段时样式跟着没了，左栏里的批注框就变成没样式的样子。
const hasDoc = typeof document !== 'undefined' && !!document.head;   // 单测的假 DOM 里没有 document
const style = (hasDoc && document.getElementById('lba-annot-style')) || (hasDoc ? document.head : root).createEl('style', { attr: { id: 'lba-annot-style' } });
style.textContent = `
/* 批注区去框线、留白（Owner 2026-09-17）：不要盒子/分隔线，配色随 Obsidian 主题变量。 */
.lba-annot{margin-top:30px;font-family:var(--font-interface),sans-serif;}
.lba-annot.lba-in-side{margin-top:14px;}
.lba-annot-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;}
.lba-annot-title{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--text-faint);}
.lba-star{cursor:pointer;font-size:18px;line-height:1;user-select:none;filter:grayscale(1);opacity:.45;transition:.12s;}
/* 1015 作者：收藏的星就是黄的（以前点亮了还是正文色），点亮那一下弹一下 */
.lba-star.is-on{filter:none;opacity:1;color:var(--lb-star,#f5b301);}
.lba-star.is-pop{animation:lba-starpop .5s cubic-bezier(.3,1.6,.5,1);}
@keyframes lba-starpop{0%{transform:scale(.6) rotate(-20deg);}60%{transform:scale(1.35) rotate(8deg);}100%{transform:scale(1) rotate(0);}}
/* 1015 作者：⭐ 放在写批注框边上（不在上面那一行）；输入框和星一行 */
.lba-input-row{display:flex;align-items:flex-start;gap:10px;}
.lba-input-row > .lba-annot-input{flex:1 1 auto;min-width:0;}
.lba-input-row > .lba-star{flex:none;padding-top:7px;}
/* 1015 作者：划的重点也算进批注区（一行一条，点了跳到正文那一处；取消在正文里点那一处） */
.lba-marks{display:flex;flex-direction:column;gap:18px;margin-bottom:18px;}
.lba-marks[hidden]{display:none;}
/* 1031 作者：摘录和批注同一个格式——上面一行「人 · 时间」，下面原文放进灰色细框（左边一道颜色条 = 划的颜色），字体字号同批注 */
.lba-mark-item{font-size:14px;line-height:1.75;color:var(--text-normal);word-break:break-word;}
.lba-mark-item .lba-ts{display:block;font-size:11px;color:var(--text-faint);margin-bottom:3px;}
/* 1101 作者：不要灰框——就是 Obsidian 平常的引用（左边一道竖线 + 缩进）；竖线用正文里那支荧光笔的颜色（JS 读那处 <mark> 的底色写进来，下面几行是读不到时的兜底） */
.lba-mark-row{display:block;margin:0;padding:0 0 0 var(--size-4-4,16px);border:0;border-left:var(--blockquote-border-thickness,3px) solid var(--text-highlight-bg,rgb(255,214,10));border-radius:0;background:none;color:var(--text-normal);cursor:pointer;white-space:pre-wrap;}
.lba-mark-row:hover{color:var(--text-accent);}
.lba-mark-row.lb-hl-green{border-left-color:rgb(80,200,120);}
.lba-mark-row.lb-hl-blue{border-left-color:rgb(80,160,255);}
.lba-mark-row.lb-hl-pink{border-left-color:rgb(255,120,170);}
.lba-mark-row.lb-hl-purple{border-left-color:rgb(170,120,255);}
.lba-mark-flash{outline:2px solid var(--interactive-accent);outline-offset:2px;}
.lba-star:hover{opacity:.85;}
.lba-star-hint{font-size:11px;color:var(--text-muted);}
.lba-save-hint{margin-left:auto;font-size:12px;color:var(--text-muted);transition:opacity .2s;}
/* 1023 作者：打完字就要看得到「存上了」——打字时「保存中…」，停手存好后「✓ 已自动保存」常亮（不再 1.4 秒就淡掉） */
.lba-save-hint.is-ok{color:var(--text-muted);}.lba-save-hint.is-busy{color:var(--text-faint);}
.lba-annot-list{display:flex;flex-direction:column;gap:18px;margin-bottom:16px;}
.lba-annot-item{padding:0 44px 0 0;font-size:14px;line-height:1.75;color:var(--text-normal);white-space:pre-wrap;word-break:break-word;position:relative;}
.lba-annot-item .lba-ts{display:block;font-size:11px;color:var(--text-faint);margin-bottom:3px;}
.lba-annot-item.is-reply{margin-left:14px;padding-left:8px;border-left:2px solid var(--interactive-accent);}
.lba-annot-item .lba-fable-tag{font-size:10px;color:var(--interactive-accent);font-weight:600;margin-left:6px;}
.lba-edited{font-size:10px;color:var(--text-faint);margin-left:6px;}
.lba-annot-text{display:inline;}
.lba-ctl{position:absolute;top:0;right:0;display:flex;gap:14px;align-items:center;opacity:0;transition:opacity .12s;}
.lba-annot-item:hover .lba-ctl{opacity:1;}
.lba-ctl .lba-edit,.lba-ctl .lba-del{cursor:pointer;color:var(--text-faint);font-size:13px;line-height:1;transition:.12s;user-select:none;}
.lba-ctl .lba-edit:hover{opacity:1;color:var(--interactive-accent);}
.lba-ctl .lba-del:hover{opacity:1;color:var(--text-error,#e5534b);}
.lba-edit-input{margin-top:4px;}
.lba-annot-input{width:100%;min-height:38px;resize:vertical;border:none;border-radius:0;padding:6px 0;font:inherit;font-size:14px;background:transparent;color:var(--text-normal);box-sizing:border-box;}
.lba-annot-input:focus{outline:none;}
.lba-annot-input::placeholder{color:var(--text-faint);}
@media (hover:none){.lba-ctl{opacity:1;}}
.lba-undo-row{font-size:12px;color:var(--text-faint);padding:2px 0;}
.lba-undo{color:var(--text-muted);text-decoration:underline;cursor:pointer;}
.lba-star.is-busy{opacity:.7;cursor:progress;}
.lba-star.is-disabled{opacity:.25;cursor:not-allowed;filter:grayscale(1);}
/* 批次 D · N15：钉住时批注输入框紧贴图片下面（只调钉住模式下的间距和顺序；两栏 grid、图片尺寸一条不动） */
.xhs-note .lb-media-locked .lb-side:has(> .lba-annot) > .lb-media{margin-bottom:6px;}
.xhs-note .lb-media-locked .lba-annot.lba-in-side{margin-top:0;display:flex;flex-direction:column;}
.xhs-note .lb-media-locked .lba-annot.lba-in-side > .lba-input-row{order:-1;padding-top:4px;}
.xhs-note .lb-media-locked .lba-annot.lba-in-side > .lba-annot-head{margin:8px 0;}
.xhs-note .lb-media-locked .lba-annot.lba-in-side > .lba-annot-list{gap:12px;margin-bottom:12px;}
/* 1031 作者「弹幕直接复用批注」：B 站视频笔记的批注框下面一个「记在当前时间」的勾；带时间的批注前面一个时间标，点了跳到那一秒 */
.lba-vt-row{display:flex;align-items:center;gap:6px;margin:2px 0 0;font-size:12px;color:var(--text-muted);cursor:pointer;user-select:none;width:fit-content;}
.lba-vt-row input{margin:0;cursor:pointer;}
.lba-vt-row .lba-vt-now{font-variant-numeric:tabular-nums;color:var(--text-normal);}
.xhs-note .lb-media-locked .lba-annot.lba-in-side > .lba-vt-row{order:-1;margin-bottom:4px;}
.lba-vt{display:inline-block;margin-right:6px;padding:0 6px;border-radius:999px;background:var(--background-modifier-hover);color:var(--text-accent);font-size:12px;line-height:1.6;font-variant-numeric:tabular-nums;cursor:pointer;user-select:none;white-space:nowrap;}
.lba-vt:hover{background:var(--interactive-accent);color:var(--text-on-accent);}
`;

const box = mount.createEl('div', { cls: 'lba-annot' });
// 1015 作者：删掉「批注」两个字；⭐ 挪到写批注框边上。上面这一行只剩收藏 / 保存的小字提示
const head = box.createEl('div', { cls: 'lba-annot-head' });
const starHint = head.createEl('span', { cls: 'lba-star-hint' });
const saveHint = head.createEl('span', { cls: 'lba-save-hint' });

const marksBox = box.createEl('div', { cls: 'lba-marks' }); marksBox.hidden = true;
const list = box.createEl('div', { cls: 'lba-annot-list' });
const inputRow = box.createEl('div', { cls: 'lba-input-row' });
const ta = inputRow.createEl('textarea', { cls: 'lba-annot-input' });
const star = inputRow.createEl('span', { cls: 'lba-star', text: '★' });
if (typeof star.setAttribute === 'function') { star.setAttribute('role', 'button'); star.setAttribute('aria-label', '收藏'); }
ta.placeholder = '写批注…';  // 真正的提示由 setPlaceholder() 按有没有内容决定

// 1031 作者「弹幕直接复用批注」：B 站视频笔记里，批注带上视频时间（notes.json 的 video_t，秒）就是用户自己的弹幕——
// 插件 danmaku.js 读它在画面上飘（带细框），这里照常列出来（前面一个时间标，点了跳到那一秒）。写法和别的批注完全一样（同一个 persist：
// 先读磁盘、按条合并、删除墓碑、读坏了另存 .corrupt 暂停保存），只是多一个字段。
// 时间取「开始写这一条那一刻」的播放位置（看到一处、点进框里打字，视频还在往前走；落成批注时才取就晚了）；勾掉就不带时间。
// 视频还没开始播（只有封面）不带时间。存完发 link-brain:annotations（itemId, {annotations, deleted}），弹幕层立刻换上。
const isBili = /^bili-/.test(String(itemId || ''));
let vtStamp = null, vtTimer = null, vtNow = null;
// 1031 她「改成发弹幕」「弹幕时间不需要」：B 站视频笔记里这个框就是发弹幕——没有勾、也不显示时间那一行，一律带当前播放时间（没开始播的照旧不带）
// 这篇的视频（左栏那一个）。批注框挪进左栏前后都找得到：从框往上找到这篇的视图再往下找
function findVideo() {
  let view = null;
  try { view = (box.closest && box.closest('.markdown-reading-view, .markdown-preview-view')) || (root.closest && root.closest('.markdown-reading-view, .markdown-preview-view')); } catch {}
  return (view && view.querySelector && view.querySelector('.xhs-note .lb-side video, .xhs-note .lb-carousel video')) || null;
}
// 当前播放位置（秒，3 位小数）；没有视频 / 还没开始播 = null
function videoNow() {
  const v = findVideo();
  if (!v) return null;
  const t = Number(v.currentTime);
  if (!Number.isFinite(t) || (t <= 0 && v.paused !== false)) return null;
  return Math.round(Math.max(0, t) * 1000) / 1000;
}
function fmtVt(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
function paintVt() {
  if (!vtNow) return;
  const t = vtStamp != null ? vtStamp : videoNow();
  const focused = hasDoc && document.activeElement === ta;
  vtNow.setText(t != null ? fmtVt(t) : (focused || findVideo() ? '（视频还没开始播：先播放，再发就在那一秒飘）' : ''));
}
function seekTo(sec) {
  const v = findVideo();
  if (!v) { notify('没找到这篇的视频'); return; }
  const target = Math.max(0, Number(sec) || 0);
  if (v.readyState === 0 && typeof v.addEventListener === 'function') {
    v.addEventListener('loadedmetadata', () => {
      try { v.currentTime = target; } catch {}
    }, { once: true });
  }
  try { v.currentTime = target; } catch {}
  try { const p = v.play && v.play(); if (p && p.catch) p.catch(() => {}); } catch {}
  const inLocked = typeof v.closest === 'function' && v.closest('.lb-media-locked');
  if (!inLocked) { try { v.scrollIntoView && v.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {} }
}
function emitAnnots() {
  if (!isBili) return;
  try { app.workspace && app.workspace.trigger && app.workspace.trigger('link-brain:annotations', itemId, { annotations: data.annotations, deleted: Array.isArray(data.deleted) ? data.deleted : [] }); } catch {}
}

// 0928 Owner：批注挪到左栏图片下面，和图在一屏。只在阅读视图挪（编辑视图里挪 DOM 会和编辑器打架），
// 事件都绑在 box 上，挪了照样能用；重渲染时先清掉左栏里的旧副本，不会叠出两个。
// 1002：Obsidian 阅读视图按滚动位置渲染 / 卸载段落——长笔记里批注块渲染时，左栏那段可能还没渲染或已被卸掉，
// 旧版只等 3 秒就放弃，批注就留在全文最底下。改成一直盯着这篇的视图：左栏一出现（或被重建）就挪过去。
// 同一篇重渲染出新的批注块时，旧块让位（lbaGen 只认最新的那个），不会两个块抢一个左栏。
placeUnderImages(root, box);
function placeUnderImages(root, box) {
  if (!root || !box) return;
  const view = root.closest('.markdown-reading-view, .markdown-preview-view');
  if (!view) return;
  const gen = String(Date.now()) + Math.random().toString(36).slice(2, 6);
  view.dataset.lbaGen = gen;
  let queued = false, mo = null;
  const place = () => {
    queued = false;
    if (!view.isConnected || view.dataset.lbaGen !== gen) { mo?.disconnect(); return; }
    fixVideos(view);
    paintMarks(view, box);
    const side = view.querySelector('.xhs-note .lb-side');
    if (!side || box.parentElement === side) return;
    side.querySelectorAll(':scope > .lba-annot').forEach(el => { if (el !== box) el.remove(); });
    box.classList.add('lba-in-side');
    side.appendChild(box);
  };
  place();
  mo = new MutationObserver(recs => {
    if (queued) return;
    if (Array.isArray(recs) && recs.length && recs.every(r => r && r.target && r.target.closest && r.target.closest('.lb-dm-layer'))) return;
    queued = true;
    requestAnimationFrame(place);
  });
  mo.observe(view, { childList: true, subtree: true });
}

// 1015 作者：「高亮算进批注」——正文 / 评论里划的重点在批注区列一行一条（颜色条 + 原文），点了滚到正文那一处闪一下。
// 只读页面上的 <mark>（重点本来就存在 md 里，不另存一份）；正文重画（划 / 取消 / 换色）由上面的 MutationObserver 带着重列。
// 划的时刻记在框上（box.__lbaHl）：Dataview 重跑走 reuseDom 那条路时脚本后面的变量都还没声明，只有框还在；
// 第一次挪框时 notes.json 还没读，先当没有时刻，读完由 repaintMarks 补上
function repaintMarks() {
  box.__lbaHl = Array.isArray(data.highlights) ? data.highlights : [];
  const view = box.closest && box.closest('.markdown-reading-view, .markdown-preview-view');
  if (view) paintMarks(view, box);
}
function markAuthor() { return app.plugins.plugins['link-brain-actions']?.settings?.nickname || ''; }
function paintMarks(view, box) {
  const wrap = box && box.querySelector && box.querySelector('.lba-marks');
  if (!wrap || !view.querySelectorAll) return;
  const marks = [...view.querySelectorAll('.xhs-note .lb-scroll mark')].filter(m => !String(m.className || '').includes('lb-mark-pending') && String(m.textContent || '').trim());
  // 划的时刻在 notes.json 的 highlights（[{text, ts}]，划重点那一刻由 Python 记）；以前划的没有时刻，只写人
  const hl = Array.isArray(box.__lbaHl) ? box.__lbaHl : [];
  const tsOf = new Map(hl.filter(h => h && h.text && h.ts).map(h => [String(h.text).trim(), h.ts]));
  const key = marks.map(m => (m.className || '') + '\u0001' + m.textContent + '\u0001' + (tsOf.get(String(m.textContent).trim()) || '')).join('\u0002') + '\u0002' + markAuthor();
  if (wrap.dataset.key === key) return;
  wrap.dataset.key = key;
  wrap.empty ? wrap.empty() : (wrap.textContent = '');
  wrap.hidden = !marks.length;
  // 1101 作者：一次选中划的几行（正文一行一个 <mark>）放在一条摘录里，不再一行一条。
  //   同一次划的 = 同色 + 同一个时刻（Python 一次 highlight 记同一个 ts）；以前没记时刻的：同色、中间只隔着换行 / 空白，也算一次
  const colorOf = m => (/(?:^|\s)(lb-hl-[a-z]+)/.exec(m.className || '') || [])[1] || '';
  const onlyGap = (a, b) => {
    try { const r = document.createRange(); r.setStartAfter(a); r.setEndBefore(b); return !r.toString().trim(); } catch { return false; }
  };
  const groups = [];
  for (const m of marks) {
    const g = groups[groups.length - 1], at = tsOf.get(String(m.textContent).trim()) || '';
    const prev = g && g.marks[g.marks.length - 1];
    if (g && g.color === colorOf(m) && (at ? at === g.at : !g.at && onlyGap(prev, m))) g.marks.push(m);
    else groups.push({ marks: [m], color: colorOf(m), at });
  }
  for (const g of groups) {
    const first = g.marks[0], who = markAuthor();
    const item = wrap.createEl('div', { cls: 'lba-mark-item' });
    const meta = [who, g.at ? fmtTs(g.at) : ''].filter(Boolean).join(' · ');
    if (meta) item.createEl('span', { cls: 'lba-ts', text: meta });
    const row = item.createEl('div', { cls: 'lba-mark-row' + (g.color ? ' ' + g.color : ''), text: g.marks.map(m => String(m.textContent).trim()).join('\n') });
    // 竖线 = 那支荧光笔在正文里的颜色（主题改了荧光色也跟着）
    try { const bg = getComputedStyle(first).backgroundColor; if (bg && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(bg)) row.style.borderLeftColor = bg; } catch {}
    row.title = '重点：点一下跳到原文那一处';
    row.onclick = () => {
      try { first.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch {}
      for (const m of g.marks) m.classList.add('lba-mark-flash');
      setTimeout(() => { for (const m of g.marks) m.classList.remove('lba-mark-flash'); }, 1200);
    };
  }
}

// 10-03 作者：视频变成一个奇怪的横条（灰底、没封面）。根因：Obsidian 阅读视图只改写 <img src> / <video src> 的相对路径，
// 不改 poster——封面加载不出来，视频框按默认比例显示。这里把 poster 换成 Obsidian 能加载的地址，并按封面比例定框，
// 看起来和封面图一样，点一下开始播放。Obsidian 重画左栏后新的 <video> 也会被 place() 再修一遍（幂等）。
function fixVideos(view) {
  let folder = '';
  try { folder = (dv.current()?.file?.folder || ''); } catch {}
  for (const v of view.querySelectorAll('.lb-side video')) {
    const raw = v.getAttribute && v.getAttribute('poster');
    if (!raw || v.dataset.lbPoster === raw) continue;
    v.dataset.lbPoster = raw;
    if (/^(app|https?|data|blob):/i.test(raw)) continue;
    const parts = [];
    for (const seg of (folder ? folder + '/' + raw : raw).split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop(); else parts.push(seg);
    }
    let url = '';
    try { url = app.vault.adapter.getResourcePath(decodeURIComponent(parts.join('/'))); } catch { continue; }
    v.setAttribute('poster', url);
    v.dataset.lbPoster = url;
    v.preload = 'none';   // 点了再加载：封面先出来，不先拉视频头
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) return;
      Object.assign(v.style, { aspectRatio: img.naturalWidth + ' / ' + img.naturalHeight, width: '100%', height: 'auto',
        maxHeight: '75vh', objectFit: 'contain', background: 'transparent', borderRadius: 'inherit' });
    };
    img.src = url;
  }
}

let data = { starred: false, annotations: [], draft: '' };
// 1001（审计 note-9 / ui-6）：同一篇在两个窗格开着、或手机经 WebDAV 同步回来一条，以前后保存的一方整份覆盖、
// 把对方的批注冲掉。现在保存前重读磁盘，按条合并：本端只增 / 改 / 删自己动过的那几条，删除记墓碑（deleted）。
let base = new Map();   // 上次和磁盘对齐时的批注：key → JSON，用来算「本端动过哪几条」
let locked = '';        // 非空 = notes.json 读坏了：原文件已另存 .corrupt，这一篇暂停保存，绝不拿空的盖回去
const akey = (a) => a.id || ('ts:' + (a.ts || '') + '|' + (a.text || ''));  // 老批注没 id：按时间 + 原文认
const newId = () => 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const snap = (arr) => new Map(arr.map(a => [akey(a), JSON.stringify(a)]));
const pause = (ms) => new Promise(r => setTimeout(r, ms));

async function readDisk() {
  // {ok:true, doc} 或 {ok:false, raw}；文件不在 = 还没有批注
  let raw;
  try {
    if (!(await app.vault.adapter.exists(notePath))) return { ok: true, doc: {} };
    raw = await app.vault.adapter.read(notePath);
  } catch (e) { return { ok: false, raw: null, err: e }; }
  try {
    const doc = JSON.parse(raw);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('不是对象');
    return { ok: true, doc };
  } catch (e) { return { ok: false, raw, err: e }; }
}
async function readDiskSettled() {
  const first = await readDisk();
  if (first.ok) return first;
  await pause(400);  // 同步软件可能正替换到一半：等一下再读一次
  return readDisk();
}
async function quarantine(raw) {
  locked = 'notes.json 读不了';
  if (raw != null) {
    let bak = notePath + '.corrupt';
    try {
      if (await app.vault.adapter.exists(bak) && (await app.vault.adapter.read(bak)) !== raw) {
        bak = notePath + '.corrupt-' + new Date().toISOString().replace(/[:.]/g, '-');
      }
      await app.vault.adapter.write(bak, raw);
    } catch {}
  }
  ta.disabled = true;
  ta.placeholder = '批注文件读坏了，暂停保存';
  notify('这篇的批注文件读不了：原文件已另存 notes.json.corrupt，修好或删掉 notes.json 后重开这篇。期间不保存，免得盖掉原来的批注。');
}
function adopt(doc) {
  data = {
    ...doc,
    starred: !!doc.starred,
    annotations: Array.isArray(doc.annotations) ? doc.annotations : [],
    draft: typeof doc.draft === 'string' ? doc.draft : '',
  };
  base = snap(data.annotations);
}

async function load() {
  const disk = await readDiskSettled();
  if (!disk.ok) { await quarantine(disk.raw); adopt({}); return; }
  adopt(disk.doc);
}
let persisting = 0;
async function persist() {
  if (locked) throw new Error('批注文件读坏了，暂停保存');
  persisting++;
  try {
    const disk = await readDiskSettled();
    if (!disk.ok) { await quarantine(disk.raw); throw new Error('批注文件读坏了，暂停保存'); }
    const d = disk.doc;
    const tomb = new Set(Array.isArray(d.deleted) ? d.deleted : []);
    const mine = new Map(data.annotations.map(a => [akey(a), a]));
    for (const k of base.keys()) if (!mine.has(k)) tomb.add(k);            // 本端删掉的
    const out = (Array.isArray(d.annotations) ? d.annotations : []).filter(a => !tomb.has(akey(a)));
    for (const [k, a] of mine) {
      if (base.get(k) === JSON.stringify(a) || tomb.has(k)) continue;       // 没动过 / 别处已删（删除优先）
      const i = out.findIndex(x => akey(x) === k);
      if (i >= 0) out[i] = a; else out.push(a);                              // 本端改过的 / 新加的
    }
    out.sort((x, y) => String(x.ts || '').localeCompare(String(y.ts || '')));
    // ⭐ 由插件跑 Python 写，以磁盘为准；草稿是这一端正在打的字
    const doc = { ...d, starred: !!d.starred, annotations: out, deleted: [...tomb].slice(-500), draft: data.draft };
    if (!doc.deleted.length) delete doc.deleted;
    await app.vault.adapter.write(notePath, JSON.stringify(doc, null, 2) + '\n');
    if (LB) LB.rekeep().catch(() => {});   // 自己写的不算「别处改了」
    const before = JSON.stringify(data.annotations);
    adopt(doc);
    if (JSON.stringify(data.annotations) !== before && !list.querySelector('.lba-edit-input')) renderList();
    emitAnnots();   // 1031：弹幕层跟着换（删 / 改 / 撤销 / 新写都走这里）
  } finally {
    persisting--;
  }
}
// 1023：自动保存的状态常亮在标题行右边；flash 用于一次性提示（别的动作），会淡掉
function saving() { clearTimeout(flash._t); saveHint.removeClass?.('is-ok'); saveHint.addClass?.('is-busy'); saveHint.setText('保存中…'); saveHint.style.opacity = '1'; }
function saved() { clearTimeout(flash._t); saveHint.removeClass?.('is-busy'); saveHint.addClass?.('is-ok'); saveHint.setText('✓ 已自动保存'); saveHint.style.opacity = '1'; }
function flash(msg) { saveHint.removeClass?.('is-busy'); saveHint.removeClass?.('is-ok'); saveHint.setText(msg); saveHint.style.opacity = '1'; clearTimeout(flash._t); flash._t = setTimeout(() => { saveHint.style.opacity = '0'; }, 1400); }
function fmtTs(ts) {
  try { const d = new Date(ts); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
  catch { return ts || ''; }
}
function setPlaceholder() {
  if (isBili) { ta.placeholder = '发弹幕…'; return; }   // 1031 她：B 站视频笔记的框 = 发弹幕
  // 已经有批注时不再写那长串灰字提示（Owner 2026-09-17）
  ta.placeholder = data.annotations.length
    ? '写批注…'
    : (mention() ? `写批注…（@${mention()} 开头 = 留言给 ${mention()}）` : '写批注…');
}
// 第 3 批：失败回滚用的快照（批注列表 + 草稿）；提示固定句式（CONVENTIONS §1.5），比 1.4 秒的小字多留一会儿
function snapshot() { return { annotations: JSON.parse(JSON.stringify(data.annotations)), draft: data.draft }; }
function restore(s) { data.annotations = s.annotations; data.draft = s.draft; }
function failNotice(err) {
  const msg = '没保存上，内容还在，可重试：' + ((err && err.message) || err || '未知原因');
  notify(msg);
  saveHint.setText(msg); saveHint.style.opacity = '1'; clearTimeout(flash._t); flash._t = setTimeout(() => { saveHint.style.opacity = '0'; }, 6000);
}
// 批次 D · N5：输入框 / 编辑框随内容长高，上限约 40% 窗口高（再多就框内滚）。假 DOM 没有 scrollHeight 时什么也不改。
function fitHeight(el) {
  if (!el || !el.style) return;
  const max = Math.round((typeof innerHeight === 'number' ? innerHeight : 800) * 0.4);
  el.style.height = 'auto';
  const h = el.scrollHeight || 0;
  if (!h) { el.style.height = ''; return; }
  el.style.height = Math.min(h, max) + 'px';
  el.style.overflowY = h > max ? 'auto' : 'hidden';
}
// 批次 D · N4：删掉的那条原位可撤销 5 秒（只留最近一条）。N-M1：正在编辑的那条先存，再按 key 重新找行。
const UNDO_MS = (typeof globalThis !== 'undefined' && globalThis.__lbaUndoMs) || 5000;
let undo = null, undoTimer = null, openEditor = null;
const rowOf = (key) => [...list.querySelectorAll('.lba-annot-item')].find(r => r.__lbaKey === key) || null;
async function flushEditor() { const cur = openEditor; if (cur) await cur.save(); }
function startEdit(el, textSpan, key, initial) {
  if (el.querySelector('.lba-edit-input')) return;   // 已在编辑
  const a = data.annotations.find(x => akey(x) === key);
  if (!a) { renderList(); return; }                   // 别处已经删了这条
  const editor = el.createEl('textarea', { cls: 'lba-annot-input lba-edit-input' });
  editor.value = typeof initial === 'string' ? initial : (a.text || '');
  textSpan.style.display = 'none';
  editor.focus();
  editor.setSelectionRange(editor.value.length, editor.value.length);
  fitHeight(editor);
  editor.oninput = () => fitHeight(editor);
  let done = false;
  const save = async () => {
    if (done) return; done = true;
    if (openEditor && openEditor.save === save) openEditor = null;
    const t = editor.value.trim();
    // 按 key 取当前那条（中途 persist 过的话内存里已是新对象）；老批注没 id：先给一个，旧 key 自然成墓碑
    const cur = data.annotations.find(x => akey(x) === key);
    if (t && cur && t !== cur.text) {
      // 第 3 批（CONVENTIONS §1.5）：先留快照；写盘失败把这条改回原样、编辑框带着刚打的字重新打开
      const prev = snapshot();
      if (!cur.id) cur.id = newId();
      cur.text = t;
      cur.to_fable = isMention(t);
      cur.edited = true;
      try { await persist(); }
      catch (err) {
        restore(prev); renderList();
        failNotice(err);
        const row = rowOf(key);
        if (row) { startEdit(row, row.querySelector('.lba-annot-text'), key, t); }
        return;
      }
      flash('已改');
    }
    renderList();
  };
  const cancel = () => { if (done) return; done = true; if (openEditor && openEditor.save === save) openEditor = null; renderList(); };
  openEditor = { key, save };
  editor.onkeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };
  editor.onblur = save;
}
function renderUndo() {
  if (!undo || Date.now() > undo.until) { undo = null; return; }
  const u = undo;
  const row = list.createEl('div', { cls: 'lba-undo-row' });
  row.createEl('span', { text: '已删 · ' });
  const btn = row.createEl('span', { cls: 'lba-undo', text: '撤销', attr: { role: 'button', tabindex: '0' } });
  if (typeof list.insertBefore === 'function') {
    const ref = [...list.querySelectorAll('.lba-annot-item')][u.index];
    if (ref) list.insertBefore(row, ref);
  }
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { if (undo === u) { undo = null; row.remove(); } }, Math.max(0, u.until - Date.now()));
  btn.onclick = async (ev) => {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    if (undo !== u) return;
    const prev = snapshot();
    // 换 id：persist 的墓碑按旧 key（删除优先），原 key 放回去会被吃掉；ts / text / author / to_fable / edited 都保留，按 ts 排回原位
    data.annotations.push({ ...u.item, id: newId() });
    try { await persist(); } catch (err) { restore(prev); renderList(); failNotice(err); return; }
    if (undo === u) undo = null;
    renderList();
    flash('已撤销');
  };
  btn.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); btn.onclick(e); } };
}
// 1020：AI 的回复（reply_to 指着用户那条）排在被回那条正下方；被回那条删了就按时间留在原处
function displayOrder() {
  const all = data.annotations;
  const ids = new Set(all.map(a => a.id).filter(Boolean));
  const replies = new Map();
  for (const a of all) if (a.reply_to && ids.has(a.reply_to)) { if (!replies.has(a.reply_to)) replies.set(a.reply_to, []); replies.get(a.reply_to).push(a); }
  const out = [];
  for (const a of all) {
    if (a.reply_to && ids.has(a.reply_to)) continue;
    out.push(a);
    for (const r of replies.get(a.id) || []) out.push(r);
  }
  return out;
}
function renderList() {
  list.empty();
  for (const a of displayOrder()) {
    const el = list.createEl('div', { cls: 'lba-annot-item' + (a.to_fable ? ' is-fable' : '') + (a.reply_to ? ' is-reply' : '') });
    const who = a.author || (a.to_fable ? '' : nickname());
    const ts = el.createEl('span', { cls: 'lba-ts', text: (who ? who + ' · ' : '') + fmtTs(a.ts) });
    if (a.to_fable) ts.createEl('span', { cls: 'lba-fable-tag', text: mention() ? '给 ' + mention() : '留言' });
    if (a.edited) ts.createEl('span', { cls: 'lba-edited', text: '· 已编辑' });
    // 1031：带视频时间的（= 用户的弹幕）前面一个时间标，点了跳到那一秒接着播
    if (typeof a.video_t === 'number' && Number.isFinite(a.video_t) && a.video_t >= 0) {
      const t = a.video_t;
      const vt = el.createEl('span', { cls: 'lba-vt', text: '▶ ' + fmtVt(t), attr: { role: 'button', tabindex: '0', 'aria-label': '跳到视频 ' + fmtVt(t) } });
      vt.onclick = (ev) => { if (ev && ev.stopPropagation) ev.stopPropagation(); seekTo(t); };
      vt.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); seekTo(t); } };
    }
    const textSpan = el.createEl('span', { cls: 'lba-annot-text' });
    textSpan.setText(a.text || '');
    const ctl = el.createEl('span', { cls: 'lba-ctl' });
    // N-M1：按下 ✎✕ 时不让输入框 / 编辑框失焦——不然先触发 blur 提交、列表重画，这一下就点空了
    ctl.onpointerdown = (e) => { if (e && e.preventDefault) e.preventDefault(); };
    ctl.onmousedown = ctl.onpointerdown;
    const edit = ctl.createEl('span', { cls: 'lba-edit', text: '✎' });

    const key = akey(a);
    el.__lbaKey = key;
    if (el.dataset) el.dataset.key = key;
    edit.onclick = async (ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      if (openEditor && openEditor.key === key) return;
      await flushEditor();
      const row = rowOf(key);
      if (row) startEdit(row, row.querySelector('.lba-annot-text'), key);
    };
    const del = ctl.createEl('span', { cls: 'lba-del', text: '✕' });

    // 按批注的 key 删（不认渲染时的下标 / 对象身份：合并保存后内存里换成了新对象）
    del.onclick = async (ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      if (openEditor && openEditor.key !== key) await flushEditor();
      const prev = snapshot();
      const idx = data.annotations.findIndex(x => akey(x) === key);
      if (idx < 0) { renderList(); return; }
      const item = JSON.parse(JSON.stringify(data.annotations[idx]));
      data.annotations.splice(idx, 1);
      // 删成功才出撤销行；失败把这条放回去
      try { await persist(); } catch (err) { restore(prev); renderList(); failNotice(err); return; }
      undo = { item, index: idx, until: Date.now() + UNDO_MS };
      openEditor = null;
      renderList();
    };
  }
  renderUndo();
  setPlaceholder();
}

// 自动保存草稿（防丢）：停手 500ms 落一次 draft，不新增条目
let draftTimer;
ta.oninput = () => {
  fitHeight(ta);
  // 1031：开始写这一条的那一刻记下播放位置；删空了就不算
  if (isBili) { if (!ta.value.trim()) vtStamp = null; else if (vtStamp == null) vtStamp = videoNow(); paintVt(); }
  clearTimeout(draftTimer);
  saving();
  draftTimer = setTimeout(async () => {
    data.draft = ta.value;
    try { await persist(); saved(); } catch (err) { flash('没存上：' + (err.message || err)); }
  }, 350);
};
// 只存草稿（不落条目）：批注框被后台摘下 / 挪走时用
async function saveDraftNow() {
  clearTimeout(draftTimer);
  if (locked || ta.disabled || ta.value === data.draft) return;
  data.draft = ta.value;
  try { await persist(); saved(); } catch (err) { flash('没存上：' + (err.message || err)); }
}
// 落成一条批注：失焦或 Ctrl/Cmd+Enter；空白就只清草稿
async function commit() {
  clearTimeout(draftTimer);
  if (locked) return;  // 文件读坏了：字留在输入框里，不清、不存
  const text = ta.value.trim();
  if (!text) { if (data.draft) { data.draft = ''; try { await persist(); } catch (err) { flash('草稿没清掉：' + (err.message || err)); } } return; }
  const to_fable = isMention(text);
  const prev = snapshot();
  const entry = { id: newId(), ts: new Date().toISOString(), text, to_fable, author: to_fable ? '' : nickname() };
  if (isBili) { const vt = vtStamp != null ? vtStamp : videoNow(); if (vt != null) entry.video_t = vt; }   // 1031：= 用户的弹幕
  data.annotations.push(entry);
  data.draft = '';
  // 失败把刚 push 的那条撤回（不然再提交一次会多出一条重复批注），字留在输入框里
  try { await persist(); } catch (err) { restore(prev); failNotice(err); return; }
  vtStamp = null; paintVt();
  ta.value = '';
  fitHeight(ta);
  if (!list.querySelector('.lba-edit-input')) renderList();   // N-M1：正在编辑某条时不重画（persist 里同样的保护）
  flash('已保存');
}
// 失焦即定稿（作者 1008 定，N3 不改）——但只认「用户离开输入框」。主审裁决 3：Dataview 重跑 / Obsidian 重画这一段 / 框被挪进左栏时，
// Chromium 在摘下（挪走）有焦点的元素之前同步发 blur（那一刻元素还连着）。等这一轮同步代码跑完（微任务）再看：
// 框已不在文档里、或换了父节点 = 后台动的，不定稿，只存草稿；框还在文档里、焦点掉到了 body 就把焦点和光标还回去。
let blurSeq = 0;
ta.onblur = () => {
  const seq = ++blurSeq;
  const parent = box.parentNode;
  const sel = [ta.selectionStart, ta.selectionEnd];
  let moved = false;
  return Promise.resolve()
    .then(() => { moved = ta.isConnected === false || box.parentNode !== parent; })
    .then(() => new Promise(r => setTimeout(r, 0)))
    .then(() => {
      if (seq !== blurSeq) return undefined;
      if (!moved) return commit();
      const active = hasDoc ? document.activeElement : null;
      if (ta.isConnected !== false && !ta.disabled && (!active || active === document.body)) {
        try { ta.focus(); if (typeof sel[0] === 'number') ta.setSelectionRange(sel[0], sel[1]); } catch {}
      }
      return saveDraftNow();
    });
};
// 1031：框里有光标时「弹幕时间」后面的时间跟着视频走（每半秒刷一次）；离开就停
ta.onfocus = () => {
  if (!isBili) return;
  paintVt(); clearInterval(vtTimer);
  vtTimer = setInterval(() => { if (ta.isConnected === false || !hasDoc || document.activeElement !== ta) { clearInterval(vtTimer); vtTimer = null; paintVt(); return; } paintVt(); }, 500);
};
ta.onkeydown = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); commit(); } };

// ★：N13 点下就变（乐观更新，失败回滚），提示只说一次；N16 手机上 / 插件没开时灰掉并说明（同一篇只提示一次）
const provider = () => app.plugins && app.plugins.plugins && app.plugins.plugins['link-brain-actions'];
const mobile = !!(app.isMobile || (hasDoc && document.body && document.body.classList && document.body.classList.contains('is-mobile')));
let starBusy = false, starTold = false, starHintTimer = null;
function starOffText() {
  if (mobile) return '手机上只能看，收藏请在电脑上点';
  if (typeof provider()?.starNote !== 'function') return '收藏要先启用 Link Brain Actions 插件（设置 → 第三方插件）';
  return '';
}
function renderStar() {
  star.classList.toggle('is-on', !!data.starred);
  const off = starOffText();
  star.classList.toggle('is-disabled', !!off);
  if (typeof star.setAttribute === 'function') star.setAttribute('title', off);
  if (!starBusy && !starHintTimer) starHint.setText('');   // 1031 作者：正文页不常写「已收藏」（星本身是亮的）；正在收藏 / 没收藏上这类过程字照旧
}
// 1113：按下 ★ 时不让批注输入框失焦——不然 ta.onblur 先把写到一半的草稿定稿提交了
star.onpointerdown = (e) => { if (e && e.preventDefault) e.preventDefault(); };
star.onmousedown = star.onpointerdown;
star.onclick = async () => {
  if (starBusy) return;
  const off = starOffText();
  if (off) { if (!starTold) { starTold = true; notify(off); } return; }
  const next = !data.starred;
  starBusy = true;
  star.classList.add('is-busy');
  if (next) { star.classList.remove('is-pop'); void star.offsetWidth; star.classList.add('is-pop'); setTimeout(() => star.classList.remove('is-pop'), 600); }
  clearTimeout(starHintTimer); starHintTimer = null;
  data.starred = next;
  renderStar();
  starHint.setText(next ? '正在收藏…' : '正在取消…');
  try {
    const r = await provider().starNote(itemId, next);
    data.starred = (r && typeof r.starred === 'boolean') ? r.starred : next;
    starBusy = false;
    renderStar();
    notify(data.starred ? '已收藏' : '已取消收藏');
  } catch (e) {
    data.starred = !next;
    starBusy = false;
    renderStar();
    notify((e && e.message) || String(e));   // starNote 报错自带「收藏失败：」前缀，这里不再加
    starHint.setText('没收藏上');
    starHintTimer = setTimeout(() => { starHintTimer = null; renderStar(); }, 6000);
  } finally {
    starBusy = false;
    star.classList.remove('is-busy');
  }
};

await load();
LB?.t('read');
renderStar();
renderList();
repaintMarks();
paintVt();
emitAnnots();
ta.value = data.draft || '';
fitHeight(ta);
LB?.t('render');
// 登记这一版：notes.json 没变就留着这个框；变了只重读重画（正在编辑某条、正在输入框里打字时不动那部分）
// 登记的是 host（框挪进左栏后 host 空着也没关系）；reuseDom 只把 host 挂回 container 后面，不碰左栏里的框
LB?.keep(mount === root ? box : mount, { versionOf: { abs: notePath }, version: await LB.data.version({ abs: notePath }), update: async () => {
  await load();
  renderStar();
  if (!list.querySelector('.lba-edit-input')) renderList();
  repaintMarks();
  emitAnnots();
  const typing = typeof document !== 'undefined' && document.activeElement === ta;
  if (!typing && !ta.disabled) { ta.value = data.draft || ''; fitHeight(ta); }
} });
if (LB?.container?.__lbView) LB.container.__lbView.box = box;
// 1202：把当前打开的批注块 notes.json 登记进插件状态轮询，关闭 / 卸载时由 LB.onUnload 自动注销
// 仅在外部写盘且本端没有正在提交/写盘时才原地刷新，避免与本端 persist 竞态冲掉刚提交的新条
let extReloadTimer = null;
LB?.onUnload?.(() => clearTimeout(extReloadTimer));
LB?.onDataChanged?.(notePath, () => {
  if (persisting > 0) return;
  clearTimeout(extReloadTimer);
  extReloadTimer = setTimeout(async () => {
    if (persisting > 0) return;
    const v = LB.container?.__lbView;
    if (!v || typeof v.update !== 'function') return;
    const cur = await LB.data.version({ abs: notePath });
    if (persisting > 0 || (cur && cur === v.version)) return;
    await v.update(cur);
    if (cur) v.version = cur;
  }, 80);
}, { watch: true });
LB?.t('total');

if(app.workspace.on){const ref=app.workspace.on('link-brain:star',(id,on)=>{if(id===itemId&&!starBusy){data.starred=on;renderStar();}});dv.component.registerEvent(ref);}
