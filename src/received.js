// Reads what an app received without opening a browser: a saved reply, a page, a script, or a
// recording (HAR) from the network tab of a browser or from a phone's proxy.
import { ownHeaders } from './headers.js';
import { readHtml } from './html.js';
import { expand, readBody, scriptData } from './parse.js';
import { readRows } from './table.js';

const BINARY = /^(image|font|audio|video)\/|text\/css|wasm/;

/** One reply as documents. `type` is a content type, or empty when it is not known. */
export function readReply(where, text, type = '') {
  if (/html/.test(type) || (!type && /^\s*<(!doctype|html|[a-z][^>]*>)/i.test(text))) return readHtml(where, text);
  const value = readBody(text, type);
  return value ? [{ where, value }] : [];
}

function readRecording(har) {
  const { entries } = har.log;
  const skipped = [];
  // Browsers write the time of a message in seconds, and of a page as a date.
  const ms = (time) => (time > 1e11 ? time : time * 1000);
  const type = (e) => e.response?.content?.mimeType ?? '';
  const opened = entries.filter((e) => /html/.test(type(e))).map((e) => Date.parse(e.startedDateTime));
  const pushed = (time) => (time > 0 ? { live: true, time, acted: Math.max(-Infinity, ...opened.filter((t) => t <= time)) } : {});
  const bodyOf = ({ text = '', encoding } = {}) => (encoding === 'base64' ? Buffer.from(text, 'base64').toString('utf8') : text);
  // A page that asks for the same thing again and gets something new follows a live quiz. Long numbers are times.
  const what = ({ method, url, postData }) => `${method} ${url} ${postData?.text ?? ''}`.replace(/\d{10,}/g, '#');
  const replies = new Map();
  for (const { request, response } of entries) replies.set(what(request), (replies.get(what(request)) ?? new Set()).add(response?.content?.text));
  const known = new Set();
  const documents = entries.flatMap((entry) => {
    const { request, response = {}, _webSocketMessages: messages = [] } = entry;
    const { pathname, search } = new URL(request.url);
    const where = `${request.method} ${pathname}${search}`;
    const { size = 0 } = response.content ?? {};
    const text = bodyOf(response.content);
    // The same reply once more counts from the first time it came.
    const copy = `${what(request)}\n${text}`;
    if (text && known.has(copy)) return [];
    known.add(copy);
    const cookies = Object.fromEntries((response.cookies ?? []).map((c) => [c.name, c.value]));
    const at = Date.parse(entry.startedDateTime) + (entry.time > 0 ? entry.time : 0);
    const when = replies.get(what(request)).size > 1 && !/html/.test(type(entry)) ? pushed(at) : at > 0 ? { time: at } : {};
    const headers = ownHeaders((response.headers ?? []).map((h) => [h.name, String(h.value)]));
    const out = headers ? [{ where: `${where}, headers`, value: expand(headers), ...when }] : [];
    if (/event-stream/.test(type(entry)) && text) {
      // Only the order of the messages is known, so each is taken to come long after the one before.
      skipped.push(`${where} for the time of each message, which a recording leaves out`);
      out.push(...text.split(/(?:\r?\n){2,}/).filter((t) => t.trim()).flatMap((t, i) => readReply(where, t, type(entry)).map((d) => ({ ...d, live: true, time: at + i * 1e9, acted: -Infinity }))));
    }
    else if (!text && size > 0 && !BINARY.test(type(entry))) skipped.push(`${where} (its content is not in the recording)`);
    else if (text && !BINARY.test(type(entry))) {
      out.push(...readReply(where, text, type(entry)).map((d) => ({ ...d, ...when })));
    }
    if (Object.keys(cookies).length) out.push({ where: 'cookies', value: expand(cookies), ...when });
    out.push(...messages.filter((m) => m.type === 'receive').flatMap((m) => readReply(`WebSocket ${pathname}`, m.data, 'text').map((d) => ({ ...d, ...pushed(ms(m.time)) }))));
    return out;
  });
  return { documents, skipped };
}

const TYPES = [[/\.[cm]?[jt]sx?$/i, 'javascript'], [/\.html?$/i, 'html'], [/\.xml$/i, 'xml'], [/\.[ct]sv$/i, 'csv'], [/\.json$/i, 'json']];

/** What the text of a file holds, as { documents, skipped }. Without a known ending, its content tells what it is. */
export function readSaved(name, text) {
  let whole;
  try { whole = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { /* not JSON */ }
  if (Array.isArray(whole?.log?.entries)) return readRecording(whole);
  if (/\.har$/i.test(name)) throw new Error(`${name} is not a HAR recording`);
  const ending = TYPES.find(([e]) => e.test(name))?.[1] ?? '';
  const type = ending === 'json' && whole === undefined ? '' : ending;
  // A script may have commas in its first line or a question on each, and a table
  // of quoted texts may pass for a script.
  const code = !type && whole === undefined && /[=({]/.test(text.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/gs, '')) ? scriptData(text) : undefined;
  if (code && !/^\s*</.test(text)) return { documents: [{ where: name, value: expand(code) }], skipped: [] };
  let documents = readReply(name, text, type);
  if (!type && (!documents.length || Object.keys(documents[0].value).join() === '(text)')) {
    const value = readRows(text) ?? scriptData(text);
    if (value) documents = [{ where: name, value: expand(value) }];
  }
  return { documents, skipped: [] };
}
