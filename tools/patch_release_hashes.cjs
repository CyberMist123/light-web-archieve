#!/usr/bin/env node
// 发版回填脚本（1114）：python-release.yml 打出 wheel + requirements.lock + SHA256SUMS 后，
// 把当次标签的版本号和真实 sha256 自动写进 backend-install.js 的 BACKEND_RELEASE，随后再 npm run build 出挂进 Release 的 main.js，
// 解开「打标签前还不知道 lock 哈希、挂上去的 main.js 却指向旧版后端」的死锁。
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_TARGET = path.join(ROOT, 'obsidian-plugins', 'link-brain-actions', 'backend-install.js');
const DEFAULT_REPO = 'CyberMist123/light-web-archieve';

function parseSums(sumsText, version) {
  if (!/^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$/.test(String(version || ''))) {
    throw new Error(`版本号不合法：${version}`);
  }
  const wheelName = `link_brain-${version}-py3-none-any.whl`;
  let wheelSha256 = '';
  let lockSha256 = '';
  for (const raw of String(sumsText || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!m) continue;
    const sha = m[1].toLowerCase();
    const file = path.posix.basename(m[2].trim().replace(/\\/g, '/'));
    if (file === wheelName) wheelSha256 = sha;
    else if (file === 'requirements.lock') lockSha256 = sha;
  }
  if (!wheelSha256) throw new Error(`SHA256SUMS 里没找到 ${wheelName}`);
  if (!lockSha256) throw new Error('SHA256SUMS 里没找到 requirements.lock');
  return { wheelName, wheelSha256, lockSha256 };
}

function patchBackendRelease(srcText, { version, repo = DEFAULT_REPO, sumsText }) {
  const { wheelName, wheelSha256, lockSha256 } = parseSums(sumsText, version);
  const base = `https://github.com/${repo}/releases/download/v${version}`;
  const block = [
    'const BACKEND_RELEASE = {',
    `  version: '${version}',`,
    `  wheelUrl: '${base}/${wheelName}',`,
    `  wheelSha256: '${wheelSha256}',`,
    `  lockUrl: '${base}/requirements.lock',`,
    `  lockSha256: '${lockSha256}',`,
    '};',
  ].join('\n');
  const rx = /const BACKEND_RELEASE = \{[\s\S]*?\n\};/;
  if (!rx.test(srcText)) throw new Error('backend-install.js 里没找到 BACKEND_RELEASE 常量块');
  return { text: srcText.replace(rx, block), version, wheelSha256, lockSha256, wheelUrl: `${base}/${wheelName}`, lockUrl: `${base}/requirements.lock` };
}

function main(argv = process.argv.slice(2)) {
  const arg = name => {
    const idx = argv.indexOf(name);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : '';
  };
  const version = arg('--version');
  const sumsPath = arg('--sums');
  const repo = arg('--repo') || DEFAULT_REPO;
  const target = arg('--target') ? path.resolve(arg('--target')) : DEFAULT_TARGET;
  if (!version || !sumsPath) {
    throw new Error('用法：node tools/patch_release_hashes.cjs --version <x.y.z> --sums <SHA256SUMS> [--repo owner/repo] [--target backend-install.js]');
  }
  const sumsText = fs.readFileSync(sumsPath, 'utf8');
  const srcText = fs.readFileSync(target, 'utf8');
  const res = patchBackendRelease(srcText, { version, repo, sumsText });
  fs.writeFileSync(target, res.text, 'utf8');
  console.log(`已回填 BACKEND_RELEASE v${res.version}（wheel=${res.wheelSha256.slice(0, 12)}… lock=${res.lockSha256.slice(0, 12)}…）`);
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message || e); process.exit(1); }
}

module.exports = { parseSums, patchBackendRelease };
