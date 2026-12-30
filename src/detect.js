// Decides whether the collected data tells the right option apart from the wrong ones.
//
// The right answer is always on the page, as one of the options, so finding its text proves
// nothing. What gives it away is something that points at it: a field, a flag, a list beside the
// questions. So every field near a question is read as a pointer to one of its options, where it
// can be, and one that picks the right option for question after question, more often than luck
// allows, is reported.
import { createHash } from 'node:crypto';
import { findWords, norm } from './text.js';

const LUCK = 0.01;             // chance of a false alarm accepted for one run
const CLOSED = 2500;           // milliseconds after which a live quiz may have closed a question
const NO_OPTIONS = 1 / 20;     // chance that an unrelated value equals a typed answer
const TELLING = /correct|answer|solution|solve|right|truth|valid|(^|[^a-z])(key|ans|sol|expected)([^a-z]|$)/i;
const HASHES = { 32: 'md5', 40: 'sha1', 64: 'sha256', 96: 'sha384', 128: 'sha512' };

const LOWEST = Symbol('lowest');
const HIGHEST = Symbol('highest');
const RANK = { leak: 0, mismatch: 1, later: 2, suspect: 3 };

export const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);
export const isBranch = (v) => v !== null && typeof v === 'object';
const isIndex = (k) => typeof k === 'number';
const entries = (v) => (Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v));
const startsWith = (path, prefix) => prefix.length <= path.length && prefix.every((k, i) => k === path[i]);
export const pattern = (path) => path.map((k) => (isIndex(k) ? '*' : k)).join('\u0000');
// Addresses that differ only in a number or in what follows the question mark are one source.
const sameSource = (where) => where.replace(/\?.*$/, '').replace(/\d+/g, '#').replace(/^(GET|POST|WebSocket) (?=.*socket)/, '');
const at = (root, path) => path.reduce((v, k) => v?.[k], root);

export function show(path) {
  return path.map((k, i) => (k === '*' || isIndex(k) ? '[*]' : i ? `.${k}` : k)).join('') || '(top level)';
}

export function* walk(value, path = []) {
  if (isBranch(value)) {
    yield { path, value };
    for (const [k, v] of entries(value)) yield* walk(v, [...path, k]);
  } else if (isScalar(value)) yield { path, value };
}
export const scalars = (value) => [...walk(value)].filter((n) => isScalar(n.value));

/** Chance of at least `hits` successes when question i succeeds by luck with chance[i]. */
export function luck(chance, hits) {
  let dist = [1];
  for (const p of chance) {
    const next = new Array(dist.length + 1).fill(0);
    dist.forEach((d, i) => { next[i] += d * (1 - p); next[i + 1] += d * p; });
    dist = next;
  }
  return dist.slice(hits).reduce((a, b) => a + b, 0);
}

function sharedLength(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** Every place in a document that shows a question. */
function sightings(doc, questions) {
  const shortest = Math.min(...questions.map((q) => q.norm.length));
  const found = [];
  for (const node of doc.scalars) {
    if (typeof node.value !== 'string' || node.value.length < shortest) continue;
    const text = norm(node.value);
    for (const q of questions) {
      if (text === q.norm || (text.length < q.norm.length * 3 + 200 && findWords(text, q.norm) !== -1)) {
        found.push({ q, path: node.path });
      }
    }
  }
  // The text of an HTML element repeats the text of the elements inside it: keep the innermost.
  return found.filter((a) => a.path.at(-1) !== '#text' || !found.some((b) => b.q === a.q
    && b.path.length > a.path.length && startsWith(b.path, a.path.slice(0, -1))));
}

/** The place that lists the options, as [{ key, value, option }] in the order shown. */
function findOptions(record, q) {
  if (!q.options) return undefined;
  const texts = scalars(record).filter((n) => n.value !== '').map((n) => ({ path: n.path, text: norm(n.value) }));
  for (const loose of [false, true]) {
    const places = q.options.map((o) => texts.filter((t) => (loose
      ? t.text.length <= o.length + 40 && findWords(t.text, o) !== -1
      : t.text === o)));
    if (places.some((p) => !p.length)) continue;
    let best;
    for (const first of places[0]) {
      for (let depth = first.path.length - 1; depth >= 0; depth--) {
        const base = first.path.slice(0, depth);
        const keys = places.map((p) => p.find((t) => startsWith(t.path, base))?.path[depth]);
        if (keys.includes(undefined)) continue;
        if (new Set(keys).size !== keys.length) {
          // The first match may repeat another option's place; look for a full, distinct set.
          const used = new Set();
          let ok = true;
          places.forEach((p, i) => {
            const t = p.find((x) => startsWith(x.path, base) && !used.has(x.path[depth]));
            if (t) used.add(keys[i] = t.path[depth]);
            else ok = false;
          });
          if (!ok) continue;
        }
        if (!best || depth > best.base.length) best = { base, keys };
        break;
      }
    }
    if (best) {
      const holder = at(record, best.base);
      const items = best.keys.map((key, i) => ({ key, value: holder[key], option: q.options[i], correct: i === q.correct }));
      const order = entries(holder).map(([k]) => k);
      items.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
      return { base: best.base, items, isMap: !Array.isArray(holder) };
    }
  }
  return undefined;
}

const decoders = {
  base64: (s) => (/^[A-Za-z0-9+/_-]+={0,2}$/.test(s) && s.length > 1 ? Buffer.from(s, 'base64').toString('utf8') : undefined),
  hex: (s) => (/^([0-9a-f]{2})+$/i.test(s) ? Buffer.from(s, 'hex').toString('utf8') : undefined),
  reversed: (s) => [...s].reverse().join(''),
  rot13: (s) => s.replace(/[a-z]/gi, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode((c.charCodeAt(0) - base + 13) % 26 + base);
  }),
  'URL-encoded': (s) => {
    try { return s.includes('%') ? decodeURIComponent(s) : undefined; } catch { return undefined; }
  },
};

/**
 * For one question: reads a value as a pointer to an option, in every way that fits.
 * Returns a map from the way of reading to the option's place in the list shown.
 */
export function pointer(q, options, salts) {
  const items = options?.items ?? (q.options ?? [q.answer]).map((option, i) => ({ option, correct: i === Math.max(0, q.correct) }));
  const byText = new Map(items.map((x, i) => [x.option, i]));
  const rule = (text) => {
    // A form can check typed answers with a pattern, which then spells them out.
    if (q.options || text.length > 300 || !/[\\^$.*+?|[(]/.test(text)) return false;
    // A repeat inside a repeat can take for ever to try.
    if (/[+*}][^()]*\)[+*{]/.test(text)) return false;
    try {
      const accepts = new RegExp(`^(?:${text})$`, 'iu');
      return accepts.test(q.rawAnswer.trim()) && !['x', '7', 'some words', '-1.5', ...q.others].some((t) => accepts.test(t));
    } catch {
      return false;
    }
  };
  const names = new Map();
  if (options) {
    const fields = items.map((x) => new Map(isBranch(x.value) ? scalars(x.value).map((n) => [pattern(n.path), norm(n.value)]) : []));
    if (options.isMap) fields.forEach((f, i) => f.set('name', norm(items[i].key)));
    for (const name of new Set(fields.flatMap((f) => [...f.keys()]))) {
      const values = fields.map((f) => f.get(name));
      const map = new Map();
      values.forEach((v, i) => { if (v && v !== items[i].option && values.filter((x) => x === v).length === 1) map.set(v, i); });
      if (map.size) names.set(`the ${show(name.split('\u0000')).replace(/^.*[.@]/, '')} of the right option`, map);
    }
  }
  const simple = (text) => {
    const out = new Map();
    if (byText.has(text)) out.set('the right answer', byText.get(text));
    if (!q.options) return out;
    if (/^\d{1,2}$/.test(text)) {
      if (+text < items.length) out.set('the position of the right option, counting from 0', +text);
      if (+text >= 1 && +text <= items.length) out.set('the position of the right option, counting from 1', +text - 1);
    }
    if (/^[a-z]$/.test(text) && text.charCodeAt(0) - 97 < items.length) out.set('the letter of the right option', text.charCodeAt(0) - 97);
    for (const [name, map] of names) if (map.has(text)) out.set(name, map.get(text));
    return out;
  };
  // Everything that could stand for each option, by what it is.
  const forms = items.map((x, i) => {
    const own = q.rawOptions?.[q.options.indexOf(x.option)] ?? q.rawAnswer;
    const out = new Map([['text', [own, own.trim(), x.option]]]);
    if (q.options) {
      out.set('position from 0', [String(i)]).set('position from 1', [String(i + 1)]).set('letter', [String.fromCharCode(97 + i), String.fromCharCode(65 + i)]);
      for (const [name, map] of names) out.set(name, [...map].filter(([, at2]) => at2 === i).map(([v]) => v));
    }
    return out;
  });
  const hashes = new Map();
  const hashOf = (kind) => {
    if (hashes.has(kind)) return hashes.get(kind);
    const table = new Map();
    const put = (text, i, way) => {
      const h = createHash(kind).update(text).digest('hex');
      if (!table.has(h)) table.set(h, new Map());
      table.get(h).set(way, i);
    };
    forms.forEach((form, i) => form.forEach((texts, name) => new Set(texts).forEach((t) => {
      const what = `a ${kind} hash of the right option's ${name.replace(/^the | of the right option$/g, '')}`;
      put(t, i, what);
      for (const salt of salts) for (const gap of ['', ':', '|', '-', '_', '.']) {
        put(salt + gap + t, i, `${what}, with the salt on the page`);
        put(t + gap + salt, i, `${what}, with the salt on the page`);
      }
    })));
    hashes.set(kind, table);
    return table;
  };
  const longest = Math.max(...items.map((x) => x.option.length));
  return (value) => {
    const text = norm(value);
    if (!text) return new Map();
    const ways = simple(text);
    if (typeof value !== 'string') return ways;
    const trimmed = value.trim();
    if (rule(trimmed)) ways.set('a pattern that accepts only the right answer', 0);
    if (trimmed.length <= longest * 4 + 24) {
      for (const [name, decode] of Object.entries(decoders)) {
        const plain = decode(trimmed);
        // "6" reversed is still "6": it counts, or short answers would hide the pattern.
        if (plain === undefined) continue;
        for (const [way, i] of simple(norm(plain))) {
          if (way === 'the right answer' || name === 'base64' || name === 'hex') ways.set(`${way} (${name})`, i);
        }
      }
    }
    if (/^[0-9a-f]+$/i.test(trimmed) && HASHES[trimmed.length]) {
      for (const [way, i] of hashOf(HASHES[trimmed.length]).get(trimmed.toLowerCase()) ?? []) ways.set(way, i);
    }
    if (!byText.has(text)) {
      const named = items.map((x, i) => [x.option, i]).filter(([o]) => text.length > o.length && findWords(text, o) !== -1);
      // "New York" also names "York": only the longest match counts.
      const own = named.filter(([o]) => !named.some(([other]) => other !== o && other.includes(o)));
      if (own.length === 1) ways.set('text that names only the right answer', own[0][1]);
    }
    return ways;
  };
}

/** Short strings on the page that could be the salt of a hash, the likeliest first. */
function findSalts(docs) {
  const found = new Map();
  for (const doc of docs) {
    for (const { path, value } of doc.scalars) {
      const text = String(value);
      if (typeof value === 'boolean' || text.length < 3 || text.length > 64 || /\s/.test(text) || path.at(-1) === '#text') continue;
      const likely = /salt|nonce|seed|pepper|secret|token|session|sid/i.test(String(path.at(-1)));
      found.set(text, likely || (found.get(text) ?? false));
    }
  }
  return [...found].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([text]) => text);
}

/** The part of a document that belongs to one question. */
function recordOf(doc, hit, hits) {
  const others = hits.filter((h) => h.q !== hit.q).map((h) => sharedLength(h.path, hit.path));
  let path;
  if (others.length) path = hit.path.slice(0, Math.max(...others) + 1);
  else {
    // The only known question here: the smallest part that also holds its options, then upwards
    // until the next list, which may hold questions the answers file does not know.
    let depth = hit.path.length - 1;
    while (depth > 0 && !findOptions(at(doc.value, hit.path.slice(0, depth)), hit.q)) depth--;
    if (depth === 0 && hit.q.options && !findOptions(doc.value, hit.q)) depth = hit.path.length - 1;
    while (depth > 0 && !isIndex(hit.path[depth - 1])) depth--;
    path = hit.path.slice(0, depth);
  }
  const value = at(doc.value, path);
  const i = path.at(-1);
  if (isIndex(i) && hit.q.options && !findOptions(value, hit.q)) {
    // Question and options may be neighbours in one list, as in flat HTML.
    const list = at(doc.value, path.slice(0, -1));
    const next = hits.filter((h) => h.q !== hit.q && startsWith(h.path, path.slice(0, -1)))
      .map((h) => h.path[path.length - 1]).filter((k) => k > i);
    const near = list.slice(i, Math.min(...next, i + 15));
    if (findOptions(near, hit.q)) return { path: path.slice(0, -1), value: near, index: i, flat: true };
  }
  return { path, value, index: isIndex(i) ? i : undefined };
}

/** Lists and maps elsewhere that line up with the questions: by order, or by the question's id. */
function linesUp(docs, group, total) {
  const rows = [...group.values()];
  const extra = rows.map(() => []);
  const own = (doc, path) => rows.some((r) => r.doc === doc && (startsWith(path, r.record.path) || startsWith(r.record.path, path)));
  const parent = rows[0].doc && rows[0].record.index !== undefined && !rows[0].record.flat
    ? at(rows[0].doc.value, rows[0].record.path.slice(0, -1)) : undefined;
  const sizes = new Set([rows.length, total, parent?.length].filter((n) => n >= 2));
  const places = [rows.map((_, i) => i)];
  if (parent && rows.every((r) => r.doc === rows[0].doc)) places.unshift(rows.map((r) => r.record.index));

  const ids = [];
  const seen = new Map();
  rows.forEach((r, i) => {
    for (const n of r.record.value === undefined ? [] : scalars(r.record.value)) {
      const p = pattern(n.path);
      if (!seen.has(p)) seen.set(p, []);
      seen.get(p)[i] ??= String(n.value);
    }
  });
  for (const list of seen.values()) {
    if (list.length === rows.length && !list.includes(undefined) && new Set(list).size === rows.length
      && list.every((v) => v.length < 80)) ids.push(list);
  }

  for (const doc of docs) {
    for (const { path, value } of doc.branches) {
      if (own(doc, path)) continue;
      const items = Object.values(value);
      const add = (how, pick) => {
        const picked = rows.map((_, i) => pick(i));
        if (picked.every((v) => v !== undefined && v !== null)) picked.forEach((v, i) => extra[i].push({ doc, path, how, value: v }));
      };
      if (path.at(-1) === '(compared in code)') {
        for (let shift = 0; rows.length >= 2 && shift + rows.length <= items.length && shift < 40; shift++) add(`in order, from ${shift}`, (i) => items[i + shift]);
        continue;
      }
      if (rows.length >= 2 && sizes.has(items.length)) {
        const order = places.find((p) => Math.max(...p) < items.length);
        if (order) {
          add('in order', (i) => items[order[i]]);
          add('in reverse order', (i) => items[items.length - 1 - order[i]]);
        }
      }
      for (const list of ids) {
        if (!Array.isArray(value) && list.every((id) => Object.hasOwn(value, id))) add('by id', (i) => value[list[i]]);
        if (Array.isArray(value) && isBranch(value[0]) && value.length >= rows.length) {
          for (const field of Object.keys(value[0]).filter((k) => isScalar(value[0][k]))) {
            const byId = new Map(value.filter(isBranch).map((v) => [String(v[field]), v]));
            if (list.every((id) => byId.has(id))) add(`by ${field}`, (i) => byId.get(list[i]));
          }
        }
      }
    }
  }
  return extra;
}

/**
 * Messages that name no question, matched with the question that was open when they arrived:
 * a key fetched on its own, or a state sent again after a reload.
 */
function inTurn(docs, hitsOf) {
  const groups = new Map();
  let open;
  docs.forEach((doc) => {
    const hits = hitsOf.get(doc);
    const asked = new Set(hits.map((h) => h.q));
    if (asked.size) {
      open = asked.size === 1 ? { hit: hits[0], doc, record: recordOf(doc, hits[0], hits) } : undefined;
      return;
    }
    if (!open) return;
    // Different kinds of message share one connection: tell them apart by name and fields.
    const names = doc.scalars.filter((n) => n.path.length <= 2 && n.path.every(isIndex)).map((n) => (typeof n.value === 'string' ? n.value.slice(0, 40) : ''));
    const id = [sameSource(doc.where), names[0], ...new Set(doc.scalars.map((n) => pattern(n.path)))].join('\u0001');
    if (!groups.has(id)) groups.set(id, new Map());
    const group = groups.get(id);
    if (!group.has(open.hit.q)) group.set(open.hit.q, { q: open.hit.q, doc, record: { path: [], value: doc.value }, shown: open });
  });
  return [...groups.values()];
}

/**
 * When each question opened: the first time it was sent alone, as a list of all questions may be
 * loaded long before. Takes [{ key, time, alone }] and returns a map from key to time.
 */
export function openings(seen) {
  const out = new Map();
  for (const { key, time = Infinity, alone } of [...seen].sort((a, b) => b.alone - a.alone)) {
    const old = out.get(key);
    if (!old || (old.alone === alone && time < old.time)) out.set(key, { time, alone });
  }
  return new Map([...out].map(([key, { time }]) => [key, time]));
}

/**
 * How long after its question a live quiz sent this, in milliseconds. A player who clicks or
 * reloads asks for the state of the quiz again, so the time counts from there.
 */
const delay = (doc, q) => (doc?.live ? doc.time - Math.max(q.time, doc.acted) : 0);
export const late = (doc, q) => delay(doc, q) > CLOSED;

/**
 * Splits off what arrived when the question may have been closed. Showing the right answer then
 * is how a live quiz works, so it must not count as a leak, nor hide in the count of one.
 */
function splitLate(fields) {
  return fields.flatMap((f) => {
    const late = f.cells.map((_, i) => f.delays[i] > CLOSED);
    if (!late.includes(true)) return [f];
    const keep = (wanted) => f.cells.map((ways, i) => (late[i] === wanted ? ways : undefined));
    return [{ ...f, cells: keep(false), mixed: true }, { ...f, cells: keep(true), late: Math.min(...f.delays.filter((_, i) => late[i])) }];
  });
}

/** Reads every field around one group of questions as a possible pointer to an option. */
function examine(rows, extra, salts) {
  const fields = new Map();
  const spots = [];
  const field = (id, make) => { if (!fields.has(id)) fields.set(id, { cells: [], delays: [], ...make() }); return fields.get(id); };

  rows.forEach((row, i) => {
    const { q, record, doc } = row;
    const parts = [{ doc, path: record.path, how: '', value: record.value }, ...extra[i]].filter((p) => p.value !== undefined);
    let options;
    let holder;
    for (const part of parts) {
      options = findOptions(part.value, q);
      if (options) { holder = part; break; }
    }
    row.size = options?.items.length ?? q.options?.length;
    row.right = Math.max(0, options ? options.items.findIndex((x) => x.correct) : q.correct);
    // A hash may also mix in the question's own id.
    const ids = salts.length && isBranch(record.value) && !record.flat
      ? entries(record.value).filter(([, v]) => isScalar(v) && String(v).length <= 40 && !/\s/.test(v)).slice(0, 4).map(([, v]) => String(v)) : [];
    const mixed = salts.slice(0, 6).flatMap((s) => ids.flatMap((id) => ['', ':', '|', '-', '_', '.'].flatMap((gap) => [s + gap + id, id + gap + s])));
    const read = pointer(q, options, [...new Set([...salts, ...ids, ...mixed])]);
    if (options && !late(holder.doc, q)) spots.push({ row: i, holder });

    for (const part of parts) {
      const inOptions = (path) => part === holder && path.length > options.base.length && startsWith(path, options.base)
        && options.items.some((x) => x.key === path[options.base.length]);
      const from = `${part.doc && sameSource(part.doc.where)}\u0001${pattern(part.path)}\u0001${part.how}`;
      const values = new Map();
      for (const n of isBranch(part.value) ? scalars(part.value) : [{ path: [], value: part.value }]) {
        if (inOptions(n.path) || (typeof n.value === 'string' && n.value.length >= q.norm.length && norm(n.value).includes(q.norm))) continue;
        const p = pattern(n.path);
        const ways = read(n.value);
        // Several values in one field, such as a list of right positions, must agree.
        // A list of accepted answers ("noun", "a noun") agrees when each one names the answer.
        if (!q.options && ways.has('the right answer')) ways.set('text that names only the right answer', ways.get('the right answer'));
        values.set(p, values.has(p) ? new Map([...values.get(p)].filter(([w, at2]) => ways.get(w) === at2)) : ways);
        if (typeof n.value === 'number' || /^-?\d{1,6}$/.test(n.value)) {
          const f = field(`${from}\u0001${p}`, () => ({ part, path: [...part.path, ...n.path] }));
          (f.numbers ??= [])[i] = f.numbers[i] === undefined ? Number(n.value) : NaN;
        }
      }
      for (const [p, ways] of values) {
        const f = field(`${from}\u0001${p}`, () => ({ part, path: [...part.path, ...(p ? p.split('\u0000') : [])] }));
        f.cells[i] = ways;
        f.delays[i] = delay(part.doc, q);
      }
    }

    if (options) {
      // A field of the options: each of its values that stands on exactly one option points at it.
      const own = options.items.map((x) => {
        const out = new Map();
        if (!isBranch(x.value)) {
          out.set('(text around the option)', String(x.value).trim().toLowerCase().replace(x.option, ''));
          out.set('(space after the option)', /\s$/.test(String(x.value)) ? 'yes' : 'no');
          return out;
        }
        for (const n of scalars(x.value)) {
          const p = pattern(n.path);
          out.set(p, out.has(p) ? `${out.get(p)}|${n.value}` : String(n.value));
        }
        return out;
      });
      const from = `${holder.doc && sameSource(holder.doc.where)}\u0001${pattern([...holder.path, ...options.base])}`;
      for (const p of new Set(own.flatMap((m) => [...m.keys()]))) {
        const values = own.map((m) => m.get(p));
        const ways = new Map();
        values.forEach((v, at2) => { if (values.indexOf(v) === at2 && values.lastIndexOf(v) === at2) ways.set(v, at2); });
        const f = field(`${from}\u0001option\u0001${p}`, () => ({ part: holder, path: [...holder.path, ...options.base, '*', ...p.split('\u0000')], flag: true, clear: true }));
        f.cells[i] = ways;
        f.delays[i] = delay(holder.doc, q);
        // Ids given in the order of writing can put the right option first or last.
        const numbers = values.map((v) => (/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : NaN));
        if (!numbers.some(Number.isNaN) && new Set(numbers).size === numbers.length) {
          ways.set(LOWEST, numbers.indexOf(Math.min(...numbers)));
          ways.set(HIGHEST, numbers.indexOf(Math.max(...numbers)));
        }
        // Clear means a yes or no: every wrong option has the same value.
        const wrong = new Set(values.filter((_, k) => k !== row.right));
        f.clear &&= wrong.size === 1 && (values.length > 2 || values.includes(undefined) || /^(true|1|yes|y|correct|right)$/i.test(values[row.right]));
      }
    }
  });

  // Positions can be shifted by a fixed amount, such as 3 to 6 instead of 0 to 3.
  for (const f of fields.values()) {
    const seen = rows.map((_, i) => i).filter((i) => f.cells[i]);
    if (!f.numbers || seen.length < 3 || seen.some((i) => !Number.isInteger(f.numbers[i]) || !rows[i].size)) continue;
    const low = Math.max(...seen.map((i) => f.numbers[i] - rows[i].size + 1));
    const high = Math.min(...seen.map((i) => f.numbers[i]));
    for (let shift = low; shift <= high; shift++) {
      if (shift !== 0 && shift !== 1) for (const i of seen) f.cells[i].set(`the position of the right option, plus ${shift}`, f.numbers[i] - shift);
    }
  }
  return { fields: splitLate([...fields.values()]), spots };
}

function judge(rows, { fields, spots }) {
  const out = [];
  const chance = (i) => (rows[i].size ? 1 / rows[i].size : NO_OPTIONS);
  // Every reading of a field is one guess at the whole answer key. Readings that make the same
  // guess count once, and those that always pick the same place are judged separately below.
  const guesses = new Set();
  const readings = [];
  for (const f of fields) {
    const seen = f.cells.flatMap((ways, i) => (ways ? [i] : []));
    if (!seen.length) continue;
    for (const way of new Set(seen.flatMap((i) => [...f.cells[i].keys()]))) {
      const picks = seen.map((i) => f.cells[i].get(way));
      const read = picks.filter((v) => v !== undefined);
      if (read.length / seen.length < 0.8) continue;
      const same = read.length > 1 && new Set(read).size === 1 && rows[seen[0]].size;
      const guess = seen.map((i, k) => `${i}:${picks[k]}`).join();
      if (!same) guesses.add(guess);
      readings.push({ f, way, seen, same, hits: seen.filter((i, k) => picks[k] === rows[i].right).length });
    }
  }
  const typed = rows.some((r) => !r.size) ? fields.length : 0;
  const tries = Math.max(1, guesses.size, typed);
  for (const { f, way, seen, same, hits } of readings) {
    if (same || !f.part.doc || hits / seen.length < 0.8) continue;
    const p = luck(seen.map(chance), hits) * tries;
    const all = hits === seen.length;
    const told = TELLING.test(String(f.path.filter((k) => k !== '*' && !isIndex(k)).at(-1) ?? ''));
    const sure = f.flag ? f.clear : !/^the (position|letter)[^(]*$/.test(way);
    let level;
    if (seen.length >= 2 && p < LUCK) level = 'leak';
    // Where most of it came late, one early hit may be a reload just after a question closed.
    else if (told && all && (seen.length >= 3 || (sure && !f.mixed))) level = 'leak';
    else if (all && (told ? sure || !f.flag : seen.length >= 3 && p < 0.5)) level = 'suspect';
    if (!level || (f.late && level !== 'leak')) continue;
    if (f.late) level = 'later';
    const means = !f.flag ? way : typeof way === 'symbol' ? `is the ${way.description} on the right option` : way === undefined ? 'is missing on the right option only' : `is "${String(way).slice(0, 40)}" on the right option only`;
    out.push({ level, where: f.part.doc.where, field: show(f.path), means, hits, seen: seen.length, luck: Math.min(1, p), told, ...(f.late && { after: Math.floor(f.late / 1000) }) });
  }
  // A field with a telling name that always picks an option, but not the one in the answers file:
  // one of the two is wrong, and a pass would hide it.
  for (const { f, way, seen, same, hits } of readings) {
    const told = TELLING.test(String(f.path.filter((k) => k !== '*' && !isIndex(k)).at(-1) ?? ''));
    const picks = f.flag ? typeof way !== 'symbol' && /^(true|1|yes)$/i.test(way) : way === 'the right answer';
    if (same || f.late || !told || !picks || !f.part.doc || seen.length < 3 || hits / seen.length >= 0.8 || !seen.every((i) => rows[i].size && f.cells[i].has(way))) continue;
    out.push({ level: 'mismatch', where: f.part.doc.where, field: show(f.path), means: 'always picks one option, and agrees with your answers file', hits, seen: seen.length, luck: 1 });
  }
  const places = spots.filter((s) => s.holder.doc);
  for (const place of new Set(places.map((s) => rows[s.row].right))) {
    const hits = places.filter((s) => rows[s.row].right === place).length;
    const p = luck(places.map((s) => chance(s.row)), hits) * Math.max(...places.map((s) => rows[s.row].size));
    if (hits / places.length >= 0.8 && p < LUCK) {
      out.push({ level: 'leak', where: places[0].holder.doc.where, field: 'order of the options', means: `the right option is number ${place + 1} in the list`, hits, seen: places.length, luck: p });
    }
  }
  return out;
}

/** Checks an answers list and prepares it for the search. */
export function readAnswers(list) {
  if (!Array.isArray(list) || !list.length) throw new Error('the answers file must be a list with at least one question');
  return list.map((item, i) => {
    const fail = (why) => { throw new Error(`answers, question ${i + 1}: ${why}`); };
    if (typeof item?.question !== 'string' || !norm(item.question)) fail('"question" is missing');
    if (item.answer === undefined || item.answer === null || !norm(item.answer)) fail('"answer" is missing');
    const answer = norm(item.answer);
    let options;
    if (item.options !== undefined) {
      if (!Array.isArray(item.options) || item.options.length < 2) fail('"options" must list at least two');
      options = item.options.map(norm);
      if (options.filter((o) => o === answer).length !== 1) fail(`"answer" must be the text of exactly one option, and is "${item.answer}"`);
    }
    return { text: item.question, norm: norm(item.question), rawAnswer: String(item.answer), rawOptions: item.options?.map(String), answer, options, correct: options ? options.indexOf(answer) : -1 };
  });
}

/**
 * @param {{where: string, value: any, live?: boolean, time?: number, acted?: number}[]} documents
 *   what the browser received. `live` marks what the server sent unasked, at `time`; `acted` is when
 *   the player last did something.
 * @param {{question: string, options?: string[], answer: string}[]} answers
 */
export function detect(documents, answers) {
  const questions = readAnswers(answers);
  for (const q of questions) q.others = questions.filter((o) => o.answer !== q.answer).map((o) => o.rawAnswer.trim());
  const docs = documents.map((d) => {
    const nodes = [...walk(d.value)];
    return { ...d, scalars: nodes.filter((n) => isScalar(n.value)), branches: nodes.filter((n) => isBranch(n.value) && Object.keys(n.value).length) };
  });
  const seen = [];
  const groups = new Map();
  const shown = new Set();
  const hitsOf = new Map();
  for (const doc of docs) {
    const hits = sightings(doc, questions);
    hitsOf.set(doc, hits);
    for (const hit of hits) {
      shown.add(hit.q);
      seen.push({ key: hit.q, time: doc.time, alone: hits.every((h) => h.q === hit.q) });
      const row = { q: hit.q, doc, record: recordOf(doc, hit, hits) };
      // Repeated updates are told apart by their fields, so that a key is timed from the first one to hold it.
      const id = [sameSource(doc.where), pattern(hit.path), ...(doc.live ? new Set(scalars(row.record.value).filter((n) => n.value !== '').map((n) => pattern(n.path))) : [])].join('\u0001');
      if (!groups.has(id)) groups.set(id, new Map());
      const first = groups.get(id).get(hit.q);
      if (!first) groups.get(id).set(hit.q, row);
      else if (first.doc !== doc && JSON.stringify(first.record.value) !== JSON.stringify(row.record.value)) {
        // The same source may say more the next time, such as after a reload: keep its last word too.
        const again = `${id}\u0001again`;
        if (!groups.has(again)) groups.set(again, new Map());
        groups.get(again).set(hit.q, row);
      }
    }
  }
  const opened = openings(seen);
  for (const q of questions) q.time = opened.get(q) ?? Infinity;
  // A list of answers with no questions beside it can still follow the order of the answers file.
  if (questions.length >= 2 && shown.size) groups.set('', new Map(questions.map((q) => [q, { q, record: { path: [], value: undefined } }])));

  const hashed = docs.some((d) => d.scalars.some((n) => typeof n.value === 'string' && HASHES[n.value.length] && /^[0-9a-f]+$/i.test(n.value)));
  const salts = hashed ? findSalts(docs) : [];
  const best = new Map();
  const turns = inTurn(docs, hitsOf);
  for (const group of [...groups.values(), ...turns]) {
    const rows = [...group.values()];
    const turn = turns.includes(group);
    const extra = turn ? rows.map((r) => [{ doc: r.shown.doc, path: r.shown.record.path, how: 'the question', value: r.shown.record.value }]) : linesUp(docs, group, questions.length);
    for (const f of judge(rows, examine(rows, extra, salts))) {
      // Matched by time alone, one or two hits are not proof.
      const named = f.told && f.hits === f.seen;
      delete f.told;
      if (turn && f.level === 'leak' && (f.seen < 3 || (!named && f.luck * turns.length > LUCK))) f.level = 'suspect';
      const id = `${sameSource(f.where)}\u0001${f.field}`;
      const old = best.get(id);
      if (!old || RANK[f.level] < RANK[old.level] || (old.level === f.level && f.hits > old.hits)) best.set(id, f);
    }
  }
  const findings = [...best.values()].sort((a, b) => (RANK[a.level] - RANK[b.level] || b.hits - a.hits || a.luck - b.luck));
  return { findings, shown: questions.filter((q) => shown.has(q)).length, total: questions.length, missing: questions.filter((q) => !shown.has(q)).map((q) => q.text) };
}
