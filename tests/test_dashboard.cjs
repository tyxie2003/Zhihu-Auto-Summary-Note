/* node --test tests/test_dashboard.cjs
 * Executes the unmodified dashboard in a VM. The small DOM double below supports
 * only selectors and events used by this page; it is not a layout/browser test.
 * Every fetch and timer is controlled locally. No dependencies or network access.
 */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '../static/app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../static/index.html'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function pageDouble() {
  let doc;
  const descendants = el => el.children.flatMap(child => [child, ...descendants(child)]);
  function matches(el, selector) {
    return selector.split(',').some(part => {
      const s = part.trim();
      if (s === '[data-tab]') return 'tab' in el.dataset;
      if (s === '.menu-panel button' || s === '.menu-panel a') return el.tag === s.split(' ')[1] && !!el.parent?.closest('.menu-panel');
      if (s === '.dropdown[open]') return el.classList.contains('dropdown') && el.open;
      if (/^\.[\w-]+$/.test(s)) return el.classList.contains(s.slice(1));
      if (['summary', 'button', 'a'].includes(s)) return el.tag === s;
      throw new Error(`The dashboard fixture does not implement selector: ${s}`);
    });
  }
  class Element {
    constructor(tag, text = '') {
      this.tag = tag; this.children = []; this.parent = null; this.dataset = {};
      this.attributes = {}; this.handlers = new Map(); this.value = ''; this.disabled = false;
      this._text = String(text); this._open = false; this.classes = new Set();
      this.classList = {
        add: (...names) => names.forEach(name => this.classes.add(name)),
        remove: (...names) => names.forEach(name => this.classes.delete(name)),
        contains: name => this.classes.has(name),
        toggle: (name, force) => { const on = force ?? !this.classes.has(name); on ? this.classes.add(name) : this.classes.delete(name); return on; }
      };
    }
    get className() { return [...this.classes].join(' '); }
    set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set textContent(value) { this.replaceChildren(); this._text = String(value); }
    get isConnected() { return this === doc || !!this.parent?.isConnected; }
    get open() { return this._open; }
    set open(value) { if (this._open !== !!value) { this._open = !!value; this.emit('toggle'); } }
    get offsetHeight() { return 120; }
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
    appendChild(child) { this.append(child); return child; }
    replaceChildren(...children) { this.children.forEach(child => { child.parent = null; }); this.children = []; this._text = ''; this.append(...children); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    removeAttribute(name) { delete this.attributes[name]; }
    querySelectorAll(selector) { return descendants(this).filter(child => matches(child, selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    closest(selector) { for (let el = this; el; el = el.parent) if (matches(el, selector)) return el; return null; }
    addEventListener(type, handler) { if (!this.handlers.has(type)) this.handlers.set(type, []); this.handlers.get(type).push(handler); }
    emit(type, bubbles = false) {
      const event = {target: this, currentTarget: this, preventDefault() { this.defaultPrevented = true; }};
      for (let el = this; el; el = bubbles ? el.parent : null) {
        event.currentTarget = el;
        for (const handler of el.handlers.get(type) || []) handler(event);
      }
      return event;
    }
    click() {
      if (this.disabled) return;
      const event = this.emit('click', true);
      if (this.tag === 'summary' && !event.defaultPrevented) this.parent.open = !this.parent.open;
    }
    focus() { doc.activeElement = this; }
    showModal() { this.open = true; }
    close() { this.open = false; this.emit('close'); }
    getBoundingClientRect() { return {top: 100, bottom: 120}; }
  }
  doc = new Element('#document'); doc.body = new Element('body'); doc.append(doc.body);
  doc.hidden = false; doc.activeElement = doc.body;
  const ids = new Map();
  // Flat static controls are sufficient; dynamic note/menu trees are built by app.js itself.
  for (const [, tag, attrs] of html.matchAll(/<([a-z][\w-]*)\b([^>]*)>/gi)) {
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    const tab = attrs.match(/\bdata-tab="([^"]+)"/)?.[1];
    if (!id && !tab) continue;
    const el = new Element(tag); el.id = id || ''; el.className = attrs.match(/\bclass="([^"]*)"/)?.[1] || '';
    if (tab) el.dataset.tab = tab;
    if (id) ids.set(id, el);
    doc.body.append(el);
  }
  doc.getElementById = id => { assert(ids.has(id), `Missing fixture control: ${id}`); return ids.get(id); };
  doc.createElement = tag => new Element(tag);
  doc.createTextNode = text => new Element('#text', text);
  ids.get('filter').value = 'all';
  const summary = new Element('summary'), panel = new Element('div'); panel.className = 'menu-panel';
  ids.get('library-menu').append(summary, panel);
  return {doc, get: id => doc.getElementById(id)};
}

function note(id, status = 'done') {
  return {id, status, title: `标题 ${id}`, summary_title: status === 'done' ? `笔记 ${id}` : '',
    summary: status === 'done' ? `观点 ${id}` : '', thought: `思考 ${id}`, author: `作者 ${id}`,
    url: `https://www.zhihu.com/question/100/answer/${id}`, text: `正文 ${id}`, warnings: [],
    complete: status !== 'incomplete', captured_date: '2026-12-26', category: '其他', category_manual: false};
}
const baseline = () => [note('101'), note('102', 'pending'), note('103', 'incomplete'), note('104', 'existing')];
const categories = ['学习科研', '职场工作', '心理成长', '人际关系', '生活健康', '财经', '科技', '社会人文', '其他'];
function snapshot(notes) {
  const stats = {total: notes.length, done: 0, pending: 0, incomplete: 0, existing: 0, queued: 0, summarizing: 0, error: 0};
  for (const n of notes) stats[n.status]++;
  stats.pending += stats.queued + stats.summarizing;
  return {notes: structuredClone(notes), categories, stats, settings: {has_api_key: true, model: 'fixture-model', auto_summarize: false}};
}
async function dashboard(notes = baseline()) {
  const {doc, get} = pageDouble();
  const calls = [], polls = [], confirmations = [];
  let allowConfirm = true;
  const win = {innerHeight: 800, addEventListener() {}, confirm(message) { confirmations.push(message); return allowConfirm; }};
  const context = vm.createContext({document: doc, window: win, URL, URLSearchParams, Blob,
    location: {hash: '', pathname: '/', search: ''}, history: {replaceState() {}},
    localStorage: {getItem: key => key === 'zn_dashboard_token' ? 'fixture-token' : null, setItem() {}},
    setTimeout() { return 1; }, clearTimeout() {}, setInterval(callback) { polls.push(callback); return polls.length; },
    fetch(url, options) {
      let resolve, reject;
      const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
      calls.push({url, options, reject, reply(data, status = 200) {
        const copy = structuredClone(data);
        resolve({ok: status >= 200 && status < 300, status, json: async () => copy});
      }});
      return promise;
    }
  });
  vm.runInContext(app, context, {filename: 'static/app.js'});
  assert.equal(calls[0].url, '/api/state'); calls[0].reply(snapshot(notes)); await flush();
  const cards = () => get('notes-list').querySelectorAll('.note');
  const card = id => { const found = cards().find(el => el.dataset.noteId === id); assert(found, `Missing note ${id}`); return found; };
  const action = (id, label) => { const found = card(id).querySelectorAll('button').find(el => el.textContent === label); assert(found, `Missing action ${label}`); return found; };
  return {doc, get, calls, confirmations, cards, card, action,
    ids: () => cards().map(el => el.dataset.noteId).sort(),
    confirm: value => { allowConfirm = value; },
    open(id) { const menu = card(id).querySelector('.dropdown'); if (!menu.open) menu.querySelector('summary').click(); return menu; },
    remove(id) { this.open(id); action(id, '删除笔记').click(); },
    writes: () => calls.filter(call => call.url === '/api/note/delete'),
    categoryWrites: () => calls.filter(call => call.url === '/api/note/category'),
    categorize(id, category) {
      this.open(id); const select = card(id).querySelector('.note-category-select');
      select.value = category; select.emit('change', true); return select;
    },
    poll() { const count = calls.length; polls[0](); return calls.length > count ? calls.at(-1) : null; }
  };
}
function countIs(h, id, value) { assert.equal(h.get(id).textContent, String(value), id); }

test('取消删除：真实菜单事件不发 POST，笔记和焦点保留', async () => {
  const h = await dashboard(); h.confirm(false);
  const menu = h.open('101'), trigger = menu.querySelector('summary');
  h.action('101', '删除笔记').click(); await flush();
  assert.equal(h.writes().length, 0); assert.equal(h.confirmations.length, 1);
  assert.match(h.confirmations[0], /笔记 101/); assert.equal(menu.open, false);
  assert.deepEqual(h.ids(), ['101', '102', '103', '104']); countIs(h, 'total-count', 4);
  assert.equal(h.doc.activeElement, trigger);
});

test('标题默认折叠，点击只展开当前条目，原文保留独立入口', async () => {
  const h = await dashboard();
  for (const card of h.cards()) {
    const title = card.querySelector('.note-title'), detail = card.querySelector('.note-detail');
    assert.equal(title.tag, 'button'); assert.equal(title.href, undefined);
    assert.equal(title.attributes['aria-expanded'], 'false'); assert.equal(detail.hidden, true);
    assert.equal(title.attributes['aria-controls'], detail.id);
    assert.equal(card.querySelector('.note-colon').hidden, true);
  }
  const card = h.card('101'), title = card.querySelector('.note-title'), detail = card.querySelector('.note-detail');
  title.click();
  assert.equal(title.attributes['aria-expanded'], 'true'); assert.equal(detail.hidden, false);
  assert.equal(card.querySelector('.note-colon').hidden, false);
  assert(detail.textContent.includes('观点 101')); assert(detail.textContent.includes('思考 101'));
  assert.equal(detail.querySelector('a').href, note('101').url);
  assert.equal(detail.querySelector('a').target, '_blank');
  assert.equal(h.card('102').querySelector('.note-detail').hidden, true);
  title.click(); assert.equal(detail.hidden, true); assert.equal(h.calls.length, 1);
});

test('展开状态在轮询、搜索和分类筛选后保留，内容更新仍可见', async () => {
  const notes = baseline(); notes[0].category = '学习科研'; notes[1].category = '职场工作';
  const h = await dashboard(notes); h.card('101').querySelector('.note-title').click();
  h.get('category-filter').value = '职场工作'; h.get('category-filter').emit('change');
  assert.deepEqual(h.ids(), ['102']); countIs(h, 'visible-count', '1 / 4 条');
  const updated = structuredClone(notes); updated[0].summary = '更新后的摘要';
  h.poll().reply(snapshot(updated)); await flush();
  assert.equal(h.get('category-filter').value, '职场工作'); assert.deepEqual(h.ids(), ['102']);
  h.get('clear-filters').click();
  assert.equal(h.card('101').querySelector('.note-detail').hidden, false);
  assert(h.card('101').querySelector('.note-detail').textContent.includes('更新后的摘要'));
  h.get('search').value = '102'; h.get('search').emit('input'); assert.deepEqual(h.ids(), ['102']);
  h.get('clear-filters').click(); assert.equal(h.card('101').querySelector('.note-detail').hidden, false);
  assert.equal(h.get('clear-filters').classList.contains('hidden'), true);
  assert.equal(h.doc.activeElement, h.get('search'));
});

test('全部展开和折叠覆盖筛选外条目，删除后同 ID 重采默认折叠', async () => {
  const h = await dashboard();
  h.get('search').value = '101'; h.get('search').emit('input'); h.get('expand-all').click();
  h.get('clear-filters').click(); assert(h.cards().every(card => !card.querySelector('.note-detail').hidden));
  h.get('collapse-all').click(); assert(h.cards().every(card => card.querySelector('.note-detail').hidden));
  h.card('101').querySelector('.note-title').click(); h.remove('101');
  h.writes()[0].reply({ok: true, state: snapshot(baseline().slice(1))}); await flush();
  h.poll().reply(snapshot(baseline())); await flush();
  assert.equal(h.card('101').querySelector('.note-detail').hidden, true);
});

test('分类与状态、搜索组合筛选，无结果时可一键恢复全部笔记', async () => {
  const notes = baseline(); notes[0].category = notes[1].category = '学习科研';
  const h = await dashboard(notes);
  assert.equal(h.get('category-filter').children.find(option => option.value === '学习科研').textContent, '学习科研 (2)');
  h.get('category-filter').value = '学习科研'; h.get('category-filter').emit('change');
  assert.deepEqual(h.ids(), ['101', '102']); countIs(h, 'visible-count', '2 / 4 条');
  h.get('filter').value = 'pending'; h.get('filter').emit('change'); assert.deepEqual(h.ids(), ['102']);
  h.get('search').value = '不存在的关键词'; h.get('search').emit('input'); assert.deepEqual(h.ids(), []);
  const reset = h.get('notes-list').querySelectorAll('button').find(button => button.textContent === '清除筛选');
  assert(reset); reset.click(); assert.deepEqual(h.ids(), ['101', '102', '103', '104']);
  assert.equal(h.get('search').value, ''); assert.equal(h.get('filter').value, 'all');
  assert.equal(h.get('category-filter').value, 'all'); countIs(h, 'visible-count', '4 / 4 条');
});

test('手动分类立即更新并保护慢轮询，自动分类可以恢复，展开状态保留', async () => {
  const h = await dashboard(); h.card('101').querySelector('.note-title').click(); const oldPoll = h.poll();
  h.categorize('101', '学习科研'); const write = h.categoryWrites()[0];
  assert.equal(write.options.method, 'POST'); assert.deepEqual(JSON.parse(write.options.body), {id: '101', category: '学习科研'});
  assert.equal(write.options.headers['X-ZN-Token'], 'fixture-token');
  const manual = baseline(); manual[0].category = '学习科研'; manual[0].category_manual = true;
  write.reply({ok: true, state: snapshot(manual)}); await flush();
  oldPoll.reply(snapshot(baseline())); await flush();
  assert.equal(h.card('101').querySelector('.note-category-select').value, '学习科研');
  assert.equal(h.card('101').querySelector('.note-detail').hidden, false);
  assert(h.card('101').querySelector('.note-meta').textContent.includes('学习科研 · 手动分类'));
  assert.equal(h.get('category-filter').children.find(option => option.value === '学习科研').textContent, '学习科研 (1)');
  h.categorize('101', ''); assert.deepEqual(JSON.parse(h.categoryWrites()[1].options.body), {id: '101', category: ''});
  h.categoryWrites()[1].reply({ok: true, state: snapshot(baseline())}); await flush();
  assert.equal(h.card('101').querySelector('.note-category-select').value, '');
  assert(h.card('101').querySelector('.note-meta').textContent.includes('其他 · 自动分类'));
  assert.equal(h.card('101').querySelector('.note-detail').hidden, false);
});

test('分类失败恢复原选择和数据，解除操作锁后可以重试', async () => {
  const notes = baseline(); notes[0].category = '科技'; notes[0].category_manual = true;
  const h = await dashboard(notes), select = h.categorize('101', '财经');
  h.categoryWrites()[0].reply({error: '测试：分类未保存'}, 500); await flush();
  assert.equal(select.value, '科技'); assert.equal(h.get('toast').textContent, '测试：分类未保存');
  assert(h.card('101').querySelector('.note-meta').textContent.includes('科技 · 手动分类'));
  assert(h.cards().every(card => !card.querySelector('.delete-note').disabled && !card.querySelector('.note-category-select').disabled));
  h.categorize('101', '财经'); assert.equal(h.categoryWrites().length, 2);
  const updated = structuredClone(notes); updated[0].category = '财经';
  h.categoryWrites()[1].reply({ok: true, state: snapshot(updated)}); await flush();
  assert.equal(h.card('101').querySelector('.note-category-select').value, '财经');
});

test('分类和删除互相锁定，重绘保留锁，同时保留另一条笔记的编辑草稿', async () => {
  const h = await dashboard(); h.categorize('101', '科技');
  h.action('102', '删除笔记').emit('click', true);
  h.categorize('102', '财经'); assert.equal(h.categoryWrites().length, 1); assert.equal(h.writes().length, 0);
  const next = baseline(); next[2].title = '其他更新';
  h.get('collapse-all').click(); h.poll().reply(snapshot(next)); await flush();
  assert(h.cards().every(card => card.querySelector('.delete-note').disabled && card.querySelector('.note-category-select').disabled));
  h.action('102', '手动写笔记').click(); h.get('edit-summary').value = '未提交草稿'; h.get('edit-summary').focus();
  next[0].category = '科技'; next[0].category_manual = true;
  h.categoryWrites()[0].reply({ok: true, state: snapshot(next)}); await flush();
  assert.equal(h.get('edit-dialog').open, true); assert.equal(h.get('edit-summary').value, '未提交草稿');
  assert.equal(h.doc.activeElement, h.get('edit-summary')); h.get('cancel-edit').click();
  h.remove('101'); h.categorize('102', '财经'); assert.equal(h.categoryWrites().length, 1);
  assert.equal(h.card('102').querySelector('.note-category-select').value, '');
  h.writes()[0].reply({ok: true, state: snapshot(next.slice(1))}); await flush();
  assert(h.cards().every(card => !card.querySelector('.note-category-select').disabled));
});

test('成功删除：只删目标，立即更新列表、各项计数、导出和空列表状态', async () => {
  const h = await dashboard(); let remaining = baseline();
  assert.equal(h.get('export-md').disabled, false);
  for (const id of ['101', '102', '103', '104']) {
    h.remove(id);
    const write = h.writes().at(-1);
    assert.equal(write.options.method, 'POST'); assert.deepEqual(JSON.parse(write.options.body), {id});
    assert.equal(write.options.headers['X-ZN-Token'], 'fixture-token');
    remaining = remaining.filter(n => n.id !== id);
    write.reply({ok: true, state: snapshot(remaining)}); await flush();
    assert.deepEqual(h.ids(), remaining.map(n => n.id)); countIs(h, 'total-count', remaining.length);
    for (const status of ['done', 'pending', 'incomplete', 'existing']) countIs(h, `stat-${status}`, remaining.filter(n => n.status === status).length);
    assert.equal(h.get('export-md').disabled, !remaining.some(n => n.status === 'done'));
    assert.equal(h.get('export-json').disabled, remaining.length === 0);
    assert.equal(h.get('export-chat').disabled, !remaining.some(n => !['done', 'existing'].includes(n.status)));
    assert.equal(h.get('summarize-all').disabled, !remaining.some(n => n.status === 'pending'));
    assert.equal(h.get('empty').classList.contains('hidden'), remaining.length > 0);
    assert.equal(h.get('reading-hint').classList.contains('hidden'), remaining.length === 0);
    assert.equal(h.doc.activeElement, h.get('search'));
  }
  assert.equal(h.calls.filter(call => call.url === '/api/state').length, 1, 'Deletion response must update the UI without waiting for another poll');
});

test('删除失败保留正文、笔记和计数，解除操作锁后可以重试', async () => {
  const h = await dashboard(); h.remove('101');
  h.writes()[0].reply({error: '测试：暂时无法删除'}, 500); await flush();
  assert.deepEqual(h.ids(), ['101', '102', '103', '104']); countIs(h, 'total-count', 4);
  assert(h.card('101').textContent.includes('观点 101')); assert(h.card('101').textContent.includes('思考 101'));
  assert.equal(h.get('toast').textContent, '测试：暂时无法删除');
  assert(h.cards().every(card => !card.querySelector('.delete-note').disabled));
  h.remove('101'); assert.equal(h.writes().length, 2);
  h.writes()[1].reply({ok: true, state: snapshot(baseline().slice(1))}); await flush();
  assert.deepEqual(h.ids(), ['102', '103', '104']); countIs(h, 'total-count', 3);
});

test('删除前的慢轮询成功响应不能复活笔记；之后同 ID 的新采集仍可显示', async () => {
  const h = await dashboard(); const oldPoll = h.poll();
  assert.equal(h.poll(), null, 'The dashboard should keep state reads single-flight');
  h.remove('101'); h.writes()[0].reply({ok: true, state: snapshot(baseline().slice(1))}); await flush();
  oldPoll.reply(snapshot(baseline())); await flush();
  assert.deepEqual(h.ids(), ['102', '103', '104']); countIs(h, 'total-count', 3);
  assert.equal(h.get('connection-text').textContent, '本机已连接');
  const recaptured = note('101'); recaptured.summary = '同 ID 新采集的内容';
  h.poll().reply(snapshot([...baseline().slice(1), recaptured])); await flush();
  assert.deepEqual(h.ids(), ['101', '102', '103', '104']); countIs(h, 'total-count', 4);
  assert(h.card('101').textContent.includes(recaptured.summary));
  assert.equal(h.get('export-md').disabled, false);
});

for (const failure of ['403', 'network']) test(`删除前的慢轮询 ${failure} 错误不能覆盖成功后的连接状态`, async () => {
  const h = await dashboard(); const oldPoll = h.poll();
  h.remove('101'); h.writes()[0].reply({ok: true, state: snapshot(baseline().slice(1))}); await flush();
  if (failure === '403') oldPoll.reply({error: '旧请求失效'}, 403); else oldPoll.reject(new Error('旧连接中断'));
  await flush();
  assert.deepEqual(h.ids(), ['102', '103', '104']); countIs(h, 'total-count', 3);
  assert.equal(h.get('connection-text').textContent, '本机已连接');
  assert(h.get('connection').classList.contains('ok')); assert(h.get('auth-notice').classList.contains('hidden'));
  // A current failure must still be reported, rather than ignoring all future failures.
  h.poll().reply({error: '当前请求需要认证'}, 403); await flush();
  assert(h.get('connection').classList.contains('error')); assert(!h.get('auth-notice').classList.contains('hidden'));
});

test('删除处理中防重复、保护同条编辑/正文，并保留其他条目的编辑草稿', async () => {
  const h = await dashboard(); h.remove('101');
  const write = h.writes()[0];
  h.action('101', '删除笔记').click(); h.action('102', '删除笔记').click();
  // dispatchEvent can reach disabled controls; verify the handler's own guard too.
  h.action('102', '删除笔记').emit('click', true);
  assert.equal(h.writes().length, 1); assert.equal(h.confirmations.length, 1);
  h.action('101', '编辑笔记 / 我的思考').click(); h.action('101', '查看采集正文').click();
  assert.equal(h.get('edit-dialog').open, false); assert.equal(h.get('source-dialog').open, false);
  assert.equal(h.get('toast').textContent, '正在删除这条笔记。');
  const next = baseline(); next[1].title = '其他笔记有更新';
  h.poll().reply(snapshot(next)); await flush();
  assert(h.cards().every(card => card.querySelector('.delete-note').disabled), 'Rerendered buttons must retain the in-flight deletion lock');
  h.action('101', '编辑笔记 / 我的思考').click(); assert.equal(h.get('edit-dialog').open, false);
  h.action('102', '手动写笔记').click(); assert.equal(h.get('edit-dialog').open, true);
  h.get('edit-summary').value = '尚未提交的草稿'; h.get('edit-summary').focus();
  write.reply({ok: true, state: snapshot(next.slice(1))}); await flush();
  assert.deepEqual(h.ids(), ['102', '103', '104'], 'Deletion must render immediately even while another note dialog is open');
  assert.equal(h.get('edit-dialog').open, true); assert.equal(h.get('edit-summary').value, '尚未提交的草稿');
  assert.equal(h.doc.activeElement, h.get('edit-summary'));
  assert(h.cards().every(card => !card.querySelector('.delete-note').disabled));
  h.get('cancel-edit').click(); assert.equal(h.get('edit-dialog').open, false);
  assert.equal(h.doc.activeElement, h.get('search'), 'Detached menu triggers should fall back to a connected focus target');
});
