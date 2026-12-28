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
const core = require('../browser/zhihu-notes.user.js');
const flush = () => new Promise(resolve => setImmediate(resolve));
const answerUrl = (id, question = '100') => `https://www.zhihu.com/question/${question}/answer/${id}`;
const reportedId = '2103890353313027730', reportedQuestion = '9355858332';
const reportedUrl = answerUrl(reportedId, reportedQuestion);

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
    cards: [], commentAncestor: null, title: '测试问题 - 知乎', location: {href: 'https://www.zhihu.com/question/100'},
    defaultView: {getComputedStyle: node => ({display: node.hidden ? 'none' : 'block', visibility: 'visible'})},
    querySelectorAll(selector) { return selector.includes('.AnswerItem') ? this.cards.filter(card => card.isConnected) : []; },
    querySelector() { return null; },
    getElementById(id) { return this.host?.id === id ? this.host : null; },
    createElement() { return {...control(), attachShadow() { return shadow; }}; },
    addEventListener(type, handler) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(handler); },
    click(button, trusted = true) { for (const handler of listeners.get('click') || []) handler({target: button, isTrusted: trusted}); }
  };
  doc.documentElement = {appendChild(host) { doc.host = host; }};
  function card(id, {complete = true, liked = false, structural = true, metadata = null, answerId = null, question = '100', author = ''} = {}) {
    const result = {id, present: true, complete, structural, metadata, answerId, question, author, text: `正文 ${id}`, buttons: [], parentElement: null,
      get isConnected() { return this.present && doc.cards.includes(this); },
      matches(selector) { return selector.includes('.AnswerItem'); },
      contains(node) { return node === this || (node.card === this && node.isConnected !== false); },
      getAttribute(name) { return name === 'data-zop' ? this.metadata : name === 'data-answer-id' ? this.answerId : null; },
      querySelector(selector) { return selector === '.RichContent.is-collapsed' && !this.complete ? {} : null; },
      querySelectorAll(selector) {
        if (selector.startsWith('meta[itemprop="url"]')) return this.structural ? [child({getAttribute: () => answerUrl(this.id, this.question)})] : [];
        if (selector === 'button' || selector === 'button,a') return this.buttons.filter(button => button.isConnected);
        if (selector === '.RichContent-inner .RichText') return [child({tagName: 'SPAN', childNodes: [{nodeType: 3, nodeValue: this.text}]})];
        if (selector === '.ContentItem-title') return [child({textContent: `问题 ${this.id}`})];
        if (selector.includes('.AuthorInfo-name') && this.author) return [child({tagName: 'META', textContent: '', getAttribute: name => name === 'content' ? this.author : null})];
        return [];
      }
    };
    function child(values) {
      return {nodeType: 1, card: result, ownerDocument: doc, hidden: false, matches: () => false, getAttribute: () => null,
        closest: selector => selector.includes('.AnswerItem') ? result : selector.includes('Comment') ? doc.commentAncestor : null, ...values};
    }
    result.button = (active = false, comment = false) => {
      const button = {card: result, connected: true, liked: active, comment, disabled: false, ownerDocument: doc, hidden: false,
        className: 'Button VoteButton VoteButton--up', label: '赞同',
        get isConnected() { return this.connected && result.isConnected; },
        get textContent() { return this.liked ? '已赞同' : '赞同'; },
        getAttribute(name) { return name === 'aria-pressed' ? String(this.liked) : name === 'aria-label' ? this.label : null; },
        matches(selector) { return selector.startsWith('.') && this.className.split(/\s+/).includes(selector.slice(1)); },
        closest(selector) { return selector === 'button' ? this : selector.includes('Comment') ? (this.comment ? {card: result} : doc.commentAncestor) : selector.includes('.AnswerItem') ? result : null; },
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
  ['incomplete', false, /待补全文/, /查看采集正文/],
  ['incomplete', true, /待补全文/, /同一条笔记/],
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

test('Top-level numeric and string IDs retain every digit, including escaped keys and nested metadata', () => {
  const values = [
    `{"type":"answer","itemId":${reportedId}}`,
    `{"itemId":"${reportedId}"}`,
    `{"item\\u0049d":${reportedId},"type":"answer"}`,
    `{"nested":[{"itemId":123,"text":"} ]"}],"itemId":${reportedId}}`,
    JSON.stringify({description: '{"itemId":123}', itemId: reportedId, nested: {itemId: '999'}})
  ];
  for (const value of values) assert.deepEqual(core.readZopIdentity(value), {state: 'valid', id: reportedId}, value);
});

test('Malformed, ambiguous and non-integer metadata cannot become an answer ID', () => {
  const values = [
    '{"itemId":1,"itemId":2}', '{"itemId":1,"item\\u0049d":2}',
    `{"itemId":${reportedId},"type":"answer","type":"article"}`,
    '{"itemId":1e19}', '{"itemId":123.0}', '{"itemId":-1}', '{"itemId":true}', '{"itemId":null}',
    '{"itemId":{}}', '{"itemId":[]}', '{"itemId":"1e19"}', '{"itemId":" 123 "}',
    '{"itemId":01}', '{"itemId":123,}', '[{"itemId":123}]', 'null',
    '{"itemId":123,"type":"article"}', '{"nested":{"itemId":123}}',
    JSON.stringify({description: '{"itemId":123}'}), JSON.stringify('{"itemId":123}')
  ];
  for (const value of values) assert.equal(core.readZopIdentity(value).id, null, value);
});

for (const structural of [true, false]) test(`Manual capture selects the reported answer beside recommendations (${structural ? 'URL metadata' : 'numeric JSON ID'})`, async () => {
  const h = await start(), main = h.card(reportedId, {liked: true, question: reportedQuestion, structural,
    metadata: structural ? null : `{"itemId":${reportedId},"type":"answer"}`});
  h.doc.location.href = reportedUrl;
  h.doc.cards = [h.card('102', {question: reportedQuestion}), main, h.card('103', {question: reportedQuestion})];
  h.ui('[data-action="manual"]').click(); await flush();
  assert.equal(h.posts().length, 1); assert.equal(h.posts()[0].url, reportedUrl);
  assert.equal(h.posts()[0].source, 'manual'); assert.equal(h.posts()[0].text, main.text);
  assert.equal(h.queue().length, 0); assert.match(h.ui('.toggle').textContent, /已同步/);
});

test('Long text and numeric 19-digit metadata survive a replaced like button without rounding', async () => {
  const h = await start(), main = h.card(reportedId, {question: reportedQuestion, structural: false,
    metadata: `{"itemId":${reportedId},"type":"answer"}`});
  main.text = '长正文'.repeat(40000);
  h.doc.location.href = reportedUrl; h.doc.cards = [h.card('102', {liked: true}), main];
  h.doc.click(main.buttons[0]); main.buttons[0].connected = false; main.button(true);
  await h.time.advance(1300);
  assert.equal(h.posts().length, 1); assert.equal(h.posts()[0].url, reportedUrl);
  assert.equal(h.posts()[0].text.length, 120000); assert.equal(h.posts()[0].text, main.text);
  assert.equal(h.posts()[0].complete, true); assert.equal(h.queue().length, 0);
});

test('A bad metadata candidate cannot hide a precise attribute; explicit identity conflicts are rejected', () => {
  const h = documentFixture(); h.doc.location.href = reportedUrl;
  const main = h.card(reportedId, {structural: false, answerId: reportedId, metadata: '{"itemId":1e19}'});
  h.doc.cards = [main]; assert.equal(core.identity(main, h.doc).url, reportedUrl);
  main.metadata = '{"itemId":123}';
  assert.throws(() => core.identity(main, h.doc), /不一致/);
  main.structural = true; main.question = reportedQuestion; main.answerId = '123'; main.metadata = null;
  assert.throws(() => core.identity(main, h.doc), /不一致/);
});

test('A detail page never falls back to the first recommendation, ambiguous copies or an explicit wrong ID', async () => {
  for (const mode of ['missing', 'duplicate', 'conflict', 'stale', 'unidentified-multiple']) {
    const h = await start(); h.doc.location.href = reportedUrl;
    if (mode === 'missing') h.doc.cards = [h.card('102'), h.card('103')];
    if (mode === 'duplicate') h.doc.cards = [h.card(reportedId), h.card(reportedId)];
    if (mode === 'conflict') h.doc.cards = [h.card(reportedId, {answerId: '999'})];
    if (mode === 'stale') h.doc.cards = [h.card('999', {structural: false, metadata: '{"itemId":999}'})];
    if (mode === 'unidentified-multiple') h.doc.cards = [h.card(reportedId, {structural: false}), h.card('102', {structural: false})];
    h.ui('[data-action="manual"]').click(); await flush();
    assert.equal(h.posts().length, 0, mode); assert.equal(h.queue().length, 0, mode);
    assert.match(h.ui('.note').textContent, /当前独立页/); assert.match(h.ui('.note').textContent, /等待加载完成或刷新/);
  }
});

test('Only an unidentified single detail card may use the current URL as its identity', async () => {
  const h = await start(); h.doc.location.href = reportedUrl;
  const main = h.card(reportedId, {structural: false}); h.doc.cards = [main];
  h.ui('[data-action="manual"]').click(); await flush();
  assert.equal(h.posts().length, 1); assert.equal(h.posts()[0].url, reportedUrl);
  h.doc.location.href = `https://www.zhihu.com/question/${reportedQuestion}`;
  h.ui('[data-action="manual"]').click(); await flush();
  assert.equal(h.posts().length, 1); assert.match(h.ui('.note').textContent, /请打开某个回答或文章的独立页面/);
});

test('The uploaded Zhihu button has no up-class and a space before 万; a real new like must be captured', async () => {
  // Keep only the observed public control shape; do not commit the uploaded
  // article, account state or opaque CSS class names to the repository.
  const h = await start(), main = h.card(reportedId, {question: reportedQuestion});
  const button = main.buttons[0]; button.className = 'Button VoteButton'; button.label = '赞同 1.5 万';
  h.doc.location.href = reportedUrl; h.doc.cards = [main];
  h.doc.click(button); button.liked = true; await h.time.advance(1300);
  assert.equal(h.posts().length, 1); assert.equal(h.posts()[0].url, reportedUrl);
  assert.equal(h.posts()[0].source, 'like'); assert.equal(h.queue().length, 0);
});

test('Formatted vote counts accept spacing and separators without treating unrelated controls as votes', () => {
  const h = documentFixture(), main = h.card(reportedId); h.doc.cards = [main];
  const button = main.buttons[0]; button.className = 'Button VoteButton';
  for (const label of ['赞同', '赞同 15', '赞同 1,500', '赞同 1.5万', '赞同 1.5 万', '赞同 1.5\u00a0万', '赞同 1.5\u202f万', '赞同 1.5 万+', '赞同文章 2 千']) {
    button.label = label;
    assert.equal(core.likeTarget({isTrusted: true, target: button}, h.doc)?.button, button, label);
  }
  for (const label of ['反对', '不喜欢', '赞同这个想法', '赞同 万', '赞同 ...', '赞同 1.5 万 次']) {
    button.label = label; assert.equal(core.likeTarget({isTrusted: true, target: button}, h.doc), null, label);
  }
});

test('The current vote-label format still ignores comments, synthetic clicks and cancelled likes', async () => {
  const h = await start({paired: false}), main = h.card(reportedId); h.doc.cards = [main];
  const button = main.buttons[0]; button.className = 'Button VoteButton'; button.label = '赞同 1.5 万';
  const comment = main.button(false, true); comment.className = 'Button VoteButton'; comment.label = button.label;
  h.doc.click(button, false); h.doc.click(comment);
  button.liked = true; h.doc.click(button); await h.time.advance(1500); assert.equal(h.queue().length, 0);
  button.liked = false; h.doc.click(button); button.liked = true;
  await h.time.advance(400); h.doc.click(button); button.liked = false;
  await h.time.advance(1500); assert.equal(h.queue().length, 0); assert.equal(h.posts().length, 0);
});

test('A shared Comment-matching ancestor must not discard the selected answer body or metadata', async () => {
  // Reproduce the live diagnostic: three answer cards, one owned visible body,
  // plainText succeeds, but closest(COMMENTS) finds a shared page wrapper.
  const h = await start();
  h.doc.commentAncestor = {className: 'QuestionPage-withComments'};
  const main = h.card(reportedId, {question: reportedQuestion, metadata: `{"itemId":"${reportedId}"}`, author: 'CodePoet'});
  h.doc.cards = [h.card('101', {metadata: '{"itemId":"101"}'}), main, h.card('102', {metadata: '{"itemId":"102"}'})];
  h.doc.location.href = reportedUrl;
  main.text = '文'.repeat(8988);
  assert.equal(core.plainText(main.querySelectorAll('.RichContent-inner .RichText')[0]).text.length, 8988);
  h.ui('[data-action="manual"]').click(); await flush();
  assert.equal(h.posts().length, 1);
  assert.equal(h.posts()[0].url, reportedUrl);
  assert.equal(h.posts()[0].text.length, 8988);
  assert.equal(h.posts()[0].complete, true);
  assert.deepEqual(h.posts()[0].warnings, []);
  assert.equal(h.posts()[0].title, `问题 ${reportedId}`);
  assert.equal(h.posts()[0].author, 'CodePoet');
});

test('New likes under a shared Comment-matching ancestor still capture only the answer, never its comments', async () => {
  const h = await start(), main = h.card(reportedId, {question: reportedQuestion, metadata: `{"itemId":"${reportedId}"}`});
  h.doc.commentAncestor = {className: 'QuestionPage-withComments'};
  h.doc.cards = [main]; h.doc.location.href = reportedUrl;
  const comment = main.button(false, true);
  h.doc.click(comment); comment.liked = true; await h.time.advance(1300);
  assert.equal(h.posts().length, 0);
  h.doc.click(main.buttons[0]); main.buttons[0].liked = true; await h.time.advance(1300);
  assert.equal(h.posts().length, 1);
  assert.equal(h.posts()[0].url, reportedUrl);
  assert.equal(h.posts()[0].complete, true);
  assert.equal(h.posts()[0].source, 'like');
});

test('Root Comment markers do not hide the answer; internal comments and nested answers still cannot supply its text or reading gates', () => {
  const h = documentFixture(), main = h.card(reportedId, {question: reportedQuestion});
  h.doc.cards = [main]; h.doc.location.href = reportedUrl; h.doc.commentAncestor = main;
  const query = main.querySelectorAll.bind(main), comment = {card: main}, nested = h.card('102');
  main.querySelectorAll = selector => {
    const nodes = query(selector);
    if (selector !== '.RichContent-inner .RichText') return nodes;
    const body = nodes[0];
    return [...nodes,
      {...body, childNodes: [{nodeType: 3, nodeValue: '不能采入的评论正文'}], closest: rule => rule.includes('Comment') ? comment : rule.includes('.AnswerItem') ? main : null},
      {...body, childNodes: [{nodeType: 3, nodeValue: '不能采入的嵌套回答'}], closest: rule => rule.includes('.AnswerItem') ? nested : null}];
  };
  for (const text of ['阅读全文', '登录后查看']) {
    const button = main.button(false, true);
    Object.defineProperty(button, 'textContent', {value: text});
  }
  const complete = core.extract(main, h.doc);
  assert.equal(complete.text, main.text); assert.equal(complete.complete, true);
  assert.deepEqual(complete.warnings, []);
  const gate = main.button(); Object.defineProperty(gate, 'textContent', {value: '登录后查看'});
  const gated = core.extract(main, h.doc);
  assert.equal(gated.complete, false); assert(gated.warnings.some(warning => warning.includes('登录或付费')));
  main.complete = false;
  assert(core.extract(main, h.doc).warnings.some(warning => warning.includes('尚未展开')));
});

test('Article ownership ignores page-level Comment markers but rejects a comment vote inside a nested article', () => {
  const h = documentFixture(), article = h.card('200'), query = article.querySelectorAll.bind(article);
  const body = query('.RichContent-inner .RichText')[0], outside = {};
  h.doc.cards = [article]; h.doc.location.href = 'https://zhuanlan.zhihu.com/p/200'; h.doc.commentAncestor = outside;
  article.matches = () => false;
  article.querySelector = selector => selector === '.Post-RichText,[itemprop="articleBody"]' ? body : null;
  article.querySelectorAll = selector => selector === '.Post-RichText' ? [body] : query(selector);
  h.doc.querySelectorAll = selector => selector === '.Post-Main,article' ? [article] : [];
  const commentContainer = {card: article}, nestedArticle = {contains: () => false};
  const comment = article.button(false, true), mainVote = article.buttons[0];
  for (const button of [mainVote, comment]) button.closest = selector => selector === 'button' ? button :
    selector.includes('Comment') ? (button.comment ? commentContainer : outside) :
    selector === '.Post-Main,article' ? (button.comment ? nestedArticle : article) : null;
  assert.equal(core.manualTarget(h.doc), article);
  const extracted = core.extract(article, h.doc);
  assert.equal(extracted.text, article.text); assert.equal(extracted.complete, true);
  assert.equal(core.likeTarget({isTrusted: true, target: mainVote}, h.doc)?.card, article);
  assert.equal(core.likeTarget({isTrusted: true, target: comment}, h.doc), null);
});

test('A surviving vote moved into a nested answer cannot remain the original answer vote', () => {
  const h = documentFixture(), main = h.card(reportedId, {question: reportedQuestion}), nested = h.card('102');
  h.doc.cards = [main]; h.doc.location.href = reportedUrl;
  const button = main.buttons[0], closest = button.closest.bind(button);
  button.closest = selector => selector.includes('.AnswerItem') ? nested : closest(selector);
  const expected = {...core.identity(main, h.doc), page: reportedUrl};
  assert(main.contains(button));
  assert.equal(core.relocateLike({card: main, button}, expected, h.doc), null);
});
