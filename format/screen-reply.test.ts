// What a reply of the chat may hold: looked for as strictly as screenText does, then a find is excused only where the
// whole of it lies in one of the agreed forms. Every name, number and address here is made up.
import { readFileSync } from 'node:fs';
import { findsOf, screenReply } from './screen-reply.ts';
import { TEXTS } from './screen-reply-texts.ts';
import { DATE_RE, EMAIL_RE, PHONE_RE, screenText } from './screen.ts';

const cp = (...points: number[]): string => String.fromCodePoint(...points);

/** The finds in the order they stand. */
const finds = (text: string) => [...findsOf(text)].sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1]);

// Put together from parts where the whole would have a shape that other scans look for.
const UUID = ['abcde111', '2222', '4333', '8444', '555566667abc'].join('-');
const HASH40 = '5e0b7c92a4' + 'd1f6083b2e' + '9c4a7d15f0' + '8612345678';
const HASH64 = HASH40 + 'a3f9c2d7e1b04568' + '90abcdef';
const body = (n: number): string => 'Ab+/12345678cD'.repeat(8).slice(0, n);
const sha = (bits: 256 | 384 | 512, n: number, pad: string): string => `sha${bits}-${body(n)}${pad}`;
const SHA256 = sha(256, 43, '=');
const SHA384 = sha(384, 64, '');
const SHA512 = sha(512, 86, '==');

it('has the lengths the rows below count on', () => {
  expect([UUID.length, HASH40.length, HASH64.length]).toEqual([36, 40, 64]);
});

describe('numbers: what passes now', () => {
  it.each([
    'desk.ts:1200-1400',
    'see mac/live/desk.ts:1200-1400, then',
    'a.swift:1-123456',
    'x.ts:123456-654321',
    '23-12-2026',
    '23 12 2026',
    '01-01-2000',
    '31 12 2049',
    '(23-12-2026)',
    'on 23-12-2026.',
    '20261223',
    'nightly20261223',
    'mobile20261223', // a date, plainly
    '20000101',
    '20491231',
    '2024-2026',
    '2024 2025 2026',
    '1766499600000',
    '1500000000000',
    '1999999999999',
    '0.123456789',
    UUID,
    `id ${UUID}.`,
    HASH40,
    `commit ${HASH40}`,
    HASH64,
    SHA256,
    SHA384,
    SHA512,
    'sha256-' + 'Ab/+12345678'.padEnd(43, 'x') + '=', // the plus is a letter of the line, not the start of a number
  ])('%s', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('numbers: what is still caught', () => {
  it.each([
    // lines of a file
    'tel:5550-0143',
    'x.ts:5550-0143',
    'x.ts:1200-1400-22',
    'x.ts:0400-1400',
    'x.ts:1200-0400',
    'x.ts:1234567-12',
    'x.ts:12-1234567',
    'x.abcdef:1200-1400',
    'x.TS:1200-1400',
    'ts:1200-1400',
    'x.ts: 1200-1400',
    'x.ts:1200 1400',
    // a day first
    '31-13-2026',
    '32-12-2026',
    '00-12-2026',
    '23-00-2026',
    '23-12-1999',
    '23-12-2050',
    '23-12 2026',
    '23-12-20261',
    '0400 23 12 2026',
    '23-12-2026 0400',
    '+23-12-2026',
    '23-12-2026 24-12-2026',
    // the same written together
    '12345678',
    '2026 1223',
    '20 26 12 23',
    '20261301',
    '20261232',
    '19991231',
    '20501231',
    '+20261223',
    '20261223 0400',
    '20261223 20261224',
    // years
    '2024-2026-0143',
    '2049 2050',
    '1999 2000',
    '+2024 2025',
    // milliseconds
    '+1766499600000',
    '1466499600000',
    '2066499600000',
    '17664996000',
    // decimals
    '3.0491570156',
    '10.123456789',
    // a UUID
    UUID.slice(0, 23),
    UUID.slice(0, 20),
    '12345678-1234-4609-8094-960500070040', // no letter
    UUID.toUpperCase(),
    `${UUID}-04000000`,
    // a hash
    'f0491570156',
    'a12345678',
    HASH40.slice(1),
    `${HASH40}a`,
    `${HASH64}a`,
    '1234567890'.repeat(4), // forty digits and no letter
    // an integrity line of another length, or unpadded
    sha(256, 42, '='),
    sha(256, 44, '='),
    sha(256, 43, ''),
    sha(384, 63, ''),
    sha(384, 65, ''),
    sha(512, 85, '=='),
    sha(512, 87, '=='),
    'sha1-' + body(27) + '=',
  ])('%s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('numbers: an excused form with one digit more on a side', () => {
  // A decimal below 1 has no row for a digit after it: with one more it is still a decimal below 1.
  it.each([
    ['lines of a file, before', 'x.ts:1123456-654321'],
    ['lines of a file, after', 'x.ts:123456-6543211'],
    ['day first, before', '123-12-2026'],
    ['day first, after', '23-12-20261'],
    ['day first with spaces, before', '123 12 2026'],
    ['day first with spaces, after', '23 12 20261'],
    ['written together, before', '120261223'],
    ['written together, after', '202612231'],
    ['years, before', '12024-2026'],
    ['years, after', '2024-20261'],
    ['milliseconds, before', '11766499600000'],
    ['milliseconds, after', '17664996000001'],
    ['a decimal, before', '10.123456789'],
    ['a UUID, before', `1${UUID}`],
    ['a UUID, after', `${UUID}1`],
    ['a hash of 40, before', `1${HASH40}`],
    ['a hash of 40, after', `${HASH40}1`],
    ['a hash of 64, before', `1${HASH64}`],
    ['a hash of 64, after', `${HASH64}1`],
    ['sha256, before', `1${SHA256}`],
    ['sha256, after', `${SHA256}1`],
    ['sha384, before', `1${SHA384}`],
    ['sha384, after', `${SHA384}1`],
    ['sha512, before', `1${SHA512}`],
    ['sha512, after', `${SHA512}1`],
  ])('%s: %s', (_name, text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('a find that holds an excused form and more is caught whole', () => {
  it.each(['0400 23 12 2026', '23-12-2026 0400', '20261223 0400 000', '2024-2026-0143', '20261223 20261224'])('%s', (text) => {
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });
});

describe('the number of a person, however it is brought in', () => {
  const before = ['', 'tel:', ':', '(', '+', 'mobile', 'call ', 'x.ts:'];
  const numbers = [
    '0491570156',
    '0491 570 156',
    '0491-570-156',
    '0491.570.156',
    '202 555 0143',
    '202-555-0143',
    '202.555.0143',
    '5550-0143',
  ];
  // Two numbers with a dot have no form of their own: every row here has nine digits or more, or a dash or a space.
  it.each(before.flatMap((b) => numbers.map((n) => b + n)))('%s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });

  it.each(['(0491 570 156)', '+61 491 570 156', '+20 2612 2320', '+1 (416) 555-0188'])('%s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('numbers written with dots', () => {
  it.each([
    '202.555.0143',
    '+1.202.555.0143',
    '+1 202.555.0143',
    '1.202.555.0143',
    '0491.570.156',
    '+61.491.570.156',
    '+61 491.570.156',
    '04.00.00.00.00',
    '+33.4.00.00.00.00',
    '+33 4.00.00.00.00',
    'call 202.555.0143.',
    'mobile0491.570.156',
  ])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });

  it.each([
    '192.168.100.200',
    'at 192.168.100.200:8080',
    `version ${[4, 176, 0, 2].join('.')}`,
    'build 10.0.26100.4652',
    '23.12.2026',
    '1.234.567,89',
    'EUR 12.345.678,90',
  ])('passes: %s', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('a plus and a number in groups', () => {
  it.each([
    '+44 20.7946.0958',
    '+61 (0)491.570.156',
    '+44/20/7946/0958',
  ])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });

  it('is caught with more than fifteen digits behind it', () => {
    expect(screenReply('+44.20.79.46.09.58.11.22')).toBe('phone');
  });

  it.each(['+1.234.567,89', '+3.5', '+12.5 %', 'C++ 4.176.0', '400.000.000'])('passes: %s', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('what stays damaged, on purpose', () => {
  it.each([
    'lines 1020-1043',
    '12345678 bytes',
    '16 000 000 bytes',
    'ports 3000 8080',
    '10 20 30 40 50',
    '1 2 3 4 5 6 7 8',
    '(1) (2) (3) (4) (5) (6) (7) (8)',
    'id 400000000001',
    'ISBN 978-0-00-000000-2',
    'commit 12345678',
    '2345-6789',
  ])('%s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('addresses: what passes now', () => {
  it.each([
    'vitest@5.0.0',
    'actions/checkout@v4.2.0',
    '@types/node@26.0.0',
    'lantern@1.2',
    'lantern@4.2.0-beta.1',
    'npm i vitest@5.0.0.',
    '(vitest@5.0.0)',
    "'vitest@5.0.0',",
    'node_modules/@types/node/index.d.ts',
    'git@host.example:owner/repo.git',
    'git@host.example/owner/repo.git',
    '(git@host.example:owner/repo.git)',
    'someone@example/.test', // no address, though a reader could make one of it
  ])('%s', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('addresses: what is still caught', () => {
  it.each([
    'someone@1.2-mail.test',
    'someone@4.example.test',
    'someone@192.168.1.1',
    `someone@${[1, 2, 3, 4].join('.')}`,
    'someone@example.test/path',
    'git@example.test',
    'git@example.test:22',
    'git@host.example/owner',
    'digit@example.test:owner/x',
    'digit@host.example:owner/repo.git',
    'someone@example.test',
    '(someone@example.test)',
    '<someone@example.test>',
    'mailto:someone@example.test',
    'write to someone@example.test.',
  ])('%s', (text) => {
    expect(screenReply(text)).toBe('email');
  });

  // The look for an address takes a run at a time, so one that is excused must not carry a second one out with it.
  it.each([
    'vitest@5.0.0,someone@example.test',
    'node_modules/@types/x.d,someone@example.test',
    'a@b/c.d,someone@example.test',
    'git@host.example:owner/repo.git,someone@example.test',
    'x@1.2.3@example.test',
    'node_modules/@types/node/index.d.ts:someone@example.test',
  ])('behind or beside an excused one: %s', (text) => {
    expect(screenReply(text)).toBe('email');
    // A find takes the name in front of the last at sign, whole or in part.
    const at = text.lastIndexOf('@');
    expect(findsOf(text).some((f) => f.kind === 'address' && f.span[0] < at && f.span[1] >= at)).toBe(true);
  });

  it('looks for a number in an excused address all the same', () => {
    expect(screenReply('git@host.example:owner/0491570156')).toBe('phone');
  });
});

describe('where the finds stand', () => {
  it.each([
    ['call 202 555 0143 now', [{ kind: 'number', span: [5, 17] }]],
    ['+1 (416) 555-0188', [{ kind: 'number', span: [0, 17] }]],
    ['call 202.555.0143 now', [{ kind: 'number', span: [5, 17] }]],
    ['+61 491.570.156', [{ kind: 'number', span: [0, 15] }]],
    ['on 2026-12-23 0491 570 156', [{ kind: 'number', span: [14, 26] }]],
    ['write someone@example.test now', [{ kind: 'address', span: [6, 26] }]],
    [
      'someone@example.test or 202 555 0143',
      [
        { kind: 'address', span: [0, 20] },
        { kind: 'number', span: [24, 36] },
      ],
    ],
    ['desk.ts:1200-1400 and 202 555 0143', [{ kind: 'number', span: [22, 34] }]],
    ['asked 2026-11-27, landed 2026-12-02', []],
    ['nothing to find', []],
  ])('%s', (text, want) => {
    expect(finds(text)).toEqual(want);
  });
});

describe('screenReply', () => {
  it('says email before phone, as screenText does', () => {
    expect(screenReply('202 555 0143 someone@example.test')).toBe('email');
  });

  it.each([
    ['full-width digits', cp(0xff12, 0xff10, 0xff12, 0x3000, 0xff15, 0xff15, 0xff15, 0x3000, 0xff10, 0xff11, 0xff14, 0xff13), 'phone'],
    ['a full-width at sign', `someone${cp(0xff20)}example.test`, 'email'],
    ['narrow spaces', `202${cp(0x202f)}555${cp(0x202f)}0143`, 'phone'],
    ['full-width dots', `202${cp(0xff0e)}555${cp(0xff0e)}0143`, 'phone'],
  ])('looks at the normal form: %s', (_name, text, rule) => {
    expect(screenReply(text)).toBe(rule);
  });

  it('gives every approved case of screenText the same answer', () => {
    const cases = JSON.parse(readFileSync(new URL('./screen-cases.json', import.meta.url), 'utf8')) as { text: string; rule: string | null }[];
    expect(cases.filter((c) => screenReply(c.text) !== c.rule).map((c) => JSON.stringify(c.text))).toEqual([]);
  });
});

describe('the 58 harmless texts', () => {
  it('are 58: 47 pass whole and 11 stay damaged', () => {
    expect(TEXTS.length).toBe(58);
    expect(new Set(TEXTS.map((t) => t.text)).size).toBe(58);
    expect(TEXTS.filter((t) => t.becomes === 'whole').length).toBe(47);
  });

  // A key is no business of this look: its one row passes here.
  it.each(TEXTS.map((t) => [t.text, t.becomes] as const))('%s: %s', (text, becomes) => {
    expect(screenReply(text)).toBe(becomes === 'number' ? 'phone' : null);
  });
});

// Writing made to be missed. Digits, marks and signs outside ASCII are made from their code points.

/** The digits of an ASCII text, each in the script whose zero is given; everything else as it stands. */
const inScript = (zero: number, text: string): string => text.replace(/[0-9]/g, (d) => cp(zero + Number(d)));
const ARABIC = 0x660;
const PERSIAN = 0x6f0;
const DEVANAGARI = 0x966;
/** Two units each, and left as they are by the normal form. */
const OSMANYA = 0x104a0;
/** The second of five runs of ten that stand together, so a digit's value is not its place from the first. */
const DOUBLE_STRUCK = 0x1d7d8;
const SCRIPTS: [string, number][] = [
  ['Arabic-Indic', ARABIC],
  ['Persian', PERSIAN],
  ['Devanagari', DEVANAGARI],
  ['two units each', OSMANYA],
  ['a later run of ten', DOUBLE_STRUCK],
];
const ACUTE = cp(0x301);
const KEYCAP = cp(0xfe0f, 0x20e3);
const BELOW = cp(0x323);
const MINUS = cp(0x2212);
const STOP = cp(0x3002);
const HALF_STOP = cp(0xff61);
const marked = (text: string, mark = ACUTE): string => text.replace(/\p{Nd}/gu, (d) => d + mark);

describe('written with slashes', () => {
  it.each([
    '202/555/0143',
    '0491/570/156',
    '04/00/00/00/00',
    '+1 202/555/0143',
    '+1-202/555/0143',
    '+1/202/555/0143',
    '+61 491/570/156',
    '+33 4/00/00/00/00',
    '+33/4/00/00/00/00',
  ])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });

  it.each(['12/23/2026', '12/40 done, 3/5 left', '2026/12/23', 'Version 10.20.30 is out', 'codes 200 404 2026-12-23'])('passes: %s', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('the three forms with their separators mixed', () => {
  it.each([
    '202/555.0143',
    '202.555-0143',
    '202.555 0143',
    '202-555/0143',
    '0491/570 156',
    '0491.570/156',
    '04.00/00-00 00',
    '+61 491/570.156',
  ])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });

  it.each(['/100/200/3000', 'see 100/200.3000'])('stays damaged: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

const JOINER = cp(0x200d);
const PICTURE = cp(0xfe0f);

describe('written with a sign that joins or shows as a picture', () => {
  it.each([
    ['the joiner between digits', [...'2025550143'].join(JOINER)],
    ['the picture sign between digits', [...'2025550143'].join(PICTURE)],
    ['the joiner in a number with dots', `202${JOINER}.555${JOINER}.0143`],
    ['the picture sign after a plus', `+${PICTURE}44 20.7946.0958`],
    ['the joiner between a digit and its mark', `20255501${JOINER}${ACUTE}43`],
  ])('is caught: %s', (_name, text) => {
    expect(screenReply(text)).toBe('phone');
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });

  it.each([
    ['the joiner', `robin${JOINER}@${JOINER}example${JOINER}.${JOINER}invalid`],
    ['the picture sign', `robin${PICTURE}@${PICTURE}example${PICTURE}.${PICTURE}invalid`],
  ])('is caught in an address: %s', (_name, text) => {
    expect(screenReply(text)).toBe('email');
    expect(finds(text)).toEqual([{ kind: 'address', span: [0, text.length] }]);
  });

  // Read without them these hold no address, and screenText finds one: it stays found.
  it.each([`a@${JOINER}.test`, `robin@example.${PICTURE}`])('stays caught where only the sign makes the address whole: %j', (text) => {
    expect(screenReply(text)).toBe('email');
  });

  // The address is excused only where it reads as a version without the sign and with it.
  it('is read without them by the form that excuses, too', () => {
    expect(screenReply(`vitest@5.0.0${JOINER}`)).toBe('email');
  });

  it('passes in a harmless text with an emoji of two joined', () => {
    const text = `${cp(0x1f469)}${JOINER}${cp(0x1f4bb)} landed it ${cp(0x2764)}${PICTURE} on 2026-12-23, 3 files`;
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('a decimal below 1 is one only with a full stop as its point', () => {
  it.each([
    ['the ideographic full stop', `0${STOP}412345678`],
    ['its half width', `0${HALF_STOP}412345678`],
    ['a full-width full stop', `0${cp(0xff0e)}412345678`],
    ['a small full stop', `0${cp(0xfe52)}412345678`],
    ['a leader of one dot', `0${cp(0x2024)}412345678`],
  ])('is caught: %s', (_name, text) => {
    expect(screenReply(text)).toBe('phone');
  });

  it.each(['0.412345678', `${inScript(ARABIC, '0')}.${inScript(ARABIC, '123456789')}`])('passes: %j', (text) => {
    expect(screenReply(text)).toBeNull();
  });
});

describe('written with the minus sign', () => {
  it.each([`202${MINUS}555${MINUS}0143`, `+1${MINUS}202${MINUS}555${MINUS}0143`])('is caught: %j', (text) => {
    expect(screenReply(text)).toBe('phone');
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });

  it.each([`${MINUS}12`, `5${MINUS}3`, `2024${MINUS}2026`])('passes: %j', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('written in the digits of another script', () => {
  describe.each(SCRIPTS)('%s', (_name, zero) => {
    it.each(['2025550143', '202 555 0143', '+1 202 555 0143', '+44 20.7946.0958', '+91/002/555/0143', '202.555.0143'])('is caught: %s', (ascii) => {
      const text = inScript(zero, ascii);
      expect(screenReply(text)).toBe('phone');
      expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
    });

    it.each(['20261223', '23-12-2026', '23 12 2026', '2026-12-23', '2024-2026', '1766499600000', '0.123456789'])('passes: %s', (ascii) => {
      const text = inScript(zero, ascii);
      expect(screenReply(text)).toBeNull();
      expect(findsOf(text)).toEqual([]);
    });
  });

  it('is caught with two scripts and ASCII mixed in one number', () => {
    const text = `${inScript(ARABIC, '202')} 555 ${inScript(DEVANAGARI, '0143')}`;
    expect(screenReply(text)).toBe('phone');
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });

  it('reads every digit of every script as the digit it is', () => {
    const wrong: string[] = [];
    let zeros = 0;
    // Each run of decimal digits is whole tens, from its zero on.
    for (let point = 0, run = 0; point <= 0x10ffff; point++) {
      if (!/\p{Nd}/u.test(cp(point))) {
        run = 0;
        continue;
      }
      if (run++ % 10 !== 0) continue;
      zeros++;
      // A date written together passes only if every digit in it has its value; other digits are caught.
      if (findsOf(inScript(point, '20261223')).length !== 0) wrong.push(`date ${point.toString(16)}`);
      if (findsOf(inScript(point, '19876504')).length !== 1) wrong.push(`number ${point.toString(16)}`);
    }
    expect(wrong).toEqual([]);
    expect(zeros).toBeGreaterThan(60);
  });
});

describe('written with marks on the digits', () => {
  it.each([
    marked('2025550143'),
    marked('2025550143', KEYCAP),
    marked('2025550143', ACUTE + BELOW),
    marked('202 555 0143'),
    marked('+1 202/555/0143'),
    marked('+44 20.7946.0958'),
    marked(inScript(DEVANAGARI, '+91 002 555 0143')),
  ])('is caught: %j', (text) => {
    expect(screenReply(text)).toBe('phone');
    expect(finds(text)).toEqual([{ kind: 'number', span: [0, text.length] }]);
  });

  it.each([`1${ACUTE}`, marked('20261223'), marked('23-12-2026')])('passes: %j', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

describe('where a number written to be missed stands', () => {
  it.each([
    ['with marks: the last digit takes its mark', `call ${marked('2025550143')} now`, [5, 25]],
    ['in two units each', `call ${inScript(OSMANYA, '2025550143')} now`, [5, 25]],
    ['in two units each, with marks', `call ${marked(inScript(OSMANYA, '2025550143'))} now`, [5, 35]],
    ['behind a date in two units each', `${inScript(OSMANYA, '2026-12-23')} 0491 570 156`, [19, 31]],
  ] as [string, string, [number, number]][])('%s', (_name, text, span) => {
    expect(finds(text)).toEqual([{ kind: 'number', span }]);
  });
});

describe('written with another sign for the dot of an address', () => {
  it.each([`robin@example${STOP}invalid`, `robin@example${HALF_STOP}invalid`, `(robin@example${STOP}invalid)`])('is caught: %j', (text) => {
    expect(screenReply(text)).toBe('email');
    expect(finds(text)).toEqual([{ kind: 'address', span: [0, text.length] }]);
  });

  it.each([`done${STOP}`, `done${HALF_STOP}`, `see example${STOP}invalid`, `ask robin${STOP} then`, `npm i vitest@5.0.0${STOP}`])('passes: %j', (text) => {
    expect(screenReply(text)).toBeNull();
    expect(findsOf(text)).toEqual([]);
  });
});

/** Mulberry32: the same numbers for the same seed, so that a failure can be repeated. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The forms, written a second time and simply. Numbers and addresses are asked apart, as they are looked for apart.
const DAY = '(?:0[1-9]|[12]\\d|3[01])';
const MONTH = '(?:0[1-9]|1[0-2])';
const YEAR = '20[0-4]\\d';
const NUMBER_FORMS = {
  lines: /[A-Za-z0-9_]\.[a-z]{1,5}:[1-9]\d{0,5}-[1-9]\d{0,5}(?![\d-])/g,
  // The group round \1 keeps the year's first digits from being read as part of its number.
  dayFirst: new RegExp(`(?<![\\d+])${DAY}([- ])${MONTH}(?:\\1)${YEAR}(?!\\d)`, 'g'),
  uuid: /(?<![0-9A-Za-z])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9A-Za-z])/g,
  hash: /(?<![0-9A-Za-z])(?:[0-9a-f]{64}|[0-9a-f]{40})(?![0-9A-Za-z])/g,
  integrity: /(?<![0-9A-Za-z])sha(?:256-[A-Za-z0-9+/]{43}=|384-[A-Za-z0-9+/]{64}|512-[A-Za-z0-9+/]{86}==)/g,
  together: new RegExp(`(?<![\\d+])${YEAR}${MONTH}${DAY}(?!\\d)`, 'g'),
  years: new RegExp(`(?<![\\d+])${YEAR}(?:[- ]${YEAR})+(?!\\d)`, 'g'),
  milliseconds: /(?<![\d+])1[5-9]\d{11}(?!\d)/g,
  decimal: /(?<![\d.])0\.\d+/g,
  stamp: /(?<![\d+A-Za-z])(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[-_T](?:[01]\d|2[0-3])(?:[0-5]\d){1,2}Z?(?![0-9A-Za-z])/g,
};
/** A clock time, which is no part of a number. */
const CLOCK = /(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?![\d:])/g;
const ADDRESS_FORMS = {
  version: /[^\s@]*@[\^~]?v?\d+(?:(?:\.\d+){1,2}|(?:\.\d+)?\.x)(?:-[a-z]+\d*(?:\.\d+)?)?(?:(?:\/[\w~-]+)*\/(?:[\w~.-]*\.(?:js|mjs|cjs|ts|css|json|html|wasm|svg)(?:\.map)?|[\w~-]+))?/g,
  slash: /[^\s@]*@[^\s@./]*\/[^\s@]*/g,
  git: /(?<![A-Za-z0-9])git@[a-z0-9.-]+[:/][^\s@]*\/[^\s@]*/g,
};
type Span = [number, number];

/** Every match, also one that begins inside another: looked for again from behind its first at sign, or after its end. */
function every(re: RegExp, text: string): RegExpExecArray[] {
  const all = new RegExp(re.source, 'g');
  const out: RegExpExecArray[] = [];
  for (let m = all.exec(text); m; m = all.exec(text)) {
    out.push(m);
    const at = m[0].indexOf('@');
    if (at >= 0) all.lastIndex = m.index + at + 1;
  }
  return out;
}

/** Whether something screenText finds is not held whole by one match of one form. */
function outsideTheForms(text: string): boolean {
  const spans = (forms: Record<string, RegExp>, of: string): Span[] =>
    Object.values(forms).flatMap((re) => every(re, of).map((m): Span => [m.index, m.index + m[0].length]));
  const held = (forms: Span[], from: number, to: number): boolean => forms.some(([start, end]) => start <= from && to <= end);
  const addresses = spans(ADDRESS_FORMS, text);
  // These signs, at the end of a find or in front of `git@`, cannot be part of an address, so a find of an address may
  // reach past its form by them. No such allowance for a number.
  const addressHeld = (m: RegExpExecArray): boolean => {
    const tail = m[0].length - m[0].replace(/[)\]}>'"`,;:.!?]+$/, '').length;
    const before = /^[(<[{'"`]+(?=git@)/.exec(m[0])?.[0].length ?? 0;
    return held(addresses, m.index + before, m.index + m[0].length - tail);
  };
  if (every(EMAIL_RE, text).some((m) => !addressHeld(m))) return true;
  const plain = text.replace(DATE_RE, ' ').replace(CLOCK, ' ');
  const numbers = spans(NUMBER_FORMS, plain);
  // From the first digit: a bracket or a plus before it is no part of a form.
  return every(PHONE_RE, plain).some((m) => !held(numbers, m.index + m[0].search(/\d/), m.index + m[0].length));
}

describe('a million made-up numbers of each written form', () => {
  const next = random(20261223);
  const digits = (n: number): string => {
    let out = '';
    for (let i = 0; i < n; i++) out += Math.floor(next() * 10);
    return out;
  };
  const N = 1_000_000;
  // What can pass is what happens to be a date or two years. Of eight digits that is 50 * 12 * 31 in 10^8, which is
  // 186 in a million; two years are 50 * 50 in 10^8, which is 25. The bound is that and four times its root.
  it.each([
    ['eight digits together', () => digits(8), 241],
    ['4 4', () => `${digits(4)} ${digits(4)}`, 45],
    ['4-4', () => `${digits(4)}-${digits(4)}`, 45],
    ['2 2 4', () => `${digits(2)} ${digits(2)} ${digits(4)}`, 241],
    ['2 2 2 2', () => `${digits(2)} ${digits(2)} ${digits(2)} ${digits(2)}`, 0],
    ['nine digits', () => digits(9), 0],
    ['ten digits', () => `0${digits(9)}`, 0],
    ['3-3-4', () => `${digits(3)}-${digits(3)}-${digits(4)}`, 0],
    ['eleven digits after a plus', () => `+${digits(11)}`, 0],
    ['(2) 4 4', () => `(${digits(2)}) ${digits(4)} ${digits(4)}`, 0],
    ['04xx xxx xxx', () => `04${digits(2)} ${digits(3)} ${digits(3)}`, 0],
    ['ddd/ddd/dddd', () => `${digits(3)}/${digits(3)}/${digits(4)}`, 0],
    ['ddd/ddd.dddd', () => `${digits(3)}/${digits(3)}.${digits(4)}`, 0],
    ['ddd.ddd-dddd', () => `${digits(3)}.${digits(3)}-${digits(4)}`, 0],
    ['0ddd/ddd ddd', () => `0${digits(3)}/${digits(3)} ${digits(3)}`, 0],
    ['0dd/ddddddd', () => `0${digits(2)}/${digits(7)}`, 0],
    ['0dd.dddd.dddd', () => `0${digits(2)}.${digits(4)}.${digits(4)}`, 0],
  ] as [string, () => string, number][])('%s', (_name, make, most) => {
    let passed = 0;
    const outside: string[] = [];
    for (let i = 0; i < N; i++) {
      const text = `call ${make()}`;
      if (screenReply(text) !== null) continue;
      passed++;
      if (outsideTheForms(text)) outside.push(text);
    }
    expect(outside.slice(0, 5)).toEqual([]);
    expect(passed).toBeLessThanOrEqual(most);
  });
});

describe('random texts', () => {
  const PARTS = [
    '0400', '000', '143', '12', '23', '2026', '2024', '1223', '1', '0', '5', '12345678', '1766499600000',
    ' ', ' ', ' ', '-', '-', '-', '+', '(', ')', ':', '.', '.', ',', '/',
    'a', 'f', 'x.ts:', 'call ', '@', '@', 'git@', 'host.example', 'example.test', 'v', '1.2.3', UUID, HASH40,
  ];
  it('lets nothing pass that screenText does not, but what lies in one of the forms', () => {
    const next = random(1223);
    const outside: string[] = [];
    let excused = 0;
    for (let n = 0; n < 300_000; n++) {
      let text = '';
      const length = 1 + Math.floor(next() * 8);
      for (let i = 0; i < length; i++) text += PARTS[Math.floor(next() * PARTS.length)];
      if (screenText(text) === null || screenReply(text) !== null) continue;
      excused++;
      if (outsideTheForms(text)) outside.push(JSON.stringify(text));
    }
    expect(outside.slice(0, 5)).toEqual([]);
    expect(excused).toBeGreaterThan(1000);
  });
});

describe('the time it takes grows with the length of a text, not with its square', () => {
  const LONG = 15_500;
  const LIMIT_MS = 200;
  const filled = (part: string): string => part.repeat(Math.ceil(LONG / part.length)).slice(0, LONG);
  const PARTS = [
    // each form
    'desk.ts:1200-1400 ', 'a.b:1-', '23-12-2026 ', '23 12 ', '20261223', '2024 2025 ', '1766499600000 ', '0.123456789 ',
    `${UUID} `, `${UUID}-`, HASH40, `${HASH64} `, `${SHA256} `, 'sha512-', 'vitest@5.0.0 ', 'a@1.2.', 'node_modules/@types/node/index.d.ts ',
    'git@host.example:owner/repo.git ', 'git@a.b:/',
    // digits, dots, slashes and what else can be walked twice
    '1', '1 ', '1-', '1.', '.', '0.', '202.555.', '+1.', '/', 'a/', '@', 'a@', 'a@b/c.d,', '@a.', '+(', ' ', '+1/', '+(1)', '+1 ',
    // digits of other scripts, marks and the other signs
    inScript(ARABIC, '1'), inScript(OSMANYA, '1'), inScript(DOUBLE_STRUCK, '1'), ACUTE, `1${ACUTE}`, `1 ${ACUTE}`, MINUS, `1${MINUS}`, '202/555/', '1/',
    `a@b${STOP}`, JOINER, `1${JOINER}`, `1${PICTURE}`, `a@b.${JOINER}`, '202.555 ', '0400/000-', '00/00.', '+1-',
    // codes in brackets or from 00, numbers from a zero, brackets, addresses in links and between stars
    '00 ', '00', '0033 ', '(+1) ', '(+1)', '+1 / ', '030/', '030 / ', '02.02.', '01.02.2026 ', '(0', '(02)', '(202) ', '(202)',
    cp(0xb7), `1${cp(0x2022)}`, 'a@b/', 'a@~-_', 'a@1.2.3**', '**', '_', 'git@a.b:*', '*git@a.b',
  ];
  it.each(PARTS.flatMap((p) => [[p, filled(p)], [`x@ before ${p}`, `x@${filled(p)}`]]))('%j', (_name, text) => {
    let best = Infinity;
    for (let i = 0; i < 3 && best >= LIMIT_MS; i++) {
      const from = performance.now();
      screenReply(text);
      best = Math.min(best, performance.now() - from);
    }
    expect(best).toBeLessThan(LIMIT_MS);
  });
});

/** One find, and it is the whole text. */
function caughtWhole(text: string, kind: 'number' | 'address'): void {
  expect(screenReply(text)).toBe(kind === 'number' ? 'phone' : 'email');
  expect(finds(text)).toEqual([{ kind, span: [0, text.length] }]);
}

function passes(text: string): void {
  expect(screenReply(text)).toBeNull();
  expect(findsOf(text)).toEqual([]);
}

describe('an address in a link or in marks of markup', () => {
  it.each([
    'ana@<http://example.test|example.test>',
    'ana@http://example.test',
    'ana@](http://example.test)',
    'ana@<b>example</b>.test',
  ])('is caught: %s', (text) => caughtWhole(text, 'address'));

  it.each(['node_modules/@types/node/index.d.ts', 'someone@example/.test'])('passes: %s', passes);
});

describe('a date is one only with a real month and day and a year from 1900 to 2099', () => {
  it.each([
    '0491-57-01-56',
    '02-5550-01-43',
    '(02) 5550-01-43',
    '+47 0550-01-43',
    '+1 202 5550-01-43',
    '+44 20.7946.0958-23-12-2026',
  ])('is caught: %s', (text) => caughtWhole(text, 'number'));

  it.each(['1900-01-01', '2099-12-31'])('passes: %s', passes);

  it.each(['1899-12-31', '2100-01-01', '2026-00-12', '2026-13-12', '2026-12-00', '2026-12-32'])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('a country code in brackets or written 00, and a slash with a space on each side', () => {
  it.each([
    '(+33) 4.00.00.00.00',
    '(+44) 20.7946.0958',
    '(+61) 491.570.156',
    '0033 4.00.00.00.00',
    '0044 20.7946.0958',
    '0061 491.570.156',
    '0049/30/0550143',
    '+49 30 / 0550143',
    '+49 (30) / 0550143',
  ])('is caught: %s', (text) => caughtWhole(text, 'number'));

  it.each(['10:00 / 14:00', 'at 10:00 01.02.2026', 'at 10:00 192.168.100.200', 'v2.00 and 1.000.000'])('passes: %s', passes);
});

const FROM_ZERO = [
  '030/0550143',
  '030 / 0550143',
  '0221/4710143',
  '0491/57 01 56',
  '02.5550.0143',
  '02/5550/0143',
  '020.7946.0958',
  '07700.900.123',
  '07700.900123',
  '089.999.98.043',
];

describe('a number from a zero, in groups with a dot or a slash, nine digits or more', () => {
  it.each(FROM_ZERO)('is caught: %s', (text) => caughtWhole(text, 'number'));

  it.each(['Tel.030/0550143', 'Tel.0049 30 0550143', 'tel/030.055.0143'])('is caught behind a dot or a slash after a word: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });

  it.each([
    '01.02.2026 10:15',
    '01.02.2026 - 03.04.2026',
    '09/12/2026 08/01/2027',
    '02.5550.01', // eight digits
    '0.25 0.5 0.75 1.0',
  ])('passes: %s', passes);
});

describe('a slash with a space on one side', () => {
  it.each(['030 /0550143', '030/ 0550143', '+49 30 /0550143', '+49 30/ 0550143'])('is caught: %s', (text) => caughtWhole(text, 'number'));
});

describe('signs that show nothing or a blank', () => {
  const signs = [0x2800, 0x13430, 0x600, 0x110bd, 0x1d159, 0x200b, 0xad, 0x2060];
  it.each(signs.map((p) => [p.toString(16), cp(p)]))('are looked through in a number and in an address: U+%s', (_, sign) => {
    caughtWhole(['202', '555', '0143'].join(sign), 'number');
    caughtWhole(`robin@exa${sign}mple.invalid`, 'address');
  });
});

describe('a date with the month first, with slashes', () => {
  it.each(['01/15/2026 10:15', '09/30/2026 14:05', '01/15/2026-02/20/2026'])('passes: %s', passes);

  // With dots the month does not come first, and a month is from 01 to 12 and a day from 01 to 31.
  it.each(['01.15.2026 10:15', '01/32/2026 10:15'])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('an address of a machine, a version or an amount with a figure behind it', () => {
  it.each(['192.168.100.200 8080', '10.0.100.200 3000', 'EUR 1.234.567 2025', 'v1.100.200 2026', '1.202.555 0143', '1.202.555-0143'])('passes: %s', passes);

  it.each(['1.202.555.0143', '202.555 0143'])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('a country code in brackets, however it is written', () => {
  it.each(['(0033) 4.00.00.00.00', '(00 44) 20.7946.0958', '(+49 30) 055.0143', '(+49-30) 055.01.43'])('is caught: %s', (text) =>
    caughtWhole(text, 'number'),
  );
});

describe('counters from zeros', () => {
  it.each(['step 0001/0120', 'chunk 0004/0012', '[0012/0450]', '00/00/0000', '00.05 00.10'])('passes: %s', passes);

  // Behind 00 ten digits make a number, and nine do not. In groups of one digit, which no other look reads.
  it('asks for ten digits behind 00', () => {
    passes(`00${'.4'.repeat(7)}`);
    caughtWhole(`00${'.4'.repeat(8)}`, 'number');
  });
});

describe('a zero that is not the first digit of its group', () => {
  it.each(['1300.000.000', '14.00.00.00.00'])('passes: %s', passes);
});

describe('spaced dashes and bare figures with a slash', () => {
  it.each(['030 - 055.01.43', '(202) - 555 - 0143', `030 ${cp(0x2022)} 055.01.43`, `(202) ${cp(0x2022)} 555 ${cp(0x2022)} 0143`])('passes: %s', passes);

  it.each([
    '561/561 1200',
    '120.500 1200',
    '100/200 3000',
    '01.12.26 10.30',
    '01.12.26-05.12.26',
    '05/2026-07/2026',
    '001/002/003',
    '00012/00450',
    '0644/0755/0600',
    '+1200 / 2400',
    'f(123) 456/7890',
    '09.00-12.30 / 13.30-17.00',
  ])('stays damaged: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('brackets with the separators mixed', () => {
  it.each(['(202) 555.0143', '(202)555.0143', '(202).555.0143', '(202) - 555-0143'])('is caught: %s', (text) => caughtWhole(text, 'number'));
});

/** U+30FC, U+02D7 and U+2043 are read as a dash, U+00B7 and U+2022 as a dot. */
const DASH_SIGNS = [0x30fc, 0x2d7, 0x2043];
const DOT_SIGNS = [0xb7, 0x2022];

describe('further signs read as a dash or a dot', () => {
  it.each([...DASH_SIGNS, ...DOT_SIGNS].map((p) => [p.toString(16), p]))('is caught with U+%s', (_, p) => {
    caughtWhole(['202', '555', '0143'].join(cp(p as number)), 'number');
  });

  it('passes a list whose lines begin with a dot of that kind and hold years or counts', () => {
    const dot = cp(0x2022);
    passes(`${dot} 2024\n${dot} 2025\n${dot} 12 files\n${dot} 340 rows\n${dot} 2024-2026`);
  });
});

describe('an excused address between stars or underscores, and a tag that ends in digits', () => {
  it.each(['**vitest@5.0.0**', '__vitest@5.0.0__', '**git@host.example:owner/repo.git**', 'vitest@5.0.0-rc1'])('passes: %s', passes);
});

describe('one find for one place', () => {
  it.each([
    '+44 20.7946.0958 143',
    '(+61) 491.570.156',
    '202.555.0143 2025550143',
    '0033 4.00.00.00.00',
  ])('gives finds that do not overlap: %s', (text) => {
    const found = finds(text);
    expect(found.length).toBeGreaterThan(0);
    for (let i = 1; i < found.length; i++) expect(found[i].span[0]).toBeGreaterThanOrEqual(found[i - 1].span[1]);
  });

  it('is an address where one of them is, though the number begins first', () => caughtWhole('202 555.0143x@example.test', 'address'));

  it('holds both places in the one', () => {
    expect(finds('+44 20.7946.0958 143 0143 12')).toEqual([{ kind: 'number', span: [0, 28] }]);
  });

  it('gives the finds in the order they stand, whichever look found them', () => {
    expect(findsOf('202.555.0143 and 2025550143').map((f) => f.span)).toEqual([[0, 12], [17, 27]]);
  });
});

describe('two forms in one text', () => {
  it('excuses each, whichever form is asked first', () => passes('2024-2026:20261223'));
});

describe('a plus and digits in groups, from eight digits on', () => {
  it.each(['+12.345.67', '+(12).345.67'])('passes with seven: %s', passes);

  it.each([
    '+12.345.678',
    '+12.345.6789',
    '+(12).345.678',
    `+12${cp(0x2010)}345.678`,
    `+12${cp(0x2015)}345.678`,
    '+12.345\n678',
  ])('is caught: %j', (text) => caughtWhole(text, 'number'));
});

describe('the three forms in groups, at their edges', () => {
  it.each([
    '1202.555.0143',
    '202.555.01431',
    '10412.345.678',
    '104.00.00.00.00',
    '412.345.678',
    '4.00.00.00.00',
  ])('passes: %s', passes);

  // From a zero, a digit more is still a number from a zero.
  it.each(['0412.345.6789', '04.00.00.00.000'])('is caught: %s', (text) => caughtWhole(text, 'number'));

  it('is not a decimal behind another point', () => {
    expect(screenReply('13.0.123456789')).toBe('phone');
  });
});

describe('the edges of the excused forms', () => {
  it.each(['x1.ts:1200-1400', '2024 2025 2026 2027'])('passes: %s', passes);

  it.each(['x).ts:1200-1400', 'x.ts:1200-1400-'])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });

  // With nothing in the date's place the two groups would be near enough to be one number.
  it('takes a date out as one space, not as nothing', () => passes('1234-(2026-12-23)5678'));

  it.each([...')]}>\'"`,;:.!?*_'])('passes a version with %s behind it', (sign) => passes(`vitest@5.0.0${sign}`));

  it('is no version with a capital after the dash', () => {
    expect(screenReply('vitest@5.0.0-Beta')).toBe('email');
  });

  it.each([...'(<[{\'"`*_'])('passes a git address with %s before it', (sign) => passes(`${sign}git@host.example:owner/repo.git`));

  it.each(['git@Host.example:owner/repo.git', 'git@host:owner/repo.git'])('is no git address: %s', (text) => {
    expect(screenReply(text)).toBe('email');
  });

  it.each([`${SHA256}=`, `${SHA512}=`])('is no integrity line with one sign more: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

// The date and the time a migration was made, written together, then `_` and its name.
describe('the name of a migration', () => {
  it.each([
    '20261223101530_AddPanelTable',
    'supabase/migrations/20261223101530_add_panel.sql',
    'ran 20261223101530_x.',
    '19000101000000_a',
    '20991231235959_a',
    '20280229101530_a',
    '20000229101530_a',
    '20260430101530_a',
  ])('passes: %s', passes);

  it.each([
    ['a month that is none', '20261323101530_a'],
    ['a day that is none', '20261200101530_a'],
    ['the 31st of a month of thirty days', '20260431101530_a'],
    ['the 30th of February', '20260230101530_a'],
    ['the 29th of February in a common year', '20270229101530_a'],
    ['the 29th of February in 1900', '19000229101530_a'],
    ['an hour that is none', '20261223241530_a'],
    ['a minute that is none', '20261223106030_a'],
    ['a second that is none', '20261223101560_a'],
    ['a year before 1900', '18991223101530_a'],
    ['a year after 2099', '21001223101530_a'],
    ['thirteen digits', '2026122310153_a'],
    ['fifteen digits', '202612231015301_a'],
    ['a space for the line', '20261223101530 add'],
    ['digits behind the line', '20261223101530_1234'],
    ['nothing behind the line', '20261223101530_'],
    ['no line', '20261223101530'],
    ['a plus before it', '+20261223101530_a'],
    ['a number before it', '0400 20261223101530_a'],
  ])('is caught: %s', (_, text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

const passesWhole = (text: string): void => {
  expect(findsOf(text)).toEqual([]);
  expect(screenReply(text)).toBeNull();
};

describe('a clock time with a colon is no part of a number', () => {
  it.each([
    'Dec 24 2026 10:15',
    '24 Dec 2026 10:15',
    '23.12.2026 10:15',
    '2026-12-23 10:15',
    '23-12-2026 10:15',
    '2026-12-23 23:59:59',
    'Dec 24 2026 0:05',
    'Dec 24 2026 10:15.',
    'Dec 24 2026 10:15 - 11:30',
  ])('passes: %s', passesWhole);

  it.each([
    ['a number behind it', '10:15 5550 0143'],
    ['a number before it', '5550 0143 10:15'],
    ['a number round it', '5550 10:15 0143'],
    ['a number round a time with seconds', '5550 10:15:32 0143'],
    ['its last two digits before a colon', '20 7946 09:58'],
    ['the same under a country code', '+44 20 7946 09:58'],
    ['an hour that is none', 'Dec 24 2026 24:15'],
    ['a minute that is none', 'Dec 24 2026 10:60'],
    ['a digit before it', '2026 9110:15'],
    ['its first two digits behind a colon', '12:34 567 890'],
    ['the same under a plus', '+12:34 567 890'],
    ['six figures behind a colon, before a time', 'tel:207946 09:58'],
    ['three figures behind the seconds', '24 2026 10:15:99'],
    ['three figures before the hour', '99:12:34 2026 12'],
  ])('is caught: %s', (_, text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('a stamp of a real date and a real time', () => {
  it.each([
    '20261223-1015',
    '20261223-101532',
    '20261223_101532',
    '20261223T101532Z',
    'backup-20261223-101532.tar.gz',
    'logs/20261223-1015.txt',
    'see 20261223-1015.',
  ])('passes: %s', passesWhole);

  it.each([
    ['a month that is none', '20261323-1015'],
    ['a time that is none', '20261223-2515'],
    ['a minute that is none', '20261223-1060'],
    ['a second that is none', '20261223-101560'],
    ['five digits of a time', '20261223-10153'],
    ['a digit before it', '120261223-1015'],
    ['a letter before it', 'x20261223-1015'],
    ['a letter behind it', '20261223-1015x'],
    ['a number before it', '0400 20261223-1015'],
    ['a number behind it', '20261223-1015 0143'],
    ['a plus before it', '+20261223-1015'],
    ['a year of the last century', '19870612-1234'],
  ])('is caught: %s', (_, text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

describe('a version goes on at a slash, and in its short forms', () => {
  it.each([
    'https://cdn.host.example/npm/chart.js@4.4.0/dist/chart.umd.min.js',
    'node_modules/.pnpm/vitest@5.0.0/node_modules/vitest',
    'react@^19.2.0',
    'react@~19.2',
    'wrangler@4.x',
    'wrangler@4.x.',
    'lantern@4.2.x',
    'actions/checkout@v4.x',
    'x@1.2.3/a.js.map',
  ])('passes: %s', passesWhole);

  it.each([
    'ana@4.x.test',
    'ana@4.x1',
    'ana@1.2.3/x.test',
    'ana@1.2.3/dist/x.test',
    'ana@host.example/4.4.0',
    'ana@^host.example',
    'ana@4.4.0.test/dist',
    'ana@1.2.3/x@example.test',
  ])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('email');
  });
});

describe('a long run of marks behind a version', () => {
  // A part of the path and the marks at its end share the underscore: each way of splitting them must not be tried.
  it.each(['_', '.', 'a_', '.js_'])('takes no time that grows with its square: %j', (unit) => {
    const text = `x@1.2/${unit.repeat(Math.ceil(100_000 / unit.length))}|`;
    const from = performance.now();
    screenReply(text);
    expect(performance.now() - from).toBeLessThan(1000);
  });
});

describe('a code from 00 with a space or a dash before its bracket', () => {
  it.each(['00 (44) 20.7946.0958', '00-(44)/20/7946/0958', '00 (44) 20 7946 0958'])('is caught: %s', (text) => {
    expect(screenReply(text)).toBe('phone');
  });
});

// Each of these holds up one rule that no other row asked for.
describe('rules of the excused forms, each by itself', () => {
  it.each([
    ['a hash of 40 with a code from 00 inside', '9d4e1b7a001234567890b1d7' + 'c05e8f2a13647980'],
    ['a UUID with a number from a zero inside', 'abcd0123-4567-4890-8123-07de92a14b6c'],
    ['a path behind a name with a tilde in it', 'ana@a~b/x.test'],
    ['a counter with a third zero', '000.1.2.3.4.5.6.7.8'],
  ])('passes: %s', (_, text) => passesWhole(text));
});
