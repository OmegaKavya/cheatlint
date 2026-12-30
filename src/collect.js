// Opens the quiz in a browser and keeps everything the page is given before anything is answered.
import { chromium } from 'playwright-core';
import { readHtml } from './html.js';
import { expand, readText } from './parse.js';

const MAX_BYTES = 15_000_000;
const SKIP = /^(image|font|audio|video)\/|text\/css|wasm/;

/** Runs in the page: the live document as nested plain objects, without its scripts. */
function readLive() {
  const walk = (el) => {
    const out = {};
    for (const a of el.attributes) out[`@${a.name}`] = a.value;
    // The live state, which the attributes do not show.
    if ('checked' in el && el.checked) out['@checked'] = 'checked';
    const kids = [];
    for (const n of el.childNodes) {
      if (n.nodeType === 8 && n.data.trim()) kids.push({ '#comment': n.data });
      if (n.nodeType !== 1 || n.localName === 'script' || n.localName === 'style') continue;
      kids.push(walk(n));
    }
    const text = el.localName === 'html' || el.localName === 'body' ? '' : el.textContent.replace(/\s+/g, ' ').trim();
    if (text && text.length < 2000) out['#text'] = text;
    if (kids.length) out[el.localName] = kids;
    return out;
  };
  return walk(document.documentElement);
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
 * @returns {Promise<{documents: {where: string, value: any, live: boolean, time: number, acted: number}[], skipped: string[]}>}
 */
export async function collect(url, { steps = [], wait = 1000, login, reload = true, headed = false, browser: channel = 'chrome', timeout = 30_000 } = {}) {
  const browser = await chromium.launch({ channel, headless: !headed }).catch((e) => {
    if (!/is not found at|Executable doesn't exist/.test(e.message)) throw e;
    throw new Error(`could not find the browser "${channel}". Install Google Chrome, or choose another with --browser (chrome, msedge or chromium; chromium needs: npx playwright install chromium)`);
  });
  try {
    const context = await browser.newContext({ storageState: login });
    const documents = [];
    const skipped = [];
    const reading = new Set();
    let clock = 0;
    let acted = Date.now();
    let watching = false;
    // What arrives after nobody did anything was sent by the quiz of its own accord.
    const now = (pushed) => ({ at: clock++, time: Date.now(), acted, live: pushed || watching });
    const add = (where, value, when = now(false)) => {
      if (value !== undefined && value !== null && typeof value === 'object') documents.push({ where, value, ...when });
    };
    context.on('response', (response) => {
      const type = (response.headers()['content-type'] ?? '').toLowerCase();
      const status = response.status();
      if (SKIP.test(type) || status === 204 || status === 304 || (status >= 300 && status < 400)) return;
      const where = `${response.request().method()} ${place(response.url())}`;
      // The messages of a stream are read one by one below; its body never ends.
      if (type.includes('event-stream') && response.request().resourceType() === 'eventsource') return;
      // A live quiz may ask for its state again and again, without anyone doing anything.
      const when = now(steps.some((s) => s.watch !== undefined));
      const job = response.body().then((bytes) => {
        if (bytes.length > MAX_BYTES) return skipped.push(`${where} (larger than 15 MB)`);
        const text = bytes.toString('utf8');
        if (type.includes('html')) return readHtml(where, text).forEach((d) => add(d.where, d.value, when));
        return add(where, readText(text, type), when);
      }, (e) => skipped.push(`${where} (${e.message.split('\n')[0]})`)).finally(() => reading.delete(job));
      reading.add(job);
    });
    const page = await context.newPage();
    page.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') add(`WebSocket ${place(ws.url())}`, readText(payload), now(true));
      else skipped.push(`WebSocket ${place(ws.url())} (binary message)`);
    }));
    const network = await context.newCDPSession(page);
    const streams = new Map();
    network.on('Network.requestWillBeSent', ({ requestId, type, request }) => { if (type === 'EventSource') streams.set(requestId, `${request.method} ${place(request.url)}`); });
    network.on('Network.eventSourceMessageReceived', ({ requestId, eventName, data }) => {
      const value = readText(data);
      if (value !== null && typeof value === 'object') add(streams.get(requestId) ?? 'event stream', { [eventName || 'message']: value }, now(true));
    });
    await network.send('Network.enable');
    const troubles = [];
    page.on('pageerror', (e) => troubles.push(e.message.split('\n')[0]));
    page.on('response', (r) => { if (r.status() >= 400) troubles.push(`${place(r.url())} answered with status ${r.status()}`); });
    // A step that finds nothing is often a page that did not start.
    const failed = (what) => new Error(what + (troubles.length ? `. The page had trouble: ${troubles.slice(0, 3).join('; ')}` : ''));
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
      add(`the page${label}`, expand(await page.evaluate(readLive)));
    };
    await readPage('');
    const again = async () => {
      acted = Date.now();
      watching = false;
      await page.reload({ waitUntil: 'load', timeout }).catch((e) => skipped.push(`the page after a reload (${e.message.split('\n')[0]})`));
      await settle();
      await readPage(' after a reload');
    };
    const readStores = async () => {
      for (const [name, value] of Object.entries(await page.evaluate(readState))) {
        if (Object.keys(value).length) add(name === 'globals' ? 'global variables' : name, expand(value));
      }
      const cookies = await context.cookies(page.url());
      if (cookies.length) add('cookies', expand(Object.fromEntries(cookies.map((c) => [c.name, c.value]))));
    };
    for (const { click: name, type: field, text, reload: reloads, watch } of steps) {
      if (watch !== undefined) {
        // Read now, or a key that was there from the start would seem to have come at the end.
        await readStores();
        // A live quiz sends its questions one by one, when its host does.
        watching = true;
        await page.waitForTimeout(watch);
        await readPage(' after watching');
        continue;
      }
      if (reloads) {
        await again();
        continue;
      }
      acted = Date.now();
      watching = false;
      if (field !== undefined) {
        const named = `[name=${JSON.stringify(field)}], [id=${JSON.stringify(field)}]`;
        const target = page.getByLabel(field, { exact: true }).or(page.getByPlaceholder(field, { exact: true })).or(page.locator(named)).first();
        await target.fill(text, { timeout: 10_000 }).catch(() => {
          throw failed(`could not type into "${field}": no field with that label, placeholder, name or id`);
        });
        continue;
      }
      const exact = page.getByRole('button', { name, exact: true }).or(page.getByText(name, { exact: true })).first();
      // The name of a button can also hold the name of its icon.
      const loose = page.getByRole('button', { name }).first();
      await exact.or(loose).first().waitFor({ timeout: 10_000 }).catch(() => {});
      await (await exact.count() ? exact : loose).click({ timeout: 10_000 }).catch(() => {
        throw failed(`could not click "${name}": no such button or text on the page`);
      });
      await settle();
      await readPage(` after "${name}"`);
    }

    // A page that is opened again may bring back more than it did the first time. After watching,
    // the quiz may be over, and showing the answers then is fair.
    if (reload && !steps.some((s) => s.reload || s.watch !== undefined)) await again();

    await Promise.allSettled([...reading]);
    await readStores();
    documents.sort((a, b) => a.at - b.at);
    return { documents: documents.map(({ at, ...document }) => document), skipped };
  } finally {
    await browser.close();
  }
}
