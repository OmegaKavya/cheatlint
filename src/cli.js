#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { detect, readAnswers, unsure } from './detect.js';
import { readSaved } from './received.js';
import { scan } from './scan.js';

const HELP = `Usage: cheatlint <address of your quiz>... [--answers <file>]
       cheatlint <saved file>... [--answers <file>]
       curl ... | cheatlint - --answers <file>

Opens your quiz in Chrome, answers nothing, and checks whether what the page
received gives the right answers away. Give several addresses when each question
has its own page.

Without a browser, it checks a saved reply (JSON, HTML, JavaScript, XML or CSV), or a HAR
recording from the network tab of a browser or from a phone's proxy. Record it
without answering anything.

  --answers <file>   JSON list of { "question", "options", "answer" };
                     without it, only a quick look for fields named like a key
  --click <text>     press this button or text first, e.g. "Start quiz" (repeatable)
  --type <field=text>
                     fill in a field first, e.g. "Your name=Sam" (repeatable;
                     clicks and typing happen in the order given)
  --reload           reload at this point, among the clicks and typing (repeatable);
                     without it, the page is reloaded once at the end,
                     unless --watch is used
  --watch <seconds>  keep watching at this point, for a live quiz whose host moves
                     it on (repeatable)
  --no-reload        never reload
  --login <file>     Playwright storage state, for a quiz behind a sign-in
  --wait <ms>        extra time for the page to load its data (default 1000)
  --browser <name>   chrome, msedge or chromium (default chrome)
  --headed           show the browser window
  --json             print the result as JSON

Exit status: 0 nothing found, 1 the answers leak, 2 could not check or not sure.`;

// Text from the page is printed, so control characters are spelled out.
const plain = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** Without the answers: says what looks like a key, and never that a quiz is safe. */
function quickLook(documents, skipped, json) {
  const { findings, questions } = scan(documents);
  const status = findings.length ? 1 : 2;
  if (json) return console.log(JSON.stringify({ status, findings, questions, skipped }, null, 2)), status;
  if (findings.length) {
    console.log('LOOKS LIKE A LEAK: this is named like an answer key and points at the options.\n');
    for (const f of findings.slice(0, 6)) console.log(`  ${plain(f.where)}\n    ${plain(f.field)}\n    ${f.means} (${f.hits} question${f.hits > 1 ? 's' : ''})`);
    console.log('\nTo be sure, run it again with your key: --answers <file>');
  } else {
    console.log(questions ? 'NOT CHECKED: nothing is named like an answer key, but a key can have any name.' : 'NOT CHECKED: no questions with options were found. Does the quiz need --click, --type or --login?');
    console.log('For a real check, give your key: --answers <file>');
  }
  if (skipped.length) console.log(`\nCould not read: ${skipped.map(plain).join('; ')}`);
  return status;
}

async function main() {
  const { values, positionals, tokens } = parseArgs({
    allowPositionals: true,
    tokens: true,
    options: {
      answers: { type: 'string' }, click: { type: 'string', multiple: true }, type: { type: 'string', multiple: true }, reload: { type: 'boolean', multiple: true },
      'no-reload': { type: 'boolean' }, login: { type: 'string' }, wait: { type: 'string', default: '1000' }, watch: { type: 'string', multiple: true },
      browser: { type: 'string', default: 'chrome' }, headed: { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return console.log(HELP), 0;
  if (!positionals.length) return console.error(HELP), 2;
  const steps = tokens.filter((t) => t.kind === 'option' && ['click', 'type', 'reload', 'watch'].includes(t.name)).map(({ name, value }) => {
    if (name === 'reload') return { reload: true };
    if (name === 'click') return { click: value };
    if (name === 'watch') {
      if (!(Number(value) > 0 && Number(value) <= 3600)) throw new Error('--watch must be a number of seconds, up to 3600');
      return { watch: Number(value) * 1000 };
    }
    const cut = value.indexOf('=');
    if (cut < 1) throw new Error(`--type needs field=text, and got "${value}"`);
    return { type: value.slice(0, cut), text: value.slice(cut + 1) };
  });
  const wait = Number(values.wait);
  if (!Number.isInteger(wait) || wait < 0) throw new Error('--wait must be a number of milliseconds');
  const answers = values.answers && JSON.parse(readFileSync(values.answers, 'utf8'));
  if (values.answers) readAnswers(answers);

  const documents = [];
  const skipped = [];
  for (const from of positionals) {
    if (from === '-' || (existsSync(from) && statSync(from).isFile())) {
      const got = from === '-' ? readSaved('standard input', readFileSync(0, 'utf8')) : readSaved(from, readFileSync(from, 'utf8'));
      if (!got.documents.length) skipped.push(`${from === '-' ? 'standard input' : from} (no data in it)`);
      documents.push(...got.documents);
      skipped.push(...got.skipped);
      continue;
    }
    // Loaded only when needed, so that files can be checked where no browser is installed.
    const { collect } = await import('./collect.js');
    const url = /^[a-z]+:\/\//i.test(from) ? from : `http://${from}`;
    const got = await collect(url, { steps, wait, reload: !values['no-reload'], login: values.login, headed: values.headed, browser: values.browser });
    documents.push(...got.documents);
    skipped.push(...got.skipped);
  }
  if (!values.answers) return quickLook(documents, skipped, values.json);
  const result = { ...detect(documents, answers), skipped };
  const leaks = result.findings.filter((f) => f.level === 'leak');
  const suspects = result.findings.filter((f) => f.level === 'suspect');
  const plainField = (f) => `${f.where.replace(/\?.*$/, '')} ${f.field.replaceAll('[*]', '').replace(/^\./, '')}`;
  // What leaks at once needs no second mention for being sent again later.
  const later = result.findings.filter((f) => f.level === 'later' && !leaks.some((l) => plainField(l) === plainField(f)));
  const clashes = result.findings.filter((f) => f.level === 'mismatch');
  // Named like a key and pointing at the answer, but in too few questions to rule out luck.
  const small = unsure(result);
  const status = leaks.length ? 1 : result.shown === 0 || clashes.length || small.length ? 2 : 0;
  if (values.json) return console.log(JSON.stringify({ status, ...result }, null, 2)), status;

  const list = (items, limit) => {
    // One field can be seen both as a list and as separate parts: print it once.
    const seen = new Set();
    items = items.filter((f) => { const id = plainField(f); return !seen.has(id) && seen.add(id); });
    for (const f of items.slice(0, limit)) {
      console.log(`  ${plain(f.where)}\n    ${plain(f.field)}\n    ${plain(f.means)} (${f.hits} of ${f.seen} questions)${f.after ? `, ${f.after} seconds or more after the question` : ''}`);
    }
    if (items.length > limit) console.log(`  and ${items.length - limit} more (use --json to see all)`);
  };
  if (leaks.length) {
    console.log('LEAK: the right answers were sent before anything was submitted.\n');
    list(leaks, 6);
  } else if (result.shown === 0) {
    console.log('NOT CHECKED: none of your questions appeared. Does the quiz need --click, --type or --login?\nA live quiz that shows its questions only on a shared screen cannot be checked from here.');
  } else if (clashes.length) {
    console.log('NOT CHECKED: the page holds a key that disagrees with your answers file. One of the two is wrong.\n');
    list(clashes, 4);
  } else if (small.length) {
    console.log(`NOT SURE: something named like an answer key fits, but ${small[0].seen} question${small[0].seen > 1 ? 's are' : ' is'} too few to tell. Add more questions.`);
  } else {
    console.log(`No leak found in ${result.shown} of ${result.total} questions.`);
  }
  if (later.length) {
    console.log('\nSent later. Right only if the question had closed by then:');
    list(later, 4);
  }
  if (!leaks.length && suspects.length) {
    console.log('\nWorth a look, too little to be sure:');
    list(suspects, 4);
  }
  const gaps = [];
  if (result.choices) gaps.push(`${result.choices} question${result.choices > 1 ? 's' : ''} without "options" in your answers file seem${result.choices > 1 ? '' : 's'} to show choices. Add them for a proper check`);
  if (result.shown && result.shown < result.total) gaps.push(`${result.total - result.shown} of ${result.total} questions never appeared, so nothing is known about them`);
  if (!leaks.length && result.shown && result.needed) gaps.push(`only ${result.shown} question${result.shown > 1 ? 's were' : ' was'} seen, too few to notice a key under a plain name such as "x": this quiz needs about ${result.needed}`);
  for (const f of leaks.length ? [] : [...new Map(result.unread.map((u) => [plainField(u), u])).values()].slice(0, 3)) gaps.push(`${plain(f.field)} in ${plain(f.where)} looks like a hash, and is different for every question. If it is made from the answer without a secret, it can be worked out`);
  for (const s of new Set(skipped)) gaps.push(`could not read ${plain(s)}`);
  if (gaps.length) console.log(`\nWhat this run could not check:\n${gaps.map((g) => `  - ${g}`).join('\n')}`);
  return status;
}

// A crash must never look like a leak.
for (const event of ['uncaughtException', 'unhandledRejection']) {
  process.on(event, (e) => { console.error(`cheatlint: ${plain(e?.message ?? e)}`); process.exit(2); });
}

main().then((status) => { process.exitCode = status; }, (e) => {
  console.error(`cheatlint: ${plain(e.message.split('\n')[0])}`);
  process.exitCode = 2;
});
