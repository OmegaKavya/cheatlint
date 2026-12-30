import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { collect, detect } from '../src/index.js';
import { ANSWERS, QUIZ, SAFE } from './quiz.js';

// Every place of a real page that can hold a key. Each gets `D`, the questions with a field `k`,
// and is opened twice: with the right positions in `k`, and with others, which must not be called a leak.
const show = `const show=(d,at=document.body)=>{at.innerHTML=d.map(q=>'<h3>'+q.question+'</h3><p>'+q.options.join('</p><p>')+'</p>').join('')};const get=u=>fetch(u).then(r=>r.json());const safe=get('/safe.json');`;
const reactLike = `const f={type:function App(){},memoizedProps:{quiz:D},memoizedState:null,return:null};document.body.firstChild['__reactFiber$x1']=f`;
const PLACES = {
  'shadow DOM, closed': `const s=document.createElement('quiz-box');document.body.append(s);const r=s.attachShadow({mode:'closed'});r.innerHTML=D.map(q=>'<h3>'+q.question+'</h3>'+q.options.map((o,i)=>'<p data-k="'+(i===q.k?1:0)+'">'+o+'</p>').join('')).join('')`,
  'template': `document.body.innerHTML='<template>'+D.map(q=>'<h3>'+q.question+'</h3>'+q.options.map((o,i)=>'<p data-k="'+(i===q.k?1:0)+'">'+o+'</p>').join('')).join('')+'</template>'`,
  'frame': `document.body.innerHTML='<iframe srcdoc="'+D.map(q=>'<h3>'+q.question.replace(/"/g,'&quot;')+'</h3>'+q.options.map((o,i)=>'<p data-k='+(i===q.k?1:0)+'>'+o+'</p>').join('')).join('')+'"></iframe>'`,
  'hidden field set by a script': `document.body.innerHTML=D.map(q=>'<div><h3>'+q.question+'</h3>'+q.options.map(o=>'<p>'+o+'</p>').join('')+'<input type="hidden"></div>').join('');document.querySelectorAll('input').forEach((e,i)=>{e.value=D[i].k})`,
  'const at the top of a script': `safe.then(show)</script><script>const secret=D.map(q=>q.k)`,
  'IndexedDB': `safe.then(show);const o=indexedDB.open('quiz',1);o.onupgradeneeded=()=>o.result.createObjectStore('rows',{autoIncrement:true});o.onsuccess=()=>{const t=o.result.transaction('rows','readwrite').objectStore('rows');D.forEach(q=>t.add(q))}`,
  'session storage': `safe.then(show);sessionStorage.x=JSON.stringify(D.map(q=>q.k))`,
  'React component': `document.body.innerHTML='<div></div>';safe.then(d=>{show(d,document.body.firstChild)});${reactLike}`,
  'data the page unscrambles': `safe.then(show);(()=>{const x=[...JSON.stringify(D)].map(c=>c.charCodeAt(0)^9);JSON.parse(String.fromCharCode(...x.map(c=>c^9)))})()`,
};
// Each is answered by the server, which knows from the address whether to send the right key.
const SENT = {
  'response header': `get('/header').then(show)`,
  'binary-safe event stream': `new EventSource('/events').onmessage=e=>show(JSON.parse(e.data))`,
  'stream read with fetch': `fetch('/events',{method:'POST'}).then(async r=>{const d=r.body.getReader();const{value}=await d.read();show(JSON.parse(new TextDecoder().decode(value).split('data: ')[1]))})`,
  'one line at a time': `fetch('/lines').then(async r=>{const d=r.body.getReader();await d.read()});safe.then(show)`,
  'window of its own': `document.body.innerHTML='<button>Start</button>';document.querySelector('button').onclick=()=>open('/window')`,
  'XML': `fetch('/quiz.xml').then(r=>r.text());safe.then(show)`,
  'spreadsheet': `fetch('/quiz.csv').then(r=>r.text());safe.then(show)`,
};

let server;
let base;
let key;
before(async () => {
  server = createServer((req, res) => {
    const D = QUIZ.map((q, i) => ({ ...SAFE[i], k: key[i] }));
    const send = (type, body, headers = {}) => { res.writeHead(200, { 'content-type': type, ...headers }); res.end(body); };
    const page = (body) => send('text/html; charset=utf-8', `<!doctype html><body><script>${show}</script><script>${body}</script>`);
    // Data written into the page would be found there, so it comes scrambled in a way that is not promised.
    const hidden = `const D=(0,eval)('('+new TextDecoder().decode(Uint8Array.from('${[...Buffer.from(JSON.stringify(D))].map((c) => String.fromCharCode((c ^ 21) + 256)).join('')}',c=>(c.charCodeAt(0)-256)^21))+')');`;
    if (req.url === '/safe.json') return send('application/json', JSON.stringify(SAFE));
    if (req.url === '/header') return send('application/json', JSON.stringify(SAFE), { 'x-quiz': D.map((q) => q.k).join(',') });
    // These replies are never finished, as in a live quiz.
    if (req.url === '/events') return res.writeHead(200, { 'content-type': 'text/event-stream' }).write(`data: ${JSON.stringify(D)}\n\n`);
    if (req.url === '/lines') return res.writeHead(200, { 'content-type': 'application/x-ndjson' }).write(D.map((q) => `${JSON.stringify(q)}\n`).join(''));
    if (req.url === '/quiz.xml') return send('text/xml', `<quiz>${D.map((q) => `<q k="${q.k}"><text>${q.question}</text>${q.options.map((o) => `<o>${o}</o>`).join('')}</q>`).join('')}</quiz>`);
    if (req.url === '/quiz.csv') return send('text/csv', ['Question,A,B,C,D,K', ...D.map((q) => [`"${q.question.replaceAll('"', '""')}"`, ...q.options, 'ABCD'[q.k]].join())].join('\n'));
    if (req.url === '/window') return page(`document.body.innerHTML=${JSON.stringify(D.map((q) => `<h3>${q.question}</h3>${q.options.map((o, i) => `<p data-k="${i === q.k ? 1 : 0}">${o}</p>`).join('')}`).join(''))}`);
    const name = decodeURIComponent(req.url.slice(1));
    if (SENT[name]) return page(SENT[name]);
    if (PLACES[name]) return page(`${hidden}${PLACES[name]}`);
    return res.writeHead(404).end();
  });
  await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); server.closeAllConnections(); });

const open = (name) => collect(`${base}/${encodeURIComponent(name)}`, { wait: 300, steps: name === 'window of its own' ? [{ click: 'Start' }] : [] });
async function inTurns(names, f) {
  for (let i = 0; i < names.length; i += 4) await Promise.all(names.slice(i, i + 4).map(f));
}
for (const [title, right] of [['a key is found in every place of a page', true], ['other numbers in the same places are not called a key', false]]) {
  test(title, async () => {
    key = QUIZ.map((q) => (right ? q.right : (q.right + 1 + (q.options[0].length % 3)) % 4));
    const wrong = [];
    await inTurns(Object.keys({ ...PLACES, ...SENT }), async (name) => {
      const { documents, skipped } = await open(name);
      const { findings, shown } = detect(documents, ANSWERS);
      const where = findings.filter((f) => f.level === 'leak').map((f) => `${f.where} ${f.field}`);
      if (!shown || (where.length > 0) !== right) wrong.push([name, shown, where[0], ...skipped]);
    });
    assert.deepEqual(wrong, []);
  });
}
