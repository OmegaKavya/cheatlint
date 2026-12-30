import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { detect, expand, readAnswers, readText, scriptData } from '../src/index.js';
import { luck } from '../src/detect.js';
import { ANSWERS, QUIZ, SAFE } from './quiz.js';

const b64 = (v) => Buffer.from(String(v)).toString('base64');
const each = (f) => QUIZ.map((q, i) => ({ ...SAFE[i], ...f(q, i) }));
const js = (source) => scriptData(source);
const level = (...values) => {
  const { findings } = detect(values.map((value, i) => ({ where: `GET /part${'abc'[i]}`, value })), ANSWERS);
  return findings[0]?.level ?? 'none';
};

const LEAKS = {
  'position from 0': [each((q) => ({ correct: q.right }))],
  'position from 1 under a dull name': [each((q) => ({ z: q.right + 1 }))],
  'letter': [each((q) => ({ c: 'ABCD'[q.right] }))],
  'text of the answer': [each((q) => ({ solution: q.answer }))],
  'flag on the option': [each((q) => ({ options: q.options.map((text, i) => ({ text, isCorrect: i === q.right })) }))],
  'flag only on the right option': [each((q) => ({ options: q.options.map((text, i) => (i === q.right ? { text, k: 1 } : { text })) }))],
  'marks per option': [each((q) => ({ options: q.options.map((text, i) => ({ text, w: i === q.right ? 4 : -1 })) }))],
  'id of the right option': [each((q, n) => ({ options: q.options.map((text, i) => ({ text, oid: `o${n * 7 + i * 3}` })), r: `o${n * 7 + q.right * 3}` }))],
  'right option has the lowest id': [each((q, n) => ({ options: q.options.map((text, i) => ({ text, oid: n * 10 + ((i - q.right + 4) % 4) })) }))],
  'options by name': [each((q) => ({ options: Object.fromEntries(q.options.map((o, i) => ['pqrs'[i], o])), v: 'pqrs'[q.right] }))],
  'base64 position': [each((q) => ({ t: b64(q.right) }))],
  'base64 text': [each((q) => ({ t: b64(q.answer) }))],
  'reversed text': [each((q) => ({ t: [...q.answer].reverse().join('') }))],
  'hash of the text': [each((q) => ({ t: createHash('sha256').update(q.answer).digest('hex') }))],
  'hash of the position': [each((q) => ({ t: createHash('md5').update(String(q.right)).digest('hex') }))],
  'hash with a salt that is also on the page': [{ salt: 'x7Gq', items: each((q) => ({ t: createHash('sha256').update(`x7Gq:${q.answer}`).digest('hex') })) }],
  'hash with a salt and the question id': [{ salt: 'x7Gq', items: each((q, i) => ({ t: createHash('sha256').update(`x7Gq|${101 + i}|${q.right}`).digest('hex') })) }],
  'cookie encoded twice': [SAFE, expand({ resume: encodeURIComponent(`${b64(JSON.stringify({ v: 22, k: QUIZ.map((q) => q.right) }))}`) })],
  'position plus a fixed number': [each((q) => ({ t: q.right + 3 }))],
  'separate list, backwards and shifted': [SAFE, { p: QUIZ.map((q) => q.right + 3).reverse() }],
  'explanation names it': [each((q) => ({ note: `Because it is ${q.answer}, as the lesson showed.` }))],
  'mark in the option text': [each((q) => ({ options: q.options.map((o, i) => (i === q.right ? `${o} *` : o)) }))],
  'separate list in the same file': [{ questions: SAFE, k: QUIZ.map((q) => q.right) }],
  'separate list in another response': [SAFE, { data: QUIZ.map((q) => q.answer) }],
  'map by question id': [SAFE, Object.fromEntries(QUIZ.map((q, i) => [SAFE[i].id, 'abcd'[q.right]]))],
  'rows by question id, shuffled': [SAFE, QUIZ.map((q, i) => ({ qid: SAFE[i].id, a: q.right })).reverse()],
  'whole quiz as base64 JSON': [{ blob: readText(JSON.stringify(b64(JSON.stringify(each((q) => ({ correct: q.right })))))) }],
  'right option always first': [each((q) => ({ options: [q.answer, ...q.options.filter((o) => o !== q.answer)] }))],
  'one question at a time': [{ q: { ...SAFE[0], answer: QUIZ[0].answer } }],
  'parallel lists of options and key': [js(`const Q=${JSON.stringify(QUIZ.map((q) => q.question))},O=${JSON.stringify(QUIZ.map((q) => q.options))},K=[${QUIZ.map((q) => q.right)}]`)],
  'comparisons in the code': [SAFE, js(QUIZ.map((q, i) => `if(v[${i}]===${JSON.stringify(q.answer)})score++;`).join('') + 'if(e.key==="Enter")go()')],
  'switch in the code': [SAFE, js(`function f(n){switch(n){${QUIZ.map((q) => `case ${JSON.stringify(q.answer)}:return 1;`).join('')}}}`)],
  'minified flags in a script': [js(`var a=[${QUIZ.map((q) => `{q:${JSON.stringify(q.question)},o:[${q.options.map((o, i) => `{t:${JSON.stringify(o)},c:${i === q.right ? '!0' : '!1'}}`)}]}`)}]`)],
};

const NO_LEAKS = {
  'plain quiz': [SAFE],
  'tempting field names': [each((q, i) => ({ answerType: 'single', correctMarks: 4, answerCount: 4, hasSolution: true, rightAlign: i % 2 === 0, solutionId: 900 + i }))],
  'ids on options': [each((q, n) => ({ options: q.options.map((text, i) => ({ id: n * 4 + i, text, label: 'ABCD'[i], order: i + 1 })) }))],
  'hint that names every option': [each((q) => ({ hint: `Is it ${q.options.join(' or ')}?` }))],
  'salted hash, which proves nothing readable': [each((q) => ({ h: createHash('sha256').update(`s3cret${q.answer}`).digest('hex') }))],
  'unrelated lists of the same length': [{ questions: SAFE, colours: [3, 1, 2, 0, 3, 1], names: ['a', 'b', 'c', 'd', 'e', 'f'] }],
  'one question, one lucky number': [{ ...SAFE[0], level: 1, points: 1 }],
};

test('every way of giving the answers away is reported', () => {
  for (const [name, values] of Object.entries(LEAKS)) assert.equal(level(...values), 'leak', name);
});

test('a safe quiz is not accused', () => {
  for (const [name, values] of Object.entries(NO_LEAKS)) assert.notEqual(level(...values), 'leak', name);
});

test('random extra fields cause false alarms no more often than promised', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  let wrong = 0;
  const runs = 400;
  for (let r = 0; r < runs; r++) {
    const value = SAFE.map((q) => ({ ...q, ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, random(4)])) }));
    if (level(value) === 'leak') wrong++;
  }
  assert.ok(wrong / runs <= 0.02, `${wrong} of ${runs}`);
});

test('one wrong entry in the answers file does not hide a leak', () => {
  const ten = [...QUIZ, ...QUIZ.map((q) => ({ ...q, question: `Again: ${q.question.replace('?', ' now?')}` }))];
  const value = ten.map((q) => ({ question: q.question, options: q.options, c: q.right }));
  const answers = ten.map(({ question, options, answer }) => ({ question, options, answer }));
  answers[4] = { ...answers[4], answer: '7' };
  const [f] = detect([{ where: 'x', value }], answers).findings;
  assert.deepEqual([f.level, f.hits, f.seen], ['leak', 11, 12]);
});

test('questions that never appear are counted, not passed', () => {
  const r = detect([{ where: 'x', value: SAFE.slice(0, 2) }], ANSWERS);
  assert.deepEqual([r.shown, r.total, r.missing.length], [2, 6, 4]);
});

test('luck is the chance of at least that many hits', () => {
  assert.equal(luck([0.5, 0.5], 1), 0.75);
  assert.equal(luck([0.25, 0.25, 0.25], 3), 0.25 ** 3);
});

test('a faulty answers file is refused with the question number', () => {
  const bad = [[], [{ answer: 'x' }], [{ question: 'Q' }], [{ question: 'Q', options: ['a', 'b'], answer: 'c' }], [{ question: 'Q', options: ['a'], answer: 'a' }]];
  for (const list of bad) assert.throws(() => readAnswers(list), /answers/);
});

test('a key on the page that disagrees with the answers file is never a pass', () => {
  const wrong = QUIZ.map((q) => ({ question: q.question, options: q.options, answer: q.options[(q.right + 1) % q.options.length] }));
  const { findings } = detect([{ where: 'page', value: QUIZ.map((q) => ({ text: q.question, options: q.options, answer: q.answer ?? q.options[q.right] })) }], wrong);
  assert.equal(findings[0]?.level, 'mismatch');
});

test('typed answers with several accepted spellings are reported', () => {
  const words = ['modern', 'children', 'went', 'noun'];
  const answers = words.map((w, i) => ({ question: `Grammar question number ${i} is what?`, answer: w }));
  const page = (ok) => [{ where: 'page', value: answers.map((a, i) => ({ q: a.question, ok: ok(a.answer, i) })) }];
  assert.equal(detect(page((w, i) => (i > 1 ? [w, `a ${w}`] : [w])), answers).findings[0]?.level, 'leak');
  assert.equal(detect(page(() => [words[2], words[0], words[3], words[1]]), answers).findings.length, 0, 'a word bank is not a key');
});

test('options that are HTML tags or symbols keep their text', () => {
  const asked = [['Largest heading?', ['<head>', '<h1>', '<h6>'], 1], ['Comment sign?', ['#', '//', '--'], 0], ['Line break?', ['<p>', '<b>', '<br>'], 2]];
  const answers = asked.map(([question, options, right]) => ({ question, options, answer: options[right] }));
  const page = (extra) => [{ where: 'page', value: asked.map(([q, o, right]) => ({ q, o, ...extra(right) })) }];
  assert.equal(detect(page((right) => ({ correct: right })), answers).findings[0]?.level, 'leak');
  const safe = detect(page(() => ({})), answers);
  assert.deepEqual([safe.findings.length, safe.shown], [0, 3]);
  assert.equal(readAnswers([{ question: 'The <b>bold</b> one?<br>', options: ['<p>a</p>', 'b'], answer: 'a' }])[0].norm, 'the bold one?');
});

test('a state that starts the same for every question is not a key', () => {
  const answers = ['True', 'False', 'True', 'False'].map((answer, i) => ({ question: `Statement number ${i} holds.`, options: ['True', 'False'], answer }));
  assert.equal(detect([{ where: 'page', value: answers.map((a) => ({ text: a.question, answered: false })) }], answers).findings.length, 0);
});

test('live messages are read, one question at a time', () => {
  const one = (q, i) => JSON.stringify(['ask', { ...SAFE[i], c: q.right }]);
  for (const wrap of [(m) => `42${m}`, (m) => `42/room,${m}`, (m) => `4217${m}`, (m) => `data: ${m}\n\n`, (m) => `40\x1e42${m}`]) {
    const documents = QUIZ.map((q, i) => ({ where: 'WebSocket /live', value: readText(wrap(one(q, i))) }));
    assert.equal(detect(documents, ANSWERS).findings[0]?.level, 'leak', wrap('[]'));
  }
  assert.equal(readText('plain words\n12'), undefined);
});

test('a key that arrives apart from its question is matched by time', () => {
  const play = (more) => QUIZ.flatMap((q, i) => [{ where: 'WebSocket /live', value: readText(`42${JSON.stringify(['ask', SAFE[i]])}`) }, ...more(q, i)]);
  const state = (q, i) => [{ where: 'WebSocket /live', value: readText(`42${JSON.stringify(['joined', { room: 88, index: i, players: [{ name: 'Sam', points: 0 }], c: q.right }])}`) }];
  const tick = (q, i) => [{ where: 'WebSocket /live', value: readText(`42${JSON.stringify(['tick', { left: 9 - i, room: 88 }])}`) }];
  assert.equal(detect(play(state), ANSWERS).findings[0]?.level, 'leak');
  assert.equal(detect(play(tick), ANSWERS).findings.length, 0);
  assert.notEqual(detect(play(state).slice(0, 2), ANSWERS).findings[0]?.level, 'leak', 'one hit is not proof');
});

test('a live quiz may show the right answer once a question has closed', () => {
  // Each question opens 10 seconds after the one before; the key follows after `gap` milliseconds.
  const play = (gap, more = {}) => QUIZ.flatMap((q, i) => [[0, ['ask', SAFE[i]]], [gap, ['result', { correctIndex: q.right, votes: [0, 0, 0, 0] }]]]
    .map(([after, message]) => ({ where: 'WebSocket /live', value: [message], live: true, acted: 0, time: 1e6 + i * 10_000 + after, ...more })));
  const [shown, ...rest] = detect(play(6000), ANSWERS).findings;
  assert.deepEqual([shown.level, shown.after, rest.length], ['later', 6, 0]);
  assert.equal(detect(play(200), ANSWERS).findings[0].level, 'leak', 'sent while the question was open');
  assert.equal(detect(play(6000, { live: false }), ANSWERS).findings[0].level, 'leak', 'asked for by the page');
  // The page was reloaded a second before the key came back.
  const rejoin = play(6000).map((d) => (d.value[0][0] === 'result' ? { ...d, acted: d.time - 1000 } : d));
  assert.equal(detect(rejoin, ANSWERS).findings[0].level, 'leak', 'brought back by a reload');
  // A field that is sent with every question stays a leak when it is repeated at the end.
  const both = play(6000).map((d, i) => (i % 2 ? d : { ...d, value: [['ask', { ...d.value[0][1], correctIndex: QUIZ[i / 2].right }]] }));
  assert.equal(detect(both, ANSWERS).findings[0].level, 'leak');
});

test('a state asked for again and again is timed from the first reply that holds the key', () => {
  const play = (gap, reload = -1) => QUIZ.flatMap((q, i) => [0, gap, 8000].map((after) => {
    const time = 1e6 + i * 10_000 + after;
    return { where: 'GET /state', value: { ...SAFE[i], solution: after ? q.right : null }, live: true, acted: i === reload ? time - 500 : 0, time };
  }));
  const levels = (docs) => detect(docs, ANSWERS).findings.map((f) => f.level);
  assert.equal(levels(play(1000))[0], 'leak', 'one second after the question opened');
  assert.deepEqual(levels(play(6000)), ['later'], 'after the question closed');
  assert.ok(!levels(play(6000, 2)).includes('leak'), 'one reload just after a question closed');
});

test('a pattern that spells out a typed answer is a leak', () => {
  const typed = [['Capital of France?', 'Paris', '[Pp]aris'], ['Capital of Italy?', 'Rome', '(Rome|Roma)'], ['Capital of Spain?', 'Madrid', '\\s*madrid\\s*'], ['Capital of Japan?', 'Tokyo', 'T[o0]kyo']];
  const answers = typed.map(([question, answer]) => ({ question, answer }));
  const found = (rule) => detect([{ where: 'GET /form', value: typed.map(([question, , p]) => ({ question, pattern: rule(p) })) }], answers).findings;
  assert.equal(found((p) => p)[0]?.level, 'leak');
  for (const rule of ['.+', '[A-Za-z ]+', '\\w{4,6}', '([a-z]+)+$', '(']) assert.deepEqual(found(() => rule), [], rule);
});

test('the time of a question counts from when it was sent alone', () => {
  const live = (time, value) => ({ where: 'WebSocket /live', value: [value], live: true, acted: 0, time });
  const lobby = live(1000, ['quiz', SAFE]);
  const open = QUIZ.map((q, i) => live(20_000 * (i + 1), ['open', { ...SAFE[i], correct: q.right }]));
  assert.equal(detect([lobby, ...open], ANSWERS).findings[0]?.level, 'leak', 'all questions were loaded before');
  const asked = QUIZ.map((q, i) => live(20_000 * (i + 1), ['open', SAFE[i]]));
  const review = live(300_000, ['review', QUIZ.map((q) => ({ question: q.question, votes: [q.answer, ...q.options.filter((o) => o !== q.answer)] }))]);
  assert.notEqual(detect([...asked, review], ANSWERS).findings[0]?.level, 'leak', 'a review at the end may put the right one first');
});

test('a source is read again when it says more the second time', () => {
  const reply = (extra) => ({ where: 'GET /state', value: { questions: SAFE.map((q, i) => ({ ...q, ...extra(QUIZ[i]) })) } });
  assert.equal(detect([reply(() => ({})), reply((q) => ({ z: q.right }))], ANSWERS).findings[0]?.level, 'leak');
});

test('one address per question is one source', () => {
  const documents = QUIZ.map((q, i) => ({ where: `GET /question/${i + 1}?seen=${i * 7}`, value: { ...SAFE[i], z: q.right } }));
  const [first] = detect(documents, ANSWERS).findings;
  assert.deepEqual([first?.level, first?.seen], ['leak', QUIZ.length]);
});
