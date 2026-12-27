// ==UserScript==
// @name         知乎笔记助手
// @namespace    zhihu-notes-local
// @version      0.1.0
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
  const COMMENTS = '[class*="Comment"], [class*="comment"], [data-za-detail-view-path-module*="Comment"]';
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

  function ownNodes(card, selector) {
    return [...card.querySelectorAll(selector)].filter(node => !node.closest(COMMENTS) &&
      (!card.matches(ANSWERS) || node.closest(ANSWERS) === card));
  }

  function identity(card, doc) {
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
    if (found.length && found.every(item => item.key === found[0].key)) return found[0];
    if (found.length) throw new Error('回答链接不一致，请打开该回答的独立页面重新采集。');
    const current = canonical(base, base);
    const all = [...doc.querySelectorAll(ANSWERS)].filter(node => !node.parentElement?.closest(ANSWERS));
    if (current?.key.startsWith('answer:') && all.length === 1 && all[0] === card) return current;
    let data;
    try { data = JSON.parse(card.getAttribute('data-zop') || '{}'); } catch (_) { data = {}; }
    const rawId = data.itemId || card.getAttribute('data-answer-id') || '';
    // Numeric IDs beyond 2^53 have already lost precision in JSON.parse.
    const itemId = typeof rawId === 'number' && !Number.isSafeInteger(rawId) ? '' : String(rawId).trim();
    const question = new URL(base).pathname.match(/^\/question\/(\d+)(?:\/|$)/);
    if (/^\d+$/.test(itemId) && question && (!data.type || data.type === 'answer')) {
      return canonical(`https://www.zhihu.com/question/${question[1]}/answer/${itemId}`, base);
    }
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
    if (!body || !result.text) warnings.push('没有读取到正文，请等待页面加载或展开回答后重新采集。');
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
      author: (authorNode?.textContent || '').trim(), text: result.text,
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

  function likeTarget(event, doc) {
    if (!event.isTrusted || !event.target?.closest) return null;
    const button = event.target.closest('button');
    if (!button || button.closest(COMMENTS) || button.disabled || active(button)) return null;
    const label = (button.getAttribute('aria-label') || button.getAttribute('title') || '').trim();
    const positive = button.matches('.VoteButton--up') || /^(赞同|赞同回答|赞同文章|喜欢文章)(?:\s+[\d.,万千亿kKmM+]+)?$/.test(label);
    if (!positive || button.matches('.VoteButton--down') || /反对|不喜欢|取消/.test(label)) return null;
    const card = button.closest(ANSWERS);
    if (card) return {button, card};
    const current = canonical(doc.location.href, doc.location.href);
    const article = current?.key.startsWith('article:') ? articleContainer(doc) : null;
    if (article?.contains(button)) return {button, card: article};
    return null;
  }

  function manualTarget(doc) {
    const current = canonical(doc.location.href, doc.location.href);
    if (current?.key.startsWith('article:')) {
      const card = articleContainer(doc);
      if (card) return card;
    }
    if (current?.key.startsWith('answer:')) {
      const cards = [...doc.querySelectorAll(ANSWERS)].filter(node => !node.parentElement?.closest(ANSWERS));
      if (cards.length === 1) return cards[0];
    }
    throw new Error('请打开某个回答或文章的独立页面，再点“采集当前篇”。问题列表中请直接点赞对应回答。');
  }

  function stableActive(button, duration = 1000, timeout = 6000) {
    return new Promise(resolve => {
      const start = Date.now();
      let since = 0;
      const timer = setInterval(() => {
        if (!button.isConnected || Date.now() - start >= timeout) { clearInterval(timer); resolve(false); return; }
        if (active(button)) {
          if (!since) since = Date.now();
          if (Date.now() - since >= duration) { clearInterval(timer); resolve(true); }
        } else since = 0;
      }, 100);
    });
  }

  // Pure helpers are available only to the Node/CommonJS fixture harness.
  if (typeof module === 'object' && module && module.exports) {
    module.exports = {canonical, identity, plainText, extract, active, likeTarget, manualTarget, stableActive, localDate};
    return;
  }

  if (window.top !== window.self || document.getElementById('zn-notes-assistant')) return;
  const paired = !BRIDGE.includes('__ZN_') && !TOKEN.includes('__ZN_');
  const gm = typeof GM !== 'undefined' ? GM : null;
  let enabled = true;
  let syncing = false;
  const pending = new Map();
  const host = document.createElement('div');
  host.id = 'zn-notes-assistant';
  host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;font-size:14px;';
  const shadow = host.attachShadow({mode: 'closed'});
  shadow.innerHTML = `<style>
    :host{all:initial}*{box-sizing:border-box}button,input{font:inherit}button{cursor:pointer;border:1px solid #d8dce3;border-radius:9px;background:#fff;color:#233044;padding:8px 10px}button:hover{background:#edf4ff}button:disabled{opacity:.6;cursor:wait}
    .wrap{font:13px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#223149}.toggle{display:block;margin-left:auto;color:white;background:#2769ca;border:none;box-shadow:0 3px 18px #0002}.toggle:hover{background:#1659ba}
    .panel{width:310px;max-width:calc(100vw - 36px);background:#fff;border:1px solid #dce2eb;border-radius:14px;padding:15px;margin-bottom:9px;box-shadow:0 7px 30px #0002}.panel[hidden]{display:none}.head{font-size:16px;font-weight:700;margin-bottom:8px}.actions{display:flex;gap:6px;flex-wrap:wrap;margin:11px 0}label{display:block}input{margin-right:6px}.note{font-size:12px;line-height:1.6;color:#52627a;white-space:pre-wrap;overflow-wrap:anywhere}.count{margin:7px 0;color:#52627a}a{color:#2769ca}
    </style><div class="wrap"><section class="panel" hidden><div class="head">知乎笔记助手</div><label><input type="checkbox" checked>点赞后自动采集</label><div class="count">正在读取本地队列…</div><div class="actions"><button data-action="manual">采集当前篇</button><button data-action="sync">同步</button><button data-action="export">导出正文 JSON</button><button data-action="notebook">打开笔记本</button></div><div class="note" role="status" aria-live="polite"></div></section><button class="toggle" aria-expanded="false">知乎笔记</button></div>`;
  document.documentElement.appendChild(host);
  const panel = shadow.querySelector('.panel');
  const toggle = shadow.querySelector('.toggle');
  const checkbox = shadow.querySelector('input');
  const message = shadow.querySelector('.note');
  const count = shadow.querySelector('.count');
  const say = text => { message.textContent = text; };
  toggle.addEventListener('click', () => { panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden)); refreshCount().catch(error => say(error.message)); });

  if (!gm?.getValue || !gm?.setValue || !gm?.listValues || !gm?.deleteValue) {
    say('未获得脚本存储权限。请在 Userscripts 或 Tampermonkey 中安装并启用此脚本。');
    panel.hidden = false;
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
    count.textContent = `本地待同步：${items.length} 篇${partial ? `（${partial} 篇待补全文）` : ''}`;
    toggle.textContent = items.length ? `知乎笔记 · ${items.length}` : '知乎笔记';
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
    if (!paired) return Promise.reject(new Error('尚未配对'));
    if (!gm.xmlHttpRequest) return Promise.reject(new Error('脚本缺少网络请求权限'));
    // Resolve via callbacks as well, for managers with different Promise behavior.
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = response => {
        if (settled) return;
        settled = true;
        if (response.status < 200 || response.status >= 300) { reject(new Error(`本地服务返回 ${response.status}`)); return; }
        try { const result = JSON.parse(response.responseText); if (result.ok === false) throw new Error('本地服务未接受素材'); resolve(result); }
        catch (_) { reject(new Error('本地服务返回内容不正确')); }
      };
      const fail = () => { if (!settled) { settled = true; reject(new Error('本地笔记本未连接')); } };
      try {
        const call = gm.xmlHttpRequest({method: payload ? 'POST' : 'GET', url: BRIDGE + path,
          headers: {'X-ZN-Token': TOKEN, ...(payload ? {'Content-Type': 'application/json'} : {})},
          ...(payload ? {data: JSON.stringify(payload)} : {}), timeout: 5000, responseType: 'text',
          onload: done, onerror: fail, ontimeout: fail, onabort: fail});
        if (call && typeof call.then === 'function') call.then(done, fail);
      } catch (_) { fail(); }
    });
  }

  async function sync(announce = false) {
    if (syncing) return;
    if (!paired) {
      if (announce) say('素材已保存在本浏览器。请从本地笔记本下载“配对脚本”并替换本脚本；也可先导出 JSON。');
      return;
    }
    syncing = true;
    let sent = 0;
    try {
      await request('/api/capture/status');
      for (const {key, item} of await queueItems()) {
        const result = await request('/api/capture', publicRecord(item));
        if (!result.ok) throw new Error('本地服务未确认保存');
        const latest = await gm.getValue(key);
        // The immutable key identifies exactly the acknowledged capture version.
        if (latest?._revision === item._revision) await gm.deleteValue(key);
        sent++;
      }
      if (sent || announce) say(sent ? `已同步 ${sent} 篇到本地笔记本。可在笔记本中检查正文、生成或修改笔记。` : '已连接本地笔记本，当前没有待同步素材。');
    } catch (_) {
      if (announce || sent) say('本地笔记本未连接或尚未接受素材。待同步内容仍保存在本浏览器；启动本地工具后点“同步”。');
    } finally { syncing = false; await refreshCount(); }
  }

  function watchExpansion(card, initial) {
    pending.get(initial.url)?.disconnect();
    let timer;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!card.isConnected) { observer.disconnect(); pending.delete(initial.url); return; }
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
        } catch (_) { /* Keep the already saved partial record for manual review. */ }
      }, 700);
    });
    observer.observe(card, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'style']});
    pending.set(initial.url, observer);
  }

  async function capture(card, source) {
    const record = extract(card, document, source);
    await save(record);
    say(record.complete ? '正文已保存在本浏览器，正在尝试同步。' : '已保存当前内容，但尚未确认全文。请展开回答，或打开独立页面后点“采集当前篇”。');
    if (!record.complete) watchExpansion(card, record);
    await sync(record.complete);
  }

  shadow.querySelector('[data-action="manual"]').addEventListener('click', async () => {
    try { await capture(manualTarget(document), 'manual'); } catch (error) { say(error.message); panel.hidden = false; }
  });
  shadow.querySelector('[data-action="sync"]').addEventListener('click', () => sync(true).catch(error => say(error.message)));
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
    await gm.setValue('zn:enabled', enabled);
    say(enabled ? '已开启：你在本浏览器点赞后会自动采集正文。' : '已暂停自动采集，手动采集仍可使用。');
  });
  document.addEventListener('click', async event => {
    if (!enabled) return;
    const target = likeTarget(event, document);
    if (!target) return;
    if (await stableActive(target.button)) {
      if (!enabled) return;
      try { await capture(target.card, 'like'); }
      catch (error) { say(error.message); panel.hidden = false; }
    }
  }, true);

  (async () => {
    enabled = (await gm.getValue('zn:enabled', true)) !== false;
    checkbox.checked = enabled;
    await refreshCount();
    say(paired ? '正文先保存在本浏览器，再同步到你的本地笔记本。只采集你在此浏览器中的新点赞。' : '未配对模式：可采集与导出正文。自动同步需安装本地笔记本提供的配对脚本。');
    await sync(false);
    setInterval(() => { refreshCount().then(() => sync(false)).catch(error => say(`读取本地队列失败：${error.message}`)); }, 30000);
  })().catch(error => { say(`初始化失败：${error.message}`); panel.hidden = false; });
})();
