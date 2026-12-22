import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import type { Display } from '../../format/display.ts';
import { mapStatus, planFrom } from '../../examples/adapters/tea-stand/map.ts';
import type { PlanPart, StatusRecord } from '../../examples/adapters/tea-stand/map.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-plan-'));
const home = join(dir, 'home');
mkdirSync(home);
// No case here asserts "late" or a deadline, so the copy has the clock lifted.
const copy = testCopy(script, join(dir, 'bin'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fixtureText = readFileSync(new URL('../../examples/adapters/tea-stand/fixtures/status.json', import.meta.url), 'utf8');
const record = JSON.parse(fixtureText) as StatusRecord;
// A made-up part, so cases (a)-(e) do not depend on the fixture; case (g) reads the shipped fixture.
const partOf = (): PlanPart => ({
  current: {
    id: 'first-cup',
    title: 'A customer orders one cup and Robin sees the order',
    steps: [
      { text: 'The menu board', done: true },
      { text: 'The order slip', done: true },
      { text: "Robin's order list", done: true },
      { text: 'Taking the money', done: false },
      { text: 'One order followed from slip to list', done: false },
    ],
  },
  upcoming: [
    { id: 'card-payments', title: 'Paying by card at the counter' },
    { id: 'pre-orders', title: 'Orders placed the day before' },
  ],
  someday: ['A loyalty card', 'A second stand at the market'],
});

let counter = 0;
function put(content: unknown): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, JSON.stringify(content));
  return file;
}
const verdict = (content: unknown) => {
  const r = runZsh(copy, ['--check', put(content), '--kind', 'display'], { path: fakes, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
};
type Loose = Record<string, unknown>;
// The courier's own eight keys, set to format 2, with the tea stand's plan.
const display = (): Display => ({ ...structuredClone(exampleDisplay), format: 2 }) as Display;
const withPlan = (): Loose => ({ ...display(), plan: planFrom(partOf()) });

describe('the optional plan key on format 2', () => {
  it('(a) a format-2 display with the tea stand plan passes', () => {
    expect(verdict(withPlan())).toBe('0 ok');
  });

  it('(b) a plan whose now is null passes', () => {
    const d = withPlan();
    (d.plan as Loose).now = null;
    expect(verdict(d)).toBe('0 ok');
  });

  it('(c) a plan on format 1 is refused as the display shape', () => {
    expect(verdict({ ...withPlan(), format: 1 })).toBe('1 refused display shape');
  });

  it('(d) a screened plan string is refused with its place', () => {
    const d = withPlan();
    ((d.plan as Loose).next as Loose[])[1]!.title = 'mail x@y.z please';
    expect(verdict(d)).toBe('1 refused plan.next[1].title email');
    const e = withPlan();
    ((e.plan as Loose).later as string[])[0] = 'ring 202 555 0143';
    expect(verdict(e)).toBe('1 refused plan.later[0] phone');
  });

  it('(e) an id place holds the id shape', () => {
    const d = withPlan();
    ((d.plan as Loose).now as Loose).id = 'Bad Id';
    expect(verdict(d)).toBe('1 refused plan.now.id shape');
  });

  it('(e2) the id shape holds in the next list too', () => {
    const d = withPlan();
    ((d.plan as Loose).next as Loose[])[0]!.id = 'Bad Id';
    expect(verdict(d)).toBe('1 refused plan.next[0].id shape');
  });

  it('(e3) a plan on format 3 or on a string "2" is refused as the display shape', () => {
    expect(verdict({ ...withPlan(), format: 3 })).toBe('1 refused display shape');
    expect(verdict({ ...withPlan(), format: '2' })).toBe('1 refused display shape');
  });

  it('(f) heavy and reworked stay refused, even on format 2', () => {
    expect(verdict({ ...display(), heavy: [] })).toBe('1 refused display shape');
    expect(verdict({ ...display(), reworked: [] })).toBe('1 refused display shape');
  });

  it('(g) the display mapStatus builds at format 2 from the shipped fixture passes', () => {
    const built = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-02T09:30:00Z' };
    const d = mapStatus(JSON.parse(fixtureText) as StatusRecord, built, 2);
    expect(verdict(d)).toBe('0 ok');
  });
});
