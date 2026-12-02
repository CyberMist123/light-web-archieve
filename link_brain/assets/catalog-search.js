function normalize(value) { return String(value || '').normalize('NFKC').toLowerCase().trim(); }
function fuzzyContains(text, term) {
  if (text.includes(term)) return true;
  if (term.length < 3) return false;
  const limit = term.length >= 9 ? 2 : 1;
  let prev = Array.from({length: term.length + 1}, (_, i) => i);
  for (const char of text) {
    const row = [0];
    for (let j = 1; j <= term.length; j++) row[j] = Math.min(row[j-1]+1, prev[j]+1, prev[j-1]+(char===term[j-1]?0:1));
    if (row[term.length] <= limit) return true;
    prev = row;
  }
  return false;
}
// 1001 审计 ui-4：catalog-data 不再另存一份拼好的 search_text（全文存两遍、10MB）；摘录从 search_fields 现拼，旧数据兜底
function itemText(it) { const fs = it.search_fields; return (fs ? Object.values(fs).filter(Boolean).join('\n') : '') || it.search_text || it.summary || ''; }

// ── 搜索规则（第 1 批 1002，与 retrieval.py 对齐，回归集 tests/search_regression.json） ──
// 1. 每个词先找原词（含 search-aliases 里的同义词），命中 = 精确命中，按字段权重计分。
// 2. 原词不中才走模糊：标题错一个字 / 拼音整音节相同（同音错字「西尼」→悉尼）/ 漏字。
//    模糊命中的整篇放进「可能相关」区，排在精确命中之后，不混排。
// 3. 拼音只认整音节：「悉尼」= xi·ni 两个完整音节按顺序相邻；xin 撞不上 xi·ni；至少两个音节才算。
// 4. 多个词 = 都要中（AND）。排序先看分数，星标只 ×1.15（与 retrieval.rank 同口径），同分星标在前。
// notes = 用户自己的批注（第 10 批进检索，和标签同权；与 retrieval.WEIGHTS 一致）
const SEARCH_WEIGHTS = {title:12,tags:10,notes:10,highlights:10,body:7,attachments:6,transcript:6,screen:6,ocr:5,comments:3,comment_ocr:3,summary:2,author:1};
const SEARCH_FIELD_LABELS = {title:'标题',tags:'标签',notes:'批注',highlights:'划重点',body:'正文',attachments:'附件',transcript:'视频文字稿',screen:'视频画面文字',ocr:'图片文字',comments:'评论',comment_ocr:'评论区图片',summary:'概要',author:'作者'};
const STAR_BOOST = 1.15;
const FUZZY_LABELS = {ocrbits:'图片里的零散字母', pinyin:'拼音相近', typo:'标题错字', gap:'漏字', subword:'拆字'};
// ── CJK 复合词子词回退（R1，与 retrieval.subword_parts / keyword_hits 同一规则）：短查询（≤3 个词）原词只中 ≤2 篇时，
// 全库只中 ≤2 篇的中文词（2–4 个字，没被同音拼音找回）拆成单字再找一遍：「面点」→「面」「点」。只进「可能相关」（kind subword），
// 分数 = 每个字最好的字段权重 × 0.05 相加，排在原词命中之后。
const SUBWORD_MAX_HITS = 2, SUBWORD_MAX_TERMS = 3, SUBWORD_FIELD_SCALE = 0.05;
const SUB_FUNC = new Set('的了吗呢吧啊呀么嘛哦着过得地是在有和与或及把被给让那这个们也都就还又再很太');
function subwordParts(term, others = []) {
  term = normalize(term);
  if (!/^[一-鿿]{2,4}$/.test(term) || others.some(o => { o = normalize(o); return o && o !== term && term.includes(o); })) return [];
  const parts = [...new Set(term)].filter(c => !SUB_FUNC.has(c));
  return parts.length && !(parts.length === 1 && parts[0] === term) ? parts : [];
}
function subwordHit(fs, parts) {
  let total = 0, best = null;
  for (const part of parts) {
    let w = 0, field = '';
    for (const [key, text] of Object.entries(fs)) { const kw = SEARCH_WEIGHTS[key] || 1; if (kw > w && text.includes(part)) { w = kw; field = key; } }
    total += w * SUBWORD_FIELD_SCALE;
    if (w && (!best || w > best.w)) best = {w, field, part};
  }
  return total ? {score: total, field: best.field, variant: best.part} : null;
}
let searchCache = new WeakMap();
function searchFields(it) {
  let fs = searchCache.get(it);
  if (!fs) {
    fs = Object.fromEntries(Object.entries({title:it.title,tags:(it.tags||[]).join(' '),summary:it.summary,author:it.author,...(it.search_fields||{body:it.search_text})}).map(([k,v])=>[k,normalize(v)]));
    searchCache.set(it,fs);
  }
  return fs;
}
function termVariants(term, aliases = []) {
  return [...new Set([term,...aliases.filter(g=>Array.isArray(g)&&(g.includes(term)||(term==='音'&&g.includes('音乐')))).flat().map(normalize)])];
}
// 英文按词边界（第 10 批，与 retrieval._pattern 同一规则）：字母 / 数字开头的词，前面不能紧挨字母数字（cafeine 不再命中 ai）；
// 4 个字母以下的纯字母数字词，后面也不能紧挨字母（允许复数 s / es：llm → llms）；长词按词首（dream → dreaming）。中文照旧子串。
const termRegexCache = new Map();
function termRegex(v) {
  if (termRegexCache.has(v)) return termRegexCache.get(v);
  let re = null;
  if (/^[a-z0-9]/.test(v)) {
    const tail = /^[a-z0-9]+$/.test(v) && v.length < 4 ? '(?:e?s)?(?![a-z])' : '';
    re = new RegExp('(?<![a-z0-9])' + v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + tail, 'g');
  }
  termRegexCache.set(v, re);
  return re;
}
function termIndex(text, v, from = 0) {
  const re = termRegex(v);
  if (!re) return text.indexOf(v, from);
  re.lastIndex = from;
  const m = re.exec(text);
  return m ? m.index : -1;
}
function hasTerm(text, v) { return !!v && text.includes(v) && termIndex(text, v) >= 0; }
// 图片文字里的一两个字母（ai、ok）：OCR 常把小字 / 货架标签拆出零散字母（超市小票里的「AI I」），只在图片文字里中的
// 一两个字母的英文词算低置信度命中（kind 'ocrbits'，进「可能相关」），不和原词命中混排。与 retrieval.match 同规则。
const isShortLatin = v => /^[a-z0-9]{1,2}$/.test(v) && !/^[0-9]+$/.test(v);
// 条目的拼音音节：catalog.py 写成空格分隔的整音节（标点处是「/」断开）。旧数据是连写的一长串，整音节匹配自然不中（fail-closed）。
let syllableCache = new WeakMap();
function itemSyllables(it) {
  let s = syllableCache.get(it);
  if (!s) { s = normalize(it.pinyin).split(/\s+/).filter(Boolean); syllableCache.set(it, s); }
  return s;
}
// 查询词 → 拼音单元：汉字一个字 = 一个整音节；连续字母 = 若干个相邻整音节拼起来。查不到读音的汉字 → null（不走拼音）。
function pinyinUnits(term, chars = {}) {
  const units = [];
  for (const part of term.match(/[a-z]+|[一-鿿]|[^\sa-z一-鿿]+/g) || []) {
    if (/^[a-z]+$/.test(part)) units.push({latin: part});
    else if (/^[一-鿿]$/.test(part)) { if (!chars[part]) return null; units.push({syl: normalize(chars[part])}); }
    else if (/[a-z0-9一-鿿]/.test(part)) return null;  // 数字等：不按拼音猜
  }
  return units.length ? units : null;
}
function pinyinMatch(sylls, units) {
  if (!units || !sylls.length) return false;
  const go = (u, s, used) => {
    if (u === units.length) return used >= 2;
    const unit = units[u];
    if (unit.syl) return s < sylls.length && sylls[s] === unit.syl && go(u + 1, s + 1, used + 1);
    let acc = '';
    for (let k = s; k < sylls.length && acc.length < unit.latin.length; k++) {
      acc += sylls[k];
      if (acc === unit.latin && go(u + 1, k + 1, used + k - s + 1)) return true;
    }
    return false;
  };
  for (let i = 0; i < sylls.length; i++) if (go(0, i, 0)) return true;
  return false;
}
// ── 1015 检索索引懒加载：search_fields / pinyin 拆在 _archive/catalog-search-index.json（catalog.py SEARCH_NAME），
// 目录首开只读 1–2MB 的 catalog-data；第一次真搜索（rankItems / resolveQuery 带词）才读这份，读完按 id 并回 items、
// 清掉各缓存，再走页面登记的 update（LB.keep 的 update = refresh：拿缓存里同一份数据、dataRev+1、重排重画）。
// 读的过程中这次搜索先按标题 / 标签 / 概要 / 作者出结果（不白等）。旧数据（items 里自带 search_fields）不读。
// 解析好的索引挂插件对象上（和 catalogCache 一样三张页共用），按文件 mtime:size 认版本。
const SEARCH_INDEX_FILE = 'catalog-search-index.json';
const searchIndexPath = lib => (lib && typeof lib.arc === 'function' ? lib.arc(SEARCH_INDEX_FILE) : SEARCH_INDEX_FILE);
const searchIndexState = {loading: null, failedAt: 0, index: null, version: null};
function searchIndexMissing(list) { return Array.isArray(list) && list.some(it => it && typeof it === 'object' && it.search_fields === undefined && it.search_text === undefined); }
function mergeSearchIndex(list, index) {
  if (!index || !Array.isArray(list)) return 0;
  let n = 0;
  for (const it of list) {
    if (!it || typeof it !== 'object' || it.search_fields !== undefined) continue;
    const e = index[it.id];
    if (!e) continue;
    if (e.search_fields) it.search_fields = e.search_fields;
    if (e.pinyin != null) it.pinyin = e.pinyin;
    n++;
  }
  if (n) { searchCache = new WeakMap(); syllableCache = new WeakMap(); corpusCache = new WeakMap(); }
  return n;
}
function searchIndexLib() { try { return typeof LB !== 'undefined' && LB && LB.data ? LB : null; } catch { return null; } }
// 返回 true = 现在就齐了（不用等）；false = 已在后台读，读完会让页面重算
function ensureSearchIndex(list, lib = searchIndexLib()) {
  if (!searchIndexMissing(list)) return true;
  if (!lib) return false;
  const p = lib.provider && lib.provider();
  const cached = (p && p.searchIndexCache && p.searchIndexCache.root === lib.root) ? p.searchIndexCache : searchIndexState.index && searchIndexState;
  const sp = searchIndexPath(lib);
  const cur = lib.data.versionSync ? lib.data.versionSync(sp) : null;
  if (cached && cached.index && (!cur || cached.version === cur)) { mergeSearchIndex(list, cached.index); return true; }
  if (searchIndexState.loading || Date.now() - searchIndexState.failedAt < 30000) return false;
  searchIndexState.loading = (async () => {
    try {
      const v = await lib.data.version(sp);
      if (!v) throw new Error('没有检索索引（旧目录数据）');
      const raw = await app.vault.adapter.read(lib.path(sp));
      const index = (JSON.parse(raw) || {}).items || {};
      searchIndexState.index = index; searchIndexState.version = v;
      if (p) p.searchIndexCache = {root: lib.root, version: v, index};
      if (lib.t) lib.t('search-index');
      mergeSearchIndex(list, index);
      const view = lib.container && lib.container.__lbView;
      if (view && typeof view.update === 'function') await view.update(view.version);
    } catch (e) { searchIndexState.failedAt = Date.now(); try { console.debug('[lb] 检索索引没读到', e); } catch {} }
    finally { searchIndexState.loading = null; }
  })();
  return false;
}
// 一篇对一个查询的命中明细：{score, fuzzy, hits:[{term, kind, field, variant}]}；不中返回 null。
function matchItem(it, query, chars = {}, aliases = [], opts = {}) {
  const q = normalize(query);
  if (!q) return {score: 1, fuzzy: false, hits: []};
  if (q.startsWith('#')) {
    const wanted = q.split(/[\s#]+/).filter(Boolean);
    // 批次 D · N9：标签 ∪ 原帖话题（正文里显示的是原帖话题；用户改过的 frontmatter tags 可能删掉了其中某个）
    const own = [...(it.tags || []), ...(it.hashtags || [])].map(tag => normalize(tag).replace(/^#/, ''));
    return wanted.some(t => own.includes(t)) ? {score: 10, fuzzy: false, hits: [{term: q, kind: 'exact', field: 'tags', variant: ''}]} : null;
  }
  const fs = searchFields(it);
  let total = 0, fuzzy = false;
  const hits = [];
  for (const term of q.split(/\s+/).filter(Boolean)) {
    let best = 0, hit = null;
    for (const v of termVariants(term, aliases)) for (const [key, text] of Object.entries(fs)) {
      const w = (SEARCH_WEIGHTS[key] || 1) * (v === term ? 1 : .75);
      if (w > best && hasTerm(text, v) && !(key === 'ocr' && isShortLatin(v))) { best = w; hit = {term, kind: v === term ? 'exact' : 'alias', field: key, variant: v}; }
    }
    if (best) { total += best; hits.push(hit); continue; }
    fuzzy = true;
    const bits = termVariants(term, aliases).find(v => isShortLatin(v) && hasTerm(fs.ocr || '', v));
    if (bits) { total += 2; hits.push({term, kind: 'ocrbits', field: 'ocr', variant: bits}); continue; }
    // 纯字母的短词（xin、ai）错一个字母 / 漏字母能撞上一大片英文单词：字母词至少 4 个才认这两种模糊
    const latinShort = /^[a-z0-9]+$/.test(term) && term.length < 4;
    if (!latinShort && fuzzyContains(fs.title, term)) { total += 3; hits.push({term, kind: 'typo', field: 'title'}); continue; }
    if (pinyinMatch(itemSyllables(it), pinyinUnits(term, chars))) { total += 2; hits.push({term, kind: 'pinyin', field: 'pinyin'}); continue; }
    // 漏字/不连续输入仅允许短距离跨越，避免从整篇不同位置拼出结果。
    const hay = Object.values(fs).join(' ');
    let gap = false;
    for (let start = hay.indexOf(term[0]); start >= 0 && term.length >= 2 && !latinShort; start = hay.indexOf(term[0], start + 1)) {
      let p = start;
      for (const c of term) { p = hay.indexOf(c, p); if (p < 0) break; p++; }
      if (p >= 0 && p-start <= term.length*2) { gap = true; break; }
    }
    if (gap) { total += 1; hits.push({term, kind: 'gap', field: ''}); continue; }
    if (opts.subword && opts.subword.has(term)) {
      const sub = subwordHit(fs, subwordParts(term));
      if (sub) { total += sub.score; hits.push({term, kind: 'subword', field: sub.field, variant: sub.variant}); continue; }
    }
    return null;
  }
  return {score: total, fuzzy, hits};
}
function score(it, query, chars = {}, aliases = []) { const m = matchItem(it, query, chars, aliases); return m ? m.score : 0; }
// 排序：精确命中在前（exact），模糊命中单独一组（possible）。组内按 分数 × 星标加成，同分星标在前，再同分保持原顺序（新→旧）。
function rankItems(list, query, chars = {}, aliases = []) {
  if (normalize(query) && !normalize(query).startsWith('#')) ensureSearchIndex(list);
  const exact = [], possible = [];
  list.forEach((it, index) => {
    const m = matchItem(it, query, chars, aliases);
    if (!m || m.score <= 0) return;
    const row = {it, score: m.score, rank: m.score * (it.starred ? STAR_BOOST : 1), match: m, index};
    // 第 10 批：每条带命中类型和命中片段（row.hit，见 hitInfo），用到才算——几百条结果不必每条都切摘录
    let info;
    Object.defineProperty(row, 'hit', {enumerable: true, get() { if (info === undefined) info = hitInfo(it, m); return info; }});
    (m.fuzzy ? possible : exact).push(row);
  });
  // 子词回退（R1）：短查询、原词只中 ≤2 篇时，稀有中文词拆单字再找一遍（只补进「可能相关」）
  const q = normalize(query), terms = q.startsWith('#') ? [] : q.split(/\s+/).filter(Boolean);
  if (terms.length && terms.length <= SUBWORD_MAX_TERMS && exact.length <= SUBWORD_MAX_HITS) {
    const rare = new Set(terms.filter(t => {
      if (!subwordParts(t).length) return false;
      const vs = termVariants(t, aliases);
      const df = list.filter(it => Object.values(searchFields(it)).some(text => vs.some(v => hasTerm(text, v)))).length;
      if (df > SUBWORD_MAX_HITS) return false;
      const units = df ? null : pinyinUnits(t, chars);
      return !(units && list.some(it => pinyinMatch(itemSyllables(it), units)));
    }));
    if (rare.size) {
      const seen = new Set([...exact, ...possible].map(r => r.it));
      list.forEach((it, index) => {
        if (seen.has(it)) return;
        const m = matchItem(it, query, chars, aliases, {subword: rare});
        if (!m || m.score <= 0) return;
        m.fuzzy = true;
        const row = {it, score: m.score, rank: m.score * (it.starred ? STAR_BOOST : 1), match: m, index};
        let info;
        Object.defineProperty(row, 'hit', {enumerable: true, get() { if (info === undefined) info = hitInfo(it, m); return info; }});
        possible.push(row);
      });
    }
  }
  const order = (a, b) => b.rank - a.rank || Number(!!b.it.starred) - Number(!!a.it.starred) || a.index - b.index;
  return {exact: exact.sort(order), possible: possible.sort(order)};
}

// 整串短语库里一处都没有时拆成库里有的词：「悉尼咖啡」→「悉尼 咖啡」、「AI做梦」→「ai 做梦」，和拆开输入找回同一批（不调 AI、不需词典）。
let corpusCache = new WeakMap();
function corpusText(list) {
  let text = corpusCache.get(list);
  if (text == null) { text = list.map(it => Object.values(searchFields(it)).join(' ')).join('\n'); corpusCache.set(list, text); }
  return text;
}
function splitPhrase(term, list) {
  const scripts = term.match(/[a-z0-9]+|[一-鿿]+/g) || [];
  const mixed = scripts.length > 1 && scripts.join('') === term && scripts.every(p => p.length >= 2);
  if (!mixed && !/^[一-鿿]{4,12}$/.test(term)) return term;
  const hay = corpusText(list);
  if (hay.includes(term)) return term;
  // 中英混写（「AI做梦」）先按字母 / 汉字分开，汉字那段再按下面的规则拆
  if (mixed) return scripts.map(p => /^[一-鿿]/.test(p) ? splitPhrase(p, list) : p).join(' ');
  const seen = new Map(), has = s => { if (!seen.has(s)) seen.set(s, hay.includes(s)); return seen.get(s); };
  // 段数最少的拆法；每段至少两个字、并且库里出现过（单字一拆就到处都中，宁可不拆）。
  const best = Array(term.length + 1).fill(null); best[0] = [];
  for (let i = 0; i < term.length; i++) {
    if (!best[i]) continue;
    for (let j = i + 2; j <= Math.min(term.length, i + 8); j++) {
      const part = term.slice(i, j);
      if (has(part) && (!best[j] || best[i].length + 1 < best[j].length)) best[j] = [...best[i], part];
    }
  }
  const got = best[term.length];
  return got && got.length > 1 ? got.join(' ') : term;
}
// 用户按回车时提交的查询：先原样；整串短语库里没有就拆词；还是什么都不中，就按口语整句抽关键词再试。
function resolveQuery(raw, list, chars = {}, aliases = []) {
  raw = String(raw || '').trim().replace(/^\//, '');
  if (!raw || raw.startsWith('#')) return raw;
  ensureSearchIndex(list);
  const split = text => normalize(text).split(/\s+/).filter(Boolean).map(t => splitPhrase(t, list)).join(' ');
  const any = q => list.some(it => matchItem(it, q, chars, aliases));
  const first = split(raw);
  if (any(first)) return first === normalize(raw) ? raw : first;
  const kw = spokenKeywords(raw);
  if (kw && kw !== raw) { const second = split(kw); if (any(second)) return second; }
  return raw;
}
// 卡片上的命中摘录：按查询里第一个有原文命中的词定位，标出来自哪里（正文 / 评论 / 图片文字 / 附件 / 视频转写），并给出要高亮的位置。
const EXCERPT_FIELDS = ['notes', 'body', 'ocr', 'attachments', 'transcript', 'comments', 'summary'];
function hitExcerpt(it, m, width = 120) {
  if (!m || !m.hits.length) return null;
  const raw = Object.assign({summary: it.summary, title: it.title}, it.search_fields || {body: it.search_text});
  const words = [...new Set(m.hits.filter(h => h.variant).flatMap(h => [h.variant, h.term]).filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const h of m.hits) {
    if (!h.variant) continue;
    for (const field of EXCERPT_FIELDS) {
      const original = String(raw[field] || '');
      const lower = original.toLowerCase();
      let pos = termIndex(lower, h.variant), source = original;
      if (pos < 0) { const n = normalize(original); pos = termIndex(n, h.variant); source = n; }
      if (pos < 0) continue;
      const start = Math.max(0, pos - 30);
      let text = source.slice(start, start + width).replace(/\s+/g, ' ').trim();
      if (start > 0) text = '…' + text;
      if (start + width < source.length) text += '…';
      return {field, label: SEARCH_FIELD_LABELS[field], text, marks: markRanges(text, words)};
    }
  }
  return null;
}
// 一条结果的命中类型 + 命中片段（第 10 批，给卡片标题下的浅色小字用）：
// {kind: 'exact'|'alias'|'ocrbits'|'typo'|'pinyin'|'gap', confidence: 'high'|'low', crossLanguage, term, variant,
//  snippet: {field, label, text, marks: [[起, 止]…]} | null}
// kind = 这一篇里最弱的那种命中（错字 > 拼音 > 漏字 > 图片里的零散字母 > 同义词 > 原词）；低置信度 = 前四种，或换了语种的同义词（做梦 → dream）。
// snippet 优先给低置信度那个词的出处：同义词按原文摘一段；错字 / 拼音 / 漏字（原文里没有这个词）给标题。
const HIT_ORDER = ['subword', 'typo', 'pinyin', 'gap', 'ocrbits', 'alias'];
const isLatin = s => /[a-z0-9]/.test(s) && !/[一-鿿]/.test(s);
function crossLanguage(h) { return h.kind === 'alias' && !!h.variant && isLatin(h.term) !== isLatin(h.variant); }
function hitInfo(it, m) {
  if (!m || !m.hits.length) return null;
  const lowHits = m.hits.filter(h => FUZZY_LABELS[h.kind] || crossLanguage(h));
  const kind = HIT_ORDER.find(k => m.hits.some(h => h.kind === k)) || 'exact';
  const focus = lowHits[0] || m.hits[0];
  let snippet = null;
  if (focus.variant) {
    snippet = hitExcerpt(it, {hits: [focus], fuzzy: m.fuzzy});
    if (!snippet && (focus.field === 'title' || focus.field === 'tags')) {
      const text = focus.field === 'title' ? String(it.title || '') : (it.tags || []).join(' ');
      snippet = {field: focus.field, label: SEARCH_FIELD_LABELS[focus.field], text, marks: markRanges(text, [focus.variant])};
    }
  }
  if (!snippet) snippet = {field: 'title', label: SEARCH_FIELD_LABELS.title, text: String(it.title || ''), marks: []};
  return {kind, confidence: lowHits.length ? 'low' : 'high', crossLanguage: m.hits.some(crossLanguage),
          term: focus.term, variant: focus.variant || '', snippet};
}
function markRanges(text, words) {
  const lower = text.toLowerCase(), out = [];
  for (const w of words) {
    if (!w) continue;
    for (let i = termIndex(lower, w); i >= 0; i = termIndex(lower, w, i + w.length)) {
      if (!out.some(([a, b]) => i < b && i + w.length > a)) out.push([i, i + w.length]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}
// 命中来源一句话：「标题、图片文字」/「拼音相近：西尼」，卡片上和摘录放一起。
function hitSummary(m) {
  if (!m || !m.hits.length) return '';
  const exact = [...new Set(m.hits.filter(h => h.variant || h.kind === 'exact').map(h => SEARCH_FIELD_LABELS[h.field]).filter(Boolean))];
  const fuzzy = m.hits.filter(h => FUZZY_LABELS[h.kind]).map(h => `${FUZZY_LABELS[h.kind]}：${h.term}`);
  return [...fuzzy, ...(exact.length ? ['命中' + exact.join('、')] : [])].join(' · ');
}

// 10-03（作者定）：置信度低的命中（同义词 / 换语种 / 扩词 / 拼音相近 / 标题错字 / 漏字 / 语义）在卡片标题下浅色显示检索到的那段；
// 原词命中仍只显示标题（用户的规矩：搜索卡片只留标题）。命中明细来自 matchItem 的 hits[].kind（exact 以外都算低置信度，
// 以后加的 kind 如 semantic 也算）；结果里带了现成片段（match.snippet / hit.snippet）就直接用。
const LOW_LABELS = {...FUZZY_LABELS, alias: '同义词', semantic: '意思相近', translate: '换语种', expand: '扩词'};
// 卡片用的入口：优先用第 10 批 rankItems 结果里的 row.hit（confidence 判得更准：同语种同义词 = 高置信度，不出片段）；
// 没有 row.hit 时退回下面按 hits 自己判的老办法。片段截到 90 字，免得卡片撑太高。
function lowSnippetFor(row) {
  const hit = row && row.hit;
  if (hit && hit.confidence) {
    if (hit.confidence !== 'low' || !hit.snippet) return '';
    const text = String(hit.snippet.text || '').replace(/\s+/g, ' ').trim();
    const cut = text.length > 90 ? text.slice(0, 90) + '…' : text;
    return cut ? (hit.snippet.label ? hit.snippet.label + '：' : '') + cut : '';
  }
  return lowConfidenceSnippet(row && row.it, row && row.match);
}
function lowConfidenceSnippet(it, m) {
  if (!m || !Array.isArray(m.hits) || !m.hits.length) return '';
  const low = m.hits.filter(h => h && h.kind && h.kind !== 'exact');
  if (!low.length) return '';
  const given = m.snippet || low.map(h => h.snippet).find(Boolean);
  if (given) return String(given).replace(/\s+/g, ' ').trim();
  const ex = hitExcerpt(it, {hits: low});
  if (ex) return `${ex.label}：${ex.text}`;
  return low.map(h => {
    const label = LOW_LABELS[h.kind] || '相关';
    if (h.variant && h.variant !== h.term) return `${label}：${h.term} → ${h.variant}`;
    return `${label}：${h.term}`;
  }).join(' · ');
}

// 语音/整句 → 关键词（0926）：去掉口头的「帮我找一下、那个、有没有…的」，剩下的词用空格分开，照常关键词+模糊匹配，不调用 AI。
const SPOKEN_FILLER = /帮我|给我|请你|请|我想要|我想|想要|想看|找一下|找找|搜一下|搜搜|查一下|查查|看一下|看看|一下|那个|这个|那篇|一篇|之前|以前|收藏里的?|收藏的|我收藏|收藏过?|笔记|关于|有关|有没有|有什么|有哪些|是什么|怎么做|怎么样|怎么|如何|什么|哪些|一些|的内容|的帖子|的吗|吗|呢|吧|啊|呀|嘛|了|找|搜/g;
function spokenKeywords(text) {
  const parts = String(text || '').replace(/[，。！？、,.!?；;：:“”"'（）()\s]+/g, ' ').replace(SPOKEN_FILLER, ' ')
    .split(/[\s的]+/).filter(t => t.length >= 2 || /[a-z0-9]/i.test(t));
  return [...new Set(parts)].join(' ');
}

// ── 批次 D · C9 按行瀑布流（作者定：小红书式，每张放进当前最矮的一列）：纯函数，页面和单测都从这里取 ──
// 列数：cols 在 2–6 之间就直接用；否则按列宽 230（窄屏 145）+ 间距 24（窄屏 14）能放几列（和原来 CSS columns 的算法一致）
function lbcColumns(width, {cols = 0, narrow = false} = {}) {
  if (cols >= 2 && cols <= 6) return Math.round(cols);
  const cw = narrow ? 145 : 230, g = narrow ? 14 : 24;
  return Math.max(1, Math.floor((Number(width) + g) / (cw + g)));
}
// 预估卡片高度（只按数据，不读真实高度——同宽度下分配确定，返回目录时滚动恢复看到的还是那几张）：
// 封面按宽高比（没有就 4:3，最高 360）；标题按字宽估行数（中日韩 1、其余 0.55，最多 2 行）；低置信度片段 12px 字最多 2 行
function lbcCardHeight(it, colW, {low = ''} = {}) {
  colW = Math.max(1, Number(colW) || 1);
  // 1031 B 站卡片：16:9 封面 + 固定两行标题，每张一样高（不做瀑布流：等高时按行一张张排）
  // 1101 照 B 站首页：标题上 12 + 两行 44 + 上传时间 6 + 17 + 卡间 24（CSS 见 catalog-view.js「1101 B 站卡片」）
  if (it && it.source === 'bilibili') return colW * 9 / 16 + 12 + 44 + 6 + 17 + 24 + (low ? 4 + 2 * 18.6 : 0);
  const ratio = it && it.cover_w > 0 && it.cover_h > 0 ? it.cover_h / it.cover_w : 4 / 3;
  const cover = it && it.cover ? Math.min(360, colW * ratio) : colW * 0.75;
  const units = s => [...String(s || '')].reduce((n, ch) => n + (/[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1 : 0.55), 0);
  const lines = (s, px) => Math.min(2, Math.max(1, Math.ceil(units(s) / Math.max(4, Math.floor(colW / px)))));
  const title = lines((it && it.title) || '未命名', 14);
  const snip = low ? lines(low, 12) : 0;
  return cover + 12 + title * 22.4 + 8 + 17 + (snip ? 4 + snip * 18.6 : 0) + 26;
}
// 每张放进当前最矮的一列；只有比最左的候选矮 0.5px 以上才换列（平局取最左，结果确定）
function lbcAssign(heights, n) {
  n = Math.max(1, n | 0);
  const cols = Array.from({length: n}, () => []), sums = new Array(n).fill(0);
  heights.forEach((h, i) => {
    let best = 0;
    for (let c = 1; c < n; c++) if (sums[c] < sums[best] - 0.5) best = c;
    cols[best].push(i); sums[best] += Number(h) || 0;
  });
  return {cols, heights: sums};
}
// 批次 D · C5 首次搜索预热：空闲时分片算好每篇的 searchFields（9MB 文本的 normalize），最后算一次 corpusText；
// 第一下打字不再现算。返回 {cancel()}；signal.aborted 也会停。
function warmSearch(list, {chunk = 40, signal = null, idle = null} = {}) {
  const ric = idle || (typeof requestIdleCallback === 'function' ? (f => requestIdleCallback(f, {timeout: 500})) : (f => setTimeout(f, 50)));
  let i = 0, stopped = false;
  const step = () => {
    if (stopped || (signal && signal.aborted)) return;
    const end = Math.min(list.length, i + chunk);
    for (; i < end; i++) { try { searchFields(list[i]); } catch {} }
    if (i < list.length) ric(step);
    else { try { corpusText(list); } catch {} }
  };
  ric(step);
  return {cancel() { stopped = true; }, get done() { return i >= list.length; }};
}
