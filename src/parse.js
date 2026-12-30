// Turns whatever the browser received into plain values (objects, arrays, scalars), so that one
// search works on JSON, scripts, HTML and storage alike.
import { inflateSync } from 'node:zlib';
import { parse as parseJs } from 'acorn';
import { readRows, readXml } from './table.js';

const MAX_NESTING = 5;
const SHORT = 500;

function tryJson(text) {
  const t = text.trim();
  if (!/^[[{"]/.test(t)) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** Event streams, one JSON value a line, and numbered chunks such as `3:{...}` or Socket.IO's `42["question",{...}]`. */
function lines(text) {
  return text.split(/[\n\x00\x1e]/)
    .map((l) => tryJson(l.replace(/^(?:data:|[0-9a-f]+:|4[0-6]\d*(?:-|(?=[/[{]))(?:\/[^,]*,)?\d*)\s*(?=\S)/i, '')))
    .filter((v) => v !== null && typeof v === 'object');
}

function fromBase64(text) {
  if (text.length < 8 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return undefined;
  return Buffer.from(text, 'base64');
}

/** Structured data hidden inside a string: JSON, base64 JSON, URL-encoded JSON, or a signed cookie or token. */
function unpack(text) {
  const direct = tryJson(text);
  if (direct !== undefined && typeof direct === 'object') return direct;
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      const decoded = decodeURIComponent(text);
      if (decoded !== text) return unpack(decoded);
    } catch { /* not URL-encoded */ }
  }
  // Numbered parts of a streamed page, as `3:{...}`, one a line.
  if (/^[0-9a-f]{1,4}:[[{"]/im.test(text)) {
    const rows = lines(text);
    if (rows.length) return rows;
  }
  const compressed = text.startsWith('.');
  const parts = text.replace(/^\./, '').split('.');
  for (const part of parts.length <= 4 ? parts : []) {
    let bytes = fromBase64(part);
    if (!bytes) continue;
    if (compressed) {
      try {
        bytes = inflateSync(bytes);
      } catch { /* not compressed */ }
    }
    const value = tryJson(bytes.toString('utf8'));
    if (value && typeof value === 'object') return value;
  }
  return undefined;
}

const inner = (text) => (text.length > 7 || /^\s*[[{]/.test(text) ? unpack(text) : undefined);

/**
 * Reads strings that hold structured data. A short one may be what the player reads, such as the
 * option "[1, 3]", so it stays as it is, and the data goes beside it.
 */
export function expand(value, depth = 0) {
  if (depth > MAX_NESTING) return value;
  const read = (text) => { const data = inner(text); return data === undefined ? undefined : expand(data, depth + 1); };
  if (typeof value === 'string') {
    const data = read(value);
    return data === undefined ? value : { ...(value.length <= SHORT && { '(text)': value }), '(decoded)': data };
  }
  if (Array.isArray(value)) return value.map((v) => expand(v, depth));
  if (value && typeof value === 'object') {
    const short = (v) => typeof v === 'string' && v.length <= SHORT;
    return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => {
      const list = Array.isArray(v) && v.length > 0 && v.every(short);
      if (!list && !short(v)) return [[k, expand(v, depth)]];
      const data = list ? v.map((x) => read(x) ?? null) : read(v);
      return data === undefined || (list && data.every((x) => x === null)) ? [[k, v]] : [[k, v], [`${k} (decoded)`, data]];
    }));
  }
  return value;
}

const UNKNOWN = Symbol('unknown');

/** The value of a literal in source code. Parts that need running become null. */
function literal(node) {
  switch (node?.type) {
    case 'Literal':
      return node.regex || node.bigint ? UNKNOWN : node.value;
    case 'TemplateLiteral':
      return node.expressions.length ? UNKNOWN : node.quasis[0].value.cooked;
    case 'UnaryExpression': {
      const v = literal(node.argument);
      if (node.operator === 'void') return null;
      if (v === UNKNOWN) return UNKNOWN;
      if (node.operator === '!') return !v;
      if (node.operator === '-') return -v;
      return UNKNOWN;
    }
    case 'BinaryExpression': {
      const [a, b] = node.operator === '+' ? [literal(node.left), literal(node.right)] : [UNKNOWN];
      return a === UNKNOWN || b === UNKNOWN || typeof a === 'object' || typeof b === 'object' ? UNKNOWN : a + b;
    }
    case 'ArrayExpression':
      return node.elements.map((e) => {
        const v = e ? literal(e) : null;
        return v === UNKNOWN ? null : v;
      });
    case 'ObjectExpression': {
      const out = {};
      for (const p of node.properties) {
        if (p.type !== 'Property' || p.kind !== 'init') continue;
        const key = p.computed ? literal(p.key) : (p.key.name ?? p.key.value);
        const v = literal(p.value);
        if (key !== UNKNOWN && v !== UNKNOWN) out[String(key)] = v;
      }
      return out;
    }
    default:
      return UNKNOWN;
  }
}

const nameOf = (node) => {
  if (node?.type === 'Identifier') return node.name;
  if (node?.type === 'MemberExpression') return node.property.name ?? String(node.property.value);
  return undefined;
};

/** The data written into a script, by variable name, plus every value the code compares against. */
export function scriptData(source) {
  let tree;
  let comments;
  for (const sourceType of ['module', 'script']) {
    try {
      comments = [];
      tree = parseJs(source, { ecmaVersion: 'latest', sourceType, allowReturnOutsideFunction: true, onComment: (_, text) => comments.push(text) });
      break;
    } catch { /* try the other kind */ }
  }
  if (!tree) return undefined;
  const data = {};
  const compared = [];
  const calls = Object.create(null);
  const add = (name, v) => {
    let key = name ?? 'data';
    for (let i = 2; key in data; i++) key = `${name ?? 'data'}#${i}`;
    data[key] = v;
  };
  // Data can be left in a comment or a long text, one record on each line.
  const addLines = (name, text) => { const rows = text.includes('"') ? lines(text) : []; if (rows.length) add(name, rows); };
  for (const text of comments) addLines('(comment)', text);
  const stack = [[tree, undefined]];
  while (stack.length) {
    const [node, name] = stack.pop();
    if (!node || typeof node.type !== 'string') continue;
    if (node.type === 'ArrayExpression' || node.type === 'ObjectExpression') {
      const v = literal(node);
      if (Object.keys(v).length) add(name, v);
      // Functions inside a literal, at any depth, can hold data of their own.
      const inside = [node];
      while (inside.length) {
        const part = inside.pop();
        for (const child of part.elements ?? part.properties.map((p) => p.value ?? p.argument)) {
          if (child?.type === 'ArrayExpression' || child?.type === 'ObjectExpression') inside.push(child);
          else if (child && literal(child) === UNKNOWN) stack.push([child, undefined]);
        }
      }
      continue;
    }
    if ((node.type === 'CallExpression' || node.type === 'NewExpression') && node.arguments.length > 1) {
      // One call for each question, as in new Question("...", ["a", "b"], 1).
      const given = node.arguments.map(literal);
      if (given.filter((v) => v !== UNKNOWN).length > 1 && given.some((v) => typeof v === 'string')) {
        (calls[nameOf(node.callee) ?? 'call'] ??= []).push([node.start, given.map((v) => (v === UNKNOWN ? null : v))]);
      }
    }
    if (node.type === 'Literal' || node.type === 'TemplateLiteral') {
      const v = literal(node);
      if (typeof v === 'string' && (name || v.length > 11 || /^\s*[[{]/.test(v))) add(name, v);
      if (typeof v === 'string' && v.includes('\n') && tryJson(v) === undefined) addLines(name, v);
      if (node.type === 'Literal') continue;
    }
    if (node.type === 'BinaryExpression' && /^[!=]==?$/.test(node.operator)) {
      for (const side of [node.left, node.right]) {
        const v = literal(side);
        if (v !== UNKNOWN && v !== null && typeof v !== 'object') compared.push([node.start, v]);
      }
    }
    if (node.type === 'SwitchCase' && node.test) {
      const v = literal(node.test);
      if (v !== UNKNOWN && v !== null) compared.push([node.start, v]);
    }
    const children = [];
    for (const [key, child] of Object.entries(node)) {
      if (Array.isArray(child)) for (const c of child) children.push([c, undefined]);
      else if (child && typeof child === 'object' && typeof child.type === 'string') {
        const named = (key === 'init' && nameOf(node.id)) || (key === 'right' && nameOf(node.left)) || undefined;
        children.push([child, named]);
      }
    }
    stack.push(...children.reverse());
  }
  if (Object.keys(calls).length) {
    data['(calls)'] = Object.fromEntries(Object.entries(calls).map(([name, list]) => [name, list.sort((a, b) => a[0] - b[0]).map((c) => c[1])]));
  }
  if (compared.length) data['(compared in code)'] = compared.sort((a, b) => a[0] - b[0]).map((c) => c[1]);
  return Object.keys(data).length ? data : undefined;
}

/** Any text the page received, as a value to search, or undefined when it holds no data. */
export function readText(text, type = '') {
  const body = text.replace(/^\uFEFF/, '').replace(/^\)\]\}'?,?\s*\n?/, '');
  const whole = tryJson(body);
  if (whole !== undefined) return expand(whole);
  if (/javascript|ecmascript/.test(type)) {
    const data = scriptData(body);
    return data && expand(data);
  }
  if (/xml/.test(type) || /^\s*<\?xml/.test(body)) return expand(readXml(body));
  if (/csv|tab-separated/.test(type)) return readRows(body);
  const rows = lines(body);
  return rows.length ? expand(rows) : undefined;
}

/** The same, but a short text without any structure is kept as well: it can be a key such as "BADC". */
export function readBody(text, type = '') {
  const value = readText(text, type);
  if (value !== null && typeof value === 'object') return value;
  const plain = (typeof value === 'string' ? value : text).trim();
  return value === null || /script/.test(type) || plain.length < 3 || plain.length > 5000 || !/[a-z\d]/i.test(plain) ? undefined : { '(text)': plain };
}
