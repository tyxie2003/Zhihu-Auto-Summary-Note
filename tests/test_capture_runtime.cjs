/* node tests/test_capture_runtime.cjs
 * Runs the real userscript with controlled DOM, GM storage/transport and time.
 * These focused fixtures do not claim live Zhihu or Safari compatibility.
 */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../browser/zhihu-notes.user.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));
const answerUrl = id => `https://www.zhihu.com/question/100/answer/${id}`;

function clock() {
  let now = Date.parse('2026-12-26T20:00:00Z'), next = 0;
  const timers = new Map();
  const schedule = (fn, delay, every = 0) => { const id = ++next; timers.set(id, {fn, at: now + delay, every}); return id; };
  return {
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } },
    setTimeout: (fn, delay) => schedule(fn, delay), setInterval: (fn, delay) => schedule(fn, delay, delay),
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id),
    async advance(amount) {
      const end = now + amount;
      for (let steps = 0; ; steps++) {
        assert(steps < 2000, 'A script timer must not loop indefinitely');
        const entry = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry) break;
        const [id, timer] = entry; now = timer.at;
        if (timer.every) timer.at += timer.every; else timers.delete(id);
        timer.fn(); await flush();
      }
      now = end; await flush();
    }
  };
}

function control() {
  const handlers = new Map();
  return {hidden: false, checked: true, textContent: '', style: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = String(value); },
    removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(type, handler) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(handler); },
    emit(type) { for (const handler of handlers.get(type) || []) handler({target: this}); },
    click() { this.emit('click'); }, contains() { return false; }, appendChild() {}, remove() {}}
}

function documentFixture() {
  const listeners = new Map(), ui = new Map();
  for (const selector of ['.panel', '.toggle', 'input', '.note', '.count', ...['manual', 'sync', 'export', 'notebook', 'original'].map(name => `[data-action="${name}"]`)]) ui.set(selector, control());
  ui.get('.panel').hidden = true;
  const shadow = {querySelector: selector => { assert(ui.has(selector), `Unexpected panel selector: ${selector}`); return ui.get(selector); }, appendChild() {}};
  const doc = {
    cards: [], title: '测试问题 - 知乎', location: {href: 'https://www.zhihu.com/question/100'},
    defaultView: {getComputedStyle: node => ({display: node.hidden ? 'none' : 'block', visibility: 'visible'})},
    querySelectorAll(selector) { return selector.includes('.AnswerItem') ? this.cards.filter(card => card.isConnected) : []; },
    querySelector() { return null; },
    getElementById(id) { return this.host?.id === id ? this.host : null; },
    createElement() { return {...control(), attachShadow() { return shadow; }}; },
    addEventListener(type, handler) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(handler); },
    click(button, trusted = true) { for (const handler of listeners.get('click') || []) handler({target: button, isTrusted: trusted}); }
  };
  doc.documentElement = {appendChild(host) { doc.host = host; }};
  function card(id, {complete = true, liked = false} = {}) {
    const result = {id, present: true, complete, text: `正文 ${id}`, buttons: [], parentElement: null,
      get isConnected() { return this.present && doc.cards.includes(this); },
      matches(selector) { return selector.includes('.AnswerItem'); },
      contains(button) { return button.card === this && button.isConnected; },
      getAttribute() { return null; },
      querySelector(selector) { return selector === '.RichContent.is-collapsed' && !this.complete ? {} : null; },
      querySelectorAll(selector) {
        if (selector.startsWith('meta[itemprop="url"]')) return [child({getAttribute: () => answerUrl(this.id)})];
        if (selector === 'button' || selector === 'button,a') return this.buttons.filter(button => button.isConnected);
        if (selector === '.RichContent-inner .RichText') return [child({tagName: 'SPAN', childNodes: [{nodeType: 3, nodeValue: this.text}]})];
        if (selector === '.ContentItem-title') return [child({textContent: `问题 ${this.id}`})];
        return [];
      }
    };
    function child(values) {
      return {nodeType: 1, ownerDocument: doc, hidden: false, matches: () => false, getAttribute: () => null,
        closest: selector => selector.includes('.AnswerItem') ? result : null, ...values};
    }
    result.button = (active = false, comment = false) => {
      const button = {card: result, connected: true, liked: active, comment, disabled: false, ownerDocument: doc, hidden: false,
        get isConnected() { return this.connected && result.isConnected; },
        get textContent() { return this.liked ? '已赞同' : '赞同'; },
        getAttribute(name) { return name === 'aria-pressed' ? String(this.liked) : name === 'aria-label' ? '赞同' : null; },
        matches: selector => selector === '.VoteButton--up',
        closest(selector) { return selector === 'button' ? this : selector.includes('Comment') ? (this.comment ? {} : null) : selector.includes('.AnswerItem') ? result : null; },
        getClientRects() { return this.isConnected ? [{}] : []; }
      };
      button.classList = {contains: name => name === 'is-active' && button.liked};
      result.buttons.push(button); return button;
    };
    result.button(liked); return result;
  }
  return {doc, ui: selector => ui.get(selector), card};
}

function queued(id = '101', complete = true) {
  return {url: answerUrl(id), title: `问题 ${id}`, author: '', text: `正文 ${id}`, source: 'like',
    captured_at: '2026-12-26T19:00:00.000Z', captured_date: '2026-12-26', complete, warnings: [], _revision: 'fixture-1'};
}
async function start({paired = true, mode = 'ok', items = [], enabled = true, receipt = {}, storageError = false} = {}) {
  const page = documentFixture(), time = clock(), store = new Map([['zn:enabled', enabled]]), requests = [];
  for (const item of items) store.set(`zn:queue:answer:${item.url.split('/').at(-1)}:${item._revision}`, item);
  let transport = mode;
  const GM = {
    async getValue(key, fallback) { if (storageError) throw new Error('测试存储错误'); return store.has(key) ? store.get(key) : fallback; },
    async setValue(key, value) { store.set(key, value); }, async listValues() { return [...store.keys()]; }, async deleteValue(key) { store.delete(key); },
    xmlHttpRequest(options) {
      requests.push(options);
      if (transport === 'hang') return {abort() {}};
      if (transport === 'network') { queueMicrotask(() => options.onerror()); return {abort() {}}; }
      const payload = options.data ? JSON.parse(options.data) : null;
      const status = [401, 403].includes(transport) ? transport : transport === 'rejected' && payload ? 400 : 200;
      const body = status !== 200 ? {error: '测试素材未被接收'} : payload ? {ok: true, id: `answer:${payload.url.split('/').at(-1)}`, duplicate: false, status: payload.complete ? 'pending' : 'incomplete', ...receipt} : {ok: true};
      const response = {status, responseText: JSON.stringify(body)};
      queueMicrotask(() => options.onload(response));
      return Object.assign(Promise.resolve(response), {abort() {}}); // Both supported notification styles fire.
    }
  };
  const window = {}; window.top = window.self = window; window.open = () => {};
  const context = vm.createContext({window, document: page.doc, GM, URL, Blob, ...time,
    MutationObserver: class {observe() {} disconnect() {}}, console});
  const script = paired ? source.replaceAll('__ZN_PORT__', '45678').replaceAll('__ZN_CAPTURE_TOKEN__', 'fixture-token') : source;
  vm.runInContext(script, context, {filename: 'browser/zhihu-notes.user.js'}); await flush();
  return {...page, time, store, requests, setMode(value) { transport = value; },
    queue: () => [...store.entries()].filter(([key]) => key.startsWith('zn:queue:')),
    posts: () => requests.filter(request => request.method === 'POST').map(request => JSON.parse(request.data))};
}

for (const replacement of ['button', 'card']) test(`React replaces the ${replacement}: capture the same answer, never a neighboring liked answer`, async () => {
  const h = await start(), original = h.card('101'), neighbor = h.card('102', {liked: true});
  h.doc.cards = [original, neighbor]; h.doc.click(original.buttons[0]);
  if (replacement === 'button') { original.buttons[0].connected = false; original.button(true); }
  else { original.present = false; h.doc.cards = [neighbor, h.card('101', {liked: true})]; }
  await h.time.advance(1300);
  assert.equal(h.posts().length, 1); assert.equal(h.posts()[0].url, answerUrl('101'));
  assert.equal(h.posts()[0].text, '正文 101'); assert.equal(h.queue().length, 0);
});

test('A recycled card with another identity times out visibly; explicit manual capture recovers', async () => {
  const h = await start(), original = h.card('101'); h.doc.cards = [original];
  h.doc.click(original.buttons[0]); original.id = '102'; original.buttons[0].liked = true;
  await h.time.advance(8100);
  assert.equal(h.posts().length, 0); assert.equal(h.queue().length, 0);
  assert.match(h.ui('.toggle').textContent, /采集待确认/); assert.equal(h.ui('.panel').hidden, false);
  assert.match(h.ui('.note').textContent, /采集当前篇/); assert.equal(h.ui('[data-action="original"]').href, answerUrl('101'));
  h.doc.location.href = answerUrl('101'); h.doc.cards = [h.card('101', {liked: true})];
  h.ui('[data-action="manual"]').click(); await flush();
  assert.equal(h.posts().length, 1); assert.equal(h.posts()[0].source, 'manual');
});

test('Synthetic clicks, comments, an existing like and an explicit cancellation never enter the queue', async () => {
  const h = await start({paired: false}), card = h.card('101'); h.doc.cards = [card];
  h.doc.click(card.buttons[0], false); h.doc.click(card.button(false, true));
  card.buttons[0].liked = true; h.doc.click(card.buttons[0]);
  await h.time.advance(1500); assert.equal(h.queue().length, 0);
  card.buttons[0].liked = false; h.doc.click(card.buttons[0]); card.buttons[0].liked = true;
  await h.time.advance(400); h.doc.click(card.buttons[0]); // Cancel while the old UI still looks liked.
  await h.time.advance(2000); assert.equal(h.queue().length, 0); assert.equal(h.posts().length, 0);
});

for (const mode of ['unpaired', 'network', 401, 403, 'rejected']) test(`Visible ${mode} diagnostics retain every unacknowledged queue item`, async () => {
  const h = await start({paired: mode !== 'unpaired', mode, items: [queued()]});
  const label = mode === 'unpaired' ? /未配对/ : mode === 'network' ? /未连接/ : [401, 403].includes(mode) ? /需重新配对/ : /同步失败/;
  assert.match(h.ui('.toggle').textContent, label); assert.match(h.ui('.toggle').textContent, /待同步 1/);
  assert.equal(h.queue().length, 1); assert.equal(h.ui('.panel').hidden, true);
  assert(!h.ui('.note').textContent.includes('fixture-token'));
  if (mode === 'unpaired') assert.equal(h.requests.length, 0);
  else {
    await h.time.advance(30000); assert.equal(h.ui('.panel').hidden, true, 'Automatic retries must not repeatedly open the panel');
    h.setMode('ok'); h.ui('[data-action="sync"]').click(); await flush();
    assert.equal(h.queue().length, 0); assert.match(h.ui('.toggle').textContent, /已同步/);
  }
});

for (const [status, duplicate, label, detail] of [
  ['incomplete', false, /待补全文/, /展开回答/],
  ['existing', false, /已存在/, /原文档已有/],
  ['pending', true, /已存在/, /同一条笔记/]
]) test(`Capture receipt ${status}/${duplicate} explains why there is no new completed note`, async () => {
  const h = await start({items: [queued('101', status !== 'incomplete')], receipt: {status, duplicate}});
  assert.equal(h.posts().length, 1); assert.equal(h.queue().length, 0);
  assert.match(h.ui('.toggle').textContent, label); assert.match(h.ui('.note').textContent, detail);
});

test('An incorrect acknowledgment ID and a silent transport cannot discard queued material', async () => {
  const wrong = await start({items: [queued()], receipt: {id: 'answer:999'}});
  assert.equal(wrong.queue().length, 1); assert.match(wrong.ui('.toggle').textContent, /同步失败/);
  const silent = await start({items: [queued()], mode: 'hang'});
  await silent.time.advance(6600);
  assert.equal(silent.queue().length, 1); assert.match(silent.ui('.toggle').textContent, /未连接/);
});

test('Paused and initialization-error status remain visible on the mounted floating button', async () => {
  const paused = await start({enabled: false}), card = paused.card('101'); paused.doc.cards = [card];
  paused.doc.click(card.buttons[0]); card.buttons[0].liked = true; await paused.time.advance(1500);
  assert(paused.doc.host); assert.match(paused.ui('.toggle').textContent, /已暂停/); assert.equal(paused.posts().length, 0);
  const failed = await start({storageError: true});
  assert(failed.doc.host); assert.match(failed.ui('.toggle').textContent, /启动失败/); assert.equal(failed.ui('.panel').hidden, false);
});
