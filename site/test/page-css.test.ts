import { readFileSync } from 'node:fs';

const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1]!.split(',').map((s) => s.trim()),
  body: m[2]!,
}));
const rulesFor = (selector: string) => rules.filter((r) => r.selectors.includes(selector));

describe('app.css holds', () => {
  it('styles the menu items as one look, Chat and Not now alike', () => {
    const itemRules = rulesFor('.menu [role="menuitem"]');
    expect(itemRules.length).toBeGreaterThan(0);
    expect(rulesFor('.later button')).toHaveLength(0);
  });

  it('marks held and reply rows quietly', () => {
    const held = rulesFor('.held-tag');
    expect(held.length).toBeGreaterThan(0);
    expect(held.some((r) => r.body.includes('var(--muted)'))).toBe(true);
    const reply = rulesFor('.reply-tag');
    expect(reply.some((r) => r.body.includes('var(--accent)') && r.body.includes('var(--tint)'))).toBe(true);
    const dim = rulesFor('[data-held="true"] .row-q');
    expect(dim.some((r) => /color:\s*var\(--muted\)/.test(r.body))).toBe(true);
  });

  it('draws a failure line in a red that passes contrast', () => {
    const line = rulesFor('.write-failed');
    expect(line.some((r) => /font-size:\s*13px/.test(r.body) && /color:\s*#C9302C/i.test(r.body))).toBe(true);
  });

  it('keeps the tags small capsules inside a column row', () => {
    for (const tag of ['.held-tag', '.reply-tag']) {
      const own = rulesFor(tag).map((r) => r.body).join(';');
      expect(own).toMatch(/align-self:\s*flex-start/);
      expect(own).toMatch(/border-radius:\s*999px/);
      expect(own).toMatch(/font-size:\s*12px/);
    }
  });

  it('groups the held tag with the group capsule in the sheet head', () => {
    const r = rulesFor('.sheet-head .held-tag');
    expect(r.some((x) => /margin-right:\s*auto/.test(x.body))).toBe(true);
  });

  it('ignores a comment placed before a rule', () => {
    expect(rulesFor('.menu [role="menuitem"]').length).toBeGreaterThan(0);
    expect(rules.every((r) => r.selectors.every((s) => !s.includes('/*')))).toBe(true);
  });

  it('draws his bubble and a reply bubble as Own.html does', () => {
    const mine = rulesFor('.msg.mine .bubble').map((r) => r.body).join(';');
    expect(mine).toMatch(/background:\s*var\(--accent\)/);
    expect(mine).toMatch(/color:\s*#fff/i);
    expect(mine).toMatch(/border-radius:\s*20px 20px 6px 20px/);
    expect(mine).toMatch(/max-width:\s*80%/);
    const reply = rulesFor('.msg.reply .bubble').map((r) => r.body).join(';');
    expect(reply).toMatch(/background:\s*var\(--bg\)/);
    expect(reply).toMatch(/border-radius:\s*20px 20px 20px 6px/);
  });

  it('puts the Unverified label on a line of its own, quiet', () => {
    const u = rulesFor('.unverified').map((r) => r.body).join(';');
    expect(u).toMatch(/display:\s*block/);
    expect(u).toMatch(/font-size:\s*12px/);
    expect(u).toMatch(/font-weight:\s*600/);
    expect(u).toMatch(/color:\s*var\(--muted\)/);
    expect(u).not.toMatch(/display:\s*none|visibility:\s*hidden|font-size:\s*0|opacity:\s*0/);
    for (const sel of ['.receipt', '.msg-meta']) {
      const own = rulesFor(sel).map((r) => r.body).join(';');
      expect(own).toMatch(/font-size:\s*12px/);
      expect(own).toMatch(/color:\s*var\(--muted\)/);
    }
  });

  it('keeps the composer usable on a phone', () => {
    const bar = rulesFor('.answer-bar').map((r) => r.body).join(';');
    const unprefixed = /(?<![-\w])backdrop-filter:\s*([^;]+)/;
    const blur = unprefixed.exec(bar)![1]!.trim();
    const composer = rulesFor('.composer').map((r) => r.body).join(';');
    expect(unprefixed.exec(composer)![1]!.trim()).toBe(blur);
    const field = rulesFor('.composer textarea').map((r) => r.body).join(';');
    expect(field).toMatch(/font-size:\s*16px/);
    expect(field).toMatch(/min-height:\s*44px/);
    expect(field).toMatch(/border-radius:\s*22px/);
    expect(field).toMatch(/max-height:/);
    expect(field).toMatch(/overflow-y:\s*auto/);
    expect(rulesFor('.send').map((r) => r.body).join(';')).toMatch(/height:\s*44px/);
  });

  it('hangs the settled look off the settled chat sheet', () => {
    expect(rules.some((r) => r.selectors.some((s) => s.startsWith('.sheet.chat.settled ')))).toBe(true);
    const all = rules.filter((r) => r.selectors.some((s) => /unverified|no-account-step/.test(s))).map((r) => r.body).join(';');
    expect(all).not.toMatch(/display:\s*none|visibility:\s*hidden|opacity:\s*0|font-size:\s*0/);
  });

  it('places the chat as the sheet at desktop width', () => {
    const raw = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const blocks: string[] = [];
    for (const m of raw.matchAll(/@media \(min-width: 1024px\)\s*\{/g)) {
      let depth = 1;
      let i = m.index! + m[0].length;
      const start = i;
      while (depth > 0 && i < raw.length) {
        if (raw[i] === '{') depth++;
        else if (raw[i] === '}') depth--;
        i++;
      }
      blocks.push(raw.slice(start, i - 1));
    }
    expect(blocks.length).toBeGreaterThan(0);
    for (const b of blocks) {
      for (const m of b.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (m[1]!.includes('.chat')) expect(m[2]).not.toMatch(/(?:^|[;\s])(position|width|max-width|left|right|top|bottom)\s*:/);
      }
    }
  });

  it('grows the field by CSS alone, up to its max-height', () => {
    const field = rulesFor('.composer textarea').map((r) => r.body).join(';');
    expect(field).toMatch(/field-sizing:\s*content/);
    expect(field).toMatch(/max-height:\s*140px/);
  });

  it('leaves room under the chat for the tallest composer, so the fixed line is never covered', () => {
    const px = (v: string) => [...v.matchAll(/(\d+(?:\.\d+)?)px/g)].reduce((n, m) => n + Number(m[1]), 0);
    const field = rulesFor('.composer textarea').map((r) => r.body).join(';');
    const maxField = Number(/max-height:\s*(\d+)px/.exec(field)![1]);
    const failLine = 3 * 18; // the longest failure line: three lines of 13px text on a phone
    const countLine = 16;
    const bar = rulesFor('.composer').map((r) => r.body).join(';');
    const barPadding = px(/padding:\s*([^;]+)/.exec(bar)![1]!);
    const need = maxField + failLine + countLine + barPadding;
    const pad = rules.filter((r) => r.selectors.includes('.sheet.chat .sheet-body')).map((r) => /padding-bottom:\s*([^;]+)/.exec(r.body)?.[1]).filter(Boolean);
    expect(pad.length).toBeGreaterThan(0);
    expect(px(pad[pad.length - 1]!)).toBeGreaterThanOrEqual(need);
  });

  it('keeps the safety line as large as the chat\'s other fixed lines', () => {
    const size = (sel: string) => Number(/font-size:\s*(\d+)px/.exec(rulesFor(sel).map((r) => r.body).join(';'))![1]);
    expect(size('.no-account-step')).toBeGreaterThanOrEqual(13);
    expect(size('.no-account-step')).toBeGreaterThanOrEqual(size('.sent-line'));
  });

  it('lets Send widen so Sending… is not clipped', () => {
    const send = rulesFor('.send').map((r) => r.body).join(';');
    expect(send).not.toMatch(/overflow:\s*hidden/);
    expect(send).not.toMatch(/(?:^|[;\s])width:\s*44px/);
    expect(send).toMatch(/min-width:\s*44px/);
    expect(send).toMatch(/white-space:\s*nowrap/);
  });

  it('keeps line breaks in a bubble but not in the label, and the label apart from the reply text', () => {
    expect(rulesFor('.bubble').map((r) => r.body).join(';')).toMatch(/white-space:\s*pre-wrap/);
    const label = rulesFor('.unverified').map((r) => r.body).join(';');
    expect(label).toMatch(/white-space:\s*normal/);
    const bubbleSize = Number(/font-size:\s*(\d+)px/.exec(rulesFor('.bubble').map((r) => r.body).join(';'))![1]);
    expect(Number(/font-size:\s*(\d+)px/.exec(label)![1])).toBeLessThan(bubbleSize);
    for (const r of rules.filter((x) => x.selectors.some((sel) => /\.msg\.reply[^,]*\.bubble|\.sheet\.chat[^,]*\.reply[^,]*\.bubble/.test(sel)))) {
      expect(r.body).not.toMatch(/(?<![-\w])color:\s*var\(--muted\)/);
      expect(r.body).not.toMatch(/font-size:\s*1[0-2]px/);
    }
  });

  it('really restyles the composer at desktop width, and places no chat rule there', () => {
    const raw = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const start = raw.search(/@media \(min-width: 1024px\)\s*\{/);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(raw.slice(start)).toMatch(/\.composer\s*\{[^}]*position:\s*static/);
  });
});
