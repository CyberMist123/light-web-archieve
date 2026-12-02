// archive-layout.js — 1202：插件侧唯一的归档布局与归档根定义（对应后端 link_brain/layout.py）。
// 可见布局：_archive / _trash；隐藏布局：._archive / ._trash（附件在可见的 _attachments）。
// 其余插件模块一律经这里或 plugin.archiveRel() / plugin.archivePath() 取路径，不再手写目录名。
'use strict';

const VISIBLE = 'visible';
const HIDDEN = 'hidden';
const CONFLICT = 'conflict';
const DIRNAMES = {
  visible: { archive: '_archive', trash: '_trash' },
  hidden: { archive: '._archive', trash: '._trash' },
};
const ARCHIVE_NAMES = [DIRNAMES.visible.archive, DIRNAMES.hidden.archive];
const TRASH_NAMES = [DIRNAMES.visible.trash, DIRNAMES.hidden.trash];
const ATTACHMENTS_DIR = '_attachments';

function joinRel(root, sub) {
  const r = String(root || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const s = String(sub || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!r) return s;
  if (!s) return r;
  return r + '/' + s;
}

function defaultDir() {
  return DIRNAMES.visible.archive;
}

function defaultTrashDir() {
  return DIRNAMES.visible.trash;
}

function isArchiveHead(seg) {
  return ARCHIVE_NAMES.includes(seg);
}

function isTrashHead(seg) {
  return TRASH_NAMES.includes(seg);
}

function isInternalTop(seg) {
  return isArchiveHead(seg) || isTrashHead(seg) || seg === ATTACHMENTS_DIR;
}

function isArchiveRel(rel) {
  const s = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const head = s.split('/', 1)[0];
  return isArchiveHead(head) || isTrashHead(head);
}

function archivePath(archiveDir, sub = '') {
  const base = isArchiveHead(archiveDir) ? archiveDir : DIRNAMES.visible.archive;
  const s = String(sub || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!s) return base;
  const head = s.split('/', 1)[0];
  if (isArchiveHead(head)) {
    const tail = s.slice(head.length).replace(/^\/+/, '');
    return tail ? base + '/' + tail : base;
  }
  return base + '/' + s;
}

function trashPath(trashDir, sub = '') {
  const base = isTrashHead(trashDir) ? trashDir : DIRNAMES.visible.trash;
  const s = String(sub || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!s) return base;
  const head = s.split('/', 1)[0];
  if (isTrashHead(head)) {
    const tail = s.slice(head.length).replace(/^\/+/, '');
    return tail ? base + '/' + tail : base;
  }
  return base + '/' + s;
}

// 库相对路径打头的旧归档 / 回收站目录名换成当前布局的；其它路径原样。
function rebaseArchivePath(rel, archiveDir = DIRNAMES.visible.archive, trashDir = DIRNAMES.visible.trash) {
  const s = String(rel || '');
  if (!s) return s;
  const norm = s.replace(/\\/g, '/');
  const slash = norm.indexOf('/');
  const head = slash < 0 ? norm : norm.slice(0, slash);
  const rest = slash < 0 ? '' : norm.slice(slash);
  if (isArchiveHead(head)) return (isArchiveHead(archiveDir) ? archiveDir : DIRNAMES.visible.archive) + rest;
  if (isTrashHead(head)) return (isTrashHead(trashDir) ? trashDir : DIRNAMES.visible.trash) + rest;
  return norm;
}

// 从任意 URL（app://... / file://...）或路径提取归档相对路径：
// 返回 { archiveDir, tail, rel, source, sourceId, hidden } | null；拒绝含 . / .. 的段。
function extractArchiveRel(urlOrPath) {
  if (!urlOrPath || typeof urlOrPath !== 'string') return null;
  let p = urlOrPath.trim();
  if (!p || /^(data|blob):/i.test(p)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(p)) {
    const rawPath = p.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').split('?')[0].split('#')[0];
    let rawDec = rawPath;
    try { rawDec = decodeURIComponent(rawPath); } catch { return null; }
    if (rawDec.replace(/\\/g, '/').split('/').some(s => s === '..')) return null;
    try { p = new URL(p).pathname; } catch { return null; }
    try { p = decodeURIComponent(p); } catch { return null; }
  } else {
    p = p.split('?')[0].split('#')[0];
    try { p = decodeURIComponent(p); } catch {}
  }
  p = p.replace(/\\/g, '/');
  // 匹配段边界上的 _archive/ 或 ._archive/（支持最前面没有 / 的相对路径）
  const m = /(?:^|\/)(\.?_archive)\/(.+)$/.exec(p);
  if (!m) return null;
  const archiveDir = m[1];
  const tail = m[2];
  const segs = tail.split('/');
  if (!segs.length || segs.some(s => !s || s === '.' || s === '..')) return null;
  return {
    archiveDir,
    tail,
    rel: archiveDir + '/' + tail,
    source: segs[0] || '',
    sourceId: segs[1] || '',
    hidden: archiveDir === DIRNAMES.hidden.archive,
  };
}

// 兼容旧版检测（note-tools / main.src.js）：不把目录名写散在别的文件里
const _ARCHIVE_TOKEN_RE = /(?<![\w.-])\.?_archive\//;
const _LEGACY_DVJS_RE = /```dataviewjs\r?\n(?:(?!```)[\s\S])*?(?:\.?_archive\/|annotate-view\.js)/;
function hasArchiveToken(text) { return _ARCHIVE_TOKEN_RE.test(String(text || '')); }
function isLegacyDataviewBlock(text) { return _LEGACY_DVJS_RE.test(String(text || '')); }

// 异步检测某仓根的布局（走 adapter.exists，绝不依赖 getAbstractFileByPath）
async function detectLayout(adapter, root = '') {
  const exists = async rel => {
    if (!adapter || typeof adapter.exists !== 'function') return false;
    try { return !!(await adapter.exists(joinRel(root, rel))); } catch { return false; }
  };
  const [hasVisible, hasHidden] = await Promise.all([
    exists(DIRNAMES.visible.archive),
    exists(DIRNAMES.hidden.archive),
  ]);
  const layout = hasVisible && hasHidden ? CONFLICT : (hasHidden ? HIDDEN : VISIBLE);
  const dirs = layout === HIDDEN ? DIRNAMES.hidden : DIRNAMES.visible;
  return { layout, archiveDir: dirs.archive, trashDir: dirs.trash, hasVisible, hasHidden };
}

// 找 LWA 收藏库根：库根或一级子目录里有任意布局的 catalog-data.json 或归档目录
async function findCollectionRoot(adapter) {
  if (!adapter || typeof adapter.exists !== 'function') return '';
  const hasHere = async prefix => {
    for (const dir of ARCHIVE_NAMES) {
      if (await adapter.exists(joinRel(prefix, dir + '/catalog-data.json'))) return true;
    }
    return false;
  };
  const hasDirHere = async prefix => {
    for (const dir of ARCHIVE_NAMES) {
      if (await adapter.exists(joinRel(prefix, dir))) return true;
    }
    return false;
  };
  try {
    if (await hasHere('')) return '';
    const listed = typeof adapter.list === 'function' ? await adapter.list('/') : null;
    const folders = Array.isArray(listed && listed.folders) ? listed.folders : [];
    for (const d of folders) if (await hasHere(d)) return d;
    if (await hasDirHere('')) return '';
    for (const d of folders) if (await hasDirHere(d)) return d;
  } catch {}
  return '';
}

module.exports = {
  VISIBLE,
  HIDDEN,
  CONFLICT,
  DIRNAMES,
  ARCHIVE_NAMES,
  TRASH_NAMES,
  ATTACHMENTS_DIR,
  joinRel,
  defaultDir,
  defaultTrashDir,
  isArchiveHead,
  isTrashHead,
  isInternalTop,
  isArchiveRel,
  archivePath,
  trashPath,
  rebaseArchivePath,
  extractArchiveRel,
  hasArchiveToken,
  isLegacyDataviewBlock,
  detectLayout,
  findCollectionRoot,
};
