import { describe, expect, it } from 'vitest';
import { headLine, oneLine, plain, plainLong } from '../public/app/text.js';

const collapse = (s: string) => s.trim().replace(/\s+/g, ' ');

const ALL: string[] = [
  'Run `npm test` now',
  'a ``b`` c',
  'a **bold** b',
  'a __bold__ b',
  'an *odd* one',
  'an _odd_ one',
  '(*a*)',
  'snake_case and file_name.md',
  '2*3*4',
  'a * b * c',
  '2 ** 3 ** 4',
  '_private_var',
  'see [the notes](https://example.invalid/n) here',
  '[a](#/x)',
  'one ` tick',
  'a ** b',
  'x [y] (z)',
  'a _b',
  '<b>x</b> & "q" café',
  '**`x`**',
  '[**a**](#/b)',
  '***x***',
  '****x****',
  '``a``',
  'a `b\nc` d',
  'a **b\nc** d',
  'Done. Then more.',
  'Is it? Yes.',
  'Go! 3 left.',
  'First part\nSecond. Third.',
  'a\r\nb',
  'Building the intake form',
  'word '.repeat(1600),
  'Use e.g. the form. Then go.',
  'Version 1.5 ships. Next.',
  'Wait... Then go.',
  'Move **one**. Then `two`.',
  '  a \t b  ',
  '\n\nHello. World',
  '  \n ',
  '',
  '1. Build the form. 2. Test it.',
  'A. Smith wrote it. Then go.',
  'See Fig. 2 for it',
  '`x**2 + y**2`',
  '`handlers[key](event)`',
  '`__init__.py`',
  'src/**/*.ts and lib/**/*.js',
  'x**2 + y**2',
  '__init__.py',
  '**bold**',
  '__bold__',
  'a **one page** b',
  '(**note**)',
  '** a**',
  'x*y* z',
  'a**b**',
  '__ a__',
  '__x__.py',
  '**x**.py',
  '**.a**',
  '__-a__',
  'handlers[key](event)',
  '![diagram](#/d) here',
  '[a](b)[c](d)',
  'see [a](#/x)[c](#/y) now',
  '![a](b)![c](d)',
  'a[b](c)[d](e)',
  'site/test/*.test.ts and format/*.test.ts',
  'a/*.js, b/*.js',
  '`a/*.js` and `b/*.js`',
  '**Note:** read it',
  '**Done.** Next',
  '**42%** left',
  'foo()[0](x)',
  '`fn(a)[b](c)`',
];

describe('plain', () => {
  it('plain removes a backtick pair, keeping the words', () => {
    expect(plain('Run `npm test` now')).toBe('Run npm test now');
    expect(plain('a ``b`` c')).toBe('a b c');
  });

  it('plain removes ** and __ pairs', () => {
    expect(plain('a **bold** b')).toBe('a bold b');
    expect(plain('a __bold__ b')).toBe('a bold b');
  });

  it('plain removes single * and _ pairs at word edges', () => {
    expect(plain('an *odd* one')).toBe('an odd one');
    expect(plain('an _odd_ one')).toBe('an odd one');
    expect(plain('(*a*)')).toBe('(a)');
  });

  it('plain leaves word-inner and spaced marks as typed', () => {
    for (const t of ['snake_case and file_name.md', '2*3*4', 'a * b * c', '2 ** 3 ** 4', '_private_var', '** a**', 'x*y* z']) {
      expect(plain(t)).toBe(t);
    }
  });

  it('a link becomes its label, the target dropped', () => {
    expect(plain('see [the notes](https://example.invalid/n) here')).toBe('see the notes here');
    expect(plain('[a](#/x)')).toBe('a');
  });

  it('plain keeps the text inside a backtick pair exactly as typed', () => {
    expect(plain('`x**2 + y**2`')).toBe('x**2 + y**2');
    expect(plain('`handlers[key](event)`')).toBe('handlers[key](event)');
    expect(plain('`__init__.py`')).toBe('__init__.py');
  });

  it('plain gives ** and __ the word-edge guard of the single marks', () => {
    for (const t of ['src/**/*.ts and lib/**/*.js', 'x**2 + y**2', '__init__.py', 'handlers[key](event)', 'a**b**', '__ a__', '__x__.py', '**x**.py', '**.a**', '__-a__']) {
      expect(plain(t)).toBe(t);
    }
    expect(plain('**bold**')).toBe('bold');
    expect(plain('__bold__')).toBe('bold');
    expect(plain('a **one page** b')).toBe('a one page b');
    expect(plain('(**note**)')).toBe('(note)');
  });

  it('a single * just before a dot is a glob, not a mark', () => {
    expect(plain('site/test/*.test.ts and format/*.test.ts')).toBe('site/test/*.test.ts and format/*.test.ts');
    expect(plain('a/*.js, b/*.js')).toBe('a/*.js, b/*.js');
    expect(plain('`a/*.js` and `b/*.js`')).toBe('a/*.js and b/*.js');
    expect(plain('an *odd* one')).toBe('an odd one');
  });

  it('a closing ** may follow end punctuation inside the pair', () => {
    expect(plain('**Note:** read it')).toBe('Note: read it');
    expect(plain('**Done.** Next')).toBe('Done. Next');
    expect(plain('**42%** left')).toBe('42% left');
  });

  it('a link is not a link right after a closing bracket, but two adjacent links both go', () => {
    expect(plain('foo()[0](x)')).toBe('foo()[0](x)');
    expect(plain('`fn(a)[b](c)`')).toBe('fn(a)[b](c)');
    expect(plain('[a](b)[c](d)')).toBe('ac');
    expect(plain('![a](b)![c](d)')).toBe('ac');
  });

  it('two adjacent links both become their labels', () => {
    expect(plain('[a](b)[c](d)')).toBe('ac');
    expect(plain('see [a](#/x)[c](#/y) now')).toBe('see ac now');
    expect(plain('![a](b)![c](d)')).toBe('ac');
  });

  it('an adjacent link is still guarded after a raw one', () => {
    expect(plain('a[b](c)')).toBe('a[b](c)');
    expect(plain('a[b](c)[d](e)')).toBe('a[b](c)d');
  });

  it('an image becomes its label, the exclamation mark with it', () => {
    expect(plain('![diagram](#/d) here')).toBe('diagram here');
  });

  it('plain leaves an unpaired mark as typed', () => {
    for (const t of ['one ` tick', 'a ** b', 'x [y] (z)', 'a _b']) {
      expect(plain(t)).toBe(t);
    }
  });

  it('plain leaves angle brackets and other text', () => {
    const t = '<b>x</b> & "q" café';
    expect(plain(t)).toBe(t);
  });

  it('plain removes nested marks', () => {
    expect(plain('**`x`**')).toBe('x');
    expect(plain('[**a**](#/b)')).toBe('a');
    expect(plain('***x***')).toBe('x');
    expect(plain('****x****')).toBe('x');
  });

  it('no pair spans a line break', () => {
    expect(plain('a `b\nc` d')).toBe('a `b\nc` d');
    expect(plain('a **b\nc** d')).toBe('a **b\nc** d');
  });

  it('plain is idempotent', () => {
    for (const t of ALL) expect(plain(plain(t))).toBe(plain(t));
    expect(plain('')).toBe('');
  });
});

describe('oneLine', () => {
  it('oneLine cuts after the first sentence end followed by a capital or digit', () => {
    expect(oneLine('Done. Then more.')).toBe('Done.');
    expect(oneLine('Is it? Yes.')).toBe('Is it?');
    expect(oneLine('Go! 3 left.')).toBe('Go!');
  });

  it('oneLine cuts at the first line break', () => {
    expect(oneLine('First part\nSecond. Third.')).toBe('First part');
    expect(oneLine('a\r\nb')).toBe('a');
  });

  it('oneLine keeps a text with neither whole, however long', () => {
    expect(oneLine('Building the intake form')).toBe('Building the intake form');
    const long = 'word '.repeat(1600);
    expect(oneLine(long)).toBe(collapse(long));
    expect(oneLine(long)).toHaveLength(7999);
  });

  it('oneLine does not cut at e.g. the or 1.5', () => {
    expect(oneLine('Use e.g. the form. Then go.')).toBe('Use e.g. the form.');
    expect(oneLine('Version 1.5 ships. Next.')).toBe('Version 1.5 ships.');
  });

  it('oneLine does not cut after a list number or a one-letter initial', () => {
    expect(oneLine('1. Build the form. 2. Test it.')).toBe('1. Build the form.');
    expect(oneLine('A. Smith wrote it. Then go.')).toBe('A. Smith wrote it.');
  });

  it('oneLine still cuts after a short abbreviation (a named residual)', () => {
    expect(oneLine('See Fig. 2 for it')).toBe('See Fig.');
  });

  it('oneLine keeps an ellipsis whole', () => {
    expect(oneLine('Wait... Then go.')).toBe('Wait...');
  });

  it('oneLine removes marks before cutting', () => {
    expect(oneLine('Move **one**. Then `two`.')).toBe('Move one.');
  });

  it('oneLine trims and collapses white space first', () => {
    expect(oneLine('  a \t b  ')).toBe('a b');
    expect(oneLine('\n\nHello. World')).toBe('Hello.');
    expect(oneLine('  \n ')).toBe('');
    expect(oneLine('')).toBe('');
  });

  it('oneLine is always a prefix of plain, white space collapsed', () => {
    for (const t of ALL) expect(collapse(plain(t)).startsWith(oneLine(t))).toBe(true);
  });
});

// plainLong and headLine: the bounded input to the helpers above.
const SENT = 'Moving the **intake** form to `one page`, see [the notes](https://example.invalid/n) and _then_ the copy review. ';
const paragraphs = (n: number, size: number) =>
  Array.from({ length: n }, (_, i) => (SENT.repeat(Math.ceil(size / SENT.length)).slice(0, size - 10) + ` end ${i}`).trim()).join('\n');

describe('plainLong', () => {
  it('equals plain on every input of ALL', () => {
    for (const t of ALL) expect(plainLong(t)).toBe(plain(t));
  });

  it('equals plain on several paragraphs each under 2,000 characters, 8,000 characters in all', () => {
    const t = paragraphs(4, 1990);
    expect(t.length).toBeGreaterThan(7900);
    expect(t).toContain('**intake**');
    expect(plainLong(t)).toBe(plain(t));
    expect(plainLong(t)).not.toContain('**');
    const long = 'Move **a**.\n' + 'b '.repeat(900) + '`c`\n\n \n **d** x';
    expect(plainLong(long)).toBe(plain(long));
  });

  it('removes the marks of every piece of a long line', () => {
    const t = 'say **hi** ' + 'word '.repeat(1000) + '**end** `x`';
    expect(t.length).toBeGreaterThan(2000);
    expect(plainLong(t)).toBe('say hi ' + 'word '.repeat(1000) + 'end x');
  });

  it('keeps a pair that straddles a forced cut as typed, and removes a pair wholly inside a piece', () => {
    // The last white space within 2,000 characters falls inside the pair, so the pair is cut in two.
    const t = '**one** ' + 'w'.repeat(1980) + ' **bold wordsz' + 'z'.repeat(10) + '** tail **two**';
    expect(t.indexOf('**bold')).toBeLessThan(2000);
    expect(t.indexOf('wordsz')).toBeLessThan(2000);
    expect(t.indexOf('z**')).toBeGreaterThan(2000);
    const out = plainLong(t);
    expect(out).toContain('**bold ');
    expect(out).toContain('z**');
    expect(plain(t)).not.toContain('**bold');
    expect(out.startsWith('one w')).toBe(true);
    expect(out.endsWith('tail two')).toBe(true);
  });

  it('never cuts between the two halves of a surrogate pair', () => {
    const t = '\u{1F600}'.repeat(3000);
    expect(plainLong(t)).toBe(t);
  });
});

describe('headLine', () => {
  it('equals oneLine whenever the first sentence and its line end within the first 400 characters', () => {
    for (const t of ALL) if (t.length <= 400) expect(headLine(t)).toBe(oneLine(t));
    const tail = ' Then **more** words '.repeat(400);
    for (const first of ['Moving the **intake** form. Then more.\n', 'A short line\n', 'Is it? Yes.', 'x'.repeat(300) + '. Then']) {
      const t = first + tail;
      expect(oneLine(t).length).toBeLessThan(380);
      expect(headLine(t)).toBe(oneLine(t));
    }
  });

  it('gives a line of at most 400 characters for an 8,000-character line', () => {
    expect(headLine('word '.repeat(1600)).length).toBeLessThanOrEqual(400);
    expect(headLine('x'.repeat(8000)).length).toBeLessThanOrEqual(400);
    expect(headLine('\u{1F600}'.repeat(4000))).toBe('\u{1F600}'.repeat(200));
  });
});
