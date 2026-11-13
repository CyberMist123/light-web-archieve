'use strict';
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { parseSums, patchBackendRelease } = require('../tools/patch_release_hashes.cjs');

const W_SHA = 'a'.repeat(64);
const L_SHA = 'b'.repeat(64);
const S_SHA = 'c'.repeat(64);
const SUMS = [
  `${W_SHA}  link_brain-0.2.6-py3-none-any.whl`,
  `${S_SHA}  link_brain-0.2.6.tar.gz`,
  `${L_SHA} *dist/requirements.lock`,
].join('\n');

const parsed = parseSums(SUMS, '0.2.6');
assert.equal(parsed.wheelSha256, W_SHA);
assert.equal(parsed.lockSha256, L_SHA);

assert.throws(() => parseSums(SUMS, '0.2.7'), /没找到 link_brain-0\.2\.7/);
assert.throws(() => parseSums(`${W_SHA}  link_brain-0.2.6-py3-none-any.whl`, '0.2.6'), /没找到 requirements\.lock/);
assert.throws(() => parseSums(SUMS, 'bad ver'), /版本号不合法/);

const realSrc = fs.readFileSync(path.resolve(__dirname, '../obsidian-plugins/link-brain-actions/backend-install.js'), 'utf8');
const patched = patchBackendRelease(realSrc, { version: '0.2.6', repo: 'Example/lwa', sumsText: SUMS });
assert.match(patched.text, /version: '0\.2\.6'/);
assert.match(patched.text, new RegExp(`wheelUrl: 'https://github\\.com/Example/lwa/releases/download/v0\\.2\\.6/link_brain-0\\.2\\.6-py3-none-any\\.whl'`));
assert.match(patched.text, new RegExp(`wheelSha256: '${W_SHA}'`));
assert.match(patched.text, new RegExp(`lockSha256: '${L_SHA}'`));

console.log('PASS test_release_patch_1114: SHA256SUMS parse + BACKEND_RELEASE patch');
