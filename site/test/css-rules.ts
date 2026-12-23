// Readers for the stylesheet tests: the rules of a sheet, and the contrast of a text colour over its backgrounds.
// Written as in golive-dark.test.ts.

export type Decls = Map<string, string>;
export type Rule = { selectors: string[]; decls: Decls; ctx: string[] };

/** A fixed colour in a value: hex, any colour function, or a named colour as a whole word. Never transparent, currentColor, inherit, none or CanvasText. */
export const FIXED =
  /#[0-9a-fA-F]{3,8}\b|(?<![\w-])(?:rgba?|hsla?|color-mix|oklch|oklab|lab|lch|hwb)\(|(?<![\w-])(?:white|black|red|green|blue|gray|grey|silver|orange|yellow|navy|maroon|purple)(?![\w-])/i;

/** Comments and @import lines dropped. */
export function strip(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import[^;]*;/g, '');
}

/**
 * The stylesheet's rules, nested at-rule blocks flattened; ctx lists the enclosing at-rule heads, outermost first.
 * It throws on what it would read wrongly: an at-rule other than @media and @keyframes (@import lines are dropped first),
 * a rule that sets one property twice, where only one of the two values would be seen, and a declaration that stands
 * directly in an at-rule.
 */
export function rulesOf(css: string): Rule[] {
  const src = strip(css);
  const out: Rule[] = [];
  let head = '';
  const stack: string[] = [];
  const refuse = (what: string): never => {
    throw new Error(`rulesOf cannot read: ${what.trim().replace(/\s+/g, ' ')}`);
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '{') {
      const opened = head.trim().replace(/\s+/g, ' ');
      // A declaration directly in an at-rule, before a rule of it.
      if (stack.at(-1)?.startsWith('@') && opened.includes(';')) refuse(opened);
      if (opened.startsWith('@') && !/^@(media|keyframes)\b/.test(opened)) refuse(opened);
      stack.push(opened);
      head = '';
    } else if (c === '}') {
      const sel = stack.pop() ?? '';
      const body = head;
      head = '';
      // A declaration directly in an at-rule, or an at-rule with no block, after the last rule of an at-rule block.
      if (sel.startsWith('@') && body.trim() !== '') refuse(body);
      if (!sel.startsWith('@') && body.trim() !== '') {
        const decls: Decls = new Map();
        for (const d of body.split(';')) {
          const at = d.indexOf(':');
          if (at <= 0) continue;
          const name = d.slice(0, at).trim();
          if (decls.has(name)) refuse(`${sel} sets ${name} twice`);
          decls.set(name, d.slice(at + 1).trim());
        }
        out.push({
          selectors: sel.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
          decls,
          ctx: stack.filter((s) => s.startsWith('@')),
        });
      }
    } else head += c;
  }
  // An at-rule with no block, after the last rule of the sheet.
  if (head.includes('@')) refuse(head);
  return out;
}

// Colour maths.
type RGBA = { r: number; g: number; b: number; a: number };

function parseColor(s: string): RGBA {
  const v = s.trim();
  let m = /^#([0-9a-fA-F]{3})$/.exec(v);
  if (m) {
    const h = m[1]!;
    return { r: parseInt(h[0]! + h[0]!, 16), g: parseInt(h[1]! + h[1]!, 16), b: parseInt(h[2]! + h[2]!, 16), a: 1 };
  }
  m = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(v);
  if (m) {
    const h = m[1]!;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  throw new Error(`not a plain colour: ${s}`);
}

const over = (top: RGBA, bottom: RGBA): RGBA => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});

const lin = (c: number) => {
  const x = c / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const lum = (c: RGBA) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);

/** WCAG contrast of text over background layers listed top to bottom; the last layer must be opaque. */
export function ratio(fg: string, ...layers: string[]): number {
  let bg = parseColor(layers[layers.length - 1]!);
  if (bg.a !== 1) throw new Error(`bottom layer is not opaque: ${layers[layers.length - 1]}`);
  for (let i = layers.length - 2; i >= 0; i--) bg = over(parseColor(layers[i]!), bg);
  const f = over(parseColor(fg), bg);
  const [hi, lo] = [lum(f), lum(bg)].sort((a, b) => b - a) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
