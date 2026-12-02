// lb-page-lib.js — 收藏页面共用的前导（CONVENTIONS §5）。catalog.py 把它内联在目录页 / 星标页 / 问收藏页的
// dataviewjs 最前面，也拼在 _archive/annotate-view.js（每篇笔记的批注块）最前面；页面脚本只调：
//   const LB = lbPageLib(dv, app, role);          // role: catalog | starred | chat | annotate
//   if (await LB.reuseDom()) return;              // 数据版本没变、上一次的 DOM 还在 → 挂回去，结束（§5.1）
// 背景：Dataview 每 2.5 秒（库里任何一篇 md 变了）就把整块清空重跑。以前每次都重读 5MB 的 catalog-data、
// 重建全部卡片，搜索词、滚动、多选、正在打的字都会丢。现在：
//   - 版本 = catalog-data.json（批注块是 notes.json）的 mtime:size；同一个 Dataview 容器里旧 DOM 原样挂回；
//     版本变了也不重建整页，交给页面的 update() 做增量（卡片按 id 复用）；
//   - 解析好的 catalog-data 缓存在插件对象 catalogCache 上（§5.2），三张页共用，插件没加载时退回每次读；
//   - 页面状态（搜索词、筛选、滚动、多选、草稿）存 sessionStorage['lb:<role>']（§5.3），打开一篇再返回时恢复；
//   - 计时：console.debug('[lb] <页> <阶段> <ms>')（§5.8），最近一次也挂在 window.__lbPerf[role] 上方便验收时读。
// 批次 D 地基（CONVENTIONS §5 / §1.7）：页面挂在 dv.container 后面的兄弟节点 host 上（mountHost）、样式挂 head（style + lb-shared）、
// 提示 / 确认 / 菜单 / 忙碌态 / 手机只读 / 跳页 / 焦点兜底的共用助手。本文件合入后冻结，新共享接口走主审的地基补丁。
// 共用样式（lbPageLib 初始化时注入 head 的 #lb-shared）：开头的 lb-tokens 块是样式集（link_brain/assets/lb-tokens.css 的逐字副本，
// python tools/sync_tokens.py 拷；插件 styles.css 顶部同一块；tests/test_tokens_1027.py、test_css_vars_x13.cjs 锁住），后面是共用规则。
// 橙色只给状态字和细条；说明文字保持正文色，前面加「⚠」。
const LB_SHARED_CSS = `
/* lb-tokens:begin — LWA 样式集（1027）。唯一源：link_brain/assets/lb-tokens.css；改这里，再跑 python tools/sync_tokens.py
   拷进 lb-page-lib.js 的 LB_SHARED_CSS（页面，手机上也有）、插件 styles.css（设置页）、link-brain.css / note.css（笔记页）。
   tests/test_tokens_1027.py 锁住四份逐字相同。规则：新界面只用这里的名字（CONVENTIONS「样式集」），不再手写字体栈 / 字号 / 灰。
   黑白为主：颜色全映射到 Obsidian 主题变量，深浅色都跟着走；橙 / 红只给状态。
   用户能改的五个（目录「Aa 样式」，存插件设置 catalogLayout.theme）：标题字体 / 正文字体 / 数字字体 / 字号倍数 / 卡片间距，
   由 LB.applyTheme / plugin.applyTheme 写成页面根上的行内变量，只在 body 上给默认值。 */
body{--lb-warn:var(--text-warning,var(--color-orange));--lb-warn-bg:var(--background-secondary);--lb-warn-border:var(--background-modifier-border);--lb-danger:var(--text-error);--lb-danger-bg:var(--background-secondary);--lb-ok:var(--text-success,var(--color-green));--lb-star:var(--color-yellow,#d9a21b);}
@supports (color: color-mix(in srgb, red, blue)){body{--lb-warn-bg:color-mix(in srgb,var(--lb-warn) 14%,var(--background-primary));--lb-warn-border:color-mix(in srgb,var(--lb-warn) 35%,var(--background-modifier-border));--lb-danger-bg:color-mix(in srgb,var(--text-error) 12%,var(--background-primary));}}
body{--lb-font-title-base:"LB Cinzel","Cinzel","Trajan Pro","Times New Roman",serif;--lb-font-serif:"Noto Serif SC","Source Han Serif SC","Source Han Serif CN","Songti SC","STSong","SimSun",serif;--lb-font-num-base:"LB Cormorant","Cormorant Garamond",Georgia,"Noto Serif SC","Songti SC","SimSun",serif;--lb-font-body-base:"Noto Sans SC","Segoe UI","Microsoft YaHei UI",sans-serif;--lb-font-title:var(--lb-font-title-base);--lb-font-num:var(--lb-font-num-base);--lb-font-body:var(--lb-font-body-base);--lb-scale:1;--lb-gap:24px;--lb-space-1:4px;--lb-space-2:8px;--lb-space-3:12px;--lb-space-4:16px;--lb-space-5:24px;--lb-space-6:32px;--lb-radius:8px;--lb-radius-pill:999px;--lb-ctl-h:34px;--lb-num-feat:lining-nums tabular-nums;}
body,.lb-page-host,.lb-scope{--lb-ink:var(--text-normal);--lb-muted:var(--text-muted);--lb-faint:var(--text-faint);--lb-line:var(--background-modifier-border);--lb-surface:var(--background-primary);--lb-soft:var(--background-secondary);--lb-accent:var(--text-normal);--lb-fs-display:calc(clamp(30px,6.5cqi,96px) * var(--lb-scale,1));--lb-fs-h1:calc(18px * var(--lb-scale,1));--lb-fs-h2:calc(16px * var(--lb-scale,1));--lb-fs-body:calc(13.5px * var(--lb-scale,1));--lb-fs-small:calc(12px * var(--lb-scale,1));--lb-fs-micro:calc(11px * var(--lb-scale,1));--lb-fs-num-lg:calc(34px * var(--lb-scale,1));--lb-fs-num:calc(15px * var(--lb-scale,1));}
.lb-btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--lb-space-2);height:var(--lb-ctl-h);padding:0 var(--lb-space-4);border:1px solid var(--lb-line);border-radius:var(--lb-radius);background:var(--lb-surface);color:var(--lb-ink);box-shadow:none;font:500 var(--lb-fs-body)/1 var(--lb-font-body);white-space:nowrap;cursor:pointer;transition:background-color .15s,color .15s,border-color .15s;}
.lb-btn:hover{border-color:var(--lb-ink);}
.lb-btn:disabled,.lb-btn[aria-disabled="true"]{opacity:.45;cursor:default;}
.lb-btn.is-primary{background:var(--lb-accent);border-color:var(--lb-accent);color:var(--lb-surface);}
.lb-btn-pill{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:var(--lb-ctl-h);padding:0 14px;border:1px solid var(--lb-ink);border-radius:var(--lb-radius-pill);background:var(--lb-surface);color:var(--lb-ink);box-shadow:none;font:500 var(--lb-fs-body)/1 var(--lb-font-body);white-space:nowrap;cursor:pointer;transition:background-color .2s,color .2s;}
.lb-btn-pill:hover,.lb-btn-pill.is-on{background:var(--lb-ink);color:var(--lb-surface);}
.lb-input{height:var(--lb-ctl-h);box-sizing:border-box;padding:0 var(--lb-space-3);border:1px solid var(--lb-line);border-radius:var(--lb-radius);background:var(--lb-surface);color:var(--lb-ink);box-shadow:none;font:var(--lb-fs-body)/1.4 var(--lb-font-body);}
.lb-input:focus{outline:none;border-color:var(--lb-ink);box-shadow:none;}
.lb-input::placeholder{color:var(--lb-faint);}
.lb-label{font:500 var(--lb-fs-small)/1.4 var(--lb-font-body);color:var(--lb-muted);}
.lb-num:not(input){font-family:var(--lb-font-num);font-style:italic;font-variant-numeric:var(--lb-num-feat);}
.lb-kicker{font:700 var(--lb-fs-micro)/1 var(--lb-font-title);letter-spacing:.26em;text-transform:uppercase;color:var(--lb-muted);}
/* lb-tokens:end */
.lb-page-nav{display:flex;grid-column:2;grid-row:1;gap:2px;padding:4px;background:var(--lb-soft);border-radius:12px;justify-self:center;white-space:nowrap;}
.lb-page-nav button{font:inherit;font-size:13px;border:0!important;box-shadow:none!important;background:transparent!important;color:var(--lb-muted);border-radius:9px;padding:9px 16px;height:auto;cursor:pointer;}
.lb-page-nav button.is-current{background:var(--lb-surface)!important;color:var(--lb-ink);box-shadow:0 1px 4px #0000000c!important;font-weight:500;}
.lb-manage{font-size:24px!important;font-weight:500;background:transparent!important;border:0!important;box-shadow:none!important;color:var(--lb-muted);padding:0!important;width:40px;height:40px;border-radius:10px;cursor:pointer;font-family:Arial,sans-serif!important;line-height:1!important;display:grid;place-items:center;}
.lb-manage:hover{background:var(--lb-soft)!important;color:var(--lb-ink);}
.lb-page-host button:focus-visible,.lbc-wrap button:focus-visible,.lbchat button:focus-visible{outline:2px solid var(--interactive-accent)!important;outline-offset:3px;}
.lb-visually-hidden{position:absolute!important;width:1px;height:1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}
.lb-mobile-note{font-size:var(--lb-fs-small);line-height:1.5;color:var(--lb-muted);margin:0 0 10px;}
.is-busy{cursor:progress;}
.lb-busy-veil{position:absolute;inset:0;z-index:3;display:grid;place-items:center;border-radius:inherit;background:var(--lb-surface);opacity:.85;color:var(--lb-muted);font-size:var(--lb-fs-small);cursor:progress;}
`;
/* lb-theme:begin — 用户的「Aa 样式」（插件设置 catalogLayout.theme = {titleFont, bodyFont, numberFont, scale, gap}）→ 行内 CSS 变量。
   唯一源在 link_brain/assets/lb-page-lib.js，插件 lb-theme.js 是逐字副本（python tools/sync_tokens.py 拷，tests/test_tokens_1027.py 锁）。
   lbThemeVars(theme) → {变量名: 值 | null}，null = 用默认（removeProperty）；lbApplyTheme(el, theme) 写到 el 的行内样式上，返回同一个对象。
   字体：用户给的名字（可逗号分隔几个）放在前面，后面接默认栈（--lb-font-*-base），没装的字照样退回默认；去掉引号 / 分号 / 括号等。
   字号倍数 scale 限 0.5–2；卡片间距 gap 是像素数（或 's' / 'm' / 'l' = 24px 的 0.7 / 1 / 1.35 倍），限 0–96。
   el 不是 body / html 时加 .lb-scope 类：字号 / 颜色变量在那一层按新倍数重算（CSS 变量里的 var() 在定义它的那层就算死了）。 */
const LB_THEME_GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|math|emoji)$/i;
const LB_GAP_STEPS = { s: 0.7, m: 1, l: 1.35 };
function lbThemeFont(v, base) {
  const parts = String(v == null ? '' : v).split(',').map(s => s.replace(/["'`\\;:{}()<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 64)).filter(Boolean).slice(0, 6);
  if (!parts.length) return null;
  return parts.map(p => (LB_THEME_GENERIC.test(p) ? p.toLowerCase() : '"' + p + '"')).join(',') + ',var(' + base + ')';
}
function lbThemeNum(v, lo, hi) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v.trim().replace(/px$/i, '')) : NaN);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null;
}
function lbThemeVars(theme) {
  const t = theme && typeof theme === 'object' ? theme : {};
  const scale = lbThemeNum(t.scale, 0.5, 2);
  const gap = typeof t.gap === 'string' && LB_GAP_STEPS[t.gap] ? Math.round(24 * LB_GAP_STEPS[t.gap]) : lbThemeNum(t.gap, 0, 96);
  return {
    '--lb-font-title': lbThemeFont(t.titleFont, '--lb-font-title-base'),
    '--lb-font-body': lbThemeFont(t.bodyFont, '--lb-font-body-base'),
    '--lb-font-num': lbThemeFont(t.numberFont, '--lb-font-num-base'),
    '--lb-scale': scale == null ? null : String(Math.round(scale * 1000) / 1000),
    '--lb-gap': gap == null ? null : Math.round(gap) + 'px',
  };
}
function lbApplyTheme(el, theme) {
  const vars = lbThemeVars(theme);
  if (!el || !el.style || typeof el.style.setProperty !== 'function') return vars;
  for (const k of Object.keys(vars)) {
    if (vars[k] == null) el.style.removeProperty(k); else el.style.setProperty(k, vars[k]);
  }
  const tag = String(el.tagName || '').toUpperCase();
  if (tag !== 'BODY' && tag !== 'HTML' && el.classList) el.classList.add('lb-scope');
  return vars;
}
/* lb-theme:end */
// 页面样式的 id（CONVENTIONS §5.11）：lb-shared 必须排在它们前面（页面窄屏覆盖共用规则靠「后写的赢」）
const LB_PAGE_STYLE_IDS = ['lbc-style', 'lbchat-style', 'lb-trash-style', 'lba-annot-style', 'lb-wiki-style'];
function lbPageLib(dv, app, role) {
  // 1019 跨视图复用（park）：切走时页面整块摘下暂存在 G.__lbPark[role]，回来挂到新视图的容器后面；
  // 所以 dv / container 可换（rebind），所有「卸载时做」一律走 onUnload，由这里决定是暂存还是真拆。
  const G = typeof globalThis !== 'undefined' ? globalThis : {};
  // 计时 / 帧先用词法名字（Dataview 里就是全局；单测经 dataviewBlock({params}) 注入 tests/_clock.cjs 的假时钟），没有再退回 globalThis
  const perfObj = (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') ? performance
    : (G.performance && typeof G.performance.now === 'function' ? G.performance : null);
  const clock = () => (perfObj ? perfObj.now() : Date.now());
  const raf = (typeof requestAnimationFrame === 'function' && requestAnimationFrame)
    || (typeof G.requestAnimationFrame === 'function' && (f => G.requestAnimationFrame(f))) || (f => setTimeout(f, 16));
  const started = clock();
  let last = started;
  let container = dv && dv.container;
  // Dataview 页里 document / window / Notice 都是全局（脚本在主窗口里 eval）；页面开在弹出窗口里时容器在弹出窗口的 document 里——
  // 建元素、挂样式、兜底确认框都按容器所在的 document / window 来（node 单测 tests/_fakedom.cjs 把它们当参数传进来）
  const gdoc = (typeof document !== 'undefined' && document) || G.document || null;
  const cdoc = container && container.ownerDocument;
  const doc = (cdoc && typeof cdoc.createElement === 'function') ? cdoc : gdoc;
  const win = (doc && doc.defaultView) || (typeof window !== 'undefined' && window) || G.window || null;
  const NoticeCls = (typeof Notice === 'function' && Notice) || (typeof G.Notice === 'function' && G.Notice) || null;
  const perf = (G.__lbPerf = G.__lbPerf || {});
  const marks = [];
  perf[role] = { at: Date.now(), marks };
  if (!G.__lbPerfHook) {
    G.__lbPerfHook = true;
    try { app?.workspace?.on?.('active-leaf-change', () => { G.__lbLeafAt = clock(); }); } catch {}
    try {
      G.__lbLongTasks = [];
      const po = new G.PerformanceObserver(list => { for (const e of list.getEntries()) { G.__lbLongTasks.push({ start: e.startTime, dur: e.duration }); if (G.__lbLongTasks.length > 200) G.__lbLongTasks.shift(); } });
      po.observe({ type: 'longtask', buffered: false });
    } catch {}
  }
  // 计时：每一段记「距上一个点」的毫秒数；total 记从开跑到现在
  function t(label) {
    const now = clock();
    const ms = Math.round(now - (label === 'total' ? started : last));
    if (label !== 'total') last = now;
    marks.push([label, ms]);
    try { console.debug(`[lb] ${role} ${label} ${ms}ms`); } catch {}
    if (label === 'total') perfLog();
    return ms;
  }
  // 1019 切页卡顿实测：每次画完（total）1.5 秒后往 _archive/perf-log.jsonl 追加一行——
  // 从切页（active-leaf-change）到脚本开跑、各段、总计，外加这段时间里的长任务（>50ms 卡住主线程，含 Obsidian 自己渲染）
  function perfLog() {
    try {
      const leafAt = G.__lbLeafAt || 0;
      setTimeout(() => {
        try {
          const now = clock();
          const lt = (G.__lbLongTasks || []).filter(x => x.start >= (leafAt || started) - 50 && x.start <= now);
          const line = JSON.stringify({ at: new Date().toISOString(), role, leaf_to_start: leafAt ? Math.round(started - leafAt) : null,
            marks, long_tasks: lt.length, long_ms: Math.round(lt.reduce((a, x) => a + x.dur, 0)), long_max: Math.round(Math.max(0, ...lt.map(x => x.dur))) });
          const ad = app?.vault?.adapter, f = arcPath('perf-log.jsonl');
          const NL = String.fromCharCode(10); if (ad?.append) ad.append(f, line + NL).catch?.(() => ad.write?.(f, line + NL));
        } catch {}
      }, 1500);
    } catch {}
  }
  // 绝对时刻（距开跑）：给「封面出来了」这种异步终点用
  function mark(label) {
    const ms = Math.round(clock() - started);
    marks.push([label + '@', ms]);
    try { console.debug(`[lb] ${role} ${label} @${ms}ms`); } catch {}
    return ms;
  }

  const PID = 'link-brain-actions';
  // 手机（X3）：页面只读；需要插件的按钮点了只说这一句
  const mobile = !!(app && app.isMobile);
  // 1102：同一个插件手机上也装（只负责显示 lb-page 页面），但手机上它没有导入 / 同步 / 问 AI 这些本事——
  // 所以手机上 provider() 一律当「没有插件」（null），页面走的还是原来那条手机只读路（按钮不画，或 LB.need / LB.ensure 说 MOBILE_ONLY_TEXT）
  const provider = () => (mobile ? null : app?.plugins?.plugins?.[PID]);

  // 1202：页面脚本唯一的归档根与布局函数（优先取 page-host / page-bootstrap 经 adapter.exists 算好的 dv.__lb*，
  // 其次取桌面插件的 archiveDir；单测假环境退回同步探测）。所有页面脚本经 LB.arc / LB.arcPath 取归档路径。
  const _ARC_VIS = '_archive', _ARC_HID = '._archive', _TRASH_VIS = '_trash', _TRASH_HID = '._trash';
  const _rawPlugin = () => app?.plugins?.plugins?.[PID] || null;
  const _loc = (() => {
    const p = _rawPlugin();
    const hasDvRoot = dv && typeof dv.__lbRoot === 'string';
    const archiveDir = (dv && dv.__lbArchiveDir) || (p && p.archiveDir) || _ARC_VIS;
    const trashDir = (dv && dv.__lbTrashDir) || (p && p.trashDir) || (archiveDir === _ARC_HID ? _TRASH_HID : _TRASH_VIS);
    const layout = (dv && dv.__lbLayout) || (p && p.archiveLayout) || (archiveDir === _ARC_HID ? 'hidden' : 'visible');
    if (hasDvRoot) return { root: dv.__lbRoot, archiveDir, trashDir, layout };
    if (p && typeof p.lbRoot === 'string') return { root: p.lbRoot, archiveDir, trashDir, layout };
    try {
      let d = (dv.current && dv.current()?.file?.folder) || '';
      while (d && !app.vault.getAbstractFileByPath(d + '/' + archiveDir) && !app.vault.getAbstractFileByPath(d + '/' + _ARC_VIS)) {
        d = d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : '';
      }
      return { root: d, archiveDir, trashDir, layout };
    } catch { return { root: '', archiveDir, trashDir, layout }; }
  })();
  const root = _loc.root, archiveDir = _loc.archiveDir, trashDir = _loc.trashDir, layout = _loc.layout;
  const path = p => (p && root ? `${root}/${p}` : p);
  const arc = sub => {
    const s = String(sub || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!s) return archiveDir;
    const i = s.indexOf('/'), head = i < 0 ? s : s.slice(0, i);
    if (head === _ARC_VIS || head === _ARC_HID) { const tail = i < 0 ? '' : s.slice(i + 1); return tail ? `${archiveDir}/${tail}` : archiveDir; }
    return `${archiveDir}/${s}`;
  };
  const arcPath = sub => path(arc(sub));
  const rebaseArchivePath = rel => {
    const s = String(rel || '').replace(/\\/g, '/');
    if (!s) return s;
    const i = s.indexOf('/'), head = i < 0 ? s : s.slice(0, i), tail = i < 0 ? '' : s.slice(i);
    if (head === _ARC_VIS || head === _ARC_HID) return archiveDir + tail;
    if (head === _TRASH_VIS || head === _TRASH_HID) return trashDir + tail;
    return s;
  };
  const isArchivePath = rel => {
    const head = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').split('/', 1)[0];
    return head === _ARC_VIS || head === _ARC_HID || head === _TRASH_VIS || head === _TRASH_HID;
  };
  const MOBILE_ONLY_TEXT = '手机上只能看：导入、同步、问 AI、收藏要在电脑上用';
  // 插件方法不在（刚部署了新 main.js、旧实例还在内存里）就重载一次插件；正在跑同步 / 导入时不重载，免得打断它
  // 手机上直接说只读（不去 enablePlugin）；插件忙时用插件统一的占用句（busyText）
  async function ensure(method) {
    if (mobile) throw new Error(MOBILE_ONLY_TEXT);
    let p = provider();
    if (typeof p?.[method] === 'function') return p;
    if (p && (p.running || p.importing)) {
      let msg = '';
      try { if (typeof p.busyText === 'function') msg = p.busyText(); } catch {}
      throw new Error(msg || `插件正在跑「${p.running || '导入'}」，等它完成再点`);
    }
    if (!app.plugins?.enablePlugin) throw new Error('请在第三方插件中启用 Link Brain Actions');
    if (p) await app.plugins.disablePlugin(PID);
    await app.plugins.enablePlugin(PID);
    p = provider();
    if (typeof p?.[method] !== 'function') throw new Error('插件未加载，请在第三方插件中启用 Link Brain Actions');
    return p;
  }

  // ── 页面状态（§5.3）：只存可 JSON 化的小对象；sessionStorage 不可用（单测 / 隐私模式）就放内存 ──
  const KEY = 'lb:' + role;
  const mem = (G.__lbState = G.__lbState || {});
  const store = (() => {
    try { const s = G.sessionStorage; if (!s) return null; s.setItem('lb:__probe', '1'); s.removeItem('lb:__probe'); return s; }
    catch { return null; }
  })();
  const mkState = key => {
    const s = {
      load() {
        try { const raw = store ? store.getItem(key) : mem[key]; const v = raw ? JSON.parse(raw) : null; return v && typeof v === 'object' ? v : {}; }
        catch { return {}; }
      },
      save(obj) {
        try {
          const raw = JSON.stringify({ ...obj, ts: Date.now() });
          if (raw.length > 200000) return false;   // 防呆：别把 items 之类的大东西塞进来
          if (store) store.setItem(key, raw); else mem[key] = raw;
          return true;
        } catch { return false; }
      },
      patch(obj) { return s.save({ ...s.load(), ...obj }); },
    };
    return s;
  };
  const state = mkState(KEY);
  // 焦点记录单放一个键（'lb:<role>:focus'）：页面 state.save({...}) 整体覆盖页面状态时不会把它冲掉
  const focusState = mkState(KEY + ':focus');

  // ── 数据版本（§5.1）+ 解析缓存（§5.2） ──
  const DATA = arc('catalog-data.json');
  const fmt = st => (st && st.mtime ? `${st.mtime}:${st.size}` : null);
  const verCache = (app?.vault && (app.vault.__lbVerCache = app.vault.__lbVerCache || {})) || {};
  // 版本看哪个文件：默认 catalog-data（仓根相对）；批注块传 {abs: notePath}（已经是库内完整路径）
  const where = rel => (rel && typeof rel === 'object' ? rel.abs : path(rebaseArchivePath(rel)));
  const isDotHiddenPath = full => String(full || '').split('/').some(s => s === _ARC_HID || s === _TRASH_HID);
  // 同步版：可见布局取 Obsidian 文件索引 stat；隐藏布局点号目录（getAbstractFileByPath 恒为 null）退回上次 adapter.stat 读到的磁盘版本，
  // 绝不把 null 当「内容没变」（GPT §3.1）
  function versionSync(rel = DATA) {
    const full = where(rel);
    try {
      const v = fmt(app.vault.getAbstractFileByPath(full)?.stat);
      if (v) { verCache[full] = v; return v; }
    } catch {}
    return isDotHiddenPath(full) ? (verCache[full] || null) : null;
  }
  // 磁盘版：以 adapter.stat 为准（索引里的 stat 可能晚一拍，点号目录更不在索引里）；磁盘不存在时清缓存返回 null
  async function version(rel = DATA) {
    const full = where(rel);
    if (typeof app?.vault?.adapter?.stat === 'function') {
      try {
        const st = await app.vault.adapter.stat(full);
        if (!st) { delete verCache[full]; return null; }
        const v = fmt(st);
        if (v) { verCache[full] = v; return v; }
      } catch {}
    }
    return versionSync(rel);
  }
  const data = {
    version,
    versionSync,
    async load({ force = false } = {}) {
      const p = provider();
      const v = await version();
      const c = p && p.catalogCache;
      if (!force && c && v && c.version === v && c.root === root && c.data) { t('read(cache)'); return c.data; }
      const raw = await app.vault.adapter.read(path(DATA));
      t('read');
      const parsed = JSON.parse(raw);
      t('parse');
      if (p && v) p.catalogCache = { version: v, root, data: parsed };
      return parsed;
    },
    // 页面刚自己写过数据（点星后 catalog.patch_items 改了 catalog-data）：内存里那份就是磁盘上的新内容 →
    // 把插件缓存的版本和本页登记的版本都推进到 v，下次 Dataview 重跑不再整读（CM3）。dataObj 必须就是缓存里那份对象。
    // written（可选，强烈建议）：写者报回的「写完那一刻」的 stat {mtime, size}（或 'mtime:size'）。给了就核：v 和它对不上
    // （写者放锁之后、页面 stat 之前别人——比如夜跑的 catalog.build——又写过）→ 不 adopt，返回 false，走正常 update。
    // 只推进「版本看 catalog-data」的那一页（批注块的版本看 notes.json，不碰）。
    adopt(v, dataObj, written = null) {
      const c = provider()?.catalogCache;
      if (!v || !c || c.root !== root || !dataObj || c.data !== dataObj) return false;
      if (written != null && !sameStat(v, written)) return false;
      c.version = v;
      const view = container && container.__lbView;
      if (view && view.role === role && view.versionOf === DATA) view.version = v;
      return true;
    },
  };
  // 'mtime:size' 和写者报的 stat 是否同一次写：size 相等、mtime 差 ≤1ms（Obsidian 的 stat 是 Math.round(mtimeMs)，Python 侧四舍五入方式不同）
  function sameStat(v, w) {
    const parse = x => (typeof x === 'string' ? (([m, s]) => ({ mtime: Number(m), size: Number(s) }))(x.split(':')) : { mtime: Number(x && x.mtime), size: Number(x && x.size) });
    const a = parse(v), b = parse(w);
    return Number.isFinite(a.mtime) && Number.isFinite(b.mtime) && a.size === b.size && Math.abs(a.mtime - b.mtime) <= 1;
  }
  // 目录数据的生成时刻（catalog.build 每次重写；patch_items 不改它）：目录页和问收藏页的「更新 …」都显示它（F4）
  const dataUpdatedAt = d => (d && typeof d === 'object' && d.built_at ? String(d.built_at) : null);
  // 1025 开源前 P0：catalog-data 的格式版本（后端 catalog.CATALOG_SCHEMA 写进 data.schema）。对不上就给页面一句能照做的话，
  // 不猜着画：没有 schema = 旧版程序生成的数据；比页面新 = 插件 / 页面旧了；比页面旧 = 目录数据旧了。对得上返回 null。
  const CATALOG_SCHEMA = 1;
  function schemaIssue(d) {
    if (!d || typeof d !== 'object') return null;
    const v = Number(d.schema);
    if (!Number.isFinite(v)) return '目录数据是旧版程序生成的：请刷新目录（右上「…」→ 刷新目录）';
    if (v > CATALOG_SCHEMA) return `目录数据（格式 ${v}）比这个页面（格式 ${CATALOG_SCHEMA}）新：请更新插件后再刷新目录`;
    if (v < CATALOG_SCHEMA) return `目录数据（格式 ${v}）比这个页面（格式 ${CATALOG_SCHEMA}）旧：请刷新目录`;
    return null;
  }
  // 格式号确实对不上（带 schema 且 ≠ 本页的）：字段形状可能变了，页面不许接着按老样子读 items（1025 Codex 审：
  // 只挂提示不停手，items 换个形状会在提示画出来之前先抛错）。没有 schema 字段的老数据形状和格式 1 一样，只提示不拦。
  function schemaBlocks(d) { const v = Number(d?.schema); return Number.isFinite(v) && v !== CATALOG_SCHEMA; }

  // ── 页面挂载点（§5.9，C4）：页面 DOM 挂在 dv.container 后面的兄弟节点 host 上 ──
  // Dataview 重跑只清 container.innerHTML（0.5.68：main.js:19056），碰不到它的兄弟，输入框不失焦、输入法不断。
  // 卸载（Obsidian 重画这一段 / 关页）时 component.register 摘掉 host。批注块不用它（它要挪到左栏图片下面）。
  let hostEl = null;
  const unloadFns = [];
  let parkOpt = false;
  function hookUnload() {
    try {
      dv.component?.register?.(() => {
        const view = container && container.__lbView;
        const host = view && view.host;
        if (parkOpt && view && host) {
          // 暂存：摘下不拆（监听、定时器都留着；全局快捷键靠 activeLeafHas 自己判看不看得见）
          const prev = G.__lbPark && G.__lbPark[role];
          if (prev && prev.view !== view) { try { prev.drop(); } catch {} }
          (G.__lbPark = G.__lbPark || {})[role] = { view, doc, drop: runUnload, at: Date.now() };
          try { host.remove(); } catch {}
          return;
        }
        runUnload();
      });
    } catch {}
  }
  function runUnload() { for (const f of unloadFns.splice(0)) { try { f(); } catch {} } }
  function onUnload(fn) { unloadFns.push(fn); }
  hookUnload();
  // 挂回新视图：换成新视图的 dv / container，重挂卸载钩子和滚动监听
  const scrollFns = [];
  function rebind(newDv) {
    dv = newDv; container = newDv && newDv.container;
    hookUnload();
    for (const fn of scrollFns) bindScroll(fn);
  }
  function mountHost(cls = '') {
    if (hostEl) return hostEl;   // 同一次运行里再调：还是这一个（不把刚建好、已经画了内容的 host 当残留删掉）
    if (!container || typeof container.after !== 'function' || !doc) return container;
    for (let n = container.nextElementSibling ?? container.nextSibling; n;) {
      const next = n.nextElementSibling ?? n.nextSibling;
      if (n.classList?.contains('lb-page-host') && (n.dataset?.lbRole ?? n.getAttribute?.('data-lb-role')) === role) n.remove();   // 上一个渲染器没卸干净的残留
      else break;
      n = next;
    }
    const host = doc.createElement('div');
    host.className = 'lb-page-host' + (cls ? ' ' + cls : '');
    host.dataset.lbRole = role;
    container.after(host);
    onUnload(() => host.remove());
    hostEl = host;
    return host;
  }

  // ── 旧 DOM 复用（§5.1） ──
  // keep(el, {version, versionOf, update, onReuse})：页面建好后登记；update(newVersion) 由页面做增量更新
  // 用了 mountHost 的页面会连 host 一起登记，重跑时把 host 挂回 container 后面、el 挂回 host（el 就是 host 本身也行）
  function keep(el, opts = {}) {
    if (!container) return;
    parkOpt = !!opts.park;
    container.__lbView = { role, el, host: opts.host || hostEl, version: opts.version ?? null, versionOf: opts.versionOf || DATA, update: opts.update, onReuse: opts.onReuse, onAdopt: opts.onAdopt,
      updating: null, lastError: null, rebind, codeVer: dv && dv.__lbCodeVer || '', drop: runUnload };
  }
  // 页面自己刚写过版本文件（批注保存）：把登记的版本跟上，免得下次重跑当成「别处改了」再读一遍
  async function rekeep() {
    const view = container && container.__lbView;
    if (view && view.role === role) view.version = await version(view.versionOf);
  }
  // 同一个标签页里藏着的编辑视图（实时预览）也会把 dataviewjs 跑一遍——阅读模式下它看不见，白读一遍数据、白建一遍卡片。
  // 看不见就先不画，等它真的露出来（切到编辑模式）再让 Dataview 重画这一块。
  async function deferIfHidden() {
    if (!container || typeof container.closest !== 'function') return false;
    if (!container.isConnected) await new Promise(r => raf(r));
    const editor = container.closest('.markdown-source-view');
    if (!editor || typeof container.isShown !== 'function' || container.isShown()) return false;
    if (typeof G.ResizeObserver !== 'function' || typeof dv.component?.render !== 'function') return false;
    const ro = new G.ResizeObserver(() => { if (container.isShown()) { ro.disconnect(); dv.component.render(); } });
    ro.observe(editor);
    try { dv.component.register?.(() => ro.disconnect()); } catch {}   // 只属于这一次运行（没画），不进 onUnload
    t('deferred(hidden editor)');
    return true;
  }
  // 返回 true = 这一次不用再画了（旧 DOM 已挂回 / 增量更新完 / 在看不见的编辑视图里先不画）
  // 版本语义（批次 D，F4）：update 成功才推进 view.version；失败记 view.lastError、保留旧版本，下次重跑重试；
  // view.updating 是进行中锁——两次重跑叠在一起时只做一次 update；update 做完再核一次磁盘版本，期间又变了（撞锁的那次重跑带来的新版本）
  // 就接着再做一轮（最多 3 轮），不把新版本丢给「下一次 Dataview 重跑」（catalog-data 变了本身不触发重跑）。
  // 锁 30 秒兜底：update 卡死（永不 resolve）时，之后的重跑照样能更新。
  const UPDATE_LOCK_MS = 30000;
  // 1020：页面脚本换了版本（部署后）→ 旧页面是旧代码画的，不复用：拆掉（卸载钩子摘 host、监听、定时器），让新代码重画
  const codeVer = dv && dv.__lbCodeVer || '';
  function staleCode(v) { return !!(codeVer && v && v.codeVer !== codeVer); }
  async function reuseDom() {
    if (await deferIfHidden()) return true;
    let view = container && container.__lbView;
    const parked = G.__lbPark && G.__lbPark[role];
    if (parked && staleCode(parked.view)) { delete G.__lbPark[role]; try { parked.drop(); } catch {} try { parked.view.host?.remove(); } catch {} t('drop(stale code)'); }
    if (view && view.role === role && staleCode(view)) {
      container.__lbView = null;
      try { view.drop?.(); } catch {}
      try { view.host?.remove(); } catch {}
      t('rebuild(stale code)');
      return false;
    }
    if (!view && parked && parked.doc === doc && container && typeof container.after === 'function') {
      // 1019：上次切走时暂存的整页 → 挂到这个新视图后面（不重建 1000+ 张卡）
      delete G.__lbPark[role];
      view = parked.view;
      container.__lbView = view;
      for (let n = container.nextElementSibling; n && n.classList?.contains('lb-page-host') && n.dataset?.lbRole === role;) { const next = n.nextElementSibling; n.remove(); n = next; }
      container.after(view.host);
      try { view.rebind?.(dv); } catch {}
      view.adopted = true;
      t('adopt');
    }
    if (!view || view.role !== role || !view.el) return false;
    if (view.host) {
      // 挂在 host 上的页：host 被摘了（少见）就挂回 container 后面；el 始终在 host 里
      if (!view.host.isConnected && container.isConnected && typeof container.after === 'function') container.after(view.host);
      if (view.el !== view.host && view.el.parentNode !== view.host) view.host.append(view.el);
    } else if (!view.el.isConnected && view.el.parentNode !== container) container.append(view.el);   // 批注框挪在左栏就留在原处；被 Dataview 清空摘下来的挂回本容器
    t('reuse');
    const v = await version(view.versionOf);
    if (v && view.version && v !== view.version && typeof view.update === 'function') {
      if (view.updating && Date.now() - view.updating.at < UPDATE_LOCK_MS) { t('total'); return true; }
      const lock = { at: Date.now() };
      view.updating = lock;
      try {
        let target = v;
        for (let round = 0; round < 3 && view.updating === lock; round++) {
          const before = view.version;
          try {
            await view.update(target);
            if (view.updating !== lock) break;   // 卡过 30 秒、锁被后来的重跑接管了：版本由接管的那一轮推进
            if (view.version === before) view.version = target;   // update 自己推进过（rekeep / adopt）就以它为准
            view.lastError = null;
          } catch (e) {
            if (view.updating !== lock) break;
            view.lastError = e;
            try { console.debug('[lb] ' + role + ' update failed (will retry on next rerun)', e); } catch {}
            break;
          }
          const now = await version(view.versionOf);
          if (!now || now === view.version) break;
          target = now;
        }
      } finally { if (view.updating === lock) view.updating = null; }
      t('update');
    } else {
      if (v && !view.version) view.version = v;
      try { view.onReuse?.(); } catch {} t('onReuse');
    }
    if (view.adopted) { view.adopted = false; try { view.onAdopt?.(); } catch {} t('onAdopt'); }
    t('total');
    return true;
  }

  // ── 全局监听去重：同一个 key 只留最新一份，组件卸载时摘掉（代替 window.__lbcEsc 这类挂钩） ──
  // opts：addEventListener 的第三个参数（如 {capture: true}）；摘的时候用同一个
  function listen(key, target, type, fn, opts) {
    const reg = (G.__lbListeners = G.__lbListeners || {});
    const k = role + ':' + key;
    const prev = reg[k];
    if (prev) { try { prev.target.removeEventListener(prev.type, prev.fn, prev.opts); } catch {} }
    target.addEventListener(type, fn, opts);
    reg[k] = { target, type, fn, opts };
    onUnload(() => { if (reg[k]?.fn === fn) { target.removeEventListener(type, fn, opts); delete reg[k]; } });
  }

  // ── 滚动：阅读视图里滚的是整个 .markdown-preview-view；记住位置，回来时等内容长够了再滚回去 ──
  function scroller() {
    try { return container?.closest?.('.markdown-preview-view, .cm-scroller') || null; } catch { return null; }
  }
  // 封面图懒加载、内容逐步长高：最多试 maxMs；用户自己动了滚轮 / 键盘就不再抢
  // 恢复后再「守」一小会儿：Obsidian 后退时会按它自己记的位置（按行算，对整页一个代码块的目录页就是 0）再滚一次，把我们恢复的冲掉
  // 1003：用户动一下就放手——滚轮 / 触摸 / 按住滚动条在滚动容器上；键盘在整页任何地方（焦点常在正文 body 上，不在滚动容器里）。
  // 同一个滚动容器上新起一次恢复先停掉上一次（以前两个循环会每帧轮流把 scrollTop 设成各自的值）；结束时摘掉自己的监听。
  let restoring = false;
  function restoreScroll(top, { maxMs = 2500, holdMs = 1200 } = {}) {
    const el = scroller();
    if (!el || !(top > 0)) return Promise.resolve(false);
    try { el.__lbRestoreStop?.(); } catch {}
    return new Promise(resolve => {
      const until = clock() + maxMs;
      let stop = false, reachedAt = 0, finished = false;
      const quit = () => { stop = true; };
      const on = [[el, 'wheel'], [el, 'touchstart'], [el, 'pointerdown'], [el, 'keydown'], [el.ownerDocument || doc, 'keydown']].filter(([t]) => t && typeof t.addEventListener === 'function');
      for (const [t, type] of on) { try { t.addEventListener(type, quit, { passive: true }); } catch {} }
      el.__lbRestoreStop = quit;
      const done = ok => {
        if (finished) return; finished = true;
        for (const [t, type] of on) { try { t.removeEventListener(type, quit); } catch {} }
        if (el.__lbRestoreStop === quit) { delete el.__lbRestoreStop; restoring = false; }
        resolve(ok);
      };
      restoring = true;
      const step = () => {
        if (stop) return done(reachedAt > 0);
        const now = clock();
        if (Math.abs(el.scrollTop - top) > 2) el.scrollTop = top;
        if (!reachedAt && Math.abs(el.scrollTop - top) <= 2) { reachedAt = now; mark('scroll-restored'); }
        if ((reachedAt && now - reachedAt > holdMs) || now > until) return done(reachedAt > 0);
        raf(step);
      };
      step();
    });
  }
  function onScroll(fn) { scrollFns.push(fn); bindScroll(fn); }
  function bindScroll(fn) {
    const el = scroller();
    if (!el) return;
    let queued = false;
    // 同一个标签页里换成别的笔记时 Obsidian 复用这个滚动容器、把它滚回 0：那不是本页的滚动，不记
    const mine = () => !!(container && container.isConnected && el.contains(container));
    const handler = () => { if (queued || restoring || !mine()) return; queued = true; raf(() => { queued = false; if (mine() && !restoring) fn(el.scrollTop); }); };
    listen('scroll', el, 'scroll', handler);
  }

  // ── 样式挂 head（X14，§5.11）：按 id 建一个 <style>，文本不同才替换；没有 head（极简环境）挂到 container ──
  // head 取容器所在的 document（弹出窗口里打开的页有自己的一份）。lb-shared 总排在各页样式（LB_PAGE_STYLE_IDS）前面：
  // 页面窄屏下对共用规则的覆盖靠「后写的赢」；热部署不重启时旧的页面样式可能先在 head 里，这时把 lb-shared 挪到它前面。
  function style(id, css) {
    css = String(css ?? '');
    let el = null;
    if (doc && doc.head) {
      el = (typeof doc.getElementById === 'function' && doc.getElementById(id)) || null;
      if (!el) { el = doc.createElement('style'); el.setAttribute('id', id); doc.head.appendChild(el); }
      if (id === 'lb-shared') {
        try {
          const kids = [...doc.head.children];
          const first = kids.find(k => k !== el && LB_PAGE_STYLE_IDS.includes(k.getAttribute?.('id')));
          if (first && kids.indexOf(first) < kids.indexOf(el)) doc.head.insertBefore(el, first);
        } catch {}
      }
    } else if (container) {
      el = [...(container.querySelectorAll?.('style') || [])].find(s => s.getAttribute?.('id') === id) || null;
      if (!el) { el = (doc || container.ownerDocument)?.createElement?.('style') || null; if (!el) return null; el.setAttribute('id', id); container.append(el); }
    }
    if (el && el.textContent !== css) el.textContent = css;
    return el;
  }
  try { style('lb-shared', LB_SHARED_CSS); } catch {}

  // ── 提示（X6，§1.8）：优先插件 notify（同一套时长 / 按钮）；插件不在时 new Notice；单测里没有 Notice 就记进 globalThis.__lbNotices ──
  // actions: [{label, run}]（点了先关提示再 run）。默认时长：成功 / 普通 3 秒，失败 / 警示 8 秒；ms=0 常驻。
  function record(msg, opts) { const list = (G.__lbNotices = G.__lbNotices || []); const n = { message: msg, ...opts, hidden: false, setMessage(m) { n.message = m; }, hide() { n.hidden = true; } }; list.push(n); return n; }
  function say(msg, { kind = 'info', ms, actions } = {}) {
    msg = String(msg ?? '');
    const list = Array.isArray(actions) ? actions.filter(a => a && a.label) : [];
    const dur = ms ?? (kind === 'error' || kind === 'warn' || list.length ? 8000 : 3000);
    const p = provider();
    if (typeof p?.notify === 'function') { try { return p.notify(msg, { kind, ms: dur, actions: list }); } catch {} }
    if (!NoticeCls) return record(msg, { kind, ms: dur, actions: list });
    const runAction = a => Promise.resolve().then(() => a.run?.()).catch(err => say(err?.message || String(err), { kind: 'error' }));
    try {
      // Obsidian 1.14 的 Notice 自带 addButton（点了先 hide 再回调）；老版本没有就用 DocumentFragment 自己放按钮
      if (list.length && typeof NoticeCls.prototype?.addButton === 'function') {
        const n = new NoticeCls(msg, dur);
        for (const a of list) n.addButton(a.label, () => runAction(a));
        return n;
      }
      if (list.length && doc && typeof doc.createDocumentFragment === 'function') {
        let n = null;
        const frag = doc.createDocumentFragment();
        const text = doc.createElement('div'); text.className = 'lb-notice-text'; text.textContent = msg; frag.appendChild(text);
        const row = doc.createElement('div'); row.className = 'lb-notice-actions'; frag.appendChild(row);
        for (const a of list) {
          const b = doc.createElement('button'); b.textContent = a.label; b.className = 'lb-notice-btn';
          b.addEventListener('click', e => { try { e?.preventDefault?.(); e?.stopPropagation?.(); } catch {} try { n?.hide?.(); } catch {} runAction(a); });
          row.appendChild(b);
        }
        n = new NoticeCls(frag, dur);
        return n;
      }
      return new NoticeCls(msg, dur);
    } catch { return record(msg, { kind, ms: dur, actions: list }); }
  }
  // 进行中提示：常驻，set 换成后端真实阶段，hide 收起（结束后再 say 一句结果）
  function progress(msg) {
    const n = say(msg, { kind: 'info', ms: 0 });
    return { set(m) { try { n?.setMessage?.(String(m ?? '')); } catch {} }, hide() { try { n?.hide?.(); } catch {} } };
  }
  // 删了 / 清空了之后的「撤销」：同一时刻只留最新一个；撤销失败（抛错或返回 false）照固定句式说原因（§1.5）
  function undoNotice(msg, onUndo, ms = 6000) {
    try { G.__lbUndoNotice?.hide?.(); } catch {}
    const n = say(msg, { kind: 'ok', ms, actions: [{ label: '撤销', run: async () => {
      try { const r = await onUndo?.(); if (r === false) throw new Error('撤销没完成'); }
      catch (e) { say('没保存上，内容还在，可重试：' + (e?.message || String(e)), { kind: 'error' }); }
    } }] });
    const handle = { hide() { try { n?.hide?.(); } catch {} if (G.__lbUndoNotice === handle) G.__lbUndoNotice = null; } };
    G.__lbUndoNotice = handle;
    return handle;
  }
  // 确认框：插件的 Obsidian 风格 Modal（Enter 确定、Esc 取消）；插件不在（手机 / 没启用）才退回浏览器自带的 confirm
  async function confirm({ title = '确定吗？', body = '', ok = '确定', cancel = '取消', danger = false } = {}) {
    const p = provider();
    if (typeof p?.confirm === 'function') { try { return !!(await p.confirm({ title, body, ok, cancel, danger })); } catch { return false; } }
    // 全仓唯一允许的浏览器自带确认框（tests/test_no_native_dialogs.cjs 只放行这里）；用容器所在的窗口（弹出窗口里弹在弹出窗口上）
    try { return !!(win && typeof win.confirm === 'function' && win.confirm(title + (body ? '\n\n' + body : ''))); } catch { return false; }
  }
  // 发起处的「正在…」：按钮禁用换字；卡片 / 区块加 .is-busy 和一层 .lb-busy-veil。done(finalText?, holdMs?) 恢复原样（给了 finalText 先显示它 holdMs 毫秒）
  // 遮罩是 position:absolute; inset:0——目标本身没定位（static）就临时给它行内 position:relative，恢复时还原（不然遮罩盖住最近的定位祖先，整页变灰）
  function busy(el, text = '') {
    if (!el) return () => {};
    const isButton = el.tagName === 'BUTTON';
    const prevNodes = isButton ? [...(el.childNodes || [])] : null, prevDisabled = !!el.disabled;
    let veil = null, finished = false, prevPos = null;
    el.classList?.add('is-busy'); el.setAttribute?.('aria-busy', 'true');
    if (isButton) { el.disabled = true; if (text) el.textContent = text; }
    else if (doc) {
      try {
        const gcs = (win && typeof win.getComputedStyle === 'function') ? (x => win.getComputedStyle(x)) : (typeof getComputedStyle === 'function' ? getComputedStyle : null);
        const pos = (gcs && gcs(el)?.position) || el.style?.position || '';
        if ((!pos || pos === 'static') && el.style) { prevPos = el.style.position || ''; el.style.position = 'relative'; }
      } catch {}
      veil = doc.createElement('div'); veil.className = 'lb-busy-veil'; veil.textContent = text; el.append(veil);
    }
    const restore = () => {
      if (isButton) { el.textContent = ''; el.append(...prevNodes); el.disabled = prevDisabled; }
      veil?.remove(); el.classList?.remove('is-busy'); el.removeAttribute?.('aria-busy');
      if (prevPos !== null) { try { el.style.position = prevPos; } catch {} }
    };
    return (finalText, holdMs = 1200) => {
      if (finished) return; finished = true;
      if (!finalText) return restore();
      if (isButton) el.textContent = finalText; else if (veil) veil.textContent = finalText;
      setTimeout(restore, holdMs);
    };
  }

  // ── 手机与跳页（X3）──
  // 缺插件或缺方法：先说一句（手机：只读；电脑：请启用 / 版本对不上），返回 null。同步、不重载插件（要自动重载用 ensure）
  function need(method) {
    const p = provider();
    if (typeof p?.[method] === 'function') return p;
    if (mobile) say(MOBILE_ONLY_TEXT, { kind: 'info' });
    else if (!p) say('请在「设置 → 第三方插件」里启用 Link Brain Actions', { kind: 'error' });
    else say('插件版本对不上：在「第三方插件」里重新加载 Link Brain Actions', { kind: 'error' });
    return null;
  }
  // 手机上往页首插一次浅色小字（各页可传自己的话）；电脑上什么都不做
  function mobileNote(host, text = MOBILE_ONLY_TEXT) {
    if (!mobile || !host || !doc) return null;
    let el = [...(host.children || [])].find(c => c.classList?.contains('lb-mobile-note')) || null;
    if (!el) { el = doc.createElement('div'); el.className = 'lb-mobile-note'; host.prepend(el); }
    if (el.textContent !== text) el.textContent = text;
    return el;
  }
  // 跳到目录 / 问收藏 / 已收藏 / 回收站：不靠插件——在仓根那一层按 frontmatter 的 lb-page 找文件，openLinkText（同一窗格，§5.4）
  async function openPage(target) {
    try {
      const files = app?.vault?.getMarkdownFiles?.() || [];
      for (const f of files) {
        const folder = f.parent ? (f.parent.path === '/' ? '' : f.parent.path) : (f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '');
        if (folder !== root) continue;
        if (app.metadataCache?.getFileCache?.(f)?.frontmatter?.['lb-page'] !== target) continue;
        await app.workspace.openLinkText(f.path, '', false);
        return true;
      }
    } catch {}
    say('还没有这个页面：在电脑上点「…→刷新目录」生成', { kind: 'info' });
    return false;
  }

  // ── 菜单（X15）：插件的 obsidian.Menu（自带 Esc / 方向键）；插件不在返回 null，页面自己处理 ──
  // menuOpen：菜单关掉后延一拍才变回 false，页面全局 Esc 先判它（同一次 Esc 不当成菜单外的 Esc）
  function showMenu(items, evt) { const p = provider(); return typeof p?.showMenu === 'function' ? p.showMenu(items, evt) : null; }
  const menuOpen = () => !!provider()?.menuOpen;

  // ── 焦点兜底（C4）：整页重建（新容器）后 3 秒内把焦点和选区还给同一个输入框 ──
  // 记录单放 'lb:<role>:focus'（focusState），页面 state.save 整体覆盖页面状态时冲不掉它。
  // Chromium 摘掉有焦点的元素时同步发 blur（元素还连着、relatedTarget=null）：blur 时先记 blurAt（失焦那一刻），等一拍再看——
  // 还在文档里 = 用户点走了，清掉；已经摘掉 = 整页重建，留着。3 秒窗口从 max(focusAt, blurAt) 算：用户停手好一会儿后才重建也照样还。
  function trackFocus(input, key) {
    if (!input || typeof input.addEventListener !== 'function') return;
    const save = () => { try { focusState.save({ focus: key, selStart: input.selectionStart ?? null, selEnd: input.selectionEnd ?? null, focusAt: Date.now() }); } catch {} };
    for (const type of ['focus', 'focusin', 'input', 'keyup', 'select']) input.addEventListener(type, save);
    input.addEventListener('blur', e => {
      const to = e && e.relatedTarget;
      const scope = (container && container.__lbView && container.__lbView.host) || hostEl || container;
      if (to && scope && typeof scope.contains === 'function' && scope.contains(to)) return;
      try { const st = focusState.load(); if (st.focus === key) focusState.save({ ...st, blurAt: Date.now() }); } catch {}
      setTimeout(() => { try { if (input.isConnected && focusState.load().focus === key) focusState.patch({ focus: null }); } catch {} }, 0);
    });
  }
  function restoreFocus(input, key, withinMs = 3000) {
    const st = focusState.load();
    const at = Math.max(Number(st.focusAt) || 0, Number(st.blurAt) || 0);
    if (!input || st.focus !== key || !(Date.now() - at < withinMs)) return false;
    try { input.focus({ preventScroll: true }); } catch { try { input.focus(); } catch { return false; } }
    try { if (st.selStart != null && typeof input.setSelectionRange === 'function') input.setSelectionRange(st.selStart, st.selEnd ?? st.selStart); } catch {}
    return true;
  }
  // 元素在文档里、看得见，并且在当前活动标签页（activeLeaf）的容器里：快捷键只给「用户正在看的那一页」
  function activeLeafHas(el) {
    try {
      if (!el || !el.isConnected) return false;
      const shown = typeof el.isShown === 'function' ? el.isShown() : (typeof el.getClientRects === 'function' ? el.getClientRects().length > 0 : true);
      if (!shown) return false;
      const leaf = app?.workspace?.activeLeaf;
      const box = leaf?.view?.containerEl || leaf?.containerEl;
      return !!(box && typeof box.contains === 'function' && box.contains(el));
    } catch { return false; }
  }

  // ── 1026 作者：目录页和问收藏的大标题是同一份——文字（插件设置 catalogTitle，空 = Collections）、随包字体、样式都只在这里，
  // 两页都调它，免得一边改了另一边不同步。字体文件由 catalog.py 重建时拷进 _archive/fonts/（离线可用，文件不在退回系统衬线）。
  const BRAND_FONTS = { cinzel: arc('fonts/Cinzel-latin-variable.woff2'), cormorant: arc('fonts/CormorantGaramond-Italic-latin-variable.woff2') };
  const BRAND_FONT_STACK = '"LB Cinzel","Cinzel","Trajan Pro","Times New Roman",serif';
  const brandTitleText = () => String(provider()?.settings?.catalogTitle || '').trim() || 'Collections';
  // 1027b「LB CJK Upright」：本机的衬线中文，只管中文码段、自己声明成 italic——斜体数字里混着的中文（「0 篇」「人民币估算」）
  // 落到它就是原样直立的宋体 / 思源宋体，浏览器不再硬斜（Cormorant 没有中文）。本机没有这些字就什么都不做（照旧落到系统衬线）
  const CJK_SERIF_LOCAL = ['Noto Serif SC', 'Source Han Serif SC', 'Source Han Serif CN', 'Songti SC', 'STSong', 'SimSun'];
  function cjkUprightCss() {
    const family = 'LB CJK Upright', src = CJK_SERIF_LOCAL.map(n => `local("${n}")`).join(',');
    return `@font-face{font-family:"${family}";src:${src};font-style:italic;font-weight:100 900;unicode-range:U+2E80-2FFF,U+3000-303F,U+3040-30FF,U+3400-4DBF,U+4E00-9FFF,U+F900-FAFF,U+FF00-FFEF;}
`;
  }
  function brandFontCss() {
    const url = rel => { try { return String(app.vault.adapter.getResourcePath?.(path(rel)) || ''); } catch { return ''; } };
    const face = (family, rel, weight, style, range = '') => { const u = url(rel); return u ? `@font-face{font-family:"${family}";src:url("${u.replace(/"/g, '%22')}") format("woff2");font-weight:${weight};font-style:${style};font-display:swap;${range ? 'unicode-range:' + range + ';' : ''}}\n` : ''; };
    // 1027b「LB Digits」= 同一个 Cormorant 文件，只管数字和数字旁的符号：放在中文文字的字体栈最前面，文字里的数字是 Cormorant 斜体，
    // 字母（「AI」「Token」）和中文照样是那段文字自己的字、直立（名字是名字，只有数是斜的）
    return face('LB Cinzel', BRAND_FONTS.cinzel, '400 900', 'normal') + face('LB Cormorant', BRAND_FONTS.cormorant, '300 700', 'italic')
      + face('LB Digits', BRAND_FONTS.cormorant, '300 700', 'italic', 'U+0030-0039,U+0025,U+002B-002F,U+003A,U+00A5,U+FFE5')
      + cjkUprightCss();
  }
  // 雕刻斜体大标题：字上再叠一层同样的字（data-text → ::after，描边用底色、往左错一点）= 一道刻线
  const brandCss = (titleSel, engrSel) => `${titleSel}{font:900 var(--lb-fs-display)/1.02 var(--lb-font-title);font-style:normal;letter-spacing:.012em;text-transform:uppercase;transform:skewX(-13deg);display:inline-flex;align-items:baseline;white-space:nowrap;color:var(--lb-ink);}
${engrSel}{position:relative;display:inline-block;}
${engrSel}::after{content:attr(data-text);position:absolute;left:0;top:0;color:transparent;-webkit-text-stroke:.016em var(--lb-surface);transform:translateX(-.05em);pointer-events:none;}`;
  // ── 1027 样式集：用户的「Aa 样式」（catalogLayout.theme）写到页面根上。theme 不传 = 读插件设置（手机上没插件 = 默认）；
  // el 不传 = 本页 host（mountHost 建的，复用旧 DOM 时取登记的那个），没有 host 退回容器。null / {} = 五个变量都回默认。返回写上的变量表。
  function applyTheme(theme, el) {
    if (theme === undefined) { try { theme = provider()?.settings?.catalogLayout?.theme || null; } catch { theme = null; } }
    const target = el || (container && container.__lbView && container.__lbView.host) || hostEl || container;
    return lbApplyTheme(target, theme);
  }
  // 在 parent 里建标题：外层 titleCls，里面一个刻线字 engrCls；返回 {box, label, set}，改标题时调 set()
  function brandTitle(parent, titleCls, engrCls) {
    const box = parent.createEl('span', { cls: titleCls });
    const label = box.createEl('span', { cls: engrCls });
    const set = () => { const t = brandTitleText(); if (label.textContent !== t) label.setText(t); if (label.dataset.text !== t) label.dataset.text = t; };
    set();
    return { box, label, set };
  }
  // ── 1101 设计交接包（design/DESIGN.md §1 / §3「页头」）：目录 / 问收藏 / Wiki 三页同一个页头——
  //   左：刻线字标 + ＋；中：空间切换胶囊（当前页实心墨色）；右：meta（篇数 · 更新 / 已保存）+ 历史 + ···；下面一道 1px 墨线。
  //   结构各页自己拼（目录页的标题 / 计数行还是编排里的模块），这里只出切换胶囊和共用样式，数值照 components.css 的 .site-header / .space-switch
  const SPACES = [['catalog', '浏览收藏'], ['chat', '问收藏'], ['wiki', 'WIKI']];
  function openSpace(r) { const p = provider(); if (r !== 'chat' && typeof p?.openLibraryPage === 'function') p.openLibraryPage(r); else openPage(r); }
  // current = 这一页是哪一个；onCurrent = 点当前那一个做什么（Wiki 回首页；不给就不响应）
  function spaceSwitch(parent, current, { onCurrent = null } = {}) {
    const nav = parent.createEl('nav', { cls: 'lb-space-switch' });   // 不设 aria-label / title：Obsidian 会渲染成悬浮框
    for (const [r, label] of SPACES) {
      const b = nav.createEl('button', { cls: 'lb-space lb-space-' + r + (r === current ? ' is-current' : ''), text: label }); b.type = 'button';
      if (r === current) { b.setAttribute('aria-current', 'page'); if (onCurrent) b.onclick = () => onCurrent(); }
      else b.onclick = () => openSpace(r);
    }
    return nav;
  }
  // 可选外部站点快捷入口（data.json 里设了 http(s) portalUrl 才渲染；默认不设 = 不占任何位置）
  function portalInfo() {
    let s = null;
    try { s = provider()?.settings || null; } catch { s = null; }
    const url = String((s && s.portalUrl) || '').trim();
    if (!/^https?:\/\//i.test(url)) return null;
    const label = String((s && s.portalLabel) || '外部入口 ↗').trim() || '外部入口 ↗';
    return { url, label };
  }
  function openPortal(url) {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) return;
    try { const p = provider(); if (typeof p?.openExternal === 'function') { p.openExternal(u); return; } } catch {}
    try { require('electron').shell.openExternal(u); return; } catch {}
    try { (G && typeof G.open === 'function' ? G : window).open(u, '_blank', 'noopener'); } catch {}
  }
  function portalJump(parent) {
    if (!parent || typeof parent.createEl !== 'function') return null;
    let btn = null;
    const sync = () => {
      const info = portalInfo();
      if (!info) { if (btn) { btn.remove(); btn = null; } return; }
      if (!btn) { btn = parent.createEl('button', { cls: 'lb-portal-jump', text: info.label }); btn.type = 'button'; }
      else if (btn.textContent !== info.label) btn.setText(info.label);
      btn.onclick = () => openPortal(info.url);
    };
    sync();
    if (app && app.workspace && typeof app.workspace.on === 'function') {
      const ref = app.workspace.on('link-brain:settings', sync);
      onUnload(() => { try { app.workspace.offref(ref); } catch {} });
    }
    return btn;
  }
  // 1101 作者「太压抑了」：当前那一页不再实心黑——浅灰底 + 墨色字；外圈不要描边
  const siteHeaderCss = () => `.lb-space-switch{flex:none;display:inline-flex;gap:4px;padding:0;border:0;border-radius:var(--lb-radius-pill);background:transparent;}
.lb-space-switch button.lb-space{height:auto!important;padding:9px 20px!important;margin:0!important;border:0!important;border-radius:var(--lb-radius-pill)!important;background:transparent!important;box-shadow:none!important;font:400 15px/1.4 var(--lb-font-serif)!important;color:var(--lb-muted)!important;cursor:pointer;white-space:nowrap;}
.lb-space-switch button.lb-space:hover{color:var(--lb-ink)!important;}
.lb-space-switch button.lb-space.is-current{background:var(--lb-soft)!important;color:var(--lb-ink)!important;font-weight:600!important;}
.lb-sh-meta{margin-right:14px;font:italic 500 17px/1.2 var(--lb-font-num);font-variant-numeric:lining-nums;color:var(--lb-muted);white-space:nowrap;}
@media(max-width:760px){.lb-space-switch{display:flex;width:100%;}.lb-space-switch button.lb-space{flex:1 1 0;padding:9px 0!important;}.lb-sh-meta{display:none;}}`;

  // 1104 作者：开着两栏（这一页旁边还有一栏）时，从这一页点开的笔记放到另一栏，这一页自己不跳走；左右不固定，看这一页在哪边。
  // 只认同一个窗口里、别的分栏（不是同一组的另一个标签）当前显示着的那一栏；有几栏取最近用过的。没有 → null，调用方照旧在本栏打开
  function otherPane() {
    const ws = app && app.workspace;
    if (!ws || !container || typeof ws.iterateRootLeaves !== 'function') return null;
    const own = (ws.getLeavesOfType ? ws.getLeavesOfType('markdown') : []).find(l => l && l.view && l.view.containerEl && l.view.containerEl.contains(container));
    if (!own) return null;
    const ownDoc = own.view.containerEl.ownerDocument;
    const shown = l => { const g = l.parent; return !g || !Array.isArray(g.children) || g.currentTab == null || g.children[g.currentTab] === l; };
    let best = null;
    try {
      ws.iterateRootLeaves(l => {
        if (!l || l === own || l.parent === own.parent || !shown(l)) return;
        if (l.view && l.view.containerEl && l.view.containerEl.ownerDocument !== ownDoc) return;
        if (!best || (Number(l.activeTime) || 0) > (Number(best.activeTime) || 0)) best = l;
      });
    } catch { return null; }
    return best;
  }

  // 1127 修复点击刚入库卡片弹英文 "File already exists."：
  // 后台同步高频写盘 / 原子改名 (.tmp → .md) 时，Windows fs.watch 偶发漏事件，文件已在磁盘（adapter.exists=true）
  // 但不在 vault.fileMap（getAbstractFileByPath=null）；直接调 openLinkText 会被 Obsidian 当成新建双链调 vault.create 撞名报错。
  function normVaultPath(p) {
    const raw = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\u00A0|\u202F/g, ' ');
    return typeof raw.normalize === 'function' ? raw.normalize('NFC') : raw;
  }
  function toVaultPath(rel, rawPath = false) {
    const s = String(rel || '');
    if (!s) return '';
    return normVaultPath(rawPath || (root && s.startsWith(root + '/')) ? s : path(s));
  }
  function getVaultFile(full) {
    const f = full && app?.vault?.getAbstractFileByPath?.(full);
    return f && !f.children ? f : null;
  }
  async function resolveFile(rel, { rawPath = false } = {}) {
    const full = toVaultPath(rel, rawPath);
    if (!full || !app?.vault) return null;
    let f = getVaultFile(full);
    if (f) return f;
    const ad = app.vault.adapter;
    if (typeof ad?.reconcileInternalFile === 'function' && typeof ad?.exists === 'function') {
      try {
        if (await ad.exists(full)) {
          await ad.reconcileInternalFile(full);
          f = getVaultFile(full);
          if (f) return f;
        }
      } catch {}
    }
    return null;
  }
  function openResolvedFile(file, full, { newTab = false, openState } = {}) {
    if (file && (/[#^|]/.test(full) || openState)) {
      const leaf = app?.workspace?.getLeaf?.(newTab);
      if (leaf && typeof leaf.openFile === 'function') {
        Promise.resolve(leaf.openFile(file, openState)).catch(err => say('没打开：' + (err?.message || err), { kind: 'error' }));
        return true;
      }
    }
    app.workspace.openLinkText(full, '', newTab);
    return true;
  }
  // 1202：后台状态文件变更订阅（桌面走插件 dataWatcher 的 link-brain:data-changed；单测假环境 / 手机退回 vault.on）
  function onDataChanged(paths, fn, { watch = false } = {}) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    const set = new Set(list);
    const p = provider();
    const disposers = [];
    if (watch && p && typeof p.watchDataFile === 'function') {
      for (const full of set) disposers.push(p.watchDataFile(full));
    }
    if (app?.workspace?.on) {
      const ref = app.workspace.on('link-brain:data-changed', (changedPath, info) => {
        if (changedPath && info && info.mtime) verCache[changedPath] = `${info.mtime}:${info.size || 0}`;
        else if (changedPath) delete verCache[changedPath];
        if (set.has(changedPath)) fn(changedPath, info);
      });
      disposers.push(() => { try { app.workspace.offref?.(ref); } catch {} });
    }
    if (!(p && p.dataWatcher) && app?.vault?.on) {
      const onV = f => { if (f && set.has(f.path)) fn(f.path, f.stat || null); };
      for (const ev of ['modify', 'create']) {
        const ref = app.vault.on(ev, onV);
        disposers.push(() => { try { app.vault.offref?.(ref); } catch {} });
      }
    }
    const off = () => { for (const d of disposers.splice(0)) { try { d(); } catch {} } };
    onUnload(off);
    return off;
  }
  function openAgent(rel, opts = {}) {
    const target = toVaultPath(rebaseArchivePath(rel), opts.rawPath);
    const p = provider();
    if (p && typeof p.openAgentView === 'function') return p.openAgentView(target, opts);
    say('需要启用 Link Brain 插件才能查看机读版', { kind: 'warn' });
    return false;
  }
  function openNote(rel, { newTab = false, useOtherPane = false, openState, onLeave, rawPath = false } = {}) {
    const full = toVaultPath(rel, rawPath);
    if (!full || !app?.workspace) return false;
    // 1202：agent.md 一律走只读机读版视图，绝不对隐藏路径调 openLinkText 以免误建空文件
    if (/\/derived\/agent\.md$/i.test(full)) return openAgent(full, { newTab, rawPath: true });
    const openOther = f => {
      if (newTab || !useOtherPane) return false;
      const leaf = otherPane();
      if (!leaf || !f || typeof leaf.openFile !== 'function') return false;
      Promise.resolve(leaf.openFile(f, { ...(openState || {}), active: false })).catch(err => say('没打开：' + (err?.message || err), { kind: 'error' }));
      return true;
    };
    const f = getVaultFile(full);
    if (f) {
      if (openOther(f)) return true;
      onLeave?.();
      return openResolvedFile(f, full, { newTab, openState });
    }
    const ad = app.vault?.adapter;
    // 单测假环境没有 reconcileInternalFile：保持原有同步 openLinkText 路径，兼容全部既有同步断言
    if (typeof ad?.reconcileInternalFile !== 'function' || typeof ad?.exists !== 'function') {
      onLeave?.();
      app.workspace.openLinkText(full, '', newTab);
      return true;
    }
    return (async () => {
      let exists = false;
      try { exists = !!(await ad.exists(full)); } catch {}
      if (!exists) {
        say('找不到本地笔记文件：' + rel, { kind: 'error' });
        return false;
      }
      try { await ad.reconcileInternalFile(full); } catch {}
      const reconciled = getVaultFile(full);
      if (reconciled) {
        if (openOther(reconciled)) return true;
        onLeave?.();
        const leaf = app.workspace?.getLeaf?.(newTab);
        if (leaf && typeof leaf.openFile === 'function') {
          await leaf.openFile(reconciled, openState);
          return true;
        }
        app.workspace.openLinkText(full, '', newTab);
        return true;
      }
      say('这篇笔记刚写盘，Obsidian 索引还没刷出来，请稍等再点一次', { kind: 'warn' });
      return false;
    })().catch(err => { say('没打开：' + (err?.message || err), { kind: 'error' }); return false; });
  }
  return { root, archiveDir, trashDir, layout, path, arc, arcPath, rebaseArchivePath, isArchivePath, onDataChanged, openAgent,
    provider, ensure, state, data, keep, rekeep, reuseDom, listen, onUnload, scroller, restoreScroll, onScroll, t, mark, role, otherPane, resolveFile, openNote, get container() { return container; },
    brandTitleText, brandFontCss, brandCss, brandTitle, BRAND_FONT_STACK, spaceSwitch, portalInfo, openPortal, portalJump, siteHeaderCss,
    // 1027 样式集（CONVENTIONS「样式集」）
    applyTheme, themeVars: lbThemeVars, TOKENS_CSS: LB_SHARED_CSS.slice(0, LB_SHARED_CSS.indexOf('/* lb-tokens:end */') + 19).trim(),
    // 批次 D 地基
    mountHost, style, dataUpdatedAt, schemaIssue, schemaBlocks, CATALOG_SCHEMA, mobile, MOBILE_ONLY_TEXT, mobileNote, need, openPage,
    say, progress, undoNotice, confirm, busy, showMenu, menuOpen, trackFocus, restoreFocus, activeLeafHas };
}
