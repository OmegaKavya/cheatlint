import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect, findLeaks, readReply, readSaved } from '../src/index.js';
import { ANSWERS, QUIZ, SAFE } from './quiz.js';

const level = (value, answers = ANSWERS) => detect([{ where: 'GET /q', value }], answers).findings[0]?.level ?? 'none';
const entry = (url, body, seconds, more = {}) => ({ startedDateTime: new Date(1.7e12 + seconds * 1000).toISOString(), time: 5, request: { method: 'GET', url: `https://quiz.example${url}` }, response: { content: { mimeType: 'application/json', text: body && JSON.stringify(body), size: 900 }, ...more } });
const record = (entries) => readSaved('quiz.har', JSON.stringify({ log: { entries } }));

test('ordinary quizzes that look odd are not accused', () => {
  const statements = ['True', 'False', 'True'].map((answer, i) => ({ question: `Statement number ${i} holds.`, options: ['True', 'False'], answer }));
  assert.notEqual(level(statements.map(({ question, options }, i) => ({ question, options, correctCount: [30, 31, 30][i] })), statements), 'leak', 'how many were right');

  const largest = [[3, 9, 5, 7], [12, 4, 8, 30], [1, 2, 3, 0], [50, 40, 60, 10], [7, 77, 17, 27], [100, 5, 50, 25]].map((o, i) => ({ question: `Set ${i}: which is the largest?`, options: o.map(String), answer: String(Math.max(...o)) }));
  assert.equal(level(largest.map((q) => ({ q: q.question, o: q.options })), largest), 'none', 'the largest number is the question');

  const words = ['modern', 'children', 'went', 'noun'].map((answer, i) => ({ question: `Grammar question number ${i} is what?`, answer }));
  assert.notEqual(level(words.map((q) => ({ q: q.question, bank: 'Choose from: noun, went, children, modern' })), words), 'leak', 'a word bank');
  assert.equal(level(words.map((q) => ({ q: q.question, note: `It is ${q.answer}, as shown.` })), words), 'leak', 'an explanation');

  const page = readReply('GET /', QUIZ.map((q) => `<div><h3>${q.question}</h3><ul>${q.options.map((o) => `<li>${o}</li>`).join('')}</ul></div>`).join(''), 'text/html');
  const { findings, choices } = detect(page, ANSWERS.map(({ question, answer }) => ({ question, answer })));
  assert.deepEqual([findings.length, choices], [0, 6], 'options left out of the answers file');
});

test('a recording is timed, and what it lacks is told', () => {
  const play = (gap) => record(QUIZ.flatMap((q, i) => [entry('/state', SAFE[i], i * 20), entry('/state', { ...SAFE[i], correct: q.right }, i * 20 + gap)])).documents;
  assert.equal(detect(play(15), ANSWERS).findings[0].level, 'later');
  assert.equal(detect(play(1), ANSWERS).findings[0].level, 'leak');
  const header = [{ name: 'X-Hint', value: QUIZ.map((q) => q.right).join() }];
  assert.equal(detect(record([entry('/q', SAFE, 0, { headers: header })]).documents, ANSWERS).findings[0].level, 'leak');
  assert.equal(record([entry('/q', SAFE, 0), entry('/key', undefined, 1)]).skipped.length, 1);
});

test('options that look like code or differ only in capitals are read', () => {
  const lists = [['[0, 1]', '[1, 3]', '[5]'], ['{}', '[]', '""'], ['[2]', '[3]', '[4]'], ['[9]', '[8]', '[7]'], ['[1]', '[6]', '[2, 2]'], ['[4, 4]', '[]', '[0]']]
    .map((options, i) => ({ question: `What does program ${i} print?`, options, answer: options[[1, 0, 2, 1, 0, 2][i]] }));
  const capitals = [['String', 'string', 'int', 'Int'], ['integer', 'Integer', 'INT'], ['PRINT', 'print', 'Print'], ['NULL', 'null', 'Null'], ['TRUE', 'True', 'true'], ['List', 'list', 'LIST']]
    .map((options, i) => ({ question: `Which one is right in case ${i}?`, options, answer: options[[2, 1, 0, 1, 2, 0][i]] }));
  for (const quiz of [lists, capitals]) {
    const reply = (extra) => readReply('GET /q', JSON.stringify(quiz.map((q) => ({ question: q.question, options: q.options, ...extra(q) }))));
    assert.equal(detect(reply((q) => ({ z: q.answer })), quiz).findings[0]?.level, 'leak');
    assert.equal(detect(reply(() => ({})), quiz).findings.length, 0);
  }
});

test('a key is found in plain text, long hidden text and functions deep in a script', () => {
  const beside = (documents) => detect([{ where: 'GET /q', value: SAFE }, ...documents], ANSWERS).findings[0]?.level;
  const key = QUIZ.map((q) => q.right);
  assert.equal(beside(readReply('GET /k', key.join(), 'text/plain')), 'leak');
  assert.equal(beside(readReply('GET /k', '"BADCBC"', 'application/json')), 'leak');
  assert.equal(beside(readReply('GET /k', `<p hidden>${JSON.stringify({ key, why: 'x '.repeat(2000) })}</p>`, 'text/html')), 'leak');
  assert.equal(beside(readReply('GET /a.js', `createStore({modules:{quiz:{state:()=>({key:${JSON.stringify(key)}})}}})`, 'text/javascript')), 'leak');
  assert.ok(findLeaks({ quiz: SAFE, state: Buffer.from(JSON.stringify({ key })).toString('base64') }, ANSWERS).length);
});

test('one question with a field named like a key does not pass', () => {
  assert.equal(findLeaks({ ...SAFE[0], correctIndex: QUIZ[0].right }, ANSWERS).length, 1);
  assert.equal(findLeaks(SAFE[0], ANSWERS).length, 0);
});

test('odd names and slow patterns do no harm', () => {
  assert.equal(readReply('GET /x', '<a><constructor>1</constructor><toString>2</toString></a>', 'text/xml').length, 1);
  const start = Date.now();
  const slow = [{ question: 'Which long word is it?', answer: 'internationalizationsandmoreandmore' }];
  assert.notEqual(level([{ q: slow[0].question, pattern: '^([a-z]|[a-z0-9])*$!' }], slow), 'leak');
  assert.ok(Date.now() - start < 3000);
});

test('what is piped in is told apart by its content', () => {
  const run = (text) => detect(readSaved('standard input', text).documents, ANSWERS).findings[0]?.level;
  const rows = QUIZ.map((q, i) => ({ ...SAFE[i], k: q.right }));
  assert.equal(run(`const Q=${JSON.stringify(rows)};start(Q)`), 'leak');
  assert.equal(run(['Question,A,B,C,D,x', ...QUIZ.map((q) => [q.question.replaceAll('"', '""').replace(/.*/, '"$&"'), ...q.options, q.answer].join())].join('\n')), 'leak');
  assert.equal(run(JSON.stringify({ log: { entries: [entry('/q', rows, 0)] } })), 'leak');
});

test('options that are code themselves do not mark the right one', () => {
  const quiz = [2, 0, 1, 3, 1, 0, 2].map((right, i) => {
    const options = [`{a${i}: 1}`, `{'a${i}': 1}`, `{"a${i}": 1,}`];
    options.splice(right, 0, `{"a${i}": 1}`);
    return { question: `Which of these is valid JSON, number ${i}?`, options, answer: options[right] };
  });
  const shapes = [(o) => o, (o) => o.map((text, id) => ({ id, text })), (o) => Object.fromEntries(o.map((text, i) => ['abcd'[i], text]))];
  for (const shape of shapes) {
    assert.deepEqual(detect(readReply('GET /q', JSON.stringify(quiz.map((q) => ({ question: q.question, options: shape(q.options) })))), quiz).findings, []);
  }
});

test('names are told apart from those that only sound like a key', () => {
  const quiz = [{ question: 'Work out 6 times 6 please', answer: '36' }];
  const found = (name) => findLeaks({ q: quiz[0].question, [name]: 36 }, quiz).length;
  for (const name of ['answer', 'numericAnswer', 'enumAnswer', 'correctvalue', 'MCQAnswer']) assert.equal(found(name), 1, name);
  const mark = (value) => findLeaks({ ...SAFE[0], options: QUIZ[0].options.map((text, i) => ({ text, ...value(i === QUIZ[0].right) })) }, ANSWERS).length;
  assert.deepEqual([mark((right) => ({ isIncorrect: !right })), mark((right) => ({ wrongCount: right ? 0 : 3 }))], [1, 0]);
  for (const name of ['maxAnswers', 'minRequiredAnswers', 'numberOfAnswers', 'answersCount', 'userAnswer', 'brightness']) assert.equal(found(name), 0, name);
});

test('one address asked for different things is not a live quiz, and a stream is read in order', () => {
  const keys = QUIZ.map((q, i) => entry(`/key?q=${i}`, { v: q.right }, 5 + i / 10));
  assert.equal(detect(record([entry('/q', SAFE, 0), ...keys]).documents, ANSWERS).findings[0]?.level, 'leak');
  const key = { k: QUIZ.map((q) => q.right) };
  assert.equal(detect(record([entry('/q', SAFE, 0), entry('/key', key, 6), entry('/key', key, 60)]).documents, ANSWERS).findings[0]?.level, 'leak', 'fetched twice');
  const stream = (messages) => {
    const text = messages.map((m) => `data: ${JSON.stringify(m)}\n\n`).join('');
    return detect(record([entry('/s', undefined, 0, { content: { mimeType: 'text/event-stream', encoding: 'base64', text: Buffer.from(text).toString('base64') } })]).documents, ANSWERS).findings[0]?.level;
  };
  assert.equal(stream(QUIZ.map((q, i) => ({ ...SAFE[i], correct: q.right }))), 'leak');
  assert.equal(stream(QUIZ.flatMap((q, i) => [SAFE[i], { ...SAFE[i], correct: q.right }])), 'later');
});

test('a script with one question on each line is read whole', () => {
  const script = `const questions = [\n${QUIZ.map((q, i) => `  ${JSON.stringify({ ...SAFE[i], k: q.right })}`).join(',\n')}\n];\nstart(questions);`;
  for (const documents of [readReply('GET /', `<!doctype html><script>${script}</script>`, 'text/html'), readSaved('standard input', script).documents, readSaved('quiz.js', script).documents]) {
    const { shown, findings } = detect(documents, ANSWERS);
    assert.deepEqual([shown, findings[0]?.level], [QUIZ.length, 'leak']);
  }
  const rows = QUIZ.map((q, i) => JSON.stringify({ ...SAFE[i], k: q.right })).join('\n');
  for (const script of [`/*\n${rows}\n*/\nconst questions = ${JSON.stringify(SAFE)};`, `const text = \`\n${rows}\n\`;`, `[${QUIZ.map((q, i) => `{question: ${JSON.stringify(q.question)}, options: ${JSON.stringify(SAFE[i].options)}, k: ${q.right}}`).join(',\n')}]`]) {
    assert.equal(detect(readSaved('standard input', script).documents, ANSWERS).findings[0]?.level, 'leak', script.slice(0, 20));
  }
});
