import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combinations, wrong } from '../grid/run.js';

test('the leaks it promises to catch are caught, and their safe twins are not accused', () => {
  // One in 15 here, evenly spread; `npm run grid` tries them all.
  const all = combinations().filter((_, i) => i % 15 === 0);
  assert.deepEqual(all.map(wrong).filter(Boolean), []);
});
