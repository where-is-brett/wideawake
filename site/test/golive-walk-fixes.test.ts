import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeWorld } from './harness/world.ts';

// The go-live walk's fixes. Each case reads the shipped files; nothing here draws a page.

type Rule = { selectors: string[]; decls: Map<string, string>; ctx: string[]; at: number };

/** Every rule in a stylesheet, with the @media heads around it, in source order. */
function rulesOf(text: string, at0 = 0): Rule[] {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  const walk = (s: string, ctx: string[]) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('{', i);
      if (open < 0) return;
      const head = s.slice(i, open).replace(/^[\s;]*(@import[^;]*;\s*)*/g, '').trim();
      let depth = 1;
      let j = open + 1;
      while (j < s.length && depth > 0) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
        j++;
      }
      const body = s.slice(open + 1, j - 1);
      if (head.startsWith('@')) walk(body, [...ctx, head]);
      else {
        const decls = new Map<string, string>();
        for (const d of body.split(';')) {
          const k = d.indexOf(':');
          if (k > 0) decls.set(d.slice(0, k).trim().toLowerCase(), d.slice(k + 1).trim());
        }
        // Commas inside :not(…) or :is(…) do not part selectors.
        const selectors: string[] = [];
        let depthP = 0;
        let cur = '';
        for (const c of head) {
          if (c === '(') depthP++;
          else if (c === ')') depthP--;
          if (c === ',' && depthP === 0) {
            selectors.push(cur);
            cur = '';
          } else cur += c;
        }
        selectors.push(cur);
        out.push({ selectors: selectors.map((x) => x.trim().replace(/\s+/g, ' ')), decls, ctx, at: at0 + out.length });
      }
      i = j;
    }
  };
  walk(src, []);
  return out;
}

const PUBLIC = 'site/public';
const appCss = readFileSync(join(PUBLIC, 'app.css'), 'utf8');
const slotPaths = [...appCss.matchAll(/@import url\('([^']+)'\)/g)].map((m) => join(PUBLIC, m[1]!));
// The slot files are @imported first, so their rules come before app.css's own.
const allRules: Rule[] = [];
for (const p of slotPaths) allRules.push(...rulesOf(readFileSync(p, 'utf8'), allRules.length));
allRules.push(...rulesOf(appCss, allRules.length));

function jsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? jsFiles(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : [],
  );
}

/** Every class list the app's JS writes as `class: '…'`, `class: \`…\`` or `className = '…'`, with `${…}` parts dropped. */
function classListsOf(sources: string[]): string[][] {
  const lists: string[][] = [];
  for (const src of sources)
    for (const m of src.matchAll(/(?:\bclass\s*:|\bclassName\s*=)\s*(['"`])((?:(?!\1)[^\\\n])*)\1/g)) {
      const words = m[2]!.replace(/\$\{[^}]*\}/g, ' ').trim().split(/\s+/).filter((w) => /^[a-z](?:[a-z0-9-]*[a-z0-9])?$/.test(w));
      if (words.length > 0) lists.push(words);
    }
  return lists;
}

const BARE = /^(?:\.[a-z][a-z0-9-]*)+$/;

/** A property as it resolves on an element with these classes at a phone width: unconditional bare-class rules only, the most specific then the last winning. */
function resolve(list: string[], prop: string, rules: Rule[] = allRules): string | undefined {
  let best: { spec: number; at: number; v: string } | undefined;
  for (const r of rules) {
    if (r.ctx.length > 0 || !r.decls.has(prop)) continue;
    for (const s of r.selectors) {
      if (!BARE.test(s)) continue;
      const cls = s.slice(1).split('.');
      if (!cls.every((c) => list.includes(c))) continue;
      const spec = cls.length;
      if (!best || spec > best.spec || (spec === best.spec && r.at >= best.at)) best = { spec, at: r.at, v: r.decls.get(prop)! };
    }
  }
  return best?.v;
}

/** True when the classes land in a box of a fixed pixel height that hides what overflows it. */
function clips(list: string[], rules: Rule[] = allRules): boolean {
  const height = resolve(list, 'height', rules);
  const overflow = resolve(list, 'overflow-y', rules) ?? resolve(list, 'overflow', rules);
  return height !== undefined && /^\d+(\.\d+)?px$/.test(height) && overflow !== undefined && /^(hidden|clip)\b/.test(overflow);
}

// Boxes that clip on purpose, each as the exact class list the app draws.
const CLIPPING_ON_PURPOSE = new Set(['vh', 'announcer', 'bar-track', 'bar-track thin', 'run-bar', 'day-col', 'stacked']);

describe('F6: no element lands in a fixed-height clipping box it was not made for', () => {
  const lists = classListsOf(jsFiles(join(PUBLIC, 'app')).map((p) => readFileSync(p, 'utf8')));

  it('the reader finds the class lists it claims, the switch screen\'s action row among them', () => {
    expect(lists.some((l) => l.join(' ') === 'screen-actions stacked')).toBe(true);
    expect(lists.some((l) => l.join(' ') === 'stacked')).toBe(true);
    expect(lists.some((l) => l.join(' ') === 'day-col')).toBe(true);
  });

  it('the resolver takes the more specific rule, then the later one', () => {
    const r = rulesOf('.a { height: 10px; overflow: hidden } .a.b { height: auto; overflow: visible } .c { height: 4px; overflow: hidden } .c { height: auto }');
    expect(clips(['a'], r)).toBe(true);
    expect(clips(['a', 'b'], r)).toBe(false);
    expect(clips(['c'], r)).toBe(false);
    expect(clips(['a', 'b'], rulesOf('.a.b { height: auto; overflow: visible } .a { height: 10px; overflow: hidden }'))).toBe(false);
    expect(rulesOf('.x:not(a, .b)::before, .y { c: d }')[0]!.selectors).toEqual(['.x:not(a, .b)::before', '.y']);
    expect(clips(['a'], rulesOf('@media (min-width: 1024px) { .a { height: 10px; overflow: hidden } }'))).toBe(false);
  });

  it('every class list that clips is one made to clip', () => {
    const wrong = [...new Set(lists.filter((l) => clips(l)).map((l) => l.join(' ')))].filter((k) => !CLIPPING_ON_PURPOSE.has(k));
    expect(wrong).toEqual([]);
  });

  it('the switch screen\'s action row is as tall as its buttons and shows them', () => {
    const row = ['screen-actions', 'stacked'];
    expect(resolve(row, 'height')).not.toMatch(/px$/);
    expect(resolve(row, 'overflow-y') ?? resolve(row, 'overflow')).not.toMatch(/^(hidden|clip)/);
  });
});

const cssFiles = [join(PUBLIC, 'app.css'), ...slotPaths];
const ICON = '/app/warning.svg';
const ICON_ON = ['.tone-trouble:not(button, .role-text)::before', '.write-failed::before', '.attention-tag::before', '.run-attention::before'];
const valOf = (sel: string, prop: string, ctx = '') => {
  let v: string | undefined;
  for (const r of allRules) if ((r.ctx.join(' | ') === ctx) && r.selectors.includes(sel) && r.decls.has(prop)) v = r.decls.get(prop);
  return v;
};

describe('F8: every image the CSS asks for is one the site\'s own policy lets it load', () => {
  const csp = /const CSP =\s*"([^"]+)"/.exec(readFileSync('site/src/headers.ts', 'utf8'))?.[1] ?? '';
  const imgSrc = /(?:^|;\s*)img-src ([^;]+)/.exec(csp)?.[1]?.trim().split(/\s+/) ?? [];
  const urlsIn = (text: string) =>
    [...text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]*))\s*\)/gi)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
  const urls = cssFiles.flatMap((p) => urlsIn(readFileSync(p, 'utf8')).map((u) => ({ p, u })));
  /** A url() the policy lets load: with img-src 'self' alone, only a path of this site. */
  const allowed = (u: string) => imgSrc.join(' ') === "'self'" && /^\/(?!\/)[A-Za-z0-9._/-]+$/.test(u);

  it('the Worker sends img-src \'self\' and nothing more (this case reads the policy; it does not change it)', () => {
    expect(imgSrc).toEqual(["'self'"]);
  });
  it('the reader finds url()s and refuses a data: one, an off-site one and a protocol-relative one', () => {
    expect(urls.length).toBeGreaterThan(0);
    expect(urlsIn(`a { mask: url("data:x,<svg xmlns='y'/>"); b: url('/a.svg'); c: url(/b.svg) }`)).toEqual(["data:x,<svg xmlns='y'/>", '/a.svg', '/b.svg']);
    expect(allowed('data:image/svg+xml,%3Csvg%3E')).toBe(false);
    expect(allowed('https://example.invalid/a.svg')).toBe(false);
    expect(allowed('//example.invalid/a.svg')).toBe(false);
    expect(allowed('/app/warning.svg')).toBe(true);
  });
  it('no CSS url() is a data: or off-site image', () => {
    expect(urls.filter((x) => !allowed(x.u)).map((x) => `${x.p}: ${x.u.slice(0, 40)}`)).toEqual([]);
  });
  it('every url() names a file the site serves', () => {
    for (const { u } of urls) expect(existsSync(join(PUBLIC, u)), u).toBe(true);
  });
  it('the warning icon is a plain SVG of the site: a viewBox, one path, no script, no link out', () => {
    const svg = readFileSync(join(PUBLIC, ICON), 'utf8');
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 16 16">/);
    expect(svg.match(/<path\b/g)?.length).toBe(1);
    // The path draws something: a move, then at least the triangle and the mark.
    const d = /<path\b[^>]*\sd="([^"]*)"/.exec(svg)?.[1] ?? '';
    expect(d).toMatch(/^M/);
    expect(d.match(/[Mm]/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(svg).not.toMatch(/<script|href|url\(|on[a-z]+=|<image|<foreignObject/i);
  });
  it('each red line\'s icon is that file, as mask and -webkit-mask, painted in the line\'s own colour', () => {
    for (const sel of ICON_ON) {
      expect(valOf(sel, 'mask'), sel).toBe(`url('${ICON}')`);
      expect(valOf(sel, '-webkit-mask'), sel).toBe(`url('${ICON}')`);
      expect(valOf(sel, 'background-color'), sel).toBe('currentColor');
    }
  });
  it('the harness serves the icon at that path as image/svg+xml, as the Worker\'s assets do', async () => {
    const w = await makeWorld({ answering: true });
    const res = await w.handle(new Request(`${w.origin('127.0.0.1:8123')}${ICON}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(await res.text()).toBe(readFileSync(join(PUBLIC, ICON), 'utf8'));
  });
});

describe('F1: Home\'s entry values fit whole at 320', () => {
  const NARROW = '@media (max-width: 359px)';
  it('at narrow widths an entry value is drawn at 13 px or more, and the tile gives it 10 px a side', () => {
    for (const sel of ['.entry-quiet', '.entry-note']) {
      const size = valOf(sel, 'font-size', NARROW);
      expect(size, sel).toMatch(/^\d+px$/);
      expect(Number.parseInt(size!, 10), sel).toBeGreaterThanOrEqual(13);
    }
    expect(valOf('.entries > .entry', 'padding-inline', NARROW)).toBe('10px');
  });
  it('a value never breaks inside a word', () => {
    for (const sel of ['.entry-quiet', '.entry-note']) expect(valOf(sel, 'overflow-wrap'), sel).toBe('normal');
    // No rule anywhere sets hyphenation on: the body's value would reach the tiles.
    const hyphenating = allRules.filter((r) => [...r.decls].some(([k, v]) => /^(-webkit-)?hyphens$/.test(k) && v !== 'none' && v !== 'manual'));
    expect(hyphenating.map((r) => r.selectors.join(', '))).toEqual([]);
  });
  it('at large text the tiles wrap onto a second row rather than a word running out of its tile', () => {
    expect(valOf('.entries', 'flex-wrap')).toBe('wrap');
    expect(valOf('.entries > .entry', 'min-width')).toBe('min-content');
  });
});

describe('F2 and F3: the back control in a page head sits at top left', () => {
  it('a page head\'s back link takes its own width, not the row\'s', () => {
    expect(valOf('.list-head > .back', 'align-self')).toBe('flex-start');
  });
  it('the list head is still a column, so that rule is the one that decides', () => {
    expect(valOf('.list-head', 'flex-direction')).toBe('column');
  });
});

describe('the dark day track: a quiet track the fill stands out from', () => {
  const DARK = '@media (prefers-color-scheme: dark)';
  const hex = (s: string) => {
    const m = /^#([0-9a-fA-F]{6})$/.exec(s.trim());
    if (!m) throw new Error(`not a hex colour: ${s}`);
    return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16));
  };
  const lum = (c: number[]) => {
    const [r, g, b] = c.map((x) => {
      const v = x / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [lum(hex(a)), lum(hex(b))].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  it('the ratio reader gives the known figure', () => {
    expect(ratio('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
  });
  // Ruled: the track is the quiet part. The fill stands out from it; the track only has to differ from the card.
  const darkVar = (name: string) => allRules.find((r) => r.ctx.join(' | ') === DARK && r.selectors.includes(':root'))?.decls.get(name);
  const colour = (v: string | undefined) => {
    const m = /^var\((--[a-z0-9-]+)\)$/.exec(v?.trim() ?? '');
    return m ? darkVar(m[1]!) : v;
  };
  it('in dark the blue fill is 3:1 or better against the empty track', () => {
    const track = colour(valOf('.day-col', 'background', DARK));
    const fill = colour(valOf('.day-fill', 'background', DARK) ?? valOf('.day-fill', 'background'));
    expect(track).toBeDefined();
    expect(fill).toBeDefined();
    expect(ratio(fill!, track!)).toBeGreaterThanOrEqual(3);
  });
  it('in dark the empty track is a fixed colour that differs from the dark card', () => {
    const track = colour(valOf('.day-col', 'background', DARK));
    const card = darkVar('--card');
    expect(track).toBeDefined();
    expect(track!.toLowerCase()).not.toBe(card!.toLowerCase());
    expect(ratio(track!, card!)).toBeGreaterThan(1);
  });
});
