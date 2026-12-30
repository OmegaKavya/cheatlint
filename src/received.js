// Reads what an app received without opening a browser: a saved reply, a page, a script, or a
// recording (HAR) from the network tab of a browser or from a phone's proxy.
import { readHtml } from './html.js';
import { expand, readText } from './parse.js';

const BINARY = /^(image|font|audio|video)\/|text\/css|wasm/;

/** One reply as documents. `type` is a content type, or empty when it is not known. */
export function readReply(where, text, type = '') {
  if (/html/.test(type) || (!type && /^\s*<(!doctype|html|[a-z][^>]*>)/i.test(text))) return readHtml(where, text);
  const value = readText(text, type);
  return value !== null && typeof value === 'object' ? [{ where, value }] : [];
}

function readRecording(har) {
  return har.log.entries.flatMap(({ request, response, _webSocketMessages: messages = [] }) => {
    const { pathname, search } = new URL(request.url);
    const { text = '', encoding, mimeType = '' } = response.content ?? {};
    const body = encoding === 'base64' ? Buffer.from(text, 'base64').toString('utf8') : text;
    const cookies = Object.fromEntries((response.cookies ?? []).map((c) => [c.name, c.value]));
    return [
      ...(text && !BINARY.test(mimeType) ? readReply(`${request.method} ${pathname}${search}`, body, mimeType) : []),
      ...(Object.keys(cookies).length ? [{ where: 'cookies', value: expand(cookies) }] : []),
      ...messages.filter((m) => m.type === 'receive').flatMap((m) => readReply(`WebSocket ${pathname}`, m.data, 'text')),
    ];
  });
}

/** Documents from the text of a file. */
export function readSaved(name, text) {
  if (/\.har$/i.test(name)) {
    let har;
    try { har = JSON.parse(text); } catch { /* told below */ }
    if (!Array.isArray(har?.log?.entries)) throw new Error(`${name} is not a HAR recording`);
    return readRecording(har);
  }
  return readReply(name, text, /\.[cm]?[jt]sx?$/i.test(name) ? 'javascript' : /\.html?$/i.test(name) ? 'html' : '');
}
