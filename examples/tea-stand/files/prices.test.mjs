import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('every price is a whole number of pence above zero', () => {
  const prices = JSON.parse(fs.readFileSync(new URL('../site/prices.json', import.meta.url), 'utf8'));
  for (const [drink, pence] of Object.entries(prices)) assert.ok(Number.isInteger(pence) && pence > 0, drink);
});
