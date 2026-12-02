// hidden-media.js — 1202：隐藏布局下（._archive）把笔记里 <img> / <video> / <source> / <audio> 的相对 src / poster
// 经 app.vault.adapter.getResourcePath() 换成 Obsidian 可加载的资源地址。
// - 阅读视图：registerMarkdownPostProcessor（优先级 -100，早于 media-nav / danmaku，媒体就绪不闪）；
// - 实时预览（CM6 原生 HTML 块不总走 postProcessor）：仅隐藏布局下挂轻量 MutationObserver + active-leaf-change，
//   只扫描有新增媒体节点的 markdown 视图，绝不拖慢可见布局；
// - 保留原 DOM 节点、loading="lazy"、宽高与原图信息，绝不用 canvas / 截图替换正文。
'use strict';

const archiveLayout = require('./archive-layout.js');

const MEDIA_SELECTOR = 'img, video, audio, source';
const MEDIA_ATTRS = ['src', 'poster'];
const SKIP_PROTO_RE = /^(?:https?:|data:|blob:|capacitor:)/i;
const OBSIDIAN_APP_RE = /^app:\/\/obsidian\.md\/(.+)$/i;

// 纯函数：把 sourcePath（如 Web/Xiaohongshu/xxx.md）里的相对路径（如 ../../._archive/...）规范化成库相对路径。
// 不依赖 Node path，手机 / 单测都能直接跑。
function resolveRelativePath(sourcePath, attrVal) {
  if (!attrVal || typeof attrVal !== 'string') return null;
  const raw = attrVal.trim();
  if (!raw || SKIP_PROTO_RE.test(raw)) return null;
  // 已经是 getResourcePath 生成的本地资源 URL（app://<hash>/...，非 obsidian.md 兜底 404）→ 跳过
  if (/^app:\/\//i.test(raw)) {
    const m = OBSIDIAN_APP_RE.exec(raw);
    if (!m) return null;
    let decoded = m[1].split('?')[0].split('#')[0];
    try { decoded = decodeURIComponent(decoded); } catch {}
    return normalizePosix(decoded);
  }
  const clean = raw.split('?')[0].split('#')[0];
  let decoded = clean;
  try { decoded = decodeURIComponent(clean); } catch {}
  if (decoded.startsWith('/')) return normalizePosix(decoded.slice(1));
  const sp = String(sourcePath || '').replace(/\\/g, '/');
  const slash = sp.lastIndexOf('/');
  const dir = slash >= 0 ? sp.slice(0, slash) : '';
  return normalizePosix(dir ? dir + '/' + decoded : decoded);
}

function normalizePosix(p) {
  const out = [];
  for (const seg of String(p || '').replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;   // 越出 vault 根，拒绝
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.length ? out.join('/') : null;
}

// 判断一个库相对路径是否属于隐藏归档 / 隐藏回收站（需要插件转 getResourcePath；可见布局交回 Obsidian 自己处理）
function needsHiddenResourceUrl(rel) {
  if (!rel || typeof rel !== 'string') return false;
  const info = archiveLayout.extractArchiveRel(rel);
  if (info && info.hidden) return true;
  const segs = rel.split('/');
  return segs.some(s => s === archiveLayout.DIRNAMES.hidden.trash);
}

function rewriteContainer(el, sourcePath, adapter) {
  if (!el || typeof el.querySelectorAll !== 'function' || !adapter || typeof adapter.getResourcePath !== 'function') return 0;
  let changed = 0;
  const nodes = el.matches && el.matches(MEDIA_SELECTOR)
    ? [el, ...el.querySelectorAll(MEDIA_SELECTOR)]
    : el.querySelectorAll(MEDIA_SELECTOR);
  const videosToReload = new Set();

  for (const node of nodes) {
    if (!node || typeof node.getAttribute !== 'function') continue;
    for (const key of MEDIA_ATTRS) {
      const val = node.getAttribute(key);
      if (!val) continue;
      const rel = resolveRelativePath(sourcePath, val);
      if (!rel || !needsHiddenResourceUrl(rel)) continue;
      const url = adapter.getResourcePath(rel);
      if (!url || url === val) continue;
      node.setAttribute(key, url);
      try { node.dataset.lbHiddenRel = rel; } catch {}
      changed++;
      if (key === 'src') {
        const tag = String(node.tagName || '').toUpperCase();
        if (tag === 'SOURCE' && node.parentElement && String(node.parentElement.tagName || '').toUpperCase() === 'VIDEO') {
          videosToReload.add(node.parentElement);
        } else if (tag === 'VIDEO') {
          videosToReload.add(node);
        }
      }
    }
  }
  for (const v of videosToReload) {
    try {
      if (typeof v.load === 'function' && (v.readyState === 0 || v.networkState === 3) && !v.dataset?.lbHiddenReloaded) {
        if (v.dataset) v.dataset.lbHiddenReloaded = '1';
        v.load();
      }
    } catch {}
  }
  return changed;
}

function hasMediaCandidate(mutations) {
  for (const m of mutations) {
    if (!m.addedNodes || !m.addedNodes.length) continue;
    for (const n of m.addedNodes) {
      if (!n || n.nodeType !== 1) continue;
      const tag = String(n.tagName || '').toUpperCase();
      if (tag === 'IMG' || tag === 'VIDEO' || tag === 'AUDIO' || tag === 'SOURCE') return true;
      if (n.querySelector && n.querySelector(MEDIA_SELECTOR)) return true;
    }
  }
  return false;
}

module.exports = function hiddenMedia(obsidian, plugin, deps = {}) {
  let observer = null;
  let scheduled = false;
  let attached = false;
  let postProcRegistered = false;
  let detached = false;

  const adapter = () => plugin?.app?.vault?.adapter;

  function rewriteAllMarkdownLeaves() {
    if (detached) return 0;
    const ws = plugin?.app?.workspace;
    const ad = adapter();
    if (!ws || !ad) return 0;
    let total = 0;
    const visit = leaf => {
      try {
        const view = leaf && leaf.view;
        const fp = view && view.file && view.file.path;
        if (!fp || !view.containerEl) return;
        if (typeof view.getViewType === 'function' && view.getViewType() !== 'markdown') return;
        total += rewriteContainer(view.containerEl, fp, ad);
      } catch {}
    };
    if (typeof ws.iterateAllLeaves === 'function') ws.iterateAllLeaves(visit);
    else if (typeof ws.getLeavesOfType === 'function') {
      for (const leaf of ws.getLeavesOfType('markdown') || []) visit(leaf);
    }
    return total;
  }

  function scheduleSweep() {
    if (scheduled || detached) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      if (!detached) rewriteAllMarkdownLeaves();
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(run);
    else Promise.resolve().then(run);
  }

  const isHidden = () => plugin.archiveLayout === archiveLayout.HIDDEN;

  function syncLayout() {
    if (detached) return false;
    const D = deps.document || (typeof document !== 'undefined' ? document : null);
    const MO = deps.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    if (isHidden()) {
      // 1. 阅读视图 Markdown 后处理器：仅隐藏布局下注册，确保可见布局零额外注册、零开销
      if (!postProcRegistered && typeof plugin.registerMarkdownPostProcessor === 'function') {
        postProcRegistered = true;
        plugin.registerMarkdownPostProcessor((el, ctx) => {
          if (isHidden()) rewriteContainer(el, (ctx && ctx.sourcePath) || '', adapter());
        }, -100);
      }
      // 2. 实时预览（CM6 原生 HTML 块）MutationObserver：仅隐藏布局挂载
      if (!observer && D && D.body && MO) {
        observer = new MO(mutations => {
          if (hasMediaCandidate(mutations)) scheduleSweep();
        });
        observer.observe(D.body, { childList: true, subtree: true });
      }
      scheduleSweep();
      return true;
    }
    if (observer) {
      try { observer.disconnect(); } catch {}
      observer = null;
    }
    return false;
  }

  return {
    attach() {
      if (attached) return false;
      attached = true;
      detached = false;
      const ws = plugin?.app?.workspace;
      if (ws && typeof ws.on === 'function' && typeof plugin.registerEvent === 'function') {
        for (const ev of ['active-leaf-change', 'layout-change', 'file-open']) {
          plugin.registerEvent(ws.on(ev, () => { if (isHidden()) syncLayout(); }));
        }
      }
      syncLayout();
      return true;
    },
    syncLayout,
    detach() {
      detached = true;
      if (observer) {
        try { observer.disconnect(); } catch {}
        observer = null;
      }
    },
    rewriteContainer,
    rewriteAllMarkdownLeaves,
  };
};

module.exports.resolveRelativePath = resolveRelativePath;
module.exports.normalizePosix = normalizePosix;
module.exports.needsHiddenResourceUrl = needsHiddenResourceUrl;
module.exports.rewriteContainer = rewriteContainer;
