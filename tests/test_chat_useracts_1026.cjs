// 1026 作者：提问气泡底下一排小图标——复制 / 重来（退回到这一问再问一遍）/ 编辑（放回输入框，发送时从这一问重来）
'use strict';
const assert = require('node:assert/strict');
const { tick, makePlugin, openChat } = require('./_fake_L2.cjs');

(async () => {
  const P = makePlugin();
  const C = await openChat({ plugin: P });
  await C.ask('第一问');
  await C.ask('第二问');
  assert.equal(C.saved().turns.length, 4);
  const acts = i => C.qa('.lbchat-user')[i].querySelectorAll('.lbchat-uact');
  assert.deepEqual(acts(0).map(b => b.getAttribute('aria-label').slice(0, 2)), ['复制', '重来', '编辑']);
  assert.ok(!C.qa('.lbchat-user')[0].querySelector('.lbchat-user-edit'), '气泡里不再放「编辑」');
  // 重来第二问：退回到它之前，用同一句话再问一遍
  const n = P.calls.asks.length;
  await acts(1)[1].onclick({ stopPropagation() {} }); await tick(30);
  assert.equal(P.calls.asks.length, n + 1); assert.equal(P.calls.asks.at(-1).question, '第二问');
  assert.deepEqual(C.saved().turns.filter(t => t.role === 'user').map(t => t.content), ['第一问', '第二问']);
  // 编辑第一问：放回输入框；改了发送 → 第一问和后面的都换掉
  acts(0)[2].onclick({ stopPropagation() {} });
  assert.equal(C.search.value, '第一问');
  await C.ask('第一问（改过）');
  assert.deepEqual(C.saved().turns.filter(t => t.role === 'user').map(t => t.content), ['第一问（改过）']);
  assert.equal(C.saved().turns.length, 2);
  // 编辑时有显式修改小条：Ctrl+A 清空文字不丢编辑态；点 × 或按 Escape 才取消编辑（不截断对话）
  await C.ask('第二个新问题');
  acts(0)[2].onclick({ stopPropagation() {} });
  assert.ok(!C.q('.lbchat-editchip').hidden, '进编辑态时显示「正在修改提问」小条');
  C.search.value = ''; C.search.oninput();
  assert.ok(!C.q('.lbchat-editchip').hidden, '清空文字重新打时不丢编辑态');
  C.q('.lbchat-editchip-x').onclick();
  assert.ok(C.q('.lbchat-editchip').hidden, '点 × 取消编辑态');
  await C.ask('另起一问');
  assert.equal(C.saved().turns.filter(t => t.role === 'user').length, 3);
  console.log('PASS chat useracts (1026): copy / rewind / edit under the bubble; rewind re-asks; edit replaces from that question; edit chip preserves edit across clear and cancels via ×');
})().catch(e => { console.error(e); process.exit(1); });
