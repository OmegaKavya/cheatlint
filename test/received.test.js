import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { findLeaks } from '../src/index.js';
import { ANSWERS, QUIZ, SAFE } from './quiz.js';

const dir = mkdtempSync(join(tmpdir(), 'cheatlint-'));
after(() => rmSync(dir, { recursive: true }));
const save = (name, text) => { const path = join(dir, name); writeFileSync(path, text); return path; };
const key = save('answers.json', JSON.stringify(ANSWERS));
const run = (args, input) => new Promise((ok) => {
  const child = execFile(process.execPath, [new URL('../src/cli.js', import.meta.url).pathname, ...args, '--answers', key], (e, stdout, stderr) => ok({ status: e ? e.code : 0, out: stdout + stderr }));
  child.stdin.end(input);
});

const LEAKY = QUIZ.map((q, i) => ({ ...SAFE[i], k: q.right }));
const html = (attr) => `<!doctype html><title>Quiz</title>${QUIZ.map((q) => `<h3${attr(q)}>${q.question}</h3><ul>${q.options.map((o) => `<li>${o}</li>`).join('')}</ul>`).join('')}`;
const har = (entries) => JSON.stringify({ log: { entries: entries.map(([mimeType, text, more]) => ({ request: { method: 'GET', url: 'https://quiz.example/api/quiz?id=4' }, response: { content: { mimeType, text } }, ...more })) } });
const live = (extra) => ({ _webSocketMessages: QUIZ.flatMap((q, i) => [{ type: 'send', data: `42["ready",${q.right}]` }, { type: 'receive', data: `42${JSON.stringify(['ask', { ...SAFE[i], ...extra(q) }])}` }]) });

const timed = (gap) => ({ _webSocketMessages: QUIZ.flatMap((q, i) => [[0, ['ask', SAFE[i]]], [gap, ['result', { correct: q.right }]]]
  .map(([after, m]) => ({ type: 'receive', time: 1.7e9 + i * 10 + after, data: `42${JSON.stringify(m)}` }))) });

test('saved replies, pages, scripts and recordings are checked without a browser', async () => {
  const cases = {
    'reply.json': [JSON.stringify(LEAKY), 1],
    'safe.json': [JSON.stringify({ data: SAFE }), 0],
    'page.html': [html((q) => ` data-a="${q.answer}"`), 1],
    'safe.html': [html(() => ''), 0],
    'bundle.js': [`const Q=${JSON.stringify(LEAKY)};start(Q)`, 1],
    'phone.har': [har([['image/png', 'xx'], ['application/json', JSON.stringify(LEAKY)]]), 1],
    'encoded.har': [har([['application/json', Buffer.from(JSON.stringify(LEAKY)).toString('base64')]]).replace('"mimeType"', '"encoding":"base64","mimeType"'), 1],
    'live.har': [har([['', '', live((q) => ({ k: q.right }))]]), 1],
    // The player's own messages are not something the server gave away.
    'live-safe.har': [har([['', '', live(() => ({}))]]), 0],
    'told-early.har': [har([['', '', timed(0.1)]]), 1],
    'told-later.har': [har([['', '', timed(5)]]), 0],
    'broken.har': ['{}', 2],
    'empty.txt': ['', 2],
  };
  await Promise.all(Object.entries(cases).map(async ([name, [text, status]]) => {
    const r = await run([save(name, text)]);
    assert.equal(r.status, status, `${name}\n${r.out}`);
  }));
  assert.equal((await run(['-'], JSON.stringify(LEAKY))).status, 1);
});

test('findLeaks works inside a project\'s own tests', () => {
  assert.deepEqual(findLeaks({ quiz: SAFE }, ANSWERS), []);
  assert.equal(findLeaks({ quiz: LEAKY }, ANSWERS)[0].field, 'quiz[*].k');
  assert.equal(findLeaks(html((q) => ` data-a="${q.answer}"`), ANSWERS)[0].level, 'leak');
  assert.throws(() => findLeaks({ error: 'not signed in' }, ANSWERS), /none of the questions/);
});
