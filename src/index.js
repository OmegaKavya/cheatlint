import { detect, unsure } from './detect.js';
import { expand } from './parse.js';
import { readReply } from './received.js';

export { detect, readAnswers } from './detect.js';
export { expand, readText, scriptData } from './parse.js';
export { readReply, readSaved } from './received.js';
export { scan } from './scan.js';

/** Opens a quiz in a browser. Loaded only when called, as it needs one installed. */
export const collect = async (...args) => (await import('./collect.js')).collect(...args);

/**
 * For a project's own tests: what in one reply gives the answers away.
 * @param {string | object} reply the body a learner receives, as text or as data
 * @param {{question: string, options?: string[], answer: string}[]} answers
 * @returns {object[]} empty when nothing does
 */
export function findLeaks(reply, answers) {
  const documents = typeof reply === 'string' ? readReply('the reply', reply) : [{ where: 'the reply', value: expand(JSON.parse(JSON.stringify(reply))) }];
  const { findings, shown } = detect(documents, answers);
  // A test that looked at the wrong reply must not pass.
  if (!shown) throw new Error('none of the questions are in this reply');
  // One question proves little, but a field called "correct" that points at its answer should not pass.
  const small = unsure({ findings, shown });
  return findings.filter((f) => f.level === 'leak' || f.level === 'mismatch' || small.includes(f));
}
