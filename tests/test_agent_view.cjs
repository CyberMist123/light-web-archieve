// 1202 阶段 5 单测：机读版只读自定义视图（agent-view.js）
// 覆盖：MarkdownRenderer 阅读态与可选中、标签标题「<标题> · 机读版」、同时开多标签、
// 重启工作区 getState/setState 恢复（含布局迁移 rebase）、缺失文件友好提示、
// 拦截可见/隐藏两种布局的顶栏链接及 openLinkText 兜底、卸载还原。
'use strict';
const assert = require('assert');
const path = require('path');
const { makeDom, ROOT } = require('./_fakedom.cjs');

const PLUGIN_DIR = path.join(ROOT, 'obsidian-plugins', 'link-brain-actions');
const createAgentView = require(path.join(PLUGIN_DIR, 'agent-view.js'));

function makeTestEnv({ layout = 'hidden', files = {}, readyDelayMs = 0 } = {}) {
  const dom = makeDom();
  const D = dom.document;
  const archiveDir = layout === 'hidden' ? '._archive' : '_archive';
  const trashDir = layout === 'hidden' ? '._trash' : '_trash';
  const registeredViews = {};
  const leaves = [];
  const revealed = [];
  const notices = [];
  const origOpenCalls = [];
  const renderedCalls = [];
  let unloadedComps = 0;

  class Component {
    load() {}
    unload() { unloadedComps++; }
  }
  class ItemView {
    constructor(leaf) {
      this.leaf = leaf;
      this.contentEl = D.createElement('div');
    }
    async setState() {}
  }
  const obsidian = {
    ItemView,
    Component,
    MarkdownRenderer: {
      async render(_app, md, el, sourcePath) {
        renderedCalls.push({ md, sourcePath });
        const p = D.createElement('p');
        p.textContent = md;
        el.appendChild(p);
      },
    },
  };

  function makeLeaf() {
    const leaf = {
      view: null,
      viewState: null,
      headerUpdates: 0,
      updateHeader() { this.headerUpdates++; },
      getViewState() { return this.viewState; },
      async setViewState(vs) {
        this.viewState = vs;
        const factory = registeredViews[vs.type];
        assert.ok(factory, 'view type registered: ' + vs.type);
        this.view = factory(this);
        await this.view.onOpen();
        await this.view.setState(vs.state, {});
      },
    };
    leaves.push(leaf);
    return leaf;
  }

  const adapter = {
    exists: async p => Object.prototype.hasOwnProperty.call(files, p),
    read: async p => {
      if (!Object.prototype.hasOwnProperty.call(files, p)) throw new Error('ENOENT: ' + p);
      return files[p];
    },
    getResourcePath: p => 'app://local/V/' + p,
  };

  const origOpenLinkText = async (linktext, sourcePath, newLeaf) => {
    origOpenCalls.push({ linktext, sourcePath, newLeaf });
  };

  const workspace = {
    getLeavesOfType: type => leaves.filter(l => l.view && l.view.getViewType() === type),
    getLeaf: () => makeLeaf(),
    revealLeaf: leaf => revealed.push(leaf),
    openLinkText: origOpenLinkText,
    getActiveFile: () => null,
  };

  const cleanups = [];
  const plugin = {
    lbRoot: '',
    archiveLayout: layout,
    archiveDir,
    trashDir,
    _readyPromise: readyDelayMs ? new Promise(r => setTimeout(r, readyDelayMs)) : Promise.resolve(),
    app: { vault: { adapter }, workspace, metadataCache: { getFileCache: () => null } },
    registerView: (type, fn) => { registeredViews[type] = fn; },
    register: fn => cleanups.push(fn),
    notify: (msg, opts) => notices.push({ msg, opts }),
    lbPath: p => p,
  };

  const mod = createAgentView(obsidian, plugin, { document: D });
  mod.attach();
  return {
    dom, D, plugin, mod, leaves, revealed, notices, origOpenCalls, renderedCalls,
    origOpenLinkText, workspace, registeredViews,
    get unloadedComps() { return unloadedComps; },
    makeLeaf,
  };
}

async function run() {
  // 1. 隐藏布局：打开两份机读版（同时多标签）、标题格式、可选中只读、再点同一份复用标签
  {
    const env = makeTestEnv({
      layout: 'hidden',
      files: {
        '._archive/xiaohongshu/s1/derived/agent.md': '---\ntitle: 合成笔记甲\n---\n\n# 合成笔记甲\n\n正文内容甲',
        '._archive/bilibili/BV1synth01/derived/agent.md': '# 合成视频乙\n\n正文内容乙',
      },
    });
    const l1 = await env.mod.openAgentView('._archive/xiaohongshu/s1/derived/agent.md', { title: '合成笔记甲' });
    assert.ok(l1);
    assert.strictEqual(l1.view.getViewType(), 'link-brain-agent-view');
    assert.strictEqual(l1.view.getDisplayText(), '合成笔记甲 · 机读版');
    assert.strictEqual(l1.view.contentEl.style.userSelect, 'text');
    assert.ok(l1.view.contentEl.textContent.includes('只读 · 机读版'));
    assert.ok(l1.view.contentEl.textContent.includes('正文内容甲'));

    // 打开第二篇：不传 title 时自动从 H1 提取，同时保留两个标签页
    const l2 = await env.mod.openAgentView('._archive/bilibili/BV1synth01/derived/agent.md');
    assert.ok(l2 && l2 !== l1);
    assert.strictEqual(l2.view.getDisplayText(), '合成视频乙 · 机读版');
    assert.strictEqual(env.workspace.getLeavesOfType('link-brain-agent-view').length, 2);

    // 再点第一篇：聚焦已有标签，不重复开第三个
    const l1Again = await env.mod.openAgentView('._archive/xiaohongshu/s1/derived/agent.md');
    assert.strictEqual(l1Again, l1);
    assert.strictEqual(env.workspace.getLeavesOfType('link-brain-agent-view').length, 2);

    // 关闭标签释放渲染组件
    await l1.view.onClose();
    assert.strictEqual(env.unloadedComps, 1);
    env.mod.detach();
    console.log('ok  隐藏布局只读渲染、标题、多标签并存与卸载释放');
  }

  // 2. 重启恢复工作区（getState -> setState）+ 旧布局路径自动 rebase + 等 _readyPromise
  {
    const env = makeTestEnv({
      layout: 'hidden',
      readyDelayMs: 20,
      files: {
        '._archive/xiaohongshu/s2/derived/agent.md': '# 重启后恢复\n\n重启内容',
      },
    });
    const savedState = { path: '_archive/xiaohongshu/s2/derived/agent.md', title: '重启后恢复', itemId: 'xhs-s2' };
    const restoredLeaf = env.makeLeaf();
    await restoredLeaf.setViewState({ type: 'link-brain-agent-view', active: true, state: savedState });
    assert.strictEqual(restoredLeaf.view.getDisplayText(), '重启后恢复 · 机读版');
    assert.strictEqual(restoredLeaf.view.getState().path, '._archive/xiaohongshu/s2/derived/agent.md');
    assert.ok(restoredLeaf.view.contentEl.textContent.includes('重启内容'));
    env.mod.detach();
    console.log('ok  重启工作区恢复（含旧路径 rebase 与 _readyPromise 等待）');
  }

  // 3. 文件不存在：友好提示、不抛错、不调 openLinkText
  {
    const env = makeTestEnv({ layout: 'hidden', files: {} });
    const l = await env.mod.openAgentView('._archive/xiaohongshu/missing1/derived/agent.md', { title: '不存在的篇' });
    assert.ok(l);
    assert.strictEqual(l.view.getDisplayText(), '不存在的篇 · 机读版');
    assert.ok(l.view.contentEl.querySelector('.lb-agent-empty'), '渲染友好缺失提示');
    assert.strictEqual(env.origOpenCalls.length, 0, '绝不调 openLinkText');
    env.mod.detach();
    console.log('ok  缺失机读版友好提示、不抛错、不建空文件');
  }

  // 4. 统一拦截可见 & 隐藏两种布局的顶栏点击 + openLinkText 兜底拦截与卸载还原
  {
    const env = makeTestEnv({
      layout: 'visible',
      files: {
        '_archive/xiaohongshu/v1/derived/agent.md': '# 可见布局篇\n\n可见正文',
      },
    });
    const aVis = env.D.createElement('a');
    aVis.className = 'internal-link';
    aVis.setAttribute('data-href', '_archive/xiaohongshu/v1/derived/agent.md');
    aVis.setAttribute('data-lb-title', '可见布局篇');
    env.D.body.appendChild(aVis);

    let prevented = false, stopped = false;
    aVis.dispatchEvent({
      type: 'click',
      bubbles: true,
      target: aVis,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
      stopImmediatePropagation() {},
    });
    await new Promise(r => setImmediate(r));
    assert.strictEqual(prevented, true);
    assert.strictEqual(stopped, true);
    assert.strictEqual(env.workspace.getLeavesOfType('link-brain-agent-view').length, 1);
    assert.strictEqual(env.workspace.getLeavesOfType('link-brain-agent-view')[0].view.getDisplayText(), '可见布局篇 · 机读版');
    assert.strictEqual(env.origOpenCalls.length, 0);

    // 隐藏布局顶栏 <a class="lb-agent-link" data-lb-agent="..."> + 键盘 Enter 同样拦截
    const envHid = makeTestEnv({
      layout: 'hidden',
      files: { '._archive/xiaohongshu/h1/derived/agent.md': '# 隐藏顶栏篇\n\n内容' },
    });
    const aHid = envHid.D.createElement('a');
    aHid.className = 'lb-agent-link';
    aHid.setAttribute('data-lb-agent', '._archive/xiaohongshu/h1/derived/agent.md');
    aHid.setAttribute('data-lb-title', '隐藏顶栏篇');
    envHid.D.body.appendChild(aHid);
    let hidPrev = false;
    aHid.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      bubbles: true,
      target: aHid,
      preventDefault() { hidPrev = true; },
      stopPropagation() {},
      stopImmediatePropagation() {},
    });
    await new Promise(r => setImmediate(r));
    assert.strictEqual(hidPrev, true);
    assert.strictEqual(envHid.workspace.getLeavesOfType('link-brain-agent-view').length, 1);
    assert.strictEqual(envHid.workspace.getLeavesOfType('link-brain-agent-view')[0].view.getDisplayText(), '隐藏顶栏篇 · 机读版');
    envHid.mod.detach();

    // 直接调 workspace.openLinkText：agent.md 转自定义视图；隐藏路径被拦；普通可见笔记放行
    await env.workspace.openLinkText('_archive/xiaohongshu/v1/derived/agent.md', '', false);
    assert.strictEqual(env.origOpenCalls.length, 0);
    await env.workspace.openLinkText('._archive/xiaohongshu/v1/meta.json', '', false);
    assert.strictEqual(env.origOpenCalls.length, 0);
    await env.workspace.openLinkText('Web/Xiaohongshu/正常笔记.md', '', false);
    assert.strictEqual(env.origOpenCalls.length, 1);

    // 卸载后还原 openLinkText
    env.mod.detach();
    assert.strictEqual(env.workspace.openLinkText, env.origOpenLinkText);
    console.log('ok  可见/隐藏布局统一拦截与 openLinkText 安全兜底/还原');
  }

  console.log('PASS agent-view unit tests (4/4)');
}

run().catch(e => { console.error(e); process.exit(1); });
