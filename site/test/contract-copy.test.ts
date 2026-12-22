import { readFileSync } from 'node:fs';

test('the served copy is current', () => {
  const made = readFileSync(new URL('../../format/contract.js', import.meta.url));
  const served = readFileSync(new URL('../public/app/contract.js', import.meta.url));
  expect(served.equals(made)).toBe(true);
});
