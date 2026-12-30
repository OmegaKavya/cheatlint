// A quick look without the answers: finds fields that are named like an answer key and point at
// one of the options beside them. It cannot tell a right key from a wrong one, nor find a key
// under a plain name, so finding nothing here is not a pass.
import { late, openings, scalars, show, walk } from './detect.js';
import { isBranch, isScalar, pattern, pointer } from './pointer.js';
import { norm } from './text.js';

const NAMED = /correct|answer|solution|(^|[^a-z])(key|ans|right)([^a-z]|$)|^is_?right|^right_?(option|choice|index)/i;
const OTHER = /incorrect|wrong|answered|(your|user|my|given|chosen|selected)_?answer|answers?_?(count|time|limit|type|by|at|url|required|needed|allowed)$|(max|min|num)[a-z_]*answer|count$|total|last|prev|bonus|streak|score|points|marks?$/i;
// Too common elsewhere to trust a number, bare or as in v1: lists and menus number their entries with `key`.
const VAGUE = /^(key|right)$/i;
const ASKS = /question|title|text|prompt|stem|body|caption|^q$/i;
const YES = /^(true|1|yes|y)$/i;
const NO = /^(false|0|-1|no|n|null|undefined|)$/i;
// Options written as fields of their own: optionA, option_1, b, choice3.
const OPTION = /^(options?|choices?|opt|op|ans|answer)?[ _-]?([a-h]|[1-8])$/i;

const named = (key) => typeof key === 'string' && NAMED.test(key) && !OTHER.test(key);
const isText = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 400;

/** What an option says: itself, or the first text among its fields that is not an id. */
function label(item) {
  if (isText(item) || typeof item === 'number') return String(item);
  const texts = isBranch(item) ? Object.entries(item).slice(0, 30).filter(([, v]) => isText(v)) : [];
  return (texts.find(([k]) => !/id$|^(key|letter|image|img|type)$/i.test(k)) ?? texts[0])?.[1];
}

/** What a record asks: the field named like a question, else one that ends in a question mark, else the longest. */
function question(record) {
  const texts = Object.entries(record).filter(([k, v]) => isText(v) && v.length > 7 && /\s/.test(v) && !named(k));
  const best = texts.find(([k]) => /question/i.test(k)) ?? texts.find(([, v]) => v.trim().endsWith('?')) ?? texts.find(([k]) => ASKS.test(k)) ?? texts.sort((a, b) => b[1].length - a[1].length)[0];
  return best && norm(best[1]);
}

/** Every list of options inside a record: a list, a map, or fields such as optionA to optionD. */
function optionLists(record) {
  const lists = Object.entries(record).filter(([, v]) => isBranch(v)).map(([key, value]) => ({ key, value, keys: Object.keys(value) }));
  const loose = Object.keys(record).filter((k) => OPTION.test(k) && isText(record[k]));
  if (loose.length > 1) lists.push({ value: record, keys: loose });
  return lists.filter(({ keys }) => keys.length > 1 && keys.length < 11).map((list) => ({ ...list, texts: list.keys.map((k) => label(list.value[k])) }))
    .filter(({ texts }) => !texts.includes(undefined) && new Set(texts.map(norm)).size === texts.length);
}

/** Whether a value picks one of these options, read in any of the ways the full check knows. */
function picks(value, { value: holder, keys, texts }) {
  const options = texts.map(norm);
  const items = keys.map((key, i) => ({ key, value: holder[key], option: options[i], correct: false }));
  return pointer({ options, rawOptions: texts, correct: 0 }, { items, isMap: !Array.isArray(holder) })(value).size > 0;
}

/** @returns {{where: string, field: string, means: string, hits: number}[]} */
export function scan(documents) {
  const found = new Map();
  const records = [];
  for (const doc of documents) {
    const mine = [];
    for (const { path, value: record } of walk(doc.value)) {
      // The top of a script holds its loose variables, which have nothing to do with each other.
      if (!isBranch(record) || Array.isArray(record) || (!path.length && /script|\.[cm]?[jt]sx?(\?|$)/.test(doc.where))) continue;
      const lists = optionLists(record);
      if (!lists.length) continue;
      const key = question(record);
      if (key) mine.push({ doc, path, record, lists, key, time: doc.time });
    }
    const alone = new Set(mine.map((r) => r.key)).size === 1;
    records.push(...mine.map((r) => ({ ...r, alone })));
  }
  const opened = openings(records);
  for (const { doc, path, record, lists, key: asked } of records) {
    if (late(doc, { time: opened.get(asked) })) continue;
    const add = (at, means, picked) => {
      const id = `${doc.where} ${pattern(at)}`;
      if (!found.has(id)) found.set(id, { where: doc.where, field: show(at), means, hits: 0, picked: new Set() });
      const f = found.get(id);
      f.hits++;
      f.picked.add(picked);
    };
    for (const list of lists) {
      // A bare true or false is an answer only when those are the options.
      const yesNo = list.texts.map(norm).sort().join() === 'false,true';
      for (const key of Object.keys(record)) {
        if (!named(key) || key === list.key || list.keys.includes(key) && list.value === record) continue;
        if (/incorrect|wrong/i.test(list.key) && isText(record[key])) {
          add([...path, key], 'stands beside the list of wrong options', record[key]);
          continue;
        }
        const values = isScalar(record[key]) ? [{ value: record[key] }] : scalars(record[key]);
        const points = ({ value }) => (typeof value !== 'boolean' || yesNo) && !(VAGUE.test(key) && /^([a-z]?\d+)?$/i.test(value)) && picks(value, list);
        if (values.length && values.length < list.keys.length && values.every(points)) {
          add([...path, key], 'points at one of the options', values.map(({ value }) => value).join());
        }
      }
      const items = list.keys.map((k) => list.value[k]);
      if (list.value === record || !items.every(isBranch)) continue;
      for (const key of new Set(items.flatMap(Object.keys).filter(named))) {
        // Options numbered 1 to 4 have a 1 as well, but no refusal beside it.
        const marked = items.filter((x) => YES.test(x[key])).length;
        if (marked && marked < items.length && items.every((x) => YES.test(x[key]) || NO.test(x[key]))) add([...path, list.key, 0, key], 'marks some options and not others', key);
      }
    }
  }
  // A number that never changes is a setting, such as points for a right answer. A key changes.
  const findings = [...found.values()].filter(({ picked }) => picked.size > 1 || !/^(\d+|true|false)$/.test([...picked][0]));
  return { findings: findings.map(({ picked, ...f }) => f).sort((a, b) => b.hits - a.hits), questions: opened.size };
}
