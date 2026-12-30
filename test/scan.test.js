import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scan } from '../src/scan.js';
import { QUIZ } from './quiz.js';

const L = 'ABCDEFGH';
const quiz = (f) => [{ where: 'GET /quiz', value: { items: QUIZ.map((q, i) => ({ id: 40 + i, question: q.question, options: q.options, ...f(q, i) })) } }];
const fields = (documents) => scan(documents).findings.map((f) => f.field);

test('a key with a telling name is found without the answers', () => {
  const cases = {
    'position': [(q) => ({ correct: q.right }), 'items[*].correct'],
    'list of positions': [(q) => ({ solutions: [q.right] }), 'items[*].solutions'],
    'letter under a vague name': [(q) => ({ key: L[q.right] }), 'items[*].key'],
    'text': [(q) => ({ correctAnswer: q.answer }), 'items[*].correctAnswer'],
    'flag on the options': [(q) => ({ options: q.options.map((text) => ({ text, isCorrect: text === q.answer })) }), 'items[*].options[*].isCorrect'],
    'options as fields': [(q) => ({ options: undefined, ...Object.fromEntries(q.options.map((o, i) => [`option${L[i]}`, o])), answer: L[q.right] }), 'items[*].answer'],
    'id of the right option': [(q, i) => ({ options: q.options.map((text, k) => ({ id: `o${i}${k}`, text })), correct_answer_id: `o${i}${q.right}` }), 'items[*].correct_answer_id'],
    'true or false': [(q, i) => ({ options: ['True', 'False'], correct: i % 2 === 0 }), 'items[*].correct'],
    'after another text': [(q) => ({ category: 'World capitals', options: undefined, choices: q.options, correct: q.right }), 'items[*].correct'],
    'beside the wrong ones': [(q) => ({ options: undefined, correct_answer: q.answer, incorrect_answers: q.options.filter((o) => o !== q.answer) }), 'items[*].correct_answer'],
  };
  for (const [name, [f, field]] of Object.entries(cases)) assert.deepEqual(fields(quiz(f)), [field], name);
});

test('long lists do not slow it down', () => {
  const ids = () => Array.from({ length: 40_000 }, (_, i) => `id-${i}`);
  const start = Date.now();
  scan([{ where: 'GET /seen', value: { seen: [ids(), ids()] } }]);
  assert.ok(Date.now() - start < 3000);
});

test('what only sounds like a key is not reported', () => {
  const cases = {
    'nothing': () => ({}),
    'empty, for the player to fill in': () => ({ answer: '', correct: null }),
    'points for a right answer': (q) => ({ correctBonus: q.right, correct: 1 }),
    'the player\'s own answer': (q) => ({ yourAnswer: q.answer, answered: 1 }),
    'the answer to the question before': (q, i) => ({ lastAnswer: i ? QUIZ[i - 1].answer : null, previous_answer: i ? QUIZ[i - 1].right : null }),
    'how many to pick': (q, i) => ({ answersRequired: 1 + (i % 2) }),
    'whether it was answered right': (q, i) => ({ correct: i % 2 === 0 }),
    'numbered entries': (q, i) => ({ key: i % 4 }),
    'wrong options only': (q) => ({ incorrect_answers: q.options.slice(0, 2) }),
  };
  for (const [name, f] of Object.entries(cases)) assert.deepEqual(fields(quiz(f)), [], name);
  const [doc] = quiz((q) => ({ correct: q.right }));
  const closed = [{ ...quiz(() => ({}))[0], live: true, time: 1000, acted: 0 }, { ...doc, live: true, time: 9000, acted: 0 }];
  assert.deepEqual(fields(closed), [], 'shown after the question closed');
});
