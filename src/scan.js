// A quick look without the answers: finds fields that are named like an answer key and point at
// one of the options beside them. It cannot tell a right key from a wrong one, nor find a key
// under a plain name, so finding nothing here is not a pass.
import { isBranch, isScalar, late, pattern, pointer, scalars, show, walk } from './detect.js';
import { norm } from './text.js';

const NAMED = /correct|answer|solution|(^|[^a-z])(key|ans|right)([^a-z]|$)|^is_?right|^right_?(option|choice|index)/i;
const OTHER = /incorrect|wrong|answered|(your|user|my|given|chosen|selected)_?answer|answers?_?(count|time|limit|type|id|by|at|url)$|count$|total|bonus|streak|score|points|marks?$/i;
// Too common elsewhere to trust a bare number: lists and menus number their entries with `key`.
const VAGUE = /^(key|right)$/i;
const YES = /^(true|1|yes|y)$/i;
// Options written as fields of their own: optionA, option_1, b, choice3.
const OPTION = /^(options?|choices?|opt|op|ans|answer)?[ _-]?([a-h]|[1-8])$/i;

const named = (key) => typeof key === 'string' && NAMED.test(key) && !OTHER.test(key);
const isText = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= 400;
const label = (item) => (isText(item) || typeof item === 'number' ? String(item) : isBranch(item) ? Object.values(item).find((v, i, all) => isText(v) && (/\s|^[^0-9a-f-]*$/i.test(v) || all.filter(isText).length === 1)) : undefined);

/** Every list of options inside a record: a list, a map, or fields such as optionA to optionD. */
function optionLists(record) {
  const lists = Object.entries(record).filter(([, v]) => isBranch(v)).map(([key, value]) => ({ key, value, keys: Object.keys(value) }));
  const loose = Object.keys(record).filter((k) => OPTION.test(k) && isText(record[k]));
  if (loose.length > 1) lists.push({ value: record, keys: loose });
  return lists.map((list) => ({ ...list, texts: list.keys.map((k) => label(list.value[k])) }))
    .filter(({ texts }) => texts.length > 1 && texts.length < 11 && !texts.includes(undefined) && new Set(texts.map(norm)).size === texts.length);
}

/** Whether a value picks one of these options, read in any of the ways the full check knows. */
function picks(value, { value: holder, keys, texts }) {
  const options = texts.map(norm);
  const items = keys.map((key, i) => ({ key, value: holder[key], option: options[i], correct: false }));
  return pointer({ options, rawOptions: texts, correct: 0 }, { items, isMap: !Array.isArray(holder) }, [])(value).size > 0;
}

/** @returns {{where: string, field: string, means: string, hits: number}[]} */
export function scan(documents) {
  const found = new Map();
  const asked = new Map();
  let questions = 0;
  for (const doc of documents) {
    for (const { path, value: record } of walk(doc.value)) {
      // The top of a script holds its loose variables, which have nothing to do with each other.
      if (!isBranch(record) || Array.isArray(record) || (!path.length && /script|\.[cm]?[jt]sx?(\?|$)/.test(doc.where))) continue;
      const lists = optionLists(record);
      if (!lists.length) continue;
      const text = Object.entries(record).find(([k, v]) => isText(v) && v.length > 7 && /\s/.test(v) && !named(k))?.[1];
      if (!text) continue;
      questions++;
      const q = { time: asked.get(norm(text)) ?? doc.time ?? Infinity };
      asked.set(norm(text), q.time);
      if (late(doc, q)) continue;
      const add = (at, means, picked) => {
        const id = `${doc.where} ${pattern(at)}`;
        if (!found.has(id)) found.set(id, { where: doc.where, field: show(at), means, hits: 0, picked: new Set() });
        const f = found.get(id);
        f.hits++;
        f.picked.add(picked);
      };
      for (const list of lists) {
        for (const key of Object.keys(record)) {
          if (!named(key) || key === list.key || list.keys.includes(key) && list.value === record) continue;
          if (/incorrect|wrong/i.test(list.key) && isText(record[key])) {
            add([...path, key], 'stands beside the list of wrong options', record[key]);
            continue;
          }
          const values = isScalar(record[key]) ? [{ value: record[key] }] : scalars(record[key]);
          if (values.length && values.length < list.keys.length && values.every(({ value }) => typeof value !== 'boolean' && !(VAGUE.test(key) && /^\d*$/.test(value)) && picks(value, list))) add([...path, key], 'points at one of the options', values.map(({ value }) => value).join());
        }
        const items = list.keys.map((k) => list.value[k]);
        if (list.value === record || !items.every(isBranch)) continue;
        for (const key of new Set(items.flatMap(Object.keys).filter(named))) {
          const marked = items.filter((x) => YES.test(x[key])).length;
          if (marked && marked < items.length) add([...path, list.key, 0, key], 'marks some options and not others', key);
        }
      }
    }
  }
  // A number that never changes is a setting, such as points for a right answer. A key changes.
  const findings = [...found.values()].filter(({ picked }) => picked.size > 1 || !/^\d+$/.test([...picked][0]));
  return { findings: findings.map(({ picked, ...f }) => f).sort((a, b) => b.hits - a.hits), questions };
}
