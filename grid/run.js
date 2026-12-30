// Puts what is in parts.js together in every way. Run it on its own for the full grid:
//   npm run grid          with 3 at a time
//   npm run grid -- 6     with 6 at a time
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detect } from '../src/index.js';
import * as P from './parts.js';

const make = (rows) => rows.map(([question, options, right], i) => ({ id: 311 + i * 7, question, options, right, answer: options[right], ids: options.map((_, j) => `o${(i * 37 + j * 11) % 97}x`) }));
const CHOICE = make([
  ['What is 15% of 200?', ['20', '30', '35', '45'], 1], ['Which planet is the largest?', ['Jupiter', 'Mars', 'Saturn', 'Earth'], 0],
  ['Who wrote "Hamlet"?', ['Dickens', 'Tagore', 'Austen', 'Shakespeare'], 3], ['What is the capital of Australia?', ['Sydney', 'Perth', 'Canberra', 'Hobart'], 2],
  ['How many sides does a hexagon have?', ['5', '6', '7', '8'], 1], ['Which gas do plants take in?', ['Oxygen', 'Nitrogen', 'Carbon dioxide', 'Helium'], 2],
  ['Which river runs through Cairo?', ['Nile', 'Amazon', 'Ganges', 'Danube'], 0], ['Which metal is liquid when warm?', ['Iron', 'Zinc', 'Lead', 'Mercury'], 3],
]);
const TRUE_FALSE = make([
  ['The sun is a star', 0], ['Water boils at 50 C', 1], ['Mumbai is the capital of India', 1], ['A spider has eight legs', 0], ['Gold is a metal', 0], ['The Moon makes its own light', 1],
  ['Sound needs a medium', 0], ['Zero is an odd number', 1], ['Bats are birds', 1], ['Iron rusts in damp air', 0], ['A triangle has four sides', 1], ['The heart pumps blood', 0],
].map(([question, right]) => [question, ['True', 'False'], right]));
const TYPED = CHOICE.map((q) => ({ ...q, options: [q.answer], ids: [`t${q.id}`], right: 0 }));
export const QUIZZES = { 'four options': CHOICE, 'true or false': TRUE_FALSE, typed: TYPED };
const OTHER = { 'four options': [2, 1, 0, 3, 3, 1, 2, 2], 'true or false': [1, 1, 0, 0, 1, 0, 0, 1, 0, 1, 1, 0] };

/** The same quiz with another key: its data is safe, as what it points at is not the answer. */
const twin = (qs, name) => qs.map((q, i) => ({ ...q, right: OTHER[name][i], answer: q.options[OTHER[name][i]] }));
const answersOf = (qs, name) => qs.map(({ question, options, answer }) => (name === 'typed' ? { question, answer } : { question, options, answer }));

/** Every combination as { name, quiz, build, fair }, in a fixed but mixed order. */
export function combinations() {
  const out = [];
  const add = (quiz, name, build, fair = false) => out.push({ quiz, name: [quiz, ...name].join(' | '), build, fair });
  const each = (o, f) => Object.entries(o).forEach(([k, v]) => f(k, v));
  const json = P.CARRIED['JSON reply'];
  const onOptions = (f) => (qs) => [{ questions: qs.map((q) => ({ id: q.id, question: q.question, options: q.options.map((text, i) => ({ text, ...f(q, i) })) })) }];
  const inTheList = (f) => (qs) => [{ questions: qs.map((q) => ({ id: q.id, question: q.question, ...f(q) })) }];

  each(P.CARRIED, (c, carry) => {
    each(P.ATTACHED, (a, attach) => each(P.WRITTEN, (w, key) => add('four options', [c, a, w], (qs) => carry(attach(qs, key)))));
    each(P.JOINED, (a, attach) => each(P.SHORT, (w, key) => add('four options', [c, a, w], (qs) => carry(attach(qs, key)))));
    each(P.ON_OPTIONS, (w, f) => add('four options', [c, 'on the options', w], (qs) => carry(onOptions(f)(qs))));
    each(P.IN_THE_LIST, (w, f) => add('four options', [c, 'in the list', w], (qs) => carry(inTheList(f)(qs))));
  });
  for (const quiz of ['four options', 'true or false']) {
    each(P.LAID_OUT, (a, lay) => each(P.WRITTEN, (w, key) => { if (P.fits(a, w)) add(quiz, [a, w], (qs) => lay(qs, key)); }));
    each(P.IN_TABLES, (w, f) => { if (quiz === 'four options' || !/spreadsheet/.test(w)) add(quiz, ['in tables', w], f); });
    each(P.FIELD_NAMES, (a, name) => each(P.NAMED_AFTER, (w, f) => {
      const own = (q) => Object.fromEntries(q.options.map((_, i) => [name(q, i), f(q, i)]));
      add(quiz, ['fields named after the options', a, w], (qs) => json([qs.map((q) => ({ id: q.id, question: q.question, options: q.options, ...own(q) }))]));
      if (quiz === 'true or false') add(quiz, ['fields named after options it never sends', a, w], (qs) => json([qs.map((q) => ({ id: q.id, question: q.question, ...own(q) }))]));
    }));
    each(P.SHOWN, (a, shown) => each(P.LEFT, (w, left) => add(quiz, [`page with ${a}`, w], (qs) => P.page(qs, shown, left))));
    each(P.TOO_EARLY, (a, send) => each(P.WRITTEN, (w, key) => add(quiz, [`live, ${a}`, w], (qs) => send(qs, key))));
    each(P.IN_TIME, (a, send) => each(P.WRITTEN, (w, key) => add(quiz, [`live, ${a}`, w], (qs) => send(qs, key), true)));
  }
  each(P.ATTACHED, (a, attach) => {
    each(P.WRITTEN, (w, key) => add('true or false', [a, w], (qs) => json(attach(qs, key))));
    add('true or false', [a, 'true or false'], (qs) => json(attach(qs, (q) => q.answer === 'True')));
    add('true or false', [a, '1 for true'], (qs) => json(attach(qs, (q) => +(q.answer === 'True'))));
    const bare = (qs, key) => JSON.parse(JSON.stringify(attach(qs, key)), (k, v) => (k === 'options' ? undefined : v));
    each(P.RULES, (w, key) => add('typed', [a, w], (qs) => json(bare(qs, key))));
    each(P.WRITTEN, (w, key) => { if (P.TYPED.test(w)) add('typed', [a, w], (qs) => json(bare(qs, key))); });
  });
  each(P.JOINED, (a, attach) => {
    each(P.SHORT, (w, key) => add('true or false', [a, w], (qs) => json(attach(qs, key))));
    add('true or false', [a, 'T or F'], (qs) => json(attach(qs, (q) => q.answer[0])));
  });
  each(P.ON_OPTIONS, (w, f) => add('true or false', ['on the options', w], (qs) => json(onOptions(f)(qs))));
  return out.map((c, i) => [(i * 7919) % out.length, c]).sort((a, b) => a[0] - b[0]).map(([, c]) => c);
}

/** What goes wrong with one combination, or undefined. */
export function wrong({ quiz, name, build, fair }) {
  const qs = QUIZZES[quiz];
  const level = (docs) => detect(docs, answersOf(qs, quiz)).findings[0]?.level;
  const found = level(build(qs));
  if (fair) return found === 'leak' || found === 'mismatch' ? `accused, though fair: ${name}` : undefined;
  if (found !== 'leak') return `missed: ${name}`;
  if (OTHER[quiz] && level(build(twin(qs, quiz))) === 'leak') return `accused with another key: ${name}`;
  return undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [part, parts] = process.argv.slice(2).map(Number);
  if (parts) {
    combinations().forEach((c, i) => { if (i % parts === part) { const w = wrong(c); if (w) console.log(w); } });
  } else {
    // Few by default, so that the computer stays cool and usable.
    const n = part > 0 ? part : 3;
    const total = combinations().length;
    let bad = 0;
    await Promise.all(Array.from({ length: n }, (_, i) => new Promise((ok) => {
      const child = spawn(process.execPath, [process.argv[1], i, n], { stdio: ['ignore', 'pipe', 'inherit'] });
      child.stdout.on('data', (d) => { bad += String(d).split('\n').length - 1; process.stdout.write(d); });
      child.on('close', (code) => { if (code) bad++; ok(); });
    })));
    console.log(`${total} combinations, ${bad} wrong`);
    process.exitCode = bad ? 1 : 0;
  }
}
