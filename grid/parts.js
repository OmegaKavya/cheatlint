// The leaks cheatlint promises to catch, as parts that can be put together in every way:
// how the key is written, how it is attached to the questions, and what carries it.
import { createHash, createHmac } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { expand } from '../src/parse.js';
import { readReply } from '../src/received.js';

const hex = (v) => Buffer.from(String(v)).toString('hex');
const said = (q) => `Because it is ${q.answer}, as the lesson showed.`;
const b64 = (v) => Buffer.from(String(v)).toString('base64');
const back = (s) => [...String(s)].reverse().join('');
const hash = (kind, v, as = 'hex') => createHash(kind).update(String(v)).digest(as);
const rot13 = (s) => s.replace(/[a-z]/gi, (c) => String.fromCharCode((c.charCodeAt(0) & 96) + 1 + ((c.charCodeAt(0) & 31) + 12) % 26));
const fnv = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 0x01000193), 0x811c9dc5);
export const SALT = 'x7Gq9';

// Each takes a question { id, options, ids, right, answer } and returns the value of one field.
// SHORT ones can also be joined to one text for the whole quiz.
export const SHORT = {
  'position from 0': (q) => q.right,
  'position from 1': (q) => q.right + 1,
  'position plus a fixed number': (q) => q.right + 5,
  'position as text': (q) => String(q.right),
  'letter': (q) => 'ABCD'[q.right],
  'small letter': (q) => 'abcd'[q.right],
};
export const WRITTEN = {
  ...SHORT,
  'text': (q) => q.answer,
  'text in capitals with markup': (q) => `<b>${q.answer.toUpperCase()}</b>`,
  'id of the option': (q) => q.ids[q.right],
  'letter with a bracket': (q) => `${'abcd'[q.right]})`,
  'label with a letter': (q) => `Option ${'ABCD'[q.right]}`,
  'label with a number': (q) => `option_${q.right + 1}`,
  'list with one position': (q) => [q.right],
  'list with one text': (q) => [q.answer],
  'yes or no for each option': (q) => q.options.map((_, i) => i === q.right),
  '1 or 0 for each option': (q) => q.options.map((_, i) => (i === q.right ? 1 : 0)),
  '1 or 0 for each option, as text': (q) => q.options.map((_, i) => (i === q.right ? 1 : 0)).join(''),
  'bit mask': (q) => 1 << q.right,
  'every wrong option': (q) => q.options.filter((_, i) => i !== q.right),
  'every wrong position': (q) => q.options.map((_, i) => i).filter((i) => i !== q.right),
  'sentence with the text': said,
  'sentence with the letter': (q) => `The correct answer is ${'ABCD'[q.right]}, as the lesson showed.`,
  'base64 text': (q) => b64(q.answer),
  'base64 position': (q) => b64(q.right),
  'base64 letter': (q) => b64('ABCD'[q.right]),
  'base64 id': (q) => b64(q.ids[q.right]),
  'base64 twice': (q) => b64(b64(q.answer)),
  'base64 backwards': (q) => back(b64(q.answer)),
  'text backwards': (q) => back(q.answer),
  'text backwards in base64': (q) => b64(back(q.answer)),
  'ROT13 of the base64 text': (q) => rot13(b64(q.answer)),
  'base64 of the ROT13 text': (q) => b64(rot13(q.answer)),
  'hex text backwards': (q) => back(hex(q.answer)),
  'hex text in base64': (q) => b64(hex(q.answer)),
  'hex letter': (q) => hex('ABCD'[q.right]),
  'sentence with the text in base64': (q) => b64(said(q)),
  'sentence with the text in ROT13': (q) => rot13(said(q)),
  'sentence with the text backwards': (q) => back(said(q)),
  'sentence with the letter in base64': (q) => b64(`The correct answer is ${'ABCD'[q.right]}, as the lesson showed.`),
  'hex text': (q) => Buffer.from(q.answer).toString('hex'),
  'ROT13 text': (q) => rot13(q.answer),
  'URL-encoded text': (q) => encodeURIComponent(q.answer).replace(/^./, (c) => `%${c.charCodeAt(0).toString(16)}`),
  'character codes joined with dots': (q) => [...q.answer].map((c) => c.charCodeAt(0)).join('.'),
  'position plus a fixed number in base64': (q) => b64(q.right + 5),
  'position after a word': (q) => `slot:${q.right}`,
  'position plus a fixed number after a word': (q) => `tile_${q.right + 3}`,
  'SHA-1 with a prefix': (q) => `W-${hash('sha1', q.answer)}`,
  'SHA-256 in base64 with a prefix': (q) => `sha256-${hash('sha256', q.answer, 'base64')}`,
  'CRC-32 with a prefix': (q) => `v-${crc32(q.answer).toString(16).padStart(8, '0')}`,
  'FNV-1a with the question id and a slash': (q) => fnv(`${q.id}/${q.answer}`) >>> 0,
  'MD5 with a salt and a space': (q) => hash('md5', `${q.answer} ${SALT}`),
  'character codes': (q) => [...q.answer].map((c) => c.charCodeAt(0)),
  'MD5 of the text': (q) => hash('md5', q.answer),
  'SHA-1 of the text': (q) => hash('sha1', q.answer),
  'SHA-256 of the text': (q) => hash('sha256', q.answer),
  'SHA-512 of the text': (q) => hash('sha512', q.answer),
  'SHA-256 in base64': (q) => hash('sha256', q.answer, 'base64'),
  'SHA-256 of the small letters': (q) => hash('sha256', q.answer.toLowerCase()),
  'SHA-256 of the position': (q) => hash('sha256', q.right),
  'SHA-256 of the letter': (q) => hash('sha256', 'ABCD'[q.right]),
  'SHA-256 of the id': (q) => hash('sha256', q.ids[q.right]),
  'SHA-256 with a salt': (q) => hash('sha256', `${SALT}:${q.answer}`),
  'SHA-256 with the question id': (q) => hash('sha256', `${q.id}|${q.answer}`),
  'SHA-256 with a salt and the question id': (q) => hash('sha256', `${SALT}|${q.id}|${q.right}`),
  'FNV-1a of the text': (q) => (fnv(q.answer) >>> 0).toString(16).padStart(8, '0'),
  'CRC-32 of the text': (q) => crc32(q.answer),
  'hashCode of the text': (q) => [...q.answer].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 0),
  'HMAC with a key on the page': (q) => createHmac('sha256', SALT).update(q.answer).digest('hex'),
};

// What a typed answer, which has no options to point at, can be written as.
export const TYPED = /^(text(?! and)|list with one text|sentence with the text|base64 (text|twice|backwards)|hex text|ROT13|URL|character|MD5|SHA-(1|256|512) (of the (text|small)|in base64|with a prefix|with (a salt|the question id)$)|FNV|CRC|hashCode|HMAC)/;

const rule = (q) => `^\\s*(?:${q.answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*$`;
export const RULES = {
  'pattern': rule,
  'pattern between slashes': (q) => `/${rule(q)}/i`,
  'pattern in base64': (q) => b64(rule(q)),
};

// Each returns the extra fields of option i.
export const ON_OPTIONS = {
  'true on the right one': (q, i) => ({ k: i === q.right }),
  '1 on the right one': (q, i) => ({ k: i === q.right ? 1 : 0 }),
  'yes on the right one': (q, i) => ({ k: i === q.right ? 'yes' : 'no' }),
  'word on the right one': (q, i) => ({ k: i === q.right ? 'correct' : 'wrong' }),
  'field only on the right one': (q, i) => (i === q.right ? { k: 1 } : {}),
  'field only on the wrong ones': (q, i) => (i === q.right ? {} : { k: 1 }),
  'marks': (q, i) => ({ k: i === q.right ? 4 : -1 }),
  'share of the marks': (q, i) => ({ k: i === q.right ? 100 : [0, 25, 50, 10][i] }),
  'class name': (q, i) => ({ k: i === q.right ? 'choice ok' : 'choice' }),
  'comment only on the right one': (q, i) => ({ k: i === q.right ? 'Well done!' : `Not this one, look at part ${i + 1} again.` }),
  'lowest number': (q, i) => ({ k: q.id * 10 + (i === q.right ? 0 : 1 + ((i * 7 + q.id) % 5) + i) }),
  'highest number': (q, i) => ({ k: q.id * 10 + (i === q.right ? 99 : i * 3) }),
};
const place = (n) => (q) => { const rest = q.options.filter((_, i) => i !== q.right); rest.splice(n, 0, q.answer); return rest; };
// Each changes the options themselves.
export const IN_THE_LIST = {
  'right one always first': (q) => ({ options: place(0)(q) }),
  'right one always third': (q) => ({ options: place(2)(q) }),
  'second list with the right one first': (q) => ({ options: q.options, all: place(0)(q) }),
  'star after the text': (q) => ({ options: q.options.map((o, i) => (i === q.right ? `${o} *` : o)) }),
  'space after the text': (q) => ({ options: q.options.map((o, i) => (i === q.right ? `${o} ` : o)) }),
};

const plain = (q) => ({ id: q.id, question: q.question, options: q.options.map((text, i) => ({ id: q.ids[i], text })) });
const mix = (list) => list.map((_, i) => list[(i * 5 + 3) % list.length]);
const top = (questions, more) => ({ salt: SALT, questions, ...more });
// Each takes the questions and the value of the key for one, and returns a list of replies.
export const ATTACHED = {
  'in the question': (qs, key) => [top(qs.map((q) => ({ ...plain(q), z: key(q) })))],
  'in a part of the question': (qs, key) => [top(qs.map((q) => ({ ...plain(q), more: { z: key(q), level: 2 } })))],
  'list beside the questions': (qs, key) => [top(qs.map(plain), { z: qs.map(key) })],
  'list in another reply': (qs, key) => [top(qs.map(plain)), { z: qs.map(key) }],
  'list in reverse': (qs, key) => [top(qs.map(plain), { z: qs.map(key).reverse() })],
  'by question id': (qs, key) => [top(qs.map(plain)), Object.fromEntries(qs.map((q) => [q.id, key(q)]))],
  'by question number': (qs, key) => [top(qs.map(plain)), Object.fromEntries(qs.map((q, i) => [`q${i + 1}`, key(q)]))],
  'by question text': (qs, key) => [top(qs.map(plain)), Object.fromEntries(qs.map((q) => [q.question, key(q)]))],
  'rows with the question id, mixed': (qs, key) => [top(qs.map(plain)), mix(qs.map((q) => ({ of: q.id, z: key(q) })))],
  'rows with the question id in a part of their own': (qs, key) => [top(qs.map(plain)), mix(qs.map((q) => ({ about: { question: q.id }, z: key(q) })))],
  'one reply for each question': (qs, key) => qs.map((q) => ({ salt: SALT, ...plain(q), z: key(q) })),
  'one reply for each question, one for each key': (qs, key) => qs.flatMap((q) => [{ salt: SALT, ...plain(q) }, { z: key(q) }]),
  'all questions, then one reply for each key': (qs, key) => [top(qs.map(plain)), ...qs.map((q) => ({ z: key(q) }))],
};
export const JOINED = {
  'one text for all': (qs, key) => [top(qs.map(plain), { z: qs.map(key).join('') })],
  'one text with commas': (qs, key) => [top(qs.map(plain), { z: qs.map(key).join(',') })],
  'one text backwards': (qs, key) => [top(qs.map(plain), { z: qs.map(key).reverse().join('') })],
  'one text in base64': (qs, key) => [top(qs.map(plain), { z: b64(qs.map(key).join('')) })],
  'one text in hex, backwards': (qs, key) => [top(qs.map(plain), { z: hex(qs.map(key).reverse().join('')) })],
  'one text with commas in base64': (qs, key) => [top(qs.map(plain)), { z: b64(qs.map(key).join(',')) }],
  'one text with dashes': (qs, key) => [top(qs.map(plain), { z: qs.map(key).join('-') })],
  'one text with dots, backwards': (qs, key) => [top(qs.map(plain), { z: qs.map(key).reverse().join('.') })],
  'one text with numbers': (qs, key) => [top(qs.map(plain), { z: qs.map((q, i) => `${i + 1}-${key(q)}`).join(' ') })],
};

const code = (v) => JSON.stringify(v).replace(/"([a-z]\w*)":/gi, '$1:').replaceAll('true', '!0').replaceAll('false', '!1');
const name = (path, i, n) => (n > 2 ? `GET ${path}/${path === '/api' ? ['quiz', 'key'][+(i % 2)] : 'part'}/${i}` : `GET ${path}/${i}`);
const reply = (path, type, write) => (values) => values.flatMap((v, i) => readReply(name(path, i, 0), write(v), type));
const html = (body) => `<!doctype html><html><body><h1>Quiz</h1>${body}</body></html>`;
const attr = (s) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const xml = (v) => (Array.isArray(v) ? v.map((x) => `<item>${xml(x)}</item>`).join('')
  : v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `<${/^[a-z]/i.test(k) ? k.replace(/\W+/g, '_') : `n${k.replace(/\W+/g, '_')}`}>${xml(x)}</${/^[a-z]/i.test(k) ? k.replace(/\W+/g, '_') : `n${k.replace(/\W+/g, '_')}`}>`).join('')
    : String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;'));
export const CARRIED = {
  'JSON reply': reply('/api', 'application/json', JSON.stringify),
  'JSON with a guard in front': reply('/api', 'application/json', (v) => `)]}',\n${JSON.stringify(v)}`),
  'JSON in a function call': reply('/api', 'text/javascript', (v) => `callback(${JSON.stringify(v)});`),
  'JSON in base64': reply('/api', 'application/json', (v) => JSON.stringify({ d: b64(JSON.stringify(v)) })),
  'JSON one value a line': (values) => readReply('GET /api', values.map((v) => JSON.stringify(v)).join('\n'), 'application/x-ndjson'),
  'script': reply('/app.js', 'text/javascript', (v) => `(()=>{"use strict";const e=${code(v)};window.go=()=>e})();`),
  'script module': reply('/app.js', 'text/javascript', (v) => `import{a}from"./b.js";export default ${code(v)};`),
  'script with JSON as text': reply('/app.js', 'text/javascript', (v) => `const e=JSON.parse(${JSON.stringify(JSON.stringify(v))});`),
  'script in the page': (values) => readReply('GET /', html(values.map((v) => `<script>window.S${values.indexOf(v)}=${JSON.stringify(v)}</script>`).join('')), 'text/html'),
  'data in the page': (values) => readReply('GET /', html(values.map((v) => `<script type="application/json">${JSON.stringify(v)}</script>`).join('')), 'text/html'),
  'streamed page data': (values) => readReply('GET /', html(values.map((v, i) => `<script>self.__next_f.push([1,${JSON.stringify(`${i + 3}:["$","main",null,${JSON.stringify(v)}]\n`)}])</script>`).join('')), 'text/html'),
  'attribute': (values) => readReply('GET /', html(values.map((v) => `<div data-props="${attr(JSON.stringify(v))}"></div>`).join('')), 'text/html'),
  'hidden field': (values) => readReply('GET /', html(values.map((v) => `<input type="hidden" value="${attr(JSON.stringify(v))}">`).join('')), 'text/html'),
  'comment in the page': (values) => readReply('GET /', html(values.map((v) => `<!-- ${JSON.stringify(v)} -->`).join('')), 'text/html'),
  'cookie': (values) => [{ where: 'cookies', value: expand(Object.fromEntries(values.map((v, i) => [`s${i}`, `${Buffer.from(JSON.stringify(v)).toString('base64url')}.sig`]))) }],
  'storage': (values) => [{ where: 'localStorage', value: expand(Object.fromEntries(values.map((v, i) => [`s${i}`, JSON.stringify(v)]))) }],
  'XML': reply('/api', 'application/xml', (v) => `<?xml version="1.0"?><data>${xml(v)}</data>`),
  'Socket.IO messages': (values) => values.flatMap((v) => readReply('WebSocket /socket.io/', `42${JSON.stringify(['data', v])}`, 'text')),
};

// Other ways to lay out the questions and options. Each takes the questions and the key for one.
const csv = (rows) => rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${String(v).replaceAll('"', '""')}"` : v)).join(',')).join('\n');
const json = (...values) => values.flatMap((v, i) => readReply(`GET /api/part${i}`, JSON.stringify(v), 'application/json'));
const js = (text) => readReply('GET /quiz.js', text, 'text/javascript');
export const LAID_OUT = {
  'questions kept by id': (qs, key) => json({ salt: SALT, byId: Object.fromEntries(qs.map((q) => [q.id, { ...plain(q), z: key(q) }])) }),
  'questions kept by name': (qs, key) => json({ salt: SALT, all: Object.fromEntries(qs.map((q) => [`${q.ids[0]}-${'abcdefghijkl'[q.id % 12]}`, { ...plain(q), z: key(q) }])) }),
  'an address for each question': (qs, key) => qs.flatMap((q) => readReply(`GET /questions/${q.question.toLowerCase().replace(/\W+/g, '-')}`, JSON.stringify({ salt: SALT, ...plain(q), z: key(q) }), 'application/json')),
  'an address for each question, and one for each key': (qs, key) => qs.flatMap((q) => [['questions', { salt: SALT, ...plain(q) }], ['hints', { z: key(q) }]].flatMap(([dir, v]) => readReply(`GET /${dir}/${q.question.toLowerCase().replace(/\W+/g, '-')}`, JSON.stringify(v), 'application/json'))),
  'a header of the reply for each question': (qs, key) => qs.flatMap((q, i) => [{ where: `GET /q/${q.ids[0]}, headers`, time: i, value: expand({ 'x-k': [key(q)].flat().join(',') }) }, { where: `GET /q/${q.ids[0]}`, time: i, value: { salt: SALT, ...plain(q) } }]),
  'a variable for each question': (qs, key) => js(`const salt="${SALT}";${qs.map((q, i) => `const q${i + 1}=${code({ ...plain(q), z: key(q) })};`).join('')}`),
  'options as numbered fields': (qs, key) => json(qs.map((q) => ({ salt: SALT, id: q.id, question: q.question, ...Object.fromEntries(q.options.map((o, i) => [`option${i + 1}`, o])), z: key(q) }))),
  'options as fields named by letter': (qs, key) => json(qs.map((q) => ({ salt: SALT, id: q.id, question: q.question, ...Object.fromEntries(q.options.map((o, i) => ['ABCD'[i], o])), z: key(q) }))),
  'options as plain texts': (qs, key) => json({ salt: SALT, questions: qs.map((q) => ({ id: q.id, question: q.question, options: q.options, z: key(q) })) }),
  'options in a map by letter': (qs, key) => json({ salt: SALT, questions: qs.map((q) => ({ id: q.id, question: q.question, options: Object.fromEntries(q.options.map((o, i) => ['abcd'[i], o])), z: key(q) })) }),
  'three lists side by side': (qs, key) => js(`const s="${SALT}",a=${code(qs.map((q) => q.question))},b=${code(qs.map((q) => q.options))},c=${code(qs.map(key))}`),
  'a list for each question, without names': (qs, key) => js(`const s="${SALT}",a=${code(qs.map((q) => [q.question, q.options, key(q)]))}`),
  'a list for each question and its options': (qs, key) => js(`const s="${SALT}",a=${code(qs.map((q, i) => [q.question, ...q.options, key(q), ['easy', 'hard'][i % 2]]))}`),
  'a call for each question': (qs, key) => js(`const s="${SALT}";const a=[${qs.map((q) => `new Question(${code(q.question)},${code(q.options)},${code(key(q))})`)}];`),
  'options in another reply': (qs, key) => json({ salt: SALT, questions: qs.map((q) => ({ id: q.id, question: q.question })) }, qs.map((q) => ({ question_id: q.id, options: q.options.map((text, i) => ({ id: q.ids[i], text })), z: key(q) })).reverse()),
  'questions in GraphQL edges': (qs, key) => json({ data: { salt: SALT, quiz: { edges: qs.map((q) => ({ node: { ...plain(q), z: key(q) } })) } } }),
};
// What these layouts do not send cannot be pointed at.
const noIds = Object.keys(LAID_OUT).filter((k) => /numbered fields|by letter|plain texts|side by side|without names|and its options|a call/.test(k));
const noQuestionIds = noIds.filter((k) => /side by side|without names|and its options|a call/.test(k));
export const fits = (layout, written) => !(noIds.includes(layout) && /\bid$/.test(written) && !/question id/.test(written))
  && !(noIds.includes(layout) && /id of the option/.test(written)) && !(noQuestionIds.includes(layout) && /question id/.test(written));
// What else can hold the key when questions and options sit in tables. Each returns all replies.
const tables = (qs, more = () => ({})) => [
  { questions: qs.map((q) => ({ id: q.id, body: q.question })) },
  { options: mix(qs.flatMap((q) => q.options.map((text, i) => ({ id: q.ids[i], question_id: q.id, text, ...more(q, i) })))) },
];
export const IN_TABLES = {
  'marks by the id of the option': (qs) => json(...tables(qs), Object.fromEntries(qs.flatMap((q) => q.ids.map((id, i) => [id, i === q.right ? 1 : 0])))),
  'ids of all right options': (qs) => json(...tables(qs), { z: mix(qs.map((q) => q.ids[q.right])) }),
  'ids of all wrong options': (qs) => json(...tables(qs), { z: mix(qs.flatMap((q) => q.ids.filter((_, i) => i !== q.right))) }),
  'table of right options': (qs) => json(...tables(qs), mix(qs.map((q) => ({ question_id: q.id, option_id: q.ids[q.right] })))),
  'spreadsheet with the text': (qs) => readReply('GET /quiz.csv', csv([['Question', 'A', 'B', 'C', 'D', 'Extra'], ...qs.map((q) => [q.question, ...q.options, q.answer])]), 'text/csv'),
  'spreadsheet with the letter': (qs) => readReply('GET /quiz.csv', csv([['Question', 'A', 'B', 'C', 'D', 'Extra'], ...qs.map((q) => [q.question, ...q.options, 'ABCD'[q.right]])]), 'text/csv'),
  ...Object.fromEntries(Object.entries(ON_OPTIONS).map(([k, f]) => [`table of options, ${k}`, (qs) => json(...tables(qs, f))])),
};

// Fields that are named after the options, or numbered like them.
export const NAMED_AFTER = {
  'lowest number': (q, i) => q.id + (i === q.right ? 0 : 20 + ((i * 7 + q.id) % 9)),
  'highest number': (q, i) => q.id + (i === q.right ? 50 : (i * 7 + q.id) % 9),
  'mark': (q, i) => (i === q.right ? 1 : 0),
};
export const FIELD_NAMES = {
  'time_a to time_d': (q, i) => `time_${'abcd'[i]}`,
  'weightA to weightD': (q, i) => `weight${'ABCD'[i]}`,
  'v1 to v4': (q, i) => `v${i + 1}`,
  'names with the text': (q, i) => `anim_${q.options[i].toLowerCase().replaceAll(' ', '_')}`,
};

// Pages written by the server: how the options are shown, and where the key is left.
const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
export const SHOWN = {
  'list': (q, n, at, end) => `<h3>${esc(q.question)}</h3>${end}<ul>${q.options.map((o, i) => `<li${at(i)}>${esc(o)}</li>`).join('')}</ul>`,
  'radio buttons in labels': (q, n, at, end) => `<fieldset><legend>${esc(q.question)}</legend>${q.options.map((o, i) => `<label><input type="radio" name="q${n}" value="${i}"${at(i)}> ${esc(o)}</label>`).join('')}${end}</fieldset>`,
  'radio buttons before labels': (q, n, at, end) => `<div class="card"><p>${n + 1}. ${esc(q.question)}</p>${q.options.map((o, i) => `<div><input type="radio" id="r${n}_${i}" name="q${n}"${at(i)}><label for="r${n}_${i}">${esc(o)}</label></div>`).join('')}${end}</div>`,
  'buttons': (q, n, at, end) => `<section><div><h2>${esc(q.question)}</h2></div><div>${q.options.map((o, i) => `<button${at(i)}><b>${'ABCD'[i]}</b> <span>${esc(o)}</span></button>`).join('')}</div>${end}</section>`,
  'menu': (q, n, at, end) => `<p><label>${esc(q.question)}</label> <select name="q${n}">${q.options.map((o, i) => `<option${at(i)}>${esc(o)}</option>`).join('')}</select>${end}</p>`,
  'table': (q, n, at, end) => `<table><tr><th>${esc(q.question)}</th></tr>${q.options.map((o, i) => `<tr${at(i)}><td>${esc(o)}</td></tr>`).join('')}</table>${end}`,
  'one after another': (q, n, at, end) => `<h3>${esc(q.question)}</h3>${q.options.map((o, i) => `<p${at(i)}>${esc(o)}</p>`).join('')}${end}`,
};
const none = () => '';
export const LEFT = {
  'attribute on the right option': (q) => [(i) => (i === q.right ? ' data-k' : ''), ''],
  'attribute on every option': (q) => [(i) => ` data-k="${i === q.right ? 1 : 0}"`, ''],
  'class of the right option': (q) => [(i) => ` class="opt${i === q.right ? ' x1' : ''}"`, ''],
  'title of the right option': (q) => [(i) => ` title="${i === q.right ? 'ok' : 'no'}"`, ''],
  'lowest number on the right option': (q) => [(i) => ` data-n="${q.id * 10 + (i === q.right ? 0 : i + 1)}"`, ''],
  'comment': (q) => [none, `<!-- ${'ABCD'[q.right]} -->`],
  'comment with the text': (q) => [none, `<!-- ${q.answer} -->`],
  'hidden field': (q) => [none, `<input type="hidden" value="${q.right}">`],
  'hidden field in base64': (q) => [none, `<input type="hidden" value="${b64(q.answer)}">`],
  'hidden text': (q) => [none, `<div style="display:none">Because it is <b>${esc(q.answer)}</b>.</div>`],
  'attribute beside the question': (q) => [none, `<i data-k="${'abcd'[q.right]}"></i>`],
};
export const page = (qs, shown, left) => readReply('GET /', html(`<form>${qs.map((q, n) => { const [at, end] = left(q); return shown(q, n, at, end); }).join('')}<button>Send</button></form>`), 'text/html');

// When a live quiz sends the key. Question i opens 10 seconds after the one before it and closes
// 5 seconds later. Each takes the questions and the key for one, and returns timed replies.
const live = (where, time, value, more = {}) => ({ where, value: [value].flat(0), live: true, acted: 0, time: 1e6 + time, ...more });
const at = (i, after = 0) => i * 10_000 + after;
const ask = (q) => ({ id: q.id, question: q.question, options: q.options.map((text, i) => ({ id: q.ids[i], text })) });
const socket = 'WebSocket /live';
const salted = (docs) => [live(socket, -9000, ['hello', { salt: SALT }]), ...docs];
const early = {
  'with the question': (qs, key) => qs.map((q, i) => live(socket, at(i), ['ask', { ...ask(q), z: key(q) }])),
  'in a message right after the question': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), live(socket, at(i, 300), ['more', { z: key(q) }])]),
  'in a message right before the question': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i, -300), ['next', { z: key(q) }]), live(socket, at(i), ['ask', ask(q)])]),
  'two seconds after the question': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), live(socket, at(i, 2000), ['more', { z: key(q) }])]),
  'in a message that names the question by id': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), live(socket, at(i, 600), ['chat', { by: `p${i % 3}` }]), live(socket, at(i, 1500), ['mood', { of: q.id, z: key(q) }])]),
  'one question ahead': (qs, key) => qs.map((q, i) => live(socket, at(i), ['ask', { now: ask(q), next: qs[i + 1] ? { ...ask(qs[i + 1]), z: key(qs[i + 1]) } : null }])),
  'all at once in the waiting room': (qs, key) => [live(socket, -5000, ['quiz', qs.map((q) => ({ ...ask(q), z: key(q) }))]), ...qs.map((q, i) => live(socket, at(i), ['ask', ask(q)]))],
  'in a state asked for every second': (qs, key) => qs.flatMap((q, i) => [0, 1000, 2000, 6000].map((after) => live('GET /state', at(i, after), { ...ask(q), z: after ? key(q) : null }))),
  'on coming back during the question': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), live(socket, at(i, 4000), ['welcome back', { ...ask(q), z: key(q) }], { acted: 1e6 + at(i, 3800) })]),
  'in an event stream': (qs, key) => qs.map((q, i) => live('GET /events', at(i), { ask: { ...ask(q), z: key(q) } })),
};
export const TOO_EARLY = Object.fromEntries(Object.entries(early).map(([k, f]) => [k, (qs, key) => salted(f(qs, key))]));
// The same messages sent when the question has closed: fair, and never to be called a leak.
export const IN_TIME = {
  'in a message after the question closed': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), live(socket, at(i, 5000), ['more', { z: key(q) }])]),
  'with the question again, after it closed': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), live(socket, at(i, 5000), ['result', { ...ask(q), z: key(q) }])]),
  'in a state asked for every second, after it closed': (qs, key) => qs.flatMap((q, i) => [0, 1000, 2000, 5000, 6000].map((after) => live('GET /state', at(i, after), { ...ask(q), z: after < 5000 ? null : key(q) }))),
  'in a message that names the question by id, after it closed': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), live(socket, at(i, 5000), ['mood', { of: q.id, z: key(q) }])]),
  'in a message by id that is empty at first': (qs, key) => qs.flatMap((q, i) => [live(socket, at(i), ['ask', ask(q)]), ...[500, 1500, 5000, 6000].map((after) => live(socket, at(i, after), ['mood', { of: q.id, z: after < 5000 ? '' : key(q) }]))]),
  'all at once at the end': (qs, key) => [...qs.map((q, i) => live(socket, at(i), ['ask', ask(q)])), live(socket, at(qs.length, 5000), ['review', qs.map((q) => ({ ...ask(q), z: key(q) }))])],
  'with the next question, for the one before': (qs, key) => qs.map((q, i) => live(socket, at(i), ['ask', { ...ask(q), before: i ? { z: key(qs[i - 1]) } : null }])),
};
