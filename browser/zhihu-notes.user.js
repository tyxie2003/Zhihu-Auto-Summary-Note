// ==UserScript==
// @name         知乎笔记助手
// @namespace    zhihu-notes-local
// @version      0.1.11
// @description  点赞后采集当前回答，保存在浏览器并同步到本机笔记本。
// @match        https://www.zhihu.com/*
// @match        https://zhuanlan.zhihu.com/*
// @run-at       document-idle
// @inject-into  content
// @noframes
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.listValues
// @grant        GM.deleteValue
// @grant        GM.xmlHttpRequest
// @connect      127.0.0.1
// ==/UserScript==

(function () {
  'use strict';
  const BRIDGE = 'http://127.0.0.1:__ZN_PORT__';
  const TOKEN = '__ZN_CAPTURE_TOKEN__';
  const ANSWERS = '.AnswerItem, [itemtype="http://schema.org/Answer"], [itemtype="https://schema.org/Answer"]';
  // Match actual comment components, not every layout class containing "Comment".
  const COMMENTS = '.Comments-container, .CommentItem, .CommentList, .CommentEditor, .CommentsV2, [class*="CommentItem-"], [class*="CommentList-"], [data-za-detail-view-path-module="Comment"]';
  const QUEUE = 'zn:queue:';

  function canonical(raw, base) {
    try {
      const url = new URL(raw, base);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      let match;
      if (url.hostname === 'www.zhihu.com' && (match = url.pathname.match(/^\/question\/(\d+)\/answer\/(\d+)\/?$/))) {
        return {url: `https://www.zhihu.com/question/${match[1]}/answer/${match[2]}`, key: `answer:${match[2]}`};
      }
      if (url.hostname === 'zhuanlan.zhihu.com' && (match = url.pathname.match(/^\/p\/(\d+)\/?$/))) {
        return {url: `https://zhuanlan.zhihu.com/p/${match[1]}`, key: `article:${match[1]}`};
      }
    } catch (_) { /* An absent or unrelated link is not an answer identity. */ }
    return null;
  }

  function inComments(node, boundary) {
    const comment = node.closest(COMMENTS);
    // A page wrapper can mention Comment without being this answer's comments.
    // Only descendants of the owning answer/article qualify; its root does not.
    return !!comment && (!boundary || (comment !== boundary && boundary.contains(comment)));
  }

  function ownNodes(card, selector) {
    // Query is already scoped to card. The nearest generic schema.org/Answer
    // node can be an inner wrapper, so only a different .AnswerItem excludes it.
    return [...card.querySelectorAll(selector)].filter(node => !inComments(node, card) &&
      (!node.closest('.AnswerItem') || node.closest('.AnswerItem') === card));
  }

  // Validate JSON first, then read the top-level token from the original text.
  // JSON.parse's rounded Number value is never used as an answer identifier.
  function readZopIdentity(raw) {
    const invalid = {state: 'invalid', id: null};
    if (raw == null || raw.trim() === '') return {state: 'missing', id: null};
    const source = raw.trim();
    let parsed;
    try { parsed = JSON.parse(source); } catch (_) { return invalid; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid;

    const space = start => { let i = start; while (/[ \t\r\n]/.test(source[i] || 'x')) i++; return i; };
    function stringEnd(start) {
      let i = start + 1;
      while (i < source.length) {
        if (source[i] === '\\') i += 2;
        else if (source[i++] === '"') return i;
      }
      return source.length; // Unreachable after successful JSON validation.
    }
    function valueEnd(start) {
      if (source[start] === '"') return stringEnd(start);
      if (source[start] === '{' || source[start] === '[') {
        let depth = 0, i = start;
        while (i < source.length) {
          const char = source[i];
          if (char === '"') { i = stringEnd(i); continue; }
          if (char === '{' || char === '[') depth++;
          if ((char === '}' || char === ']') && --depth === 0) return i + 1;
          i++;
        }
        return source.length;
      }
      let i = start;
      while (i < source.length && !/[ \t\r\n,}]/.test(source[i])) i++;
      return i;
    }

    const keys = new Set();
    let i = 1, token = null;
    while ((i = space(i)) < source.length && source[i] !== '}') {
      const end = stringEnd(i);
      const key = JSON.parse(source.slice(i, end));
      if (keys.has(key)) return invalid; // Includes escaped aliases of a key.
      keys.add(key);
      const start = space(space(end) + 1); // Skip the validated colon.
      i = valueEnd(start);
      if (key === 'itemId') token = source.slice(start, i);
      i = space(i);
      if (source[i] === ',') i++;
    }
    if (keys.has('type') && parsed.type !== 'answer') return invalid;
    if (token === null) return {state: 'missing', id: null};
    const id = token[0] === '"' ? JSON.parse(token) : token;
    return typeof id === 'string' && /^\d+$/.test(id) ? {state: 'valid', id} : invalid;
  }

  function identity(card, doc, allowPageFallback = true) {
    const base = doc.location.href;
    if (!card.matches(ANSWERS)) {
      const current = canonical(base, base);
      if (current && current.key.startsWith('article:')) return current;
      throw new Error('无法确定文章链接，请打开文章的独立页面。');
    }
    // Only answer metadata and structural links qualify, never links in its prose.
    const links = ownNodes(card, 'meta[itemprop="url"], .ContentItem-title > a[href], .ContentItem-time > a[href], a.ContentItem-time[href]');
    const found = links.map(node => canonical(node.getAttribute('content') || node.getAttribute('href'), base))
      .filter(item => item && item.key.startsWith('answer:'));
    const attribute = (card.getAttribute('data-answer-id') || '').trim();
    const zop = readZopIdentity(card.getAttribute('data-zop'));
    // Each source is checked independently: an invalid candidate must not mask
    // a precise attribute or link. Conflicting valid identities remain unsafe.
    const ids = new Set(found.map(item => item.key.slice('answer:'.length)));
    if (/^\d+$/.test(attribute)) ids.add(attribute);
    if (zop.state === 'valid') ids.add(zop.id);
    if (ids.size > 1) throw new Error('这条回答的身份信息不一致，请等待页面加载完成或刷新后重试。');
    if (found.length) return found[0];
    const itemId = [...ids][0];
    const question = new URL(base).pathname.match(/^\/question\/(\d+)(?:\/|$)/);
    if (itemId && question) {
      return canonical(`https://www.zhihu.com/question/${question[1]}/answer/${itemId}`, base);
    }
    // Explicit identity must win over a stale detail-page URL after a rerender.
    const current = canonical(base, base);
    const all = [...doc.querySelectorAll(ANSWERS)].filter(node => !node.parentElement?.closest(ANSWERS));
    if (allowPageFallback && !attribute && zop.state === 'missing' && current?.key.startsWith('answer:') && all.length === 1 && all[0] === card) return current;
    throw new Error('未找到可靠的回答链接，请打开该回答的独立页面。');
  }

  function visible(element) {
    const view = element.ownerDocument.defaultView;
    const style = view?.getComputedStyle(element);
    return !element.hidden && (!style || (style.display !== 'none' && style.visibility !== 'hidden')) &&
      (element.getClientRects().length > 0);
  }

  function plainText(root) {
    const warnings = new Set();
    const ignored = 'script,style,button,input,textarea,select,nav,aside,.ContentItem-actions,.RichContent-actions,.Comments-container,.Reward';
    function walk(node) {
      if (node.nodeType === 3) return node.nodeValue;
      if (node.nodeType !== 1 || node.matches(ignored) || node.matches(COMMENTS)) return '';
      const style = node.ownerDocument?.defaultView?.getComputedStyle(node);
      if (node.hidden || node.getAttribute('aria-hidden') === 'true' || style?.display === 'none' || style?.visibility === 'hidden') return '';
      const tag = node.tagName.toLowerCase();
      if (tag === 'br') return '\n';
      if (tag === 'img') {
        const formula = node.getAttribute('data-tex') || node.getAttribute('data-equation');
        if (formula || /(?:^|\s)(?:ee_img|Formula)/.test(node.className || '')) return ` \\(${formula || node.getAttribute('alt') || '[公式]'}\\) `;
        warnings.add('正文含图片；仅保留图片说明，未识别图片中的文字。');
        return `\n[图片${node.getAttribute('alt') ? `：${node.getAttribute('alt')}` : ''}]\n`;
      }
      if (tag === 'video' || tag === 'audio' || tag === 'iframe' || node.matches('.VideoCard,.VideoCardPlayer')) {
        warnings.add('正文含音视频或嵌入内容；未转写其中的信息。');
        return '\n[音视频或嵌入内容]\n';
      }
      if (node.matches('.katex,math')) {
        const annotation = node.querySelector('annotation[encoding="application/x-tex"]');
        return ` \\(${annotation?.textContent || node.getAttribute('aria-label') || node.textContent}\\) `;
      }
      const content = [...node.childNodes].map(walk).join('');
      if (tag === 'li') return `\n- ${content.trim()}\n`;
      if (tag === 'td' || tag === 'th') return `${content}\t`;
      if (/^(p|div|section|article|blockquote|pre|h[1-6]|ul|ol|tr|table)$/.test(tag)) return `\n${content}\n`;
      return content;
    }
    return {text: walk(root).replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), warnings: [...warnings]};
  }

  function extract(card, doc, source = 'manual') {
    const item = identity(card, doc);
    const answer = item.key.startsWith('answer:');
    const selectors = answer ? ['.RichContent-inner .RichText', '.RichContent-inner', '[itemprop="text"]', '.RichText'] : ['.Post-RichText', '[itemprop="articleBody"]'];
    let body;
    for (const selector of selectors) {
      const candidates = ownNodes(card, selector);
      if (candidates.length === 1) { body = candidates[0]; break; }
    }
    const result = body ? plainText(body) : {text: '', warnings: []};
    const warnings = result.warnings;
    let complete = !!result.text;
    if (!body || !result.text) warnings.push('没有读取到正文（0 字符）：页面尚未加载正文，或采集脚本未能识别正文结构。');
    const collapsed = card.matches('.is-collapsed') || !!card.querySelector('.RichContent.is-collapsed') || ownNodes(card, 'button,a').some(node =>
      visible(node) && /^(?:阅读全文|展开全文|展开阅读|继续阅读)/.test(node.textContent.trim()));
    if (collapsed) { complete = false; warnings.push('回答尚未展开，当前内容可能只是摘要。'); }
    const gated = ownNodes(card, '[class*="Paywall"],[class*="paywall"],.PurchaseButton,.RichContent-inner .SignFlow').some(visible) || ownNodes(card, 'button,a').some(node =>
      visible(node) && /(?:登录后(?:查看|阅读)|登录(?:即可|以)(?:查看|阅读)|购买后|付费阅读|开通会员.*(?:阅读|查看)|解锁全文)/.test(node.textContent.trim()));
    if (gated) { complete = false; warnings.push('检测到登录或付费阅读提示；仅保存当前可见的内容。'); }
    const titleNode = answer ? ownNodes(card, '.ContentItem-title')[0] || doc.querySelector('.QuestionHeader-title') : card.querySelector('.Post-Title,h1') || doc.querySelector('.Post-Title');
    const authorNode = ownNodes(card, '.AuthorInfo-name,.UserLink-link[itemprop="name"], [itemprop="author"] [itemprop="name"]')[0];
    const now = new Date();
    return {
      url: item.url, title: (titleNode?.textContent || doc.title.replace(/\s*[-–—]\s*知乎.*$/, '')).trim(),
      author: (authorNode?.getAttribute('content') || authorNode?.textContent || '').trim(), text: result.text,
      captured_at: now.toISOString(), captured_date: localDate(now), source, complete, warnings: [...new Set(warnings)]
    };
  }

  function localDate(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function active(button) {
    return button.getAttribute('aria-pressed') === 'true' || button.classList.contains('is-active') ||
      button.classList.contains('isActive') || /^(已赞同|取消赞同|已喜欢)/.test((button.getAttribute('aria-label') || button.textContent || '').trim());
  }

  function articleContainer(doc) {
    const candidates = [...doc.querySelectorAll('.Post-Main,article')].filter(node => node.querySelector('.Post-RichText,[itemprop="articleBody"]'));
    const inner = candidates.filter(node => !candidates.some(other => other !== node && node.contains(other)));
    return inner.length === 1 ? inner[0] : null;
  }

  function positiveVote(button, boundary = button?.closest(ANSWERS) || button?.closest('.Post-Main,article')) {
    if (!button || inComments(button, boundary) || button.matches('.VoteButton--down')) return false;
    const label = (button.getAttribute('aria-label') || button.getAttribute('title') || '').trim();
    if (/反对|不喜欢/.test(label)) return false;
    return button.matches('.VoteButton--up') || /^(?:赞同|赞同回答|赞同文章|喜欢文章|已赞同|取消赞同|已喜欢)(?:\s+\d[\d.,]*(?:\s*[万千亿kKmM])?\s*\+?)?$/.test(label);
  }

  function voteButton(event, includeActive = false) {
    if (!event.isTrusted || !event.target?.closest) return null;
    const button = event.target.closest('button');
    if (!positiveVote(button) || button.disabled || (!includeActive && active(button))) return null;
    return button;
  }

  function likeTarget(event, doc, includeActive = false) {
    const button = voteButton(event, includeActive);
    if (!button) return null;
    const card = button.closest(ANSWERS);
    if (card) return {button, card};
    const current = canonical(doc.location.href, doc.location.href);
    const article = current?.key.startsWith('article:') ? articleContainer(doc) : null;
    if (article?.contains(button) && !inComments(button, article)) return {button, card: article};
    return null;
  }

  function manualTarget(doc) {
    const current = canonical(doc.location.href, doc.location.href);
    if (current?.key.startsWith('article:')) {
      const card = articleContainer(doc);
      if (card) return card;
      throw new Error('当前文章页尚未加载唯一可确认的正文，请等待加载完成或刷新后重试。');
    }
    if (current?.key.startsWith('answer:')) {
      const cards = [...doc.querySelectorAll(ANSWERS)].filter(node => !node.parentElement?.closest(ANSWERS));
      const matches = cards.filter(card => {
        try { return identity(card, doc, false).key === current.key; } catch (_) { return false; }
      });
      if (matches.length === 1) return matches[0];
      if (!matches.length && cards.length === 1) {
        // Only a genuinely unidentified single card may fall back to the page.
        // A known but different ID must never be relabeled with a stale URL.
        try { if (identity(cards[0], doc).key === current.key) return cards[0]; } catch (_) { /* Show a detail-page-specific message below. */ }
      }
      throw new Error('当前独立页尚未加载唯一可确认的回答，请等待加载完成或刷新后重试。');
    }
    throw new Error('请打开某个回答或文章的独立页面，再点“采集当前篇”。问题列表中请直接点赞对应回答。');
  }

  function cardForIdentity(expected, original, doc) {
    function same(card, allowPageFallback = false) {
      if (!card?.isConnected) return false;
      try { const item = identity(card, doc, allowPageFallback); return item.key === expected.key && item.url === expected.url; }
      catch (_) { return false; }
    }
    // A surviving card may use the original unique detail-page identity. New
    // cards must carry their own identity; do not infer one from list position.
    if (same(original, doc.location.href === expected.page)) return original;
    const cards = expected.key.startsWith('answer:') ? [...doc.querySelectorAll(ANSWERS)] : [articleContainer(doc)];
    const matches = cards.filter(card => same(card));
    return matches.length === 1 ? matches[0] : null;
  }

  function relocateLike(target, expected, doc) {
    const card = cardForIdentity(expected, target.card, doc);
    if (!card) return null;
    const buttons = ownNodes(card, 'button').filter(button => positiveVote(button, card) && visible(button));
    if (target.button.isConnected && buttons.includes(target.button)) {
      return {card, button: target.button};
    }
    return buttons.length === 1 ? {card, button: buttons[0]} : null;
  }

  function stableActive(target, expected, doc, {duration = 1000, timeout = 8000, cancelled = () => false} = {}) {
    return new Promise(resolve => {
      const start = Date.now();
      let since = null;
      const timer = setInterval(() => {
        if (cancelled()) { clearInterval(timer); resolve({ok: false, reason: 'cancelled'}); return; }
        const current = relocateLike(target, expected, doc);
        if (current && !current.button.disabled && active(current.button)) {
          if (since === null) since = Date.now();
          if (Date.now() - since >= duration) { clearInterval(timer); resolve({ok: true, ...current}); return; }
        } else since = null;
        if (Date.now() - start >= timeout) { clearInterval(timer); resolve({ok: false, reason: 'timeout'}); }
      }, 100);
    });
  }

  // Pure helpers are available only to the Node/CommonJS fixture harness.
  if (typeof module === 'object' && module && module.exports) {
    module.exports = {canonical, readZopIdentity, inComments, ownNodes, identity, plainText, extract, active, voteButton, likeTarget, manualTarget, cardForIdentity, relocateLike, stableActive, localDate};
    return;
  }

  if (window.top !== window.self || document.getElementById('zn-notes-assistant')) return;
  const paired = !BRIDGE.includes('__ZN_') && !TOKEN.includes('__ZN_');
  const gm = typeof GM !== 'undefined' ? GM : null;
  let enabled = true;
  let syncing = false;
  let syncRequested = false;
  let queueCount = 0, partialCount = 0;
  let syncState = paired ? 'connecting' : 'unpaired', syncMessage = '', receiptLabel = '';
  let lastReceipt = '';
  let notice = {text: '', label: ''};
  const pending = new Map();
  const votes = new Map();
  const host = document.createElement('div');
  host.id = 'zn-notes-assistant';
  host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;font-size:14px;';
  const shadow = host.attachShadow({mode: 'closed'});
  shadow.innerHTML = `<style>
    :host{all:initial}*{box-sizing:border-box}button,input{font:inherit}button{cursor:pointer;border:1px solid #d8dce3;border-radius:9px;background:#fff;color:#233044;padding:8px 10px}button:hover{background:#edf4ff}button:disabled{opacity:.6;cursor:wait}
    .wrap{font:13px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#223149}.toggle{display:block;margin-left:auto;color:white;background:#2769ca;border:none;box-shadow:0 3px 18px #0002;max-width:calc(100vw - 36px)}.toggle:hover{background:#1659ba}.toggle[data-state="warning"]{background:#925b14}.toggle[data-state="error"]{background:#a43131}
    .panel{width:310px;max-width:calc(100vw - 36px);background:#fff;border:1px solid #dce2eb;border-radius:14px;padding:15px;margin-bottom:9px;box-shadow:0 7px 30px #0002}.panel[hidden]{display:none}.head{font-size:16px;font-weight:700;margin-bottom:8px}.actions{display:flex;gap:6px;flex-wrap:wrap;margin:11px 0}label{display:block}input{margin-right:6px}.note{font-size:12px;line-height:1.6;color:#52627a;white-space:pre-wrap;overflow-wrap:anywhere}.count{margin:7px 0;color:#52627a}a{color:#2769ca}
    </style><div class="wrap"><section class="panel" hidden><div class="head">知乎笔记助手 · 0.1.11</div><label><input type="checkbox" checked>点赞后自动采集</label><div class="count">正在读取本地队列…</div><div class="actions"><button data-action="manual">采集当前篇</button><button data-action="sync">同步</button><button data-action="export">导出正文 JSON</button><button data-action="notebook">打开笔记本</button><a data-action="original" hidden target="_blank" rel="noopener noreferrer">打开这篇回答 / 文章 ↗</a></div><div class="note" role="status" aria-live="polite"></div></section><button class="toggle" aria-expanded="false">知乎笔记 · 启动中</button></div>`;
  document.documentElement.appendChild(host);
  const panel = shadow.querySelector('.panel');
  const toggle = shadow.querySelector('.toggle');
  const checkbox = shadow.querySelector('input');
  const message = shadow.querySelector('.note');
  const count = shadow.querySelector('.count');
  const originalLink = shadow.querySelector('[data-action="original"]');
  function paintStatus() {
    const labels = [];
    if (!enabled) labels.push('已暂停');
    if (notice.label) labels.push(notice.label);
    if (queueCount) labels.push(`待同步 ${queueCount}`);
    const connectionLabel = {unpaired: '未配对', connecting: '连接中', syncing: '同步中', offline: '未连接', auth: '需重新配对', error: '同步失败'}[syncState];
    if (connectionLabel) labels.push(connectionLabel);
    else if (partialCount) labels.push('待补全文');
    else if (!notice.label && !queueCount) labels.push(receiptLabel || '已连接');
    toggle.textContent = `知乎笔记 · ${[...new Set(labels)].join(' · ')}`;
    toggle.setAttribute('data-state', ['auth', 'error'].includes(syncState) || /失败|待确认/.test(notice.label) ? 'error' : (queueCount || connectionLabel || !enabled || partialCount ? 'warning' : 'ok'));
    message.textContent = [notice.text, syncMessage].filter(Boolean).join('\n\n');
    toggle.title = message.textContent || '打开知乎笔记助手';
  }
  function say(text, {label = '', open = false, url = ''} = {}) {
    notice = {text, label};
    const link = url ? canonical(url, document.location.href) : null;
    originalLink.hidden = !link;
    if (link) originalLink.href = link.url; else originalLink.removeAttribute('href');
    if (open) { panel.hidden = false; toggle.setAttribute('aria-expanded', 'true'); }
    paintStatus();
  }
  function setSync(status, text) { syncState = status; syncMessage = text; paintStatus(); }
  toggle.addEventListener('click', () => { panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden)); refreshCount().catch(error => say(error.message)); });

  if (!gm?.getValue || !gm?.setValue || !gm?.listValues || !gm?.deleteValue) {
    say('未获得脚本存储权限。请在 Userscripts 或 Tampermonkey 中安装并启用此脚本。', {label: '启动失败', open: true});
    return;
  }

  async function queueItems() {
    const keys = (await gm.listValues()).filter(key => key.startsWith(QUEUE));
    const rows = [];
    for (const key of keys) {
      const item = await gm.getValue(key);
      if (item && item.url) rows.push({key, item});
    }
    return rows.sort((a, b) => a.item.captured_at.localeCompare(b.item.captured_at));
  }

  async function refreshCount() {
    const rows = await queueItems();
    const items = bestVersions(rows);
    const partial = items.filter(item => !item.complete).length;
    queueCount = items.length; partialCount = partial;
    count.textContent = `本地待同步：${items.length} 篇${partial ? `（${partial} 篇待补全文）` : ''}`;
    paintStatus();
    return rows;
  }

  function bestVersions(rows) {
    const unique = new Map();
    for (const {item} of rows) {
      const previous = unique.get(item.url);
      if (!previous || (!previous.complete && item.complete) || previous.complete === item.complete) unique.set(item.url, item);
    }
    return [...unique.values()];
  }

  function publicRecord(item) {
    const {_revision, ...record} = item;
    return record;
  }

  async function save(record) {
    const id = canonical(record.url, record.url);
    if (!id) throw new Error('素材链接不正确，未保存。');
    const previous = (await queueItems()).map(row => row.item).filter(item => item.url === record.url);
    if (previous.some(item => item.complete) && !record.complete) return;
    if (previous.some(item => item.text === record.text && item.complete === record.complete && JSON.stringify(item.warnings) === JSON.stringify(record.warnings))) return;
    // Each capture version gets an immutable key. A tab syncing an old version
    // can never delete a newer version captured concurrently by another tab.
    const revision = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const key = `${QUEUE}${id.key}:${revision}`;
    await gm.setValue(key, {...record, _revision: revision});
    await refreshCount();
  }

  function request(path, payload) {
    const failure = (code, text, status = 0) => Object.assign(new Error(text), {code, status});
    if (!paired) return Promise.reject(failure('unpaired', '尚未配对'));
    if (!gm.xmlHttpRequest) return Promise.reject(failure('permission', '脚本缺少网络请求权限'));
    // Resolve via callbacks as well, for managers with different Promise behavior.
    return new Promise((resolve, reject) => {
      let settled = false;
      let call;
      const finish = (error, result) => {
        if (settled) return;
        settled = true; clearTimeout(watchdog);
        error ? reject(error) : resolve(result);
      };
      const watchdog = setTimeout(() => {
        finish(failure('network', '连接本地工具超时'));
        try { call?.abort?.(); } catch (_) { /* The unsent/uncertain item remains queued. */ }
      }, 6500);
      const done = response => {
        if (settled) return;
        const status = response?.status || 0;
        let result;
        try { result = JSON.parse(response.responseText); } catch (_) { result = null; }
        if (!status) { finish(failure('network', '未连接到本地工具')); return; }
        if (status === 401 || status === 403) { finish(failure('auth', '配对或访问权限未通过', status)); return; }
        if (status < 200 || status >= 300) {
          const detail = typeof result?.error === 'string' ? `：${result.error.slice(0, 240)}` : '';
          finish(failure('rejected', `本地服务未接受素材 (${status})${detail}`, status)); return;
        }
        if (!result || result.ok !== true) { finish(failure('invalid', '本地服务没有返回有效的保存确认')); return; }
        finish(null, result);
      };
      const fail = () => finish(failure('network', '本地笔记本未连接'));
      try {
        call = gm.xmlHttpRequest({method: payload ? 'POST' : 'GET', url: BRIDGE + path,
          headers: {'X-ZN-Token': TOKEN, ...(payload ? {'Content-Type': 'application/json'} : {})},
          ...(payload ? {data: JSON.stringify(payload)} : {}), timeout: 5000, responseType: 'text',
          onload: done, onerror: fail, ontimeout: fail, onabort: fail});
        if (call && typeof call.then === 'function') call.then(done, fail);
      } catch (_) { fail(); }
    });
  }

  async function sync(announce = false) {
    if (syncing) { syncRequested = true; return; }
    if (!paired) {
      setSync('unpaired', '尚未配对：请从本地笔记本下载配对脚本并覆盖安装，再刷新知乎。待同步素材保存在本浏览器，也可先导出 JSON。');
      return;
    }
    syncing = true;
    let succeeded = false;
    const receipts = new Map();
    if (announce || queueCount || syncState === 'connecting') setSync('syncing', '正在连接本地工具并同步；收到保存确认前，素材会一直保留在本浏览器。');
    try {
      await request('/api/capture/status');
      for (const {key, item} of await queueItems()) {
        const result = await request('/api/capture', publicRecord(item));
        if (result.id !== canonical(item.url, item.url)?.key) throw Object.assign(new Error('本地服务确认的条目与素材不一致，已保留待同步副本。'), {code: 'invalid'});
        const latest = await gm.getValue(key);
        // The immutable key identifies exactly the acknowledged capture version.
        if (latest?._revision === item._revision) await gm.deleteValue(key);
        receipts.set(result.id, result);
      }
      if (receipts.size) {
        const rows = [...receipts.values()];
        const incomplete = rows.filter(row => row.status === 'incomplete').length;
        const existing = rows.filter(row => row.status === 'existing').length;
        const duplicate = rows.filter(row => row.duplicate && row.status !== 'existing').length;
        const messages = [`已同步 ${rows.length} 篇到本地笔记本。`];
        if (incomplete) messages.push(`${incomplete} 篇待补全文：在笔记本点“!”或“查看采集正文”查看具体原因，补全后重新采集。`);
        if (existing) messages.push(`${existing} 篇旧文档已记录：笔记本会标为“原文档已有”，不会再次整理。`);
        if (duplicate) messages.push(`${duplicate} 篇已存在：已对应到同一条笔记，不会新增重复条目。`);
        if (rows.some(row => row.status === 'pending')) messages.push('完整正文可在笔记本的“待整理”中找到。');
        if (rows.some(row => ['queued', 'summarizing'].includes(row.status))) messages.push('AI 整理已排队或正在进行。');
        receiptLabel = incomplete ? '待补全文' : (existing || duplicate ? '已存在' : '已同步');
        lastReceipt = messages.join('\n');
        if (!/失败|待确认/.test(notice.label)) say('');
      }
      succeeded = true;
      setSync('connected', lastReceipt || '已连接本地笔记本，当前没有待同步素材。');
    } catch (error) {
      const kept = '未确认保存的素材仍在本浏览器，恢复连接后可重试或导出 JSON。';
      const prefix = receipts.size ? `本次已同步 ${receipts.size} 篇。\n` : '';
      if (error.code === 'auth') setSync('auth', `${prefix}配对或权限检查未通过 (${error.status})。请从正在运行的本地笔记本重新下载配对脚本、覆盖安装，再刷新知乎。\n${kept}`);
      else if (error.code === 'network') setSync('offline', `${prefix}本地工具未连接：可能尚未启动，或浏览器请求被拦截。请启动本地工具后点“同步”。\n${kept}`);
      else setSync('error', `${prefix}${error.message}\n${kept}`);
    } finally {
      syncing = false;
      await refreshCount();
      const again = syncRequested; syncRequested = false;
      if (again && succeeded) void sync(false).catch(error => say(error.message, {label: '同步失败'}));
    }
  }

  function watchExpansion(card, initial) {
    pending.get(initial.url)?.disconnect();
    let timer;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!card.isConnected) {
          observer.disconnect(); pending.delete(initial.url);
          say('页面已重新加载这条回答，之前的内容仍已保存。请展开全文后点“采集当前篇”补全。', {label: '待补全文', url: initial.url});
          return;
        }
        try {
          const next = extract(card, document, initial.source);
          if (next.url !== initial.url) { observer.disconnect(); pending.delete(initial.url); return; }
          next.captured_at = initial.captured_at;
          next.captured_date = initial.captured_date;
          await save(next);
          if (next.complete) {
            observer.disconnect(); pending.delete(initial.url);
            say('已补全展开后的正文，正在尝试同步。');
            await sync(true);
          }
        } catch (_) { say('之前的内容仍已保存，但未能补全正文。请打开回答独立页面，展开后点“采集当前篇”。', {label: '待补全文', url: initial.url}); }
      }, 700);
    });
    observer.observe(card, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'style']});
    pending.set(initial.url, observer);
  }

  async function capture(card, source) {
    const record = extract(card, document, source);
    await save(record);
    pending.get(record.url)?.disconnect(); pending.delete(record.url);
    say(record.complete ? '正文已加入本地待同步队列。' : `本次读取 ${record.text.length} 字符，尚未确认全文。${record.warnings.join(' ')}`, {label: record.complete ? '' : '待补全文', url: record.complete ? '' : record.url});
    if (!record.complete) watchExpansion(card, record);
    await sync(record.complete);
  }

  shadow.querySelector('[data-action="manual"]').addEventListener('click', async () => {
    try { await capture(manualTarget(document), 'manual'); } catch (error) { say(error.message, {label: '采集失败', open: true}); }
  });
  shadow.querySelector('[data-action="sync"]').addEventListener('click', () => sync(true).catch(error => say(error.message, {label: '同步失败'})));
  shadow.querySelector('[data-action="export"]').addEventListener('click', async () => {
    try {
      const items = bestVersions(await queueItems()).map(publicRecord);
      if (!items.length) { say('本地队列为空。已同步的素材请在本地笔记本中导出。'); return; }
      const blob = new Blob([JSON.stringify({schema: 'zhihu-notes-source-v1', exported_at: new Date().toISOString(), items}, null, 2)], {type: 'application/json;charset=utf-8'});
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = `zhihu-source-${localDate()}-${Date.now()}.json`;
      shadow.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      say(`已导出 ${items.length} 篇素材，浏览器中的待同步队列仍保留。`);
    } catch (error) { say(`导出失败：${error.message}`); }
  });
  shadow.querySelector('[data-action="notebook"]').addEventListener('click', () => {
    if (!paired) { say('请先启动下载包里的本地工具，再从笔记本下载并安装配对脚本。当前仍可采集与导出。'); return; }
    window.open(BRIDGE + '/', '_blank', 'noopener');
  });
  checkbox.addEventListener('change', async () => {
    enabled = checkbox.checked;
    paintStatus();
    try { await gm.setValue('zn:enabled', enabled); } catch (error) { say(`开关设置未保存：${error.message}`, {label: '设置失败'}); return; }
    say(enabled ? '已开启：你在本浏览器点赞后会自动采集正文。' : '已暂停自动采集，手动采集仍可使用。');
  });
  document.addEventListener('click', async event => {
    if (!enabled) return;
    const target = likeTarget(event, document, true);
    if (!target) {
      if (voteButton(event)) say('检测到了赞同操作，但未能确定对应的回答。请打开该回答的独立页面，再点“采集当前篇”。', {label: '采集待确认', open: true});
      return;
    }
    let expected;
    try { expected = {...identity(target.card, document), page: document.location.href}; }
    catch (error) { if (!active(target.button)) say(error.message, {label: '采集待确认', open: true}); return; }
    const previous = votes.get(expected.key);
    if (previous) previous.cancelled = true;
    if (active(target.button)) { votes.delete(expected.key); return; }
    const ticket = {cancelled: false};
    votes.set(expected.key, ticket);
    try {
      const result = await stableActive(target, expected, document, {cancelled: () => !enabled || ticket.cancelled});
      if (!enabled || ticket.cancelled || votes.get(expected.key) !== ticket) return;
      if (result.ok) await capture(result.card, 'like');
      else if (result.reason !== 'cancelled') say('未能确认刚才的赞同，暂未自动采集。若知乎已显示“已赞同”，请展开全文后点“采集当前篇”；列表页请先打开这篇回答。', {label: '采集待确认', open: true, url: expected.url});
    } catch (error) { say(error.message, {label: '采集失败', open: true, url: expected.url}); }
    finally { if (votes.get(expected.key) === ticket) votes.delete(expected.key); }
  }, true);

  (async () => {
    enabled = (await gm.getValue('zn:enabled', true)) !== false;
    checkbox.checked = enabled;
    await refreshCount();
    say(paired ? '正文先保存在本浏览器，再同步到你的本地笔记本。只采集你在此浏览器中的新点赞。' : '未配对模式：可采集与导出正文。自动同步需安装本地笔记本提供的配对脚本。');
    await sync(false);
    setInterval(() => { refreshCount().then(() => sync(false)).catch(error => say(`读取本地队列失败：${error.message}`, {label: '队列失败'})); }, 30000);
  })().catch(error => { say(`初始化失败：${error.message}`, {label: '启动失败', open: true}); });
})();
