// Reads one value as a pointer to one of a question's options, in every way it can be written.
import * as crypto from 'node:crypto';
import { createContext, Script } from 'node:vm';
import { findWords, norm } from './text.js';

const HEX = { 32: 'md5', 40: 'sha1', 64: 'sha256', 96: 'sha384', 128: 'sha512' };
const BYTES = { 16: 'md5', 20: 'sha1', 32: 'sha256', 48: 'sha384', 64: 'sha512' };
const GAPS = ['', ':', '|', '-', '_', '.'];
const RARE = ['/', ' ', ',', ';', '#', '+', '=', '~', '@', '&', '*', '::', '--', '__', '||', '\n'];
const MAX_ENCODED = 600;       // characters of a text that is decoded
const FULL = 2;                // questions for which every recipe of a hash is tried

const digestOf = (kind, text) => {
  if (SMALL[kind]) return String(SMALL[kind](text) >>> 0);
  return crypto.hash ? crypto.hash(kind, text) : crypto.createHash(kind).update(text).digest('hex');
};

export const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
export const isBranch = (v) => v !== null && typeof v === 'object';
export const isIndex = (k) => typeof k === 'number';
export const entries = (v) => (Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v));
export const pattern = (path) => path.map((k) => (isIndex(k) ? '*' : k)).join('\u0000');

// A pattern from the page can take for ever to try, so it runs with a time limit.
const sandbox = createContext({});
const TRY = new Script('texts.map((t) => new RegExp(body, flags).test(t)).join()');
const tried = new Map();
/** For each text, whether the pattern accepts all of it, or undefined when it is no pattern or takes too long. */
function accepts(body, flags, texts) {
  const id = JSON.stringify([body, flags, texts]);
  if (!tried.has(id)) {
    let out;
    try {
      new RegExp(body, flags);
      Object.assign(sandbox, { body, flags, texts: undefined });
      new Script(`texts = JSON.parse(${JSON.stringify(JSON.stringify(texts))})`).runInContext(sandbox);
      out = TRY.runInContext(sandbox, { timeout: 100 }).split(',').map((x) => x === 'true');
    } catch { /* told by undefined */ }
    tried.set(id, out);
  }
  return tried.get(id);
}

const CRC = Array.from({ length: 256 }, (_, n) => { let x = n; for (let i = 0; i < 8; i++) x = x & 1 ? (x >>> 1) ^ 0xedb88320 : x >>> 1; return x; });
/** Hashes of 32 bits that are often written by hand. */
const SMALL = {
  'FNV-1a': (s) => Buffer.from(s).reduce((h, c) => Math.imul(h ^ c, 0x01000193), 0x811c9dc5),
  'CRC-32': (s) => Buffer.from(s).reduce((h, c) => (h >>> 8) ^ CRC[(h ^ c) & 255], -1) ^ -1,
  hashCode: (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; },
  djb2: (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) + s.charCodeAt(i)) | 0; return h; },
};

/** The kind and the hexadecimal form of what looks like a hash, or undefined. */
export function asHash(value) {
  const small = typeof value !== 'boolean' && /^-?\d{6,10}$/.test(value) ? Number(value) : /^(0x)?[0-9a-f]{8}$/i.test(value) ? parseInt(String(value).replace(/^0x/i, ''), 16) : undefined;
  if (small !== undefined) return Math.abs(small) < 2 ** 32 ? { kind: 'small', hex: String(small >>> 0) } : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text.length < 22 || text.length > 128) return undefined;
  if (/^[0-9a-f]+$/i.test(text)) return HEX[text.length] && { kind: HEX[text.length], hex: text.toLowerCase() };
  if (!/^[\w+/-]+={0,2}$/.test(text) || !/\d/.test(text)) return undefined;
  const bytes = Buffer.from(text, 'base64');
  return BYTES[bytes.length] && { kind: BYTES[bytes.length], hex: bytes.toString('hex') };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
/** A hash that is the whole value, or stands in it after a prefix, as in sha256-... or v1:... */
export function hashIn(value) {
  const whole = asHash(value);
  if (whole || typeof value !== 'string' || value.length > 200 || UUID.test(value)) return whole;
  const parts = [value.match(/^[a-z]{1,8}\d{0,3}[-:_$]([\w+/=-]{20,})$/i)?.[1], ...value.split(/[^0-9a-z]+/i).filter((t) => /^[0-9a-f]{8,}$/i.test(t))];
  const found = parts.map((t) => t && asHash(t)).filter(Boolean);
  return new Set(found.map((h) => h.hex)).size === 1 ? found[0] : undefined;
}

const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const DECODERS = {
  base64: (s) => (s.length > 1 && BASE64.test(s) ? Buffer.from(s, 'base64').toString('utf8') : undefined),
  hex: (s) => (/^([0-9a-f]{2})+$/i.test(s) ? Buffer.from(s, 'hex').toString('utf8') : undefined),
  reversed: (s) => [...s].reverse().join(''),
  ROT13: (s) => s.replace(/[a-z]/gi, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode((c.charCodeAt(0) - base + 13) % 26 + base);
  }),
  'URL-encoded': (s) => {
    try { return s.includes('%') ? decodeURIComponent(s) : undefined; } catch { return undefined; }
  },
  'character codes': (s) => (/^\d{2,5}([^\da-z]+\d{2,5})+$/i.test(s) ? String.fromCodePoint(...s.split(/[^\da-z]+/i).map(Number)) : undefined),
};
const readable = (s) => s !== undefined && s !== '' && !/[\u0000-\u001f\u007f-\u009f\ufffd]/.test(s);

/** Everything a text could be once decoded, up to twice over: [name, text, exact]. */
export function decoded(text) {
  const out = [];
  for (const [name, decode] of Object.entries(DECODERS)) {
    const plain = decode(text);
    if (!readable(plain)) continue;
    // A number reversed or shifted is still a number, so only a real encoding may hold a position.
    out.push([name, plain, name === 'base64' || name === 'hex']);
    for (const [second, again] of Object.entries(DECODERS)) {
      // The same step twice changes nothing, but for base64. Reversing and ROT13 go in either order.
      if ((second === name && name !== 'base64') || (name === 'ROT13' && second === 'reversed')) continue;
      const twice = again(plain);
      const exact = name === 'base64' || second === 'base64' || (plain.length > 3 && (name === 'hex' || second === 'hex'));
      if (readable(twice)) out.push([`${name}, ${second}`, twice, exact]);
    }
  }
  return out;
}

/** The numbers a value could stand for, by how they are read: bare, encoded, or after a word. */
export function numbersIn(value) {
  const whole = (t) => /^-?\d{1,6}$/.test(t);
  if (typeof value === 'number') return [['', value]];
  if (typeof value !== 'string' || value.length > 40) return [];
  const text = value.trim();
  if (whole(text)) return [['', Number(text)]];
  const out = decoded(text).filter(([, t, exact]) => exact && whole(t)).map(([name, t]) => [` (${name})`, Number(t)]);
  const after = text.match(/^[a-z][a-z\s_:#./=-]{0,11}(\d{1,4})$/i);
  if (after) out.push([', after a word', Number(after[1])]);
  return out;
}

const LABEL = /^(?:(?:option|opt|choice|answer|ans|item|[a-z])[\s_-]*|[a-z]{1,10}[\s_:#./=-]+)?\(?([a-h]|\d{1,2})[).:]?$/;
const NAMES_ONE = /\b(?:answer|option|choice|correct|right)\b(?:\s+(?:answer|option|choice))?(?:\s+(?:is|was))?\s*[:=]?\s*(?:(?:option|choice|answer)\s+)?["'(]?([a-h]|\d{1,2})(?![\p{L}\p{N}'])/gu;

/** The names an option goes by: its text, and what its other fields say of it alone. */
export function namesOf(options) {
  const { items } = options;
  const names = new Map();
  const fields = items.map((x) => {
    const own = new Map();
    const add = (n, v) => own.set(n, own.has(n) ? undefined : String(v));
    if (isBranch(x.value)) {
      const walk = (value, path) => {
        for (const [k, v] of entries(value)) {
          if (isBranch(v)) walk(v, [...path, k]);
          else if (isScalar(v)) add(pattern([...path, k]), v);
        }
      };
      walk(x.value, []);
    }
    if (options.isMap) own.set('name', String(x.key));
    return own;
  });
  for (const name of new Set(fields.flatMap((f) => [...f.keys()]))) {
    const raw = fields.map((f) => f.get(name));
    const values = raw.map((v) => (v === undefined ? '' : norm(v)));
    const map = new Map();
    values.forEach((v, i) => { if (v && v !== items[i].option && values.filter((x) => x === v).length === 1) map.set(v, i); });
    if (map.size) names.set(name, { map, raw });
  }
  return names;
}

const isCode = (v) => typeof v !== 'boolean' && /^\d{2,6}$/.test(v) && v > 31 && v < 0x10ffff;
const BINARY = [['true', 'false'], ['yes', 'no'], ['right', 'wrong'], ['correct', 'incorrect']];

/**
 * For one question: returns a function that reads a value, or a list of values, and gives a map
 * from the way of reading to the option's place in the list shown.
 * `hashing` holds { salts, ids, memo, turn }: strings that may be mixed into a hash, and the
 * recipes that fitted the questions before this one.
 */
export function pointer(q, options, hashing) {
  const items = options?.items ?? (q.options ?? [q.answer]).map((option, i) => ({ option, correct: i === Math.max(0, q.correct) }));
  const byText = new Map(items.map((x, i) => [x.option, i]));
  const names = options ? namesOf(options) : new Map();
  const titles = new Map([...names.keys()].map((n) => [n, `the ${n.split('\u0000').at(-1).replace(/^[@#]/, '')} of the right option`]));
  const pair = items.length === 2 && BINARY.find((b) => b.every((w) => byText.has(w)));

  const place = (out, text, more = '') => {
    if (/^\d+$/.test(text)) {
      if (+text < items.length) out.set(`the position of the right option, counting from 0${more}`, +text);
      if (+text >= 1 && +text <= items.length) out.set(`the position of the right option, counting from 1${more}`, +text - 1);
    } else if (text.charCodeAt(0) - 97 < items.length) out.set(`the letter of the right option${more}`, text.charCodeAt(0) - 97);
  };
  const simple = (text) => {
    const out = new Map();
    if (byText.has(text)) out.set('the right answer', byText.get(text));
    if (!q.options) return out;
    const label = text.length < 16 && text.toLowerCase().match(LABEL);
    if (label) place(out, label[1]);
    if (/^\d{1,3}$/.test(text) && Number.isInteger(Math.log2(+text)) && +text < 2 ** items.length && items.length > 2) out.set('the bit of the right option', Math.log2(+text));
    if (pair) {
      if (text === '1' || text === pair[0][0]) out.set('short for the right answer', byText.get(pair[0]));
      if (text === '0' || text === pair[1][0]) out.set('short for the right answer', byText.get(pair[1]));
    }
    for (const [name, { map }] of names) if (map.has(text)) out.set(titles.get(name), map.get(text));
    return out;
  };

  const rule = (text) => {
    // A form can check typed answers with a pattern, which then spells them out.
    if (q.options || text.length > 300 || !/[\\^$.*+?|[(]/.test(text)) return false;
    const [, body, flags] = text.match(/^\/(.+)\/([a-z]*)$/s) ?? [, text, 'iu'];
    const [right, ...others] = accepts(`^(?:${body})$`, flags.replace(/[gy]/g, ''), [q.rawAnswer.trim(), 'x', '7', 'some words', '-1.5', ...q.others, ...(q.choices ?? [])]) ?? [];
    return right === true && !others.includes(true);
  };

  // What could stand for each option inside a hash: [what it is, [text for option 0, option 1, ...]].
  const forms = () => {
    const own = items.map((x) => q.rawOptions?.[q.options.indexOf(x.option)] ?? q.rawAnswer);
    const out = [['text', own.map((t) => t.trim())], ['text', own], ['text', items.map((x) => x.option)], ['text', own.map((t) => t.trim().toUpperCase())]];
    if (q.options) {
      out.push(['position from 0', items.map((_, i) => String(i))], ['position from 1', items.map((_, i) => String(i + 1))]);
      for (const a of [97, 65]) out.push(['letter', items.map((_, i) => String.fromCharCode(a + i))]);
      for (const [name, { raw }] of names) if (!raw.includes(undefined)) out.push([titles.get(name).slice(4, -20), raw]);
    }
    return out;
  };
  // Every way to mix a text with the salts and ids near it: name -> [how to hash it].
  const mixes = () => {
    const { salts, ids } = hashing;
    const out = new Map([['', (kind, t) => digestOf(kind, t)]]);
    const both = [...salts.map((s, i) => [`s${i}`, s]), ...ids.map((s, i) => [`i${i}`, s])];
    for (const [at, s] of both) {
      for (const gap of [...GAPS, ...RARE]) {
        out.set(`${at}${gap}t`, (kind, t) => digestOf(kind, s + gap + t));
        out.set(`t${gap}${at}`, (kind, t) => digestOf(kind, t + gap + s));
      }
      if (at[0] === 's') out.set(`${at} hmac`, (kind, t) => (SMALL[kind] ? '' : crypto.createHmac(kind, s).update(t).digest('hex')));
    }
    salts.slice(0, 6).forEach((s, i) => ids.forEach((id, j) => GAPS.forEach((g) => {
      const a = `s${i}i${j}${g}`;
      out.set(`${a} 1`, (kind, t) => digestOf(kind, s + g + id + g + t)).set(`${a} 2`, (kind, t) => digestOf(kind, id + g + s + g + t));
      out.set(`${a} 3`, (kind, t) => digestOf(kind, t + g + s + g + id)).set(`${a} 4`, (kind, t) => digestOf(kind, t + g + id + g + s));
      out.set(`${a} 5`, (kind, t) => digestOf(kind, s + g + t + g + id)).set(`${a} 6`, (kind, t) => digestOf(kind, id + g + t + g + s));
    })));
    return out;
  };
  let ready;
  const hashed = ({ kind, hex }, where) => {
    if (kind !== 'small') return hashedAs(kind, hex, where);
    return new Map(Object.keys(SMALL).flatMap((name) => [...hashedAs(name, hex, where)]));
  };
  const hashedAs = (kind, hex, where) => {
    const { memo, turn } = hashing;
    if (!ready) {
      ready = { forms: forms(), mixes: mixes() };
      // The same question is met in several places: what was worked out for one serves them all.
      const id = JSON.stringify([ready.forms, hashing.ids]);
      if (!hashing.shared.has(id)) hashing.shared.set(id, new Map());
      ready.tables = hashing.shared.get(id);
    }
    const what = (f, mix) => `a ${kind} hash of the right option's ${ready.forms[f][0]}${/s\d/.test(mix) ? ', with the salt on the page' : ''}`;
    const known = memo.get(`${where} ${kind}`);
    const ways = new Map();
    if (known) {
      for (const [f, mix] of known) {
        const i = ready.forms[f] && ready.mixes.has(mix) ? ready.forms[f][1].findIndex((t) => ready.mixes.get(mix)(kind, t) === hex) : -1;
        if (i !== -1) ways.set(what(f, mix), i);
      }
      return ways;
    }
    if (turn >= FULL) return ways;
    // The likely recipes first: the text alone, or with one id or likely salt.
    const table = (rare) => {
      const name = `${kind} ${rare}`;
      if (ready.tables.has(name)) return ready.tables.get(name);
      const table = new Map();
      ready.forms.forEach(([, texts], f) => {
        if (ready.forms.slice(0, f).some(([, other]) => other.join('\u0000') === texts.join('\u0000'))) return;
        for (const [mix, make] of ready.mixes) if (rare !== /^$|^t[\W_]*[si][0-3]$|^[si][0-3][\W_]*t$/.test(mix)) texts.forEach((t, i) => { const h = make(kind, t); if (!table.has(h)) table.set(h, []); table.get(h).push([f, mix, i]); });
      });
      ready.tables.set(name, table);
      return table;
    };
    // Hashes of 32 bits are written by hand, and seldom salted twice.
    const fits = table(false).get(hex) ?? (SMALL[kind] ? [] : table(true).get(hex) ?? []);
    for (const [f, mix, i] of fits) ways.set(what(f, mix), i);
    // Texts written alike for this question may differ for the next: remember every one that fits.
    if (fits.length) {
      const all = [];
      for (const [f, mix, i] of fits) ready.forms.forEach(([, texts], g) => { if (texts[i] === ready.forms[f][1][i]) all.push([g, mix]); });
      memo.set(`${where} ${kind}`, all);
    }
    return ways;
  };

  const longest = Math.max(...items.map((x) => x.option.length));
  /** What a sentence says: the one option it names, by text or by letter. */
  const sentence = (text) => {
    const ways = new Map();
    const inside = ([o]) => text.length > o.length && findWords(text, o) !== -1;
    // For a typed answer, a text that holds its choices or most other answers is a list to choose from.
    if (q.choices?.some((o) => inside([o])) || (!q.options && q.others.filter((o) => inside([norm(o)])).length > q.others.length / 2)) return ways;
    const named = items.map((x, i) => [x.option, i]).filter(inside);
    // "New York" also names "York": only the longest match counts.
    const own = named.filter(([o]) => !named.some(([other]) => other !== o && other.includes(o)));
    if (own.length === 1) ways.set('text that names only the right answer', own[0][1]);
    if (q.options && text.includes(' ')) {
      const marks = new Set([...text.toLowerCase().matchAll(NAMES_ONE)].map((m) => m[1]));
      if (marks.size === 1) place(ways, [...marks][0], ', in a sentence');
    }
    return ways;
  };
  const one = (value, where) => {
    const text = norm(value, q.cased);
    if (!text) return new Map();
    const ways = simple(text);
    if (isCode(value) && byText.has(String.fromCodePoint(value))) ways.set('the right answer (character codes)', byText.get(String.fromCodePoint(value)));
    // Once a recipe fits a field, its small values are read as hashes too.
    const hash = hashing && (hashIn(value) ?? (/^-?\d+$/.test(value) && Object.keys(SMALL).some((k) => hashing.memo.has(`${where} ${k}`)) ? { kind: 'small', hex: String(Number(value) >>> 0) } : undefined));
    if (hash) for (const [way, i] of hashed(hash, where)) ways.set(way, i);
    if (typeof value !== 'string') return ways;
    const trimmed = value.trim();
    if (rule(trimmed)) ways.set('a pattern that accepts only the right answer', 0);
    if (trimmed.length <= Math.max(MAX_ENCODED, longest * 6 + 24)) {
      // "6" reversed is still "6": it counts, or short answers would hide the pattern.
      for (const [name, plain, exact] of decoded(trimmed)) {
        const inner = norm(plain, q.cased);
        for (const [way, i] of simple(inner)) if (way === 'the right answer' || exact) ways.set(`${way} (${name})`, i);
        if (rule(plain)) ways.set(`a pattern that accepts only the right answer (${name})`, 0);
        if (inner.includes(' ') && !byText.has(inner)) for (const [way, i] of sentence(inner)) ways.set(`${way} (${name})`, i);
      }
    }
    if (!byText.has(text)) for (const [way, i] of sentence(text)) ways.set(way, i);
    // The wrong options in one text, or the only wrong one of two.
    const parts = q.options && items.length > 2 && text.length < MAX_ENCODED ? text.split(/\s*[,;|]\s*/) : [];
    if (parts.length === items.length - 1) for (const [way, i] of list(parts, where)) ways.set(way, i);
    if (items.length === 2 && ways.has('the right answer')) ways.set('the right answer, for every option but the right one', 1 - ways.get('the right answer'));
    return ways;
  };
  const list = (values, where) => {
    const ways = new Map();
    if (values.every(isCode)) {
      for (const [way, i] of simple(norm(String.fromCodePoint(...values)))) if (way === 'the right answer') ways.set(`${way} (character codes)`, i);
    }
    if (q.options && values.length === items.length - 1) {
      const read = values.map((v) => one(v, where));
      for (const way of read[0].keys()) {
        const picks = new Set(read.map((r) => r.get(way)));
        if (picks.size === values.length && !picks.has(undefined)) ways.set(`${way}, for every option but the right one`, items.findIndex((_, i) => !picks.has(i)));
      }
    }
    return ways;
  };
  return (value, where = '') => (Array.isArray(value) ? list(value, where) : one(value, where));
}
