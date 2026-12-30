// Decides whether the collected data tells the right option apart from the wrong ones.
//
// The right answer is always on the page, as one of the options, so finding its text proves
// nothing. What gives it away is something that points at it: a field, a flag, a list beside the
// questions. So every field near a question is read as a pointer to one of its options, where it
// can be, and one that picks the right option for question after question, more often than luck
// allows, is reported.
import { asHash, decoded, entries, hashIn, isBranch, isIndex, isScalar, namesOf, numbersIn, pattern, pointer } from './pointer.js';
import { findWords, norm } from './text.js';

const LUCK = 0.01;             // chance of a false alarm accepted for one run
const CLOSED = 2500;           // milliseconds after which a live quiz may have closed a question
const NO_OPTIONS = 1 / 20;     // chance that an unrelated value equals a typed answer
const KEY = /^(is)?(correct|right|answer|solution|solve|truth|valid|expected)|(correct|answers?|solutions?)$|^(key|ans|sol)$/;
// Names that sound like a key and hold a count, a setting or what the player gave.
const NOT_A_KEY = /answered|(^|_)(your|user|my|given|chosen|selected|max|min|maximum|minimum|num|number)(_?|_([a-z]+_)*)answers?|answers?_?(count|time|limit|type|by|at|url|required|needed|allowed)$|count$|total|last|prev|bonus|streak|score|points|marks?$/;
const WRONG = /incorrect|wrong/;

const LOWEST = Symbol('lowest');
const HIGHEST = Symbol('highest');
const PRAISED = Symbol('praised');
const RANK = { leak: 0, mismatch: 1, later: 2, suspect: 3 };

const snake = (name) => name.replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$3_$2').toLowerCase();
/** Whether a name that sounds like a key holds something else, such as answersCount. */
export const notKey = (name) => WRONG.test(snake(name)) || NOT_A_KEY.test(snake(name));

/** Whether a field is named like an answer key. As a mark, "incorrect: no" is one as well. */
function telling(path, mark) {
  const name = snake(String(path.filter((k) => k !== '*' && k !== '(text)' && !isIndex(k)).at(-1) ?? ''));
  if (NOT_A_KEY.test(name)) return false;
  if (WRONG.test(name)) return /^(false|0|no|n)$/i.test(mark);
  return name.split(/[^a-z]+/).some((w) => KEY.test(w));
}

/** Findings too small to prove a leak that should not pass either: named like a key, and right for most of what was seen. */
export const unsure = ({ findings, shown }) => findings.filter((f) => f.level === 'suspect' && f.named && f.seen * 2 > shown);

const startsWith = (path, prefix) => prefix.length <= path.length && prefix.every((k, i) => k === path[i]);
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

/** The place that lists the options, as [{ key, value, option }] in the order shown, outside the places in `skip`. */
function findOptions(record, q, skip = []) {
  if (!q.options) return undefined;
  const texts = scalars(record).filter((n) => n.value !== '' && !skip.some((base) => startsWith(n.path, base))).map((n) => ({ path: n.path, text: norm(n.value, q.cased), bare: typeof n.value === 'boolean' }));
  // A bare true beside the text "True" is a mark, unless the options themselves are bare.
  for (const [loose, bare] of [[false, false], [false, true], [true, false]]) {
    const places = q.options.map((o) => texts.filter((t) => (bare || !t.bare) && (loose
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
  return [...found].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([text]) => text);
}

/** A path as one of many alike: list numbers, names that differ between questions, and digits in names do not count. */
function alike(hit, hits, end) {
  return hit.path.map((k, i) => {
    if (isIndex(k)) return '*';
    if (i >= end) return k;
    return hits.some((h) => h.q !== hit.q && h.path[i] !== k && startsWith(h.path, hit.path.slice(0, i))) ? '*' : k.replace(/\d+/g, '#');
  });
}

/** The part of a document that belongs to one question. */
function recordOf(doc, hit, hits) {
  const others = hits.filter((h) => h.q !== hit.q).map((h) => sharedLength(h.path, hit.path));
  let path;
  if (others.length) path = hit.path.slice(0, Math.max(...others) + 1);
  else {
    // The only known question here: the smallest part that also holds its options, then upwards
    // until the next list or numbered name, which may hold questions the answers file does not know.
    let depth = hit.path.length - 1;
    while (depth > 0 && !findOptions(at(doc.value, hit.path.slice(0, depth)), hit.q)) depth--;
    if (depth === 0 && hit.q.options && !findOptions(doc.value, hit.q)) depth = hit.path.length - 1;
    while (depth > 0 && !isIndex(hit.path[depth - 1]) && !/\d/.test(hit.path[depth - 1])) depth--;
    path = hit.path.slice(0, depth);
  }
  // What stands right beside the question, such as its id.
  const near = at(doc.value, hit.path.slice(0, -1));
  const names = alike(hit, hits, path.length);
  const id = names.slice(0, path.length).join('\u0000');
  const kind = names.join('\u0000');
  const value = at(doc.value, path);
  const i = path.at(-1);
  if (isIndex(i) && hit.q.options && !findOptions(value, hit.q)) {
    // Question and options may be neighbours in one list, as in flat HTML.
    const list = at(doc.value, path.slice(0, -1));
    const next = hits.filter((h) => h.q !== hit.q && startsWith(h.path, path.slice(0, -1)))
      .map((h) => h.path[path.length - 1]).filter((k) => k > i);
    const part = list.slice(i, Math.min(...next, i + 15));
    if (findOptions(part, hit.q)) return { path: path.slice(0, -1), id, kind, near, value: part, index: i, flat: true };
  }
  return { path, id, kind, near, value, index: isIndex(i) ? i : undefined };
}

/** One text that holds the key for the whole quiz, such as "BADC", "1,0,3,2" or "1-b 2-a", as its parts. */
function split(value, sizes) {
  const text = String(value).trim();
  if (text.length < 3 || text.length > 5000) return [];
  const out = [];
  if (sizes.has(text.length) && /^[a-z0-9]+$/i.test(text)) out.push([...text]);
  for (const gap of [/\s*[,;|\n]\s*/, /[\s,;|/]+/, /[^\p{L}\p{N}]+/u]) {
    const parts = text.split(gap).filter(Boolean);
    if (!sizes.has(parts.length)) continue;
    const numbered = parts.map((t) => t.match(/^(\d+)\s*[-:=.)]\s*(.+)$/) ?? t.match(/^(\d+)([a-z])$/i));
    out.push(numbered.every((m, i) => m && +m[1] - +numbered[0][1] === i) ? numbered.map((m) => m[2]) : parts);
    break;
  }
  return out;
}

const isList = (v) => Array.isArray(v) && v.length > 0 && v.every(isScalar);

/** What the searches need to know about a document, worked out once. */
function prepare(d) {
  const nodes = [...walk(d.value)];
  const columns = new Map();
  for (const n of nodes) {
    if (!isScalar(n.value) && !isList(n.value)) continue;
    const p = pattern(n.path);
    for (const name of new Set([p, p.replace(/\d+/g, '#')])) {
      if (!columns.has(name)) columns.set(name, []);
      columns.get(name).push(n);
    }
  }
  return { ...d, scalars: nodes.filter((n) => isScalar(n.value)), branches: nodes.filter((n) => isBranch(n.value) && Object.keys(n.value).length), columns: [...columns.values()].filter((list) => list.length > 1) };
}

/** The fields, at most three deep, by which rows can be asked for each of `ids`: [name, map from id to rows]. */
function rowsById(list, ids) {
  const out = [];
  for (const { path } of scalars(list[0]).filter((n) => n.path.length <= (list.length > 500 ? 1 : 3)).slice(0, 40)) {
    const byId = new Map();
    for (const v of list) {
      const id = String(at(v, path));
      if (!byId.has(id)) byId.set(id, []);
      byId.get(id).push(v);
    }
    if (ids.every((id) => byId.has(id))) out.push([show(path), byId]);
  }
  return out;
}

/** Lists and maps elsewhere that line up with the questions: by order, or by the question's id. */
function linesUp(docs, group, total, pushed) {
  const rows = [...group.values()];
  const extra = rows.map(() => []);
  const own = (doc, path) => rows.some((r) => r.doc === doc && (startsWith(path, r.record.path) || startsWith(r.record.path, path)));
  const parent = rows[0].doc && rows[0].record.index !== undefined && !rows[0].record.flat
    ? at(rows[0].doc.value, rows[0].record.path.slice(0, -1)) : undefined;
  const sizes = new Set([rows.length, total, parent?.length].filter((n) => n >= 2));
  const places = [rows.map((_, i) => i)];
  if (parent && rows.every((r) => r.doc === rows[0].doc)) places.unshift(rows.map((r) => r.record.index));
  const orderIn = (n) => places.find((p) => Math.max(...p) < n);

  const ids = [];
  const seen = new Map();
  const note = (p, i, v) => { if (!seen.has(p)) seen.set(p, []); seen.get(p)[i] ??= String(v); };
  rows.forEach((r, i) => {
    for (const n of r.record.value === undefined ? [] : scalars(r.record.value)) note(pattern(n.path), i, n.value);
    const key = r.record.path.at(-1);
    if (typeof key === 'string') note('(key)', i, key);
  });
  for (const list of seen.values()) {
    if (list.length === rows.length && !list.includes(undefined) && new Set(list).size === rows.length
      // The answers are no ids: looking them up would only find the options again.
      && list.every((v) => v.length < 80) && !rows.every((r, i) => norm(list[i], r.q.cased) === r.q.answer)) ids.push(list);
  }

  if (rows.length > 1 && rows.every((r) => r.doc?.headers) && new Set(rows.map((r) => r.doc)).size === rows.length) {
    rows.forEach((r, i) => extra[i].push({ doc: r.doc.headers, path: [], how: 'headers', value: r.doc.headers.value }));
  }

  for (const doc of docs) {
    const adder = (path, note) => (how, pick) => {
      const picked = rows.map((_, i) => pick(i));
      if (!picked.every((v) => v !== undefined && v !== null)) return;
      // A bank of all the words, in any order, matches forwards or backwards by luck once in a while.
      const words = !how.startsWith('by') && !rows.some((r) => r.q.options) && picked.every(isScalar) ? new Set(picked.map((v) => rows.findIndex((r) => findWords(norm(v), r.q.answer) !== -1))) : new Set();
      const odds = words.size === rows.length && !words.has(-1) ? 2 / rows.reduce((n, _, i) => n * (i + 1), 1) : 0;
      picked.forEach((v, i) => extra[i].push({ doc, path, how, note, odds, value: v }));
    };
    for (const { path, value } of doc.branches) {
      if (own(doc, path)) continue;
      const items = Object.values(value);
      const add = adder(path);
      if (path.at(-1) === '(compared in code)') {
        for (let shift = 0; rows.length >= 2 && shift + rows.length <= items.length && shift < 40; shift++) add(`in order, from ${shift}`, (i) => items[i + shift]);
        continue;
      }
      if (rows.length >= 2 && sizes.has(items.length)) {
        const order = orderIn(items.length);
        if (order) {
          add('in order', (i) => items[order[i]]);
          add('in reverse order', (i) => items[items.length - 1 - order[i]]);
        }
      }
      if (!Array.isArray(value) && items.length >= rows.length && rows.length >= 2) {
        const keys = Object.keys(value);
        if (keys.some((k) => k.length >= rows[0].q.norm.length)) {
          const byText = new Map(keys.map((k) => [norm(k), value[k]]));
          add('by the text of the question', (i) => byText.get(rows[i].q.norm));
        }
      }
      for (const list of ids) {
        if (!Array.isArray(value) && list.every((id) => Object.hasOwn(value, id))) add('by id', (i) => value[list[i]]);
        if (Array.isArray(value) && isBranch(value[0]) && value.length >= rows.length) {
          for (const [field, byId] of rowsById(value, list)) {
            // A table of options has several rows for each question.
            add(`by ${field}`, (i) => { const found = byId.get(list[i]); return found.length > 1 ? found : found[0]; });
          }
        }
      }
    }
    if (rows.length < 3) continue;
    // The same field met once for each question, though not in one list.
    for (const nodes of doc.columns) {
      if (nodes.length < rows.length) continue;
      const loose = nodes.filter((n) => !own(doc, n.path));
      if (!sizes.has(loose.length)) continue;
      const order = orderIn(loose.length);
      if (!order) continue;
      adder(loose[0].path)('one by one', (i) => loose[order[i]].value);
      adder(loose[0].path)('one by one, in reverse order', (i) => loose[loose.length - 1 - order[i]].value);
    }
    for (const { path, value } of doc.scalars) {
      if (typeof value === 'boolean' || String(value).length < rows.length || own(doc, path)) continue;
      const texts = [['', value], ...(typeof value === 'string' && value.length <= 5000 ? decoded(value.trim()).filter(([,, exact]) => exact) : [])];
      for (const [note, text] of texts) {
        for (const parts of split(text, sizes)) {
          const order = orderIn(parts.length);
          if (!order) continue;
          adder(path, note)(`one text for all ${note}`, (i) => parts[order[i]]);
          adder(path, note)(`one text for all ${note}, in reverse order`, (i) => parts[parts.length - 1 - order[i]]);
        }
      }
    }
  }
  // Messages of a live quiz that name the question by its id.
  for (const list of pushed) {
    const value = list.map((d) => d.value);
    const from = new Map(list.map((d) => [d.value, d]));
    for (const known of ids) {
      for (const [field, byId] of rowsById(value, known)) {
        // The same message may come again when the question has closed: each has its own time.
        for (const [which, n] of [['first', 0], ['last', -1]]) {
          rows.forEach((_, i) => { const v = byId.get(known[i]).at(n); extra[i].push({ doc: from.get(v), path: [], how: `by ${field}, ${which}`, value: v }); });
        }
      }
    }
  }
  return extra;
}

/**
 * Lists, maps and tables that can be asked about one option by its name: the ids of all right
 * options, marks by option id, or a table of options.
 */
function findTables(docs) {
  const tables = [];
  for (const doc of docs) {
    for (const { path, value } of doc.branches) {
      const size = Array.isArray(value) ? value.length : Object.keys(value).length;
      if (size < 3 || size > 5000) continue;
      if (!Array.isArray(value)) tables.push({ doc, path, how: 'by option', rows: new Map(Object.entries(value).map(([k, v]) => [norm(k), v])) });
      else if (value.every(isScalar)) tables.push({ doc, path, how: 'holds', set: new Set(value.map((t) => norm(t))) });
      else if (value.every(isBranch)) {
        for (const field of Object.keys(value[0]).filter((k) => isScalar(value[0][k]))) {
          const names = value.map((v) => norm(v[field]));
          tables.push({ doc, path: [...path, '*', field], how: 'holds', set: new Set(names) });
          if (new Set(names).size === names.length) tables.push({ doc, path, how: `by option ${field}`, rows: new Map(value.map((v, i) => [names[i], v])) });
        }
      }
    }
  }
  return tables;
}

/** Each question may have an address of its own, with nothing in common but the shape of the reply. */
function pool(groups) {
  const lone = new Map();
  for (const [id, rows] of groups) {
    if (rows.size !== 1) continue;
    const shape = id.split('\u0001').slice(1).join('\u0001');
    if (!lone.has(shape)) lone.set(shape, []);
    lone.get(shape).push(rows);
  }
  for (const [shape, list] of lone) {
    if (list.length < 2) continue;
    const all = new Map();
    for (const rows of list) for (const [q, row] of rows) if (!all.has(q)) all.set(q, { ...row, anywhere: true });
    groups.set(`any address\u0001${shape}`, all);
  }
}

/** What tells one kind of message from another on the same connection: its name and its fields. */
function shapeOf(doc) {
  const names = doc.scalars.filter((n) => n.path.length <= 2 && n.path.every(isIndex)).map((n) => (typeof n.value === 'string' ? n.value.slice(0, 40) : ''));
  return [names[0], ...new Set(doc.scalars.map((n) => pattern(n.path)))].join('\u0001');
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
    const id = `${sameSource(doc.where)}\u0001${shapeOf(doc)}`;
    if (!groups.has(id)) groups.set(id, new Map());
    const group = groups.get(id);
    if (!group.has(open.hit.q)) group.set(open.hit.q, { q: open.hit.q, doc, record: { path: [], id: '', near: open.record.near, value: doc.value }, shown: open });
  });
  pool(groups);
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
const delay = (doc, q) => {
  if (!doc?.live) return 0;
  // Once the next question is open, this one is closed, whatever the player does. One that comes
  // right after it was only loaded ahead.
  return doc.time - (doc.time > q.closed ? q.time : Math.max(q.time, doc.acted));
};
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

const SAYS_RIGHT = /^\W*(correct|right|yes|well done|exactly|great|good|perfect|bravo|that'?s (right|correct)|true)\b/i;

/** Values that stand beside the options one to one: a list as long, or a map or table by option. */
function asides(part, options, names) {
  const out = [];
  const { items, base } = options;
  const n = items.length;
  const put = (path, cells) => {
    if (cells.every(isScalar)) out.push([pattern(path), cells.map(String)]);
    else if (cells.every(isBranch)) {
      const maps = cells.map((c) => new Map(scalars(c).map((x) => [pattern(x.path), String(x.value)])));
      for (const p of new Set(maps.flatMap((m) => [...m.keys()]))) out.push([`${pattern(path)}\u0000*\u0000${p}`, maps.map((m) => m.get(p))]);
    }
  };
  for (const { path, value } of isBranch(part.value) ? walk(part.value) : [{ path: [], value: part.value }]) {
    if (part.holds && (startsWith(base, path) || (startsWith(path, base) && items.some((x) => x.key === path[base.length])))) continue;
    if (!isBranch(value)) {
      const text = String(value);
      const cells = text.length === n && /^[01tfyn]+$/i.test(text) ? [...text] : text.split(',').length === n && /^[\w.-]+(\s*,\s*[\w.-]+)+$/.test(text) ? text.split(',').map((t) => t.trim()) : undefined;
      if (cells && (n > 2 || new Set(cells).size === 2)) put(path, cells);
      continue;
    }
    const cells = Object.values(value);
    if (cells.length !== n) continue;
    // By the name of the option where there is one, else in the order shown.
    const told = Array.isArray(value) ? cells.map((c) => (isBranch(c) ? Object.values(c).filter(isScalar).map((t) => norm(t)) : [])) : Object.keys(value).map((k) => [norm(k)]);
    const known = [new Map(items.map((x, i) => [x.option, i])), ...[...names.values()].map((x) => x.map)];
    const order = known.map((map) => told.map((t) => t.map((v) => map.get(v)).find((i) => i !== undefined))).find((o) => new Set(o).size === n && !o.includes(undefined));
    const sorted = [];
    cells.forEach((c, i) => { sorted[order ? order[i] : i] = c; });
    put(path, sorted);
  }
  return out;
}

/** Fields named after the options, such as time_true and time_false, or votesA to votesD. */
function namedAfter(part, options, names) {
  const out = [];
  const { items, base } = options;
  const labels = [items.map((x) => x.option), items.map((_, i) => String.fromCharCode(97 + i)), items.map((_, i) => String(i)), items.map((_, i) => String(i + 1))];
  for (const { map } of names.values()) if (map.size === items.length) labels.push([...map].sort((a, b) => a[1] - b[1]).map(([v]) => v));
  for (const { path, value } of isBranch(part.value) ? walk(part.value) : []) {
    const keys = isBranch(value) && !Array.isArray(value) ? Object.keys(value) : [];
    if (keys.length < items.length || keys.length > 80) continue;
    const plain = keys.map((k) => k.replace(/([a-z])([A-Z\d])/g, '$1 $2').replace(/[\s_.-]+/g, ' ').trim().toLowerCase());
    for (const label of labels) {
      const found = new Map();
      plain.forEach((k, j) => label.forEach((name, i) => {
        const from = findWords(k, name);
        if (from === -1 || k === name) return;
        const rest = `${k.slice(0, from)}*${k.slice(from + name.length)}`;
        if (!found.has(rest)) found.set(rest, []);
        found.get(rest)[i] ??= keys[j];
      }));
      for (const [rest, own] of found) {
        if (own.length !== items.length || own.includes(undefined) || new Set(own).size !== own.length || !own.every((k) => isScalar(value[k]))) continue;
        // The options themselves may be kept in such fields.
        if (part.holds && path.length === base.length && startsWith(path, base) && items.some((x) => own.includes(x.key))) continue;
        out.push([pattern([...path, rest]), own.map((k) => String(value[k]))]);
      }
    }
  }
  return out;
}

/** Like pattern(), but keeps the place in a list whose entries are not alike, as in ["question", ["a", "b"], 1]. */
function fieldName(root, path, q) {
  let node = root;
  return path.map((k) => {
    const list = node;
    node = node[k];
    if (!isIndex(k)) return k;
    const mixed = list.length < 20 && ((list.some(isScalar) && list.some(isBranch)) || list.some((v) => typeof v === 'string' && v.length >= q.norm.length && norm(v).includes(q.norm)));
    return mixed ? `[${k}]` : '*';
  }).join('\u0000');
}

/** Texts that stand in one list with a typed answer, and are no other way to write it. */
function choicesIn(record, q) {
  const lists = new Map();
  for (const { path, value } of isBranch(record) ? scalars(record) : []) {
    const name = pattern(path);
    if (!lists.has(name)) lists.set(name, new Set());
    if (typeof value !== 'boolean' && value !== '') lists.get(name).add(norm(value));
  }
  return [...lists.values()].filter((list) => list.has(q.answer)).flatMap((list) => [...list].filter((t) => findWords(t, q.answer) === -1));
}

/** Reads every field around one group of questions as a possible pointer to an option. */
function examine(rows, extra, salts, tables, shared) {
  const fields = new Map();
  const spots = [];
  const memo = new Map();
  const source = (row, part) => part.doc && (row.anywhere && (part.doc === row.doc || part.how === 'headers') ? `any address${part.how}` : sameSource(part.doc.where));
  const field = (id, make) => { if (!fields.has(id)) fields.set(id, { cells: [], delays: [], ...make() }); return fields.get(id); };

  // A field of the options: each of its values that stands on exactly one option points at it.
  const onOptions = (id, part, path, i, values) => {
    const { q, right } = rows[i];
    const f = field(id, () => ({ part, path, flag: true, clear: true }));
    const ways = new Map();
    values.forEach((v, k) => { if (values.indexOf(v) === k && values.lastIndexOf(v) === k) ways.set(v, k); });
    // Ids given in the order of writing can put the right option first or last.
    const numbers = values.map((v) => (/^-?\d+(\.\d+)?$/.test(v) ? Number(v) : NaN));
    // "Which is the largest?" has its answer in the numbers the player reads.
    const shown = (rows[i].options?.items.map((x) => x.option) ?? q.options).map((o) => o.replace(/[^\d.-]/g, ''));
    const itself = values.every((v, k) => shown[k] !== '' && Number(shown[k]) === numbers[k]);
    if (!itself && !numbers.some(Number.isNaN) && new Set(numbers).size === numbers.length) {
      ways.set(LOWEST, numbers.indexOf(Math.min(...numbers)));
      ways.set(HIGHEST, numbers.indexOf(Math.max(...numbers)));
    }
    const praised = values.map((v) => v !== undefined && v.includes(' ') && SAYS_RIGHT.test(v));
    if (praised.filter(Boolean).length === 1) ways.set(PRAISED, praised.indexOf(true));
    f.cells[i] = ways;
    f.delays[i] = delay(part.doc, q);
    // Clear means a yes or no: every wrong option has the same value.
    const wrong = new Set(values.filter((_, k) => k !== right));
    f.clear &&= wrong.size === 1 && (values.length > 2 || values.includes(undefined) || /^(true|1|yes|y|correct|right)$/i.test(values[right]));
  };

  const read = rows.map((row, i) => {
    const { q, record, doc } = row;
    row.parts = [{ doc, path: record.path, id: record.id, how: '', value: record.value }, ...extra[i].filter((p) => p.how.startsWith('by')), ...extra[i].filter((p) => !p.how.startsWith('by'))].filter((p) => p.value !== undefined);
    row.holders = [];
    for (const [n, part] of row.parts.entries()) {
      const skip = [];
      // The question's own part may list the options twice, in another order.
      for (let turn = 0; turn < (n ? 1 : 3); turn++) {
        const options = findOptions(part.value, q, skip);
        if (!options) break;
        row.holders.push({ part, options });
        part.holds = true;
        skip.push(options.base);
      }
      if (row.holders.length) break;
    }
    const best = row.holders.find((h) => isBranch(h.options.items[0].value)) ?? row.holders[0];
    row.options = best?.options;
    row.names = row.options ? namesOf(row.options) : new Map();
    row.size = row.options?.items.length ?? q.options?.length;
    row.right = Math.max(0, row.options ? row.options.items.findIndex((x) => x.correct) : q.correct);
    // Without options in the answers file, a list that holds the answer among others is a set of choices.
    const choices = q.options ? [] : choicesIn(record.value, q);
    row.choices = choices.length > 0;
    // A hash may also mix in the question's own id.
    const short = (v) => (isBranch(v) ? Object.values(v).filter((x) => isScalar(x) && String(x).length <= 40 && !/\s/.test(x)).slice(0, 4).map(String) : []);
    const ids = salts.length ? [...new Set([...short(record.near), ...(record.flat ? [] : short(record.value))])] : [];
    return pointer(choices.length ? { ...q, choices } : q, row.options, { salts, ids, memo, shared, turn: i });
  });

  // Names that tell the options of one question from those of the next.
  const telling = rows.every((r) => r.options) ? [...new Set(rows.flatMap((r) => [...r.names.keys()]))].filter((n) => rows.every((r) => r.names.has(n)))
    .map((n) => rows.map((r) => { const { map } = r.names.get(n); const out = []; for (const [v, k] of map) out[k] = v; return out; })) : [];
  const texts = rows.every((r) => r.options) ? rows.map((r) => r.options.items.map((x) => x.option)) : undefined;
  if (texts) telling.push(texts);
  const own = telling.filter((lists) => lists.every((l) => l.length && !l.includes(undefined)) && new Set(lists.map((l) => [...l].sort().join('\u0000'))).size === rows.length);

  const raw = [];
  rows.forEach((row, i) => {
    const { q, options } = row;
    for (const part of row.parts) {
      const mine = row.holders.filter((h) => h.part === part);
      const inOptions = (path) => mine.some(({ options: { base, items } }) => path.length > base.length && startsWith(path, base) && items.some((x) => x.key === path[base.length]));
      const from = `${source(row, part)}\u0001${part.id ?? pattern(part.path)}\u0001${part.how}`;
      const values = new Map();
      for (const n of isBranch(part.value) ? walk(part.value) : [{ path: [], value: part.value }]) {
        const list = isList(n.value);
        if (!(list || isScalar(n.value)) || inOptions(n.path) || mine.some((h) => list && startsWith(h.options.base, n.path) && n.path.length === h.options.base.length)) continue;
        const p = fieldName(part.value, n.path, q) + (list ? '\u0002' : '');
        let { value } = n;
        if (typeof value === 'string' && value.length >= q.norm.length && value.length < 5000) {
          const text = norm(value);
          if (text.includes(q.norm)) value = text.replace(q.norm, ' ').trim();
          if (!value) continue;
        }
        const ways = read[i](value, `${from} ${p}`);
        if (!list) raw.push([i, p, from, value]);
        // Several values in one field, such as a list of right positions, must agree.
        // A list of accepted answers ("noun", "a noun") agrees when each one names the answer.
        if (!q.options && ways.has('the right answer')) ways.set('text that names only the right answer', ways.get('the right answer'));
        values.set(p, values.has(p) ? new Map([...values.get(p)].filter(([w, at2]) => ways.get(w) === at2)) : ways);
        for (const [how, number] of list ? [] : numbersIn(n.value)) {
          const f = field(`${from}\u0001${p}`, () => ({ part, path: [...part.path, ...n.path] }));
          const own = (f.numbers ??= new Map()).get(how) ?? [];
          own[i] = own[i] === undefined ? number : NaN;
          f.numbers.set(how, own);
        }
      }
      for (const [p, ways] of values) {
        const f = field(`${from}\u0001${p}`, () => ({ part, path: [...part.path, ...(p.replace('\u0002', '') ? p.replace('\u0002', '').split('\u0000').map((k) => (/^\[\d+\]$/.test(k) ? '*' : k)) : [])] }));
        f.cells[i] = ways;
        f.delays[i] = delay(part.doc, q);
      }
      if (q.options) {
        // The page may know the options, such as true and false, without being sent them.
        const listed = options ?? { items: q.options.map((option, k) => ({ option, correct: k === q.correct })), base: [] };
        for (const [p, cells] of namedAfter({ ...part, holds: mine.length > 0 }, listed, row.names)) onOptions(`${from}\u0001named\u0001${p}`, part, [...part.path, ...p.split('\u0000')], i, cells);
      }
      if (options) {
        for (const [p, cells] of asides({ ...part, holds: mine.length > 0 }, mine[0]?.options ?? options, row.names)) {
          const order = mine[0] && mine[0].options !== options ? cells.map((_, k) => cells[mine[0].options.items.findIndex((x) => x.option === options.items[k].option)]) : cells;
          onOptions(`${from}\u0001beside\u0001${p}`, part, [...part.path, ...(p ? p.split('\u0000') : [])], i, order);
        }
      }
    }

    for (const [n, { part, options: { base, items } }] of row.holders.entries()) {
      const from = `${source(row, part)}\u0001${part.id ?? pattern(part.path)}\u0001${pattern(base)}`;
      if (!late(part.doc, q)) spots.push({ row: i, place: items.findIndex((x) => x.correct), list: `${from} ${n}`, part });
      const cells = options.items.map((o) => {
        const x = items.find((y) => y.option === o.option);
        const out = new Map();
        if (!isBranch(x.value)) {
          const text = String(x.value);
          out.set('(text around the option)', (q.cased ? text : text.toLowerCase()).trim().replace(x.option, ''));
          out.set('(space after the option)', /\s$/.test(text) ? 'yes' : 'no');
          return out;
        }
        for (const v of scalars(x.value)) {
          const p = pattern(v.path);
          out.set(p, out.has(p) ? `${out.get(p)}|${v.value}` : String(v.value));
        }
        return out;
      });
      // Whether an option happens to read as code says nothing about it.
      const readable = (p) => cells.every((m) => [...m.keys()].some((k) => k.startsWith(p.slice(0, p.indexOf('(decoded)') + 9))));
      for (const p of new Set(cells.flatMap((m) => [...m.keys()]))) {
        if (p.includes('(decoded)') && !readable(p)) continue;
        onOptions(`${from}\u0001option\u0001${p}`, part, [...part.path, ...base, '*', ...p.split('\u0000')], i, cells.map((m) => m.get(p)));
      }
    }

    for (const lists of own) {
      // Tables are kept in lower case, where these options are all alike.
      if (q.cased && lists === texts) continue;
      const mine = lists[i];
      for (const table of tables) {
        if (table.doc === row.doc && startsWith(table.path, row.record.path) && row.record.path.length) continue;
        const from = `${sameSource(table.doc.where)}\u0001${pattern(table.path)}\u0001${table.how}`;
        if (table.set) {
          const inside = mine.map((v) => table.set.has(v));
          const count = inside.filter(Boolean).length;
          if (!count || count === mine.length) continue;
          const f = field(from, () => ({ part: { doc: table.doc }, path: table.path }));
          f.cells[i] = new Map([...(count === 1 ? [['one of a list that holds only the right options', inside.indexOf(true)]] : []), ...(count === mine.length - 1 ? [['the only option that a list leaves out', inside.indexOf(false)]] : [])]);
          f.delays[i] = delay(table.doc, q);
        } else if (mine.every((v) => table.rows.has(v))) {
          const cells = mine.map((v) => { const x = table.rows.get(v); return new Map(isBranch(x) ? scalars(x).map((y) => [pattern(y.path), String(y.value)]) : [['', String(x)]]); });
          for (const p of new Set(cells.flatMap((m) => [...m.keys()]))) onOptions(`${from}\u0001${p}`, { doc: table.doc }, [...table.path, '*', ...(p ? p.split('\u0000') : [])], i, cells.map((m) => m.get(p)));
        }
      }
    }
  });

  // A recipe found at a later question may fit the values of the ones before it.
  for (const [i, p, from, value] of memo.size ? raw : []) {
    const cells = fields.get(`${from}\u0001${p}`)?.cells;
    if ([...memo.keys()].some((k) => k.startsWith(`${from} ${p} `))) for (const [way, k] of read[i](value, `${from} ${p}`)) cells[i].set(way, k);
  }

  // Positions can be shifted by a fixed amount, such as 3 to 6 instead of 0 to 3.
  for (const f of fields.values()) {
    const seen = rows.map((_, i) => i).filter((i) => f.cells[i]);
    for (const [how, numbers] of seen.length < 3 ? [] : f.numbers ?? []) {
      if (seen.some((i) => !Number.isInteger(numbers[i]) || !rows[i].size)) continue;
      const low = Math.max(...seen.map((i) => numbers[i] - rows[i].size + 1));
      const high = Math.min(...seen.map((i) => numbers[i]));
      for (let shift = low; shift <= high; shift++) {
        if (how === ', after a word' || (shift !== 0 && shift !== 1)) for (const i of seen) f.cells[i].set(`the position of the right option, plus ${shift}${how}`, numbers[i] - shift);
      }
    }
  }
  // What looks like a hash, differs for every question, and fits nothing tried.
  const unread = new Map();
  for (const [i, p, from, value] of raw) {
    const id = `${from}\u0001${p}`;
    if (typeof value !== 'string' || /(id|url|src|image|token|etag|revision|version)$/i.test(p) || asHash(value)?.kind === 'small' || !asHash(value) || fields.get(id).cells[i].size) continue;
    if (!unread.has(id)) unread.set(id, new Set());
    unread.get(id).add(value);
  }
  const puzzles = [...unread].filter(([, values]) => rows.length > 2 && values.size === rows.length).map(([id]) => fields.get(id)).filter((f) => f.part.doc)
    .map((f) => ({ where: f.part.doc.where, field: show(f.path) }));
  return { fields: splitLate([...fields.values()]), spots, puzzles };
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
    const p = Math.max(luck(seen.map(chance), hits) * tries, f.part.odds ?? 0);
    const all = hits === seen.length;
    const told = telling(f.path, f.flag && f.clear && typeof way !== 'symbol' ? way : undefined);
    const sure = f.flag ? f.clear : !/^(the (position|letter|bit)[^(]*|short for.*|.*but the right one)$/.test(way);
    let level;
    if (seen.length >= 2 && p < LUCK) level = 'leak';
    // Where most of it came late, one early hit may be a reload just after a question closed.
    // Any number is some fixed step away from a position, so there the name is not enough.
    else if (told && all && !/, plus /.test(way?.description ?? way) && (seen.length >= 3 || (sure && !f.mixed))) level = 'leak';
    else if (all && (told ? sure || !f.flag : seen.length >= 3 && p < 0.5)) level = 'suspect';
    if (!level || (f.late && level !== 'leak')) continue;
    if (f.late) level = 'later';
    const means = !f.flag ? way : way === PRAISED ? 'says "correct" on the right option only' : typeof way === 'symbol' ? `is the ${way.description} on the right option` : way === undefined ? 'is missing on the right option only' : `is "${String(way).slice(0, 40)}" on the right option only`;
    out.push({ level, where: f.part.doc.where, field: show(f.path), means: f.part.note ? `${means} (${f.part.note})` : means, hits, seen: seen.length, luck: Math.min(1, p), named: told, ...(f.late && { after: Math.floor(f.late / 1000) }) });
  }
  // A field with a telling name that always picks an option, but not the one in the answers file:
  // one of the two is wrong, and a pass would hide it.
  for (const { f, way, seen, same, hits } of readings) {
    const told = telling(f.path);
    const picks = f.flag ? typeof way !== 'symbol' && /^(true|1|yes)$/i.test(way) : way === 'the right answer';
    if (same || f.late || !told || !picks || !f.part.doc || seen.length < 3 || hits / seen.length >= 0.8 || !seen.every((i) => rows[i].size && f.cells[i].has(way))) continue;
    out.push({ level: 'mismatch', where: f.part.doc.where, field: show(f.path), means: 'always picks one option, and agrees with your answers file', hits, seen: seen.length, luck: 1 });
  }
  for (const list of new Set(spots.filter((s) => s.part.doc).map((s) => s.list))) {
    const places = spots.filter((s) => s.list === list);
    for (const place of new Set(places.map((s) => s.place))) {
      const hits = places.filter((s) => s.place === place).length;
      const p = luck(places.map((s) => chance(s.row)), hits) * Math.max(...places.map((s) => rows[s.row].size));
      if (hits / places.length >= 0.8 && p < LUCK) {
        out.push({ level: 'leak', where: places[0].part.doc.where, field: 'order of the options', means: `the right option is number ${place + 1} in the list`, hits, seen: places.length, luck: p });
      }
    }
  }
  // How many questions it takes for a key under a plain name to stand out from luck.
  const usual = rows.reduce((sum, _, i) => sum + chance(i), 0) / rows.length;
  return { found: out, needed: Math.ceil(Math.log(LUCK / tries) / Math.log(usual)), seen: rows.length };
}

/** Checks an answers list and prepares it for the search. */
export function readAnswers(list) {
  if (!Array.isArray(list) || !list.length) throw new Error('the answers file must be a list with at least one question');
  return list.map((item, i) => {
    const fail = (why) => { throw new Error(`answers, question ${i + 1}: ${why}`); };
    if (typeof item?.question !== 'string' || !norm(item.question)) fail('"question" is missing');
    if (item.answer === undefined || item.answer === null || !norm(item.answer)) fail('"answer" is missing');
    let answer = norm(item.answer);
    let options;
    let cased = false;
    if (item.options !== undefined) {
      if (!Array.isArray(item.options) || item.options.length < 2) fail('"options" must list at least two');
      options = item.options.map((o) => norm(o));
      // Options such as "int" and "Int" differ only in capitals, which then matter.
      if (options.filter((o) => o === answer).length > 1) {
        cased = true;
        answer = norm(item.answer, true);
        options = item.options.map((o) => norm(o, true));
      }
      if (options.filter((o) => o === answer).length !== 1) fail(`"answer" must be the text of exactly one option, and is "${item.answer}"`);
    }
    return { text: item.question, norm: norm(item.question), rawAnswer: String(item.answer), rawOptions: item.options?.map(String), answer, options, cased, correct: options ? options.indexOf(answer) : -1 };
  });
}

/**
 * @param {{where: string, value: any, live?: boolean, asked?: boolean, time?: number, acted?: number}[]} documents
 *   what the browser received. `live` marks what a live quiz sent, at `time`, `asked` what of it came
 *   because the player did something, and `acted` is when that last happened.
 * @param {{question: string, options?: string[], answer: string}[]} answers
 */
export function detect(documents, answers) {
  const questions = readAnswers(answers);
  for (const q of questions) q.others = questions.filter((o) => o.answer !== q.answer).map((o) => o.rawAnswer.trim());
  const docs = documents.map(prepare);
  const kept = new Map(docs.map((d) => [`${d.where} ${d.time}`, d]));
  for (const d of docs) if (d.time !== undefined) d.headers = kept.get(`${d.where}, headers ${d.time}`);
  const seen = [];
  const groups = new Map();
  const shown = new Set();
  const hitsOf = new Map();
  for (const doc of docs) {
    const hits = sightings(doc, questions);
    hitsOf.set(doc, hits);
    for (const hit of hits) {
      shown.add(hit.q);
      seen.push({ key: hit.q, time: doc.time, live: doc.live, alone: hits.every((h) => h.q === hit.q) });
      const row = { q: hit.q, doc, record: recordOf(doc, hit, hits) };
      // Repeated updates are told apart by their fields, so that a key is timed from the first one to hold it.
      const id = [sameSource(doc.where), row.record.kind, ...(doc.live && !doc.asked ? new Set(scalars(row.record.value).filter((n) => n.value !== '').map((n) => pattern(n.path))) : [])].join('\u0001');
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
  pool(groups);
  // Replies without a question that came from one address are one list, such as a key for each question.
  const quiet = new Map();
  const live = new Map();
  const put = (map, id, doc) => { if (!map.has(id)) map.set(id, []); map.get(id).push(doc); };
  for (const doc of docs) {
    if (hitsOf.get(doc).length) continue;
    const where = sameSource(doc.where);
    if (doc.live && !doc.asked) put(live, `${where}\u0001${shapeOf(doc)}`, doc);
    else {
      put(quiet, where, doc);
      // The last part of an address may be the id or name of the question.
      put(quiet, `${where.replace(/[^/]+$/, '*')}\u0001${/, headers$/.test(where)}\u0001${shapeOf(doc)}`, doc);
    }
  }
  const several = (map) => [...map.values()].filter((list) => list.length > 2 && list.length < 200);
  const joined = new Map(several(quiet).map((list) => [list.map((d) => docs.indexOf(d)).join(), list]));
  const others = [...docs, ...[...joined.values()].map((list) => prepare({ where: list[0].where, value: list.map((d) => d.value) }))];
  const pushed = several(live);
  const tables = findTables(others);
  const shared = new Map();
  const opened = openings(seen);
  const alone = new Set(seen.filter((s) => s.alone && s.live).map((s) => s.key));
  for (const q of questions) q.time = opened.get(q) ?? Infinity;
  for (const q of questions) q.closed = alone.has(q) ? Math.min(...[...alone].map((o) => o.time).filter((t) => t > q.time + CLOSED)) : Infinity;
  // A list of answers with no questions beside it can still follow the order of the answers file.
  if (questions.length >= 2 && shown.size) groups.set('', new Map(questions.map((q) => [q, { q, record: { path: [], id: '', value: undefined } }])));

  const hashed = docs.some((d) => d.scalars.some((n) => hashIn(n.value)));
  const salts = hashed ? findSalts(docs) : [];
  const best = new Map();
  const puzzles = new Map();
  let most;
  // A key may also be sent just before its question.
  const ahead = inTurn([...docs].reverse(), hitsOf);
  const turns = [...inTurn(docs, hitsOf), ...ahead];
  for (const group of [...groups.values(), ...turns]) {
    const rows = [...group.values()];
    const turn = turns.includes(group);
    const extra = turn ? rows.map((r) => [{ doc: r.shown.doc, path: r.shown.record.path, how: 'the question', value: r.shown.record.value }]) : linesUp(others, group, questions.length, pushed);
    const fields = examine(rows, extra, salts, tables, shared);
    const verdict = judge(rows, fields);
    for (const f of fields.puzzles) puzzles.set(`${f.where} ${f.field}`, f);
    if (!turn && rows[0].doc && (!most || verdict.seen > most.seen)) most = verdict;
    for (const f of verdict.found) {
      // Matched by time alone, one or two hits are not proof.
      const named = f.named && f.hits === f.seen;
      if (turn && f.level === 'leak' && (f.seen < 3 || (!named && f.luck * turns.length > LUCK))) f.level = 'suspect';
      if (f.level === 'suspect' && ahead.includes(group)) continue;
      const id = `${sameSource(f.where)}\u0001${f.field}`;
      const old = best.get(id);
      if (!old || RANK[f.level] < RANK[old.level] || (old.level === f.level && f.hits > old.hits)) best.set(id, f);
    }
  }
  const findings = [...best.values()].sort((a, b) => (RANK[a.level] - RANK[b.level] || b.hits - a.hits || a.luck - b.luck));
  const known = new Set(findings.map((f) => `${f.where} ${f.field}`));
  return {
    findings,
    // What this run cannot speak for.
    needed: most && most.needed > most.seen ? most.needed : undefined,
    unread: [...puzzles].filter(([id]) => !known.has(id)).map(([, f]) => f),
    choices: new Set([...groups.values()].flatMap((g) => [...g.values()].filter((r) => r.choices).map((r) => r.q))).size || undefined,
    shown: questions.filter((q) => shown.has(q)).length, total: questions.length, missing: questions.filter((q) => !shown.has(q)).map((q) => q.text),
  };
}
