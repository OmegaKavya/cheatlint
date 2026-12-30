// Opens the quiz in a browser and keeps everything the page is given before anything is answered.
import { chromium } from 'playwright-core';
import { readHtml } from './html.js';
import { readLive, readState, watchUnpacking } from './inpage.js';
import { expand, readText } from './parse.js';

const STREAM = /event-stream|ndjson|json-?seq|stream\+json|jsonl/;
const MAX_BYTES = 15_000_000;
// Headers whose content the standard fixes, or that only describe the connection.
const USUAL = /^(accept-|access-control-|age$|allow$|alt-svc$|connection$|content-|cross-origin-|date$|expires$|keep-alive$|last-modified$|nel$|origin-|permissions-policy$|pragma$|referrer-policy$|report|set-cookie$|strict-transport|trailer$|transfer-encoding$|upgrade$|vary$|www-authenticate$|x-(powered-by|frame-options|content-type-options|xss-protection|dns-prefetch|download-options|permitted|ua-compatible))/i;
const SKIP = /^(image|font|audio|video)\/|text\/css|wasm/;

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
    const unpacked = [];
    // A live quiz may ask for its state again and again, without anyone doing anything.
    const watched = steps.some((s) => s.watch !== undefined);
    let clock = 0;
    let acted = Date.now();
    let watching = false;
    // What arrives after nobody did anything was sent by the quiz of its own accord.
    const now = (pushed) => ({ at: clock++, time: Date.now(), acted, live: pushed || watching });
    const add = (where, value, when = now(false)) => {
      if (value !== undefined && value !== null && typeof value === 'object') documents.push({ where, value, ...when });
    };
    const bodies = new Set();
    await context.exposeBinding('cheatlintReport', (_, text) => { unpacked.push([text, now(watched)]); });
    await context.addInitScript(watchUnpacking);
    const busy = new Set();
    context.on('request', (r) => { if (!['eventsource', 'websocket', 'media', 'ping'].includes(r.resourceType())) busy.add(r); });
    for (const end of ['requestfinished', 'requestfailed']) context.on(end, (r) => busy.delete(r));
    context.on('response', (response) => {
      const type = (response.headers()['content-type'] ?? '').toLowerCase();
      const status = response.status();
      if (SKIP.test(type) || status === 204 || status === 304 || (status >= 300 && status < 400)) return;
      const where = `${response.request().method()} ${place(response.url())}`;
      const when = now(watched);
      const extra = Object.fromEntries(Object.entries(response.headers()).filter(([k]) => !USUAL.test(k)).map(([k, v]) => [k, v.replace(/^(?:W\/)?"(.*)"$/s, '$1')]));
      if (Object.keys(extra).length) add(`${where}, headers`, expand(extra), when);
      // A stream is read bit by bit below, as its body may never end.
      if (STREAM.test(type)) return busy.delete(response.request());
      const ended = Promise.race([response.body(), new Promise((_, no) => { setTimeout(no, 20_000, new Error('the reply never ended')).unref(); })]);
      const job = ended.then((bytes) => {
        if (bytes.length > MAX_BYTES) return skipped.push(`${where} (larger than 15 MB)`);
        const text = bytes.toString('utf8');
        bodies.add(text);
        if (type.includes('html')) return readHtml(where, text).forEach((d) => add(d.where, d.value, when));
        return add(where, readText(text, type), when);
      }, (e) => skipped.push(`${where} (${e.message.split('\n')[0]})`)).finally(() => reading.delete(job));
      reading.add(job);
    });
    let page;
    const troubles = [];
    // Sets up every page of the quiz, as some open the questions in a window of their own.
    const follow = async (opened) => {
      page = opened;
      opened.on('close', () => { page = context.pages().at(-1) ?? page; });
      opened.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
        const text = typeof payload === 'string' ? payload : payload.toString('utf8');
        const value = readText(text);
        bodies.add(text.replace(/^[\d-]+(?=[[{])/, ''));
        if (typeof payload === 'string' || (value && !text.includes('\ufffd'))) add(`WebSocket ${place(ws.url())}`, value, now(true));
        else skipped.push(`WebSocket ${place(ws.url())} (binary message)`);
      }));
      opened.on('pageerror', (e) => troubles.push(e.message.split('\n')[0]));
      opened.on('response', (r) => { if (r.status() >= 400) troubles.push(`${place(r.url())} answered with status ${r.status()}`); });
      opened.on('dialog', (d) => (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {}));
      const network = await context.newCDPSession(opened);
      const streams = new Map();
      const read = (id, data) => {
        const stream = streams.get(id);
        if (!stream || !data) return;
        stream.text += stream.decoder.decode(Buffer.from(data, 'base64'), { stream: true });
        const lines = stream.text.split(/\r?\n/);
        stream.text = lines.pop();
        for (const line of lines) {
          if (/^event:/.test(line)) stream.event = line.slice(6).trim();
          if (!line) stream.event = undefined;
          const value = readText(line);
          bodies.add(line.replace(/^data:\s*/, ''));
          if (value !== null && typeof value === 'object') add(stream.where, { [stream.event ?? 'message']: Array.isArray(value) && value.length === 1 ? value[0] : value }, now(true));
        }
      };
      network.on('Network.requestWillBeSent', ({ requestId, request }) => streams.set(requestId, { where: `${request.method} ${place(request.url)}`, text: '', decoder: new TextDecoder() }));
      network.on('Network.responseReceived', ({ requestId, response }) => {
        if (!STREAM.test(response.mimeType) && !STREAM.test(response.headers['content-type'] ?? '')) return streams.delete(requestId);
        return network.send('Network.streamResourceContent', { requestId }).then(({ bufferedData }) => read(requestId, bufferedData), () => {});
      });
      network.on('Network.dataReceived', ({ requestId, data }) => read(requestId, data));
      network.on('Network.loadingFinished', ({ requestId }) => { read(requestId, Buffer.from('\n').toString('base64')); streams.delete(requestId); });
      await network.send('Network.enable');
    };
    let opening;
    await follow(await context.newPage());
    context.on('page', (opened) => { opening = follow(opened).then(() => opened.waitForLoadState('load', { timeout: 10_000 })).catch(() => {}); });
    // A step that finds nothing is often a page that did not start.
    const failed = (what) => new Error(what + (troubles.length ? `. The page had trouble: ${troubles.slice(0, 3).join('; ')}` : ''));

    const settle = async () => {
      await opening;
      // Quiet for half a second. Streams stay open for ever, and pages that poll may never go quiet.
      const end = Date.now() + 10_000;
      for (let quiet = Date.now(); Date.now() < end && Date.now() - quiet < 500;) {
        if (busy.size) quiet = Date.now();
        await page.waitForTimeout(50);
      }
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
      for (const frame of page.frames()) {
        const name = frame === page.mainFrame() ? '' : `, frame ${place(frame.url() || 'about:blank')}`;
        await frame.evaluate(readLive).then((v) => add(`the page${label}${name}`, expand(v)), () => {});
      }
    };
    await readPage('');
    const again = async () => {
      acted = Date.now();
      watching = false;
      await page.reload({ waitUntil: 'load', timeout }).catch((e) => skipped.push(`the page after a reload (${e.message.split('\n')[0]})`));
      await settle();
      await readPage(' after a reload');
    };
    // Variables made with let and const at the top of a script, which the window does not hold.
    const readNames = async () => {
      const runtime = await context.newCDPSession(page);
      const out = {};
      try {
        const { names } = await runtime.send('Runtime.globalLexicalScopeNames');
        for (const name of names.slice(0, 500)) {
          const { result } = await runtime.send('Runtime.evaluate', { expression: `(() => { try { const v = ${name}; return typeof v === 'object' && !(v instanceof Node) ? JSON.stringify(v)?.slice(0, 5e6) : undefined; } catch { return undefined; } })()`, returnByValue: true });
          try { if (result.value) out[name] = JSON.parse(result.value); } catch { /* cut short */ }
        }
      } catch { /* the page moved on */ }
      await runtime.detach().catch(() => {});
      return out;
    };
    const readStores = async () => {
      for (const frame of page.frames()) {
        const main = frame === page.mainFrame();
        const got = await frame.evaluate(readState, main ? await readNames() : {}).catch((e) => { if (main) throw e; return {}; });
        for (const [name, value] of Object.entries(got)) {
          if (Object.keys(value).length) add(main ? name : `${name}, frame ${place(frame.url() || 'about:blank')}`, expand(value));
        }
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
    // Leaves out what the page only parsed as it came.
    for (const [text, when] of unpacked) if (!bodies.has(text)) add('data the page unpacked', expand(JSON.parse(text)), when);
    documents.sort((a, b) => a.at - b.at);
    return { documents: documents.map(({ at, ...document }) => document), skipped };
  } finally {
    await browser.close();
  }
}
