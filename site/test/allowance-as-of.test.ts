// @vitest-environment happy-dom
import { exampleDisplay } from '../../format/example-display.ts';
import { renderTokens } from '../public/app/view-tokens.js';
import { renderHome } from '../public/app/view-home.js';

const state = (usage: unknown): never => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplay, usage },
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
}) as never;
const usage = (allowance: unknown) => ({ ...exampleDisplay.usage!, allowance });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The phone's local date and clock for an instant, built independently of the page's helpers.
const local = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}`;
};

describe('the Tokens allowance line says when the figure was taken', () => {
  it('reads "<n>% of the week · as of <date, time>" in local time, whole', () => {
    const at = '2026-11-20T09:07:00.000Z';
    const root = renderTokens(state(usage({ usedPercent: 42, at })));
    const line = root.querySelector('.allowance-line')!;
    expect(line.textContent).toBe(`42% of the week · as of ${local(at)}`);
    expect(line.textContent).toMatch(/^42% of the week · as of \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}$/);
    expect(root.textContent).not.toContain('Allowance unavailable');
  });

  it('gives the date even when the figure is from today', () => {
    const at = new Date(Date.now() - 60_000).toISOString();
    const line = renderTokens(state(usage({ usedPercent: 7, at }))).querySelector('.allowance-line')!;
    expect(line.textContent).toBe(`7% of the week · as of ${local(at)}`);
  });

  it('keeps the bar as before: a progressbar at the percent', () => {
    const root = renderTokens(state(usage({ usedPercent: 42, at: '2026-11-20T09:07:00.000Z' })));
    const bar = root.querySelector('.allowance [role="progressbar"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(bar.querySelector('.bar-fill')!.classList.contains('w-42')).toBe(true);
  });

  it('says "Allowance unavailable" only when there is no figure', () => {
    const root = renderTokens(state(usage(null)));
    expect(root.querySelector('.allowance-none')!.textContent).toBe('Allowance unavailable');
    expect(root.querySelector('.allowance-line')).toBeNull();
    expect(root.textContent).not.toContain('as of');
  });

  it('leaves Home unchanged: the percent alone, no time', () => {
    const at = '2026-11-20T09:07:00.000Z';
    const home = renderHome(state(usage({ usedPercent: 42, at })) as never, new Date('2026-12-02T12:00:00Z'));
    const entry = [...home.querySelectorAll('a')].find((a) => a.getAttribute('href') === '#/tokens')!;
    expect(entry.textContent).toContain('42%');
    expect(entry.textContent).not.toContain('as of');
  });
});
