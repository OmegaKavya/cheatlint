// Reads HTML text as nested plain objects, without a browser. The shape matches what
// collect.js reads from a live page: "@name" for attributes, "#text" and "#comment" for text.
import { parse } from 'parse5';
import { expand, readText } from './parse.js';

const textOf = (node) => (node.nodeName === '#text' ? node.value
  : ['script', 'style'].includes(node.nodeName) ? '' : (node.childNodes ?? []).map(textOf).join(''));

function readTree(source) {
  const scripts = [];
  const walk = (el) => {
    const out = Object.fromEntries(el.attrs.map((a) => [`@${a.name}`, a.value]));
    const kids = [];
    for (const n of (el.content ?? el).childNodes) {
      if (n.nodeName === '#comment' && n.data.trim()) kids.push({ '#comment': n.data });
      if (!n.tagName || n.tagName === 'style') continue;
      if (n.tagName === 'script') {
        const get = (name) => n.attrs.find((a) => a.name === name)?.value;
        scripts.push({ id: get('id'), text: get('src') ? '' : n.childNodes.map((c) => c.value).join('') });
      } else kids.push(walk(n));
    }
    const text = el.tagName === 'html' || el.tagName === 'body' ? '' : textOf(el.content ?? el).replace(/\s+/g, ' ').trim();
    // A long text that only repeats the elements inside it is left out.
    if (text && (text.length < 2000 || !kids.some((k) => !k['#comment']))) out['#text'] = text;
    if (kids.length) out[el.tagName] = kids;
    return out;
  };
  return { tree: walk(parse(source).childNodes.find((n) => n.tagName === 'html')), scripts };
}

/** The page and its inline scripts, each as { where, value }. */
export function readHtml(where, source) {
  const { tree, scripts } = readTree(source);
  // A page streamed by Next.js comes as pieces of one text, cut anywhere.
  const pieces = scripts.map((s) => s.text.match(/__next_f\.push\(\[1,\s*("[^]*")\]\)/)?.[1]);
  if (pieces.some(Boolean)) {
    const text = pieces.filter(Boolean).map((p) => { try { return JSON.parse(p); } catch { return ''; } }).join('');
    scripts.push({ id: 'streamed', text });
    pieces.forEach((p, i) => { if (p) scripts[i].text = ''; });
  }
  return [{ where, value: expand(tree) }, ...scripts.filter((s) => s.text.trim()).map((s) => ({
    where: `${where}, inline script${s.id ? ` #${s.id}` : ''}`,
    // As a script first: one line of a list can pass for a message of its own.
    value: readText(s.text, 'javascript') ?? readText(s.text) ?? null,
  }))].filter((d) => d.value !== null && typeof d.value === 'object');
}
