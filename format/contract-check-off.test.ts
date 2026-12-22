import { CHECK_OFF_COUNTS } from './contract.js';
import * as served from '../site/public/app/contract.js';

test("CHECK_OFF_COUNTS is false: the dashboard's own copy (section 16)", () => {
  expect(CHECK_OFF_COUNTS).toBe(false);
});

test('the served copy exports CHECK_OFF_COUNTS false too', () => {
  expect((served as { CHECK_OFF_COUNTS: unknown }).CHECK_OFF_COUNTS).toBe(false);
});
