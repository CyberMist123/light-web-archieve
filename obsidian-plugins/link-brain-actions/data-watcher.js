// data-watcher.js — 1202：后台状态文件轮询器（BRIEF §1.5）。
// 点号目录（._archive）里的文件变化不会触发 Obsidian 的 vault.on('modify'|'create')。
// 这里只维护一张**明确的文件清单**（基础 9 个状态 JSON + 打开的批注块动态登记的 notes.json），
// 每秒用 adapter.stat 比 mtime 和 size，变了才发 workspace 事件 `link-brain:data-changed(path, info)`。
// 不扫目录、不轮询 RAW、插件卸载时停表清理，不留泄漏。
'use strict';

// 相对归档根的固定状态文件清单（GPT §3.3 的 8 个 + setup-run.json）
const BASE_STATUS_FILES = [
  'sync-status.json',
  'problems-summary.json',
  'comments-fill-status.json',
  'catalog-data.json',
  'catalog-search-index.json',
  'index-data.json',
  'bilibili-sync/last-sync.json',
  'bilibili-sync/pending-data.json',
  'setup-run.json',
];

const EVENT_NAME = 'link-brain:data-changed';
const DEFAULT_INTERVAL_MS = 1000;

function statSig(st) {
  if (!st || typeof st !== 'object') return null;
  const m = st.mtime ?? 0;
  const s = st.size ?? 0;
  return `${m}:${s}`;
}

module.exports = function createDataWatcher(plugin, opts = {}) {
  const intervalMs = Math.max(100, Number(opts.intervalMs) || DEFAULT_INTERVAL_MS);
  const setTimer = opts.setInterval || (typeof setInterval === 'function' ? setInterval : null);
  const clearTimer = opts.clearInterval || (typeof clearInterval === 'function' ? clearInterval : null);

  // fullPath -> { refs: number, sig: string | null | undefined, initialized: boolean }
  const entries = new Map();
  let timer = null;
  let polling = false;
  let stopped = false;

  const adapter = () => plugin?.app?.vault?.adapter;
  const workspace = () => plugin?.app?.workspace;

  async function statOne(fullPath) {
    const ad = adapter();
    if (!ad || typeof ad.stat !== 'function') return null;
    try { return await ad.stat(fullPath); } catch { return null; }
  }

  // 登记一个要盯的文件路径（引用计数：多个视图盯同一个 notes.json 时互不干扰）。
  // 返回注销函数；重复调注销幂等。
  function watch(fullPath) {
    const p = String(fullPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!p) return () => {};
    let rec = entries.get(p);
    if (rec) {
      rec.refs += 1;
    } else {
      rec = { refs: 1, sig: undefined, initialized: false };
      entries.set(p, rec);
      // 异步取一次基线，不因初始存在误发变更事件
      statOne(p).then(st => {
        if (!rec.initialized) {
          rec.sig = statSig(st);
          rec.initialized = true;
        }
      }).catch(() => {});
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = entries.get(p);
      if (!cur) return;
      cur.refs -= 1;
      if (cur.refs <= 0) entries.delete(p);
    };
  }

  async function pollOnce() {
    if (stopped || polling || !entries.size) return [];
    const ad = adapter();
    if (!ad || typeof ad.stat !== 'function') return [];
    polling = true;
    const changed = [];
    try {
      const snapshot = [...entries.entries()];
      const stats = await Promise.all(snapshot.map(([p]) => statOne(p)));
      if (stopped) return changed;
      const ws = workspace();
      for (let i = 0; i < snapshot.length; i++) {
        const [p, rec] = snapshot[i];
        if (!entries.has(p)) continue;   // 轮询途中被注销
        const st = stats[i];
        const next = statSig(st);
        if (!rec.initialized) {
          rec.sig = next;
          rec.initialized = true;
          continue;
        }
        if (next !== rec.sig) {
          rec.sig = next;
          const info = { path: p, exists: !!st, mtime: st?.mtime || 0, size: st?.size || 0 };
          changed.push(info);
          try { ws?.trigger?.(EVENT_NAME, p, info); } catch {}
        }
      }
    } finally {
      polling = false;
    }
    return changed;
  }

  function start() {
    if (timer) return false;
    stopped = false;
    // 登记基础 9 个状态文件（走 plugin.archivePath，自动跟布局和仓根）
    for (const rel of BASE_STATUS_FILES) {
      const full = typeof plugin.archivePath === 'function' ? plugin.archivePath(rel) : rel;
      watch(full);
    }
    // 立刻打一次基线，1 秒后开始比对
    pollOnce().catch(() => {});
    if (setTimer) {
      timer = setTimer(() => { pollOnce().catch(() => {}); }, intervalMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
    return true;
  }

  function stop() {
    stopped = true;
    if (timer) {
      try { if (clearTimer) clearTimer(timer); } catch {}
      timer = null;
    }
    entries.clear();
  }

  // 测试和诊断用：当前清单快照
  function list() {
    return [...entries.keys()];
  }

  return {
    EVENT_NAME,
    BASE_STATUS_FILES,
    watch,
    pollOnce,
    start,
    stop,
    detach: stop,
    list,
    get size() { return entries.size; },
    get running() { return !!timer; },
  };
};

module.exports.BASE_STATUS_FILES = BASE_STATUS_FILES;
module.exports.EVENT_NAME = EVENT_NAME;
module.exports.DEFAULT_INTERVAL_MS = DEFAULT_INTERVAL_MS;
