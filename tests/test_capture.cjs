/* Run: node tests/test_capture.cjs (Playwright + Chromium required).
 * node tests/test_capture.cjs --core-only runs dependency-free core checks.
 * The browser suite intercepts every request with local fixtures; no Zhihu access.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../browser/zhihu-notes.user.js'), 'utf8');
const core = require('../browser/zhihu-notes.user.js');

function answer(id, body, collapsed = false) {
  return `<div class="ContentItem AnswerItem" id="answer-${id}"><meta itemprop="url" content="https://www.zhihu.com/question/100/answer/${id}"><div class="AuthorInfo-name">作者 ${id}</div><div class="RichContent ${collapsed ? 'is-collapsed' : ''}"><div class="RichContent-inner"><span class="RichText ztext">${body}</span></div>${collapsed ? '<button class="ContentItem-more">阅读全文</button>' : ''}</div><button id="vote-${id}" class="VoteButton VoteButton--up" aria-pressed="false">赞同 2</button><button class="VoteButton VoteButton--down" aria-label="反对">反对</button><div class="Comments-container"><div class="CommentItem"><button class="VoteButton--up">赞同评论</button></div></div></div>`;
}
const fixture = `<h1 class="QuestionHeader-title">怎样留下读书笔记？</h1>${answer('200', '<p>甲的正文。</p><p>正文引用另一个<a href="https://www.zhihu.com/question/999/answer/888">回答</a>，不能串链接。</p><ul><li>第一点</li><li>第二点</li></ul><img alt="示意图"><img class="ee_img" data-tex="x^2" alt="x^2">')}${answer('201', '<p>乙的摘要。</p>', true)}<button id="unrelated">赞同这个想法</button>`;

async function main() {
  assert.equal(core.canonical('https://www.zhihu.com/question/1/answer/9007199254740993999?utm=a', 'https://www.zhihu.com').key, 'answer:9007199254740993999');
  assert.equal(core.canonical('https://evil.example/question/1/answer/2', 'https://www.zhihu.com'), null);
  assert.equal(core.canonical('javascript:alert(1)', 'https://www.zhihu.com'), null);
  assert.equal(core.canonical('https://zhuanlan.zhihu.com/p/123', 'https://www.zhihu.com').key, 'article:123');

  let metadata = '{"type":"answer","itemId":9007199254740993999}', answerAttribute = null;
  const fakeCard = {matches: () => true, querySelectorAll: () => [], getAttribute: name => name === 'data-zop' ? metadata : name === 'data-answer-id' ? answerAttribute : null};
  const fakeDoc = {location: {href: 'https://www.zhihu.com/question/100'}, querySelectorAll: () => [fakeCard]};
  assert.equal(core.identity(fakeCard, fakeDoc).key, 'answer:9007199254740993999', 'Read numeric IDs from their original JSON token, never a rounded Number');
  metadata = '{"type":"answer","itemId":"9007199254740993999"}';
  assert.equal(core.identity(fakeCard, fakeDoc).url, 'https://www.zhihu.com/question/100/answer/9007199254740993999');
  metadata = '{"type":"answer","itemId":2103890353313027730}';
  assert.equal(core.identity(fakeCard, fakeDoc).key, 'answer:2103890353313027730');
  answerAttribute = '123';
  assert.throws(() => core.identity(fakeCard, fakeDoc), /不一致/, 'Conflicting precise identifiers must not be guessed');
  metadata = '{"type":"answer","itemId":2.1038903533130277e18}';
  assert.equal(core.identity(fakeCard, fakeDoc).key, 'answer:123', 'An invalid metadata candidate must not hide a valid attribute');
  answerAttribute = null;
  assert.throws(() => core.identity(fakeCard, fakeDoc), /可靠/, 'Scientific notation is not a precise decimal identifier');
  let pressed = false;
  const fakeButton = {
    disabled: false, textContent: '赞同 2', classList: {contains: value => value === 'is-active' && pressed},
    getAttribute: name => name === 'aria-pressed' ? String(pressed) : null,
    matches: selector => selector === '.VoteButton--up', closest: selector => selector.startsWith('.AnswerItem') ? fakeCard : null
  };
  const fakeTarget = {closest: selector => selector === 'button' ? fakeButton : null};
  assert(core.likeTarget({isTrusted: true, target: fakeTarget}, fakeDoc));
  assert.equal(core.likeTarget({isTrusted: false, target: fakeTarget}, fakeDoc), null);
  pressed = true;
  assert.equal(core.likeTarget({isTrusted: true, target: fakeTarget}, fakeDoc), null);
  if (process.argv.includes('--core-only')) {
    console.log('PASS core only: canonical answer/article URLs, lossless 19-digit JSON IDs, conflicting/invalid identity rejection, trusted-event filtering, cancellation filtering. DOM/browser suite was not run.');
    return;
  }

  const {chromium} = require('playwright');
  const browser = await chromium.launch({headless: true, ...(fs.existsSync('/usr/lib/chromium/chromium') ? {executablePath: '/usr/bin/chromium'} : {}), args: ['--no-sandbox']});
  try {
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({status: 200, contentType: 'text/html', body: fixture}));
    await page.goto('https://www.zhihu.com/question/100');
    const evaluate = (fn, args) => page.evaluate(({source, fn, args}) => {
      const module = {exports: {}};
      new Function('module', source)(module);
      return new Function('core', 'args', `return (${fn})(core, args)`)(module.exports, args);
    }, {source, fn: fn.toString(), args});

    const first = await evaluate(core => core.extract(document.getElementById('answer-200'), document, 'manual'));
    assert.equal(first.url, 'https://www.zhihu.com/question/100/answer/200', 'Must not take a prose citation as the answer URL');
    assert.equal(first.author, '作者 200');
    assert(first.complete);
    assert(first.text.includes('- 第一点'));
    assert(first.text.includes('\\(x^2\\)'));
    assert.equal(first.warnings.length, 1, 'Image warning should not silently pretend to OCR an image');
    assert(!first.text.includes('赞同评论'));
    const second = await evaluate(core => core.extract(document.getElementById('answer-201'), document, 'like'));
    assert.equal(second.url, 'https://www.zhihu.com/question/100/answer/201');
    assert.equal(second.complete, false);
    assert(second.warnings.some(text => text.includes('尚未展开')));

    const votes = await evaluate(core => {
      const button = document.getElementById('vote-200');
      const valid = !!core.likeTarget({isTrusted: true, target: button}, document);
      const synthetic = !!core.likeTarget({isTrusted: false, target: button}, document);
      const unrelated = !!core.likeTarget({isTrusted: true, target: document.getElementById('unrelated')}, document);
      const comment = !!core.likeTarget({isTrusted: true, target: document.querySelector('.CommentItem button')}, document);
      const down = !!core.likeTarget({isTrusted: true, target: document.querySelector('.VoteButton--down')}, document);
      button.classList.add('is-active');
      const unvote = !!core.likeTarget({isTrusted: true, target: button}, document);
      button.classList.remove('is-active');
      return {valid, synthetic, unrelated, comment, down, unvote};
    });
    assert.deepEqual(votes, {valid: true, synthetic: false, unrelated: false, comment: false, down: false, unvote: false});

    const manualError = await evaluate(core => { try { core.manualTarget(document); return ''; } catch (error) { return error.message; } });
    assert(manualError.includes('独立页面'));

    // Install the complete runtime with a test-only GM bridge. No production global hook.
    const storage = new Map();
    const saved = id => [...storage].filter(([key]) => key.startsWith(`zn:queue:answer:${id}:`)).map(([, item]) => item);
    const latest = id => saved(id).at(-1);
    await page.exposeFunction('fixtureGMGet', async (key, fallback) => storage.has(key) ? storage.get(key) : fallback);
    await page.exposeFunction('fixtureGMSet', async (key, value) => { storage.set(key, value); });
    await page.exposeFunction('fixtureGMList', async () => [...storage.keys()]);
    await page.exposeFunction('fixtureGMDelete', async key => { storage.delete(key); });
    await page.addScriptTag({content: `(function(){const GM={getValue:window.fixtureGMGet,setValue:window.fixtureGMSet,listValues:window.fixtureGMList,deleteValue:window.fixtureGMDelete};${source}\n})();`});
    await page.evaluate(() => {
      document.querySelectorAll('.VoteButton--up').forEach(button => button.addEventListener('click', () => {
        const value = !button.classList.contains('is-active');
        button.classList.toggle('is-active', value);
        button.setAttribute('aria-pressed', String(value));
      }));
      document.querySelector('.ContentItem-more').addEventListener('click', event => {
        const rich = event.target.closest('.RichContent');
        rich.classList.remove('is-collapsed');
        rich.querySelector('.RichText').innerHTML = '<p>乙的完整正文。</p><p>展开之后保留新增的论证。</p>';
        event.target.remove();
      });
    });
    await page.click('#vote-200');
    await page.waitForTimeout(1400);
    assert.equal(latest('200')?.source, 'like', 'A real successful upvote should enter the local queue');
    const oldRevision = latest('200')._revision;
    await page.click('#vote-200'); // An unvote.
    await page.click('.CommentItem button', {strict: false});
    await page.click('#unrelated');
    await page.waitForTimeout(1300);
    assert.equal(latest('200')._revision, oldRevision, 'Unvotes and unrelated clicks should not recapture');
    assert.equal([...storage.keys()].filter(key => key.startsWith('zn:queue:')).length, 1);

    await page.click('#vote-201');
    await page.waitForTimeout(1400);
    assert.equal(latest('201')?.complete, false);
    await page.click('.ContentItem-more');
    await page.waitForTimeout(1000);
    assert.equal(latest('201')?.complete, true, 'Expansion should upgrade the saved partial record');
    assert(latest('201').text.includes('新增的论证'));
    assert.equal(saved('201').length, 2, 'New full capture must not overwrite the immutable partial version while it might be syncing');
    assert.equal(await page.evaluate(() => document.getElementById('zn-notes-assistant').shadowRoot), null, 'Production panel should have a closed shadow root');

    await page.goto('https://www.zhihu.com/question/100/answer/200');
    await page.evaluate(() => document.getElementById('answer-201').remove());
    const detail = await evaluate(core => core.extract(core.manualTarget(document), document));
    assert.equal(detail.url, 'https://www.zhihu.com/question/100/answer/200');
    await page.evaluate(() => document.querySelector('meta[itemprop="url"]').remove());
    const fallback = await evaluate(core => core.extract(core.manualTarget(document), document));
    assert.equal(fallback.url, detail.url, 'Unique answer detail should use its own page URL if metadata is absent');

    await page.evaluate(() => {
      const gate = document.createElement('button');
      gate.textContent = '登录后查看';
      document.getElementById('answer-200').append(gate);
    });
    const gated = await evaluate(core => core.extract(core.manualTarget(document), document));
    assert.equal(gated.complete, false);
    console.log('PASS: canonical IDs, scoped DOM extraction, comments/cancel/synthetic filtering, live trusted-click queue, partial-to-full upgrade, detail fallback, gated content.');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
