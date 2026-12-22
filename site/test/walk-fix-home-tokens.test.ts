// @vitest-environment happy-dom
// Walk G3: Home's Tokens entry says what #/tokens shows. "Unavailable" ("Allowance unavailable" on #/tokens) when the page has figures but no
// allowance; "No figures yet" only when the page has none; the allowance itself when there is one.
import { exampleDisplay } from '../../format/example-display.ts';
import { renderHome } from '../public/app/view-home.js';
import { renderTokens } from '../public/app/view-tokens.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const state = (display: unknown) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
});
const entry = (display: unknown) => renderHome(state(display) as never, NOW).querySelector('a.entry[href="#/tokens"]')!;
const quiet = (display: unknown) => entry(display).querySelector('.entry-quiet')?.textContent ?? null;
const page = (display: unknown) => (renderTokens(state(display) as never) as Element).textContent ?? '';

const noAllowance = { ...exampleDisplay, usage: { ...exampleDisplay.usage!, allowance: null } };

describe("Home's Tokens entry (G3)", () => {
  it('says "Unavailable" when #/tokens has figures but no allowance, as the page says', () => {
    expect(page(noAllowance)).toContain('Allowance unavailable');
    expect(page(noAllowance)).not.toContain('No figures yet.');
    expect(quiet(noAllowance)).toBe('Unavailable');
    expect(entry(noAllowance).textContent).not.toContain('No figures yet');
  });

  it('says "No figures yet" only when #/tokens has none', () => {
    const none = { ...exampleDisplay, usage: null };
    expect(page(none)).toContain('No figures yet.');
    expect(quiet(none)).toBe('No figures yet');
  });

  it('shows the allowance, with no quiet line, when there is one', () => {
    const withAllowance = { ...exampleDisplay, usage: { ...exampleDisplay.usage!, allowance: { usedPercent: 42, at: '2026-12-02T08:00:00Z' } } };
    expect(quiet(withAllowance)).toBeNull();
    expect(entry(withAllowance).textContent).toContain('42%');
  });
});
