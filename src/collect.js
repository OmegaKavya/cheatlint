// Opens the quiz in a browser and keeps everything the page is given before anything is answered.
import { chromium } from 'playwright-core';
import { expand, readText, scriptData } from './parse.js';

const MAX_BYTES = 15_000_000;
const SKIP = /^(image|font|audio|video)\/|text\/css|wasm/;

/** Runs in the page: an HTML document as nested plain objects, scripts kept apart. */
function readHtml(source) {
  const doc = source === null ? document : new DOMParser().parseFromString(source, 'text/html');
  const scripts = [];
  const walk = (el) => {
    const out = {};
    for (const a of el.attributes) out[`@${a.name}`] = a.value;
    // The live state, which the attributes do not show.
    if (source === null && 'checked' in el && el.checked) out['@checked'] = 'checked';
    const kids = [];
    for (const n of el.childNodes) {
      if (n.nodeType === 8 && n.data.trim()) kids.push({ '#comment': n.data });
      if (n.nodeType !== 1) continue;
      if (n.localName === 'script') {
        scripts.push({ type: n.type, id: n.id, text: n.src ? '' : n.textContent });
        continue;
      }
      if (n.localName === 'style') continue;
      kids.push(walk(n.localName === 'template' ? Object.assign(n.content.cloneNode(true), { attributes: n.attributes }) : n));
    }
    const text = el.localName === 'html' || el.localName === 'body' ? '' : el.textContent.replace(/\s+/g, ' ').trim();
    if (text && text.length < 2000) out['#text'] = text;
    if (kids.length) out[el.localName || 'fragment'] = kids;
    return out;
  };
  return { tree: walk(doc.documentElement), scripts };
}

/** Runs in the page: storage, and the global variables the page's own scripts made. */
function readState() {
  const store = (s) => Object.fromEntries(Object.keys(s).map((k) => [k, s.getItem(k)]));
  const frame = document.createElement('iframe');
  document.documentElement.append(frame);
  const usual = new Set(Object.getOwnPropertyNames(frame.contentWindow));
  frame.remove();
  const globals = {};
  for (const name of Object.getOwnPropertyNames(window)) {
    if (usual.has(name) || /^\d+$/.test(name)) continue;
    try {
      const v = window[name];
      if (typeof v === 'function' || v instanceof Node || v === window) continue;
      const text = JSON.stringify(v);
      if (text && text.length < 5_000_000) globals[name] = JSON.parse(text);
    } catch { /* not plain data */ }
  }
  const safe = (f) => { try { return f(); } catch { return {}; } };
  return { localStorage: safe(() => store(localStorage)), sessionStorage: safe(() => store(sessionStorage)), globals };
}

const place = (url) => {
  const u = new URL(url);
  return u.protocol === 'data:' || u.protocol === 'blob:' ? `${u.protocol}...` : u.pathname + (/socket\.?io/.test(u.pathname) ? '' : u.search);
};

/**
 * Documents come back in the order they arrived, so that a value can be matched with the question
 * that was open at the time.
 * @returns {Promise<{documents: {where: string, value: any}[], skipped: string[]}>}
 */
export async function collect(url, { steps = [], wait = 1000, login, reload = true, headed = false, browser: channel = 'chrome', timeout = 30_000 } = {}) {
  const browser = await chromium.launch({ channel, headless: !headed });
  try {
    const context = await browser.newContext({ storageState: login });
    const documents = [];
    const skipped = [];
    const html = [];
    const reading = new Set();
    let clock = 0;
    const add = (where, value, at = clock++) => {
      if (value !== undefined && value !== null && typeof value === 'object') documents.push({ where, value, at });
    };
    context.on('response', (response) => {
      const type = (response.headers()['content-type'] ?? '').toLowerCase();
      const status = response.status();
      if (SKIP.test(type) || status === 204 || status === 304 || (status >= 300 && status < 400)) return;
      const where = `${response.request().method()} ${place(response.url())}`;
      const at = clock++;
      const job = response.body().then((bytes) => {
        if (bytes.length > MAX_BYTES) return skipped.push(`${where} (larger than 15 MB)`);
        const text = bytes.toString('utf8');
        if (type.includes('html')) return html.push([where, text, at]);
        return add(where, readText(text, type), at);
      }, (e) => skipped.push(`${where} (${e.message.split('\n')[0]})`)).finally(() => reading.delete(job));
      reading.add(job);
    });
    const page = await context.newPage();
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') add(`WebSocket ${place(ws.url())}`, readText(payload));
      else skipped.push(`WebSocket ${place(ws.url())} (binary message)`);
    }));
    page.on('dialog', (d) => (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {}));

    const settle = async () => {
      // Pages that poll never go quiet, so this wait is allowed to run out.
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(wait);
    };
    const response = await page.goto(url, { waitUntil: 'load', timeout }).catch((e) => {
      if (/ERR_HTTP_RESPONSE_CODE_FAILURE/.test(e.message)) throw new Error(`${url} answered with an error status and no page`);
      if (/ERR_CONNECTION_REFUSED/.test(e.message)) throw new Error(`nothing is running at ${url}`);
      throw e;
    });
    if (response && !response.ok()) throw new Error(`${url} answered with status ${response.status()}`);
    await settle();
    const readPage = async (label) => {
      const { tree, scripts } = await page.evaluate(readHtml, null);
      add(`the page${label}`, expand(tree));
      return scripts;
    };
    await readPage('');
    const again = async () => {
      await page.reload({ waitUntil: 'load', timeout }).catch((e) => skipped.push(`the page after a reload (${e.message.split('\n')[0]})`));
      await settle();
      await readPage(' after a reload');
    };
    for (const { click: name, type: field, text, reload: now } of steps) {
      if (now) {
        await again();
        continue;
      }
      if (field !== undefined) {
        const named = `[name=${JSON.stringify(field)}], [id=${JSON.stringify(field)}]`;
        const target = page.getByLabel(field, { exact: true }).or(page.getByPlaceholder(field, { exact: true })).or(page.locator(named)).first();
        await target.fill(text, { timeout: 10_000 }).catch(() => {
          throw new Error(`could not type into "${field}": no field with that label, placeholder, name or id`);
        });
        continue;
      }
      const target = page.getByRole('button', { name, exact: true }).or(page.getByText(name, { exact: true })).first();
      await target.click({ timeout: 10_000 }).catch(() => {
        throw new Error(`could not click "${name}": no such button or text on the page`);
      });
      await settle();
      await readPage(` after "${name}"`);
    }

    // A page that is opened again may bring back more than it did the first time.
    if (reload && !steps.some((s) => s.reload)) await again();

    await Promise.allSettled([...reading]);
    for (const [where, text, at] of html) {
      const { tree, scripts } = await page.evaluate(readHtml, text);
      add(where, expand(tree), at);
      for (const s of scripts) {
        if (!s.text.trim()) continue;
        const json = readText(s.text);
        add(`${where}, inline script${s.id ? ` #${s.id}` : ''}`, json ?? expand(scriptData(s.text) ?? null), at);
      }
    }
    const state = await page.evaluate(readState);
    for (const [name, value] of Object.entries(state)) {
      if (Object.keys(value).length) add(name === 'globals' ? 'global variables' : name, expand(value));
    }
    const cookies = await context.cookies(page.url());
    if (cookies.length) add('cookies', expand(Object.fromEntries(cookies.map((c) => [c.name, c.value]))));
    documents.sort((a, b) => a.at - b.at);
    return { documents: documents.map(({ where, value }) => ({ where, value })), skipped };
  } finally {
    await browser.close();
  }
}
