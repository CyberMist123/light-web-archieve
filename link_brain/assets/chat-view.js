// chat-view.js — 收藏搜索页的极简版（Owner 2026-09-17）。
// 无框线、居中、像聊天：搜收藏 + 问 AI 一体；会话持久化（跳走再回来不丢，直到点「清空」）；
// 「存档」栏可存可删——既存 AI 报告，也存 Owner 自己写的判断。配色全走 Obsidian 主题变量。
// 依赖：本文件前面已内联 lb-page-lib.js（共享前导，CONVENTIONS §5）和 catalog-search.js（score/normalize）；provider = link-brain-actions 插件。
// 第 2 批：Dataview 每 2.5 秒重跑本页时，版本没变就把上一次的整页 DOM 挂回（正在生成的回答、输入框、滚动都在）。
// 批次 D · L2：
//   - 页面挂在 LB.mountHost 的 host 上（dv.container 的兄弟）：Dataview 重跑只清容器，输入框不失焦、输入法组字不断（§5.9）；
//   - 对话区按轮缓存 DOM（views，key = 轮次 id）：保留 / × / 加入来源只原地重建那一轮的来源块，不重渲正文、不收起展开的列表（A1）；
//   - 正在生成的回答、排队的问题放在插件对象上（chatInFlight / chatQueue，§5.3）：换页再回来接着看出字，追问进排队（A2）；
//   - 会话文件只经插件级写链 chatSaveChain 串行写；答完先读回磁盘、把回答插到自己那条问题后面（不整份覆盖）；
//   - 流式输出按行排版（A4）、失败按原因给「重试 / 改一下再问」（A5）、没配问答 AI 照样列出相关收藏（A6）、手机 / 插件没启用只读（A11）、
//     目录（F5）、键盘（A16）等，见各段注释。
const LB = lbPageLib(dv, app, 'chat');
if (await LB.reuseDom()) return;
// 1026（她：问这篇点了落在「已保存」、来源没带上；回来后够不着、往上拉不动）：切走时整页暂存（park），回来挂到**新的** dv.container 后面——
// 原先 root / pane / 外层滚动区是第一次运行时的常量，挂回后还指着旧容器（已摘下）：takePending 当页面不在直接返回，
// fitPane 当页面不在把监听全摘了（输入框和对话区高度不再跟着窗口算），右栏也找不到所属标签页。现在挂回时 rebindRoot() 换成新的。
let root = dv.container;
// 这个仓可能被挂进别的库的子目录；数据里的路径都相对 lwa 仓根，统一过 lbPath 补挂载前缀。
const lbPath = LB.path;
let pane = root.closest('.markdown-preview-view, .markdown-source-view');
if (pane) pane.classList.add('lb-chatpage');
const provider = LB.provider;
// A11：手机上（插件是桌面专用）或插件没启用 → 只读：排版照常、跳转可用、绝不写盘
const readOnly = !provider() || !!LB.mobile;
const SESSION_PATH = LB.arcPath('chat-session.json');
const ARCHIVE_PATH = LB.arcPath('chat-archive.json');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const pageId = uid();
// 轮次稳定 id（A1）：旧会话没有 id 的这里补上，第一次写盘时带进文件
const ensureIds = turns => { for (const t of turns || []) if (t && (typeof t.id !== 'string' || !t.id)) t.id = uid(); return turns; };
// 磁盘读回的轮次并进内存：同 id 的轮次保留内存里的对象、原地换成磁盘字段（编辑框 / 视图闭包拿着的对象不失效），新的直接用磁盘对象
const adoptTurns = (mem, disk) => {
  const byId = new Map((mem || []).filter(t => t && t.id).map(t => [t.id, t]));
  return ensureIds(disk).map(d => {
    const m = d && byId.get(d.id); if (!m || m === d) return d;
    for (const k of Object.keys(m)) if (!(k in d)) delete m[k];
    return Object.assign(m, d);
  });
};

let data = {};
// 1019：事件订阅随页面暂存 / 拆（切走暂存时不被组件卸载强行摘掉）
function lbEvent(ref) { LB.onUnload(() => { try { app.workspace.offref(ref); } catch {} }); return ref; }
try { data = await LB.data.load(); } catch {}
// 1025 开源前 P0：格式号对不上就不读 items（形状可能变了），页面照常起来，篇数那行说该做什么（paintSub）
const itemsOf = d => (LB.schemaBlocks(d) ? [] : (d.items || []));
let items = itemsOf(data);

let session = { turns: [], draft: '' };
let archive = { entries: [] };
try { session = JSON.parse(await app.vault.adapter.read(SESSION_PATH)); } catch {}
try { archive = JSON.parse(await app.vault.adapter.read(ARCHIVE_PATH)); } catch {}
session.turns = ensureIds(Array.isArray(session.turns) ? session.turns : []);
session.draft = typeof session.draft === 'string' ? session.draft : '';
// R2 会话状态（10-04）：排除 / 保留（pin）是整个会话的，跨轮生效——追问、重答都读这同一份；旧会话没这两个字段 = 空
const idList = v => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && x))] : [];
session.excluded = idList(session.excluded);
session.pinned = idList(session.pinned);
// 1015 她定：默认每问重新搜（'search'）；她点「改为在当前来源追问」才 'sources'（这一段对话里记住，followPicked 标明是她点的）。
// 页面偏好（_archive/chat-prefs.json，跨对话）：follow = 新对话的默认（缺省 'search'）；keepThread = 新问题接着这段问（缺省 false = 每问开新对话，上一段已自动进历史）
const PREFS_PATH = LB.arcPath('chat-prefs.json');
let prefs = { follow: 'search', keepThread: false, report: false };
try { const raw = JSON.parse(await app.vault.adapter.read(PREFS_PATH)); prefs = { follow: raw.follow === 'sources' ? 'sources' : 'search', keepThread: !!raw.keepThread, report: !!raw.report, zoom: Number(raw.zoom) || 1 }; } catch {}
// 读进来的会话（文件 / 历史 / 别页写的）统一过它：她没点过开关的一律按偏好默认
const followOf = o => (o && o.followPicked && (o.follow === 'search' || o.follow === 'sources') ? o.follow : prefs.follow);
session.follow = followOf(session);
session.followPicked = !!session.followPicked;
archive.entries = Array.isArray(archive.entries) ? archive.entries : [];
// 10-04 ⑤ 历史：每段对话一个 id；所有问答默认自动存进历史（_archive/chat-history/<id>.json + index.json），「清空」只是开始新的一段。
// 隐私模式（session.private）是个开关：开着时这段对话照样留在当前页（chat-session.json，换页回来还在），但不进历史；清空即没。
session.id = typeof session.id === 'string' && session.id ? session.id : uid();
session.startedAt = session.startedAt || session.turns.find(t => t.askedAt)?.askedAt || new Date().toISOString();
session.private = !!session.private;
const HISTORY_DIR = LB.arcPath('chat-history');
const HISTORY_INDEX = HISTORY_DIR + '/index.json';
const historyFile = id => `${HISTORY_DIR}/${String(id).replace(/[^\w-]/g, '')}.json`;
const histOf = h => (h && Array.isArray(h.conversations) ? { conversations: h.conversations.filter(c => c && typeof c.id === 'string') } : null);
let hist = { conversations: [] };
try { hist = histOf(JSON.parse(await app.vault.adapter.read(HISTORY_INDEX))) || hist; } catch {}

// 草稿（正在打的字）只存 sessionStorage（§5.3）
const pageState = LB.state.load();
const saveDraft = v => LB.state.patch({ draft: v });
let lane = 'chat', busy = false;
// 第 3 批（CONVENTIONS §1.5）：写盘失败一律抛给调用方；M3：不再退回浏览器原生 alert
const notice = (msg, ms = 8000) => { try { new Notice(msg, ms); } catch { try { console.warn('[lb] chat', msg); } catch {} } };
const NOT_SAVED = '没保存上，内容还在，可重试：';
const BUSY_TEXT = '正在回答，答完再切换';
const errText = e => (e && e.message) || String(e || '未知原因');
// 所有写盘的唯一出口：只读（手机 / 插件没启用）一律不写——不产生同步冲突，也不会把失败写回电脑（A11）
const writeJson = (file, obj, pretty) => readOnly ? Promise.resolve() : app.vault.adapter.write(file, pretty ? JSON.stringify(obj, null, 2) : JSON.stringify(obj));
const sessionSnapshot = () => JSON.parse(JSON.stringify({ id: session.id, startedAt: session.startedAt, turns: session.turns, excluded: session.excluded, pinned: session.pinned, follow: session.follow, followPicked: session.followPicked, private: session.private }));
const firstQuestion = turns => (turns.find(t => t.role === 'user')?.content || '').trim();
const ensureHistoryDir = async () => { if (readOnly) return; try { if (!(await app.vault.adapter.exists?.(HISTORY_DIR))) await app.vault.adapter.mkdir?.(HISTORY_DIR); } catch {} };
// 插件级写链（§5.3 chatSaveChain）：几个问收藏页（含换页前那一页还在等回答的旧闭包）写会话 / 历史一律排队，不交叉覆盖
let localChain = Promise.resolve();
function enqueueWrite(fn) {
  const p = provider();
  const prev = (p && p.chatSaveChain) || localChain;
  const next = Promise.resolve(prev).catch(() => {}).then(fn);
  const tail = next.catch(() => {});
  if (p) p.chatSaveChain = tail; else localChain = tail;
  return next;
}
const announce = () => { try { app.workspace.trigger?.('link-brain:chat-session', pageId); } catch {} };
// 当前这段写进历史：对话文件 + 目录（目录写前先重读、按 id 合并，别的页刚写的那段不被冲掉）
async function saveToHistory(current) {
  if (readOnly || current.private || !current.turns.length) return;
  await ensureHistoryDir();
  await writeJson(historyFile(current.id), current);
  let base = hist;
  try { base = histOf(JSON.parse(await app.vault.adapter.read(HISTORY_INDEX))) || hist; } catch {}
  const entry = { id: current.id, startedAt: current.startedAt, updatedAt: new Date().toISOString(), title: firstQuestion(current.turns).slice(0, 120), turns: current.turns.filter(t => t.role === 'user').length };
  const next = { conversations: [entry, ...base.conversations.filter(c => c.id !== current.id)] };
  await writeJson(HISTORY_INDEX, next);
  hist = next;
}
async function dropFromHistory(ids) {
  const gone = new Set(ids);
  const next = { conversations: hist.conversations.filter(c => !gone.has(c.id)) };
  await writeJson(HISTORY_INDEX, next);
  hist = next;
  for (const id of gone) { try { if (!readOnly) await app.vault.adapter.remove?.(historyFile(id)); } catch {} }
}
const saveSession = async () => {
  const current = sessionSnapshot();
  await writeJson(SESSION_PATH, current);
  await saveToHistory(current);
};
// 经写链写一次会话，成功后广播（别的问收藏页据此重读）；抛错给调用方
const persist = () => enqueueWrite(saveSession).then(() => { if (!readOnly) announce(); });
const saveArchive = () => writeJson(ARCHIVE_PATH, archive, true);
const savePrefs = () => writeJson(PREFS_PATH, prefs, true);
// 对话轮次：内存里已经显示了，写不进文件只影响「重开页面还在不在」——如实说一句，不打断作答
const keepSession = () => persist().catch(e => { notice('对话没写进文件，重开这一页会丢：' + errText(e)); });
// 「已保存」栏的改动：快照 → 改 → 写盘；失败回滚快照、提示（§1.5 统一写法）
async function archiveChange(mutate) {
  const prev = JSON.stringify(archive.entries);
  mutate();
  try { await saveArchive(); return true; }
  catch (e) { archive.entries = JSON.parse(prev); notice(NOT_SAVED + errText(e)); return false; }
}
// 来源阅读（第 2 批）：引用编号、来源标题会打开来源，一律放进右侧同一个来源窗格（复用）。
// A12：「我保存的」来源在原地展开，不切整页；A11：没插件时走 openLinkText
// 1021 她：点引用要跳到正文那一处——seg（模型写的 [来源N 段k]）直接指定证据段；没段号就按点击那句的上下文挑最像的一段。
// 挑好的排第一，插件 openArchiveSource 只跳第一段（不出工具条、只滚原帖自己的滚动区）
// 1026 她：点引用时灵时不灵。规则（NotebookLM 式：悬停看证据，点了去原帖那一处；对不上就只开原帖，不乱跳）：
// · 写了段号 [来源N 段k]：只认段 k。段号不存在 → 不定位；同号多段（拆图前的旧回答）用上下文消歧，消不了就不定位——
//   指定了图3 绝不改跳图1。
// · 写了图号 [来源N 图M]（第二轮：模型常这么写），或引用前那句里只提到一个「图M」（来源导读「必看：图1」）：跳第 M 张图；
//   证据里有这张图的识别文字就用它，没有也照样按图号去轮播里找。
// · 没段号：只有一段证据就用它；多段时上下文和某一段明显最像（≥ CITE_MIN_SCORE 且不并列）才用，否则不定位（不再默认封面）。
// 悬停卡片和点击共用这一份结果。target = {seg, img}（旧调用传段号 / 段号数组也认）。返回 {parts, why}：parts 空时 why 是不定位的原因。
const CITE_MIN_SCORE = 2;
function rankExcerpts(src, target, context) {
  const all = (src?.excerpts || []).filter(p => p && p.text);
  const t = target && typeof target === 'object' && !Array.isArray(target) ? target : { seg: target };
  if (t.part) return { parts: [t.part], why: '' };   // 来源导读里写明的位置（评论 cN / 附件第 N 页 / 正文「…」那段），直接去那里
  const want = [...new Set([].concat(t.seg || []).map(Number).filter(Boolean))];
  const normalized = String(context || '').replace(/\s/g, '').toLowerCase();
  const score = p => { const text = String(p.text).replace(/\s/g, '').toLowerCase(); let n = 0; for (let i = 0; i < normalized.length - 3; i++) if (text.includes(normalized.slice(i, i + 4))) n++; return n; };
  const clear = list => { const s = list.map(p => ({ p, s: score(p) })).sort((a, b) => b.s - a.s); return s[0] && s[0].s >= CITE_MIN_SCORE && (!s[1] || s[0].s > s[1].s) ? s[0].p : null; };
  // 图号：明写的优先；没写段号也没写图号时，看引用前那句是不是只点了一张图（「看图」占位不算）
  let img = Number(t.img) || 0;
  if (!img && !want.length) { const named = [...new Set([...String(context || '').replace(/看图[：:][^\]]*\]/g, '').matchAll(/(?<![评论c\d])图\s*(\d+)/g)].map(m => Number(m[1])))]; if (named.length === 1) img = named[0]; }
  if (img) {
    const label = '图' + img;
    const hit = all.filter(p => (p.images || []).includes(label));
    const one = hit.find(p => !want.length || want.includes(Number(p.seg))) || hit[0];
    return { parts: [one || { field: 'ocr', images: [label], assets: [], imageNo: img, text: '' }], why: '' };
  }
  if (want.length) {
    const parts = []; let why = 'seg-missing';
    for (const k of want) {
      const same = all.filter(p => Number(p.seg) === k);
      if (!same.length) continue;
      const one = same.length === 1 ? same[0] : clear(same);
      if (one) parts.push(one); else why = 'seg-ambiguous';
    }
    return { parts, why: parts.length ? '' : why };
  }
  if (all.length === 1) return { parts: all, why: '' };
  const one = clear(all);
  return { parts: one ? [one] : [], why: one ? '' : all.length ? 'no-match' : 'no-evidence' };
}
// 右栏阅读格（复用的那一个）；没有 = null
function readerLeaf() { try { return provider()?.archiveLeaves?.(root)?.reader || null; } catch { return null; } }
// 1026：连点 A→B→A 以最后一次为准——每次点击一个递增请求号，打开串行（同一个右栏），轮到时已被后一次取代就不打开；
// 等待 / 定位 / 提示 / 日志都带着请求号，过期的一律不碰界面。
let openGen = 0, openChain = Promise.resolve();
function openNote(source, compare = false, context = '', fromCite = null, seg = null) {
  const src = typeof source === 'string' ? { note: source } : source;
  if (src?.source_kind === 'saved') { openSavedInline(src, fromCite); return; }
  if (!src?.note) return;
  userAt = 0; dragging = false;   // 点来源这一下不是在滚（之前滚到一半的不算）
  const p = provider();
  if (!p || typeof p.openArchiveSource !== 'function') {
    try { return Promise.resolve(LB.openNote(src.note)).catch(e => notice('打不开来源：' + errText(e))); }
    catch (e) { notice('打不开来源：' + errText(e)); return; }
  }
  // 来源标题 / 卡片 / 导读只打开帖子；回答里的具体引用才定位
  const ranked = fromCite ? rankExcerpts(src, seg, context) : null;
  const gen = ++openGen;
  let before = null;
  // 1026 她：右栏要能「回到报告」、翻「上一条 / 下一条证据」——记下这次从哪儿点进来的（引用胶囊 / 来源行）和左栏当时的位置
  const origin = (fromCite && fromCite.nodeType === 1 ? fromCite : null) || takeOrigin();
  evNav = { gen, src, seg, context, btn: fromCite && fromCite.classList?.contains('lbchat-cite') ? fromCite : null, origin, originKey: origin ? originKeyOf(origin) : null, cite: !!fromCite, top: bodyEl.scrollTop, stick, ok: null, why: '', part: ranked?.parts?.[0] || null };
  // 1022 她：真机点引用没跳——插件没重载还是旧 main.js（关开插件也不保险）。改成页面自己定位：页面脚本每次重开都是新的，
  // 插件只负责把笔记开到右栏（证据传空，免得新插件也跳一次）。定位结果写 _archive/locate-last.json（排障用，fail-open）
  const run = openChain.then(async () => {
    if (gen !== openGen) return false;
    before = readerSnapshot(readerLeaf());   // 打开前右栏里看得见的旧内容：之后出现的才算这次画的
    await p.openArchiveSource(src.note, root, compare, []);
    showReaderTab(p);
    return true;
  });
  openChain = run.catch(() => {});
  return run.then(ok => {
    if (!ok || gen !== openGen) return null;
    paintSourceBar(); settle(); watchReaderVideos(src.note);
    if (!ranked) { paintEvBar(gen); return null; }
    return locateInReader(src, ranked, gen, before, context).then(ok => { paintEvBar(gen); return ok; });
  }).catch(e => { if (gen === openGen) notice('打不开来源：' + errText(e)); });
}
// ── 1022 点引用 → 右栏原帖那一处（页面侧实现；和插件 locateOnePassage 同一套规则）──
// 先按锚点直达（render 1021 起：<p data-p=段序号> / <article data-cid=楼号>；证据段带 paras / comment_labels / assets），
// 锚点对不上原文（旧渲染）再逐字找；图片按文件名切轮播。只滚原帖自己的滚动区（boardScrollWithin），原句包临时 span 亮 6 秒。
function passageCompact(s) { return String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase(); }
// 1022 她：locate-last 里 comments 是楼数的两倍——Obsidian 把隐藏的编辑视图和阅读视图都留在 DOM 里，querySelector 先拿到隐藏那份，
// 滚不到也看不见。只认没被 display:none 祖先藏起来的元素（折叠的 <details> 里的照常算，开 details 后能看见）
function passageHidden(el, box) { for (let u = el; u && u !== box.parentElement; u = u.parentElement) { if (u.nodeType === 1 && getComputedStyle(u).display === 'none') return true; } return false; }
// 1026 第二轮：一段证据常盖住原帖好几段（作者开场那句 + 下面的网站清单），几段都「对得上」时原先拿第一段——
// 现在按「引用前那一句」（context）挑重合最多的那段；没有 context 或都不重合时照旧拿第一个。
function bestByContext(els, context) {
  const c = passageCompact(context);
  if (els.length < 2 || c.length < 4) return els[0] || null;
  const score = el => { const t = passageCompact(el.textContent); let n = 0; for (let i = 0; i + 4 <= c.length; i++) if (t.includes(c.slice(i, i + 4))) n++; return n; };
  let best = els[0], bs = score(best);
  for (const el of els.slice(1)) { const s = score(el); if (s > bs) { best = el; bs = s; } }
  return best;
}
function passageTargetIn(box, part, context = '') {
  const quote = passageCompact(part.text);
  const shown = els => [...els].filter(el => !passageHidden(el, box));
  const run = (a, b, w) => { for (let i = 0; i + w <= a.length; i++) if (b.includes(a.slice(i, i + w))) return true; return false; };
  const verify = el => { const text = passageCompact(el.textContent); if (!quote || !text) return false; if (quote.length < 24) return quote.length >= 6 && (text.includes(quote) || quote.includes(text)); if (text.length < 12) return quote.includes(text); return quote.includes(text) || run(text, quote, 24) || run(quote, text, 24); };
  if (part.field === 'ocr' || part.field === 'comment_ocr') {
    const assets = (part.assets || []).map(x => String(x).replace(/\\/g, '/')); const names = assets.map(a => a.split('/').pop());
    // 1022 她：视频帖封面的识别文字——封面图那张 slide 在视频帖里是 display:none（CSS 563），要落到 <video poster=封面> 上；同名多处时挑看得见的
    const norm = u => { let x = String(u || ''); try { x = decodeURIComponent(x); } catch {} return x.replace(/\\/g, '/').split('?')[0]; };
    const urls = m => [m.getAttribute('src'), m.getAttribute('poster')].filter(Boolean).map(norm);
    const media = shown(box.querySelectorAll('.lb-slide img, .lb-slide video[poster], img.lb-comment-image'));
    // 1026：先认完整相对路径（raw/v0001/assets/x.webp）；只有这篇里同名的只有一个文件时才退回按文件名认，同名多个就不猜
    let all = media.filter(m => urls(m).some(u => assets.some(a => u === a || u.endsWith('/' + a)))), how = 'asset';
    if (!all.length) {
      const hit = m => urls(m).find(u => names.includes(u.split('/').pop()));
      const byName = media.filter(hit);
      if (new Set(byName.map(hit)).size > 1) return { el: null, how: 'asset-ambiguous' };
      all = byName; how = 'asset-name';
    }
    // 只知道图号（[来源N 图M] / 「必看：图M」，证据里没有这张图的识别文字）：按文件名 image-00M.* 认，认不出按轮播第 M 张
    if (!all.length && part.imageNo) {
      const n = Number(part.imageNo), re = new RegExp('(^|/)image-0*' + n + '\\.[a-z0-9]+$', 'i');
      all = media.filter(m => urls(m).some(u => re.test(u))); how = 'image-no';
      if (!all.length) { const slides = shown(box.querySelectorAll('.lb-carousel .lb-slide')); const m = slides[n - 1]?.querySelector('img, video'); if (m) { all = [m]; how = 'image-nth'; } }
    }
    const visible = all.find(m => m.getClientRects().length > 0);
    return { el: visible || all[0] || null, how: visible ? how : all[0] ? how + '-hidden' : 'none' };
  }
  const anchors = [];
  if (part.field === 'comments') { for (const l of part.comment_labels || []) for (const el of shown(box.querySelectorAll(`article.lb-comment[data-cid="${String(l).replace(/[^\w.]/g, '')}"] .lb-comment-text`))) anchors.push(el); }
  else if (['body', 'transcript', 'screen'].includes(part.field)) {
    const scope = part.field === 'body' ? '.lb-body' : '.lb-transcript .lb-body';
    for (const i of part.paras || []) for (const el of shown(box.querySelectorAll(`${scope} p[data-p="${Number(i)}"]`))) { if (part.field === 'body' && el.closest('.lb-transcript')) continue; anchors.push(el); }
  }
  const okAll = anchors.filter(verify); if (okAll.length) return { el: bestByContext(okAll, context), how: 'anchor', anchors: anchors.length };
  if (anchors.length && !quote) return { el: anchors[0], how: 'anchor-noquote', anchors: anchors.length };
  const selectors = { body: '.lb-body p', comments: '.lb-comment-text', transcript: '.lb-transcript .lb-body p', screen: '.lb-transcript .lb-body p' };
  if (!selectors[part.field]) return { el: null, how: 'nofield', anchors: anchors.length };
  const el = bestByContext(shown(box.querySelectorAll(selectors[part.field])).filter(el => !(part.field === 'body' && el.closest('.lb-transcript'))).filter(verify), context);
  return { el, how: el ? 'text' : 'none', anchors: anchors.length };
}
// 1026：先按「引用前那一句」挑这段里最像的一句，挑不出再按证据原文
function markScore(el, text) { const q = passageCompact(text), t = passageCompact(el.textContent); let n = 0; for (let i = 0; i + 6 <= q.length; i++) if (t.includes(q.slice(i, i + 6))) n++; return n; }
function markPassageIn(el, quote, context = '') {
  const q = passageCompact(passageCompact(context).length >= 6 && markScore(el, context) ? context : quote); const nodes = []; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let all = '';
  while (tw.nextNode()) { nodes.push([tw.currentNode, all.length]); all += tw.currentNode.nodeValue; }
  const score = s => { const c = passageCompact(s); let n = 0; for (let i = 0; i + 6 <= c.length; i++) if (q.includes(c.slice(i, i + 6))) n++; return n; };
  let best = null;
  for (const seg of all.matchAll(/[^。！？!?；;\n]+[。！？!?；;]?/g)) { if (!passageCompact(seg[0])) continue; const s = score(seg[0]); if (s > 0 && (!best || s > best.s)) best = { s, a: seg.index, b: seg.index + seg[0].length }; }
  const flash = () => { el.classList.add('lb-evidence-hit'); setTimeout(() => el.classList.remove('lb-evidence-hit'), 6000); return el; };
  if (!best || passageCompact(all).length < 40) return flash();
  const marks = [];
  for (const [node, off] of nodes) { const a = Math.max(best.a, off), b = Math.min(best.b, off + node.nodeValue.length); if (a >= b) continue; const r = document.createRange(); r.setStart(node, a - off); r.setEnd(node, b - off); const mk = document.createElement('span'); mk.className = 'lb-evidence-hit lb-locate-mark'; try { r.surroundContents(mk); marks.push(mk); } catch {} }
  if (!marks.length) return flash();
  setTimeout(() => { for (const mk of marks) { const p = mk.parentNode; if (!p) continue; while (mk.firstChild) p.insertBefore(mk.firstChild, mk); p.removeChild(mk); p.normalize?.(); } }, 6000);
  return marks[0];
}
// 1026：右栏阅读格是复用的，换帖时上一篇的 .lb-note 还在——原先等「有 .lb-note」立刻成立（日志 waitMs 0），在上一篇里找、报没找到，
// 再点一次才好。现在「这篇就绪」= 右栏打开的文件就是这篇 + 看得见的 .lb-note / .lb-body 是这次打开后才画出来的（不在打开前的快照里；
// 同一篇再点一次不会重画，快照里就是它本身也算）+ 有 data-lb-item 时必须是这条来源（旧渲染没这个属性就靠前两条）。
function readerNotes(box) { return [...box.querySelectorAll('.lb-note, .lb-body')].filter(el => !passageHidden(el, box)); }
function readerSnapshot(leaf) {
  const box = leaf?.view?.containerEl;
  return { file: leaf?.view?.file?.path || '', els: new Set(box ? readerNotes(box) : []) };
}
function readerShowing(box, leaf, src, before) {
  const want = lbPath(src.note), file = leaf?.view?.file?.path;
  if (file && file !== want) return false;
  const notes = readerNotes(box);
  if (!notes.length) return false;
  const fresh = !before || before.file === want ? notes : notes.filter(el => !before.els.has(el));
  if (!fresh.length) return false;
  const ids = fresh.map(el => el.getAttribute?.('data-lb-item')).filter(Boolean);
  return !src?.id || !ids.length || ids.includes(String(src.id));
}
// 1026 她（第二轮）：提示用大白话，不讲内部原因；这句对不上原文（多半是模型自己的概括）就不提示，原帖照样打开。
const LOCATE_WHY = {
  'no-reader': '右栏没打开原帖',
  'not-rendered': '原帖还没显示出来，稍后再点一次',
  'not-found': '见原帖',
  'attachment-missing': '附件没存到本地，见原帖',
};
const RETRY_WHY = new Set(['not-found', 'not-rendered', 'no-reader']);
// ── 1026 她：右栏「← 回到报告 · ‹ 上一条 · 来源 N · 图X（2/7）· 下一条 ›」（证据对照条）；1028 她：不画了（见 paintEvBar）──
// 挂在右栏阅读格最上面（.view-content 前面），每次开来源后重画；只读页面自己的状态（evNav），不碰插件
let evNav = null, nextOrigin = null;
function takeOrigin() { const o = nextOrigin; nextOrigin = null; return o; }
// 来源行点开原帖前先报一声自己是谁（回到报告时落回这一行）
function markOrigin(el) { nextOrigin = el || null; }
function originKeyOf(el) {
  const ans = el?.closest?.('.lbchat-answer');
  return { turn: ans?.dataset?.key || null, src: el?.dataset?.srcKey || el?.closest?.('.lbchat-srcrow')?.dataset?.srcKey || null, cite: el?.classList?.contains('lbchat-cite') ? citeKey(el) : null };
}
function floorText(l) { const m = /^c(\d+)(?:\.(\d+))?$/i.exec(String(l || '')); return m ? (m[2] ? `评论第 ${m[1]} 楼的回复` : `评论第 ${m[1]} 楼`) : '评论 ' + l; }
// 短的辨识信息：来源 N · 图X / 评论第 N 楼 / 正文 / 附件第 N 页
function evLabel(src, part, target = {}) {
  const head = src?.citation ? `来源 ${src.citation}` : '来源';
  const img = Number(target?.img) || Number(part?.imageNo) || 0;
  let where = '';
  if (part) {
    if (part.field === 'ocr' || part.field === 'comment_ocr') { const im = String((part.images || [])[0] || (img ? '图' + img : '')).replace(/\s+/g, ''); where = part.field === 'comment_ocr' ? '评论区图片' + (im ? ' ' + im : '') : (im || '图片文字'); }
    else if (part.field === 'comments') where = (part.comment_labels || []).length ? floorText(part.comment_labels[0]) : '评论';
    else if (part.field === 'attachments') where = part.page ? `附件第 ${part.page} 页` : '附件';
    else where = { body: '正文', transcript: '视频文字稿', screen: '视频画面文字', notes: '批注', highlights: '重点' }[part.field] || '原帖';
  } else if (img) where = '图' + img;
  return where ? `${head} · ${where}` : head;
}
function openCite(b) {
  const c = b?._lbCite; if (!c) return null;
  citePop().hide();
  for (const x of bodyEl.querySelectorAll('.lbchat-cite.is-on')) x.classList.remove('is-on');
  b.classList.add('is-on');
  return openNote(c.src, false, citeContext(b), b, c.target);
}
function retryLocate() {
  const n = evNav; if (!n || !n.cite) return null;
  if (n.btn?.isConnected) return openCite(n.btn);
  return openNote(n.src, false, n.context, n.origin || n.btn, n.seg);
}
// 回到报告：左栏回到点之前看的位置（来源行所在的折叠区展开着），亮一下点进来的那一处；焦点还给问收藏页
// 1028：右栏证据条不画了，眼下没有入口；落位 / 闪一下的逻辑留着
async function backToReport() {
  const n = evNav;
  try { const owner = provider()?.archiveLeaves?.(root)?.owner; if (owner) app.workspace.setActiveLeaf?.(owner, { focus: true }); } catch {}
  if (lane !== 'chat') await setLane('chat');
  if (!n) return false;
  let el = n.origin && n.origin.isConnected && bodyEl.contains(n.origin) ? n.origin : null;
  const k = n.originKey;
  if (!el && k?.turn) {
    const ans = views.get(k.turn)?.el;
    if (k.cite) el = [...(ans?.querySelectorAll('button.lbchat-cite') || [])].find(b => citeKey(b) === k.cite) || null;
    else if (k.src) el = [...(ans?.querySelectorAll('.lbchat-srcrow') || [])].find(r => r.dataset.srcKey === k.src) || null;
  }
  const d = el?.closest?.('details'); if (d && !d.open) d.open = true;
  back = null; stick = !!n.stick; userAt = Date.now();
  if (stick) follow(); else bodyEl.scrollTop = n.top;
  lastTop = bodyEl.scrollTop; LB.state.patch({ scrollTop: lastTop });
  if (el) { el.classList.remove('lbchat-flash'); el.classList.add('lbchat-flash'); setTimeout(() => el.classList.remove('lbchat-flash'), 1300); }
  paintFloaters(); markHere();
  return true;
}
// 1028 她：右栏顶上这条（← 回到报告 · 来源：xxx · ‹ 上一条 / 下一条 ›）不要了——回报告用左栏本身就行（左栏还开着，
// 点进来的那一行会亮一下）。整条不画（连同上一条 / 下一条）；以前画上的（页面没重开）顺手摘掉。
// 没找到那一处时照旧由 LB.say 提示 + 「再找一次」（locateInReader）。
function paintEvBar(gen) {
  const n = evNav; if (!n || n.gen !== gen || gen !== openGen) return null;
  const box = readerLeaf()?.view?.containerEl; if (!box) return null;
  for (const c of [...box.children]) if (c.classList?.contains('lb-evbar')) c.remove();
  return null;
}
// 定位落到的元素是什么（日志里证明跳对了：图片 src / 评论楼号 / 段序号）
function locateTargetDesc(el) {
  if (!el) return null;
  if (el.tagName === 'IMG' || el.tagName === 'VIDEO') return 'asset:' + String(el.getAttribute('src') || el.getAttribute('poster') || '').split('?')[0].split('/').slice(-4).join('/');
  const c = el.closest?.('article.lb-comment'); if (c) return 'comment:' + c.getAttribute('data-cid');
  const p = el.closest?.('p[data-p]'); if (p) return (p.closest('.lb-transcript') ? 'transcript:' : 'para:') + p.getAttribute('data-p');
  return el.tagName;
}
// 1026 她：右栏同一组里还开着附件（或别的标签页）时，原帖那页被挡在后面——跳是跳了，她看不见。
// 每次点引用开原帖后，把原帖那个标签页切到前面；焦点还给问收藏页（不抢输入框）。
function showReaderTab(p) {
  const r = readerLeaf(), g = r?.parent;
  if (!r || !g) return;
  try {
    if (typeof g.selectTab === 'function') g.selectTab(r);
    else if (typeof app.workspace.revealLeaf === 'function') app.workspace.revealLeaf(r);
    const owner = p?.archiveLeaves?.(root)?.owner;
    if (owner && typeof app.workspace.setActiveLeaf === 'function') app.workspace.setActiveLeaf(owner, { focus: false });
  } catch {}
}
// 1026 她：引用落在附件里时，跳到附件那一页。附件文字版（derived/attachments/<id>.md）按「## 第 N 页」分页：
// 找到证据原文在哪一页 → PDF 下载了就开 PDF#page=N，否则开文字版到「第 N 页」标题。开在右栏旁边的新标签页，不顶掉原帖。
function vaultRel(abs) {
  const base = String(app.vault.adapter?.basePath || app.vault.adapter?.getBasePath?.() || '').replace(/\\/g, '/').replace(/\/$/, '');
  const a = String(abs || '').replace(/\\/g, '/');
  return base && a.toLowerCase().startsWith(base.toLowerCase() + '/') ? a.slice(base.length + 1) : null;
}
async function openAttachmentAt(src, part) {
  const atts = (src?.attachments || []).filter(a => a && (a.markdown || a.file));
  if (!atts.length) return { opened: false };
  const lines = String(part.text || '').split('\n').map(x => x.trim()).filter(x => x.length >= 8).sort((a, b) => b.length - a.length).slice(0, 4);
  let pick = null, page = Number(part.page) || 0;   // 来源导读「附件第 N 页」直接给了页码，就不用去文字版里找
  for (const att of page ? [] : atts) {
    const rel = vaultRel(att.markdown); if (!rel) continue;
    let md = ''; try { md = await app.vault.adapter.read(rel); } catch { continue; }
    const at = lines.map(l => md.indexOf(l)).find(i => i >= 0);
    if (at == null && atts.length > 1) continue;
    pick = att;
    if (at != null) { const heads = [...md.slice(0, at).matchAll(/^## 第\s*(\d+)\s*页/gm)]; page = heads.length ? Number(heads[heads.length - 1][1]) : 0; }
    break;
  }
  pick = pick || atts[0];
  const pdf = pick.downloaded !== false && /\.pdf$/i.test(pick.file || '') ? vaultRel(pick.file) : null;
  const rel = pdf || vaultRel(pick.markdown);
  const file = rel ? app.vault.getAbstractFileByPath(rel) : null;
  if (!file) return { opened: false, attachment: pick.name || '' };
  const subpath = page ? (pdf ? '#page=' + page : '#第 ' + page + ' 页') : '';
  try {
    // 附件只占一个标签页：上次开过、还在，就在它里面换文件 / 换页，不越开越多
    const reader = readerLeaf(), parent = reader?.parent, prev = openAttachmentAt.leaf;
    const alive = prev && (typeof app.workspace.getLeafById === 'function' ? !!app.workspace.getLeafById(prev.id) : !!prev.parent);
    const leaf = alive ? prev : parent && typeof app.workspace.createLeafInParent === 'function'
      ? app.workspace.createLeafInParent(parent, Math.max(0, (parent.children || []).indexOf(reader) + 1))
      : app.workspace.getLeaf('tab');
    openAttachmentAt.leaf = leaf;
    await leaf.openFile(file, { active: true, eState: subpath ? { subpath } : undefined });
    try { leaf.parent?.selectTab?.(leaf); } catch {}
    return { opened: true, attachment: pick.name || '', page, target: 'attachment:' + rel + subpath };
  } catch (e) { return { opened: false, attachment: pick.name || '', error: errText(e) }; }
}
async function locateInReader(src, ranked, gen, before, context = '') {
  const parts = ranked.parts || [];
  const first = parts[0];
  const live = () => gen === openGen;   // 她已经点了下一条：这次的结果不碰界面、不写日志
  const log = { at: new Date().toISOString(), request: gen, note: src?.note, item: src?.id || null, candidates: parts.length, field: first?.field, seg: first?.seg, labels: first?.comment_labels || first?.paras || first?.assets || null, text: String(first?.text || '').slice(0, 60) };
  const done = async (ok, why) => {
    if (!live()) return false;
    Object.assign(log, { ok, why });
    try { await app.vault.adapter.write(LB.arcPath('locate-last.json'), JSON.stringify(log, null, 1)); } catch {}
    try {   // 最近 30 次定位（排障用；locate-last 只留最后一次，她一轮点好几处时看不全）
      const hp = LB.arcPath('locate-history.json'); let hist = [];
      try { hist = JSON.parse(await app.vault.adapter.read(hp)); } catch {}
      hist = [...(Array.isArray(hist) ? hist : []), log].slice(-30);
      await app.vault.adapter.write(hp, JSON.stringify(hist, null, 1));
    } catch {}
    if (evNav && evNav.gen === gen) Object.assign(evNav, { ok, why, part: parts.find(x => x.field === log.field && x.seg === log.seg) || first || evNav.part });
    // 1026 她（「没找到引用的那段直接打开了原帖」）：原帖照样开着；找不到 / 还没画出来时给「再找一次」，不用回去重点
    if (!ok && live() && LOCATE_WHY[why]) {
      if (RETRY_WHY.has(why) && typeof LB.say === 'function') LB.say(why === 'not-found' ? '没找到引用的那一处，原帖已打开' : LOCATE_WHY[why], { kind: 'warn', ms: 6000, actions: [{ label: '再找一次', run: () => retryLocate() }] });
      else notice(LOCATE_WHY[why], 3000);
    }
    return ok;
  };
  if (!parts.length) return done(false, ranked.why || 'no-match');
  log.context = String(context || '').slice(0, 60);
  // 附件里的话：在右栏旁边新开一页打开到那一页（PDF 跳页；没下 PDF 就开附件文字版到那一页的标题）
  if (first.field === 'attachments') { const r = await openAttachmentAt(src, first); Object.assign(log, r); return done(!!r.opened, r.opened ? 'attachment' : 'attachment-missing'); }
  let box = null, leaf = null;
  for (let i = 0; i < 20 && !box; i++) { leaf = readerLeaf(); box = leaf?.view?.containerEl || null; if (!box) { await new Promise(r => setTimeout(r, 100)); if (!live()) return false; } }
  if (!box) return done(false, 'no-reader');
  // 大帖（几百楼评论）Obsidian 要画好几秒：最多等 12 秒
  let i = 0; for (; i < 120 && !readerShowing(box, leaf, src, before); i++) { await new Promise(r => setTimeout(r, 100)); if (!live()) return false; }
  log.waitMs = i * 100; log.file = leaf?.view?.file?.path || null; log.comments = box.querySelectorAll('article.lb-comment').length; log.paras = box.querySelectorAll('.lb-body p[data-p]').length;
  if (!readerShowing(box, leaf, src, before)) return done(false, 'not-rendered');
  log.shown = readerNotes(box).map(el => el.getAttribute?.('data-lb-item')).filter(Boolean)[0] || null;
  box.querySelectorAll('.lb-evidence-hit').forEach(el => el.classList.remove('lb-evidence-hit'));
  // 候选只会是同一来源里被段号 / 上下文唯一选中的那几段（rankExcerpts），不会退到无关的段
  let el = null, how = 'none', anchors = 0, part = first;
  log.tried = [];
  for (const cand of parts) {
    const r = passageTargetIn(box, cand, context); log.tried.push(`${cand.field}:${cand.seg ?? ''}:${r.how}`);
    if (r.el) { ({ el, how, anchors } = r); part = cand; break; }
    anchors = r.anchors; how = r.how;
  }
  if (part !== first) Object.assign(log, { field: part.field, seg: part.seg, labels: part.comment_labels || part.paras || part.assets || null, text: String(part.text || '').slice(0, 60) });
  log.how = how; log.anchors = anchors; log.views = [...box.querySelectorAll('.markdown-preview-view, .markdown-source-view')].map(v => v.className.split(' ').slice(0, 2).join('.') + (getComputedStyle(v).display === 'none' ? '(hidden)' : ''));
  if (el) { log.in = (el.closest('.markdown-preview-view, .markdown-source-view') || {}).className?.split(' ')[0]; log.target = locateTargetDesc(el); }
  if (!el) return done(false, 'not-found');
  if (!live()) return false;
  let up = el.parentElement; while (up && up !== box) { if (up.tagName === 'DETAILS') up.open = true; up = up.parentElement; }
  const carousel = el.closest('.lb-carousel');
  const flashMedia = m => { m.classList.add('lb-evidence-hit', 'lb-media-hit'); setTimeout(() => m.classList.remove('lb-evidence-hit', 'lb-media-hit'), 6000); };
  const mediaLog = m => { log.inView = m.getClientRects().length > 0 && (() => { const r = m.getBoundingClientRect(), b = box.getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom; })(); };
  if (carousel) { const slide = el.closest('.lb-slide'); const first = carousel.querySelector('.lb-slide'); if (slide) carousel.scrollLeft = slide.offsetLeft - (first ? first.offsetLeft : 0); boardScrollWithin(carousel, box); flashMedia(el); mediaLog(el); return done(true, 'image'); }
  if (el.tagName === 'IMG' || el.tagName === 'VIDEO') { boardScrollWithin(el, box); flashMedia(el); mediaLog(el); return done(true, 'image'); }
  const target = markPassageIn(el, part.text, context);
  boardScrollWithin(target, box);
  log.scrolled = [...(function* () { for (let u = target.parentElement; u && u !== box.parentElement; u = u.parentElement) if (boardScrollable(u)) yield (u.className || u.tagName).toString().slice(0, 40) + '@' + Math.round(u.scrollTop); })()];
  log.inView = (() => { const r = target.getBoundingClientRect(), b = box.getBoundingClientRect(); return r.top >= b.top && r.bottom <= b.bottom; })();
  return done(true, how);
}
// 1015 右栏来源里的视频没首图（审计 F：问收藏这边没调 fixVideos）。和笔记页 annotate-view 的 fixVideos 同一个修法：
// Obsidian 阅读视图只改写 <video src>、不改 poster → 把 poster 按笔记所在目录解析成能加载的地址，按封面比例定框，点了再加载视频。
// 右侧阅读格是异步画的（还会重画），盯 8 秒 DOM 变化，幂等（dataset.lbPoster）。
function fixVideosIn(view, note) {
  if (!view?.querySelectorAll) return 0;
  const folder = String(lbPath(note || '')).split('/').slice(0, -1).join('/');
  let n = 0;
  for (const v of view.querySelectorAll('video')) {
    const raw = v.getAttribute && v.getAttribute('poster');
    if (!raw || v.dataset.lbPoster === raw) continue;
    v.dataset.lbPoster = raw;
    if (/^(app|https?|data|blob|capacitor):/i.test(raw)) continue;
    const parts = [];
    for (const seg of (folder ? folder + '/' + raw : raw).split('/')) { if (!seg || seg === '.') continue; if (seg === '..') parts.pop(); else parts.push(seg); }
    let url = '';
    try { url = app.vault.adapter.getResourcePath(decodeURIComponent(parts.join('/'))); } catch { continue; }
    if (!url) continue;
    v.setAttribute('poster', url); v.dataset.lbPoster = url; v.preload = 'none'; n++;
    try {
      const img = new Image();
      img.onload = () => { if (!img.naturalWidth || !img.naturalHeight) return; Object.assign(v.style, { aspectRatio: img.naturalWidth + ' / ' + img.naturalHeight, width: '100%', height: 'auto', maxHeight: '75vh', objectFit: 'contain', background: 'transparent', borderRadius: 'inherit' }); };
      img.src = url;
    } catch {}
  }
  return n;
}
let readerVideoWatch = null;
function watchReaderVideos(note) {
  try { readerVideoWatch?.(); } catch {}
  readerVideoWatch = null;
  const p = provider();
  let leaves = null;
  try { leaves = p?.archiveLeaves?.(root); } catch {}
  const panes = [leaves?.reader, leaves?.compare].map(l => l?.view?.containerEl).filter(Boolean);
  if (!panes.length) return;
  for (const v of panes) fixVideosIn(v, note);
  if (typeof MutationObserver !== 'function') return;
  let queued = false;
  const mo = new MutationObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; for (const v of panes) fixVideosIn(v, note); }); });
  for (const v of panes) mo.observe(v, { childList: true, subtree: true });
  const timer = setTimeout(() => mo.disconnect(), 8000);
  readerVideoWatch = () => { clearTimeout(timer); mo.disconnect(); };
}

// 样式挂 head（LB.style 按 id 去重；lb-shared 排在它前面）。X14：从目录页抄来的 .lb-page-nav / .lb-manage / .lbc-* 规则删了，那些在 lb-shared 里
LB.style('lbchat-style', LB.brandFontCss() + `
.markdown-preview-view.lb-chatpage,.markdown-source-view.lb-chatpage{--file-line-width:100%;}
.lb-chatpage .markdown-preview-sizer,.lb-chatpage .markdown-preview-section,.lb-chatpage .cm-sizer,.lb-chatpage .cm-contentContainer,.lb-chatpage .cm-content,.lb-chatpage .block-language-dataviewjs{width:100%!important;max-width:none!important;}
.lb-chatpage .markdown-preview-sizer,.lb-chatpage .markdown-preview-section,.lb-chatpage .cm-sizer,.lb-chatpage .cm-contentContainer,.lb-chatpage .cm-content,.lb-chatpage .block-language-lb-page{width:100%!important;max-width:none!important;}
.lb-chatpage .inline-title,.lb-chatpage .metadata-container{display:none!important;}
.lbchat{max-width:720px;margin:0 auto;padding:28px clamp(14px,3vw,20px) 120px;font-family:var(--lb-font-body);color:var(--lb-ink);}
.lbchat-head{display:flex;flex-direction:column;align-items:center;text-align:center;gap:12px;margin:8px 0 22px;}
.lbchat-titleblock{display:flex;flex-direction:column;align-items:center;gap:6px;}
.lbchat-titlerow{display:flex;align-items:baseline;justify-content:center;gap:9px;}
.lbchat-title{font-family:Georgia,'Playfair Display','Times New Roman',serif;font-style:italic;font-size:42px;font-weight:700;letter-spacing:.01em;line-height:1.05;color:var(--lb-ink);}
.lbchat-plus{font-family:Georgia,'Playfair Display','Times New Roman',serif;font-style:italic;font-size:40px;font-weight:700;line-height:1;color:var(--lb-ink);cursor:pointer;transition:color .12s;}
.lbchat-plus:hover{color:var(--interactive-accent);}
.lbchat-sub{font-size:var(--lb-fs-small);color:var(--lb-faint);letter-spacing:.02em;}
.lbchat-search{width:100%;max-width:440px;height:38px;text-align:center;border:none!important;border-bottom:1px solid var(--lb-line)!important;border-radius:0!important;background:transparent!important;box-shadow:none!important;padding:0 2px!important;font-size:15px!important;color:var(--lb-ink);margin-top:2px;transition:border-color .15s;}
.lbchat-search:focus{outline:none;border-bottom-color:var(--interactive-accent)!important;box-shadow:none!important;}
.lbchat-search[hidden]{display:none;}
.lbchat-nav{display:flex;align-items:center;justify-content:center;gap:16px;margin:0 0 32px;flex-wrap:wrap;}
.lbchat-navsep{color:var(--lb-line);user-select:none;}
.lbchat-tab{cursor:pointer;font-size:13px;color:var(--lb-faint);padding:2px 0;transition:color .12s;}
.lbchat-tab:hover{color:var(--lb-muted);}
.lbchat-tab.is-on{color:var(--lb-ink);font-weight:600;}
.lbchat-clear{cursor:pointer;font-size:var(--lb-fs-small);color:var(--lb-faint);transition:color .12s;}
.lbchat-clear:hover{color:var(--lb-danger);}
.lbchat-clear[hidden]{display:none;}
.lbchat-body{min-height:40px;}
.lbchat-empty{color:var(--lb-faint);font-size:14px;line-height:1.9;padding:8px 0;}
.lbchat-turn{margin:0 0 26px;line-height:1.8;font-size:15px;overflow-wrap:anywhere;content-visibility:auto;contain-intrinsic-size:auto 320px;}
/* 1020：content-visibility 会把 position:fixed 关在这一轮里——mermaid「放大看」那一轮放开（否则铺不满窗口） */
.lbchat-turn:has(.lbchat-mmd.is-full){content-visibility:visible;contain:none;}
.lbchat-user{color:var(--lb-ink);font-weight:500;}
.lbchat-user .lbchat-qmark{color:var(--lb-faint);margin-right:8px;}
.lbchat-answer{line-height:1.8;}
.lbchat-md p:first-child{margin-top:0;}
.lbchat-md p:last-child{margin-bottom:0;}
.lbchat-actions{display:flex;gap:16px;margin-top:10px;}
.lbchat-act{cursor:pointer;font-size:var(--lb-fs-small);color:var(--lb-faint);transition:color .12s;}
.lbchat-act:hover{color:var(--interactive-accent);}
.lbchat-src{margin-top:12px;font-size:var(--lb-fs-small);color:var(--lb-muted);}
.lbchat-src summary{cursor:pointer;color:var(--lb-faint);}
.lbchat-src a{cursor:pointer;color:var(--link-color);}
.lbchat-hits{display:flex;flex-direction:column;gap:16px;}
.lbchat-hit{cursor:pointer;}
.lbchat-hit-title{font-size:14px;font-weight:600;color:var(--lb-ink);}
.lbchat-hit-title:hover{color:var(--interactive-accent);}
.lbchat-hit-meta{font-size:var(--lb-fs-small);color:var(--lb-faint);margin-top:2px;}
.lbchat-hit-ex{font-size:13px;color:var(--lb-muted);line-height:1.65;margin-top:4px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
.lbchat-think{display:flex;align-items:center;gap:8px;color:var(--lb-muted);font-size:14px;margin:0 0 26px;}
.lbchat-dot{width:6px;height:6px;border-radius:50%;background:var(--interactive-accent);opacity:.5;animation:lbchatpulse 1s ease-in-out infinite;}
@keyframes lbchatpulse{0%,100%{opacity:.25;transform:scale(.8);}50%{opacity:1;transform:scale(1);}}
.lbchat-arc-add{display:flex;gap:10px;align-items:flex-end;margin:0 0 24px;width:100%;box-sizing:border-box;}
.lbchat-arc-input{flex:1 1 auto;min-width:16em;width:100%;resize:vertical;min-height:38px;border:none;border-bottom:1px solid var(--lb-line);border-radius:0;background:transparent;color:var(--lb-ink);font:inherit;font-size:14px;padding:6px 2px;box-sizing:border-box;}
.lbchat-arc-input:focus{border-bottom-color:var(--interactive-accent);outline:none;}
.lbchat-arc-save{cursor:pointer;font-size:13px;color:var(--lb-faint);padding-bottom:8px;white-space:nowrap;}
.lbchat-arc-save:hover{color:var(--interactive-accent);}
.lbchat-arc-item{margin:0 0 24px;}
.lbchat-arc-meta{display:flex;align-items:center;gap:8px;font-size:var(--lb-fs-micro);color:var(--lb-faint);margin-bottom:5px;}
.lbchat-arc-kind{color:var(--interactive-accent);}
.lbchat-arc-del{margin-left:auto;cursor:pointer;opacity:0;transition:opacity .12s;}
.lbchat-arc-item:hover .lbchat-arc-del{opacity:1;}
.lbchat-arc-del:hover{color:var(--lb-danger);}
.lbchat-arc-body{line-height:1.8;font-size:15px;}
.lbchat-live-tail{white-space:pre-wrap;}
.lbchat{max-width:1440px;box-sizing:border-box;padding:32px clamp(16px,3vw,48px) 80px;font-family:var(--lb-font-body);}
.lbchat-head{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;text-align:left;gap:28px 20px;margin:0 0 60px;}
.lbchat-titleblock{align-items:flex-start;gap:10px;grid-column:1;grid-row:1;}
.lbchat-tools{grid-column:3;grid-row:1;justify-self:end;display:flex;align-items:center;gap:10px;}
.lbchat button.lbchat-plus{font-family:Georgia,serif;font-size:40px;font-weight:700;font-style:italic;background:transparent;border:0;box-shadow:none;width:40px;height:44px;padding:0;}
.lbchat-sub{font-size:var(--lb-fs-micro);letter-spacing:.06em;}
.lbchat-composer{max-width:700px;margin:0 auto 18px;display:flex;align-items:flex-end;gap:12px;padding:14px;border:1px solid var(--lb-line);border-radius:18px;background:var(--lb-soft);}
.lbchat-composer:focus-within{border-color:var(--interactive-accent);}
.lbchat-composer[hidden]{display:none;}
.lbchat-search{flex:1;min-width:0;max-width:none;box-sizing:border-box;resize:vertical;min-height:64px;height:64px;text-align:left;border:0!important;padding:4px!important;font:inherit!important;font-size:15px!important;line-height:1.6;}
.lbchat-send{background:var(--lb-ink)!important;color:var(--lb-surface)!important;box-shadow:none!important;border:0!important;border-radius:10px;height:36px;padding:0 16px;flex:none;cursor:pointer;}
.lbchat-mic{display:none!important;background:transparent!important;box-shadow:none!important;border:0!important;height:36px;width:36px;padding:0;flex:none;display:grid;place-items:center;color:var(--lb-muted);cursor:pointer;border-radius:10px;}
.lbchat-mic:hover{color:var(--lb-ink);background:var(--background-modifier-hover)!important;}
.lbchat-mic.is-recording{color:var(--color-red);animation:lbchat-rec 1.1s ease-in-out infinite;}
@keyframes lbchat-rec{50%{opacity:.35;}}
.lbchat-send:disabled{opacity:.4;cursor:wait;}
.lbchat button.lbchat-stop{flex:none;width:36px;height:36px;padding:0;border-radius:50%!important;display:grid;place-items:center;border:1px solid var(--lb-line)!important;background:var(--lb-soft)!important;color:var(--lb-ink);box-shadow:none!important;cursor:pointer;}
.lbchat button.lbchat-stop[hidden]{display:none;}
.lbchat button.lbchat-stop:disabled{opacity:.5;cursor:wait;}
.lbchat-nav{max-width:700px;justify-content:flex-start;margin:0 auto 32px;gap:24px;}
.lbchat button.lbchat-tab{border:0!important;background:transparent!important;box-shadow:none!important;border-radius:0;padding:8px 0;font-family:inherit;font-size:13px;height:auto;}
.lbchat button.lbchat-tab.is-on{border-bottom:2px solid var(--lb-ink)!important;}
.lbchat-clear{display:none!important;}
.lbchat-body{max-width:700px;margin:0 auto;}
.lbchat-empty{font-size:13px;}
.lbchat-user{margin-left:auto;background:var(--lb-soft);border-radius:14px;padding:10px 16px;width:fit-content;max-width:90%;}
.lbchat button.lbchat-act,.lbchat button.lbchat-arc-del{font-family:inherit;background:transparent;border:0;box-shadow:none;padding:0;font-size:var(--lb-fs-small);height:auto;}
.lbchat-arc-del{opacity:1;}
@media(max-width:700px){.lbchat{padding:20px 12px 48px;}.lbchat-head{grid-template-columns:1fr auto;gap:24px 10px;margin-bottom:36px;}.lbchat-tools{grid-column:2;}.lbchat-title{font-size:34px;}.lbchat button.lbchat-plus{font-size:32px;}.lbchat-head .lb-page-nav{grid-column:1/-1;grid-row:2;justify-self:start;}.lbchat-composer{padding:12px;gap:8px;}.lbchat-send{padding:0 12px;}}
.lbchat{height:calc(100vh - 110px);display:flex;flex-direction:column;padding:22px 24px 0;overflow:hidden;}
.lbchat-head{flex:none;grid-template-columns:1fr auto;gap:14px;margin:0 0 20px;}
.lbchat-title{font-size:32px;}.lbchat-tools{grid-column:2;gap:12px;flex-wrap:wrap;justify-content:flex-end;}
.lbchat-head .lb-page-nav{grid-column:1/-1;grid-row:2;justify-self:start;background:transparent;padding:0;}
.lbchat-nav{display:none;}.lbchat-body{flex:1;min-height:0;overflow:auto;width:100%;max-width:850px;padding:0 8px 24px;box-sizing:border-box;}
.lbchat-composer{flex:none;width:100%;max-width:850px;box-sizing:border-box;margin:0 auto;padding:10px 12px;border-radius:10px;background:var(--lb-surface);}
.lbchat-search{height:38px;min-height:38px;max-height:160px;margin:0;}.lbchat-turn{font-size:14px;line-height:1.85;}
.lbchat button.lbchat-tab{font-size:var(--lb-fs-small);}
.lbchat-editor{width:100%;min-height:120px;max-height:70vh;font:inherit;line-height:1.7;resize:none;overflow-y:auto;scrollbar-width:none;box-sizing:border-box;}
.lbchat-editbar{display:flex;gap:12px;margin:8px 0;}
.lbchat-srcbar{flex:none;width:100%;max-width:850px;margin:8px auto -12px;box-sizing:border-box;display:flex;align-items:center;gap:14px;padding:0 8px;font-size:var(--lb-fs-small);color:var(--lb-faint);}
.lbchat-srcbar[hidden]{display:none;}
.lbchat-body:not(.lbchat-has-reader) .lbchat-addcmp{display:none;}
@media(max-width:700px){.lbchat{padding:12px 6px 0;}.lbchat-title{font-size:28px;}.lbchat-tools{gap:8px;}.lbchat-head{gap:10px;margin-bottom:18px;}.lbchat-composer{padding:8px;}.lbchat-body{padding:0 4px 20px;}}
.lbchat .lbchat-composer{align-items:center;gap:6px;padding:8px 10px 8px 14px;border-radius:28px;border:1px solid var(--lb-line);background:var(--lb-surface);box-shadow:0 2px 12px #0000000f;}
.lbchat .lbchat-composer:focus-within{border-color:var(--background-modifier-border-hover);}
.lbchat .lbchat-search{height:40px;min-height:40px;max-height:160px;overflow-y:auto;scrollbar-width:none;resize:none;padding:9px 4px!important;background:transparent!important;box-shadow:none!important;}
.lbchat .lbchat-search::placeholder{color:var(--lb-faint);}
.lbchat button.lbchat-cplus{flex:none;width:34px;height:34px;padding:0;border:0!important;box-shadow:none!important;background:transparent!important;font-size:24px;font-weight:300;line-height:1;color:var(--lb-ink);border-radius:50%;cursor:pointer;}
.lbchat button.lbchat-cplus:hover{background:var(--background-modifier-hover)!important;}
.lbchat .lbchat-model{flex:none;max-width:130px;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-muted);font:inherit;font-size:13px;cursor:pointer;padding:0 4px;}
.lbchat .lbchat-model[hidden]{display:none;}
.lbchat .lbchat-mic{border-radius:50%;}
.lbchat button.lbchat-send{width:36px;height:36px;padding:0;border-radius:50%!important;display:grid;place-items:center;}
.lbchat-queue{flex:none;width:100%;max-width:850px;margin:12px auto -14px;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;}
.lbchat-queue[hidden]{display:none;}
.lbchat-queued{display:flex;align-items:center;gap:8px;padding:6px 10px 6px 14px;border-radius:14px;background:var(--lb-soft);font-size:13px;color:var(--lb-muted);}
.lbchat-queued-tag{font-size:var(--lb-fs-micro);color:var(--lb-faint);flex:none;}
.lbchat-queued-text{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.lbchat button.lbchat-queued-x{flex:none;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-faint);font-size:16px;padding:0 4px;height:auto;cursor:pointer;}
.lbchat button.lbchat-queued-x:hover{color:var(--lb-ink);}
.lbchat button.lbchat-queued-now{flex:none;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-muted);font-size:var(--lb-fs-small);padding:0 6px;height:auto;cursor:pointer;white-space:nowrap;}
.lbchat button.lbchat-queued-now:hover{color:var(--lb-ink);}
.lbchat-bookmark svg{width:18px;height:18px;display:block;stroke:currentColor;stroke-width:1.6;fill:none;}.lbchat-bookmark.is-saved svg{fill:currentColor;}
.lbchat .lbchat-composer{margin-top:24px;margin-bottom:14px;}.lbchat{height:calc(100vh - 80px);}
.lbchat-hist{background:transparent;border:0;color:var(--lb-muted);cursor:pointer;padding:6px;border-radius:var(--lb-radius);display:inline-flex;align-items:center;justify-content:center;transition:color .12s,background .12s;}
.lbchat-hist:hover{color:var(--lb-ink);background:var(--background-modifier-hover);}
.lbchat-histpanel{position:fixed;width:360px;max-height:60vh;overflow:auto;background:var(--lb-surface);border:1px solid var(--lb-line);border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.22);padding:6px;z-index:9999;}
.lbchat-histhead{display:flex;align-items:center;justify-content:space-between;padding:6px 8px 8px;font-size:var(--lb-fs-small);color:var(--lb-muted);border-bottom:1px solid var(--lb-line);margin-bottom:4px;}
.lbchat-histclear{cursor:pointer;font-size:var(--lb-fs-small);color:var(--lb-danger);background:transparent;border:0;padding:2px 6px;border-radius:6px;}
.lbchat-histclear:hover{background:var(--background-modifier-hover);}
.lbchat-histclear:disabled{opacity:.4;cursor:default;}
.lbchat-histitem{display:block;width:100%;text-align:left;background:transparent;border:0;cursor:pointer;font-size:13px;color:var(--lb-ink);padding:8px 8px;border-radius:var(--lb-radius);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.lbchat-histitem:hover{background:var(--background-modifier-hover);}
.lbchat-histempty{padding:14px 8px;font-size:var(--lb-fs-small);color:var(--lb-faint);text-align:center;}
.lbchat-titleblock{align-items:center;width:max-content;max-width:100%;}
.lbchat-titlerow{align-items:center;gap:10px;}
/* 0925：「+」放进标题里继承同一套字，与目录页一致 */.lbchat-title button.lbchat-plus{font:inherit!important;color:var(--lb-ink)!important;transition:color .12s;width:auto!important;height:auto!important;padding:0 0 0 .12em!important;margin:0!important;border:0!important;background:transparent!important;box-shadow:none!important;border-radius:0!important;display:inline!important;vertical-align:baseline;line-height:inherit!important;cursor:pointer;}.lbchat-title button.lbchat-plus:hover{color:var(--interactive-accent)!important;}
.lbchat-export summary{cursor:pointer;color:var(--lb-muted);}
/* 1026 她：动作行只留 复制 / 导出 / 收藏；编辑、展开细节先不显示（功能代码还在）；「导出」和别的按钮同一个样子，不要三角 */
.lbchat .lbchat-actions .lbchat-edit,.lbchat .lbchat-actions .lbchat-expand{display:none!important;}
.lbchat .lbchat-actions .lbchat-export > summary{list-style:none;font-size:var(--lb-fs-small);color:var(--lb-faint);line-height:inherit;}
.lbchat .lbchat-actions .lbchat-export > summary::-webkit-details-marker{display:none;}
.lbchat .lbchat-actions .lbchat-export > summary::marker{content:'';}
.lbchat .lbchat-actions .lbchat-export > summary:hover{color:var(--interactive-accent);}
/* 1026 她：问收藏右栏里，作者旁的「← 目录」没用（顶上那行已有），不显示；正文里的来源导读不显示（下面「主要依据」已列出） */
.lb-source-reader .lb-back-catalog{display:none!important;}
.lbchat .lbchat-md .lbchat-guide-hidden{display:none!important;}.lbchat-export[open]{padding:6px;border-radius:var(--lb-radius);background:var(--lb-soft);}.lbchat-export label{font-size:var(--lb-fs-small);margin-right:8px;}
/* 10-04（她定）④ 整页外面那层 dataviewjs 代码块的框（边框 / 底色 / 圆角 / 悬停时的「编辑代码块」按钮）一律隐形：阅读视图 + 实时预览 */
:is(.lb-chatpage,.lb-catalog,.lb-trashpage) :is(.el-pre:has(.block-language-dataviewjs),pre:has(.block-language-dataviewjs),.block-language-dataviewjs,.cm-embed-block:has(.block-language-dataviewjs),.cm-preview-code-block.cm-lang-dataviewjs),
:is(.lb-chatpage,.lb-catalog,.lb-trashpage) :is(.cm-embed-block:has(.block-language-dataviewjs),.cm-preview-code-block.cm-lang-dataviewjs):hover{border:0!important;background:transparent!important;box-shadow:none!important;outline:0!important;border-radius:0!important;}
:is(.lb-chatpage,.lb-catalog,.lb-trashpage) :is(.cm-embed-block:has(.block-language-dataviewjs),.cm-lang-dataviewjs) .edit-block-button{display:none!important;}
:is(.lb-chatpage,.lb-catalog,.lb-trashpage) :is(.el-pre:has(.block-language-lb-page),pre:has(.block-language-lb-page),.block-language-lb-page,.cm-embed-block:has(.block-language-lb-page),.cm-preview-code-block.cm-lang-lb-page),
:is(.lb-chatpage,.lb-catalog,.lb-trashpage) :is(.cm-embed-block:has(.block-language-lb-page),.cm-preview-code-block.cm-lang-lb-page):hover{border:0!important;background:transparent!important;box-shadow:none!important;outline:0!important;border-radius:0!important;}
:is(.lb-chatpage,.lb-catalog,.lb-trashpage) :is(.cm-embed-block:has(.block-language-lb-page),.cm-lang-lb-page) .edit-block-button{display:none!important;}
/* ③ 对话区不要那条可拖的内滚动条：照样能滚（滚轮 / 触摸 / 键盘），回答时照样跟到底，只是不画滚动条 */
.lbchat .lbchat-body,.markdown-preview-view.lb-chatpage{scrollbar-width:none;}
.lbchat .lbchat-body::-webkit-scrollbar,.markdown-preview-view.lb-chatpage::-webkit-scrollbar{display:none;width:0;height:0;}
/* ① 「清空」：输入框左上方那行来源小字旁边，同款浅色小字按钮（标题旁的「+」去掉了） */
.lbchat button.lbchat-follow-switch.lbchat-clearall:hover:not(:disabled){color:var(--lb-danger);}
.lbchat button.lbchat-follow-switch.lbchat-clearall:disabled{opacity:.45;cursor:default;}
/* ② 追问绑定当前来源：输入框上面一行小字 + 开关 */
.lbchat-followbar{flex:none;width:100%;max-width:850px;margin:10px auto -16px;box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:0 14px;font-size:var(--lb-fs-small);color:var(--lb-faint);}
.lbchat-followbar[hidden]{display:none;}
.lbchat button.lbchat-follow-switch{font:inherit;font-size:var(--lb-fs-small);color:var(--lb-muted);background:transparent!important;border:0!important;box-shadow:none!important;padding:0 2px;height:auto;cursor:pointer;text-decoration:underline;text-decoration-color:var(--lb-line);text-underline-offset:3px;}
.lbchat button.lbchat-follow-switch:hover{color:var(--lb-ink);text-decoration-color:currentColor;}
.lbchat-user .lbchat-qmark.is-follow{display:block;margin:0 0 2px;font-size:var(--lb-fs-micro);font-weight:400;line-height:1.5;}
/* ⑤ 回答排版：标题别太大、段距行距舒服、列表缩进正常、引用块浅色左线；跟随主题变量（明暗都行） */
.lbchat .lbchat-turn{margin-bottom:28px;}
.lbchat .lbchat-user{font-size:14px;line-height:1.7;padding:9px 15px;border-radius:16px 16px 4px 16px;color:var(--lb-ink);}
.lbchat .lbchat-answer{font-size:14.5px;line-height:1.85;color:var(--lb-ink);}
/* 1026 她：回答要像排好版的文档——小节标题比正文大、带一点暖色；列表每条之间留气口；「**关键词**——白话解释」的加粗词醒目 */
.lbchat .lbchat-answer{--lb-ans-head:var(--lb-ink);}
.lbchat .lbchat-answer p{margin:0 0 .9em;}
.lbchat .lbchat-answer h1,.lbchat .lbchat-answer h2,.lbchat .lbchat-answer h3,.lbchat .lbchat-answer h4,.lbchat .lbchat-answer h5,.lbchat .lbchat-answer h6{font-family:inherit;font-weight:650;line-height:1.45;color:var(--lb-ans-head);letter-spacing:0;border:0;padding:0;}
.lbchat .lbchat-answer h1{font-size:1.3em;margin:1.4em 0 .55em;}
.lbchat .lbchat-answer h2{font-size:1.22em;margin:1.4em 0 .5em;}
.lbchat .lbchat-answer h3{font-size:1.1em;margin:1.3em 0 .5em;padding-left:10px;border-left:3px solid var(--background-modifier-border-hover,var(--lb-line));}
.lbchat .lbchat-answer h2{padding-bottom:.25em;border-bottom:1px solid var(--lb-line);}
.lbchat .lbchat-answer h4,.lbchat .lbchat-answer h5,.lbchat .lbchat-answer h6{font-size:1em;margin:1em 0 .35em;}
.lbchat .lbchat-md > :first-child,.lbchat .lbchat-md > :first-child > :first-child{margin-top:0;}
.lbchat .lbchat-answer ul,.lbchat .lbchat-answer ol{margin:.2em 0 1em;padding-left:1.45em;}
.lbchat .lbchat-answer li{margin:.5em 0;padding-left:.15em;}
.lbchat .lbchat-answer li > ul,.lbchat .lbchat-answer li > ol{margin:.25em 0 .3em;}
.lbchat .lbchat-answer li > p{margin:0;}
.lbchat .lbchat-answer blockquote{margin:.5em 0 .9em;padding:.05em 0 .05em .9em;border:0;border-left:2px solid var(--lb-line);background:transparent;color:var(--lb-muted);font-style:normal;}
.lbchat .lbchat-answer blockquote p{margin:.2em 0;}
.lbchat .lbchat-answer hr{border:0;border-top:1px solid var(--lb-line);margin:1.3em 0;}
.lbchat .lbchat-answer strong{font-weight:650;color:var(--lb-ink);}
.lbchat .lbchat-answer code{font-size:.88em;padding:.1em .35em;border-radius:4px;background:var(--lb-soft);}
.lbchat .lbchat-answer pre code{padding:0;background:transparent;}
.lbchat .lbchat-answer table{border-collapse:collapse;margin:.4em 0 .9em;font-size:.95em;}
.lbchat .lbchat-answer th,.lbchat .lbchat-answer td{border:1px solid var(--lb-line);padding:4px 9px;}
/* [来源N] → 小上标胶囊（只显示出处序号 1、2、3，1026）：不抢眼，悬停才显链接色 */
.lbchat button.lbchat-cite{display:inline-block!important;font:inherit!important;font-size:10px!important;line-height:1.45!important;vertical-align:super;min-width:1.5em;text-align:center;margin:0 1px;padding:0 4px!important;height:auto;border:0!important;box-shadow:none!important;border-radius:var(--lb-radius-pill)!important;background:var(--background-modifier-hover)!important;color:var(--lb-muted)!important;cursor:pointer;white-space:nowrap;}
.lbchat button.lbchat-cite:hover{color:var(--link-color)!important;background:var(--lb-soft)!important;}
/* 1022 点引用落到图 / 视频上：描一圈会被轮播裁掉，改成外发光脉冲，看得见 */
/* 1026 她：命中处不要紫色框——文字只铺一层淡黄底（像荧光笔），图片一圈细细的暖色描边，6 秒后自己退掉 */
.lb-source-reader .lb-evidence-hit,.xhs-note .lb-evidence-hit{outline:none!important;box-shadow:none!important;background:rgba(255,214,102,.38)!important;border-radius:3px;transition:background-color .6s;}
.lb-source-reader .lb-media-hit,.xhs-note .lb-media-hit{outline:none!important;background:none!important;box-shadow:0 0 0 3px rgba(255,190,70,.75)!important;border-radius:6px;animation:none!important;}
@keyframes lbmediahit{0%,100%{box-shadow:0 0 0 4px var(--interactive-accent),0 0 18px 4px var(--interactive-accent)}50%{box-shadow:0 0 0 1px var(--interactive-accent),0 0 4px 1px var(--interactive-accent)}}
/* 1021 悬停引用 → 原文小卡 */
.lbchat-citepop{position:fixed;z-index:9999;width:min(360px,calc(100vw - 16px));padding:8px 11px;border-radius:10px;background:var(--lb-surface);border:1px solid var(--lb-line);box-shadow:0 8px 28px rgba(0,0,0,.18);font-size:var(--lb-fs-small);line-height:1.55;color:var(--lb-ink);pointer-events:none;}
.lbchat-citepop .t{font-weight:600;margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.lbchat-citepop .w{color:var(--lb-faint);font-size:var(--lb-fs-micro);margin-bottom:3px;}
.lbchat-citepop .q{color:var(--lb-muted);display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-line;}
.lbchat .lbchat-actions{gap:18px;margin-top:12px;align-items:center;flex-wrap:wrap;}
/* ⑥ 来源：收起时「主要依据 · N」后面一行浅色小字告诉她能在里面保留 / 删除；展开后每行 保留 / × 是同样醒目的小按钮 */
.lbchat .lbchat-src{margin-top:14px;font-size:12.5px;}
.lbchat .lbchat-src > summary{color:var(--lb-muted);padding:2px 0;}
.lbchat .lbchat-src > summary:hover{color:var(--lb-ink);}
.lbchat-src-hint{margin-left:10px;font-size:11.5px;color:var(--lb-faint);}
.lbchat-src-kept{margin-left:10px;font-size:11.5px;color:var(--interactive-accent);}
.lbchat-src[open] .lbchat-src-hint{display:none;}
.lbchat-srcrow{display:flex;align-items:center;gap:12px;padding:6px 2px;border-bottom:1px solid color-mix(in srgb,var(--lb-line) 70%,transparent);}
.lbchat-srcrow:last-child{border-bottom:0;}
.lbchat-srcrow > a{flex:1 1 auto;min-width:0;margin:0;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--link-color);text-decoration:none;}
.lbchat-srcrow > a:hover{text-decoration:underline;}
.lbchat-srcrow-acts{flex:none;display:flex;align-items:center;gap:12px;}
/* ③ 多选：每行左边一个选中圈，悬停（或已有选中）才出现，样子同目录页卡片的圈（小一号） */
.lbchat button.lbchat-src-check{flex:none;width:17px;height:17px;padding:0!important;margin:0;border-radius:50%!important;border:1.5px solid var(--lb-faint)!important;background:var(--lb-surface)!important;box-shadow:none!important;color:transparent;display:grid;place-items:center;cursor:pointer;opacity:0;transition:opacity .12s,background .12s;}
.lbchat button.lbchat-src-check svg{width:11px;height:11px;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;}
.lbchat-srcrow:hover button.lbchat-src-check,.lbchat-srcrow:focus-within button.lbchat-src-check,.lbchat-selecting button.lbchat-src-check{opacity:1;}
.lbchat button.lbchat-src-check:hover{border-color:var(--interactive-accent)!important;}
.lbchat button.lbchat-src-check.is-on{opacity:1;background:var(--interactive-accent)!important;border-color:var(--interactive-accent)!important;color:var(--text-on-accent,#fff);}
.lbchat-srcrow.is-picked{background:color-mix(in srgb,var(--interactive-accent) 7%,transparent);}
.lbchat-src-kind{flex:none;font-size:10.5px;line-height:1.6;padding:0 6px;border-radius:var(--lb-radius-pill);color:var(--interactive-accent);border:1px solid color-mix(in srgb,var(--interactive-accent) 45%,transparent);}
.lbchat-src-bulk{display:flex;gap:16px;align-items:center;font-size:var(--lb-fs-small);margin:8px 0 2px;padding:7px 12px;border-radius:10px;background:var(--lb-soft);}
.lbchat-src-bulk[hidden]{display:none;}
.lbchat-src-bulkcount{color:var(--lb-muted);margin-right:auto;}
.lbchat .lbchat-src-bulk button.lbchat-act{font-size:var(--lb-fs-small);color:var(--lb-ink);}
.lbchat .lbchat-src-bulk button.lbchat-src-bulkdel:hover{color:var(--lb-danger);}
/* ④ 「命中」：点了在该行下面展开 1–2 段命中原文（带字段身份：评论 c3 / 图2 / 我保存的） */
.lbchat-src-hit{margin:0 0 4px 29px;padding:6px 10px;border-left:2px solid var(--lb-line);color:var(--lb-muted);font-size:var(--lb-fs-small);line-height:1.7;}
.lbchat-src-hit[hidden]{display:none;}
.lbchat-src-hit > div + div{margin-top:4px;}
.lbchat .lbchat-srcrow button.lbchat-src-hitbtn.is-on{color:var(--lb-ink);}
/* ⑥ 已保存：默认只一行标题，点开才展开正文 */
.lbchat-arc-item{margin:0;border-bottom:1px solid color-mix(in srgb,var(--lb-line) 70%,transparent);}
.lbchat-arc-item>summary.lbchat-arc-head{list-style:none;cursor:pointer;display:flex;align-items:baseline;gap:12px;padding:11px 2px;}
.lbchat-arc-item>summary.lbchat-arc-head::-webkit-details-marker{display:none;}
.lbchat-arc-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;color:var(--lb-ink);}
.lbchat-arc-head:hover .lbchat-arc-title{color:var(--interactive-accent);}
.lbchat-arc-when{flex:none;font-size:var(--lb-fs-micro);color:var(--lb-faint);}
.lbchat-arc-item[open]{padding-bottom:16px;}
.lbchat-arc-item[open] .lbchat-arc-title{white-space:normal;font-weight:600;}
/* ⑤ 隐私模式小字 + 历史面板 */
.lbchat button.lbchat-privtag{font:inherit;font-size:11.5px;height:auto;padding:2px 8px;border-radius:var(--lb-radius-pill)!important;border:1px solid var(--lb-line)!important;background:transparent!important;box-shadow:none!important;color:var(--lb-muted);cursor:pointer;}
.lbchat button.lbchat-privtag[hidden]{display:none;}
.lbchat-hist.is-private{color:var(--interactive-accent);}
.lbchat-histhead .lbchat-histtitle{font-weight:600;color:var(--lb-ink);}
.lbchat-histpriv{display:flex;align-items:center;gap:5px;font-size:var(--lb-fs-small);color:var(--lb-muted);cursor:pointer;}
.lbchat-histpriv input{margin:0;accent-color:var(--interactive-accent);}
.lbchat-histbar{display:flex;align-items:center;gap:12px;padding:6px 8px;margin:0 0 4px;border-radius:var(--lb-radius);background:var(--lb-soft);font-size:var(--lb-fs-small);color:var(--lb-muted);}
.lbchat-histbar span{margin-right:auto;}
.lbchat-histpanel button.lbchat-histbtn{font:inherit;font-size:var(--lb-fs-small);height:auto;padding:2px 6px;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-ink);cursor:pointer;}
.lbchat-histpanel button.lbchat-histdel{color:var(--lb-danger);}
.lbchat-histpanel button.lbchat-histbtn:disabled{opacity:.4;cursor:default;}
.lbchat-histday{padding:10px 8px 4px;font-size:11.5px;color:var(--lb-faint);letter-spacing:.02em;}
.lbchat-histpanel .lbchat-histitem{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:5px 8px;border-radius:var(--lb-radius);white-space:normal;overflow:visible;cursor:default;}
.lbchat-histpanel .lbchat-histitem:hover,.lbchat-histpanel .lbchat-histitem.is-picked{background:var(--background-modifier-hover);}
.lbchat-histpanel .lbchat-histitem.is-current .lbchat-histq{font-weight:600;}
.lbchat-histpanel button.lbchat-histq{flex:1 1 auto;min-width:0;text-align:left;font:inherit;font-size:13px;height:auto;padding:2px 0;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-ink);cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.lbchat-histnow{flex:none;font-size:10.5px;color:var(--interactive-accent);}
.lbchat-histtime{flex:none;font-size:var(--lb-fs-micro);color:var(--lb-faint);font-variant-numeric:tabular-nums;}
.lbchat-histpanel button.lbchat-src-check{flex:none;width:16px;height:16px;padding:0!important;border-radius:50%!important;border:1.5px solid var(--lb-faint)!important;background:var(--lb-surface)!important;box-shadow:none!important;color:transparent;display:grid;place-items:center;cursor:pointer;opacity:0;}
.lbchat-histpanel button.lbchat-src-check svg{width:10px;height:10px;fill:none;stroke:currentColor;stroke-width:3;stroke-linecap:round;stroke-linejoin:round;}
.lbchat-histpanel .lbchat-histitem:hover button.lbchat-src-check,.lbchat-histpanel button.lbchat-src-check.is-on,.lbchat-histpanel:has(.lbchat-histbar) button.lbchat-src-check{opacity:1;}
.lbchat-histpanel button.lbchat-src-check.is-on{background:var(--interactive-accent)!important;border-color:var(--interactive-accent)!important;color:var(--text-on-accent,#fff);}
.lbchat .lbchat-srcrow button.lbchat-src-pin,.lbchat .lbchat-srcrow button.lbchat-src-del{border:1px solid var(--lb-line)!important;border-radius:var(--lb-radius-pill);padding:0 10px;height:22px;line-height:20px;font-size:11.5px;color:var(--lb-muted);background:var(--lb-surface)!important;}
.lbchat .lbchat-srcrow button.lbchat-src-del{padding:0 8px;font-size:13px;}
.lbchat .lbchat-srcrow button.lbchat-src-pin:hover{color:var(--lb-ink);border-color:var(--lb-muted)!important;}
.lbchat .lbchat-srcrow button.lbchat-src-pin.is-on{background:var(--interactive-accent)!important;border-color:var(--interactive-accent)!important;color:var(--text-on-accent,#fff);}
.lbchat .lbchat-srcrow button.lbchat-src-pin.is-on::before{content:'✓ ';}
.lbchat .lbchat-srcrow button.lbchat-src-del:hover{color:var(--lb-danger);border-color:var(--lb-danger)!important;}
@media(max-width:700px){.lbchat-srcrow{flex-wrap:wrap;gap:4px 12px;}.lbchat-srcrow > a{flex-basis:100%;}.lbchat-followbar{padding:0 8px;}}
/* ── 批次 D · L2 ── */
.lbchat{position:relative;}
/* F5：对话列外面包一层 bodywrap（目录左栏、浮钮都绝对定位在它里面，不进文档流、不挤对话列；不用 sticky：Dataview 行内 overflow-x:auto 会让它失效） */
.lbchat-bodywrap{position:relative;flex:1;min-height:0;display:flex;justify-content:center;width:100%;}
.lbchat-bodywrap > .lbchat-body{flex:1 1 auto;}
.lbchat-md > p:first-child{margin-top:0;}
.lbchat-md > p:last-child{margin-bottom:0;}
.lbchat .lbchat-md img{cursor:zoom-in;}
/* 1026 她：带引用的段落点了打开原帖——鼠标是手形，悬停时底色轻轻变一下 */
.lbchat .lbchat-md .lbchat-src-block{cursor:pointer;border-radius:4px;transition:background-color .15s;}
.lbchat .lbchat-md .lbchat-src-block:hover{background:var(--background-modifier-hover);}
.lbchat .lbchat-md tr.lbchat-src-block:hover > td{background:var(--background-modifier-hover);}
.lbchat .lbchat-md tr.lbchat-src-block > td:first-child{text-decoration:underline dashed var(--lb-faint);text-underline-offset:4px;}
.lbchat .lbchat-md tr.lbchat-src-block:hover > td:first-child{text-decoration-color:var(--link-color);}
/* 1026 她：来源导读里的标题 / 「必看：…」位置——下滑虚线链接，悬停变链接色 */
.lbchat .lbchat-guide-link{cursor:pointer;border-bottom:1px dashed var(--lb-faint);}
.lbchat .lbchat-guide-link:hover,.lbchat .lbchat-guide-link:focus-visible{color:var(--link-color);border-bottom-color:var(--link-color);outline:none;}
/* 1026 她：回答里的图挪到它说明的那段旁边，靠右并排；标题 / 表格 / 来源块另起，不被图挤；窄了就回到上下排 */
.lbchat .lbchat-md .lbchat-float-img{float:right;width:min(40%,280px);margin:2px 0 8px 16px;clear:right;}
.lbchat .lbchat-md .lbchat-float-img img{width:100%!important;height:auto!important;max-width:100%;border-radius:var(--lb-radius);}
.lbchat .lbchat-md h1,.lbchat .lbchat-md h2,.lbchat .lbchat-md h3,.lbchat .lbchat-md h4,.lbchat .lbchat-md table,.lbchat .lbchat-md hr,.lbchat .lbchat-md pre{clear:both;}
.lbchat .lbchat-md::after{content:'';display:block;clear:both;}
@media (max-width:640px){.lbchat .lbchat-md .lbchat-float-img{float:none;width:auto;max-width:360px;margin:6px 0;}}
.lbchat-fail{color:var(--lb-muted);}
.lbchat-srcrow.is-removed > a{text-decoration:line-through;color:var(--lb-faint);}
.lbchat .lbchat-srcrow button.lbchat-src-back{font-size:11.5px;color:var(--lb-faint);}
.lbchat .lbchat-srcrow button.lbchat-src-back:hover{color:var(--lb-ink);}
.lbchat-src-saved{margin:0 0 4px 29px;padding:6px 10px;border-left:2px solid var(--lb-line);color:var(--lb-muted);font-size:12.5px;line-height:1.7;}
.lbchat-src-saved[hidden]{display:none;}
.lbchat .lbchat-src-saved button.lbchat-act{margin-top:4px;}
@keyframes lbchatflash{0%{background:color-mix(in srgb,var(--interactive-accent) 18%,transparent);}100%{background:transparent;}}
.lbchat-flash{animation:lbchatflash 1.2s ease-out;}
.lbchat .lbchat-cite.is-pending{display:inline-block;font-size:10px;line-height:1.45;vertical-align:super;min-width:1.5em;text-align:center;margin:0 1px;padding:0 4px;border-radius:var(--lb-radius-pill);background:var(--background-modifier-hover);color:var(--lb-faint);white-space:nowrap;cursor:default;}
.lbchat-imgph{display:inline-block;font-size:var(--lb-fs-micro);line-height:1.6;padding:0 8px;margin:0 2px;border-radius:var(--lb-radius-pill);background:var(--background-modifier-hover);color:var(--lb-faint);white-space:nowrap;}
.lbchat-search::-webkit-scrollbar{display:none;width:0;height:0;}
.lbchat .lbchat-composer.is-multi{align-items:flex-end;}
.lbchat-editor::-webkit-scrollbar{display:none;width:0;height:0;}
.lbchat-edithint{font-size:var(--lb-fs-micro);color:var(--lb-faint);align-self:center;}
.lbchat-ro{flex:none;width:100%;max-width:850px;margin:-8px auto 12px;box-sizing:border-box;padding:0 8px;font-size:var(--lb-fs-small);color:var(--lb-faint);}
.lbchat-cfghint{font-size:var(--lb-fs-small);color:var(--lb-faint);margin-top:6px;}
.lbchat-cfgbar{flex:none;width:100%;max-width:850px;margin:10px auto -12px;box-sizing:border-box;padding:0 14px;font-size:var(--lb-fs-small);color:var(--lb-faint);}
.lbchat-cfgbar[hidden]{display:none;}
.lbchat button.lbchat-cfgbtn{font:inherit;font-size:var(--lb-fs-small);color:var(--lb-muted);background:transparent!important;border:0!important;box-shadow:none!important;padding:0 2px;height:auto;cursor:pointer;text-decoration:underline;text-underline-offset:3px;}
.lbchat-scopetag{display:block;margin:0 0 2px;font-size:var(--lb-fs-micro);font-weight:400;color:var(--lb-faint);}
/* A8 / F5：右下角浮钮（↓ 最新、↩ 回到刚才），跟着 850px 对话列的右缘走 */
.lbchat-floaters{position:absolute;right:max(12px,calc(50% - 425px + 12px));bottom:12px;display:flex;flex-direction:column;align-items:flex-end;gap:8px;z-index:2;pointer-events:none;}
.lbchat-floaters > *{pointer-events:auto;}
.lbchat button.lbchat-tobottom{position:relative;width:32px;height:32px;padding:0;border-radius:50%!important;display:grid;place-items:center;border:1px solid var(--lb-line)!important;background:var(--lb-surface)!important;color:var(--lb-muted);box-shadow:0 2px 8px #0000001a!important;cursor:pointer;font-size:15px;}
.lbchat button.lbchat-tobottom:hover{color:var(--lb-ink);}
.lbchat button.lbchat-tobottom.is-live::after{content:'';position:absolute;top:1px;right:1px;width:6px;height:6px;border-radius:50%;background:var(--interactive-accent);animation:lbchatpulse 1s ease-in-out infinite;}
.lbchat button.lbchat-back{height:28px;padding:0 12px;border-radius:var(--lb-radius-pill)!important;border:1px solid var(--lb-line)!important;background:var(--lb-surface)!important;color:var(--lb-muted);box-shadow:0 2px 8px #0000001a!important;font-size:var(--lb-fs-small);cursor:pointer;}
.lbchat button.lbchat-back:hover{color:var(--lb-ink);}
.lbchat-floaters [hidden]{display:none!important;}
/* F5 目录：宽窗是对话列左边的一栏（绝对定位，无边框无底色，自己能滚但不画滚动条）；窄窗是页头「目录」按钮 + 弹出层 */
.lbchat-toc{position:absolute;top:0;bottom:0;width:176px;left:max(8px,calc(50% - 425px - 196px));overflow-y:auto;scrollbar-width:none;font-size:var(--lb-fs-small);color:var(--lb-muted);padding:2px 0 24px;box-sizing:border-box;}
.lbchat-toc::-webkit-scrollbar,.lbchat-tocpanel::-webkit-scrollbar{display:none;width:0;height:0;}
.lbchat-toc[hidden]{display:none;}
.lbchat-tochead{display:flex;align-items:center;justify-content:space-between;padding:0 8px 6px;color:var(--lb-faint);font-size:11.5px;}
.lbchat button.lbchat-toc-fold{font:inherit;font-size:13px;height:auto;padding:0 4px;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-faint);cursor:pointer;}
.lbchat-tocgrp{padding:4px 8px 6px;border-left:2px solid transparent;}
.lbchat-tocgrp.is-here{border-left-color:var(--lb-ink);color:var(--lb-ink);}
.lbchat-toc button,.lbchat-tocpanel button{font:inherit;font-size:var(--lb-fs-small);height:auto;border:0!important;box-shadow:none!important;background:transparent!important;color:inherit;cursor:pointer;padding:1px 0;text-align:left;}
.lbchat-toc button:hover,.lbchat-tocpanel button:hover{color:var(--interactive-accent);}
button.lbchat-toc-q{display:block;width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--lb-ink)!important;}
/* 1028 她：问题加粗、大一号（small → body）、墨色 */
.lbchat-toc button.lbchat-toc-q,.lbchat-tocpanel button.lbchat-toc-q{font-size:var(--lb-fs-body);font-weight:700;color:var(--lb-ink)!important;}
.lbchat-toc-tag{font-size:10.5px;color:var(--interactive-accent);margin-right:4px;}
.lbchat-toc-row{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;padding-left:12px;color:var(--lb-faint);}
button.lbchat-toc-h{max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11.5px!important;}
.lbchat-toc-row .lbchat-dot{display:inline-block;margin-left:4px;vertical-align:middle;}
.lbchat button.lbchat-tocbtn{font:inherit;font-size:var(--lb-fs-small);height:auto;padding:4px 0;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-muted);cursor:pointer;}
.lbchat button.lbchat-tocbtn[hidden]{display:none;}
.lbchat-tocpanel{position:fixed;width:300px;max-height:60vh;overflow-y:auto;scrollbar-width:none;background:var(--lb-surface);border:1px solid var(--lb-line);border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.22);padding:6px 4px;z-index:9999;font-size:var(--lb-fs-small);color:var(--lb-muted);}
/* ── 1015 第二批 ── */
/* 目录卡（先目录后展开）：无框，序号 + 标题（点开来源）+ 作者 + 来源类型小标；第二行命中点；右边「展开」 */
.lbchat-tocard{margin:12px 0 4px;padding:10px 0 4px;border-top:1px solid color-mix(in srgb,var(--lb-line) 70%,transparent);}
.lbchat-tocard-head{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin:0 0 6px;font-size:12.5px;color:var(--lb-muted);}
.lbchat-tocard-title{font-weight:600;color:var(--lb-ink);}
.lbchat-tocard-note{font-size:11.5px;color:var(--lb-faint);}
.lbchat .lbchat-tocard-head button.lbchat-tocard-all{margin-left:auto;color:var(--interactive-accent);}
.lbchat-tocard-list{list-style:none;margin:0;padding:0;}
.lbchat-tocard-group{margin:10px 0 2px;font-size:11.5px;color:var(--lb-faint);letter-spacing:.02em;}
.lbchat-tocard-item{display:flex;align-items:flex-start;gap:10px;padding:7px 2px;border-bottom:1px solid color-mix(in srgb,var(--lb-line) 55%,transparent);}
.lbchat-tocard-item:last-child{border-bottom:0;}
.lbchat-tocard-n{flex:none;min-width:1.4em;text-align:right;font-size:var(--lb-fs-small);line-height:1.75;color:var(--lb-faint);font-variant-numeric:tabular-nums;}
.lbchat-tocard-main{flex:1 1 auto;min-width:0;}
.lbchat-tocard-line{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;font-size:14px;line-height:1.6;}
.lbchat button.lbchat-tocard-name,.lbchat span.lbchat-tocard-name{font:inherit;font-size:14px;font-weight:600;color:var(--lb-ink);background:transparent!important;border:0!important;box-shadow:none!important;padding:0;height:auto;text-align:left;cursor:pointer;white-space:normal;}
.lbchat span.lbchat-tocard-name{cursor:default;}
.lbchat button.lbchat-tocard-name:hover{color:var(--interactive-accent);}
.lbchat-tocard-author{font-size:var(--lb-fs-small);color:var(--lb-muted);}
.lbchat-tocard-kind{font-size:10.5px;line-height:1.6;padding:0 6px;border-radius:var(--lb-radius-pill);color:var(--lb-muted);background:var(--background-modifier-hover);}
.lbchat-tocard-hit{font-size:12.5px;line-height:1.65;color:var(--lb-muted);margin-top:1px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
.lbchat .lbchat-tocard-item button.lbchat-tocard-expand{flex:none;align-self:center;border:1px solid var(--lb-line)!important;border-radius:var(--lb-radius-pill)!important;padding:0 10px!important;height:22px!important;line-height:20px;font-size:11.5px!important;color:var(--lb-muted);background:var(--lb-surface)!important;}
.lbchat .lbchat-tocard-item button.lbchat-tocard-expand:hover:not(:disabled){color:var(--lb-ink);border-color:var(--lb-muted)!important;}
.lbchat .lbchat-tocard-item button.lbchat-tocard-expand.is-done{color:var(--interactive-accent);border-color:color-mix(in srgb,var(--interactive-accent) 45%,transparent)!important;}
.lbchat button.lbchat-act:disabled{opacity:.45;cursor:default;}
.lbchat-tocard-suggest{margin-top:8px;font-size:var(--lb-fs-small);color:var(--lb-faint);}
/* 目录：1080–1242 时对话列往右让出左栏 */
.lbchat-bodywrap.is-tight{padding-left:188px;box-sizing:border-box;}
.lbchat-bodywrap.is-tight > .lbchat-toc{left:4px;}
/* 1028 她：目录里的帖子 / 条目 = 楷体、浅灰、行距松；序号斜体数字（样式集没有楷体变量，这里定一个局部的，兜底样式集衬线） */
.lbchat,.lbchat-tocpanel{--lbchat-kai:"KaiTi","STKaiti","Kaiti SC","BiauKai",var(--lb-font-serif);}
.lbchat button.lbchat-toc-h,.lbchat-tocpanel button.lbchat-toc-h{color:var(--lb-ink);}
.lbchat-toc button.lbchat-toc-item,.lbchat-tocpanel button.lbchat-toc-item{font-family:var(--lbchat-kai);color:var(--lb-faint);line-height:1.9;letter-spacing:.02em;}
.lbchat-toc-n,.lbchat-ftoc-n{font-family:var(--lb-font-num);font-style:italic;font-variant-numeric:var(--lb-num-feat,normal);margin-right:6px;}
/* 1026 floating-toc 复刻——尺寸照插件源码默认值（pkm-er/obsidian-floating-toc-plugin styles.css）：
   条目字号 0.7rem、行高 1.5rem、展开时每条 padding 0 1rem、面板 fit-content 最宽 18rem、不换行（长了省略号）；
   层级标 8px --text-muted；工具条图标 12px、按钮 padding 0 10px + 右边距 5px。她：要这个大小、透明——悬停 / 钉住都不铺底、不加边 */
.lbchat-bodywrap.has-ftoc{padding-left:44px;padding-right:44px;box-sizing:border-box;}
/* 1026 她：出了目录后底部输入框和对话列不对称——对话列左右各让 44（居中不变）；钉住时对话列往右让了一块，输入框跟着挪同样的半宽 */
.lbchat-bodywrap.is-ftoc-pin{padding-right:0;}
.lbchat.ftoc-pinned .lbchat-composer,.lbchat.ftoc-pinned .lbchat-ctlrow{transform:translateX(calc((18rem + 8px) / 2));}
.lbchat.ftoc-pinned .lbchat-composer{max-width:min(850px,calc(100% - 18rem - 8px));}
.lbchat.ftoc-pinned .lbchat-ctlrow{max-width:min(822px,calc(100% - 18rem - 36px));}
/* 1026 她：「浏览收藏 / 问收藏」上面那块空白不要——问收藏页所在笔记的阅读视图顶边距收掉 */
.lbchat{padding-top:4px!important;}
.markdown-preview-view:has(.lbchat){padding-top:4px!important;}
.markdown-preview-view:has(.lbchat) .markdown-preview-sizer{padding-top:0!important;min-height:0!important;}
.markdown-preview-view:has(.lbchat) .mod-header,.markdown-preview-view:has(.lbchat) .inline-title{display:none!important;}
.lbchat-toc.is-float{left:-18px!important;top:12px;bottom:auto;width:34px;max-height:calc(100% - 40px);overflow:hidden;padding:8px 4px;border:0;background:transparent;box-shadow:none;z-index:6;font-family:var(--font-interface);font-size:.7rem;color:var(--lb-ink);scrollbar-width:none;}
.lbchat-toc.is-float::-webkit-scrollbar{display:none;}
.lbchat-toc.is-float:hover,.lbchat-toc.is-float:focus-within,.lbchat-toc.is-float.is-pin{width:fit-content;min-width:6rem;max-width:18rem;overflow-y:auto;padding:.5rem 0 1.5rem;background:transparent;border:0;box-shadow:none;}
.lbchat-toc.is-float.is-pin{width:18rem;}
/* 1031 她：没钉住、悬停展开时恢复底色（压在正文上透明会叠字）；直角、细边、无阴影；钉住的仍透明 */
.lbchat-toc.is-float:not(.is-pin):hover,.lbchat-toc.is-float:not(.is-pin):focus-within{background:var(--lb-surface);border:0;border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.12);}
.lbchat-bodywrap.is-ftoc-pin{padding-left:calc(18rem + 8px);box-sizing:border-box;}
.lbchat-ftoc-bar{display:flex;align-items:center;padding:0 1rem 4px;}
.lbchat button.lbchat-ftoc-tool{width:auto;height:22px;padding:0 10px!important;margin-right:5px;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-muted);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;border-radius:4px!important;}
.lbchat button.lbchat-ftoc-tool:hover{color:var(--lb-ink);background:var(--background-modifier-hover)!important;}
.lbchat button.lbchat-ftoc-tool.is-on{color:var(--interactive-accent);}
.lbchat-ftoc-tool svg{width:12px;height:12px;display:block;}
.lbchat-ftoc-chev svg{width:.65em;height:.65em;display:block;}
.lbchat .lbchat-ftoc-search{width:calc(100% - 2rem);box-sizing:border-box;margin:0 1rem 4px;height:24px;font-size:.7rem;}
.lbchat-ftoc-list{display:flex;flex-direction:column;}
.lbchat-ftoc-item{display:flex;align-items:center;gap:2px;min-height:1.5rem;white-space:nowrap;padding:0 1rem;max-width:18rem;box-sizing:border-box;}
.lbchat-ftoc-item[hidden]{display:none!important;}
.lbchat-ftoc-item[data-level="2"]{padding-left:calc(1rem + 12px);}
.lbchat-ftoc-item[data-level="3"]{padding-left:calc(1rem + 24px);}
/* 1028 她：问题加粗大一号墨色；节标题墨色、缩一级；帖子楷体浅灰、行距松、比节标题再缩一级 */
.lbchat-ftoc-item.is-q > .lbchat-ftoc-text{font-size:var(--lb-fs-body);font-weight:700;color:var(--lb-ink);}
.lbchat-ftoc-item.is-post{padding-left:calc(1rem + 24px);}
.lbchat-ftoc-item.is-post > .lbchat-ftoc-text{font-family:var(--lbchat-kai);color:var(--lb-faint);line-height:1.9;letter-spacing:.02em;}
.lbchat-ftoc-item.is-post > .lbchat-ftoc-text:hover{color:var(--lb-muted);}
.lbchat-ftoc-chev{flex:none;width:12px;height:12px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;border-radius:3px;}
.lbchat-ftoc-chev:hover{background:var(--background-modifier-hover);}
.lbchat-ftoc-chev.is-empty{cursor:default;visibility:hidden;}
.lbchat-ftoc-text{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;padding:.25rem;border-radius:.5rem;cursor:pointer;color:var(--lb-ink);}
.lbchat-ftoc-text:hover{background:var(--background-modifier-hover);}
/* 1028 她：当前所在那一节不用紫色——左边一道 2px 墨色细线 + 字重 500（问题本身照旧粗） */
.lbchat-ftoc-item.is-here > .lbchat-ftoc-text{color:var(--lb-ink);box-shadow:inset 2px 0 0 var(--lb-ink);border-radius:0;}
.lbchat-ftoc-item.is-here:not(.is-q) > .lbchat-ftoc-text{font-weight:500;}
/* 收起时：只剩横线 */
.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-bar,.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-search{display:none;}
.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-item{min-height:16px;height:16px;padding:0;position:relative;}
.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-item > *{display:none;}
.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-item::before{content:'';position:absolute;left:4px;top:7px;height:2px;width:26px;border-radius:1px;background:var(--lb-muted);opacity:.55;}
.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-item[data-level="2"]::before{left:4px;width:22px;opacity:.45;}
.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-item[data-level="3"]::before{left:4px;width:18px;opacity:.38;}
.lbchat-toc.is-float:not(:hover):not(:focus-within):not(.is-pin) .lbchat-ftoc-item.is-here::before{background:var(--lb-ink);opacity:1;}
/* 「下一问」开关行：两个开关一行放不下就折行 */
.lbchat-followbar{flex-wrap:wrap;row-gap:2px;}
/* 已保存：Enter 存、作者小框、× 在标题行 */
.lbchat-arc-add{align-items:flex-end;}
.lbchat .lbchat-arc-input{min-height:38px;height:38px;resize:none;}
.lbchat .lbchat-arc-author{flex:0 0 7.5em;width:7.5em;min-width:0;border:0;border-bottom:1px solid var(--lb-line);border-radius:0;background:transparent!important;box-shadow:none!important;font:inherit;font-size:12.5px;color:var(--lb-muted);padding:6px 2px;}
.lbchat .lbchat-arc-author:focus{border-bottom-color:var(--interactive-accent);outline:none;}
.lbchat-arc-who{flex:none;font-size:var(--lb-fs-micro);line-height:1.6;padding:0 7px;border-radius:var(--lb-radius-pill);color:var(--interactive-accent);border:1px solid color-mix(in srgb,var(--interactive-accent) 40%,transparent);}
.lbchat-arc-head .lbchat-arc-del{flex:none;margin-left:0;opacity:0;color:var(--lb-faint);}
.lbchat-arc-item:hover .lbchat-arc-head .lbchat-arc-del,.lbchat-arc-head .lbchat-arc-del:focus-visible{opacity:1;}
@media (hover:none){.lbchat-arc-head .lbchat-arc-del{opacity:1;}}
/* mermaid 视口：图大于框时可拖、可缩放；放大看 = 铺满窗口 */
.lbchat-mmd{position:relative;overflow:hidden;max-height:62vh;margin:.4em 0 .9em;border-radius:var(--lb-radius);background:var(--lb-soft);cursor:grab;touch-action:none;user-select:none;}
.lbchat-mmd.is-drag{cursor:grabbing;}
.lbchat-mmd-stage{position:relative;z-index:0;transform-origin:0 0;padding:10px;will-change:transform;}
.lbchat-mmd-stage .mermaid{margin:0;}
.lbchat-mmd-stage svg{max-width:100%;height:auto;}
.lbchat-mmd-bar{position:absolute;z-index:2;right:6px;top:6px;display:flex;gap:4px;opacity:0;transition:opacity .12s;}
.lbchat-mmd:hover .lbchat-mmd-bar,.lbchat-mmd.is-moved .lbchat-mmd-bar,.lbchat-mmd.is-full .lbchat-mmd-bar,.lbchat-mmd:focus-within .lbchat-mmd-bar{opacity:1;}
@media (hover:none){.lbchat-mmd-bar{opacity:1;}}
.lbchat .lbchat-mmd button.lbchat-mmd-btn{font:inherit;font-size:11.5px;height:24px;min-width:24px;padding:0 7px;border-radius:6px!important;border:1px solid var(--lb-line)!important;background:var(--lb-surface)!important;box-shadow:none!important;color:var(--lb-muted);cursor:pointer;}
.lbchat .lbchat-mmd button.lbchat-mmd-btn:hover{color:var(--lb-ink);}
.lbchat-mmd.is-full{position:fixed;inset:24px;z-index:9998;max-height:none;background:var(--lb-surface);border:1px solid var(--lb-line);box-shadow:0 12px 40px rgba(0,0,0,.28);}
.lbchat-mmd.is-full .lbchat-mmd-stage svg{max-width:none;}
/* 1020 输入框上方一行：左「追问 · 新问题」（1028 改名），右「收起来源 · 清空上下文」；两个词并排的开关（选中的加深 + 下划线） */
.lbchat-ctlrow{flex:none;width:100%;max-width:850px;margin:10px auto -16px;box-sizing:border-box;display:flex;align-items:center;gap:14px;padding:0 14px;font-size:var(--lb-fs-small);color:var(--lb-faint);}
.lbchat-ctlrow .lbchat-followbar{flex:1 1 auto;min-width:0;width:auto;max-width:none;margin:0;padding:0;}
.lbchat-ctlrow .lbchat-srcbar{flex:none;width:auto;max-width:none;margin:0;padding:0;gap:12px;}
.lbchat-clearbox{flex:none;}
.lbchat-clearbox[hidden]{display:none;}
.lbchat-seg{display:inline-flex;align-items:baseline;gap:4px;}
.lbchat-seg-dot{color:var(--lb-faint);}
.lbchat button.lbchat-seg-opt{font:inherit;font-size:var(--lb-fs-small);height:auto;padding:0 1px 2px;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-faint);cursor:pointer;border-radius:0!important;border-bottom:1.5px solid transparent!important;}
.lbchat button.lbchat-seg-opt:hover{color:var(--lb-muted);}
.lbchat button.lbchat-seg-opt.is-on{color:var(--lb-ink);font-weight:600;border-bottom-color:currentColor!important;cursor:default;}
.lbchat-modebox{flex:none;display:inline-flex;align-items:center;margin-right:2px;}
.lbchat-modebox .lbchat button.lbchat-seg-opt,.lbchat-modebox button.lbchat-seg-opt{font-size:13px!important;}
@media(max-width:700px){.lbchat-ctlrow{padding:0 8px;gap:8px;flex-wrap:wrap;}}
/* ── 1020 陈列版（技能 layout: board）：一份陈列目录。细线分隔、不套框不加阴影；左封面右文字，窄屏封面缩小 ── */
.lbboard{display:flex;flex-direction:column;gap:22px;margin:2px 0 6px;}
.lbboard-head{border-bottom:1.5px solid var(--lb-ink);padding-bottom:10px;}
.lbboard-title{font-family:var(--font-text);font-size:1.45em;font-weight:700;line-height:1.25;letter-spacing:.01em;}
.lbboard-lead{margin-top:6px;font-size:13px;line-height:1.65;color:var(--lb-muted);}
.lbboard-cat{display:flex;align-items:baseline;gap:8px;font-size:13px;font-weight:600;letter-spacing:.04em;color:var(--lb-ink);padding-bottom:6px;border-bottom:1px solid var(--lb-line);}
.lbboard-n{font-size:var(--lb-fs-micro);font-weight:400;color:var(--lb-faint);font-variant-numeric:tabular-nums;}
.lbboard-desc{margin:6px 0 2px;font-size:12.5px;line-height:1.6;color:var(--lb-muted);}
.lbboard-top{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:14px 16px;margin-top:10px;}
.lbboard-topcard{display:flex;flex-direction:column;gap:5px;min-width:0;}
.lbboard-topcard .lbboard-cover{width:100%;height:auto;aspect-ratio:3/4;}
.lbboard-topcard .lbboard-name{font-size:var(--lb-fs-body);}
.lbboard-topwhy{font-size:var(--lb-fs-small);line-height:1.55;color:var(--lb-muted);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;}
.lbboard-row{display:flex;gap:14px;align-items:flex-start;padding:12px 0;border-bottom:1px solid color-mix(in srgb,var(--lb-line) 60%,transparent);}
.lbboard-row:last-child{border-bottom:0;}
.lbboard-cover{flex:none;width:84px;height:112px;border-radius:6px;overflow:hidden;background:var(--background-modifier-hover);display:flex;align-items:center;justify-content:center;}
.lbboard-cover img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .2s;}
.lbboard-cover.is-empty span{font-size:var(--lb-fs-micro);color:var(--lb-faint);padding:0 6px;text-align:center;line-height:1.4;}
.lbboard .is-link{cursor:pointer;border-radius:var(--lb-radius);transition:background .12s;}
.lbboard .is-link:hover{background:var(--background-modifier-hover);}
.lbboard .is-link:hover .lbboard-cover img{transform:scale(1.03);}
.lbboard .is-link:focus-visible{outline:2px solid var(--interactive-accent);outline-offset:2px;}
.lbboard-row.is-link{margin:0 -8px;padding-left:8px;padding-right:8px;}
.lbboard-topcard.is-link{padding:6px;margin:-6px;}
.lbchat-toc-board{display:flex;flex-direction:column;align-items:flex-start;gap:1px;margin:2px 0 4px 14px;}
.lbchat button.lbchat-toc-h.lbchat-toc-cat,.lbchat-tocpanel button.lbchat-toc-h.lbchat-toc-cat{color:var(--lb-ink);margin-top:3px;}
.lbchat button.lbchat-toc-h.lbchat-toc-sub,.lbchat-tocpanel button.lbchat-toc-h.lbchat-toc-sub{padding-left:14px!important;font-family:var(--lbchat-kai);color:var(--lb-faint);line-height:1.9;letter-spacing:.02em;}
.lbboard-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px;}
.lbboard-line{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;}
.lbboard-name{font-weight:600;font-size:14.5px;line-height:1.4;color:var(--lb-ink);}
.lbboard-url{font-family:var(--font-monospace);font-size:11.5px;color:var(--interactive-accent);word-break:break-all;}
.lbboard-text{font-size:13px;line-height:1.65;color:var(--lb-ink);}
.lbboard-text.is-why{color:var(--lb-ink);}
.lbboard-lab{display:inline-block;margin-right:6px;font-size:10.5px;letter-spacing:.06em;color:var(--lb-faint);}
.lbboard-text.is-why .lbboard-lab{color:var(--interactive-accent);}
.lbboard-src{font-size:11.5px;color:var(--lb-faint);line-height:1.6;}
.lbchat button.lbboard-srclink{font:inherit;font-size:11.5px;height:auto;padding:0;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-muted);cursor:pointer;}
.lbchat button.lbboard-srclink:hover{color:var(--interactive-accent);}
.lbboard-rest{margin-top:4px;}
.lbboard-cover.is-ghost{height:1px;background:transparent;visibility:hidden;}
.lbboard-row.is-thin{padding-top:8px;padding-bottom:8px;align-items:center;}
.lbboard-row.is-thin .lbboard-cover:not(.is-ghost){width:56px;height:74px;}
.lbboard-row.is-thin .lbboard-cover.is-ghost{width:56px;}
.lbboard-chips{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;line-height:1.6;}
.lbboard-chip{display:inline-flex;align-items:baseline;gap:6px;}
.lbboard-chip .lbboard-name{font-size:14px;}
.lbboard-chipnote{font-size:var(--lb-fs-small);color:var(--lb-muted);}
.lbboard-chipsep{color:var(--lb-faint);}
.lbboard-jump{cursor:pointer;border-radius:4px;}
.lbboard-jump:hover{text-decoration:underline;text-decoration-color:var(--lb-faint);text-underline-offset:3px;}
.lbboard-topbody{display:flex;flex-direction:column;gap:5px;min-width:0;}
.lbboard-topcard.is-multi{grid-column:span 2;flex-direction:row;align-items:flex-start;gap:12px;}
.lbboard .lbboard-topcard.is-multi .lbboard-cover{width:calc(50% - 8px);flex:none;}
.lbboard-topcard.is-multi .lbboard-topbody{flex:1 1 auto;}
.lbboard-topitem + .lbboard-topitem{margin-top:6px;padding-top:6px;border-top:1px dashed var(--lb-line);}
@media (max-width:520px){.lbboard-row .lbboard-cover{width:64px;height:86px;}.lbboard-top{grid-template-columns:repeat(2,minmax(0,1fr));}}
/* ── 1020 输入框照 Codex：灰色窄条（追问 · 新问题 / 收起来源 · 清空上下文）连在白色输入卡顶上；输入卡里上面输入、下面一排工具 ── */
.lbchat .lbchat-composer{flex-direction:column;align-items:stretch;gap:2px;padding:12px 12px 10px 16px;border-radius:22px;position:relative;z-index:1;box-shadow:0 4px 18px #00000012;margin-top:0;}
.lbchat .lbchat-search{flex:none;width:100%;height:44px;min-height:44px;padding:6px 2px!important;font-size:14.5px;}
.lbchat-cbar{display:flex;align-items:center;justify-content:space-between;gap:10px;}
.lbchat-cbar-left,.lbchat-cbar-right{display:flex;align-items:center;gap:8px;min-width:0;}
.lbchat .lbchat-cbar .lbchat-modebox{margin:0;}
.lbchat .lbchat-cbar .lbchat-model{max-width:150px;font-size:13px;color:var(--lb-muted);}
/* 1026 她：「Sonnet」离发送键太远——下拉框按文字宽度收窄、靠右贴着按钮 */
.lbchat .lbchat-cbar .lbchat-model{display:none!important;}
/* 1026 她：模型按钮（胶囊）+ 上拉卡片，照 Codex 的样子；按钮和发送键之间留开一点 */
/* 1026 她：模型名照原来透明的样子——不铺灰底、不要箭头；和发送键的间距 = 输入文字到卡片左边框的距离 */
.lbchat button.lbchat-modelbtn{display:inline-flex;align-items:center;height:32px;padding:0!important;margin-right:13px;border:0!important;box-shadow:none!important;border-radius:0!important;background:transparent!important;color:var(--lb-muted);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;}
.lbchat button.lbchat-modelbtn:hover{color:var(--lb-ink);}
.lbchat button.lbchat-modelbtn[hidden]{display:none!important;}
.lbchat-modelpop{position:fixed;z-index:9999;width:260px;max-height:60vh;overflow:auto;padding:8px 6px;box-sizing:border-box;border-radius:16px;background:var(--lb-surface);border:1px solid var(--lb-line);box-shadow:0 12px 36px rgba(0,0,0,.16);font-family:var(--font-interface);font-size:14px;}
.lbchat-modelpop-title{padding:6px 12px 8px;color:var(--lb-faint);font-size:13px;}
.lbchat-modelpop-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 12px;border-radius:10px;cursor:pointer;color:var(--lb-ink);}
.lbchat-modelpop-item:hover{background:var(--background-modifier-hover);}
.lbchat-modelpop-item.is-off .lbchat-modelpop-name{color:var(--lb-muted);}
.lbchat-modelpop-sub{margin-left:8px;font-size:11.5px;color:var(--lb-faint);}
.lbchat-modelpop-check{flex:none;width:16px;text-align:center;color:var(--lb-ink);}
/* 1026 她：提问气泡底下一排小图标（复制 / 重来 / 编辑），悬停才出现；气泡样式挪到里层，外层只管排版 */
.lbchat .lbchat-user.is-wrapped{background:transparent!important;padding:0!important;border-radius:0!important;display:flex;flex-direction:column;align-items:flex-end;gap:2px;}
.lbchat .lbchat-user.is-wrapped > .lbchat-ububble{background:var(--lb-soft);padding:9px 15px;border-radius:16px 16px 4px 16px;max-width:100%;box-sizing:border-box;}
.lbchat-uacts{display:flex;gap:2px;opacity:0;transition:opacity .12s;}
.lbchat .lbchat-user:hover .lbchat-uacts,.lbchat-uacts:focus-within{opacity:1;}
.lbchat button.lbchat-uact{width:26px;height:24px;padding:0!important;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-faint);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;border-radius:6px!important;}
.lbchat button.lbchat-uact:hover{color:var(--lb-ink);background:var(--background-modifier-hover)!important;}
.lbchat-uact svg{width:15px;height:15px;display:block;}
/* 1026 她：输入卡右边距——发送键别贴着卡片边 */
.lbchat .lbchat-composer{padding-right:14px;}
.lbchat .lbchat-cbar .lbchat-cbar-right{gap:6px;}
/* 1026 她：「LER&FABLE / 全部 N 篇 · 更新…」标题块放回来（之前隐藏过，又要回来了） */
.lbchat .lbchat-cbar button.lbchat-send{width:34px;height:34px;}
.lbchat-ctlrow{width:calc(100% - 28px);max-width:822px;margin:14px auto -14px;padding:8px 18px 22px;border-radius:16px 16px 0 0;background:var(--lb-soft);border:1px solid var(--lb-line);border-bottom:0;font-size:12.5px;}
.lbchat-ctlrow:not(:has(> :not([hidden]))){display:none;}
.lbchat-ctlrow + .lbchat-composer{margin-top:0;}
/* 1101 作者「屏幕小，这个对话框就很臃肿」：窗口矮（≤ 860px）或窄（≤ 1000px）时压成一行——输入框和「回答 · 报告 / 模型 / 发送」同一排，
   上面那条「追问 · 新问题 / 收起来源」薄一点；打字超过一行（.is-multi）照旧上下两排。很窄（≤ 560px）时只压边距，不并成一行 */
@media (max-height: 860px), (max-width: 1000px) {
  .lbchat .lbchat-ctlrow{margin-top:8px;margin-bottom:-12px;padding:5px 16px 17px;font-size:12px;}
  .lbchat .lbchat-composer{padding:6px 8px 6px 16px;border-radius:20px;margin-bottom:10px;}
  .lbchat .lbchat-composer:not(.is-multi):not(.has-scope):not(.has-edit){flex-direction:row;align-items:center;gap:8px;}
  .lbchat .lbchat-composer:not(.is-multi):not(.has-scope):not(.has-edit) .lbchat-search{flex:1 1 auto;min-width:0;width:auto;height:36px;min-height:36px;}
  .lbchat .lbchat-composer:not(.is-multi):not(.has-scope):not(.has-edit) .lbchat-cbar{flex:none;}
  .lbchat .lbchat-composer .lbchat-send{height:32px;}
}
@media (max-width: 560px) {
  .lbchat .lbchat-composer:not(.is-multi){flex-direction:column;align-items:stretch;}
  .lbchat .lbchat-composer:not(.is-multi) .lbchat-search{width:100%;}
}
.lbchat-tocfab{position:absolute;left:0;top:14px;z-index:6;writing-mode:vertical-rl;letter-spacing:.2em;padding:12px 5px!important;height:auto!important;font-size:var(--lb-fs-small)!important;border-radius:0 10px 10px 0!important;border:1px solid var(--lb-line)!important;border-left:0!important;background:var(--lb-soft)!important;color:var(--lb-muted)!important;box-shadow:none!important;cursor:pointer;}
.lbchat-tocfab:hover{color:var(--lb-ink)!important;}
.lbchat-tocfab[hidden]{display:none!important;}
.lbchat-tocpanel.is-side{max-height:70vh;}
/* 1026 她：大标题和目录页同一份样式（lb-page-lib 的 brandCss），放在最后、选择器带 .lbchat，盖过上面旧的 .lbchat-title 字体 / 字号 */
${LB.brandCss('.lbchat .lbchat-title', '.lbchat .lbchat-engr')}
/* 1031 她：页头压成一行——左小字标、中间三个分页、右边对话 / 已保存 + 历史 + …；「全部 N 篇 · 更新」不占行，悬停字标才看到（数据格式提醒照常露出） */
.lbchat .lbchat-head{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:8px 18px;margin:0 0 14px;}
.lbchat .lbchat-titleblock{grid-column:1;grid-row:1;width:auto;align-items:flex-start;gap:0;}
.lbchat .lbchat-title{font-size:18px;cursor:default;}
.lbchat .lbchat-sub:not(.is-warn){display:none;}
.lbchat .lbchat-head .lb-page-nav{grid-column:2;grid-row:1;justify-self:start;padding:3px;}
.lbchat .lbchat-head .lb-page-nav button{padding:5px 12px;}
.lbchat .lbchat-tools{grid-column:3;grid-row:1;flex-wrap:nowrap;gap:8px;}
.lbchat .lbchat-head .lb-manage{width:32px;height:32px;font-size:20px!important;}
@media(max-width:560px){.lbchat .lbchat-head{grid-template-columns:1fr auto;}.lbchat .lbchat-head .lb-page-nav{grid-column:1/-1;grid-row:2;}.lbchat .lbchat-tools{grid-column:2;}}
/* 1101 设计交接包 §1「页头」：目录 / 问收藏 / Wiki 三页同一个——字标 + ＋ ｜ 空间切换胶囊 ｜ 右边「已保存」· 历史 · ···，下面一道 1px 墨线，铺满整页宽 */
${LB.siteHeaderCss()}
.lbchat .lbchat-head{display:flex;flex-direction:row;flex-wrap:wrap;justify-content:flex-start;align-items:center;gap:16px 40px;width:auto;max-width:none;box-sizing:border-box;margin:0 0 18px;padding:28px 0 22px;border-bottom:1px solid var(--lb-line);text-align:left;}
/* 1101 作者：问收藏不要页头——字标不显示、没有线；右上角一排：浏览收藏 / Wiki（白底浅阴影小长方形）· 已保存 · 历史 · ··· */
.lbchat .lbchat-head{justify-content:flex-end;gap:8px 14px;padding:10px 0 0;margin:0 0 8px;border-bottom:0;}
.lbchat .lbchat-head > .lbchat-titleblock{display:none;}
.lbchat .lbchat-head > .lbchat-tools{margin-left:0;}
.lbchat .lbchat-jumps{flex:none;display:inline-flex;gap:8px;padding:0;background:transparent;}
.lbchat .lbchat-jumps button{font-size:14px!important;font-family:var(--lb-font-title),var(--lb-font-serif)!important;background:var(--lb-surface)!important;color:var(--lb-ink);box-shadow:0 1px 4px #0000000c!important;font-weight:500;}
.lbchat .lbchat-jumps button:hover{box-shadow:0 2px 8px #00000018!important;}
.lbchat .lbchat-titleblock{display:flex;flex-direction:row;flex-wrap:wrap;align-items:center;gap:2px;width:auto;max-width:100%;}
.lbchat .lbchat-head > .lbchat-sub{flex-basis:100%;margin:-6px 0 0;text-align:left;}
.lbchat .lbchat-titlerow{display:flex;align-items:center;}
.lbchat .lbchat-title{font-size:44px;line-height:1.02;cursor:default;}
.lbchat .lbchat-tools{margin-left:auto;display:flex;align-items:center;flex-wrap:nowrap;gap:2px;}
.lbchat .lbchat-tools button.lbchat-tab{margin-right:14px;padding:4px 0;border-bottom:0!important;font:400 13px/1.2 var(--lb-font-body)!important;color:var(--lb-muted);}
.lbchat .lbchat-tools button.lbchat-tab.is-on{color:var(--lb-ink);font-weight:600;}
.lbchat .lbchat-tools .lbchat-hist,.lbchat .lbchat-head .lb-manage{width:44px!important;height:44px!important;padding:0!important;border:0!important;border-radius:999px!important;background:transparent!important;box-shadow:none!important;display:grid;place-items:center;color:var(--lb-ink);}
.lbchat .lbchat-tools .lbchat-hist:hover,.lbchat .lbchat-head .lb-manage:hover{background:var(--lb-soft)!important;}
.lbchat .lbchat-tools .lbchat-hist svg{width:20px;height:20px;}
@media(max-width:760px){.lbchat .lbchat-title{font-size:30px;}.lbchat .lbchat-head{gap:12px;padding:18px 0 14px;}}
.lbchat-bodywrap > .lbchat-toc.is-float{left:max(4px,calc(50% - 465px))!important;}
.lbchat-bodywrap.is-ftoc-pin{justify-content:flex-start;padding-left:max(316px,calc(50% - 269px));padding-right:max(16px,calc(50% - 581px));}
.lbchat-bodywrap.is-ftoc-pin > .lbchat-toc.is-float{left:max(4px,calc(50% - 581px))!important;}
.lbchat button.lbchat-tab[hidden]{display:none!important;}
/* 有目录（没钉住）时：输入框和上面那几条也只占正文那一栏（窄窗时以前比正文宽出一截） */
.lbchat:has(> .lbchat-bodywrap.has-ftoc) > :is(.lbchat-composer,.lbchat-srcbar,.lbchat-queue,.lbchat-bgbar,.lbchat-cfgbar,.lbchat-ro){width:auto;max-width:850px;margin-left:max(44px,calc(50% - 425px));margin-right:max(44px,calc(50% - 425px));}
.lbchat.ftoc-pinned:has(> .lbchat-bodywrap.has-ftoc) > :is(.lbchat-composer,.lbchat-srcbar,.lbchat-queue,.lbchat-bgbar,.lbchat-cfgbar,.lbchat-ro){transform:none;width:auto;max-width:850px;margin-left:max(316px,calc(50% - 269px));margin-right:max(16px,calc(50% - 581px));}
/* 1101：输入框上面那块灰底「追问 · 新问题」比输入框左右各缩 14px（以前窄窗时输入框跟着正文收窄了、灰条没跟，两边各伸出一截） */
.lbchat:has(> .lbchat-bodywrap.has-ftoc) > .lbchat-ctlrow{width:auto;max-width:822px;margin-left:max(58px,calc(50% - 411px));margin-right:max(58px,calc(50% - 411px));}
.lbchat.ftoc-pinned:has(> .lbchat-bodywrap.has-ftoc) > .lbchat-ctlrow{transform:none;width:auto;max-width:822px;margin-left:max(330px,calc(50% - 255px));margin-right:max(30px,calc(50% - 567px));}
/* 1031 她：Ctrl + 加号 / 减号（Ctrl + 滚轮）调问答区的字——只缩放对话那一列，页头和输入框不动 */
/* 1101 自查：缩放加在对话列里面那一层，不加在滚动的那一层（滚动位置 / 跳到某一问按的是不缩放的坐标） */
.lbchat .lbchat-body > *{zoom:var(--lbchat-zoom,1);}
/* 1026 第三轮（她录屏 04 / 05 / 06）：问这篇小条、生成状态、后台在答、报告顶上的动作、存上之后的「已保存 · 打开」、右栏证据条 */
.lbchat .lbchat-scopechip,.lbchat .lbchat-editchip{display:flex;align-items:center;gap:6px;align-self:flex-start;max-width:100%;margin:0 0 4px;padding:2px 4px 2px 10px;border-radius:var(--lb-radius-pill);background:var(--lb-soft);font-size:12.5px;line-height:1.6;color:var(--lb-muted);}
.lbchat .lbchat-scopechip[hidden],.lbchat .lbchat-editchip[hidden]{display:none;}
.lbchat-scopechip-tag{flex:none;color:var(--lb-faint);}
.lbchat-editchip-text{min-width:0;max-width:42ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--lb-ink);}
.lbchat .lbchat-scopechip button.lbchat-scopechip-title{font:inherit;min-width:0;max-width:46ch;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:0;height:auto;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-ink);font-weight:600;cursor:pointer;}
.lbchat .lbchat-scopechip button.lbchat-scopechip-title:hover{color:var(--link-color);text-decoration:underline;}
.lbchat .lbchat-scopechip button.lbchat-scopechip-x,.lbchat .lbchat-editchip button.lbchat-scopechip-x{font:inherit;width:20px;height:20px;padding:0;border-radius:50%!important;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-faint);cursor:pointer;}
.lbchat .lbchat-scopechip button.lbchat-scopechip-x:hover,.lbchat .lbchat-editchip button.lbchat-scopechip-x:hover{color:var(--lb-ink);background:var(--background-modifier-hover)!important;}
.lbchat button.lbchat-scopetag{font:inherit;font-size:var(--lb-fs-micro);height:auto;padding:0;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-faint);cursor:pointer;display:block;margin:0 0 2px;}
.lbchat button.lbchat-scopetag:hover{color:var(--link-color);}
.lbchat-elapsed{color:var(--lb-faint);font-variant-numeric:tabular-nums;}
.lbchat-genstat{display:flex;align-items:center;gap:8px;margin:0 0 8px;font-size:12.5px;color:var(--lb-muted);}
.lbchat-bgbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;max-width:850px;width:100%;box-sizing:border-box;margin:0 auto 6px;padding:4px 14px;font-size:12.5px;color:var(--lb-muted);}
.lbchat-bgbar[hidden]{display:none;}
.lbchat-bgbar-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
/* 1028 她：报告操作条在最下面（来源之后），上边一道细线、下边不要线 */
.lbchat .lbchat-actions-report{margin:14px 0 0;padding-top:8px;border-top:1px solid var(--lb-line);border-bottom:0;flex-wrap:wrap;row-gap:6px;}
.lbchat-savedtag{display:inline-flex;align-items:center;font-size:var(--lb-fs-small);color:var(--lb-muted);}
.lbchat-savedtag[hidden]{display:none;}
.lbchat .lbchat-answer.is-report{font-size:15px;line-height:1.85;}
.lbchat .lbchat-answer.is-report .lbboard-text{font-size:14px;}
.lbchat .lbchat-answer.is-report .lbboard-desc,.lbchat .lbchat-answer.is-report .lbboard-lead{font-size:var(--lb-fs-body);}
.lbchat .lbchat-answer.is-report .lbboard-cat{font-size:14px;}
.lbchat .lbchat-answer.is-report .lbboard-src{font-size:12.5px;}
.lbchat .lbchat-answer.is-report h1,.lbchat .lbchat-answer.is-report h2,.lbchat .lbchat-answer.is-report h3,.lbchat .lbboard-sec{scroll-margin-top:12px;}
.lbchat button.lbchat-cite.is-on{outline:1.5px solid var(--interactive-accent);outline-offset:1px;}

`);

const host = LB.mountHost('lbchat-host');
const wrap = host.createEl('div', { cls: 'lbchat' });
// Size against the actual Obsidian pane, not the entire screen (tabs/toolbars
// and pane offsets otherwise push the composer below the visible area).
// 1026 她：输入框没固定在页底、跟着乱动——外层阅读视图被滚动过（或页头高度变了）时高度没重算。现在：外层一滚就拉回顶、重算；
// 页头尺寸变了也重算。问收藏页自己不该整页滚，滚的是里面的对话区。
let outerScroller = root.closest('.markdown-preview-view, .cm-scroller');
// 1026 她：其他笔记页滚不动了——Obsidian 同一个标签页换到别的笔记时复用这个滚动区，页面卸载没及时跑的话，下面的监听还在把它拉回顶。
// 现在只在问收藏页还挂在这个滚动区里时才管；不在了立刻摘掉监听、什么都不动。
const chatAlive = () => root.isConnected && !!outerScroller && outerScroller.contains(root);
const fitPane = () => { if (outerScroller && !chatAlive()) { dropOuter(); return; } if (outerScroller && outerScroller.scrollTop > 0) outerScroller.scrollTop = 0; const viewport = root.closest('.workspace-leaf-content') || (pane && ['auto', 'scroll', 'hidden'].includes(getComputedStyle(pane).overflowY) ? pane : null); const bottom = Math.min(window.innerHeight, viewport?.getBoundingClientRect().bottom || window.innerHeight); wrap.style.height = Math.max(240, bottom - wrap.getBoundingClientRect().top - 16) + 'px'; };
let resizeObserver = null, dropOuter = () => {};
// 盯外层滚动区 + 页面尺寸：第一次运行和每次挂回新视图（rebindRoot）各接一次，先摘旧的
function watchPane() {
  try { dropOuter(); } catch {}
  const ro = new ResizeObserver(fitPane); ro.observe(pane || document.documentElement);
  try { if (head) ro.observe(head); } catch {}
  resizeObserver = ro;
  const sc = outerScroller;
  const onOuter = () => { if (!chatAlive()) { dropOuter(); return; } requestAnimationFrame(fitPane); };
  sc?.addEventListener('scroll', onOuter, { passive: true });
  dropOuter = () => { try { sc?.removeEventListener('scroll', onOuter); } catch {} try { ro.disconnect(); } catch {} if (resizeObserver === ro) resizeObserver = null; dropOuter = () => {}; };
}
LB.onUnload(() => dropOuter());
function rebindRoot() {
  const next = LB.container;
  if (!next || next === root) return false;
  root = next;
  pane = root.closest?.('.markdown-preview-view, .markdown-source-view') || null;
  if (pane) pane.classList.add('lb-chatpage');
  outerScroller = root.closest?.('.markdown-preview-view, .cm-scroller') || null;
  watchPane();
  requestAnimationFrame(fitPane);
  return true;
}
let head = null;
watchPane();
requestAnimationFrame(fitPane);
head = wrap.createEl('div', { cls: 'lbchat-head' });
const titleBlock = head.createEl('div', { cls: 'lbchat-titleblock' });
const titleRow = titleBlock.createEl('div', { cls: 'lbchat-titlerow' });
// 1023：标题和目录页同一个来源（插件设置 catalogTitle，空 = Collections）；目录页「管理 → 改标题」广播 catalog-prefs 时就地换
// 1026 她：字体 / 样式 / 文字都和目录页同一份（LB.brandTitle / brandCss / brandFontCss，在 lb-page-lib），别在这里另写
const chatTitle = LB.brandTitle(titleRow, 'lbchat-title', 'lbchat-engr');
lbEvent(app.workspace.on('link-brain:catalog-prefs', () => chatTitle.set()));
// 1101 作者：问收藏标题旁不要 ＋（设计稿三页都有，这一页不要；导入在浏览收藏页）
// 1101 作者：问收藏不要页头（COLLECTIONS 不显示）——右上角只写要跳过去的那两页，白底 + 浅阴影的小长方形（以前 .lb-page-nav 当前页那个样子）
{ const jumps = head.createEl('nav', { cls: 'lb-page-nav lbchat-jumps' });
  for (const [role, label] of [['catalog', '浏览收藏'], ['wiki', 'WIKI']]) {
    const b = jumps.createEl('button', { text: label }); b.type = 'button';
    b.onclick = () => { const p = provider(); if (typeof p?.openLibraryPage === 'function') p.openLibraryPage(role); else LB.openPage(role); };
  }
  LB.portalJump(jumps); }
const tools = head.createEl('div', { cls: 'lbchat-tools' });
try { resizeObserver?.observe(head); } catch {}
let clearBtn = null;
const paintClear = () => { if (clearBtn) clearBtn.disabled = (isBusy() && liveHere() && session.private) || !session.turns.length; };
const sub = titleBlock.createEl('div', { cls: 'lbchat-sub' });
// F4-chat：和目录页同一个「真实数据更新时间」（LB.dataUpdatedAt）
function paintSub() {
  const at = LB.dataUpdatedAt(data);
  const d = at ? new Date(at) : null;
  // 1025 开源前 P0：目录数据格式和页面对不上（旧数据 / 旧插件）——和目录页同一句话
  const schemaWhy = LB.schemaIssue(data);
  const tail = schemaWhy ? ` · ${schemaWhy}` : '';
  // 1023：问收藏搜的是全部（含 Fable 收的、TG 发来的），写明「全部」，和目录页「N 篇 · 全部 M」对得上
  sub.classList.toggle('is-warn', !!schemaWhy);   // 1026：标题块平时不显示，只有数据格式对不上的提醒才露出来
  const txt = (!d || isNaN(d)) ? `全部 ${items.length} 篇${tail}` : `全部 ${items.length} 篇 · 更新 ${d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}${tail}`;
  sub.setText(txt); chatTitle.box.title = txt;   // 1031：字标上悬停看篇数 / 更新时间
}
paintSub();
head.append(sub);   // 1101：数据格式提醒单独一行放在页头最下面（放在字标旁边会把页头撑宽）
// 1101：页面切换改成页头里的空间切换胶囊（LB.spaceSwitch，上面）；「···」放最右（tabs 建好后挪过去）
const manage = readOnly ? null : tools.createEl('button', { cls: 'lb-manage', text: '…' });
if (manage) manage.onclick = e => provider()?.openAISettingsMenu(e);
// ⑤ 历史入口（时钟）：点开 = 全部历史对话，按天分组，点一行恢复；可多选删除；顶上「隐私模式」开关
const histBtn = tools.createEl('button', { cls: 'lbchat-hist', attr: { 'aria-label': '历史对话', title: '历史对话（按天，点一段恢复）' } });
histBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l3.5 2"/></svg>';
histBtn.onclick = e => { e?.stopPropagation?.(); toggleHistory(histBtn); };
// A11：页顶一行只读说明
if (readOnly) wrap.createEl('div', { cls: 'lbchat-ro', text: LB.mobile ? '手机上可以看历史问答；提问、导出、来源窗格要在电脑上用' : 'Link Brain Actions 插件没启用，这页只能看' });
const composer = wrap.createEl('form', { cls: 'lbchat-composer' });
// 0926 Owner：输入框照 Codex 的样子——左「+」、灰字提示（设置里可改）、右边模型下拉 + 麦克风 + 圆形发送。
const cfg = () => provider()?.settings || {};
const queueEl = wrap.createEl('div', { cls: 'lbchat-queue' });
// 1026：她切去了别的一段（历史 / 清空开新段）时，后台那一问还在答——输入框上面一行说一声，「回去看」回到那段接着看出字
const bgBar = wrap.createEl('div', { cls: 'lbchat-bgbar' }); bgBar.hidden = true;
const search = composer.createEl('textarea', { cls: 'lbchat-search' });
search.rows = 1; search.value = typeof pageState.draft === 'string' ? pageState.draft : (session.draft || '');
// 1026 她（问这篇「最好不要这样写」，验收：来源准确固定为该篇）：选定的这一篇做成输入框里的一枚小条「只问这篇 · 标题 ×」，
// 标题点了在右侧打开这篇；原先那行字在输入框上面、标题挤进灰色提示里，看不清问的是哪篇
const scopeChip = createDiv({ cls: 'lbchat-scopechip' }); scopeChip.hidden = true;
const editChip = createDiv({ cls: 'lbchat-editchip' }); editChip.hidden = true;
composer.insertBefore(scopeChip, search);
composer.insertBefore(editChip, search);
// 1020 她：「回答 · 报告」放模型下拉旁边；选报告 = 这一问起出陈列版（问题前加 /报告 发给后端，见 ask.REPORT_MARK），切回来为止
const modeBox = composer.createEl('span', { cls: 'lbchat-modebox' });
function paintAnswerMode() {
  modeBox.empty();
  if (readOnly) return;
  segSwitch(modeBox, 'lbchat-answermode', [['answer', '回答', '照常回答'], ['report', '报告', '出陈列版报告：分类、每条配出处帖封面、网址和可以借鉴的点']],
    prefs.report ? 'report' : 'answer', async key => { prefs.report = key === 'report'; paintAnswerMode(); try { await savePrefs(); } catch (e) { notice(NOT_SAVED + errText(e)); } });
}
paintAnswerMode();
const modelPick = composer.createEl('select', { cls: 'lbchat-model', attr: { title: '回答用的模型（设置 → AI → 问答模型里增删）' } });
// A6 / X10：问答 AI 配没配好——优先插件 modelState(name).usable（设置线），老插件退回 askModelStatus(name).ready；都没有 = 不知道（不提示，fail-open）
function aiReady(name) {
  const p = provider();
  try {
    if (typeof p?.modelState === 'function') { const st = p.modelState(name || undefined); if (st && typeof st.usable === 'boolean') return st.usable; }
    if (typeof p?.askModelStatus === 'function') { const st = p.askModelStatus(name || undefined); if (st && typeof st.ready === 'boolean') return st.ready; }
  } catch {}
  return null;
}
// A17：保留当前选择（原来选中的还在列表里就不变）；没配好的模型标「（未配置）」
const fillModels = () => {
  const keep = modelPick.value;
  modelPick.empty(); const list = (cfg().models || []).filter(m => m && m.name && !m.hidden);   // 1015：设置里没勾的模型不进下拉
  if (!list.length || readOnly) { modelPick.hidden = true; return; } modelPick.hidden = false;
  for (const m of list) modelPick.createEl('option', { text: m.name + (aiReady(m.name) === false ? '（未配置）' : '') }).value = m.name;
  modelPick.value = list.some(m => m.name === keep) ? keep : list.some(m => m.name === cfg().activeModel) ? cfg().activeModel : list[0].name;
  try { paintModelBtn(); } catch {}   // 首次调用时按钮还没建（TDZ），之后每次重填都同步
};
// 1026 她：模型下拉换成上拉卡片（照 Codex 那种）：圆角浮层「选择模型」，每行一个模型、当前的打勾；原生 select 留着当状态（别处都读它）
const modelBtn = composer.createEl('button', { cls: 'lbchat-modelbtn', attr: { title: '回答用的模型（设置 → AI → 问答模型里增删）', 'aria-haspopup': 'listbox' } }); modelBtn.type = 'button';
let modelPop = null;
const closeModelPop = () => { if (!modelPop) return; try { document.removeEventListener('mousedown', modelPop._lbOut, true); document.removeEventListener('keydown', modelPop._lbKey, true); } catch {} modelPop.remove(); modelPop = null; };
const paintModelBtn = () => {
  modelBtn.hidden = modelPick.hidden;
  modelBtn.empty();
  modelBtn.createSpan({ cls: 'lbchat-modelbtn-name', text: modelPick.value || '' });
};
modelBtn.onclick = e => {
  e?.stopPropagation?.();
  if (modelPop) { closeModelPop(); return; }
  const pop = document.body.createDiv({ cls: 'lbchat-modelpop', attr: { role: 'listbox' } });
  pop.createDiv({ cls: 'lbchat-modelpop-title', text: '选择模型' });
  for (const opt of [...modelPick.options]) {
    const off = aiReady(opt.value) === false;
    const row = pop.createDiv({ cls: 'lbchat-modelpop-item' + (opt.value === modelPick.value ? ' is-on' : '') + (off ? ' is-off' : ''), attr: { role: 'option' } });
    const name = row.createSpan({ cls: 'lbchat-modelpop-name', text: opt.value });
    if (off) name.createSpan({ cls: 'lbchat-modelpop-sub', text: '未配置' });
    row.createSpan({ cls: 'lbchat-modelpop-check', text: opt.value === modelPick.value ? '✓' : '' });
    row.onclick = () => { modelPick.value = opt.value; modelPick.onchange?.(); paintModelBtn(); closeModelPop(); };
  }
  const r = modelBtn.getBoundingClientRect();
  pop.style.bottom = Math.max(8, window.innerHeight - r.top + 8) + 'px';
  pop.style.left = Math.max(8, Math.min(r.right - 260, window.innerWidth - 268)) + 'px';
  pop._lbOut = ev => { if (!pop.contains(ev.target) && ev.target !== modelBtn && !modelBtn.contains(ev.target)) closeModelPop(); };
  pop._lbKey = ev => { if (ev.key === 'Escape') closeModelPop(); };
  document.addEventListener('mousedown', pop._lbOut, true); document.addEventListener('keydown', pop._lbKey, true);
  modelPop = pop;
};
LB.onUnload(() => closeModelPop());
fillModels();
paintModelBtn();
modelPick.onchange = async () => { const p = provider(); paintCfgHint(); if (!p) return; p.settings.activeModel = modelPick.value; await p.saveSettings?.(); };
// 语音：点一下开始录，再点一下结束；识别结果直接填进输入框（不加 /）。全局按住 CapsLock 也行。
const mic = composer.createEl('button', { cls: 'lbchat-mic', attr: { title: '语音提问（再点一次结束）' } }); mic.type = 'button';
mic.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg>';
mic.onclick = () => provider()?.toggleVoice?.({ target: search, button: mic });
// 第 3 批：正在作答时多一个「停止」（■）。只停问收藏页的问答（tag 'chat'），设置页「试问一句」不受影响
const stop = composer.createEl('button', { cls: 'lbchat-stop', attr: { title: '停止生成', 'aria-label': '停止生成' } }); stop.type = 'button'; stop.hidden = true;
stop.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/></svg>';
const stopAnswer = () => { const p = provider(); if (!p?.stopArchiveAnswer) return false; stop.disabled = true; showPhase('正在停止'); if (!p.stopArchiveAnswer('chat')) { stop.disabled = false; return false; } return true; };
stop.onclick = () => stopAnswer();
function paintSend() { stop.hidden = !(isBusy() && liveHere()); stop.disabled = false; paintClear(); paintBg(); }
const send = composer.createEl('button', { cls: 'lbchat-send', attr: { title: '发送（回答中会排队）' } }); send.type = 'submit';
// 1020 她：照 Codex / CC 的输入框排——输入区独占一行，工具排在下面一行
const cbar = composer.createDiv({ cls: 'lbchat-cbar' });
cbar.createDiv({ cls: 'lbchat-cbar-left' }).append(modeBox);
cbar.createDiv({ cls: 'lbchat-cbar-right' }).append(modelPick, modelBtn, mic, stop, send);
send.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
if (readOnly) composer.hidden = true;
// 回答进行中照常能打字：再发就进队列（像 Codex 追加提问），可点 × 取消，上一条答完自动接着问。
// A2：队列放在插件对象上（chatQueue），换页再回来还在；所有问收藏页订阅 link-brain:chat-queue 一起重画
const chatQueue = () => { const p = provider(); if (!p) return []; if (!Array.isArray(p.chatQueue)) p.chatQueue = []; return p.chatQueue; };
const queueChanged = () => { drawQueue(); try { app.workspace.trigger?.('link-brain:chat-queue', pageId); } catch {} };
function enqueue(q, opts = {}) { chatQueue().push({ q, opts, at: Date.now() }); queueChanged(); }
function drawQueue() {
  const list = chatQueue();
  queueEl.empty(); queueEl.hidden = !list.length;
  list.forEach((item, i) => {
    const row = queueEl.createEl('div', { cls: 'lbchat-queued' });
    row.createEl('span', { cls: 'lbchat-queued-tag', text: '排队' }); row.createEl('span', { cls: 'lbchat-queued-text', text: item.q });
    const now = row.createEl('button', { cls: 'lbchat-queued-now', text: '↳ 立即发送', attr: { title: '停掉正在生成的回答，马上问这条' } }); now.type = 'button'; now.onclick = () => sendNow(i);
    const x = row.createEl('button', { cls: 'lbchat-queued-x', text: '×', attr: { title: '取消发送' } }); x.type = 'button'; x.onclick = () => { chatQueue().splice(i, 1); queueChanged(); };
  });
}
// 排队那条「立即发送」（参照 Codex 的「引导」）：挪到队首，停掉当前回答；停下后答完那一页的 finally 会从队首接着问它（换页回来也一样）。
function sendNow(i) {
  const list = chatQueue(); const [item] = list.splice(i, 1); if (item === undefined) return;
  list.unshift(item); queueChanged();
  if (!isBusy()) { drainQueue(); return; }
  stopAnswer();
}
drawQueue();
composer.onsubmit = e => {
  e?.preventDefault?.(); if (readOnly) return;
  const v = search.value.trim(); if (!v) return;
  search.value = ''; saveDraft(''); autosize();
  if (isBusy()) { enqueue(v, scopeOpts()); if (scope) clearScope(); return; }
  submit(v);
};

// 第二行：对话 / 已保存 切换
// 1031 她：「对话」不要，只留「已保存」——再点一下「已保存」回到对话（对话钮留着不显示：切栏逻辑照旧用它）
const tabChat = tools.createEl('button', { cls: 'lbchat-tab', text: '对话' }); tabChat.hidden = true;
const tabArch = tools.createEl('button', { cls: 'lbchat-tab', text: '已保存' });
// 1101 设计稿顺序：已保存 · 历史 · ···
tools.insertBefore?.(tabChat, histBtn); tools.insertBefore?.(tabArch, histBtn);
if (manage) tools.append(manage);
// 隐私模式开着时，时钟左边一枚小字「隐私模式」（点它 = 打开历史面板，开关在面板顶上）
const privTag = tools.createEl('button', { cls: 'lbchat-privtag', text: '隐私模式', attr: { title: '隐私模式：这段对话不进历史（点开历史面板可关掉）' } });
privTag.type = 'button';
tools.insertBefore?.(privTag, histBtn);
privTag.onclick = e => { e?.stopPropagation?.(); toggleHistory(histBtn); };
// F5：窄窗 / 左栏收起时，时钟左边的「目录 · N 问」
const tocBtn = tools.createEl('button', { cls: 'lbchat-tocbtn', attr: { title: '问题目录（跳到某一问 / 回答 / 来源）', 'aria-label': '问题目录' } }); tocBtn.type = 'button'; tocBtn.hidden = true;
tools.insertBefore?.(tocBtn, histBtn);
tocBtn.onclick = e => { e?.stopPropagation?.(); toggleTocPanel(); };
const paintPrivacy = () => { privTag.hidden = !session.private; histBtn.classList.toggle('is-private', !!session.private); };
paintPrivacy();
// 开 = 这段对话从历史里拿掉、之后也不进；关 = 现在这段（有轮次的话）存进历史。写盘失败原样放回并提示
async function setPrivate(on) {
  if (isBusy() && liveHere()) { notice(BUSY_TEXT, 3000); return false; }
  if (readOnly || !!on === session.private) return false;
  const prevHist = hist;
  session.private = !!on;
  try {
    await enqueueWrite(async () => {
      if (on) { if (hist.conversations.some(c => c.id === session.id)) await dropFromHistory([session.id]); await writeJson(SESSION_PATH, sessionSnapshot()); }
      else await saveSession();
    });
    announce();
  } catch (e) { session.private = !on; hist = prevHist; notice(NOT_SAVED + errText(e)); paintPrivacy(); return false; }
  paintPrivacy();
  notice(on ? '隐私模式已开：这段对话不进历史' : '隐私模式已关：这段对话会存进历史', 2500);
  return true;
}

// F5 / A8：对话区外包一层 bodywrap；目录左栏和右下浮钮绝对定位在它里面
const bodyWrap = wrap.createEl('div', { cls: 'lbchat-bodywrap' });
// 1031 她：问答的字也能 Ctrl + 加号 / 减号（Ctrl + 滚轮）整体调——只缩放对话那一列（--lbchat-zoom），80%–160%，记在 chat-prefs.json（zoom）
const ZOOM_MIN = 0.8, ZOOM_MAX = 1.6;
const clampZoom = z => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(z) || 1)) * 10) / 10;
const paintZoom = () => { const z = clampZoom(prefs.zoom); if (z === 1) wrap.style.removeProperty('--lbchat-zoom'); else wrap.style.setProperty('--lbchat-zoom', String(z)); };
paintZoom();
let zoomSave = null;
function stepZoom(dir) {
  const z = clampZoom(clampZoom(prefs.zoom) + (dir > 0 ? 0.1 : -0.1));
  if (z === clampZoom(prefs.zoom)) return;
  prefs.zoom = z; paintZoom(); notice(`问答字号 ${Math.round(z * 100)}%`, 1500);
  clearTimeout(zoomSave); zoomSave = setTimeout(() => { savePrefs().catch(e => notice(NOT_SAVED + errText(e))); }, 600);
}
const zoomPageActive = () => wrap.isConnected && !!(wrap.closest('.workspace-leaf.mod-active') || LB.activeLeafHas(wrap));
LB.listen('zoom-key', typeof window !== 'undefined' && window.addEventListener ? window : document, 'keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const k = e.key, c = e.code;
  const bigger = k === '=' || k === '+' || c === 'Equal' || c === 'NumpadAdd', smaller = k === '-' || k === '_' || c === 'Minus' || c === 'NumpadSubtract';
  if ((!bigger && !smaller) || !zoomPageActive()) return;
  e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation?.();   // 这一页上不让 Obsidian 整窗缩放
  stepZoom(bigger ? 1 : -1);
}, { capture: true });
let zoomWheel = 0, zoomWheelAt = 0;
bodyWrap.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const now = Date.now(); if (now - zoomWheelAt > 500) zoomWheel = 0; zoomWheelAt = now;
  zoomWheel += Number(e.deltaY) || 0;
  if (Math.abs(zoomWheel) < 100) return;   // 鼠标滚轮一格约 100；触控板捏合是小步，攒够一格再动
  const dir = zoomWheel < 0 ? 1 : -1; zoomWheel = 0; stepZoom(dir);
}, { passive: false });
// 1020 她：「toc 没看到」——窄窗时目录只剩页头右上角一个小「目录」。对话区左边贴一个竖排浮签，点了弹出目录浮动板
const tocFab = bodyWrap.createEl('button', { cls: 'lbchat-tocfab', text: '目录', attr: { title: '目录：问题 / 分类 / 条目，点了跳过去', 'aria-label': '目录' } });
tocFab.type = 'button'; tocFab.hidden = true;
tocFab.onclick = e => { e?.stopPropagation?.(); toggleTocPanel(tocFab); };
const bodyEl = bodyWrap.createEl('div', { cls: 'lbchat-body' });
const tocEl = bodyWrap.createEl('nav', { cls: 'lbchat-toc', attr: { 'aria-label': '问题目录' } }); tocEl.hidden = true;
const floaters = bodyWrap.createEl('div', { cls: 'lbchat-floaters' });
const backBtn = floaters.createEl('button', { cls: 'lbchat-back', text: '↩ 回到刚才', attr: { title: '回到跳转前看的位置' } }); backBtn.type = 'button'; backBtn.hidden = true;
const toBottom = floaters.createEl('button', { cls: 'lbchat-tobottom', text: '↓', attr: { 'aria-label': '回到最新', title: '回到最新' } }); toBottom.type = 'button'; toBottom.hidden = true;
// 跟到底（验收第 3 批体验观察）：停在底部时新内容（新一问、阶段字、逐行出字）自动带到眼前；
// 自己往上翻了就不抢，翻回底部又接着跟
let stick = true, drawing = false, unseen = false, back = null;
const nearBottom = () => bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 48;
const follow = () => { if (stick) bodyEl.scrollTop = bodyEl.scrollHeight; };
// 1003 修「点到来源，问收藏自动回首行」：DOM 被挪动后归零就滚回 lastTop（在底部跟随的回到底部）。
let lastTop = Number.isFinite(pageState.scrollTop) ? pageState.scrollTop : 0, userAt = 0, dragging = false;
const touched = e => {
  if (e && e.type === 'pointerdown') { if (e.target !== bodyEl) return; dragging = true; }   // 只有点在对话区滚动条上的 pointerdown 算滚动
  userAt = Date.now();
};
const userRecently = () => dragging || Date.now() - userAt < 400;
for (const t of ['wheel', 'touchstart', 'pointerdown', 'keydown']) bodyEl.addEventListener?.(t, touched, { passive: true });
LB.listen('scroll-keys', document, 'keydown', touched);   // 焦点不在对话区时按 PageUp / Home 也算
LB.listen('scroll-drag-end', document, 'pointerup', () => { dragging = false; });
const reset = () => bodyEl.scrollTop < 2 && lastTop > 2 && !userRecently();
function keepPlace() {
  if (lane !== 'chat' || drawing || !bodyEl.isConnected) return;
  if (stick) { follow(); return; }
  if (Math.abs(bodyEl.scrollTop - lastTop) > 2) bodyEl.scrollTop = lastTop;
}
function settle() { keepPlace(); try { requestAnimationFrame(keepPlace); } catch {} }
try { const ro = new ResizeObserver(() => { if (reset() || stick) keepPlace(); }); ro.observe(bodyEl); LB.onUnload(() => ro.disconnect()); } catch {}
// A8：往上翻时浮一个「↓ 最新」；不在底部时有新内容（出字 / 新回答）带小点
function paintFloaters() {
  const show = lane === 'chat' && !stick && session.turns.length > 0;
  toBottom.hidden = !show;
  toBottom.classList.toggle('is-live', show && unseen);
  backBtn.hidden = !(lane === 'chat' && back);
}
const markUnseen = () => { if (!stick) { unseen = true; paintFloaters(); } };
toBottom.onclick = () => { stick = true; userAt = 0; unseen = false; back = null; follow(); lastTop = bodyEl.scrollTop; LB.state.patch({ scrollTop: lastTop }); paintFloaters(); };
backBtn.onclick = () => {
  if (!back) return;
  const b = back; back = null;
  stick = b.stick; userAt = Date.now();
  if (stick) follow(); else bodyEl.scrollTop = b.top;
  lastTop = bodyEl.scrollTop; LB.state.patch({ scrollTop: lastTop }); paintFloaters();
};
// 右侧来源窗格开着时才出现的一行：明确的「退出对照」「收起来源」
const sourceBar = wrap.createEl('div', { cls: 'lbchat-srcbar' });
sourceBar.hidden = true;
function paintSourceBar() {
  const st = provider()?.archiveSourceState?.(root) || { reader: false, compare: false };
  sourceBar.empty(); sourceBar.hidden = !st.reader;
  bodyEl.classList.toggle('lbchat-has-reader', !!st.reader);
  if (!st.reader) return;
  if (st.compare) { const off = sourceBar.createEl('button', { cls: 'lbchat-act', text: '退出对照' }); off.type = 'button'; off.onclick = () => { provider().closeArchiveCompare(root); paintSourceBar(); }; }
  const close = sourceBar.createEl('button', { cls: 'lbchat-act', text: '收起来源' }); close.type = 'button'; close.onclick = () => { provider().closeArchiveSources(root); paintSourceBar(); };
}
// A6：有会话时的「问答还没配 AI」一行（在 followBar 上面，不挤「清空」）
const cfgBar = wrap.createEl('div', { cls: 'lbchat-cfgbar' }); cfgBar.hidden = true;
// ② 追问绑定当前来源：输入框上面一行小字「在当前 N 条来源里追问 · 改为重新搜」，点了才重新检索；状态跟会话一起存
const ctlRow = wrap.createEl('div', { cls: 'lbchat-ctlrow' });
const followBar = ctlRow.createEl('div', { cls: 'lbchat-followbar' });
followBar.hidden = true;
ctlRow.append(sourceBar);
const clearBox = ctlRow.createEl('div', { cls: 'lbchat-clearbox' }); clearBox.hidden = true;
wrap.append(bgBar); wrap.append(queueEl); wrap.append(cfgBar); wrap.append(ctlRow); wrap.append(composer);

// ── 输入框：回车发送；组字中不发；A7 随内容长高；A16 ↑ 取回上一问；A13 第一次打字预热问答进程 ──
let composing = false, warmedAt = 0;
search.addEventListener('compositionstart', () => { composing = true; });
search.addEventListener('compositionend', () => { composing = false; });
function autosize() {
  try {
    search.style.height = 'auto';
    const h = Math.min(Number(search.scrollHeight) || 0, 160);
    search.style.height = Math.max(40, h) + 'px';
    composer.classList.toggle('is-multi', h > 44);
  } catch {}
}
search.oninput = () => {
  saveDraft(search.value); autosize();
  if (!readOnly && Date.now() - warmedAt > 60000) { warmedAt = Date.now(); try { provider()?.warmAnswerWorker?.(); } catch {} }
};
search.onkeydown = e => {
  if (e.isComposing || composing) return;
  if (e.key === 'Escape' && editFrom) {
    e.preventDefault?.(); e.stopPropagation?.();
    editFrom = null; paintEditChip();
    return;
  }
  if (e.key === 'ArrowUp' && !search.value && !(search.selectionStart > 0)) {
    const lastQ = [...session.turns].reverse().find(t => t.role === 'user');
    if (lastQ) { e.preventDefault?.(); search.value = lastQ.content; autosize(); saveDraft(search.value); try { search.setSelectionRange(search.value.length, search.value.length); } catch {} }
    return;
  }
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault?.(); composer.requestSubmit();
};
LB.trackFocus(search, 'search');
autosize();

// ── 渲染 ──
// markdown 一律走 renderScoped：插件 renderMarkdownScoped（返回 dispose）> 老插件 renderMarkdownInto > 没插件时 Dataview 的 dv.el（A11）。
// 回答里的 ![[<归档>/…]]：补挂载前缀 + 归档根换算；隐藏布局下 ![[._archive/...]] 不在 Obsidian 索引里，
// 不能在 MarkdownRenderer.render 之前直接输出 <img loading="lazy">（Obsidian 会在未挂载的容器上死等 lazy 图片加载导致渲染挂起），
// 先替换成轻量占位 span，等 MarkdownRenderer 返回后再同步水合为 <span class="internal-embed image-embed"><img class="lbchat-embed-img"></span>，
// 既零阻塞，又能自然复用 floatAnswerImages 绕排、右键菜单与灯箱。
const fixEmbeds = md => String(md ?? '').replace(/!\[\[([^\]]+)\]\]/g, (whole, inner) => {
  const bar = String(inner).indexOf('|');
  const rawTarget = (bar < 0 ? inner : inner.slice(0, bar)).trim();
  const alias = bar < 0 ? null : inner.slice(bar + 1);
  const rebased = LB.rebaseArchivePath ? LB.rebaseArchivePath(rawTarget) : rawTarget;
  if (!LB.isArchivePath || !LB.isArchivePath(rebased)) return whole;
  const full = lbPath(rebased);
  if (LB.layout === 'hidden' && app?.vault?.adapter?.getResourcePath) {
    const safeRel = String(full).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const safeAlias = String(alias || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    return `<span class="lbchat-embed-slot" data-lb-rel="${safeRel}" data-lb-alias="${safeAlias}"></span>`;
  }
  return '![[' + full + (alias != null ? '|' + alias : '') + ']]';
});
function hydrateEmbeds(el) {
  if (!el || typeof el.querySelectorAll !== 'function' || !app?.vault?.adapter?.getResourcePath) return;
  for (const slot of el.querySelectorAll('span.lbchat-embed-slot[data-lb-rel]')) {
    const rel = slot.getAttribute('data-lb-rel') || '';
    const alias = slot.getAttribute('data-lb-alias') || '';
    let url = '';
    try { url = app.vault.adapter.getResourcePath(rel); } catch {}
    if (!url) continue;
    const doc = slot.ownerDocument || document;
    const wrap = doc.createElement('span');
    wrap.className = 'internal-embed media-embed image-embed is-loaded lbchat-embed-wrap';
    wrap.setAttribute('src', rel);
    const img = doc.createElement('img');
    img.className = 'lbchat-embed-img';
    img.src = url;
    img.alt = alias;
    const m = /^(\d+)(?:x(\d+))?$/.exec(alias.trim());
    if (m) {
      img.width = Number(m[1]);
      img.style.maxWidth = m[1] + 'px';
      if (m[2]) img.height = Number(m[2]);
    }
    wrap.appendChild(img);
    slot.replaceWith(wrap);
  }
}
async function renderScoped(md, el) {
  md = fixEmbeds(md);
  const p = provider();
  try {
    if (typeof p?.renderMarkdownScoped === 'function') { const h = await p.renderMarkdownScoped(md, el, ''); hydrateEmbeds(el); return () => { try { h?.dispose?.(); } catch {} }; }
    if (typeof p?.renderMarkdownInto === 'function') { await p.renderMarkdownInto(md, el); hydrateEmbeds(el); return () => {}; }
    if (typeof dv.el === 'function') { const node = dv.el('div', md, { cls: 'lbchat-dvmd' }); el.append(node); hydrateEmbeds(el); return () => {}; }   // Dataview 异步渲染，节点整个挪过来，图片晚到也在里面
  } catch {}
  el.setText(md);
  return () => {};
}
// 每轮 DOM 缓存（A1）：key = 轮次 id → {el, sig, dispose}。sig 只取影响正文 / 气泡的字段；来源、按钮在 paintExtras 里原地重建
const views = new Map();
const sigOf = t => JSON.stringify(t.role === 'user' ? ['u', t.content, t.mode, t.sources, t.scopeTitle, !!t.report]
  : t.role === 'assistant' ? ['a', t.content, !!t.failed, !!t.stopped, t.error?.kind || '', t.error?.code || '', t.mode || '', t.answerMode || '', (t.toc || []).length, t.layout || '']
    : [t.role, (t.results || []).length]);
function disposeView(v) { try { v?.dispose?.(); } catch {} }
// 强制全量重建（恢复历史 / 清空 / 重读别页写的会话）：兜住 sig 漏掉的字段
function resetViews() { for (const v of views.values()) { disposeView(v); v.el.remove(); } views.clear(); }
let archiveDisposers = [];
const disposeArchive = () => { for (const d of archiveDisposers.splice(0)) { try { d(); } catch {} } };
let liveView = null;   // {key, el, md, tail, dispose, head}
const disposeLive = () => { if (!liveView) return; try { liveView.dispose?.(); } catch {} liveView = null; };
function disposeAll() { for (const v of views.values()) disposeView(v); views.clear(); disposeArchive(); disposeLive(); }
LB.onUnload(() => disposeAll());
// 页内状态（不写盘）：展开过的来源 / 命中 / 我保存的（openState）、多选（picks）、本页内划掉的来源（struck）
const openState = new Set();
const picks = new Map();
const struck = new Set();

const UACT_ICON = {
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
  rewind: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/></svg>',
};
// 编辑中的那一问：下次发送前把对话退回到它之前（输入框清空就作罢）
let editFrom = null;
// 退回到某一问之前：这一问和它后面的都去掉（写盘），页面重画。正在回答时不动
async function rewindTo(turnId) {
  if (isBusy()) { notice('正在回答，等这一问答完再改', 2500); return false; }
  const i = session.turns.findIndex(x => x.id === turnId);
  if (i < 0) return false;
  session.turns = session.turns.slice(0, i);
  resetViews();
  await keepSession();
  await drawChat({ restore: 'bottom' });
  return true;
}
async function buildTurn(t) {
  const key = t.id;
  if (t.role === 'user') {
    // 1026 她：提问气泡里不放按钮——气泡包在这一轮里面，底下一排小图标（复制 / 重来 / 编辑），鼠标移上来才出现
    const el = createDiv({ cls: 'lbchat-turn lbchat-user is-wrapped' }); el.dataset.key = key;
    const bub = el.createDiv({ cls: 'lbchat-ububble' });
    if (t.mode === 'scope') {
      // 问这篇的那一问：气泡顶上写明问的是哪篇，点了在右侧打开它（回答也能回到这一篇）
      const tag = bub.createEl(t.scopeNote ? 'button' : 'span', { cls: 'lbchat-scopetag', text: `只问这篇：${t.scopeTitle || ''}`, attr: t.scopeNote ? { title: '在右侧打开这一篇' } : {} });
      if (t.scopeNote) { tag.type = 'button'; tag.onclick = ev => { ev?.stopPropagation?.(); openNote({ note: t.scopeNote, title: t.scopeTitle, id: t.scopeId }); }; }
    }
    if (t.mode === 'search') bub.createEl('span', { cls: 'lbchat-qmark', text: '搜' });
    if (t.report) bub.createEl('span', { cls: 'lbchat-qmark', text: '报告' });
    if (t.mode === 'reask') bub.createEl('span', { cls: 'lbchat-qmark', text: `按留下的 ${t.sources || ''} 条来源重答` });
    if (t.mode === 'follow') bub.createEl('span', { cls: 'lbchat-qmark is-follow', text: '接着上面聊' });
    if (t.mode === 'expand') bub.createEl('span', { cls: 'lbchat-qmark is-follow', text: `展开 · ${t.sources || ''} 条来源` });
    bub.appendText(t.content);
    if (!readOnly) {
      const acts = el.createDiv({ cls: 'lbchat-uacts' });
      const ib = (name, title, fn) => { const b = acts.createEl('button', { cls: 'lbchat-uact', attr: { title, 'aria-label': title } }); b.type = 'button'; b.innerHTML = UACT_ICON[name]; b.onclick = ev => { ev?.stopPropagation?.(); fn(); }; return b; };
      ib('copy', '复制', async () => { try { await navigator.clipboard.writeText(t.content || ''); notice('已复制', 1200); } catch (e) { notice('没复制上：' + errText(e)); } });
      ib('rewind', '重来：退回到这一问，重新问一遍', async () => { if (await rewindTo(t.id)) submit(t.content || '', { keep: true }); });
      ib('edit', '编辑：放回输入框，改完发送会从这一问重来', () => {
        if (isBusy()) { notice('正在回答，等这一问答完再改', 2500); return; }
        editFrom = t.id; paintEditChip(); search.value = t.content || ''; autosize(); saveDraft(search.value); search.focus();
        try { search.setSelectionRange(search.value.length, search.value.length); } catch {}
      });
    }
    return { el, sig: sigOf(t), dispose: () => {} };
  }
  if (t.role === 'search') {
    const el = createDiv({ cls: 'lbchat-turn' }); el.dataset.key = key;
    if (!(t.results || []).length) el.createEl('div', { cls: 'lbchat-empty', text: '没找到，试试更短的关键词。' });
    else {
      const hits = el.createEl('div', { cls: 'lbchat-hits' });
      for (const r of t.results) {
        const h = hits.createEl('div', { cls: 'lbchat-hit' });
        h.createEl('div', { cls: 'lbchat-hit-title', text: r.title });
        h.createEl('div', { cls: 'lbchat-hit-meta', text: r.author });
        if (r.excerpt) h.createEl('div', { cls: 'lbchat-hit-ex', text: r.excerpt });
        h.onclick = () => openNote(r.note);
      }
    }
    return { el, sig: sigOf(t), dispose: () => {} };
  }
  const el = createDiv({ cls: 'lbchat-turn lbchat-answer' }); el.dataset.key = key;
  // 1028 她：报告的操作条（目录 / 来源 / 编辑 / 复制 / 导出 / 存成笔记 / 存到已保存）读完再操作——放在这一答最下面、来源之后
  // （1026 放在报告顶上，紧挨问题气泡，是 bug）；普通回答本来就在来源之后，不动
  const report = !t.failed && isReport(t);
  if (report) el.classList.add('is-report');
  const md = el.createEl('div', { cls: 'lbchat-md' });
  let dispose = () => {};
  if (t.failed && t.error) md.createEl('div', { cls: 'lbchat-fail', text: t.content });   // A5：失败轮正文就一句人话
  else {
    const board = t.layout === 'board' ? parseBoard(t.content) : null;
    if (boardCount(board) >= 2) { md.addClass('is-board'); dispose = await renderBoard(md, t, board); }
    else { dispose = await renderScoped(t.content, md); bindSources(md, t.sources || []); enhanceMermaid(md); }
  }
  el._lbToc = el.createEl('div', { cls: 'lbchat-tocard-box' });
  el._lbSrc = el.createEl('div', { cls: 'lbchat-srcbox' });
  el._lbActs = el.createEl('div', { cls: 'lbchat-actions' + (report ? ' lbchat-actions-report' : '') });
  paintExtras(el, t);
  return { el, sig: sigOf(t), dispose };
}

// ── 1015 mermaid 图：自己实现缩放 / 拖动（不装第三方插件）。Obsidian 把 ```mermaid 画成 div.mermaid > svg（异步），
// 这里给它套一层视口：Ctrl+滚轮 / 「＋ −」缩放，按住拖动平移，双击或「复位」回原样，「放大看」铺满窗口（Esc / 再点退出）。幂等（data-lb-mmd）。
function enhanceMermaid(scope) {
  if (!scope?.querySelectorAll) return 0;
  let n = 0;
  for (const box of scope.querySelectorAll('.mermaid')) {
    if (box.dataset.lbMmd || box.closest('.lbchat-live') || box.closest('.lbchat-editor')) continue;
    const svg = box.querySelector('svg'); if (!svg) continue;
    box.dataset.lbMmd = '1'; n++;
    const vp = createDiv({ cls: 'lbchat-mmd' });
    box.parentNode.insertBefore(vp, box);
    const stage = vp.createEl('div', { cls: 'lbchat-mmd-stage' });
    stage.append(box);
    const bar = vp.createEl('div', { cls: 'lbchat-mmd-bar' });
    let k = 1, x = 0, y = 0;
    const apply = () => { stage.style.transform = `translate(${x}px, ${y}px) scale(${k})`; vp.classList.toggle('is-moved', k !== 1 || x !== 0 || y !== 0); };
    const zoom = (f, cx, cy) => {
      const nk = Math.min(6, Math.max(0.3, k * f));
      if (cx != null) { x = cx - (cx - x) * (nk / k); y = cy - (cy - y) * (nk / k); }
      k = nk; apply();
    };
    const reset = () => { k = 1; x = 0; y = 0; apply(); };
    const btn = (text, title, fn, cls = '') => { const b = bar.createEl('button', { cls: 'lbchat-mmd-btn' + (cls ? ' ' + cls : ''), text, attr: { title, 'aria-label': title } }); b.type = 'button'; b.onclick = e => { e?.stopPropagation?.(); fn(); }; return b; };
    btn('＋', '放大', () => zoom(1.25)); btn('－', '缩小', () => zoom(0.8)); btn('复位', '回到原样（双击图也行）', reset);
    const full = btn('放大看', '铺满窗口看（Esc 退出）', () => toggleFull(), 'lbchat-mmd-full');
    const toggleFull = (force) => { const on = force ?? !vp.classList.contains('is-full'); vp.classList.toggle('is-full', on); full.setText(on ? '退出' : '放大看'); reset(); };
    vp._lbExitFull = () => { if (!vp.classList.contains('is-full')) return false; toggleFull(false); return true; };
    vp.addEventListener?.('wheel', e => {
      if (!e.ctrlKey && !vp.classList.contains('is-full')) return;   // 平时滚轮照常滚对话；Ctrl+滚轮（触控板捏合）才缩放
      e.preventDefault?.(); e.stopPropagation?.();
      const r = vp.getBoundingClientRect();
      zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    let drag = null;
    vp.addEventListener?.('pointerdown', e => { if (e.button !== 0 || e.target.closest?.('.lbchat-mmd-bar')) return; drag = { sx: e.clientX, sy: e.clientY, x, y }; vp.classList.add('is-drag'); try { vp.setPointerCapture?.(e.pointerId); } catch {} });
    vp.addEventListener?.('pointermove', e => { if (!drag) return; x = drag.x + e.clientX - drag.sx; y = drag.y + e.clientY - drag.sy; apply(); });
    const end = () => { drag = null; vp.classList.remove('is-drag'); };
    vp.addEventListener?.('pointerup', end); vp.addEventListener?.('pointercancel', end);
    vp.addEventListener?.('dblclick', e => { if (e.target.closest?.('.lbchat-mmd-bar')) return; reset(); });
  }
  return n;
}
// ── 会话渲染（A1）：串行锁 + 只重画变了的轮 ──
let drawP = null, drawAgain = false, drawOpts = {};
function drawChat(opts = {}) {
  drawOpts = { ...drawOpts, ...opts };
  if (drawP) { drawAgain = true; return drawP; }
  drawP = (async () => { do { drawAgain = false; const o = drawOpts; drawOpts = {}; await drawChatOnce(o); } while (drawAgain); })().finally(() => { drawP = null; });
  return drawP;
}
async function drawChatOnce({ restore } = {}) {
  if (!wrap.isConnected && !root.isConnected) return;   // A2：已脱离页面的旧闭包不画
  if (lane !== 'chat') return;
  const scroll = restore === 'bottom' ? null : Number.isFinite(restore) ? restore : (reset() ? lastTop : bodyEl.scrollTop), wasStick = restore === 'bottom' ? true : stick;
  drawing = true;
  try {
    // 从「已保存」栏切回来：那一栏的节点摘掉（对话各轮的缓存节点留着，下面按顺序挂回去，不重渲）
    for (const n of [...bodyEl.children]) if (!n.classList.contains('lbchat-turn') || n.classList.contains('lbchat-live') && !liveView) n.remove();
    disposeArchive();
    const want = new Set(session.turns.map(t => t.id));
    for (const [k, v] of [...views]) if (!want.has(k)) { disposeView(v); v.el.remove(); views.delete(k); }
    let cursor = null;
    for (const t of session.turns) {
      let v = views.get(t.id);
      const sig = sigOf(t);
      if (!v || v.sig !== sig) {
        const nv = await buildTurn(t);
        if (v) { v.el.replaceWith(nv.el); disposeView(v); }
        else if (liveView && liveView.key === t.id && liveView.el.parentNode === bodyEl) { liveView.el.replaceWith(nv.el); disposeLive(); }   // A4：正式回答原地换掉流式那一块，不先删（不闪空白）
        views.set(t.id, nv); v = nv;
      } else if (t.role === 'assistant') paintExtras(v.el, t);
      const expected = cursor ? cursor.nextSibling : bodyEl.firstChild;
      if (expected !== v.el) bodyEl.insertBefore(v.el, expected);
      cursor = v.el;
    }
    // 末尾：空状态 / 流式那一块 / 阶段字
    const f = inflight();
    if (liveView && (!f || f.id !== liveView.key || !liveHere(f))) { liveView.el.remove(); disposeLive(); }
    if (!session.turns.length && !(isBusy() && liveHere(f))) {
      const empty = bodyEl.createEl('div', { cls: 'lbchat-empty', text: '答案来自你的收藏，参考材料会附在回答下方。' });
      empty._lbEmpty = true;
      paintCfgHint();
    }
    if (isBusy() && f && liveHere(f)) {
      if (f.text) { ensureLive(f); scheduleLive(true); }
      else drawThink();
    } else if (busy && !f) drawThink();
  } finally { drawing = false; }
  paintBg();
  stick = wasStick;
  if (stick) bodyEl.scrollTop = bodyEl.scrollHeight; else if (scroll != null) bodyEl.scrollTop = scroll;
  paintFollow(); paintClear(); paintCfgHint(); paintFloaters(); paintToc();
}
// 来源块 / 操作行原地重建（A1）：不碰 markdown；展开状态、多选、本页划掉的都从页内状态还原；键盘焦点跟到新按钮上
function paintExtras(el, t) {
  if (!el._lbSrc) return;
  const active = document.activeElement;
  const focusKey = active && (el._lbSrc.contains(active) || el._lbActs.contains(active)) ? active.dataset?.k : null;
  if (el._lbToc) { const tb = createDiv({ cls: 'lbchat-tocard-box' }); drawTocCard(tb, el, t); el._lbToc.replaceWith(tb); el._lbToc = tb; }
  const box = createDiv({ cls: 'lbchat-srcbox' });
  drawSources(box, el, t);
  const acts = createDiv({ cls: 'lbchat-actions' + (el._lbActs.classList.contains('lbchat-actions-report') ? ' lbchat-actions-report' : '') });
  drawActions(acts, el, t);
  el._lbSrc.replaceWith(box); el._lbSrc = box;
  el._lbActs.replaceWith(acts); el._lbActs = acts;
  if (focusKey) { const again = el.querySelector(`[data-k="${focusKey}"]`); try { again?.focus?.({ preventScroll: true }); } catch {} }
}
// pinned / excluded 是会话级的：所有回答轮的来源块都要重建（不碰 markdown）。点的那一轮同步重建（点下那一帧就是新状态），
// 其余轮下一帧一起补（十几轮时同步全做会吃掉一帧的预算）
let extrasQueued = false;
function paintAllExtras(nowId = null) {
  const paintOne = t => { const v = views.get(t.id); if (v) paintExtras(v.el, t); };
  const rest = () => { extrasQueued = false; for (const t of session.turns) if (t.role === 'assistant' && t.id !== nowId) paintOne(t); paintFollow(); paintToc(); };
  if (!nowId) { rest(); return; }
  const t = session.turns.find(x => x.id === nowId); if (t) paintOne(t);
  if (!extrasQueued) { extrasQueued = true; requestAnimationFrame(() => { nowId = null; rest(); }); }
}
// 来源类操作（保留 / × / 加入来源 / 删除 / 恢复）：先改内存、同步重建来源块，写盘放后台（写链串行）。
// 写盘失败：读回磁盘上的会话当真值（连点多次时以磁盘为准，不把后面成功的也回滚），重画，说原因
function srcOp(mutate, tid = null) {
  if (readOnly) return Promise.resolve();
  mutate();
  paintAllExtras(tid);
  return persist().catch(async e => {
    try {
      const disk = JSON.parse(await app.vault.adapter.read(SESSION_PATH));
      if (disk && Array.isArray(disk.turns) && disk.id === session.id) {
        session.turns = adoptTurns(session.turns, disk.turns); session.excluded = idList(disk.excluded); session.pinned = idList(disk.pinned);
      }
    } catch {}
    notice(NOT_SAVED + errText(e));
    await drawChat();
  });
}

// 这一答是不是「报告」：陈列版（layout board），或者提问时选了「报告」（回答照 Markdown 排的那种）
function isReport(t) {
  if (!t || t.role !== 'assistant') return false;
  if (t.layout === 'board') return true;
  const i = session.turns.indexOf(t);
  for (let j = i - 1; j >= 0; j--) { const u = session.turns[j]; if (u.role === 'user') return !!u.report; }
  return false;
}
function drawActions(acts, el, t) {
  const mk = (text, cls, k, title) => { const b = acts.createEl('button', { cls: 'lbchat-act' + (cls ? ' ' + cls : ''), text, attr: title ? { title } : {} }); b.type = 'button'; b.dataset.k = k; return b; };
  if (t.failed && t.error) {
    // A5 / A6：失败轮——「重试」「改一下再问」；没配 AI / key 被拒 / 欠费另给「去设置」
    if (readOnly) return;
    const code = String(t.error.code || '');
    if (t.error.kind === 'config' || code === 'NEEDS_HUMAN.AUTH_FAILED' || /QUOTA/.test(code)) mk('去设置', 'lbchat-gosetup', 'setup').onclick = () => { try { provider()?.openSetupPage?.('ai'); } catch (e) { notice(errText(e)); } };
    if (t.q) {
      mk('重试', 'lbchat-retry', 'retry').onclick = () => retryTurn(t);
      mk('改一下再问', 'lbchat-rephrase', 'rephrase').onclick = () => rephrase(t);
    }
    return;
  }
  if (t.failed && t.stopped) {
    // 停止的半截：给「复制」（不含「已停止生成」那行）和「重试」
    const copy = mk('复制', 'lbchat-copy', 'copy');
    copy.onclick = async () => { try { await navigator.clipboard.writeText(stripStopped(t.content)); copy.setText('已复制'); } catch { copy.setText('复制失败'); } };
    if (t.q && !readOnly) mk('重试', 'lbchat-retry', 'retry').onclick = () => retryTurn(t);
    return;
  }
  if (t.failed) return;   // 旧版失败轮：只显示原文
  const report = isReport(t);
  if (report) {
    // 目录：弹出这页的目录（报告的分类 / 小标题都在里面，点了跳过去）；来源：跳到这份报告的主要依据并展开
    const toc = mk('目录', 'lbchat-rtoc', 'rtoc', '这份报告的目录：点一条跳到那一节');
    toc.onclick = e => { e?.stopPropagation?.(); toggleTocPanel(toc); };
    const srcs = mk('来源', 'lbchat-rsrc', 'rsrc', '跳到这份报告用到的来源');
    srcs.onclick = () => { const d = el._lbSrc?.querySelector('details.lbchat-src'); if (!d) { notice('这份报告没有列出来源', 2000); return; } d.open = true; jumpTo(d, { flash: true }); };
    if (!readOnly) mk('编辑', 'lbchat-edit', 'edit').onclick = () => editAnswer(el, t, true);
  }
  const copy = mk('复制', 'lbchat-copy', 'copy');
  copy.onclick = async () => { try { await navigator.clipboard.writeText(t.content + '\n\n' + (t.sources || []).map(sourceText).join('\n\n')); copy.setText('已复制'); } catch { copy.setText('复制失败'); } };
  if (readOnly) return;
  // A3：双击不再进编辑（留给选词复制）；操作行的「编辑」原地替换正文
  if (!report) mk('编辑', 'lbchat-edit', 'edit').onclick = () => editAnswer(el, t, true);
  const exportOptions = acts.createEl('details', { cls: 'lbchat-export' }); exportOptions.createEl('summary', { text: '导出' });
  const imageLabel = exportOptions.createEl('label', { text: '附带原图 ' }); const bundleImages = imageLabel.createEl('input'); bundleImages.type = 'checkbox'; bundleImages.checked = true;
  // R2：导出 = 当前保留的全部来源（删掉的除外）——主要依据全文进包、回答引用过的标引用号；其他相关以胶囊（标题 + 链接 + 命中摘录）写进回答文件
  for (const [label, copyMode] of [['导出资料包', false], ['复制文件包', true]]) {
    const exportBtn = exportOptions.createEl('button', { cls: 'lbchat-act', text: label });
    exportBtn.onclick = async () => {
      const used = new Set([...t.content.matchAll(CITE_IN_TEXT())].map(m => Number(m[1])));
      const gone = new Set(t.removed || []);
      const currentSources = (t.sources || []).filter(s => !gone.has(srcKey(s))).map(s => ({ ...s, cited: used.has(Number(s.citation)) }));
      const keptRelated = (t.related || []).filter(s => !gone.has(srcKey(s)));
      const dropped = [...(t.sources || []), ...(t.related || [])].filter(s => gone.has(srcKey(s)));
      exportBtn.disabled = true; exportBtn.setText(copyMode ? '复制中…' : '导出中…');
      let failed = false;
      try { await provider().exportArchiveBundle(currentSources.map(s => s.id), bundleImages.checked, answerExportMd({ ...t, sources: currentSources, related: keptRelated, dropped }), { question: t.q || '当前问答', askedAt: t.askedAt || 'unknown', copy: copyMode }); }
      catch (e) { failed = true; notice('导出没成：' + errText(e)); exportBtn.setText('导出失败'); setTimeout(() => { exportBtn.setText(label); }, 3000); }
      finally { exportBtn.disabled = false; if (!failed) exportBtn.setText(label); }
    };
  }
  if (t.layout === 'board' && boardCount(parseBoard(t.content)) >= 2) {
    const note = mk('存成笔记', 'lbchat-savenote', 'savenote', '把这份陈列存进库里「报告」文件夹（封面、出处链接都带上，手机 Obsidian 也能看）');
    note.onclick = async () => {
      note.disabled = true;
      try { const path = await saveBoardNote(t); if (path) { notice('已存成笔记：' + path.replace(/^.*?报告\//, '报告/'), 3000); try { await LB.openNote(path, { newTab: true, rawPath: true }); } catch {} } }
      catch (e) { notice('没存成：' + errText(e)); }
      finally { note.disabled = false; }
    };
  }
  // 1015：「展开」绑这一答自己（turn + 留下的主要依据 id），不再对「上一答」发固定话术；目录型回答在目录卡里逐条 / 全部展开
  // 问这篇的回答：一键回到那一篇（右侧打开）
  const askedTurn = (() => { const i = session.turns.indexOf(t); for (let j = i - 1; j >= 0; j--) if (session.turns[j].role === 'user') return session.turns[j]; return null; })();
  if (askedTurn?.mode === 'scope' && askedTurn.scopeNote) mk('打开这篇', 'lbchat-scope-open', 'scope-open', '在右侧打开：' + (askedTurn.scopeTitle || '这一篇')).onclick = () => openNote({ note: askedTurn.scopeNote, title: askedTurn.scopeTitle, id: askedTurn.scopeId });
  // 1026 她：报告里「展开细节」是多余的主按钮（太麻烦）——报告不给；要细节直接在下面追问
  if (!report && !(t.answerMode === 'toc' && (t.toc || []).length)) {
    const removedHere = new Set(t.removed || []);
    const ids = (t.sources || []).filter(s => !removedHere.has(srcKey(s))).map(s => s.id).filter(Boolean);
    if (ids.length) { const details = mk('展开细节', 'lbchat-expand', 'more', `只在这一答的 ${ids.length} 条来源里展开细节（原帖和评论区分开写）`); details.disabled = isBusy(); details.onclick = () => expandTurn(t, ids, t.q || '这一答'); }
  }
  if (!t.savedId) t.savedId = archive.entries.find(e => e.kind === 'report' && e.content === t.content)?.id;
  const saved = () => archive.entries.some(e => e.id === t.savedId);
  const save = mk('', 'lbchat-bookmark', 'save');
  save.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-4-6 4z"/></svg><span class="lb-visually-hidden">存到已保存</span>';
  // 1026 她（「存了，在这。不太明显」）：存上以后书签旁边就写「已保存 · 打开」，点「打开」直接到「已保存」里这一条
  const savedTag = acts.createEl('span', { cls: 'lbchat-savedtag' });
  const paintSave = () => {
    const on = saved();
    save.classList.toggle('is-saved', on); save.setAttribute('aria-pressed', String(on)); save.setAttribute('title', on ? '从「已保存」移除' : '存到「已保存」');
    savedTag.empty(); savedTag.hidden = !on;
    if (!on) return;
    savedTag.createSpan({ text: '已保存 · ' });
    const go = savedTag.createEl('button', { cls: 'lbchat-act lbchat-saved-open', text: '打开', attr: { title: '到「已保存」里看这一条' } }); go.type = 'button'; go.dataset.k = 'saved-open';
    go.onclick = () => openSavedEntry(t.savedId);
  };
  paintSave();
  save.onclick = async () => {
    if (save.disabled) return; save.disabled = true;
    const wasSaved = saved(), prevId = t.savedId;
    const ok = await archiveChange(() => {
      if (wasSaved) archive.entries = archive.entries.filter(e => e.id !== t.savedId);
      else { t.savedId = uid(); archive.entries.unshift({ id: t.savedId, ts: new Date().toISOString(), kind: 'report', title: t.q || 'AI 整理', content: t.content, sources: t.sources || [] }); }
    });
    if (!ok) t.savedId = prevId;
    else { await keepSession(); notice(wasSaved ? '已从「已保存」移除' : '已存到「已保存」', 2500); }
    save.disabled = false; paintSave();
  };
}
// 目录卡（1015 先目录后展开）：「1 · 标题 · 作者 · 命中点 · [来源类型]」每条可单独展开，顶上「全部展开」；标题点开来源（右侧）
function drawTocCard(box, el, t) {
  const toc = t.answerMode === 'toc' && !t.failed ? (t.toc || []) : [];
  if (!toc.length) return;
  const card = box.createEl('div', { cls: 'lbchat-tocard' });
  const head = card.createEl('div', { cls: 'lbchat-tocard-head' });
  head.createEl('span', { cls: 'lbchat-tocard-title', text: `目录 · ${toc.length} 条` });
  if (t.tocNote) head.createEl('span', { cls: 'lbchat-tocard-note', text: t.tocNote });
  const done = t.expanded && typeof t.expanded === 'object' ? t.expanded : {};
  const allIds = toc.map(it => it.id).filter(Boolean);
  const canAct = !readOnly;
  if (canAct && allIds.length > 1) {
    const all = head.createEl('button', { cls: 'lbchat-act lbchat-tocard-all', text: '全部展开', attr: { title: `把这 ${allIds.length} 条一起展开（一次作答，按条写细节）` } }); all.type = 'button'; all.dataset.k = 'toc-all';
    all.disabled = isBusy();
    all.onclick = () => expandTurn(t, allIds, `全部 ${allIds.length} 条`);
  }
  const findSrc = it => [...(t.sources || []), ...(t.related || [])].find(s => s.id && s.id === it.id) || (it.note ? { note: it.note, title: it.title } : null);
  let group = null;
  const list = card.createEl('ol', { cls: 'lbchat-tocard-list' });
  for (const it of toc) {
    if (it.group && it.group !== group) { group = it.group; list.createEl('li', { cls: 'lbchat-tocard-group', text: it.group }); }
    const li = list.createEl('li', { cls: 'lbchat-tocard-item' });
    if (it.id) li.dataset.id = it.id;
    li.createEl('span', { cls: 'lbchat-tocard-n', text: String(it.n) });
    const main = li.createEl('div', { cls: 'lbchat-tocard-main' });
    const line = main.createEl('div', { cls: 'lbchat-tocard-line' });
    const src = findSrc(it);
    const tb = line.createEl(src ? 'button' : 'span', { cls: 'lbchat-tocard-name', text: it.title, attr: { title: src ? '在右侧打开这一篇' : it.title } });
    if (src) { tb.type = 'button'; tb.onclick = () => openNote(src); }
    if (it.author) line.createEl('span', { cls: 'lbchat-tocard-author', text: it.author });
    for (const k of kindLabels(it.kind)) line.createEl('span', { cls: 'lbchat-tocard-kind', text: k });
    const sub = [it.hit, it.price && `价格：${it.price}`, it.where && `哪买：${it.where}`].filter(Boolean).join(' · ');
    if (sub) main.createEl('div', { cls: 'lbchat-tocard-hit', text: sub });
    if (!canAct || !it.id) continue;
    const to = done[it.id];
    const b = li.createEl('button', { cls: 'lbchat-act lbchat-tocard-expand' + (to ? ' is-done' : ''), text: to ? '已展开 ↓' : '展开', attr: { title: to ? '跳到展开的那一段' : '只展开这一条（带着这一答的 turn 和这篇的 id）' } }); b.type = 'button'; b.dataset.k = 'toc:' + it.id;
    if (to) b.onclick = () => { const v = views.get(to); if (v) jumpTo(v.el, { flash: true }); else expandTurn(t, [it.id], it.title); };
    else { b.disabled = isBusy(); b.onclick = () => expandTurn(t, [it.id], it.title); }
  }
  if (t.tocSuggest) card.createEl('div', { cls: 'lbchat-tocard-suggest', text: '可补：' + t.tocSuggest });
}
const stripStopped = s => String(s || '').replace(/\n*> 已停止生成。\s*$/, '').trim();

// ── A3 编辑：原地替换正文（编辑框在来源块之前）；Ctrl+Enter 保存、Esc 取消；写盘失败内容改回、编辑框留着 ──
function editText(mdEl, entryOrGet, save, focus = true) {
  const cur = () => (typeof entryOrGet === 'function' ? entryOrGet() : entryOrGet);
  const entry = cur();
  const parent = mdEl.parentNode;
  if (!parent || parent.querySelector('.lbchat-editor')) return null;
  const editor = createEl('textarea', { cls: 'lbchat-editor' }); editor.value = entry.content;
  const bar = createDiv({ cls: 'lbchat-editbar' });
  const ok = bar.createEl('button', { cls: 'lbchat-act lbchat-editsave', text: '保存修改' }); ok.type = 'button';
  const cancel = bar.createEl('button', { cls: 'lbchat-act lbchat-editcancel', text: '取消' }); cancel.type = 'button';
  bar.createEl('span', { cls: 'lbchat-edithint', text: 'Ctrl+Enter 保存 · Esc 取消' });
  parent.insertBefore(editor, mdEl); parent.insertBefore(bar, mdEl);
  mdEl.hidden = true;
  const grow = () => { try { editor.style.height = 'auto'; const vh = (window.innerHeight || 800) * 0.7; editor.style.height = Math.min(Number(editor.scrollHeight) || 120, vh) + 'px'; } catch {} };
  grow(); editor.oninput = grow;
  const close = () => { editor.remove(); bar.remove(); mdEl.hidden = false; };
  const doSave = async () => {
    const e0 = cur(); const prev = e0.content; e0.content = editor.value; ok.disabled = true;
    try { await save(e0); if (editor.isConnected) close(); }
    catch (e) { e0.content = prev; notice(NOT_SAVED + errText(e)); }
    finally { ok.disabled = false; }
  };
  ok.onclick = doSave; cancel.onclick = close;
  editor.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault?.(); doSave(); }
    else if (e.key === 'Escape') { e.preventDefault?.(); e.stopPropagation?.(); close(); }
  };
  editor._lbCancel = close;
  if (focus) { try { editor.focus({ preventScroll: true }); editor.setSelectionRange(editor.value.length, editor.value.length); } catch {} }
  return editor;
}
function editAnswer(el, t, focus) {
  const mdEl = el.querySelector('.lbchat-md'); if (!mdEl) return;
  // 按 id 取会话里当前那一轮（作答中 / 别的页写盘后会话会被读回合并）
  editText(mdEl, () => session.turns.find(x => x && x.id === t.id) || t, async cur => {
    const stored = archive.entries.find(x => x.id === cur.savedId);
    if (stored) { const prev = stored.content; stored.content = cur.content; try { await saveArchive(); } catch (e) { stored.content = prev; throw e; } }
    await enqueueWrite(saveSession); announce();
    await drawChat();
  }, focus);
}

// ── ② 追问绑定当前来源（10-04） ──
// 上一轮回答 = 最近一条没失败 / 没被停掉的回答；它「留下的来源」= 主要依据 + 其他相关里没删的，本会话保留（pin）的排最前，排除的不要
function lastAnswer() { for (let i = session.turns.length - 1; i >= 0; i--) { const t = session.turns[i]; if (t.role === 'assistant' && !t.failed) return t; } return null; }
function keptIds(t) {
  if (!t) return [];
  const removed = new Set(t.removed || []), ex = new Set(session.excluded);
  const kept = [...(t.sources || []), ...(t.related || [])].filter(s => !removed.has(srcKey(s))).map(s => s.id).filter(Boolean);
  return [...new Set([...session.pinned.filter(k => !removed.has(k)), ...kept])].filter(k => !ex.has(k));
}
function boundIds() { return session.follow === 'search' ? [] : keptIds(lastAnswer()); }
// N11「问这篇」：来源预设成这一篇（存页面状态，Dataview 重跑 / 换页回来还在），提交后清掉
let scope = pageState.scope && Array.isArray(pageState.scope.ids) && pageState.scope.ids.length ? pageState.scope : null;
const scopeOpts = () => (scope ? { scope: { ...scope } } : {});
function clearScope() { scope = null; LB.state.patch({ scope: null }); paintFollow(); }
function paintScopeChip() {
  scopeChip.empty(); scopeChip.hidden = !scope || readOnly || lane !== 'chat';
  composer.classList.toggle('has-scope', !scopeChip.hidden);
  if (scopeChip.hidden) return;
  scopeChip.createSpan({ cls: 'lbchat-scopechip-tag', text: '只问这篇' });
  const t = scopeChip.createEl('button', { cls: 'lbchat-scopechip-title', text: scope.title || '这一篇', attr: { title: '在右侧打开：' + (scope.title || '这一篇') } }); t.type = 'button';
  t.onclick = () => openNote({ note: scope.note, title: scope.title, id: (scope.ids || [])[0] });
  const x = scopeChip.createEl('button', { cls: 'lbchat-scopechip-x lbchat-scope-cancel', text: '×', attr: { title: '不只问这篇了，照常在全部收藏里找', 'aria-label': '取消只问这篇' } }); x.type = 'button';
  x.onclick = () => clearScope();
}
// 1020 她：两个词并排的小开关（选中的加深 + 下划线），点另一个就切过去；不写「改为……」
function segSwitch(parent, cls, opts, current, onPick) {
  const box = parent.createEl('span', { cls: 'lbchat-seg ' + cls, attr: { role: 'radiogroup' } });
  opts.forEach(([key, label, title], i) => {
    if (i) box.createEl('span', { cls: 'lbchat-seg-dot', text: '·' });
    const b = box.createEl('button', { cls: 'lbchat-seg-opt' + (key === current ? ' is-on' : ''), text: label, attr: { type: 'button', role: 'radio', 'aria-checked': String(key === current), title } });
    b.dataset.k = key;
    b.onclick = () => { if (key !== current) onPick(key); };
  });
  return box;
}
function paintEditChip() {
  editChip.empty();
  const t = editFrom ? session.turns.find(x => x.id === editFrom) : null;
  if (!t) editFrom = null;
  editChip.hidden = !t || readOnly || lane !== 'chat';
  composer.classList.toggle('has-edit', !editChip.hidden);
  if (editChip.hidden) return;
  editChip.createSpan({ cls: 'lbchat-scopechip-tag', text: '正在修改提问' });
  editChip.createSpan({ cls: 'lbchat-editchip-text', text: t.content || '' });
  const x = editChip.createEl('button', { cls: 'lbchat-scopechip-x lbchat-editchip-x', text: '×', attr: { title: '取消修改这一问', 'aria-label': '取消修改这一问' } });
  x.type = 'button';
  x.onclick = () => { editFrom = null; paintEditChip(); search.focus(); };
}
function paintFollow() {
  followBar.empty(); clearBox.empty(); clearBtn = null;
  const bound = session.follow === 'sources';
  followBar.hidden = readOnly || lane !== 'chat' || (!session.turns.length && !scope);
  clearBox.hidden = readOnly || lane !== 'chat' || !session.turns.length;
  paintScopeChip();
  paintEditChip();
  // 1028 她：提示跟着「追问 · 新问题」开关走（首次 / 问这篇照旧）
  search.placeholder = scope ? '问这篇里的内容…' : !session.turns.length ? (cfg().chatPlaceholder || '问点什么呢？') : bound ? '接着问，只用上面这些来源…' : '问个新问题，重新从全部收藏里找…';
  if (!clearBox.hidden) {
    clearBtn = clearBox.createEl('button', { cls: 'lbchat-follow-switch lbchat-clearall', text: '清空上下文', attr: { title: session.private ? '开始新对话（隐私模式：这段不进历史，8 秒内可撤销）' : '开始新对话（这段已自动存进历史）' } });
    clearBtn.type = 'button';
    clearBtn.onclick = () => clearSession();
    paintClear();
  }
  if (followBar.hidden) return;
  if (scope) { followBar.hidden = true; return; }   // 只问这篇：来源固定在输入框里那枚小条上（paintScopeChip），这一行不再重复
  // 追问 = 接着这段、只在上面留下的来源里答（还没有来源就接着这段重新搜）；新问题 = 重新搜整个收藏，这段自动进历史（隐私模式不进）
  // 1028 她：「新对话」改叫「新问题」（容易以为是清空），行为不变
  segSwitch(followBar, 'lbchat-followmode', [
    ['sources', '追问', '不重新检索，带着上面的对话和来源接着答。'],
    ['search', '新问题', session.private ? '重新从全部收藏里找（隐私模式：不开新段）。' : '重新从全部收藏里找；这一段自动存进历史。'],
  ], bound ? 'sources' : 'search', async key => { session.follow = key; session.followPicked = true; paintFollow(); await keepSession(); });
}
// A6：问答 AI 没配好的事先提示——空白页在「答案来自你的收藏…」下面一行，有会话时在输入框上方一行；「去设置」打开设置页 AI 栏
function paintCfgHint() {
  const off = !readOnly && aiReady(modelPick.hidden ? '' : modelPick.value) === false;
  const fill = el => {
    el.empty(); el.appendText('问答还没配 AI（归档、浏览、搜索不受影响）· ');
    const b = el.createEl('button', { cls: 'lbchat-cfgbtn', text: '去设置' }); b.type = 'button';
    b.onclick = () => { try { provider()?.openSetupPage?.('ai'); } catch (e) { notice(errText(e)); } };
  };
  const empty = [...bodyEl.children].find(n => n._lbEmpty);
  if (empty) {
    let h = empty.querySelector('.lbchat-cfghint');
    if (off && !h) { h = empty.createEl('div', { cls: 'lbchat-cfghint' }); fill(h); }
    else if (!off && h) h.remove();
  }
  cfgBar.hidden = !(off && lane === 'chat' && session.turns.length > 0);
  if (!cfgBar.hidden && !cfgBar.childNodes.length) fill(cfgBar);
}
// ⑤ 「清空」（10-04 改）：只清当前页面显示、开始一段新对话，不删记录——这一段已经自动存在历史里。
// M1：隐私模式下不进历史，清空后 8 秒内可撤销（不再弹原生确认）
async function clearSession() {
  if (blockSwitch()) return false;
  if (readOnly || !session.turns.length) return false;
  const prev = sessionSnapshot(), prevHist = hist;
  try { await enqueueWrite(() => saveToHistory(prev)); } catch (e) { notice('没清空：这段对话没能存进历史，内容还在：' + errText(e)); return false; }
  const ok = await startConversation(prev, prevHist);
  if (ok && prev.private) LB.undoNotice('已清空（隐私模式，这段不进历史）', () => startConversation(sessionSnapshot(), hist, { ...prev, private: true }), 8000);
  return ok;
}
async function startConversation(prev = sessionSnapshot(), prevHist = hist, next = null) {
  const keepPrivate = session.private;
  Object.assign(session, next ? { ...next, turns: ensureIds(next.turns || []) } : { id: uid(), startedAt: new Date().toISOString(), turns: [], excluded: [], pinned: [], follow: prefs.follow, followPicked: false });
  session.private = next ? !!next.private : keepPrivate;
  try { await enqueueWrite(() => writeJson(SESSION_PATH, sessionSnapshot())); announce(); }
  catch (e) { Object.assign(session, prev); hist = prevHist; notice('没清空：' + errText(e)); return false; }
  saveDraft(''); lastTop = 0; stick = true; back = null; unseen = false; struck.clear(); picks.clear(); openState.clear();
  LB.state.patch({ scrollTop: next ? undefined : 0 });
  paintPrivacy();
  resetViews();
  if (lane !== 'chat') await setLane('chat'); else await drawChat({ restore: 'bottom' });
  focusSearch();
  return true;
}

// ── 「已保存」栏 ──
async function drawArchive() {
  bodyEl.empty(); disposeArchive(); followBar.hidden = true; cfgBar.hidden = true;
  const addRow = bodyEl.createEl('div', { cls: 'lbchat-arc-add' });
  const ta = addRow.createEl('textarea', { cls: 'lbchat-arc-input' });
  ta.placeholder = '写一条自己的判断，Enter 存（Shift+Enter 换行）…';
  ta.rows = 1;
  // 1015「标作者」：这条判断是谁说的 / 关于哪位作者——小输入框，空着 = 我
  const who = addRow.createEl('input', { cls: 'lbchat-arc-author', attr: { type: 'text', placeholder: '作者（空 = 我）', 'aria-label': '作者', title: '这条判断标哪个作者（空着 = 我自己）' } });
  who.value = typeof LB.state.load().arcAuthor === 'string' ? LB.state.load().arcAuthor : '';
  if (readOnly) addRow.hidden = true;
  const saveIt = addRow.createEl('button', { cls: 'lbchat-arc-save', text: '存' });
  let saving = false;
  saveIt.onclick = async () => {
    const txt = ta.value.trim(); if (!txt || saving) return;
    const author = String(who.value || '').trim();
    saving = true;
    // 写盘成功才清输入框；失败字留在框里（§1.5）
    try { if (!(await archiveChange(() => archive.entries.unshift({ id: uid(), ts: new Date().toISOString(), kind: 'note', title: '', content: txt, author: author || '我' })))) return; }
    finally { saving = false; }
    ta.value = ''; LB.state.patch({ arcAuthor: author }); await drawArchive(); notice('已保存', 2000);
    try { bodyEl.querySelector('.lbchat-arc-input')?.focus?.({ preventScroll: true }); } catch {}
  };
  // 1015：Enter 直接存（组字中不算；Shift+Enter 换行）
  const enterSave = e => { if (e.isComposing || e.keyCode === 229 || e.key !== 'Enter' || e.shiftKey) return; e.preventDefault?.(); saveIt.onclick(); };
  ta.addEventListener('keydown', enterSave); who.addEventListener('keydown', enterSave);
  if (!archive.entries.length) { bodyEl.createEl('div', { cls: 'lbchat-empty', text: '还没有保存的内容。可以保存回答，或在上面记下自己的判断。' }); paintFloaters(); paintToc(); return; }
  // ⑥ 已保存：默认每条只一行标题（回答 = 提问原话；自己写的判断 = 第一行），点开才展开正文
  for (const e of archive.entries) {
    const item = bodyEl.createEl('details', { cls: 'lbchat-arc-item' });
    item.dataset.savedId = String(e.id);
    const headEl = item.createEl('summary', { cls: 'lbchat-arc-head' });
    if (e.kind === 'note') headEl.createEl('span', { cls: 'lbchat-arc-who', text: e.author || '我', attr: { title: '作者' } });
    headEl.createEl('span', { cls: 'lbchat-arc-title', text: (e.title || String(e.content || '').trim().split('\n')[0] || '未命名').replace(/^#+\s*/, '') });
    headEl.createEl('span', { cls: 'lbchat-arc-when', text: fmtTs(e.ts) });
    const meta = item.createEl('div', { cls: 'lbchat-arc-meta' });
    meta.createEl('span', { cls: 'lbchat-arc-kind', text: e.kind === 'note' ? `判断 · ${e.author || '我'}` : 'AI 报告' });
    const b = item.createEl('div', { cls: 'lbchat-arc-body' });
    archiveDisposers.push(await renderScoped(e.content, b));
    bindSources(b, e.sources || []); enhanceMermaid(b);
    if (readOnly) continue;
    const edit = meta.createEl('button', { cls: 'lbchat-act', text: '编辑' }); edit.type = 'button';
    edit.onclick = () => { item.open = true; editText(b, e, async () => { await saveArchive(); await drawArchive(); }); };
    // 1015「可简单删除」：× 放在标题那一行（不用先点开），点了不展开这一条
    const del = headEl.createEl('button', { cls: 'lbchat-arc-del', text: '✕', attr: { title: '删除（几秒内可撤销）', 'aria-label': '删除这条' } }); del.type = 'button';
    // A15：删了几秒内可撤销（不弹确认，保持她「不弹确认」的风格）；撤销写盘失败照固定句式说
    del.onclick = async ev => {
      ev?.preventDefault?.(); ev?.stopPropagation?.();
      const index = archive.entries.findIndex(x => x.id === e.id);
      if (!(await archiveChange(() => { archive.entries = archive.entries.filter(x => x.id !== e.id); }))) return;
      await drawArchive();
      const title = (e.title || String(e.content || '').trim().split('\n')[0] || '未命名').replace(/^#+\s*/, '').slice(0, 20);
      LB.undoNotice(`已删除「${title}」`, async () => {
        const ok = await archiveChange(() => { archive.entries.splice(Math.min(Math.max(index, 0), archive.entries.length), 0, e); });
        if (!ok) return true;   // archiveChange 已经说过「没保存上…」，别再说一遍
        if (lane === 'archive') await drawArchive();
        return true;
      }, 6000);
    };
  }
  paintFloaters(); paintToc();
}
function fmtTs(ts) { try { const d = new Date(ts); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; } catch { return ''; } }

// ── 回答下面的来源（第 10 批）：「主要依据」= 送进模型的那些（带 [来源N]），「其他相关」= 候选池其余（默认收起）。
// A1：× 之后那行留在原位划掉（本页内），只剩「恢复」；summary 计数按留下的算。重开页面后被删的照旧不显示
const srcKey = s => s.id || s.note || s.title;
function drawSources(box, el, t) {
  const primary = t.sources || [], related = t.related || [];
  if (!primary.length && !related.length) return;
  const removed = new Set(t.removed || []);
  const canEdit = !readOnly && !isBusy();
  const selected = picks.get(t.id) || new Map();
  picks.set(t.id, selected);
  let bulk = null, bulkCount = null;
  const paintBulk = () => { if (!bulk) return; bulk.hidden = !selected.size; bulkCount.setText(`已选 ${selected.size} 条`); el.classList.toggle('lbchat-selecting', selected.size > 0); };
  // 加入来源 = 「其他相关」里的提为主要依据，并且和主要依据里选中的一起「保留」（本会话之后的追问 / 重答都带上、排最前）
  const promote = list => {
    const ids = list.map(src => src.id).filter(Boolean);
    if (!ids.length) return 0;
    session.pinned = idList([...session.pinned, ...ids]);
    session.excluded = session.excluded.filter(k => !ids.includes(k));
    t.removed = (t.removed || []).filter(k => !ids.includes(k));
    for (const k of ids) struck.delete(t.id + ':' + k);
    let next = Math.max(0, ...(t.sources || []).map(x => Number(x.citation) || 0));
    const moved = (t.related || []).filter(src => ids.includes(src.id));
    t.sources = [...(t.sources || []), ...moved.map(src => ({ ...src, citation: ++next, tier: 'primary', added: true }))];
    t.related = (t.related || []).filter(src => !ids.includes(src.id));
    t.added = idList([...(t.added || []), ...moved.map(src => src.id)]);
    if (moved.length) for (const s of moved) flashKeys.add(t.id + ':' + srcKey(s));
    return ids.length;
  };
  // × / 删除 = 本会话排除（可恢复）：记进这一轮的 removed，也记进会话的 excluded；排除压过保留
  const drop = list => {
    const keys = list.map(srcKey).filter(Boolean);
    t.removed = idList([...(t.removed || []), ...keys]);
    session.excluded = idList([...session.excluded, ...keys]);
    session.pinned = session.pinned.filter(k => !keys.includes(k));
    t.added = (t.added || []).filter(k => !keys.includes(k));
    for (const k of keys) struck.add(t.id + ':' + k);
  };
  const restore = keys => {
    const back = new Set(keys);
    t.removed = (t.removed || []).filter(k => !back.has(k));
    session.excluded = session.excluded.filter(k => !back.has(k));
    for (const k of keys) struck.delete(t.id + ':' + k);
  };
  const togglePin = src => srcOp(() => { const k = src.id; if (session.pinned.includes(k)) session.pinned = session.pinned.filter(x => x !== k); else promote([src]); }, t.id);
  const hitText = src => {
    const parts = (src.excerpts || []).filter(p => p && p.text).slice(0, 2);
    const clip = x => { const s = String(x || '').replace(/\s+/g, ' ').trim(); return s.length > 140 ? s.slice(0, 140) + '…' : s; };
    if (parts.length) return parts.map(p => `${partWhere(p) || '原文'}：${clip(p.text)}`);
    if (src.excerpt) return [`${partWhere({ field: src.excerpt_field || '' }) || '原文'}：${clip(src.excerpt)}`];
    return [];
  };
  const mdEl = el.querySelector('.lbchat-md');
  // 每行：选中圈 · 标题（点开原文；「我保存的」带小标、原地展开）· ↑ 引用处 · 命中 · 保留 · ×
  const row = (list, src, label, tier) => {
    const key = srcKey(src);
    const gone = key && removed.has(key);
    if (gone && !struck.has(t.id + ':' + key)) return;
    const line = list.createEl('div', { cls: 'lbchat-srcrow' + (gone ? ' is-removed' : '') });
    if (key) line.dataset.srcKey = key;
    if (flashKeys.delete(t.id + ':' + key)) line.classList.add('lbchat-flash');
    if (!gone && canEdit && key) {
      const on = selected.has(key);
      const pick = line.createEl('button', { cls: 'lbchat-src-check' + (on ? ' is-on' : ''), attr: { role: 'checkbox', 'aria-checked': String(on), 'aria-label': '选中：' + (src.title || ''), title: '选中（可多选）' } });
      pick.type = 'button'; pick.dataset.k = 'pick:' + key;
      if (on) line.classList.add('is-picked');
      pick.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      pick.onclick = e => { e?.stopPropagation?.(); const now = !selected.has(key); if (now) selected.set(key, src); else selected.delete(key); pick.classList.toggle('is-on', now); pick.setAttribute('aria-checked', String(now)); line.classList.toggle('is-picked', now); paintBulk(); };
    }
    if (src.source_kind === 'saved') line.createEl('span', { cls: 'lbchat-src-kind', text: '我保存的' });
    const a = line.createEl('a', { text: label });
    const where = evidenceWhere(src);
    if (where) a.setAttribute('title', '命中：' + where);
    a.onclick = () => { markOrigin(line); return openNote(src); };
    const acts = line.createEl('span', { cls: 'lbchat-srcrow-acts' });
    if (gone) {
      const rb = acts.createEl('button', { cls: 'lbchat-act lbchat-src-restore', text: '恢复', attr: { title: '放回来源（本会话之后的追问 / 重答照常用它）' } }); rb.type = 'button'; rb.dataset.k = 'restore:' + key;
      rb.onclick = () => srcOp(() => restore([key]), t.id);
      return;
    }
    // F5：本轮正文里引用过它 → 「↑ 引用处」跳到第一个胶囊
    if (tier === 'primary' && mdEl && mdEl.querySelector(`button.lbchat-cite[data-cite="${src.citation}"]`)) {
      const up = acts.createEl('button', { cls: 'lbchat-act lbchat-src-back', text: '↑ 引用处', attr: { title: '跳到回答里引用它的地方' } }); up.type = 'button'; up.dataset.k = 'up:' + key;
      up.onclick = () => { const c = mdEl.querySelector(`button.lbchat-cite[data-cite="${src.citation}"]`); if (c) jumpTo(c, { flash: true }); };
    }
    const lines = hitText(src);
    if (lines.length) {
      const hk = `${t.id}:hit:${key}`;
      const open = openState.has(hk);
      const hit = acts.createEl('button', { cls: 'lbchat-act lbchat-src-hitbtn' + (open ? ' is-on' : ''), text: '命中', attr: { title: '看这一篇命中的原文', 'aria-expanded': String(open) } }); hit.type = 'button'; hit.dataset.k = 'hit:' + key;
      // 命中原文就挂在这一行下面（同一个列表里，紧跟着它）；再点收起
      const detail = list.createEl('div', { cls: 'lbchat-src-hit' }); detail.hidden = !open;
      for (const l of lines) detail.createEl('div', { text: l });
      hit.onclick = () => { detail.hidden = !detail.hidden; const now = !detail.hidden; if (now) openState.add(hk); else openState.delete(hk); hit.setAttribute('aria-expanded', String(now)); hit.classList.toggle('is-on', now); };
    }
    if (src.source_kind === 'saved') drawSavedInline(list, t, src);
    if (canEdit && src.id) { const on = session.pinned.includes(src.id); const pin = acts.createEl('button', { cls: 'lbchat-act lbchat-src-pin' + (on ? ' is-on' : ''), text: on ? '已保留' : '保留', attr: { title: on ? '取消保留' : '本会话后面的追问 / 重答都带上这篇（可取消）', 'aria-pressed': String(on) } }); pin.type = 'button'; pin.dataset.k = 'pin:' + key; pin.onclick = () => togglePin(src); }
    if (canEdit && key) { const x = acts.createEl('button', { cls: 'lbchat-act lbchat-src-del', text: '×', attr: { title: '从来源里删掉（本会话不再用，可恢复）' } }); x.type = 'button'; x.dataset.k = 'del:' + key; x.onclick = () => srcOp(() => drop([src]), t.id); }
  };
  // 收起时 summary 后面的浅色小字（默认仍收起，她 10-03 验收过）；展开就不再提示
  const summaryOf = (d, text, list, hint) => {
    const s = d.createEl('summary'); s.appendText(text);
    const kept = list.filter(x => x.id && session.pinned.includes(x.id)).length;
    if (kept) s.createEl('span', { cls: 'lbchat-src-kept', text: `已保留 ${kept}` });
    if (hint && canEdit) s.createEl('span', { cls: 'lbchat-src-hint', text: '点开可多选 / 保留 / 删除来源' });
  };
  const details = (cls, k) => {
    const d = box.createEl('details', { cls });
    const sk = `${t.id}:${k}`;
    if (openState.has(sk)) d.open = true;
    d.dataset.part = k;
    d.addEventListener('toggle', () => { if (d.open) openState.add(sk); else openState.delete(sk); });
    return d;
  };
  const visible = list => list.filter(s => !removed.has(srcKey(s)) || struck.has(t.id + ':' + srcKey(s)));
  const keptPrimary = primary.filter(s => !removed.has(srcKey(s))), keptRelated = related.filter(s => !removed.has(srcKey(s)));
  let hinted = false;
  if (visible(primary).length || !related.length) {
    const refs = details('lbchat-src', 'primary');
    summaryOf(refs, related.length ? `主要依据 · ${keptPrimary.length}` : `参考材料 · ${keptPrimary.length}`, keptPrimary, hinted = keptPrimary.length > 0);
    for (const src of visible(primary)) row(refs, src, `[来源${src.citation}] ${src.title}`, 'primary');
  }
  if (visible(related).length) {
    const more = details('lbchat-src lbchat-src-more', 'related');
    summaryOf(more, `可能相关 · ${keptRelated.length}`, keptRelated, !hinted);
    for (const src of visible(related)) row(more, src, src.title, 'related');
  }
  if (canEdit) {
    bulk = box.createEl('div', { cls: 'lbchat-src-bulk' }); bulk.hidden = true;
    bulkCount = bulk.createEl('span', { cls: 'lbchat-src-bulkcount' });
    const add = bulk.createEl('button', { cls: 'lbchat-act lbchat-src-add', text: '加入来源', attr: { title: '选中的「可能相关」提为主要依据；选中的都保留（之后的追问 / 重答都带上、必须用到）' } }); add.type = 'button';
    const del = bulk.createEl('button', { cls: 'lbchat-act lbchat-src-bulkdel', text: '删除', attr: { title: '从来源里删掉（本会话不再用，可恢复）' } }); del.type = 'button';
    const cancel = bulk.createEl('button', { cls: 'lbchat-act', text: '取消' }); cancel.type = 'button';
    add.onclick = () => { let n = 0; const list = [...selected.values()]; selected.clear(); const p = srcOp(() => { n = promote(list); }, t.id); if (n) notice(`已加入 ${n} 条来源：重新回答时排最前、逐条用到`, 3000); return p; };
    del.onclick = () => { const list = [...selected.values()]; const n = list.length; selected.clear(); const p = srcOp(() => drop(list), t.id); if (n) notice(`已删除 ${n} 条来源（可恢复）`, 2500); return p; };
    cancel.onclick = () => { selected.clear(); for (const b of box.querySelectorAll('.lbchat-src-check.is-on')) { b.classList.remove('is-on'); b.setAttribute('aria-checked', 'false'); } for (const r of box.querySelectorAll('.lbchat-srcrow.is-picked')) r.classList.remove('is-picked'); paintBulk(); };
    paintBulk();
  }
  const added = (t.added || []).filter(k => session.pinned.includes(k) && !removed.has(k));
  if ((removed.size || added.length) && !readOnly) {
    const bar = box.createEl('div', { cls: 'lbchat-actions lbchat-src-redo' });
    // 保留过的（含前几轮的）排最前，一起交给重答；删掉的不在里面
    const kept = [...keptPrimary, ...keptRelated].map(s => s.id).filter(Boolean);
    const keep = [...new Set([...session.pinned.filter(k => !removed.has(k)), ...kept])];
    const label = added.length ? `加入后重新回答（${keep.length} 条，含手动加入 ${added.length} 条）` : `按剩下的 ${keep.length} 条重新回答`;
    const redo = bar.createEl('button', { cls: 'lbchat-act', text: label }); redo.type = 'button'; redo.dataset.k = 'redo';
    redo.disabled = isBusy() || !keep.length || !t.q;
    redo.onclick = () => submit(t.q, { sourceIds: keep });
    const undo = bar.createEl('button', { cls: 'lbchat-act', text: `恢复删掉的 ${removed.size} 条` }); undo.type = 'button'; undo.hidden = !removed.size; undo.dataset.k = 'undo';
    undo.onclick = () => srcOp(() => restore([...(t.removed || [])]), t.id);
  }
}
const flashKeys = new Set();
// A12：「我保存的」来源——行下面原地展开那条保存的正文（同「命中」款式），块尾「在「已保存」里打开」
function drawSavedInline(list, t, src) {
  const sk = `${t.id}:saved:${srcKey(src)}`;
  const box = list.createEl('div', { cls: 'lbchat-src-saved' });
  box.dataset.savedKey = srcKey(src);
  box.hidden = !openState.has(sk);
  const fill = async () => {
    if (box._lbFilled) return; box._lbFilled = true;
    const entry = archive.entries.find(e => String(e.id) === String(src.saved_id));
    if (!entry) { box.createEl('div', { text: '这条「已保存」已经删掉了' }); return; }
    const body = box.createEl('div', { cls: 'lbchat-src-saved-body' });
    const d = await renderScoped(entry.content, body);
    const v = views.get(t.id); if (v) { const prev = v.dispose; v.dispose = () => { prev(); d(); }; } else archiveDisposers.push(d);
    const go = box.createEl('button', { cls: 'lbchat-act lbchat-src-saved-open', text: '在「已保存」里打开' }); go.type = 'button';
    go.onclick = () => openSavedEntry(src.saved_id);
  };
  if (!box.hidden) fill();
  box._lbToggle = (force) => { const open = force ?? box.hidden; box.hidden = !open; if (open) { openState.add(sk); fill(); } else openState.delete(sk); };
}
// 到「已保存」栏、展开并亮一下那一条（存回答后的「打开」、「我保存的」来源里的「在「已保存」里打开」共用）
async function openSavedEntry(id) {
  await setLane('archive');
  const item = [...bodyEl.querySelectorAll('.lbchat-arc-item')].find(x => x.dataset.savedId === String(id));
  if (!item) { notice('这条「已保存」已经删掉了', 2500); return false; }
  item.open = true; item.classList.add('lbchat-flash'); setTimeout(() => item.classList.remove('lbchat-flash'), 1300);
  try { item.scrollIntoView?.({ block: 'nearest' }); } catch {}
  return true;
}
function openSavedInline(src, fromCite) {
  // 先找到这一行所在的回答（从胶囊点进来就是胶囊所在那一轮；从行标题点就是那一行）
  const answer = fromCite?.closest?.('.lbchat-answer') || null;
  const key = srcKey(src);
  // 1104 作者（「我保存的」点不出来）：querySelectorAll 给的是 NodeList，真浏览器里没有 filter——以前这里直接抛错、什么都不发生
  const rows = [...(answer || bodyEl).querySelectorAll('.lbchat-srcrow')].filter(r => r.dataset.srcKey === key);
  const line = rows[rows.length - 1];
  if (!line) return;
  const d = line.closest('details');
  if (d && !d.open) { d.open = true; const t = session.turns.find(x => x.id === line.closest('.lbchat-answer')?.dataset.key); if (t) openState.add(`${t.id}:${d.dataset.part}`); }
  let box = line.nextElementSibling;
  while (box && !box.classList.contains('lbchat-src-saved') && !box.classList.contains('lbchat-srcrow')) box = box.nextElementSibling;
  if (!box || !box.classList.contains('lbchat-src-saved')) return;
  if (fromCite) { box._lbToggle?.(true); jumpTo(line, { flash: true, keepBack: true }); }
  else box._lbToggle?.();
}

// ── 正在生成的回答（A2 / A4）：登记在插件对象上（§5.3 chatInFlight），别的问收藏页（换页回来的新页）照样看得见出字和阶段 ──
const inflight = () => provider()?.chatInFlight || null;
function inFlightElsewhere() { const f = inflight(); return !!(f && f.page !== pageId); }
// 「忙」统一判定：自己在答，或者别的问收藏页在答（同一时刻只答一问）
function isBusy() { return busy || inFlightElsewhere(); }
// 1026 她（「还在回答，切不了」）：后台在答的那一问属于哪段对话——切到历史里别的一段、清空开新段都照常让切；
// 流式那一块和阶段字只画在它自己那段里（回到那段接着看出字），别的段只在输入框上面一行说「后台还在回答」
function liveHere(f = inflight()) { return !!f && (!f.convId || f.convId === session.id); }
// 隐私模式那段还在答时切走就找不回来了（不进历史）：只有这种情况还拦
const PRIVATE_BUSY = '隐私模式这段还在回答，切走就找不回来了：等它答完再切';
function blockSwitch() { if (isBusy() && liveHere() && session.private) { notice(PRIVATE_BUSY, 3000); return true; } return false; }
function phaseText() { const f = inflight(); return f && f.phase ? f.phase + '…' : '正在处理…'; }
function showPhase(text) {
  const f = inflight(); if (f && f.page === pageId) { f.phase = text; try { app.workspace.trigger?.('link-brain:chat-live', pageId); } catch {} }
  paintPhase();
}
function paintPhase() { for (const el of bodyEl.querySelectorAll('.lbchat-phase')) el.setText(phaseText()); if (stick) follow(); }
// 1026 她：生成状态写在问题下面——还没出字时「正在检索…· 8 秒」，出字以后回答顶上一行「正在写…· 20 秒」（停止在输入框右边）
function drawThink() {
  const th = bodyEl.createEl('div', { cls: 'lbchat-think' }); th.createEl('span', { cls: 'lbchat-dot' });
  th.createEl('span', { cls: 'lbchat-phase', text: phaseText() }); th.createEl('span', { cls: 'lbchat-elapsed' });
  tickElapsed(); return th;
}
let elapsedTimer = null;
function tickElapsed() {
  const paint = () => {
    const f = inflight(), els = bodyEl.querySelectorAll('.lbchat-elapsed');
    if (!f || !els.length || !wrap.isConnected) { clearInterval(elapsedTimer); elapsedTimer = null; return; }
    const sec = Math.max(0, Math.round((Date.now() - (Number(f.startedAt) || Date.now())) / 1000));
    for (const e of els) e.setText(sec >= 1 ? ` · ${sec} 秒` : '');
  };
  paint();
  if (!elapsedTimer && inflight()) { elapsedTimer = setInterval(paint, 1000); try { elapsedTimer.unref?.(); } catch {} }
}
LB.onUnload(() => { clearInterval(elapsedTimer); elapsedTimer = null; });
function paintBg() {
  const f = inflight();
  const show = !readOnly && lane === 'chat' && isBusy() && !!f && !liveHere(f);
  bgBar.empty(); bgBar.hidden = !show;
  if (!show) return;
  const q = String(f.q || '').replace(/\s+/g, ' ').trim();
  bgBar.createSpan({ cls: 'lbchat-bgbar-text', text: `后台还在回答：「${q.length > 24 ? q.slice(0, 24) + '…' : q}」` });
  if (!f.private && f.convId) { const go = bgBar.createEl('button', { cls: 'lbchat-act lbchat-bg-go', text: '回去看', attr: { title: '回到那段对话，接着看它出字' } }); go.type = 'button'; go.onclick = () => restoreConversation(f.convId); }
  const st = bgBar.createEl('button', { cls: 'lbchat-act lbchat-bg-stop', text: '停止' }); st.type = 'button'; st.onclick = () => stopAnswer();
}
// 换页 / 切走时页面整块暂存，暂存期间来的字只记在插件上；挂回来时补画一次（还在答、答的是这一段）
function resumeLive() {
  const f = inflight();
  paintBg();
  if (!f || lane !== 'chat' || !liveHere(f)) return;
  if (f.text) { bodyEl.querySelector('.lbchat-think')?.remove(); ensureLive(f); scheduleLive(true); }
  else drawChat();
}
// 流式那一块：div.lbchat-md（已排好版的整行）+ span.lbchat-live-tail（最后一行还没写完的纯文本）
function ensureLive(f) {
  if (liveView && liveView.key === f.id && liveView.el.parentNode === bodyEl) return liveView;
  disposeLive();
  const el = createDiv({ cls: 'lbchat-turn lbchat-answer lbchat-live' }); el.dataset.key = f.id;
  const stat = el.createEl('div', { cls: 'lbchat-genstat' }); stat.createEl('span', { cls: 'lbchat-dot' });
  stat.createEl('span', { cls: 'lbchat-phase', text: phaseText() }); stat.createEl('span', { cls: 'lbchat-elapsed' });
  const md = el.createEl('div', { cls: 'lbchat-md' });
  const tail = el.createEl('span', { cls: 'lbchat-live-tail' });
  const think = bodyEl.querySelector('.lbchat-think');
  if (think) think.replaceWith(el); else bodyEl.append(el);
  liveView = { key: f.id, el, md, tail, head: '', dispose: null };
  tickElapsed();
  return liveView;
}
// 节流：距上次渲染 ≥200ms 且上一次渲染完了才渲染；渲染中途又来字就记一笔，完了补一次
let liveTimer = null, liveLast = 0, liveBusy = false, liveDirty = false;
function scheduleLive(now = false) {
  if (liveBusy) { liveDirty = true; return; }
  if (liveTimer) { if (!now) return; clearTimeout(liveTimer); liveTimer = null; }
  const wait = now ? 0 : Math.max(0, 200 - (Date.now() - liveLast));
  liveTimer = setTimeout(async () => {
    liveTimer = null; liveBusy = true; liveDirty = false;
    try { const f = inflight(); if (f && lane === 'chat' && wrap.isConnected && liveHere(f)) await renderLive(f); }
    finally { liveBusy = false; liveLast = Date.now(); if (liveDirty) { liveDirty = false; scheduleLive(); } }
  }, wait);
}
async function renderLive(f) {
  const lv = ensureLive(f);
  const text = String(f.text || '');
  const cut = text.lastIndexOf('\n');
  const headMd = text.slice(0, cut + 1), tailText = text.slice(cut + 1);
  if (headMd && headMd !== lv.head) {
    const off = createDiv();
    const dispose = await renderScoped(headMd, off);
    if (liveView !== lv) { dispose(); return; }
    bindSources(off, [], { pending: true });
    bindSeeImg(off);
    lv.md.replaceChildren(...off.childNodes);
    try { lv.dispose?.(); } catch {}
    lv.dispose = dispose; lv.head = headMd;
  }
  lv.tail.setText(tailText);
  if (stick) follow(); else markUnseen();
  paintTocLive();
}
// 模型写的 [看图：来源N 图M] 在流式时先显示成小胶囊占位（和 ask.py 的 _SEE_IMG 同一条）；答完由后端换成真图
const SEE_IMG = /[ \t]*\[看图[：:]\s*来源\s*(\d+)\s*[，,、 ]*图\s*(\d+)\]/g;
function bindSeeImg(el) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const text = node.textContent; const matches = [...text.matchAll(SEE_IMG)]; if (!matches.length) continue;
    const frag = document.createDocumentFragment(); let last = 0;
    for (const m of matches) {
      frag.append(document.createTextNode(text.slice(last, m.index)));
      const ph = document.createElement('span'); ph.className = 'lbchat-imgph'; ph.textContent = `图 · 来源${m[1]} 图${m[2]}`; frag.append(ph);
      last = m.index + m[0].length;
    }
    frag.append(document.createTextNode(text.slice(last))); node.replaceWith(frag);
  }
}

// 从目录页带词跳过来要自动问的那一句是新问题：照常检索，不绑上一轮的来源
let nextFresh = !!provider()?.pendingArchiveQuestion;
// opts.sourceIds（第 10 批「按剩下的重新回答」）：只用这些来源再答一次；opts.scope（N11）：只问这一篇；opts.fresh：照常检索
async function submit(raw, opts = {}) {
  if (readOnly) return;
  const text = (raw || '').trim(); if (!text) return;
  if (isBusy()) { enqueue(text, opts); return; }
  const p = provider(); if (!p) return;
  const q = text.replace(/^\//, '').trim(); if (!q) return;
  if (editFrom && !opts.expand) { const from = editFrom; editFrom = null; paintEditChip(); if (session.turns.some(x => x.id === from) && !(await rewindTo(from))) return; }
  const askedAt = new Date().toISOString();
  const fresh = !!opts.fresh || nextFresh; nextFresh = false;
  // 1015「展开」：绑定那一答的 turn + 来源 id（opts.expand = {turnId, ids, q, label, of}），只在这些来源里展开，不再发固定话术给「上一答」
  const ex = opts.expand && Array.isArray(opts.expand.ids) && opts.expand.ids.length ? opts.expand : null;
  const sc = Array.isArray(opts.sourceIds) || ex ? null : (opts.scope || scope);
  const ids = ex ? ex.ids : Array.isArray(opts.sourceIds) ? opts.sourceIds : sc ? sc.ids : null;
  const reask = Array.isArray(ids);
  const bound = !reask && !fresh ? boundIds() : [];
  // 1026 她：「追问」= 接着这段聊——不再在上一答的来源里重新检索（检索一轮就够），带对话直接问模型，模型可以用自己的知识；
  // 新回答沿用上一答未划掉的来源，里面的 [来源N] 照样能点；若中途手动「加入来源」加了上一答正文没出现过的新笔记，切回 sourceIds 读新笔记正文
  const prevAns = lastAnswer();
  const prevRemoved = new Set(prevAns?.removed || []), prevEx = new Set(session.excluded);
  const prevSrcs = prevAns?.sources || [];
  const prevSrcIdSet = new Set(prevSrcs.map(s => s.id).filter(Boolean));
  const hasNewPins = session.pinned.some(k => !prevRemoved.has(k) && !prevEx.has(k) && !prevSrcIdSet.has(k));
  const chatFollow = !ex && !sc && !reask && !fresh && bound.length > 0 && !hasNewPins;
  const chatSources = chatFollow ? prevSrcs.filter(s => !prevRemoved.has(srcKey(s)) && (!s.id || !prevEx.has(s.id))) : [];
  const chatAvoid = chatFollow ? prevSrcs.filter(s => prevRemoved.has(srcKey(s)) || (s.id && prevEx.has(s.id)))
    .map(s => `[来源${s.citation || ''}]《${s.title || ''}》`.trim()).filter(Boolean) : [];
  const pinned = reask ? ids : bound.length && !chatFollow ? bound : null;
  const mode = ex ? 'expand' : sc ? 'scope' : reask ? 'reask' : bound.length ? 'follow' : 'ask';
  // A5「重试」要原样再问一次：记下这一问用的来源 / 是否重新检索
  const retry = ex ? { expand: { ...ex, ids: [...ex.ids] } } : reask ? { sourceIds: [...ids] } : chatFollow ? {} : bound.length ? { sourceIds: [...bound] } : fresh ? { fresh: true } : {};
  if (sc && scope) clearScope();
  // 1015「默认清空」：重新搜的新问题（含「问这篇」）默认开新对话；她选了「接着这段」/ 隐私模式 / 重试那一问时不清
  // 1020：只有「新对话」档才开新段（「追问」档接着这段，没来源时照常重新搜）；keepThread 这个旧偏好不再出现在界面
  const newThread = (mode === 'ask' || mode === 'scope') && session.follow !== 'sources' && !opts.keep && !session.private && session.turns.length > 0;
  const report = !ex && !!prefs.report;
  const backendQ = ex ? `展开「${ex.label || ex.q || ''}」的细节（原问题：${ex.q || ''}）` : report ? '/报告 ' + q : q;
  const userTurn = { id: uid(), role: 'user', content: q, mode, askedAt, ...(report ? { report: true } : {}), ...(pinned ? { sources: pinned.length } : {}), ...(sc ? { scopeTitle: sc.title || '', ...(sc.note ? { scopeNote: sc.note } : {}), ...(sc.ids?.[0] ? { scopeId: sc.ids[0] } : {}) } : {}), ...(ex ? { expandOf: ex.of || '' } : {}) };
  const answerId = uid();
  // 第一个 await 之前同步登记（两页不会各取一条并发）
  busy = true;
  const info = { page: pageId, id: answerId, userTurnId: userTurn.id, convId: session.id, private: !!session.private, q, askedAt, phase: '', text: '', startedAt: Date.now() };
  p.chatInFlight = { ...info };
  let turn = null, shown = '';
  try {
    // 1026 她：「发上去以后这里怎么没有一个提问」——原先先等写盘（上一段进历史、这一问进会话文件）再画气泡，写链一慢问题就不见。
    // 现在：内存里先换段、先挂上这一问、当场画出来（不等模型、不等写盘），写盘排在写链里随后做。
    if (newThread) {
      // 这段先进历史（写不进就不清：把上一段接回这一问前面，和原先「照旧接在这段后面问」一样）
      const prev = sessionSnapshot();
      beginFresh(); info.convId = session.id; p.chatInFlight.convId = session.id;
      const freshId = session.id;
      enqueueWrite(() => saveToHistory(prev)).catch(e => {
        notice('这段没能存进历史，新问题先接在这段后面：' + errText(e));
        if (session.id !== freshId || !session.turns.some(t => t.id === userTurn.id)) return;
        Object.assign(session, { id: prev.id, startedAt: prev.startedAt, turns: [...ensureIds(prev.turns), ...session.turns], excluded: prev.excluded || [], pinned: prev.pinned || [], follow: prev.follow, followPicked: prev.followPicked });
        info.convId = session.id; const f = inflight(); if (f && f.id === answerId) f.convId = session.id;
        resetViews(); drawChat();
      });
    }
    session.turns.push(userTurn);
    if (ex) markExpanded(ex, userTurn.id);
    stick = true; userAt = 0; back = null; unseen = false;
    paintSend();
    const drawn = drawChat({ restore: 'bottom' });
    keepSession();   // 写链串行：上面那次「进历史」先写完、这次才写会话（失败只提示，内存里的这一问不动）
    await drawn; follow();
    // 展开只带被展开那一答（问题 + 回答）当上下文：省 token，也不会被当成新话题
    const exTurn = ex ? session.turns.find(x => x.id === ex.of) : null;
    const history = ex ? (exTurn ? [{ role: 'user', content: exTurn.q || ex.q || '' }, { role: 'assistant', content: exTurn.content }] : [])
      : session.turns.filter(t => t.role === 'user' || t.role === 'assistant').filter(t => !t.failed)
        .map(t => ({ role: t.role === 'assistant' ? 'assistant' : 'user', content: t.content })).slice(0, -1);
    // 会话级约束显式传给后端：没排除 / 没保留时请求和以前一模一样
    const constraints = { ...(session.excluded.length ? { excludeIds: [...session.excluded] } : {}), ...(session.pinned.length ? { pinIds: [...session.pinned] } : {}) };
    // 1018 v2.1 §5：接着这段问时带上一答的 turn_id / 会话线 id（后端按它继承来源、解析「第 N 篇」）；新话题 / 展开不带
    const prevAnswer = (ex || fresh || newThread) ? null : [...session.turns].reverse().find(t => t.role === 'assistant' && !t.failed && typeof t.turnId === 'string' && t.turnId && t.id !== answerId);
    const link = prevAnswer ? { parentTurnId: prevAnswer.turnId, ...(prevAnswer.threadId ? { threadId: prevAnswer.threadId } : {}) } : {};
    const r = await p.answerArchive({ question: backendQ, model: modelPick.hidden ? '' : modelPick.value, history, ...(pinned ? { sourceIds: pinned } : {}), ...constraints, ...link, tag: 'chat',
      ...(ex ? { turnId: ex.turnId, expandIds: [...ex.ids] } : {}),
      ...(chatFollow ? { mode: 'chat', ...(chatAvoid.length ? { avoid: chatAvoid } : {}) } : {}),
      onPhase: showPhase,
      onDelta: delta => {
        shown += delta;
        const f = inflight(); if (f && f.id === answerId) { f.text = (f.text || '') + delta; try { app.workspace.trigger?.('link-brain:chat-live', pageId); } catch {} }
        if (!wrap.isConnected || lane !== 'chat' || !liveHere(f)) return;   // 已脱离页面的旧闭包 / 她切去了别的一段：只把字记在插件上
        if (f && f.text) { ensureLive(f); scheduleLive(); }
        if (stick) follow(); else markUnseen();
      } });
    if (r.status === 'cancelled') {
      // 停止：留下已经生成的那半截，明确标「已停止」；算失败轮次（不进追问上下文、不给收藏 / 导出）
      const part = (r.markdown || shown || '').trim();
      turn = { id: answerId, role: 'assistant', failed: true, stopped: true, content: (part ? part + '\n\n' : '') + '> 已停止生成。', sources: r.sources || [], related: r.related || [], q, askedAt, retry, mode };
    } else turn = { id: answerId, role: 'assistant', content: r.markdown || '没有可用的回答。', sources: (r.sources || []).length ? r.sources : chatSources, related: r.related || [], q, askedAt, ...answerShape(r), ...(ex ? { expandOf: ex.of || '' } : {}) };
  } catch (e) {
    const payload = e && e.payload || {};
    const sources = payload.sources || [], related = payload.related || [];
    const kind = e?.kind || 'api';
    const content = kind === 'config' && sources.length + related.length ? `问答还没配 AI，先列出找到的相关收藏（${sources.length + related.length} 篇）` : failText(e);
    turn = { id: answerId, role: 'assistant', failed: true, error: { kind, code: String(e?.code || ''), detail: String(e?.detail || '') }, content, q, askedAt, retry, mode, sources, related };
  } finally {
    busy = false;
    const f = inflight(); if (f && f.page === pageId && f.id === answerId) delete p.chatInFlight;
    if (turn) await commitAnswer(info, turn);
    paintSend();
    announce();
    if (wrap.isConnected) { if (!stick) markUnseen(); await drawChat(); drainQueue(); }
  }
}
// 1015 每问开新对话：这段已进历史，换成一段空对话（不画，submit 接着画）
function beginFresh() {
  Object.assign(session, { id: uid(), startedAt: new Date().toISOString(), turns: [], excluded: [], pinned: [], follow: prefs.follow, followPicked: false });
  lastTop = 0; stick = true; back = null; unseen = false; struck.clear(); picks.clear(); openState.clear();
  LB.state.patch({ scrollTop: 0 });
  resetViews();
}
// ── 1015 先目录后展开：响应里的 mode / toc / turn_id / source_ids（ask 车约定）。缺字段 = 老后端，照原样渲染 ──
const tocStr = v => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
function normToc(raw) {
  const list = Array.isArray(raw) ? raw
    : raw && Array.isArray(raw.groups) ? raw.groups.flatMap(g => (Array.isArray(g?.items) ? g.items : []).map(it => (it && typeof it === 'object' ? { ...it, group: it.group || g.name } : it)))
      : raw && Array.isArray(raw.items) ? raw.items : [];
  return list.filter(x => x && typeof x === 'object').slice(0, 80).map((it, i) => ({
    n: Number(it.n) || i + 1,
    id: tocStr(it.id || it.src || it.source_id),
    title: tocStr(it.title || it.name) || '（无标题）',
    author: tocStr(it.author || it.nickname),
    hit: tocStr(it.hit || it.hit_point || it.hits || it.point || it.line || it.why),
    kind: Array.isArray(it.source_type || it.kind) ? (it.source_type || it.kind).map(tocStr).join('、') : tocStr(it.source_type || it.kind || it.type || it.field),
    group: tocStr(it.group),
    note: tocStr(it.note), url: tocStr(it.url),
    price: tocStr(it.price ?? it.extra?.price), where: tocStr(it.where ?? it.extra?.where),
  }));
}
function answerShape(r) {
  const out = {};
  if (!r || typeof r !== 'object') return out;
  if (typeof r.turn_id === 'string' && r.turn_id) out.turnId = r.turn_id;
  if (typeof r.thread_id === 'string' && r.thread_id) out.threadId = r.thread_id;   // 1018 会话线：下一问带回去
  if (Array.isArray(r.source_ids)) out.sourceIds = idList(r.source_ids);
  if (r.layout === 'board') out.layout = 'board';   // 1020 陈列版（技能 layout: board）
  const toc = normToc(r.toc), m = r.mode === 'toc' || r.mode === 'direct' ? r.mode : '';
  if (toc.length && m !== 'direct') {
    out.answerMode = 'toc'; out.toc = toc;
    const cov = tocStr(r.coverage_note || r.toc?.coverage_note), sug = tocStr(r.suggest || r.toc?.suggest);
    if (cov) out.tocNote = cov;
    if (sug) out.tocSuggest = sug;
  } else if (m) out.answerMode = 'direct';
  return out;
}
const KIND_LABEL = { body: '正文', post: '正文', title: '标题', tags: '标签', comments: '评论', comment: '评论', ocr: '图片文字', image: '图片', images: '图片', vision: '图片', video: '视频', transcript: '视频文字稿', frames: '视频画面文字', attachments: '附件', attachment: '附件', file: '附件', notes: '批注', annotation: '批注', annotations: '批注', highlights: '高亮', highlight: '高亮', saved: '我保存的', author: '作者' };
const kindLabels = k => [...new Set(String(k || '').split(/[,，、|/\s]+/).filter(Boolean).map(x => KIND_LABEL[x.toLowerCase()] || x))];
// 展开过的条目：记在被展开那一答上（id → 展开那一问的轮次 id），按钮变「已展开 ↓」点了跳过去
function markExpanded(ex, userTurnId) {
  const t = session.turns.find(x => x.id === ex.of); if (!t) return;
  const map = t.expanded && typeof t.expanded === 'object' ? { ...t.expanded } : {};
  for (const id of ex.ids) map[id] = userTurnId;
  t.expanded = map;
}
// 「展开」一律经它：带上那一答的 turn_id（后端给的，没有就用本地轮次 id）+ 来源 id
function expandTurn(t, ids, label) {
  const list = idList(ids);
  if (!list.length || !t) return;
  submit(`展开：${label}`, { expand: { turnId: t.turnId || t.id, of: t.id, ids: list, q: t.q || '', label } });
}
// 写回合并（A2，修「回答丢了」）：在写链里先读磁盘上的会话，把回答插在自己那条问题后面（找不到就追加），磁盘版并回内存再写。
// 这段对话已经被换掉了（正常被 isBusy 挡住，这里只是兜底）：写进它的历史文件（隐私模式的不写）
function commitAnswer(info, turn) {
  const insert = turns => { if (turns.some(x => x.id === turn.id)) return turns; const i = turns.findIndex(x => x.id === info.userTurnId); if (i < 0) turns.push(turn); else turns.splice(i + 1, 0, turn); return turns; };
  return enqueueWrite(async () => {
    let disk = null;
    try { disk = JSON.parse(await app.vault.adapter.read(SESSION_PATH)); } catch {}
    if (disk && Array.isArray(disk.turns) && disk.id === info.convId) {
      insert(ensureIds(disk.turns));
      if (session.id === info.convId) {
        session.turns = adoptTurns(session.turns, disk.turns); session.excluded = idList(disk.excluded); session.pinned = idList(disk.pinned);
        session.follow = followOf(disk); session.followPicked = !!disk.followPicked; session.private = !!disk.private;
        await saveSession();
      } else { await writeJson(SESSION_PATH, disk); if (!disk.private) await saveToHistory({ ...disk, startedAt: disk.startedAt || info.askedAt }); }
      return;
    }
    if (!disk || !Array.isArray(disk.turns)) { if (session.id === info.convId) { insert(session.turns); await saveSession(); } return; }
    if (info.private) return;
    let conv = null;
    try { conv = JSON.parse(await app.vault.adapter.read(historyFile(info.convId))); } catch {}
    if (!conv || !Array.isArray(conv.turns)) return;
    insert(ensureIds(conv.turns));
    await saveToHistory({ ...conv, id: info.convId, private: false });
  }).then(() => announce()).catch(e => { notice('对话没写进文件，重开这一页会丢：' + errText(e)); });
}
// A5：失败的人话，只有一层前缀，不说两遍「请重试」
function failText(e) {
  const kind = e?.kind, code = String(e?.code || ''), detail = String(e?.detail || '').trim();
  if (kind === 'config') return '问答还没配 AI（归档、浏览、搜索不受影响）';
  if (code === 'NEEDS_HUMAN.AUTH_FAILED') return 'AI 接口拒绝了这把 key：' + (detail || '没说原因');
  if (/QUOTA_EXCEEDED/.test(code)) return 'AI 接口提示欠费或额度用完';
  if (/HTTP_429/.test(code)) return '接口限流了，过一会儿再试';
  if (/HTTP_5\d\d|HTTP_5XX|NETWORK|STEP_TIMEOUT|SERVICE_BUSY/.test(code) || kind === 'timeout') return '网络或接口暂时没响应';
  if (kind === 'crash') return errText(e);
  const why = (detail || errText(e)).replace(/^(AI )?回答失败[：:]\s*/, '').replace(/[，,。\s]*请重试。?$/, '').trim();
  return '没答上：' + (why || '未知原因');
}
// 「重试」：失败轮是最后一轮时先把这一对（失败回答和它的问题）从会话里拿掉再问；不是最后一轮就留着记录直接问
function retryTurn(t) {
  if (isBusy()) { notice(BUSY_TEXT, 3000); return; }
  const i = session.turns.indexOf(t);
  if (i === session.turns.length - 1) {
    const prev = session.turns[i - 1];
    session.turns.splice(prev && prev.role === 'user' ? i - 1 : i, prev && prev.role === 'user' ? 2 : 1);
  }
  return submit(t.q, { ...(t.retry || {}), keep: true });   // 重试是同一问：不因「每问开新对话」清掉这段
}
// 「改一下再问」：原问题放回输入框，光标在末尾
function rephrase(t) {
  search.value = t.q || ''; autosize(); saveDraft(search.value);
  try { search.focus({ preventScroll: true }); search.setSelectionRange(search.value.length, search.value.length); } catch {}
}
// 排队的接着问（A2）：本页不在文档里 / 事件触发时本页看不见 / 还有人在答 → 不取
function drainQueue(fromEvent = false) {
  if (!wrap.isConnected) return;
  if (fromEvent && typeof root.isShown === 'function' && !root.isShown()) return;
  if (isBusy()) return;
  const list = chatQueue(); if (!list.length) return;
  const next = list.shift(); queueChanged();
  submit(next.q, next.opts || {});
}

// ── 栏切换 ──（顶头标题 + 输入框始终不动；只切换下面的正文）
async function setLane(next) {
  const was = lane;
  lane = next;
  tabChat.classList.toggle('is-on', lane === 'chat');
  tabArch.classList.toggle('is-on', lane === 'archive');
  composer.hidden = readOnly || lane !== 'chat';   // 存档栏用它自己的输入框，顶部搜索只服务对话栏
  closeTocPanel();
  // A12：从别的栏切回对话 → 回到切走前读的那一轮（lastTop），在底部跟随的回到底部
  if (lane === 'chat') await drawChat(was !== 'chat' ? { restore: stick ? 'bottom' : lastTop } : {}); else await drawArchive();
}
tabChat.onclick = () => setLane('chat');
tabArch.onclick = () => setLane(lane === 'archive' ? 'chat' : 'archive');

// ── F5 问收藏目录 ──
const TOC_MIN_QUESTIONS = 2;
let tocWide = false, tocCollapsed = pageState.toc === 'collapsed', tocPanel = null;
function tocGroups() {
  const groups = [];
  for (const t of session.turns) {
    if (t.role === 'user') groups.push({ q: t, a: null });
    else if (t.role === 'assistant' && groups.length && !groups[groups.length - 1].a) groups[groups.length - 1].a = t;
  }
  return groups;
}
function fillToc(box, onPick) {
  box.empty();
  const groups = tocGroups(), f = inflight();
  groups.forEach((g, i) => {
    const grp = box.createEl('div', { cls: 'lbchat-tocgrp' }); grp.dataset.key = g.q.id;
    const qb = grp.createEl('button', { cls: 'lbchat-toc-q', attr: { title: g.q.content } }); qb.type = 'button';
    if (g.q.mode === 'scope') qb.createEl('span', { cls: 'lbchat-toc-tag', text: '篇' });
    qb.appendText(`${g.q.mode === 'follow' ? '↳ ' : ''}${i + 1} ${g.q.content}`);
    qb.onclick = () => { const el = views.get(g.q.id)?.el; if (el) jumpTo(el, { flash: true }); onPick?.(); };
    const live = f && f.userTurnId === g.q.id;
    if (g.a || live) {
      const row = grp.createEl('div', { cls: 'lbchat-toc-row lbchat-toc-arow' });
      const ab = row.createEl('button', { cls: 'lbchat-toc-a' }); ab.type = 'button';
      if (live && !g.a) { ab.setText('回答中…'); row.createEl('span', { cls: 'lbchat-dot' }); ab.onclick = () => { const el = liveView?.el || bodyEl.querySelector('.lbchat-think'); if (el) jumpTo(el); onPick?.(); }; }
      else {
        ab.setText(g.a.failed ? (g.a.stopped ? '已停止' : '没答上') : '回答');
        const ael = views.get(g.a.id)?.el;
        ab.onclick = () => { if (ael) jumpTo(ael, { flash: true }); onPick?.(); };
        // 目录型回答：条目（前 8 条）也进左栏，点了跳到目录卡那一行
        if (ael && !g.a.failed && g.a.answerMode === 'toc') for (const it of (g.a.toc || []).slice(0, 8)) {
          const hb = row.createEl('button', { cls: 'lbchat-toc-h lbchat-toc-item', attr: { title: it.title } }); hb.type = 'button';
          hb.createEl('span', { cls: 'lbchat-toc-n', text: String(it.n) }); hb.appendText(String(it.title || '').slice(0, 12));   // 1028 她：序号斜体数字
          hb.onclick = () => { const li = [...ael.querySelectorAll('.lbchat-tocard-item')].find(x => x.dataset.id === it.id); jumpTo(li || ael, { flash: true }); onPick?.(); };
        }
        // 1020 报告版：分类 → 条目两级进目录（她：分类导航做成浮动板），点了跳到那一类 / 那一条
        if (ael && !g.a.failed && ael.querySelector('.lbboard')) {
          const bx = grp.createEl('div', { cls: 'lbchat-toc-board' });   // 单独一块竖排（回答那一行是横排的）
          const top = ael.querySelector('.lbboard-topsec');
          if (top) { const hb = bx.createEl('button', { cls: 'lbchat-toc-h lbchat-toc-cat', text: '先看这几个' }); hb.type = 'button'; hb.onclick = () => { jumpTo(top, { flash: true }); onPick?.(); }; }
          for (const sec of ael.querySelectorAll('.lbboard-sec')) {
            const name = sec.querySelector('.lbboard-cat')?.firstChild?.textContent || '';
            const hb = bx.createEl('button', { cls: 'lbchat-toc-h lbchat-toc-cat', text: name.slice(0, 14), attr: { title: name } }); hb.type = 'button';
            hb.onclick = () => { jumpTo(sec, { flash: true }); onPick?.(); };
            for (const nm of [...sec.querySelectorAll('.lbboard-row .lbboard-name')].slice(0, 30)) {
              const n = nm.textContent || '', r = nm.closest('.lbboard-row');
              const ib = bx.createEl('button', { cls: 'lbchat-toc-h lbchat-toc-sub', text: n.slice(0, 14), attr: { title: n } }); ib.type = 'button';
              ib.onclick = () => { jumpTo(r, { flash: true }); onPick?.(); };
            }
          }
        }
        if (ael && !g.a.failed) for (const h of [...ael.querySelectorAll('.lbchat-md h1, .lbchat-md h2, .lbchat-md h3')].slice(0, 6)) {
          const hb = row.createEl('button', { cls: 'lbchat-toc-h', text: String(h.textContent || '').trim().slice(0, 12), attr: { title: h.textContent || '' } }); hb.type = 'button';
          hb.onclick = () => { jumpTo(h, { flash: true }); onPick?.(); };
        }
      }
    }
    if (g.a && ((g.a.sources || []).length || (g.a.related || []).length)) {
      const removed = new Set(g.a.removed || []);
      const kp = (g.a.sources || []).filter(s => !removed.has(srcKey(s))).length, kr = (g.a.related || []).filter(s => !removed.has(srcKey(s))).length;
      const row = grp.createEl('div', { cls: 'lbchat-toc-row' });
      const sb = row.createEl('button', { cls: 'lbchat-toc-s', text: `来源 ${kp} · 相关 ${kr}` }); sb.type = 'button';
      sb.onclick = () => {
        const ael = views.get(g.a.id)?.el; if (!ael) return;
        const d = ael.querySelector('details[data-part="primary"]') || ael.querySelector('details[data-part="related"]');
        if (d) { d.open = true; openState.add(`${g.a.id}:${d.dataset.part}`); jumpTo(d.querySelector('summary') || d, { flash: true }); }
        onPick?.();
      };
    }
  });
}
// 1015「TOC 又不见了」：根因是 ≥2 问才出、宽窗要 ≥1242。现在 1 问时只要回答有目录卡 / ≥2 个小标题也出；1080 起就有左栏；窄窗 / 收起后页头「目录」按钮弹出层（里面「固定在左边」放回左栏）
function tocWorth() {
  const asks = session.turns.filter(t => t.role === 'user').length;
  if (asks >= TOC_MIN_QUESTIONS) return true;
  // 1031 她：「…」菜单「目录：一问也显示」（默认开）——只有一问也出目录；关掉回到下面的老规则（回答里有目录卡 / ≥2 个小标题才出）
  if (asks >= 1 && cfg().tocOneAsk !== false) return true;
  return session.turns.some(t => t.role === 'assistant' && !t.failed && ((t.answerMode === 'toc' && (t.toc || []).length) || (views.get(t.id)?.el?.querySelectorAll('.lbchat-md h1, .lbchat-md h2, .lbchat-md h3, .lbboard-sec').length || 0) >= 2));
}
function paintToc() {
  const n = session.turns.filter(t => t.role === 'user').length;
  const show = lane === 'chat' && n > 0 && tocWorth();
  // 1026 她：目录照 floating-toc 插件的样子——左边一列短横线（每问一条、小标题短一点、当前那问加深），鼠标移上去展开成带标题的列表；
  // 宽窄窗都用它，不再有「目录」按钮 / 收起 / 固定在左边
  const side = show;
  tocEl.hidden = !side;
  tocEl.classList.add('is-float'); bodyWrap.classList.add('has-ftoc');
  ftocApplyPin();
  tocBtn.hidden = true;
  tocFab.hidden = tocBtn.hidden;
  tocBtn.setText(n >= 2 ? `目录 · ${n} 问` : '目录');
  if (!show) closeTocPanel();
  if (side) {
    tocEl.empty();
    fillFloatToc();
    markHere();
  }
  if (tocPanel) { const list = tocPanel.querySelector('.lbchat-toclist'); if (list) fillToc(list, closeTocPanel); }
}
// A4 每次流式渲染只更新「回答中」那一条（不整个重排）
function paintTocLive() { if (!tocEl.hidden || tocPanel) paintToc(); }
function toggleTocPanel(anchor = tocBtn) {
  if (tocPanel) { closeTocPanel(); return; }
  const doc = wrap.ownerDocument || document;
  tocPanel = doc.body.createEl('div', { cls: 'lbchat-tocpanel' });
  const headRow = tocPanel.createEl('div', { cls: 'lbchat-tochead' }); headRow.createEl('span', { text: '目录' });
  if (tocWide && tocCollapsed) { const unfold = headRow.createEl('button', { cls: 'lbchat-toc-fold', text: '固定在左边', attr: { title: '宽窗时把目录放回对话左边' } }); unfold.type = 'button'; unfold.onclick = () => { tocCollapsed = false; LB.state.patch({ toc: 'open' }); closeTocPanel(); paintToc(); }; }
  fillToc(tocPanel.createEl('div', { cls: 'lbchat-toclist' }), closeTocPanel);
  try {
    const r = anchor.getBoundingClientRect();
    if (anchor === tocFab) { tocPanel.addClass('is-side'); tocPanel.style.top = Math.max(8, r.top) + 'px'; tocPanel.style.left = (r.right + 6) + 'px'; }   // 浮签旁边展开
    else { tocPanel.style.top = (r.bottom + 6) + 'px'; tocPanel.style.left = Math.max(8, Math.min(r.right - 300, (window.innerWidth || 1200) - 308)) + 'px'; }
  } catch {}
  const outside = ev => { if (!tocPanel || tocPanel.contains(ev.target) || [tocBtn, tocFab].some(b => ev.target === b || b.contains(ev.target))) return; closeTocPanel(); };
  tocPanel._lbOutside = outside;
  setTimeout(() => { if (tocPanel && tocPanel._lbOutside === outside) doc.addEventListener('click', outside); }, 0);
}
function closeTocPanel() {
  if (!tocPanel) return;
  const doc = wrap.ownerDocument || document;
  try { doc.removeEventListener('click', tocPanel._lbOutside); } catch {}
  tocPanel.remove(); tocPanel = null;
}
LB.onUnload(() => closeTocPanel());
// 宽窗（bodywrap ≥ 850 + 2×196）才有左栏
try {
  const tro = new ResizeObserver(entries => {
    const w = bodyWrap.clientWidth || entries?.[0]?.contentRect?.width || 0;
    // ≥1242：左栏放在 850 对话列左边的空白里；1080–1242：对话列往右让出左栏的宽度（is-tight），不重叠
    const wide = w >= 1080, tight = wide && w < 1242;
    bodyWrap.classList.toggle('is-tight', tight);
    if (wide !== tocWide) { tocWide = wide; bodyWrap.classList.toggle('is-wide', wide); paintToc(); }
  });
  tro.observe(bodyWrap); LB.onUnload(() => tro.disconnect());
} catch {}
// 1026 她：目录照 floating-toc 插件复刻——平时左边一列短横线（按层级长短、当前位置高亮），悬停 / 钉住时展开成面板：
// 顶上一排工具（钉住 · 在目录里搜 · 到顶 · 到底 · 复制目录 · 全部折叠 / 展开），下面每条带层级小标（问 / H2 / H3），
// 有下级的条目前面一个折叠箭头，当前读到的那条用强调色加粗。图标同插件（Lucide），内联 SVG。
const FTOC_ICON = {
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  top: '<path d="m17 11-5-5-5 5"/><path d="m17 18-5-5-5 5"/>',
  bottom: '<path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
};
// 条目前的折叠箭头用插件自己的那两个实心箭头（米色 #d3c6aa），不是工具条那种线条图标
const FTOC_FOLD = {
  open: '<svg viewBox="0 0 1026 1024" xmlns="http://www.w3.org/2000/svg"><path fill="#d3c6aa" d="M857.088 224.256q28.672-28.672 69.12-28.672t69.12 28.672q29.696 28.672 29.696 68.608t-29.696 68.608l-382.976 380.928q-12.288 14.336-30.72 19.968t-38.912 4.608-40.448-8.704-34.304-22.016l-376.832-374.784q-29.696-28.672-29.696-68.608t29.696-68.608q14.336-14.336 32.256-21.504t36.864-7.168 37.376 7.168 32.768 21.504l313.344 309.248z"/></svg>',
  shut: '<svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"><path fill="#d3c6aa" d="M757.792745 435.407215L419.597482 96.904967c-40.010393-40.010393-104.886579-40.010393-144.896972 0-40.010393 40.010393-40.010393 104.988908 0 144.9993L540.344959 507.855701 274.70051 773.807135c-40.010393 40.112721-40.010393 104.988908 0 144.9993 40.010393 40.010393 104.886579 40.010393 144.896972 0l338.092935-338.39992c40.112721-40.010393 40.112721-104.988908 0.102328-144.9993z"/></svg>',
};
function ftocFold(el, open) { el.innerHTML = FTOC_FOLD[open ? 'open' : 'shut']; }
function ftocIcon(el, name) { el.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${FTOC_ICON[name]}</svg>`; }
let ftocPinned = pageState.tocPin === true, ftocAllOpen = true;
// 1031 她：钉住了就一直钉着，不再按窗口宽度自动收成边上的横线（原「目录：窄窗也钉住」开关一并去掉）
// 「…」菜单「目录：一问也显示」改了（link-brain:chat-prefs）→ 重算目录要不要出
lbEvent(app.workspace.on('link-brain:chat-prefs', () => paintToc()));
function ftocApplyPin() {
  const on = ftocPinned;
  tocEl.classList.toggle('is-pin', on);
  bodyWrap.classList.toggle('is-ftoc-pin', on && !tocEl.hidden);
  wrap.classList.toggle('ftoc-pinned', on && !tocEl.hidden);
}
const ftocFolded = new Set();
// 目录条目：每问一条（层级 1，「问」），回答里的小标题 / 报告分类挂在下面（H1、H2 → 2，H3 → 3）
function ftocItems() {
  const out = [];
  tocGroups().forEach((g, i) => {
    out.push({ level: 1, tag: '问', key: g.q.id, text: `${i + 1}  ${g.q.content}`, el: () => views.get(g.q.id)?.el });
    const ael = g.a && !g.a.failed ? views.get(g.a.id)?.el : null;
    if (!ael) return;
    const secs = [...ael.querySelectorAll('.lbboard-sec')];
    if (secs.length) for (const sec of secs.slice(0, 20)) { const name = sec.querySelector('.lbboard-cat')?.firstChild?.textContent || ''; if (name) out.push({ level: 2, tag: '类', text: name, el: () => sec }); }
    for (const h of [...ael.querySelectorAll('.lbchat-md h1, .lbchat-md h2, .lbchat-md h3')].filter(h => !h.classList.contains('lbchat-guide-hidden')).slice(0, 20)) {
      out.push({ level: h.tagName === 'H3' ? 3 : 2, tag: h.tagName, text: String(h.textContent || '').trim(), el: () => h });
    }
    // 1026 她：目录里也放这一答引用过的帖子，写成「[号] 短标题」——号 = 回答里这篇第一次出现的那个上标数字，
    // 短标题 = 标题去掉表情、截到第一个分隔符（｜：，— 等），最多 14 字；点了在右栏打开这篇
    const removed = new Set(g.a.removed || []);
    const shortTitle = t => { const c = String(t || '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/[《》「」【】]/g, '').trim(); const cut = c.split(/[｜|：:，,。！!？?—–]|\s-\s/)[0].trim(); return (cut.length >= 4 ? cut : c).slice(0, 14); };
    const posts = [];
    for (const src of (g.a.sources || []).filter(x => x.tier === 'primary' && !removed.has(srcKey(x)))) {
      const cap = ael.querySelector(`.lbchat-md button.lbchat-cite[data-cite="${src.citation}"]`);
      if (!cap) continue;   // 回答没引用到的不列
      posts.push({ n: Number(cap.dataset.n || cap.textContent) || 0, src });
    }
    posts.sort((x, y) => x.n - y.n);
    // 1028 她：序号不加方括号，单独一段用斜体数字画（num）；text 只放短标题（目录里搜 / 复制目录照旧带号）
    for (const { n, src } of posts) out.push({ level: 2, tag: '帖', num: n, text: shortTitle(src.title), title: src.title || '', open: () => openNote(src) });
  });
  return out;
}
function fillFloatToc() {
  tocEl.empty();
  ftocApplyPin();
  const items = ftocItems();
  const bar = tocEl.createEl('div', { cls: 'lbchat-ftoc-bar' });
  const tool = (name, title, onclick) => { const b = bar.createEl('button', { cls: 'lbchat-ftoc-tool is-' + name, attr: { title, 'aria-label': title } }); b.type = 'button'; ftocIcon(b, name); b.onclick = e => { e?.stopPropagation?.(); onclick(b); }; return b; };
  const pin = tool('pin', '钉住目录', () => { ftocPinned = !ftocPinned; ftocApplyPin(); pin.classList.toggle('is-on', ftocPinned); LB.state.patch({ tocPin: ftocPinned }); });
  pin.classList.toggle('is-on', ftocPinned);
  const search = tocEl.createEl('input', { cls: 'lbchat-ftoc-search', attr: { type: 'search', placeholder: '在目录里搜…' } }); search.hidden = true;
  tool('search', '在目录里搜', () => { search.hidden = !search.hidden; if (!search.hidden) search.focus(); else { search.value = ''; applyFold(); } });
  tool('top', '回到最前', () => { bodyEl.scrollTop = 0; lastTop = 0; LB.state.patch({ scrollTop: 0 }); markHere(); });
  tool('bottom', '回到最新', () => toBottom.onclick());
  tool('copy', '复制目录', async () => {
    const text = items.map(it => '    '.repeat(it.level - 1) + '- ' + (it.num ? `[${it.num}] ${it.text}` : it.text.replace(/^\d+\s+/, ''))).join('\n');
    try { await navigator.clipboard.writeText(text); notice('目录已复制', 1500); } catch (e) { notice('没复制上：' + errText(e)); }
  });
  const all = tool(ftocAllOpen ? 'down' : 'right', '全部折叠 / 展开', () => {
    ftocAllOpen = !ftocAllOpen; ftocIcon(all, ftocAllOpen ? 'down' : 'right');
    ftocFolded.clear(); if (!ftocAllOpen) items.forEach((it, i) => { if (items[i + 1]?.level > it.level) ftocFolded.add(i); });
    applyFold();
  });
  const list = tocEl.createEl('div', { cls: 'lbchat-ftoc-list' });
  const rows = items.map((it, i) => {
    const row = list.createEl('div', { cls: 'lbchat-ftoc-item' }); row.dataset.level = String(it.level); row.dataset.tag = it.tag; if (it.key) row.dataset.key = it.key;   // 1028：层级只记在 data-tag 上，不再画出来
    const hasKids = items[i + 1]?.level > it.level;
    const chev = row.createEl('span', { cls: 'lbchat-ftoc-chev' + (hasKids ? '' : ' is-empty') });
    if (hasKids) { ftocFold(chev, !ftocFolded.has(i)); chev.onclick = e => { e?.stopPropagation?.(); ftocFolded.has(i) ? ftocFolded.delete(i) : ftocFolded.add(i); applyFold(); }; }
    // 1028 她：不再挂「问 / H2 / H3 / 帖」小字；问题加粗大一号，帖子楷体灰、序号斜体数字
    const txt = row.createEl('span', { cls: 'lbchat-ftoc-text', attr: { title: it.title || it.text } });
    if (it.num) txt.createEl('span', { cls: 'lbchat-ftoc-n', text: String(it.num) });
    txt.appendText(it.text);
    if (it.open) row.classList.add('is-post');
    if (it.level === 1) row.classList.add('is-q');
    txt.onclick = () => { if (it.open) { it.open(); return; } const el = it.el(); if (el) jumpTo(el, { flash: true }); };
    row._lbItem = it;
    return row;
  });
  function applyFold() {
    const q = String(search.value || '').trim().toLowerCase();
    let hideBelow = Infinity;
    rows.forEach((row, i) => {
      const it = items[i];
      if (it.level <= hideBelow) hideBelow = Infinity;
      const folded = it.level > hideBelow;
      row.hidden = q ? !((it.num ? it.num + ' ' : '') + it.text).toLowerCase().includes(q) : folded;
      const chev = row.querySelector('.lbchat-ftoc-chev');
      if (chev && !chev.classList.contains('is-empty')) ftocFold(chev, !ftocFolded.has(i));
      if (!q && !folded && ftocFolded.has(i)) hideBelow = it.level;
    });
  }
  search.oninput = applyFold;
  search.onkeydown = e => { if (e.key === 'Escape') { search.value = ''; search.hidden = true; applyFold(); } };
  applyFold();
}
// 当前位置：视口顶边以上最后一个问题那一组 is-here；左栏只改自己的 scrollTop（不用 scrollIntoView，免得带着外层一起滚）
let hereQueued = false;
function markHere() {
  if (tocEl.hidden) return;
  const top = bodyEl.getBoundingClientRect().top;
  let key = null;
  for (const el of bodyEl.querySelectorAll('.lbchat-user')) { if (el.getBoundingClientRect().top - top <= 24) key = el.dataset.key; else break; }
  if (!key) key = bodyEl.querySelector('.lbchat-user')?.dataset.key || null;
  let here = null;
  const frows = [...tocEl.querySelectorAll('.lbchat-ftoc-item')];
  if (frows.length) {   // floating-toc：读到哪一条就亮哪一条（问题或小标题）
    for (const row of frows) { const el = row._lbItem?.el?.(); if (el && bodyEl.contains(el) && el.getBoundingClientRect().top - top <= 24) here = row; }
    if (!here) here = frows[0];
    for (const row of frows) row.classList.toggle('is-here', row === here);
    if (here.hidden) { let k = frows.indexOf(here); while (k > 0 && frows[k].hidden) k--; here = frows[k]; }
  }
  else for (const g of tocEl.querySelectorAll('.lbchat-tocgrp')) { const on = g.dataset.key === key; g.classList.toggle('is-here', on); if (on) here = g; }
  if (here) {
    const rt = tocEl.getBoundingClientRect(), gt = here.getBoundingClientRect();
    if (gt.top < rt.top) tocEl.scrollTop -= rt.top - gt.top + 8;
    else if (gt.bottom > rt.bottom) tocEl.scrollTop += gt.bottom - rt.bottom + 8;
  }
}
// 跳转：瞬时（不用 smooth，免得和「DOM 挪动后归零就滚回」的守卫打架）；记下跳前的位置给「↩ 回到刚才」
function jumpTo(el, { open = false, flash = false } = {}) {
  if (!el || !bodyEl.contains(el)) return;
  if (!back) back = { top: bodyEl.scrollTop, stick };
  if (open) { const d = el.closest('details'); if (d) d.open = true; }
  const top = Math.max(0, bodyEl.scrollTop + el.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top - 12);
  stick = false; lastTop = top; userAt = Date.now();
  bodyEl.scrollTop = top; LB.state.patch({ scrollTop: top });
  // 1026 她（目录点了跳不到那一节）：上面几轮是 content-visibility:auto，跳过去以后它们才真正排版、高度变了，目标被挤走——
  // 接下来两帧再量一次，偏了就补回去（她这期间自己滚了就不管）
  lastTop = bodyEl.scrollTop;
  const fix = left => requestAnimationFrame(() => {
    if (!el.isConnected || stick || Math.abs(bodyEl.scrollTop - lastTop) > 2) return;
    const off = el.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top - 12;
    if (Math.abs(off) > 2) { const t2 = Math.max(0, bodyEl.scrollTop + off); bodyEl.scrollTop = t2; lastTop = bodyEl.scrollTop; LB.state.patch({ scrollTop: lastTop }); }
    if (left > 1) fix(left - 1);
  });
  try { fix(3); } catch {}
  if (flash) { el.classList.remove('lbchat-flash'); el.classList.add('lbchat-flash'); setTimeout(() => el.classList.remove('lbchat-flash'), 1300); }
  paintFloaters(); markHere();
}

// ── 第一次画 ──
await setLane('chat');
paintSend();
// 旧会话（10-04 前没有历史这回事）：有轮次又不在历史里 → 现在存一次，旧数据不丢（只读时 writeJson 不写）
if (!readOnly && session.turns.length && !session.private && !hist.conversations.some(c => c.id === session.id)) await keepSession();
LB.t('render');
// 对话区滚动位置（§5.3）：记下来，换页回来恢复；没记过 = 停在最新一轮（底部）
if (Number.isFinite(pageState.scrollTop)) { bodyEl.scrollTop = pageState.scrollTop; stick = nearBottom(); }
else { stick = true; follow(); }
bodyEl.addEventListener?.('scroll', () => {
  if (lane !== 'chat' || drawing || !bodyEl.isConnected) return;
  if (reset()) { keepPlace(); return; }   // 被挪过 DOM 的归零：不记、滚回去
  lastTop = bodyEl.scrollTop; stick = nearBottom(); LB.state.patch({ scrollTop: lastTop });
  if (stick) unseen = false;
  if (back && Math.abs(bodyEl.scrollTop - back.top) < 48 && Date.now() - userAt > 50) back = null;   // 自己滚回原处了
  paintFloaters();
  if (!hereQueued) { hereQueued = true; requestAnimationFrame(() => { hereQueued = false; markHere(); }); }
}, { passive: true });
// 页头 / 输入框上滚滚轮也滚对话区（整页是定高的，那一块本身没有可滚的东西）；对话区里面、能滚的输入框里面交给浏览器
const canScroll = (el, dy) => {
  for (let n = el; n && n !== wrap; n = n.parentElement) {
    const room = n.scrollHeight - n.clientHeight;
    if (room > 1 && (n.tagName === 'TEXTAREA' || /(auto|scroll)/.test(getComputedStyle(n).overflowY || '')) && (dy > 0 ? n.scrollTop < room - 1 : n.scrollTop > 0)) return true;
  }
  return false;
};
wrap.addEventListener?.('wheel', e => {
  if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  const t = e.target;
  if (!t || typeof t.closest !== 'function' || bodyEl.contains(t) || t.closest('select') || t.closest('.lbchat-toc') || canScroll(t, e.deltaY)) return;
  userAt = Date.now();
  bodyEl.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bodyEl.clientHeight : 1);
  if (lane === 'chat') { lastTop = bodyEl.scrollTop; stick = nearBottom(); paintFloaters(); }
  e.preventDefault();
}, { passive: false });
// A14：回答里的图点了用插件的大图查看器（和笔记页同一个：←/→、滚轮、缩放），底下写「来源N · 图M」。
// 用委托：Obsidian 的图片嵌入可能在渲染完之后才异步生成 img。插件没有这个接口（openLightbox 返回 null / 手机上）就不拦截，保持原样
bodyEl.addEventListener?.('click', e => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG' || typeof img.closest !== 'function' || !img.closest('.lbchat-md') || img.closest('.lbchat-editor') || img.closest('.lbchat-live')) return;
  const p = provider(); if (typeof p?.openLightbox !== 'function') return;
  const answer = img.closest('.lbchat-answer');
  const t = session.turns.find(x => x.id === answer?.dataset.key);
  const imgs = [...(answer || img.closest('.lbchat-md')).querySelectorAll('.lbchat-md img')];
  const i = Math.max(0, imgs.indexOf(img));
  const meta = imgs.map(x => imageSource(x, t?.sources || []));
  let r;
  try { r = p.openLightbox(imgs, i, { caption: k => meta[k]?.label || '', onCaption: k => { if (meta[k]?.src) openNote(meta[k].src); } }); } catch { return; }
  if (r === null) return;
  e.preventDefault?.(); e.stopPropagation?.();
});
// 图片属于哪个来源：图片地址（解码、统一成正斜杠）里含这个来源的对象目录（agent_md 的上上级）；序号取 image-(\d+)
function imageSource(img, sources) {
  let s = String(img.currentSrc || img.getAttribute?.('src') || img.src || '');
  try { s = decodeURIComponent(s); } catch {}
  s = s.replace(/\\/g, '/').replace(/\?.*$/, '');
  for (const src of sources) {
    if (!src.agent_md) continue;
    const obj = String(src.agent_md).replace(/\\/g, '/').split('/').slice(0, -2);
    const tail = obj.slice(-2).join('/');
    if (!tail || !(s.includes('/' + tail + '/') || s.startsWith(tail + '/'))) continue;
    const m = s.match(/image-(\d+)\./);
    return { src, label: m ? `来源${src.citation} · 图${Number(m[1])}` : `来源${src.citation}` };
  }
  return null;
}
LB.t('restore');
paintSourceBar();
if (app.workspace.on && dv.component?.registerEvent) {
  // 用户自己关了右侧窗格：那一行跟着收起
  lbEvent(app.workspace.on('layout-change', () => { paintSourceBar(); settle(); }));
  // 别的问收藏页写了会话（答完 / 改了来源 / 清空）：重读再画（强制全量重建），然后看排队
  lbEvent(app.workspace.on('link-brain:chat-session', from => {
    paintSend();
    if (from === pageId || busy) return;
    app.vault.adapter.read(SESSION_PATH).then(async raw => {
      const next = JSON.parse(raw);
      if (!Array.isArray(next.turns)) return;
      session.turns = adoptTurns(session.id === next.id ? session.turns : [], next.turns); session.excluded = idList(next.excluded); session.pinned = idList(next.pinned);
      session.follow = followOf(next); session.followPicked = !!next.followPicked;
      if (typeof next.id === 'string' && next.id) { session.id = next.id; session.startedAt = next.startedAt || session.startedAt; }
      session.private = !!next.private; paintPrivacy();
      if (!bodyEl.querySelector('.lbchat-editor')) resetViews();
      if (lane === 'chat') await drawChat();
      drainQueue(true);
    }).catch(() => {});
    app.vault.adapter.read(HISTORY_INDEX).then(raw => { hist = histOf(JSON.parse(raw)) || hist; }).catch(() => {});
  }));
  // 别的问收藏页正在出字 / 换阶段（A2）：接着画半截
  lbEvent(app.workspace.on('link-brain:chat-live', from => {
    if (from === pageId || lane !== 'chat') return;
    const f = inflight(); if (!f) return;
    paintSend();
    if (!liveHere(f)) return;
    if (f.text) { bodyEl.querySelector('.lbchat-think')?.remove(); ensureLive(f); scheduleLive(); }
    else if (!bodyEl.querySelector('.lbchat-think')) drawChat();
    paintPhase();
    if (stick) follow(); else markUnseen();
  }));
  lbEvent(app.workspace.on('link-brain:chat-queue', from => { if (from !== pageId) drawQueue(); }));
  // A17：设置改了（模型增删改名、输入框提示文字）——rAF 合并后重填下拉、提示、配置提示
  let settingsQueued = false;
  lbEvent(app.workspace.on('link-brain:settings', () => {
    if (settingsQueued) return; settingsQueued = true;
    requestAnimationFrame(() => { settingsQueued = false; fillModels(); paintFollow(); paintCfgHint(); });
  }));
}
// 登记这一版 DOM（连 host 一起，§5.9）：catalog-data 变了只换数据、改篇数，不重建对话
LB.keep(wrap, { park: true, version: await LB.data.version(), update: async () => {
  try { data = await LB.data.load(); items = itemsOf(data); paintSub(); } catch {}
}, onReuse: () => { rebindRoot(); paintSourceBar(); paintSend(); fillModels(); settle(); resumeLive(); },
  // 1026：挂回新视图（数据版本变了走 update、不走 onReuse）也要换 root、接上没看到的出字、取走「问这篇」
  onAdopt: () => { rebindRoot(); paintSourceBar(); paintSend(); settle(); resumeLive(); takePending(); } });
LB.t('total');

// mermaid 是异步画出来的 svg：对话区 DOM 一变（rAF 合并）补一遍
try {
  let mmdQueued = false;
  const mmo = new MutationObserver(() => { if (mmdQueued) return; mmdQueued = true; requestAnimationFrame(() => { mmdQueued = false; enhanceMermaid(bodyEl); }); });
  mmo.observe(bodyEl, { childList: true, subtree: true });
  LB.onUnload(() => mmo.disconnect());
} catch {}
// ── A16 键盘与焦点 ──
// 进页 / 清空 / 恢复后光标在输入框（只在本页是活动标签页时，不抢别处的焦点）；整页重建 3 秒内把焦点和选区还回去
function focusSearch() {
  if (readOnly || composer.hidden) return;
  try { if (!wrap.closest('.workspace-leaf.mod-active')) return; search.focus({ preventScroll: true }); } catch {}
}
requestAnimationFrame(() => { if (!LB.restoreFocus(search, 'search')) focusSearch(); });
// Esc：先关面板（历史 / 目录），再取消编辑，再停止生成；组字中、别的标签页、开着模态框 / 大图时不管
LB.listen('esc', document, 'keydown', e => {
  if (e.key !== 'Escape' || e.isComposing || composing) return;
  if (!wrap.isConnected || !(wrap.closest('.workspace-leaf.mod-active') || LB.activeLeafHas(wrap))) return;
  const doc = wrap.ownerDocument || document;
  if (doc.querySelector('.modal-container') || doc.querySelector('.lb-lightbox') || LB.menuOpen()) return;
  let done = false;
  const fullMmd = bodyEl.querySelector('.lbchat-mmd.is-full');
  if (fullMmd && fullMmd._lbExitFull?.()) done = true;
  else if (histBtn._open) { toggleHistory(histBtn); done = true; }
  else if (tocPanel) { closeTocPanel(); done = true; }
  else { const ed = bodyEl.querySelector('.lbchat-editor'); if (ed) { ed._lbCancel?.(); done = true; } else if (isBusy()) { done = stopAnswer() || true; } }
  if (done) { e.preventDefault?.(); e.stopPropagation?.(); }
}, true);

// 目录页「去问收藏搜「…」」带词跳过来（R1）/ 笔记的「问这篇」（N11）：第一次画完、旧页面挂回时（onReuse）、ask-pending 事件三处都接。
// 取走即删；问这篇只预设来源、光标进输入框，不自动提交；带词的照常自动问（正在回答就排进队列）
function takePending(fromEvent) {
  const p = provider(); if (!p) return;
  if (root.isConnected === false) return;
  if (fromEvent && typeof root.isShown === 'function' && !root.isShown()) return;
  const sc = p.pendingArchiveScope;
  if (sc && typeof sc === 'object') {
    delete p.pendingArchiveScope;
    if (Array.isArray(sc.ids) && sc.ids.length && !(Date.now() - (Number(sc.at) || 0) > 5 * 60 * 1000)) {
      scope = { ids: sc.ids.filter(x => typeof x === 'string'), title: String(sc.title || ''), note: sc.note || '' };
      LB.state.patch({ scope });
      const go = () => { paintFollow(); try { search.focus({ preventScroll: true }); } catch {} };
      if (lane !== 'chat') setLane('chat').then(go); else go();
    }
  }
  const q = p.pendingArchiveQuestion; if (!q || typeof q !== 'string') return;
  delete p.pendingArchiveQuestion;
  if (lane !== 'chat') setLane('chat');
  if (isBusy()) { enqueue(q, { fresh: true }); return; }
  submit(q);
}
LB.container && LB.container.__lbView && (LB.container.__lbView.onReuse = (prev => () => { try { prev && prev(); } finally { takePending(); } })(LB.container.__lbView.onReuse));
if (app.workspace.on && dv.component?.registerEvent) lbEvent(app.workspace.on('link-brain:ask-pending', () => takePending(true)));
takePending();
drainQueue();

function sourceText(src) {
  const absolute = src.markdown_path || (src.note && app.vault.adapter.getBasePath ? app.vault.adapter.getBasePath().replace(/[\\/]$/, '') + '/' + lbPath(src.note) : src.agent_md || '');
  return `[来源${src.citation}] ${src.title}\n${src.url || ''}\n本地正文：${absolute}`;
}
// 1001 审计 C-2：回答和命中原文都是不可信文本，落成 md 前过插件的清洗（规则在 link_brain/mdsafe.py）
function safeMd(md) { const p = provider(); return p && typeof p.neutralizeMarkdown === 'function' ? p.neutralizeMarkdown(md) : md; }
// 证据身份（R2）：评论摘录带楼号，图片文字带图序号
function partWhere(p) {
  const label = { body: '作者正文', comments: '评论', ocr: '图片文字', attachments: '附件正文', transcript: '视频转写', notes: '我的批注', saved: '我保存的' }[p.field] || p.field || '';
  if (p.field === 'comments' && p.comment_labels?.length) return `${label} ${p.comment_labels.join('、')}`;
  if (p.field === 'ocr' && p.images?.length) return `${label}（识别结果） ${p.images.join('、')}`;
  return label;
}
function evidenceWhere(src) { return [...new Set((src.excerpts || []).map(partWhere).filter(Boolean))].join(' · '); }
function answerExportMd(t) {
  const L = [`# ${t.q || 'AI 整理'}`, '', `> 导出于 ${new Date().toLocaleString('zh-CN')} · 机读版（问收藏）`];
  if (t.q) L.push(`> 提问原话：${t.q}`);
  if (t.dropped?.length) L.push(`> 这一轮删掉的来源（没导出）：${t.dropped.map(s => s.title).join('、')}`);
  L.push('', '## 回答', '', t.content, '');
  if (t.sources && t.sources.length) {
    L.push('## 参考材料', '');
    for (const s of t.sources) {
      L.push(`### [来源${s.citation}] ${s.title}${s.cited === false ? '（送进了模型，回答没引用）' : ''}`);
      if (s.url) L.push(`- 链接：${s.url}`);
      if (s.markdown_path || s.agent_md) L.push(`- 本地机读：${s.markdown_path || s.agent_md}`);
      if (s.note) L.push(`- 本地正文：${s.note}`);
      if (s.excerpts?.length) { L.push('', '#### 命中原文'); for (const p of s.excerpts) L.push(`**${partWhere(p)}**`, '', `> ${String(p.text).replace(/\n/g, '\n> ')}`, ''); }
      L.push('');
    }
  }
  if (t.related && t.related.length) {
    L.push('## 可能相关（保留着、没送进模型）', '');
    for (const s of t.related) {
      L.push(`- ${s.title}${s.url ? ` · ${s.url}` : ''}${s.note ? ` · 本地正文：${s.note}` : ''}`);
      if (s.excerpt) L.push(`  > ${String(s.excerpt).replace(/\n/g, ' ')}`);
    }
    L.push('');
  }
  return safeMd(L.join('\n'));
}
// ── ⑤ 历史面板（右上角时钟）：按天分组，点一行恢复那段对话；悬停出选中圈，可多选删除；顶上是「隐私模式」开关 ──
const WEEK = '日一二三四五六';
const dayKey = ts => { const d = new Date(ts); if (isNaN(d)) return '更早'; const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 周${WEEK[d.getDay()]}`; };
const hhmm = ts => { const d = new Date(ts); return isNaN(d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
function historyRows() {
  const rows = hist.conversations.map(c => ({ ...c }));
  if (session.turns.length && !session.private && !rows.some(c => c.id === session.id))
    rows.unshift({ id: session.id, startedAt: session.startedAt, title: firstQuestion(session.turns), turns: session.turns.filter(t => t.role === 'user').length });
  return rows.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}
// 恢复一段历史；M1：隐私模式那段切走后找不回来——不再弹原生确认，改成 8 秒内可撤销
async function restoreConversation(id) {
  if (blockSwitch()) return false;
  if (id === session.id) return false;
  let conv;
  try { conv = JSON.parse(await app.vault.adapter.read(historyFile(id))); }
  catch (e) { notice('这段对话没读出来：' + errText(e)); return false; }
  const prev = sessionSnapshot(), prevHist = hist;
  try { if (!prev.private) await enqueueWrite(() => saveToHistory(prev)); } catch (e) { notice('没切换：当前这段没能存进历史，内容还在：' + errText(e)); return false; }
  const ok = await startConversation(prev, prevHist, {
    id, startedAt: conv.startedAt || new Date().toISOString(), turns: Array.isArray(conv.turns) ? conv.turns : [],
    excluded: idList(conv.excluded), pinned: idList(conv.pinned), follow: followOf(conv), followPicked: !!conv.followPicked, private: false });
  if (ok && prev.private && prev.turns.length) LB.undoNotice('已切换（隐私模式那段不进历史）', () => startConversation(sessionSnapshot(), hist, { ...prev, private: true }), 8000);
  return ok;
}
async function deleteConversations(ids) {
  const fl = inflight();
  if (isBusy() && fl && ids.includes(fl.convId)) { notice('这段还在回答，答完再删', 3000); return false; }
  if (readOnly || !ids.length) return false;
  const prevHist = hist;
  try { await enqueueWrite(() => dropFromHistory(ids)); } catch (e) { hist = prevHist; notice('没删掉：' + errText(e)); return false; }
  if (ids.includes(session.id)) await startConversation();
  notice(`已删除 ${ids.length} 段对话`, 2500);
  return true;
}
function toggleHistory(anchor) {
  const doc = wrap.ownerDocument || document;
  doc.querySelectorAll('.lbchat-histpanel').forEach(p => p.remove());
  if (anchor._open) { anchor._open = false; return; }
  anchor._open = true;
  const panel = doc.body.createEl('div', { cls: 'lbchat-histpanel' });
  const win = doc.defaultView || window;
  const place = () => { try { const r = anchor.getBoundingClientRect(); panel.style.top = (r.bottom + 6) + 'px'; panel.style.left = Math.max(8, Math.min(r.right - 360, (win.innerWidth || window.innerWidth) - 368)) + 'px'; } catch {} };
  const close = () => { panel.remove(); anchor._open = false; doc.removeEventListener('click', outside); try { win.removeEventListener?.('resize', place); } catch {} };
  const picked = new Set();
  const draw = () => {
    panel.empty();
    const rows = historyRows();
    const headRow = panel.createEl('div', { cls: 'lbchat-histhead' });
    headRow.createEl('span', { cls: 'lbchat-histtitle', text: `历史 · ${rows.length} 段` });
    if (!readOnly) {
      const priv = headRow.createEl('label', { cls: 'lbchat-histpriv', attr: { title: '开着时这段对话不进历史（清空后就没了）' } });
      const box = priv.createEl('input', { attr: { type: 'checkbox' } }); box.checked = !!session.private;
      priv.appendText('隐私模式');
      box.onchange = async () => { if (isBusy() && liveHere()) { box.checked = !!session.private; notice(BUSY_TEXT, 3000); return; } await setPrivate(box.checked); draw(); };
    }
    if (picked.size && !readOnly) {
      const bar = panel.createEl('div', { cls: 'lbchat-histbar' });
      bar.createEl('span', { text: `已选 ${picked.size} 段` });
      const all = bar.createEl('button', { cls: 'lbchat-histbtn', text: picked.size === rows.length ? '全不选' : '全选' }); all.type = 'button';
      all.onclick = () => { if (picked.size === rows.length) picked.clear(); else rows.forEach(r => picked.add(r.id)); draw(); };
      const del = bar.createEl('button', { cls: 'lbchat-histbtn lbchat-histdel', text: '删除' }); del.type = 'button';
      del.onclick = async () => { if (await deleteConversations([...picked])) { picked.clear(); draw(); } };
      const cancel = bar.createEl('button', { cls: 'lbchat-histbtn', text: '取消' }); cancel.type = 'button'; cancel.onclick = () => { picked.clear(); draw(); };
    }
    if (!rows.length) { panel.createEl('div', { cls: 'lbchat-histempty', text: session.private ? '隐私模式开着：这段对话不进历史' : '还没有历史对话。问过的都会自动存在这里' }); return; }
    let day = '';
    for (const c of rows) {
      const k = dayKey(c.startedAt);
      if (k !== day) { day = k; panel.createEl('div', { cls: 'lbchat-histday', text: k }); }
      const row = panel.createEl('div', { cls: 'lbchat-histitem' + (c.id === session.id ? ' is-current' : '') + (picked.has(c.id) ? ' is-picked' : '') });
      row.dataset.id = c.id;
      if (!readOnly) {
        const pick = row.createEl('button', { cls: 'lbchat-src-check lbchat-histcheck' + (picked.has(c.id) ? ' is-on' : ''), attr: { role: 'checkbox', 'aria-checked': String(picked.has(c.id)), 'aria-label': '选中：' + (c.title || '') } });
        pick.type = 'button'; pick.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
        pick.onclick = e => { e?.stopPropagation?.(); picked.has(c.id) ? picked.delete(c.id) : picked.add(c.id); draw(); };
      }
      const q = row.createEl('button', { cls: 'lbchat-histq', text: c.title || '（没有提问）', attr: { title: c.title || '' } }); q.type = 'button';
      if (c.id === session.id) row.createEl('span', { cls: 'lbchat-histnow', text: '当前' });
      row.createEl('span', { cls: 'lbchat-histtime', text: hhmm(c.startedAt) });
      q.onclick = async () => {
        if (picked.size) { picked.has(c.id) ? picked.delete(c.id) : picked.add(c.id); draw(); return; }
        if (c.id === session.id) { close(); return; }
        if (await restoreConversation(c.id)) close();
      };
    }
  };
  draw();
  place();
  // A16：面板开着时跟着窗口大小重算位置
  try { win.addEventListener?.('resize', place); } catch {}
  const outside = ev => { if (panel.contains(ev.target) || ev.target === anchor || anchor.contains(ev.target) || !ev.target.isConnected) return; close(); };
  setTimeout(() => doc.addEventListener('click', outside), 0);
}
// [来源N] → 胶囊（打开来源，右侧）；pending（流式时）= 不可点的同款胶囊。胶囊带 data-cite（F5「↑ 引用处」用）
// ── 1020 陈列版（技能 layout: board，她：借鉴那份灵感板）──
// 回答照技能的陈列格式写（skills.BOARD_FORMAT）：# 报告名 / > 一句 / ## 先看这几个 / ## 类别 / - **名字** · 网址 —— 帖里：…；借鉴：…[来源N]。
// 这里解析成分模块的陈列：每条左边是出处帖封面（点了右侧打开原帖），右边名字 + 网址 + 帖里 / 借鉴 + 出处。
// 解析不出 2 条以上就照普通 Markdown 显示（格式只是约定）；不认识的段落（可补、自检提示…）照 Markdown 接在陈列下面。
// 都写成函数声明：页面开头恢复历史时 buildTurn 就会用到，const 在这里还没初始化（TDZ）
function BOARD_ITEM() { return /^\s*[-*]\s+\*\*(.+?)\*\*\s*(.*)$/; }
function BOARD_URL() { return /https?:\/\/[^\s<>()（）\[\]【】「」"'，。；、]+/; }
function BOARD_CITE() { return CITE_IN_TEXT(); }   // 1021：[来源N 段M] 也认；1026：[来源N 图M] / [来源N 段k 图M] 也认
function boardItem(name, rest) {
  const cites = [...String(rest).matchAll(BOARD_CITE())].map(m => Number(m[1]));
  // 1020：这一条自带的配图（正文图 / 评论区的图），后端换成了同一行里的 ![[路径|配图]]；页面拿它当配图，比帖子封面准
  const img = (String(rest).match(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/) || [])[1] || '';
  let text = String(rest).replace(/!\[\[[^\]]*\]\]/g, '').replace(BOARD_CITE(), '').trim();
  const cut = text.search(/——|—/);
  const head = cut >= 0 ? text.slice(0, cut) : text;
  let body = cut >= 0 ? text.slice(cut).replace(/^[—]+\s*/, '') : '';
  const urlHit = head.match(BOARD_URL());
  // 模型常写不带 http 的裸域名（github.com/x/y）：「· 网址 ——」那一格像域名就补成 https（后端 unseen_links 已核过帖里有）
  const bare = head.replace(/^[·\s]+/, '').trim();
  const url = urlHit ? urlHit[0].replace(/[.,;:!?)/]+$/, '')
    : /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(bare) ? 'https://' + bare.replace(/[.,;:!?)/]+$/, '') : '';
  if (cut < 0 && !url) body = head.replace(/^[·\s]+/, '');
  const praise = (body.match(/帖里[:：]\s*([\s\S]*?)(?=[；;]?\s*借鉴[:：]|$)/) || [])[1] || '';
  const why = (body.match(/借鉴[:：]\s*([\s\S]*)$/) || [])[1] || '';
  const clean = s => String(s || '').replace(/[；;。\s]+$/, '').trim();
  return { name: clean(name.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')), url, cites, img,
    praise: clean(praise || (why ? '' : body)), why: clean(why) };
}
function parseBoard(md) {
  const out = { title: '', lead: '', top: [], groups: [], rest: [] };
  let cur = null, fence = false, seenSection = false;
  const flush = () => {
    if (!cur) return;
    if (cur.items.length) { if (cur.isTop) out.top.push(...cur.items); else out.groups.push(cur); out.rest.push(...cur.tail); }
    else out.rest.push('## ' + cur.name, ...(cur.desc ? [cur.desc] : []), ...cur.tail);
    cur = null;
  };
  for (const raw of String(md || '').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence || /^\s*```/.test(line)) { (cur ? cur.tail : out.rest).push(raw); continue; }
    let m;
    if (!seenSection && !out.title && (m = /^#\s+(.+)$/.exec(line))) { out.title = m[1].trim(); continue; }
    if (!seenSection && !out.lead && (m = /^>\s?(.+)$/.exec(line))) { out.lead = m[1].trim(); continue; }
    if ((m = /^#{2,3}\s+(.+)$/.exec(line))) { flush(); seenSection = true; cur = { name: m[1].trim(), desc: '', items: [], tail: [], isTop: /先看/.test(m[1]) }; continue; }
    if (!cur) { out.rest.push(raw); continue; }
    if ((m = BOARD_ITEM().exec(line))) { cur.items.push(boardItem(m[1], m[2])); continue; }
    if (line.trim() && !cur.items.length && !cur.desc && !/^[>!|<-]/.test(line.trim())) { cur.desc = line.trim(); continue; }
    cur.tail.push(raw);
  }
  flush();
  return out;
}
function boardCount(b) { return b ? b.groups.reduce((n, g) => n + g.items.length, 0) : 0; }
function boardImgUrl(path) { try { return app.vault.adapter.getResourcePath(lbPath(String(path).replace(/^\/+/, ''))); } catch { return ''; } }
function boardCover(src) {
  const c = src && src.cover;
  if (!c) return '';
  try { return app.vault.adapter.getResourcePath(lbPath(String(c).replace(/^\/+/, ''))); } catch { return ''; }
}
// 1020 她：只有名字 / 一句「同上，评论区点名」的条目——不单独占一张大卡，同一篇连着的合成一行
function BOARD_NOISE() { return /^(?:(?:同上|同前|同样|同一串[^，。；]*|评论区(?:也|里)?(?:点名|提到|有人推)|只有名字)[，。；、\s]*)+$/; }   // 函数声明：页面开头恢复历史时就会用到（const 有 TDZ）
function boardThin(it) { const p = String(it.praise || '').trim(); return !it.img && !it.url && !it.why && (p.length <= 24 || BOARD_NOISE().test(p)); }
function boardNote(it) { const p = String(it.praise || '').trim(); return BOARD_NOISE().test(p) ? '' : p; }
// ── 1020 她：点「帖里」那段字 → 右侧打开原帖、跳到那一处并标出原句。
// 匹配（1020 第二版；第一版只认名字 / 引号原话，真报告 15/35 条对不上）：「帖里 / 借鉴 / 名字」切成两字片段，在原帖每段正文、每条评论、
// 每张图的识别文字（agent.md「### 第N张（…· image-00N.webp）」）里按 idf 加权算覆盖率（各段都有的「群聊」这种不算数），
// 名字或引号原话原样出现再加分；离线拿她两份真报告测 35/35。图片切轮播到第 N 张描框；正文 / 评论只把重合最多的那一句标出来。
// 滚动只滚原帖自己的滚动区（scrollIntoView 会把 Obsidian 整个工作区一起卷上去——1020 输入框悬空的根因）。
function boardCompact(s) { return String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase(); }
function boardGrams(s) {
  const out = new Set();
  for (const m of boardCompact(s).matchAll(/[a-z0-9]{2,}|[一-鿿]+/g)) {
    const w = m[0];
    if (/^[a-z0-9]/.test(w)) out.add(w); else for (let i = 0; i < w.length - 1; i++) out.add(w.slice(i, i + 2));
  }
  return out;
}
function boardMatcher(it, texts) {
  const q = [...boardGrams([it.name, it.praise, it.why].join(' '))];
  const gs = texts.map(t => boardGrams(t));
  const n = gs.length;
  const w = new Map(q.map(g => [g, Math.log((n + 1) / (gs.filter(G => G.has(g)).length + 0.5))]));
  const tot = [...w.values()].reduce((a, b) => a + b, 0) || 1;
  const names = String(it.name || '').replace(/[《》]/g, '').split(/[、,，/｜|]/).map(boardCompact).filter(x => x.length >= 2);
  const quotes = [...[it.praise, it.why].join(' ').matchAll(/[「“"]([^」”"]{3,40})[」”"]/g)].map(m => boardCompact(m[1]));
  const weigh = G => q.reduce((a, g) => a + (G.has(g) ? w.get(g) : 0), 0);
  return {
    score(i) {
      const c = boardCompact(texts[i]);
      return weigh(gs[i]) / tot + 0.25 * names.some(x => c.includes(x)) + 0.25 * quotes.some(x => c.includes(x));
    },
    sentence: text => weigh(boardGrams(text)),
  };
}
// 1022 她：真机没滚——右栏原帖的滚动容器是 Obsidian 阅读视图，插件锁外层视口时给它 overflow:hidden（lb-pane-locked），
// 只认 auto/scroll 就把它跳过了。hidden 的容器脚本照样能滚：只要内容比容器高就算；从里到外瞬时滚（平滑滚是异步的，外层会读到旧坐标）
function boardScrollable(up) { const st = getComputedStyle(up); return st.overflowY !== 'visible' && up.scrollHeight > up.clientHeight + 1; }
function boardScrollWithin(el, box) {
  for (let up = el.parentElement; up && up !== box.parentElement; up = up.parentElement) {
    if (!boardScrollable(up)) continue;
    const top = up.scrollTop + el.getBoundingClientRect().top - up.getBoundingClientRect().top - up.clientHeight / 3;
    up.scrollTop = Math.max(0, top);
  }
}
// 把元素里重合最多的那一句包进 <span class="lb-evidence-hit">（跨 <br> / 行内节点也行），过几秒拆掉
function boardMarkSentence(el, m) {
  const nodes = []; const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let all = '';
  while (tw.nextNode()) { nodes.push([tw.currentNode, all.length]); all += tw.currentNode.nodeValue; }
  let best = null;
  for (const seg of all.matchAll(/[^。！？!?；;\n]+[。！？!?；;]?/g)) {
    if (!boardCompact(seg[0])) continue;
    const s = m.sentence(seg[0]);
    if (!best || s > best.s) best = { s, a: seg.index, b: seg.index + seg[0].length };
  }
  if (!best || all.length < 40) { el.classList.add('lb-evidence-hit'); setTimeout(() => el.classList.remove('lb-evidence-hit'), 4500); return el; }
  const marks = [];
  for (const [node, off] of nodes) {
    const a = Math.max(best.a, off), b = Math.min(best.b, off + node.nodeValue.length);
    if (a >= b) continue;
    const r = document.createRange(); r.setStart(node, a - off); r.setEnd(node, b - off);
    const mk = document.createElement('span'); mk.className = 'lb-evidence-hit lb-locate-mark';   // 不用 <mark>：那是「划重点」的元素，会被当成她划过的
    try { r.surroundContents(mk); marks.push(mk); } catch {}
  }
  setTimeout(() => { for (const mk of marks) { const p = mk.parentNode; if (!p) continue; while (mk.firstChild) p.insertBefore(mk.firstChild, mk); p.removeChild(mk); p.normalize?.(); } }, 6000);
  return marks[0] || el;
}
async function boardLocate(src, it) {
  const p = provider();
  await openNote(src);
  const box = p?.archiveLeaves?.(root)?.reader?.view?.containerEl;
  if (!box) return false;
  for (let i = 0; i < 25 && !box.querySelector('.lb-note, .lb-body'); i++) await new Promise(r => setTimeout(r, 80));
  const cands = [...box.querySelectorAll('.lb-body p, .lb-comment-text')].map(el => ({ el, text: el.textContent || '' }));
  try {
    const id = String(src.id || '').replace(/^(?:xhs|bili)-/, '');
    const agRel = src.agent_md ? lbPath(LB.rebaseArchivePath(src.agent_md)) : (id ? LB.arcPath(`xiaohongshu/${id}/derived/agent.md`) : '');
    const md = agRel ? await app.vault.adapter.read(agRel) : '';
    const imgs = [...box.querySelectorAll('.lb-slide img')];
    for (const b of md.split(/\n(?=### 第\d+张（)/)) {
      const m = /^### 第(\d+)张（[^·）]*·\s*([^）\s]+)）/.exec(b);
      if (!m) continue;
      const img = imgs.find(x => decodeURIComponent(x.getAttribute('src') || '').split('?')[0].endsWith('/' + m[2]));
      if (img) cands.push({ el: img, text: b.split(/\n## /)[0], img: true });
    }
  } catch {}
  if (!cands.length) return false;
  const m = boardMatcher(it, cands.map(c => c.text));
  let best = null;
  cands.forEach((c, i) => { const s = m.score(i); if (!best || s > best.s) best = { ...c, s }; });
  if (!best || best.s < 0.18) return false;
  let up = best.el.parentElement; while (up && up !== box) { if (up.tagName === 'DETAILS') up.open = true; up = up.parentElement; }
  const carousel = best.el.closest('.lb-carousel');
  if (carousel) {
    const slide = best.el.closest('.lb-slide');
    carousel.scrollTo({ left: slide.offsetLeft - carousel.querySelector('.lb-slide').offsetLeft, behavior: 'smooth' });
    boardScrollWithin(carousel, box);
    best.el.classList.add('lb-evidence-hit'); setTimeout(() => best.el.classList.remove('lb-evidence-hit'), 4500);
    return true;
  }
  const target = boardMarkSentence(best.el, m);
  boardScrollWithin(target, box);
  return true;
}
async function renderBoard(el, t, board) {
  const srcOf = n => (t.sources || []).find(s => Number(s.citation) === Number(n));
  const firstSrc = it => it.cites.map(srcOf).find(Boolean) || null;
  const byName = new Map(); for (const g of board.groups) for (const it of g.items) if (!byName.has(it.name)) byName.set(it.name, it);
  const wrap = el.createDiv({ cls: 'lbboard' });
  // 整张卡（图 + 字）点了打开原帖；点「帖里」那段字跳到原帖里那一处；网址 / 出处链接自己处理、不冒泡
  const clickable = (card, src) => {
    if (!src) return;
    card.addClass('is-link'); card.setAttribute('role', 'button'); card.tabIndex = 0;
    card.setAttribute('title', '打开原帖：' + (src.title || ''));
    card.onclick = e => { if (e?.target?.closest?.('a,button,.lbboard-jump')) return; openNote(src); };
    card.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault?.(); openNote(src); } };
  };
  const jump = (node, src, it) => {
    if (!src) return;
    node.addClass('lbboard-jump'); node.setAttribute('title', '跳到原帖里这一处');
    node.onclick = e => { e?.stopPropagation?.(); boardLocate(src, it); };
  };
  const cover = (box, src, label, ghost = false, own = '') => {
    if (own) ghost = false;   // 自带配图的条目总是显示自己的图
    const url = ghost ? '' : own ? boardImgUrl(own) : boardCover(src);
    const c = box.createDiv({ cls: 'lbboard-cover' + (ghost ? ' is-ghost' : url ? '' : ' is-empty') });
    if (ghost) return;
    if (url) { const img = c.createEl('img', { attr: { src: url, alt: '', loading: 'lazy' } }); img.onerror = () => { img.remove(); c.addClass('is-empty'); c.createSpan({ text: label }); }; }
    else c.createSpan({ text: label });
  };
  const sources = (box, it) => {
    const list = [...new Set(it.cites)].map(srcOf).filter(Boolean);
    if (!list.length) return;
    const p = box.createDiv({ cls: 'lbboard-src' }); p.createSpan({ text: '出自 ' });
    list.forEach((s, i) => { if (i) p.appendText('、'); const a = p.createEl('button', { cls: 'lbboard-srclink', text: '《' + (s.title || '原帖') + '》', attr: { type: 'button' } }); a.onclick = e => { e?.stopPropagation?.(); openNote(s); }; });
  };
  if (board.title || board.lead) {
    const head = wrap.createDiv({ cls: 'lbboard-head' });
    if (board.title) head.createDiv({ cls: 'lbboard-title', text: board.title });
    if (board.lead) head.createDiv({ cls: 'lbboard-lead', text: board.lead });
  }
  // 先看这几个：出自同一篇的合成一张卡（她 1020：封面一样的别重复放）——封面出一次，下面列名字和各自一句
  if (board.top.length) {
    const sec = wrap.createDiv({ cls: 'lbboard-topsec' });
    sec.createDiv({ cls: 'lbboard-cat', text: '先看这几个' });
    const grid = sec.createDiv({ cls: 'lbboard-top' });
    const cards = [];
    for (const raw of board.top.slice(0, 8)) {
      const it = raw.cites.length ? raw : { ...raw, cites: (byName.get(raw.name) || {}).cites || [] };
      const src = firstSrc(it);
      const key = src ? src.id : 'none:' + it.name;
      let card = cards.find(c => c.key === key);
      if (!card) { card = { key, src, items: [] }; cards.push(card); }
      card.items.push({ it, why: raw.why || raw.praise });
    }
    for (const c of cards) {
      const card = grid.createDiv({ cls: 'lbboard-topcard' + (c.items.length > 1 ? ' is-multi' : '') });
      const own = c.items.map(x => x.it.img || (byName.get(x.it.name) || {}).img).find(Boolean) || '';
      cover(card, c.src, c.items[0].it.name.slice(0, 4), false, own);
      const body = card.createDiv({ cls: 'lbboard-topbody' });
      for (const { it, why } of c.items) {
        const one = body.createDiv({ cls: 'lbboard-topitem' });
        one.createDiv({ cls: 'lbboard-name', text: it.name });
        if (why) one.createDiv({ cls: 'lbboard-topwhy', text: why });
      }
      clickable(card, c.src);
    }
  }
  board.groups.forEach((g, i) => {
    const sec = wrap.createDiv({ cls: 'lbboard-sec', attr: { 'data-cat': String(i) } });
    const h = sec.createDiv({ cls: 'lbboard-cat' }); h.appendText(g.name); h.createSpan({ cls: 'lbboard-n', text: String(g.items.length) });
    if (g.desc) sec.createDiv({ cls: 'lbboard-desc', text: g.desc.replace(BOARD_CITE(), '') });
    // 连着几条出自同一篇：封面只在第一条出，后面留同宽空位对齐；只有名字的薄条目连着的合成一行
    let prev = null;
    for (let j = 0; j < g.items.length; j++) {
      const it = g.items[j], src = firstSrc(it);
      const same = !!src && prev === src.id;
      prev = src ? src.id : null;
      if (boardThin(it)) {
        const run = [it];
        while (j + 1 < g.items.length && boardThin(g.items[j + 1]) && (firstSrc(g.items[j + 1])?.id || null) === (src?.id || null)) run.push(g.items[++j]);
        const row = sec.createDiv({ cls: 'lbboard-row is-thin', attr: { 'data-item': `${i}-${j}` } });
        cover(row, src, g.name.slice(0, 4), same);
        const main = row.createDiv({ cls: 'lbboard-main' });
        const list = main.createDiv({ cls: 'lbboard-chips' });
        run.forEach((x, k) => {
          if (k) list.createSpan({ cls: 'lbboard-chipsep', text: '·' });
          const chip = list.createSpan({ cls: 'lbboard-chip' });
          chip.createSpan({ cls: 'lbboard-name', text: x.name });
          const note = boardNote(x); if (note) chip.createSpan({ cls: 'lbboard-chipnote', text: note });
          jump(chip, firstSrc(x) || src, x);
        });
        sources(main, { cites: [...new Set(run.flatMap(x => x.cites))] });
        clickable(row, src);
        continue;
      }
      const row = sec.createDiv({ cls: 'lbboard-row', attr: { 'data-item': `${i}-${j}` } });
      cover(row, src, g.name.slice(0, 4), same, it.img);
      const main = row.createDiv({ cls: 'lbboard-main' });
      const line = main.createDiv({ cls: 'lbboard-line' });
      line.createSpan({ cls: 'lbboard-name', text: it.name });
      if (it.url) line.createEl('a', { cls: 'lbboard-url', text: it.url.replace(/^https?:\/\//, '').replace(/\/$/, ''), attr: { href: it.url, target: '_blank', rel: 'noopener' } });
      if (it.praise) { const p = main.createDiv({ cls: 'lbboard-text' }); p.createSpan({ cls: 'lbboard-lab', text: '帖里' }); p.appendText(it.praise); jump(p, src, it); }
      if (it.why) { const p = main.createDiv({ cls: 'lbboard-text is-why' }); p.createSpan({ cls: 'lbboard-lab', text: '借鉴' }); p.appendText(it.why); jump(p, src, it); }
      sources(main, it);
      clickable(row, src);
    }
  });
  const rest = board.rest.join('\n').trim();
  if (!rest) return () => {};
  const tail = el.createDiv({ cls: 'lbboard-rest' });
  const d = await renderScoped(rest, tail); bindSources(tail, t.sources || []);
  return d;
}
// 「存成笔记」：陈列版写成库里「报告/」下的一篇 Markdown，手机 Obsidian 也能看。
// 封面只在开头「出处」排一次；每条 = 三级标题 + 网址 / 帖里 / 借鉴 / 出自双链；只有名字的条目并成一行列在那一类最后；
// 引用号 [来源N] 一律换成那篇的双链（来源导读也是），大纲里「分类 → 条目」两级
function safeName(s) { return String(s || '').replace(/[\\/:*?"<>|#^[\]\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '问收藏报告'; }
function boardNoteMd(t, board) {
  const srcOf = n => (t.sources || []).find(s => Number(s.citation) === Number(n));
  const link = s => `[[${lbPath(String(s.note || '').replace(/\.md$/, ''))}|《${String(s.title || '原帖').replace(/[|\]]/g, ' ')}》]]`;
  const from = it => [...new Set(it.cites)].map(srcOf).filter(s => s && s.note).map(link).join('、');
  const cites = text => String(text || '').replace(BOARD_CITE(), (m, n) => { const s = srcOf(n); return s && s.note ? link(s) : ''; });
  const used = [];
  for (const it of [...board.top, ...board.groups.flatMap(g => g.items)]) for (const n of it.cites) { const s = srcOf(n); if (s && !used.includes(s)) used.push(s); }
  const out = ['---', 'lb-report: board', `question: ${JSON.stringify(t.q || '')}`, `asked: ${JSON.stringify(t.askedAt || new Date().toISOString())}`,
    `sources: ${used.length}`, 'tags: [lb-report]', '---', '', `# ${board.title || t.q || '问收藏报告'}`, ''];
  if (board.lead) out.push(`> ${cites(board.lead)}`, '');
  if (used.length) {
    out.push('## 出处', '');
    const covers = used.filter(s => s.cover).map(s => `![[${lbPath(String(s.cover).replace(/^\/+/, ''))}|110]]`);
    if (covers.length) out.push(covers.join(' '), '');
    used.forEach((s, i) => out.push(`${i + 1}. ${link(s)}`));
    out.push('');
  }
  if (board.top.length) {
    out.push('## 先看这几个', '');
    for (const it of board.top) out.push(`- **${it.name}** —— ${it.why || it.praise}`);
    out.push('');
  }
  for (const g of board.groups) {
    out.push(`## ${g.name}`, '');
    if (g.desc) out.push(cites(g.desc), '');
    const thin = g.items.filter(boardThin);
    for (const it of g.items.filter(x => !boardThin(x))) {
      out.push(`### ${it.name}`, '');
      if (it.img) out.push(`![[${lbPath(String(it.img).replace(/^\/+/, ''))}|200]]`, '');
      if (it.url) out.push(`- 网址：[${it.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}](${it.url})`);
      if (it.praise) out.push(`- 帖里：${it.praise}`);
      if (it.why) out.push(`- 借鉴：${it.why}`);
      if (from(it)) out.push(`- 出自：${from(it)}`);
      out.push('');
    }
    if (thin.length) {
      out.push((thin.length < g.items.length ? '还提到：' : '') + thin.map(it => `**${it.name}**` + (boardNote(it) ? `（${boardNote(it)}）` : '')).join(' · ')
        + (from({ cites: [...new Set(thin.flatMap(x => x.cites))] }) ? ` —— 出自 ${from({ cites: [...new Set(thin.flatMap(x => x.cites))] })}` : ''), '');
    }
  }
  const rest = cites(board.rest.join('\n')).trim();
  if (rest) out.push(rest, '');
  return out.join('\n');
}
async function saveBoardNote(t) {
  const board = parseBoard(t.content);
  if (boardCount(board) < 2) { notice('这一答不是陈列格式，没法存成报告笔记'); return null; }
  const dir = lbPath('报告');
  try { if (!(await app.vault.adapter.exists(dir))) await app.vault.adapter.mkdir(dir); } catch {}
  const base = safeName(board.title || t.q);
  let path = `${dir}/${base}.md`;
  for (let k = 2; k < 50 && (await app.vault.adapter.exists(path)); k++) path = `${dir}/${base} ${k}.md`;
  await app.vault.adapter.write(path, boardNoteMd(t, board));
  return path;
}
// 1021 悬停引用胶囊 → 小卡：来源标题 · 在原帖哪里（正文 / 图N / 评论 cN / 附件）· 原文前几行。只读、不开右栏；移开 / 点击就收。
// 1026 她：卡片上不写「段k」这类内部说法；这句对不上原文（多半是模型自己的概括）就只写标题，不解释。
function citePop() {   // 函数声明 + 懒建：页面开头恢复历史时 bindSources 就会用到（const 在这里还没初始化，TDZ）
  if (citePop._i) return citePop._i;
  let box = null, timer = 0;
  const KIND = { body: '正文', comments: '评论', ocr: '图', comment_ocr: '评论区图片', transcript: '视频文字稿', screen: '视频画面文字', attachments: '附件', notes: '批注', highlights: '重点' };
  const hide = () => { clearTimeout(timer); timer = 0; if (box) { box.remove(); box = null; } };
  const where = p => {
    if (!p) return '';
    if (p.field === 'ocr') return (p.images || []).slice(0, 3).join('、') || '图';
    const ids = (p.comment_labels || p.comments || []).slice(0, 3).join('、');
    return (KIND[p.field] || '原帖') + (ids ? ' ' + ids : '') + (p.speakers?.length ? ' · ' + p.speakers.slice(0, 2).join('、') : '');
  };
  const show = (btn, src, target, context) => {
    hide();
    const p = rankExcerpts(src, target, typeof context === 'function' ? context() : context).parts[0] || null;
    box = document.createElement('div'); box.className = 'lbchat-citepop';
    const t = document.createElement('div'); t.className = 't'; t.textContent = src?.title || '未命名'; box.append(t);
    if (p) {
      const w = document.createElement('div'); w.className = 'w'; w.textContent = evLabel(src, p, target) + (p.speakers?.length ? ' · ' + p.speakers.slice(0, 2).join('、') : ''); box.append(w);
      // 1026 她：小红书正文末尾那串「#猫咪[话题]#」是噪音，卡片里不显示
      const txt = String(p.text).replace(/#[^#\n]{1,30}?\[话题\]#?/g, '').replace(/[ \t]{2,}/g, ' ').replace(/^[\s#]+|[\s#]+$/g, '');
      if (txt) { const q = document.createElement('div'); q.className = 'q'; q.textContent = txt.slice(0, 240); box.append(q); }
    }
    document.body.append(box);
    const r = btn.getBoundingClientRect(), bw = box.offsetWidth || 320, bh = box.offsetHeight || 80;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - bw - 8));
    const top = r.bottom + 6 + bh > window.innerHeight ? Math.max(8, r.top - bh - 6) : r.bottom + 6;
    box.style.left = left + 'px'; box.style.top = top + 'px';
  };
  const bind = (btn, src, target, context) => {
    btn.addEventListener('mouseenter', () => { clearTimeout(timer); timer = setTimeout(() => show(btn, src, target, context), 320); });
    btn.addEventListener('mouseleave', hide);
    btn.addEventListener('focus', () => show(btn, src, target, context));
    btn.addEventListener('blur', hide);
  };
  return (citePop._i = { bind, hide });
}
// 1026 她（第二轮）：挑段只看「引用前面那一句」，不看整段——一段里讲了好几件事时，整段文字会把分数分给别的原文段（真机：
// 列 6 个网站那句的引用跳到了作者开场那句）。取法：同一块（段落 / 列表项 / 表格格 / 标题）里，从上一个引用胶囊或上一个句末标点起，
// 到这个胶囊为止；不到 6 个字（胶囊在句首，如「来源导读」那行）就用这一块整行。
// 函数声明不怕 TDZ：页面开头恢复历史时 bindSources 就会用到，这里的 const 还没初始化
function CITE_BLOCK() { return 'p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote'; }
function citeContext(btn) {
  const blk = btn.closest(CITE_BLOCK()) || btn.parentElement;
  if (!blk) return '';
  let before = '', done = false;
  const walk = n => {
    for (const c of [...(n.childNodes || [])]) {
      if (done) return;
      if (c === btn) { done = true; return; }
      if (c.nodeType === 3) before += c.textContent || '';
      else if (c.classList?.contains('lbchat-cite')) before = '';
      else walk(c);
    }
  };
  walk(blk);
  const cut = before.replace(/[。！？!?；;\n]\s*$/, '').split(/[。！？!?；;\n]/).pop() || '';
  return cut.replace(/\s/g, '').length >= 6 ? cut : (blk.textContent || '');
}
// 1026 她：同一段里同一出处只留一个；编号按出处在这一答里第一次出现的顺序排 1、2、3……（像脚注），不再显示来源号——
// 来源号相同、位置不同（图2 / 图3 / 评论）原先都显示「6」，挨在一起像重复。出处 = (来源, 段号, 图号)，没段号的老引用按 (来源) 算一种。
// 同一出处再次出现沿用同一个号；紧挨着的同号只留一个。只动显示，不改回答原文（导出照旧）。
function citeKey(c) { return c.dataset.cite + '|' + (c.dataset.seg || '') + '|' + (c.dataset.img || ''); }
function mergeCites(el) {
  const groups = new Map();
  for (const c of el.querySelectorAll('.lbchat-cite')) {
    const blk = c.parentElement?.closest(CITE_BLOCK()) || el;
    if (!groups.has(blk)) groups.set(blk, new Map());
    const same = groups.get(blk), key = citeKey(c); if (!same.has(key)) same.set(key, []); same.get(key).push(c);
  }
  const drop = c => { const prev = c.previousSibling; if (prev && prev.nodeType === 3) prev.textContent = String(prev.textContent || '').replace(/[ \t]+$/, ''); c.remove(); };
  for (const same of groups.values()) for (const list of same.values()) list.slice(1).forEach(drop);   // 留第一次出现的，编号才按阅读顺序 1、2、3
  const nums = new Map();
  for (const c of el.querySelectorAll('.lbchat-cite')) {
    const key = citeKey(c); if (!nums.has(key)) nums.set(key, nums.size + 1);
    c.textContent = String(nums.get(key)); c.dataset.n = String(nums.get(key));
  }
  for (const c of el.querySelectorAll('.lbchat-cite')) {
    let n = c.nextSibling; while (n && n.nodeType === 3 && !String(n.textContent || '').trim()) n = n.nextSibling;
    if (n && n.classList?.contains('lbchat-cite') && n.dataset.n === c.dataset.n) drop(n);
  }
}
// 模型写的引用：[来源N] / [来源N 段k] / [来源N 图M] / [来源N 段k 图M]（「·」也认）；[看图：来源N 图M] 是放图占位，不在这里
function CITE_IN_TEXT() { return /\[来源\s*(\d+)(?:\s*[·· ]?\s*段\s*(\d+))?(?:\s*[·· ]?\s*图\s*(\d+))?\]/g; }
function bindSources(el, sources, { pending = false } = {}) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement?.closest('a,code,pre,button')) continue;
    const matches = [...node.textContent.matchAll(CITE_IN_TEXT())]; if (!matches.length) continue;
    const frag = document.createDocumentFragment(); let last = 0;
    for (const m of matches) {
      frag.append(document.createTextNode(node.textContent.slice(last, m.index)));
      const src = pending ? null : sources.find(x => Number(x.citation) === Number(m[1]));
      // 段号 / 图号不显示（噪音），记在 data-seg / data-img；胶囊上的数字由 mergeCites 按出处顺序编
      const seg = m[2] ? Number(m[2]) : 0, img = m[3] ? Number(m[3]) : 0;
      const tag = (c, title) => { c.dataset.cite = m[1]; if (seg) c.dataset.seg = String(seg); if (img) c.dataset.img = String(img); c.setAttribute('aria-label', '出处：' + (title || '来源' + m[1]) + (img ? ' 图' + img : '')); return c; };
      if (pending) { const s = tag(document.createElement('span')); s.className = 'lbchat-cite is-pending'; s.textContent = m[1]; frag.append(s); }
      else if (src) {
        const b = tag(document.createElement('button'), src.title); b.className = 'lbchat-cite'; b.textContent = m[1];
        b.setAttribute('title', '打开原帖，跳到这句的出处（右侧）');
        const target = { seg, img };
        b._lbCite = { src, target };
        b.onclick = e => { e?.stopPropagation?.(); openCite(b); };
        citePop().bind(b, src, target, () => citeContext(b));
        frag.append(b);
      }
      else frag.append(document.createTextNode(m[0]));
      last = m.index + m[0].length;
    }
    frag.append(document.createTextNode(node.textContent.slice(last))); node.replaceWith(frag);
  }
  if (!pending) { guideLinks(el, sources); hideGuide(el); }
  mergeCites(el);
  if (pending) return;
  paraOpensSource(el, sources);
  for (const a of el.querySelectorAll('a')) { const href = a.getAttribute('data-href') || a.getAttribute('href'); const src = sources.find(x => href === x.url || href === x.note || href === x.note?.replace(/\.md$/, '')); if (src) a.onclick = e => { e?.preventDefault?.(); e?.stopPropagation?.(); openNote(src); }; }
  floatAnswerImages(el);
}
// 1026 她：点回答正文里带引用的那一段（不是点数字）→ 打开这段引的那篇原帖（不定位）；点数字才跳到对应的那一处。
// 选字、点链接 / 按钮 / 图片 / 编辑框时不触发；一段引了几篇时开第一个引用的那篇。
function paraOpensSource(el, sources) {
  // 表格按整行算（点哪一格都开这一行引的那篇），其余按段落 / 列表项
  for (const blk of el.querySelectorAll('p,li,tr,blockquote,h1,h2,h3,h4')) if (blk.querySelector('button.lbchat-cite') && !blk.parentElement?.closest('.lbchat-src-block')) { blk.classList.add('lbchat-src-block'); blk.setAttribute('title', '点这段打开原帖；点数字跳到出处'); }
  if (el.dataset.lbParaClick) return;
  el.dataset.lbParaClick = '1';
  el.addEventListener('click', e => {
    const t = e.target;
    if (!t?.closest || t.closest('a,button,input,textarea,select,summary,img,video,.internal-embed,.lbchat-guide-link,.lbchat-editor')) return;
    try { if (String(window.getSelection?.() || '').trim()) return; } catch {}
    const blk = t.closest('.lbchat-src-block');
    if (!blk || !el.contains(blk)) return;
    const c = blk.querySelector('button.lbchat-cite');
    const src = c && sources.find(x => String(x.citation) === c.dataset.cite);
    if (src) openNote(src);
  });
}
// 1026 她：「来源导读」那几行前面的编号（9、10…14）很怪——导读行不放编号胶囊：《标题》本身是链接（只打开原帖），
// 「必看 / 选看：…」后面写的位置是下滑虚线链接，点了跳过去（图N / 附件第N页 / 评论 cN / 正文「…」那段；认不出就只打开原帖）。
function hideGuide(el) {
  const head = [...el.querySelectorAll('h1,h2,h3,h4,p')].find(h => /^\s*#*\s*来源导读\s*$/.test(h.textContent || ''));
  if (!head) return;
  head.classList.add('lbchat-guide-hidden');
  for (let n = head.nextElementSibling; n && !/^H[1-4]$/.test(n.tagName) && !/^\s*#/.test(n.textContent || ''); n = n.nextElementSibling) n.classList.add('lbchat-guide-hidden');
}
function guideTarget(loc) {
  let m;
  if ((m = /附件[^\d]{0,4}(\d+)/.exec(loc))) return { part: { field: 'attachments', page: Number(m[1]), text: '' } };
  if ((m = /图\s*(\d+)/.exec(loc))) return { img: Number(m[1]) };
  if ((m = /(?:^|[^a-z])c(\d+(?:\.\d+)?)/i.exec(loc))) return { part: { field: 'comments', comment_labels: ['c' + m[1]], text: '' } };
  if ((m = /「([^」]{4,})」/.exec(loc))) return { part: { field: 'body', text: m[1] } };
  return null;
}
function guideLinks(el, sources) {
  const head = [...el.querySelectorAll('h1,h2,h3,h4,p')].find(h => /^\s*#*\s*来源导读\s*$/.test(h.textContent || ''));
  if (!head) return;
  const texts = n => { const out = []; for (const c of [...(n.childNodes || [])]) { if (c.nodeType === 3) out.push(c); else if (!c.classList?.contains('lbchat-cite')) out.push(...texts(c)); } return out; };
  const link = (text, onclick) => { const s = document.createElement('span'); s.className = 'lbchat-guide-link'; s.textContent = text; s.setAttribute('role', 'button'); s.tabIndex = 0; s.onclick = e => { e?.stopPropagation?.(); onclick(s); }; s.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault?.(); onclick(s); } }; return s; };
  const wrap = (node, a, b, mk) => { const t = node.textContent; const frag = document.createDocumentFragment(); if (a) frag.append(document.createTextNode(t.slice(0, a))); frag.append(mk(t.slice(a, b))); if (b < t.length) frag.append(document.createTextNode(t.slice(b))); node.replaceWith(frag); };
  for (let n = head.nextElementSibling; n && !/^H[1-4]$/.test(n.tagName) && !/^\s*#/.test(n.textContent || ''); n = n.nextElementSibling) {
    const lines = /^(UL|OL)$/.test(n.tagName) ? n.querySelectorAll('li') : [n];
    for (const li of lines) {
      const cite = li.querySelector('.lbchat-cite');
      const src = cite && sources.find(x => String(x.citation) === cite.dataset.cite);
      if (!src) continue;
      const after = cite.nextSibling; cite.remove();
      if (after && after.nodeType === 3) after.textContent = String(after.textContent).replace(/^\s+/, '');
      const tnode = texts(li).find(x => /《[^》]+》/.test(x.textContent));
      if (tnode) { const m = /《[^》]+》/.exec(tnode.textContent); wrap(tnode, m.index, m.index + m[0].length, t => link(t, () => openNote(src))); }
      const lnode = texts(li).find(x => /(必看|选看|想深挖再看|再看|可看)[：:]\s*\S/.test(x.textContent));
      if (lnode) {
        const m = /(必看|选看|想深挖再看|再看|可看)[：:]\s*/.exec(lnode.textContent);
        const a = m.index + m[0].length, b = lnode.textContent.replace(/[。.；;\s]+$/, '').length;
        if (b > a) wrap(lnode, a, b, t => link(t, s => { const tg = guideTarget(t); return tg ? openNote(src, false, t, s, tg) : openNote(src); }));
      }
    }
  }
}
// 1026 她：回答里的图（![[…|360]]）插在两段字中间太突兀——挪到它说明的那段旁边，靠右并排（文字绕排）；窄屏照旧上下排。
// 图单独成一段 → 挪进前一段开头；图跟在一段字末尾 → 挪到这段开头。只挪 DOM，不改回答原文。
function floatAnswerImages(el) {
  for (const em of el.querySelectorAll('.internal-embed.image-embed, span.image-embed')) {
    if (em.closest('.lbchat-float-img')) continue;
    const blk = em.closest('p,li');
    if (!blk || !el.contains(blk)) continue;
    const alone = !String(blk.textContent || '').replace(/\s/g, '');
    let host = blk;
    if (alone) { const prev = blk.previousElementSibling; if (prev && /^(P|UL|OL)$/.test(prev.tagName)) host = prev.tagName === 'P' ? prev : (prev.querySelector('li') || prev); }
    em.classList.add('lbchat-float-img');
    const ref = [...host.childNodes].find(n => n !== em && !n.classList?.contains('lbchat-float-img')) || null;   // 同一段几张图保持原顺序
    if (ref) host.insertBefore(em, ref); else host.append(em);
    if (alone && host !== blk && !String(blk.textContent || '').replace(/\s/g, '') && !blk.querySelector('img,video')) blk.remove();
  }
}
