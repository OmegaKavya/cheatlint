// Runs the command with what a workflow asks for.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lines = (name) => (process.env[name] ?? '').split('\n').map((l) => l.trim()).filter(Boolean);

/** The arguments of the command for these lines of the workflow. */
function args() {
  const steps = lines('STEPS').map((line) => {
    if (line === 'reload') return '--reload';
    const [, name, value] = line.match(/^(click|type|watch)\s+(.+)$/) ?? [];
    if (!name) throw new Error(`"${line}" is not a step. Use click, type, reload or watch, such as: click Start quiz`);
    return `--${name}=${value}`;
  });
  const quiz = lines('QUIZ');
  if (!quiz.length) throw new Error('"quiz" is missing: give the address of your running quiz');
  if (!lines('ANSWERS').length) throw new Error('"answers" is missing: give the path to your answers file');
  return [`--answers=${lines('ANSWERS')[0]}`, ...lines('LOGIN').slice(0, 1).map((l) => `--login=${l}`), ...lines('BROWSER').slice(0, 1).map((l) => `--browser=${l}`), ...steps, '--', ...quiz];
}

/** Waits up to a minute for a quiz that an earlier step has just started. */
async function started(address) {
  for (const end = Date.now() + 60_000; Date.now() < end;) {
    try {
      const { status } = await fetch(address, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      // A server in front may answer before the quiz itself is up.
      if (status < 500 && status !== 408 && status !== 429) return;
    } catch { /* not up yet */ }
    await new Promise((ok) => { setTimeout(ok, 500); });
  }
}

// Text from the quiz is printed, and must not be able to command the runner.
const token = randomUUID();
console.log(`::stop-commands::${token}`);
let status = 2;
try {
  const given = args();
  for (const address of lines('QUIZ').filter((l) => !existsSync(l))) await started(/^[a-z]+:\/\//i.test(address) ? address : `http://${address}`);
  status = spawnSync(process.execPath, [fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...given], { stdio: ['ignore', 'inherit', 'inherit'] }).status ?? 2;
} catch (e) {
  console.error(`cheatlint: ${e.message}`);
}
console.log(`::${token}::`);
process.exitCode = status;
