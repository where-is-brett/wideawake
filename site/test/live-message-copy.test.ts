import { readFileSync } from 'node:fs';

it('the served copy is current', () => {
  const made = readFileSync(new URL('../../format/live-message.js', import.meta.url));
  const served = readFileSync(new URL('../public/app/live-message.js', import.meta.url));
  expect(served.equals(made)).toBe(true);
});
