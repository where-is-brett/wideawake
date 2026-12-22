import { readFileSync } from 'node:fs';

const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const flat = squash(css);
const has = (text: string) => flat.includes(squash(text));
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1]!.split(',').map((s) => squash(s)),
  body: squash(m[2]!),
}));
const rulesFor = (selector: string) => rules.filter((r) => r.selectors.includes(selector));
const bodies = (selector: string) => rulesFor(selector).map((r) => r.body).join(' ');
const at = (text: string) => flat.indexOf(squash(text));

describe('tokens', () => {
  it('puts --danger and --on-accent in :root after --hair', () => {
    const root = /:root\s*\{([^{}]*)\}/.exec(css)![1]!;
    expect(root).toContain('--danger: #C9302C;');
    expect(root).toContain('--on-accent: #fff;');
    expect(root.indexOf('--hair')).toBeGreaterThan(-1);
    expect(root.indexOf('--danger')).toBeGreaterThan(root.indexOf('--hair'));
  });

  it('puts --shadow in :root right after --on-accent', () => {
    const root = /:root\s*\{([^{}]*)\}/.exec(css)![1]!;
    expect(squash(root)).toContain('--on-accent: #fff; --shadow: rgba(0, 0, 0, .18);');
  });

  it('carries no colour literal in the rules this piece adds', () => {
    const selectors = [
      '.role-primary', '.role-secondary', '.role-text', '.role-text.tone-trouble', '.tone-neutral', '.tone-trouble', '.vh',
      '.sheet:not(.chat)', '.sheet:not(.chat) .sheet-body', '.sheet:not(.chat) > .answer-bar', '.sheet.expanded:not(.chat)',
      '.sheet.expanded:not(.chat) .sheet-body', '.sheet:not(.chat) .scrim',
      '.back', '.back::before', '.run-head', '.run-head::after', '.run-head .run-bar', '.run-count', '.run-back', '.run-back::before',
      '.run-next::before', '.run-back[aria-disabled]::before', '.session-until', '.menu', '.menu-layer', '.menu [role="menuitem"]',
      '.held-line .held-undo',
      // the shared disabled group, the press layer and the reduced-motion press (first selector of each rule)
      '.role-primary:disabled', 'html', 'a', '.role-primary:active:not(:disabled):not([aria-disabled="true"])',
      'button.option:active:not(:disabled)', '.role-primary:active',
      // the older rules this piece rewrote; the notice rule's selector is split at its commas, so its last piece is used
      '.close', '.run', '.run-bar', '.copy', '.run-attention', '.attention-tag', '.composer .count.over', '.role-text)',
    ];
    for (const s of selectors) {
      const found = rulesFor(s);
      expect(found.length, s).toBeGreaterThan(0);
      for (const r of found) expect(r.body, s).not.toMatch(/#|rgba?\(/);
    }
  });

  it('uses var(--shadow) in .menu alone', () => {
    const users = rules.filter((r) => r.body.includes('var(--shadow)'));
    expect(users).toHaveLength(1);
    expect(users[0]!.selectors).toEqual(['.menu']);
  });

  it('keeps the red literal only in :root and .write-failed', () => {
    const without = css.replace(/:root\s*\{[^{}]*\}/, '').replace(/\.write-failed\s*\{[^{}]*\}/, '');
    expect(without).not.toMatch(/#C9302C/i);
    expect(bodies('.write-failed')).toMatch(/color: #C9302C/i);
  });

  it('uses --danger for the attention rule and the over-count', () => {
    expect(bodies('.run-attention')).toContain('var(--danger)');
    expect(bodies('.composer .count.over')).toContain('var(--danger)');
  });
});

describe('the three roles', () => {
  it('writes the primary role exactly, after .button', () => {
    expect(
      has(`.role-primary { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 50px; padding: 0 20px; border: 0; border-radius: 14px; background: var(--accent); color: var(--on-accent); font: inherit; font-size: 17px; font-weight: 600; letter-spacing: -.01em; line-height: 1.2; text-align: center; text-decoration: none; }`),
    ).toBe(true);
    expect(at('.button {')).toBeGreaterThanOrEqual(0);
    expect(at('.role-primary { display: flex;')).toBeGreaterThan(at('.button {'));
  });

  it('writes the secondary role exactly, after .button', () => {
    expect(
      has(`.role-secondary { display: flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 18px; border: 0; border-radius: 14px; background: var(--tint); color: var(--accent); font: inherit; font-size: 16px; font-weight: 600; line-height: 1.2; text-align: center; text-decoration: none; }`),
    ).toBe(true);
    expect(at('.button {')).toBeGreaterThanOrEqual(0);
    expect(at('.role-secondary { display: flex;')).toBeGreaterThan(at('.button {'));
  });

  it('writes the text role exactly, after .button', () => {
    expect(
      has(`.role-text { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 8px; border: 0; background: none; color: var(--accent); font: inherit; font-size: 17px; font-weight: 600; line-height: 1.2; text-decoration: none; }`),
    ).toBe(true);
    expect(at('.button {')).toBeGreaterThanOrEqual(0);
    expect(at('.role-text { display: inline-flex;')).toBeGreaterThan(at('.button {'));
  });

  it('writes the shared block exactly', () => {
    expect(
      has(`.role-primary:disabled, .role-secondary:disabled, .role-text:disabled,
.role-primary[aria-disabled="true"], .role-secondary[aria-disabled="true"], .role-text[aria-disabled="true"] { opacity: .4; }
.role-text.tone-trouble { color: var(--danger); }
@media (min-width: 1024px) {
  .role-primary { width: auto; min-width: 220px; min-height: 44px; font-size: 16px; }
}`),
    ).toBe(true);
  });

  it('writes the two tones exactly', () => {
    expect(rulesFor('.tone-neutral').map((r) => r.body)).toEqual(['color: var(--muted);']);
    expect(rulesFor('.tone-trouble').map((r) => r.body)).toEqual(['color: var(--danger); font-weight: 600;']);
  });

  it('writes the press layer exactly', () => {
    expect(
      has(`html { -webkit-tap-highlight-color: transparent; -webkit-text-size-adjust: 100%; }
a, button, .option { touch-action: manipulation; }
.role-primary, .role-secondary, .role-text, button.option { -webkit-user-select: none; user-select: none; transition: transform 100ms ease-out; }
.role-primary:active:not(:disabled):not([aria-disabled="true"]),
.role-secondary:active:not(:disabled):not([aria-disabled="true"]),
.role-text:active:not(:disabled):not([aria-disabled="true"]) { transform: scale(.97); }
button.option:active:not(:disabled) { transform: scale(.98); }
@media (prefers-reduced-motion: reduce) {
  .role-primary:active, .role-secondary:active, .role-text:active, button.option:active { transform: none; opacity: .6; }
}`),
    ).toBe(true);
  });

  it('adds no :hover rule', () => {
    expect(css).not.toContain(':hover');
  });
});

describe('a role on a notice button', () => {
  it('narrows the notice padding to buttons without a role', () => {
    expect(has('.notice .button:not(.role-primary, .role-secondary, .role-text) { padding: 6px 12px; }')).toBe(true);
    expect(has('.notice .button { padding: 6px 12px; }')).toBe(false);
  });
});

describe('the phone sheet', () => {
  it('writes both blocks exactly', () => {
    expect(
      has(`@media (max-width: 1023px) {
  .sheet:not(.chat) { padding-top: 12dvh; }
  .sheet:not(.chat) .sheet-body { flex: 0 1 auto; min-height: 0; max-height: none; padding-bottom: 20px; }
  .sheet:not(.chat) > .answer-bar { position: relative; flex: none; background: var(--card); }
  .sheet.expanded:not(.chat) { padding-top: 54px; }
  .sheet.expanded:not(.chat) .sheet-body { flex: 1 1 auto; height: auto; max-height: none; }
}`),
    ).toBe(true);
    expect(
      has(`@media (max-width: 1023px) and (max-height: 500px) {
  .sheet:not(.chat) { overflow-y: auto; padding-top: 24px; justify-content: flex-start; }
  .sheet:not(.chat) .scrim { position: fixed; }
  .sheet:not(.chat) .sheet-body { flex: none; overflow: visible; }
}`),
    ).toBe(true);
  });

  it('guesses no height for the bar', () => {
    expect(css).not.toContain('calc(199px');
    expect(css).not.toContain('calc(215px');
    expect(rulesFor('.run').length).toBeGreaterThan(0);
    expect(rulesFor('.sheet-body').length).toBeGreaterThan(0);
    expect(bodies('.run')).not.toMatch(/padding-bottom/);
    expect(bodies('.sheet-body')).not.toMatch(/padding-bottom/);
  });
});

describe('back links and close', () => {
  it('gives .back and .run-home a 44 px target and a chevron', () => {
    expect(
      has('.back, .run-home { display: inline-flex; align-items: center; gap: 6px; min-height: 44px; min-width: 44px; margin-block: -13px; }'),
    ).toBe(true);
    const chevron = bodies('.back::before');
    expect(rulesFor('.back::before').some((r) => r.selectors.includes('.run-home::before'))).toBe(true);
    expect(chevron).toContain('content: ""');
    expect(chevron).toContain('width: 8px');
    expect(chevron).toContain('height: 8px');
    expect(chevron).toContain('border-left: 2px solid currentColor');
    expect(chevron).toContain('border-bottom: 2px solid currentColor');
    expect(chevron).toContain('transform: rotate(45deg)');
  });

  it('gives .close a 44 px target and no chevron', () => {
    expect(bodies('.close')).toContain('min-height: 44px');
    expect(css).not.toMatch(/\.close::before/);
  });
});

describe('.vh', () => {
  it('hides a word visually', () => {
    expect(rulesFor('.vh').map((r) => r.body)).toEqual(['position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;']);
  });
});

describe("the run's head row", () => {
  it('is two lines: the first holds the list, count and chevrons, the second the bar, slot and control', () => {
    const head = bodies('.run-head');
    expect(head).toContain('display: flex');
    expect(head).toContain('flex-wrap: wrap');
    const breaker = bodies('.run-head::after');
    expect(breaker).toContain('flex: 0 0 100%');
    expect(breaker).toContain('order: 1');
    expect(bodies('.run-head .run-bar')).toContain('order: 2');
    expect(rulesFor('.run-head .run-bar').some((r) => r.selectors.includes('.run-head .session-until') && r.selectors.includes('.run-head .run-attention'))).toBe(true);
    expect(bodies('.run-count')).toContain('flex: 1 1 0');
    expect(bodies('.run-count')).toContain('text-align: center');
    expect(bodies('.run-bar')).toContain('flex: 1 1 0');
    const slot = bodies('.session-until');
    expect(slot).toContain('font-size: 13px');
    expect(slot).toContain('var(--muted)');
  });

  it('draws the chevrons at 44 x 44 with ::before', () => {
    const box = bodies('.run-back');
    expect(rulesFor('.run-back').some((r) => r.selectors.includes('.run-next'))).toBe(true);
    expect(box).toContain('width: 44px');
    expect(box).toContain('height: 44px');
    expect(box).toContain('background: none');
    const glyph = bodies('.run-back::before');
    expect(rulesFor('.run-back::before').some((r) => r.selectors.includes('.run-next::before'))).toBe(true);
    expect(glyph).toContain('content: ""');
    expect(glyph).toContain('width: 10px');
    expect(glyph).toContain('height: 10px');
    expect(glyph).toContain('border-left: 2px solid var(--accent)');
    expect(glyph).toContain('border-bottom: 2px solid var(--accent)');
    expect(bodies('.run-back::before')).toContain('transform: rotate(45deg)');
    expect(bodies('.run-next::before')).toContain('transform: rotate(-135deg)');
    const off = bodies('.run-back[aria-disabled]::before');
    expect(off).toContain('var(--muted)');
    expect(off).toContain('opacity: .4');
  });

  it('has no .run-nav rule and no .grab rule', () => {
    expect(css).not.toMatch(/\.run-nav/);
    expect(css).not.toMatch(/\.grab\b/);
  });
});

describe('More and its menu', () => {
  it('layers the menu at 13 and its layer at 12', () => {
    const menu = bodies('.menu');
    expect(menu).toContain('z-index: 13');
    expect(menu).toContain('width: 200px');
    expect(menu).toContain('max-height: 104px');
    expect(menu).toContain('background: var(--card)');
    expect(menu).toContain('border: 1px solid var(--hair)');
    expect(menu).toContain('border-radius: 14px');
    expect(menu).toContain('box-shadow');
    const layer = bodies('.menu-layer');
    expect(layer).toContain('z-index: 12');
    expect(layer).toContain('position: fixed');
    expect(layer).toContain('inset: 0');
    expect(layer).toContain('background: transparent');
  });

  it('draws the menu items at 44 px and 17 px', () => {
    const item = bodies('.menu [role="menuitem"]');
    expect(item).toContain('min-height: 44px');
    expect(item).toContain('font-size: 17px');
  });

  it('in the sheet head the slot takes the free space, so the slot, More and Close sit at the right', () => {
    const found = rulesFor('.sheet-head .session-until');
    expect(found.some((r) => r.body.includes('margin-left: auto'))).toBe(true);
  });
});

describe('the answering bar and the card lines (card.css)', () => {
  const card = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const cardFlat = squash(card);
  const cardHas = (text: string) => cardFlat.includes(squash(text));
  const cardRules = [...card.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!.split(',').map((s) => squash(s)),
    body: squash(m[2]!),
  }));
  const cardBodies = (selector: string) => cardRules.filter((r) => r.selectors.includes(selector)).map((r) => r.body).join(' ');

  it("writes the run's two phone blocks exactly", () => {
    expect(
      cardHas(`@media (max-width: 1023px) {
  main:has(> .run > .answer-bar .answer-rows):not(:has(.run-end)) { display: flex; flex-direction: column; min-height: 100dvh; padding-bottom: 0; }
  .run:has(.answer-rows) { padding-bottom: 0; flex: 1 0 auto; }
  .run > .answer-bar:has(.answer-rows) { position: sticky; bottom: 0; margin-top: auto; margin-inline: -16px; }
}`),
    ).toBe(true);
    expect(
      cardHas(`@media (max-width: 1023px) and (max-height: 500px) {
  .run > .answer-bar:has(.answer-rows) { position: static; }
}`),
    ).toBe(true);
  });

  it('keeps the bar capped and guesses no height for the page under it', () => {
    expect(card).not.toMatch(/padding-bottom:\s*calc\(/);
    expect(cardBodies('.answer-bar:has(.answer-rows)')).toBe(
      'box-sizing: border-box; max-height: calc(var(--answer-bar-max) + max(20px, env(safe-area-inset-bottom))); overflow-y: auto;',
    );
    expect(card).not.toMatch(/\.sheet:has\(\.answer-rows\)/);
  });

  it('carries no colour literal in the rules it adds', () => {
    const selectors = [
      '.answer-bar .status-line',
      '.answer-caption',
      '.declaration',
      '.declaration > *',
      '.options:has(.option.selected) .option.recommended:not(.selected)',
      'main:has(> .run > .answer-bar .answer-rows):not(:has(.run-end))',
      '.run:has(.answer-rows)',
      '.run > .answer-bar:has(.answer-rows)',
    ];
    for (const s of selectors) {
      const found = cardRules.filter((r) => r.selectors.includes(s));
      expect(found.length, s).toBeGreaterThan(0);
      for (const r of found) expect(r.body, s).not.toMatch(/#|rgba?\(/);
    }
    expect(cardRules.filter((r) => r.selectors.includes('.run > .answer-bar:has(.answer-rows)'))).toHaveLength(2);
  });

  it('draws the card status line at 15 px', () => {
    expect(cardBodies('.answer-bar .status-line')).toContain('font-size: 15px');
  });

  it('draws the caption at 13 px in --muted', () => {
    const caption = cardBodies('.answer-caption');
    expect(caption).toContain('font-size: 13px');
    expect(caption).toContain('color: var(--muted)');
  });

  it('draws the declaration lines at 15 px in --text, line height 1.35', () => {
    const declaration = cardBodies('.declaration');
    expect(declaration).toContain('font-size: 15px');
    expect(declaration).toContain('color: var(--text)');
    expect(declaration).toContain('line-height: 1.35');
  });

  it('drops the recommended ring once another option is picked', () => {
    expect(cardHas('.options:has(.option.selected) .option.recommended:not(.selected) { box-shadow: none; }')).toBe(true);
  });
});

describe('the session-kind card', () => {
  it('the label is 17 px weight 600 in the text colour, the name breaks inside its line, and no answer-line rule is left', () => {
    const label = rulesFor('.answer-label');
    expect(label.length).toBeGreaterThan(0);
    const labelBody = label.map((r) => r.body).join(' ');
    expect(labelBody).toContain('font-size: 17px');
    expect(labelBody).toContain('font-weight: 600');
    expect(labelBody).not.toMatch(/(^|[\s;])color:/);
    const name = rulesFor('.answer-at');
    expect(name.length).toBeGreaterThan(0);
    const nameBody = name.map((r) => r.body).join(' ');
    expect(nameBody).toContain('overflow-wrap: anywhere');
    expect(nameBody).toContain('min-width: 0');
    expect(nameBody).toContain('font-size: 17px');
    expect(nameBody).toContain('user-select: text');
    expect(nameBody).not.toContain('flex:');
    expect(nameBody).not.toContain('font-weight');
    expect(rules.filter((r) => r.selectors.some((s) => s.includes('.answer-line')))).toHaveLength(0);
    expect(css).not.toContain('.answer-line');
  });
});

describe('the held line and the old Chat row', () => {
  it('gives the held line Undo a 44 px target without growing the line', () => {
    expect(bodies('.held-line .held-undo')).toContain('padding-block: 13px; margin-block: -13px;');
  });

  it('has no .later button rule', () => {
    expect(css).not.toMatch(/\.later button/);
  });

  it('has no orphaned .later rule', () => {
    expect(css).not.toMatch(/\.later\s*[{,]/);
  });
});
