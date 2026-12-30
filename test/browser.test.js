import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ANSWERS, QUIZ, SAFE } from './quiz.js';

const list = (extra = () => '', attr = () => '') => QUIZ.map((q, n) => `<h3>${q.question.replaceAll('"', '&quot;')}</h3>${extra(q)}<ul>${q.options.map((o, i) => `<li><label><input type="radio" name="q${n}" value="${i}"${attr(q, i)}> ${o}</label></li>`).join('')}</ul>`).join('');
const show = `const show=d=>{document.body.innerHTML=d.map(q=>'<h3>'+q.question+'</h3><p>'+q.options.join('</p><p>')+'</p>').join('')};`;
const withKey = JSON.stringify(QUIZ.map((q, i) => ({ ...SAFE[i], k: q.right })));
const flask = `${Buffer.from(JSON.stringify({ quiz: QUIZ.map((q) => q.answer) })).toString('base64url')}.aBcDeF.sig`;

// path -> [page, expected exit status, extra arguments]
const PAGES = {
  '/html-safe': [list(), 0],
  '/html-attribute': [list(undefined, (q, i) => ` data-x="${i === q.right ? 'y' : 'n'}"`), 1],
  '/html-comment': [list((q) => `<!-- ${q.answer} -->`), 1],
  '/fetch-leak': [`<script>${show}fetch('/with-key.json').then(r=>r.json()).then(show)</script>`, 1],
  '/fetch-safe': [`<script>${show}fetch('/safe.json').then(r=>r.json()).then(show)</script>`, 0],
  '/start': [`<button onclick="fetch('/with-key.json').then(r=>r.json()).then(show)">Start quiz</button><script>${show}</script>`, 1, ['--click', 'Start quiz']],
  '/start-not-pressed': [`<button>Start quiz</button>`, 2],
  '/name-first': [`<input placeholder="Your name"><button onclick="if(document.querySelector('input').value==='Sam')fetch('/with-key.json').then(r=>r.json()).then(show)">Join</button><script>${show}</script>`, 1, ['--type', 'Your name=Sam', '--click', 'Join']],
  '/bundle': [`<script src="/app.js"></script>`, 1],
  '/built-at-run-time': [`<script>${show}show(${JSON.stringify(SAFE)});window.k=${JSON.stringify(QUIZ.map((q) => q.right + 40))}.map(x=>x-40)</script>`, 1],
  '/storage': [`<script>${show}show(${JSON.stringify(SAFE)});localStorage.k='${JSON.stringify(QUIZ.map((q) => q.right))}'</script>`, 1],
  '/cookie': [list(), 1],
  '/comes-back-on-reload': [`<script>${show}if(sessionStorage.seen)fetch('/with-key.json');sessionStorage.seen=1;show(${JSON.stringify(SAFE)});onbeforeunload=()=>'stay?'</script>`, 1],
  '/no-reload': [`<script>${show}if(sessionStorage.seen)fetch('/with-key.json');sessionStorage.seen=1;show(${JSON.stringify(SAFE)})</script>`, 0, ['--no-reload']],
  '/stream': [`<script>${show}new EventSource('/events').addEventListener('quiz',e=>show(JSON.parse(e.data)))</script>`, 1, ['--watch', '0.5', '--reload', '--watch', '0.5']],
  // Each answer is kept once its question has closed, and is still there when the player clicks on.
  '/live-fair': [`<button>Thanks</button><div></div><script>window.past=[];let q;new EventSource('/live').onmessage=e=>{const d=JSON.parse(e.data);if(d.question){q=d;document.querySelector('div').textContent=q.question+' '+q.options.join(', ')}else past.push({question:q.question,right:d.right})}</script>`, 0, ['--watch', '20', '--click', 'Thanks']],
  '/broken-reply': [`<script>${show}show(${JSON.stringify(SAFE)});fetch('/broken.xml')</script>`, 0],
  '/empty': ['<p>Nothing here</p>', 2],
};

let server;
let base;
let dir;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cheatlint-'));
  writeFileSync(join(dir, 'answers.json'), JSON.stringify(ANSWERS));
  server = createServer((req, res) => {
    const send = (type, body, headers = {}) => { res.writeHead(200, { 'content-type': type, ...headers }); res.end(body); };
    if (req.url === '/with-key.json') return send('application/json', withKey);
    // This reply is never finished, as in a live quiz.
    if (req.url === '/events') return res.writeHead(200, { 'content-type': 'text/event-stream' }).write(`event: quiz\ndata: ${withKey}\n\n`);
    if (req.url === '/live') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return QUIZ.forEach((q, i) => {
        setTimeout(() => res.write(`data: ${JSON.stringify(SAFE[i])}\n\n`), i * 3100);
        setTimeout(() => res.write(`data: ${JSON.stringify({ right: q.right })}\n\n`), i * 3100 + 2900);
      });
    }
    if (req.url === '/broken.xml') return send('text/xml', '<quiz><constructor>1</constructor><toString>2</toString></quiz>');
    if (req.url === '/safe.json') return send('application/json', JSON.stringify(SAFE));
    if (req.url === '/app.js') return send('text/javascript', `(()=>{${show}const d=${withKey};show(d)})()`);
    if (!PAGES[req.url]) return res.writeHead(404).end();
    return send('text/html; charset=utf-8', `<!doctype html><body>${PAGES[req.url][0]}`, req.url === '/cookie' ? { 'set-cookie': `session=${flask}; HttpOnly` } : {});
  });
  await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true }); });

const run = (args) => new Promise((ok) => {
  execFile(process.execPath, [new URL('../src/cli.js', import.meta.url).pathname, ...args], (e, stdout, stderr) => ok({ status: e ? e.code : 0, out: stdout + stderr }));
});

test('the command gives the right exit status for real pages', async () => {
  const names = Object.keys(PAGES);
  for (let i = 0; i < names.length; i += 4) {
    await Promise.all(names.slice(i, i + 4).map(async (name) => {
      const [, status, extra = []] = PAGES[name];
      const r = await run([base + name, '--answers', join(dir, 'answers.json'), '--wait', '300', ...extra]);
      assert.equal(r.status, status, `${name}\n${r.out}`);
    }));
  }
});

test('mistakes in how it is called end with status 2 and a reason', async () => {
  const ok = join(dir, 'answers.json');
  const cases = [[['--answers', ok], /Usage/], [[`${base}/html-safe`], /NOT CHECKED/], [[`${base}/nowhere`, '--answers', ok], /error status/], [['http://127.0.0.1:9', '--answers', ok], /cheatlint: /],
    [[`${base}/html-safe`, '--answers', ok, '--click', 'Go'], /could not click "Go"/], [[`${base}/html-safe`, '--answers', ok, '--type', 'Code=1'], /could not type into "Code"/], [[`${base}/html-safe`, '--answers', ok, '--watch', '0'], /--watch must be/], [[base, '--answers', join(dir, 'none.json')], /no such file/]];
  await Promise.all(cases.map(async ([args, reason]) => {
    const r = await run(args);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, reason);
  }));
});
