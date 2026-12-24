import { hasBarred } from '../../format/contract.js';
import { offerOf, shown } from './offer.ts';
import type { Offer } from './offer.ts';
import { screener } from './screened.ts';
import type { CardLine } from './told.ts';

// Everything here is made up. Key-like values are put together from parts, and every character that cannot be seen,
// or is not ASCII, is made from its code point.

const id = (last: string): string => '0'.repeat(26 - last.length) + last;
const line = (state: CardLine['state'], last: string): CardLine => ({ id: id(last), is: { words: 'x' }, state, item: null, line: null });
const cards = [line('offered', 'A'), line('sent', 'B'), line('had', 'C'), line('asked', 'D'), line('turned-down', 'E'), line('replaced', 'F')];
const said = ['Paint the shed green, please.\nAnd the fence too.', 'Then fix the gate.'];
const world = { waiting: ['item-shed', 'item-gate'], said, cards, own: [] };

const fence = (body: string, marks = '```'): string => `${marks}card\n${body}\n${marks}`;
const words = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ words: 'Paint the shed green', settles: ['The colour of the shed'], reason: 'It hides moss', replaces: null, ...over });
const offer = (value: unknown): string => `Here is a card.\n\n${fence(JSON.stringify(value))}`;
/** The card as it counts for `words()`: the principal's whole message. */
const whole = (over: Record<string, unknown> = {}): Record<string, unknown> => words({ words: said[0], ...over });
const cp = (...points: number[]): string => String.fromCodePoint(...points);
const read = (text: string): ReturnType<typeof offerOf> => offerOf(text, world);

const WHY = ['two-blocks', 'not-at-end', 'not-closed', 'not-json', 'shape', 'text', 'not-said', 'not-waiting', 'replaces', 'screened'];

describe('an offer that counts', () => {
  it('for an item that waits', () => {
    expect(read(offer({ item: 'item-shed' }))).toEqual({ text: 'Here is a card.', card: { item: 'item-shed' }, why: null });
  });

  it.each<[string, Record<string, unknown>, string?]>([
    ['the principal\'s words', words()],
    ['a whole message', words({ words: said[0] }), said[0]],
    ['words over a line break', words({ words: 'please.\nAnd the fence' }), said[0]],
    ['words of a later message', words({ words: 'fix the gate' }), 'Then fix the gate.'],
    ['nothing named as settled', words({ settles: [] })],
    ['a card that is offered, changed', words({ replaces: { card: id('A') } })],
    ['a card that is sent, changed', words({ replaces: { card: id('B') } })],
    ['a card the lead has, changed', words({ replaces: { card: id('C') } })],
    ['a waiting item, changed', words({ replaces: { item: 'item-gate' } })],
  ])('with %s', (_, value, message = said[0]) => {
    expect(read(offer(value))).toEqual({ text: 'Here is a card.', card: { ...value, words: message } as Offer, why: null });
  });

  it('gives the empty text when the reply is only a card', () => {
    expect(read(fence('{"item":"item-shed"}'))).toEqual({ text: '', card: { item: 'item-shed' }, why: null });
  });

  it('may be followed by white space alone, and written over several lines', () => {
    expect(read(`Text.\n${fence(JSON.stringify(words(), null, 2))}\n\n  \n`)).toEqual({ text: 'Text.', card: whole(), why: null });
  });

  it('is none where there is no block', () => {
    expect(read('Just words.\n\n')).toEqual({ text: 'Just words.', card: null, why: null });
    expect(read('```js\nconst a = 1;\n```')).toEqual({ text: '```js\nconst a = 1;\n```', card: null, why: null });
  });
});

describe('an offer that does not count', () => {
  const item = '{"item":"item-shed"}';
  const fails = (text: string, why: string, left: string): void => {
    expect(read(text)).toEqual({ text: left, card: null, why });
    expect(WHY).toContain(why);
  };
  const refused = (value: unknown, why: string): void => fails(offer(value), why, 'Here is a card.');

  it('of words the principal did not say', () => {
    for (const w of ['Paint the shed blue', 'Paint the shed, green', 'Paint the shed green!', 'The lead will paint the shed']) refused(words({ words: w }), 'not-said');
  });

  it('of two messages joined', () => {
    for (const joint of ['', ' ', '\n']) refused(words({ words: `And the fence too.${joint}Then fix the gate.` }), 'not-said');
  });

  it('where nothing was said', () => {
    expect(offerOf(offer(words()), { ...world, said: [] }).why).toBe('not-said');
  });

  it('of an item that does not wait', () => {
    refused({ item: 'item-done' }, 'not-waiting');
    refused({ item: '' }, 'not-waiting');
  });

  it.each([
    ['an asked card', { card: id('D') }],
    ['a card turned down', { card: id('E') }],
    ['a replaced card', { card: id('F') }],
    ['a card the copy was not told of', { card: id('Z') }],
    ['an item that does not wait', { item: 'item-done' }],
  ])('that replaces %s', (_, replaces) => {
    refused(words({ replaces }), 'replaces');
  });

  it('with two blocks', () => {
    fails(`A.\n${fence(item)}\n${fence(item)}`, 'two-blocks', 'A.');
    fails(`A.\n${fence(item)}\nB.\n${fence('nonsense', '~~~')}`, 'two-blocks', 'A.\nB.');
  });

  it('with a block in the middle', () => {
    fails(`A.\n${fence(item)}\nB.`, 'not-at-end', 'A.\nB.');
    fails(`\`\`\`text\n${fence(item)}\n\`\`\``, 'not-at-end', '```text\n```');
  });

  it('with a block that never closes', () => {
    fails(`A.\n\`\`\`card\n${item}`, 'not-closed', 'A.');
    fails(`A.\n\`\`\`card\n${item}\n~~~`, 'not-closed', 'A.');
    fails(`A.\n\`\`\`\`card\n${item}\n\`\`\``, 'not-closed', 'A.');
    fails('A.\n```card', 'not-closed', 'A.');
  });

  it.each([
    ['nothing', ''],
    ['words', 'paint it'],
    ['half a value', '{"item":'],
    ['two values', '{"item":"item-shed"}{"item":"item-gate"}'],
  ])('that holds %s', (_, body) => {
    fails(fence(body), 'not-json', '');
  });

  it.each([
    ['a list', '[1]'],
    ['nothing at all', 'null'],
    ['a number', '7'],
    ['a text', '"item-shed"'],
    ['no key', '{}'],
    ['a key more', '{"item":"item-shed","at":"now"}'],
    ['an item and words', JSON.stringify({ ...words(), item: 'item-shed' })],
    ['a key named __proto__', '{"item":"item-shed","__proto__":{}}'],
    ['that key in place of another', '{"__proto__":{"item":"item-shed"}}'],
    ['a number for an item', '{"item":7}'],
    ['a number for words', JSON.stringify(words({ words: 7 }))],
    ['a number for a reason', JSON.stringify(words({ reason: 7 }))],
    ['a text for the list', JSON.stringify(words({ settles: 'one' }))],
    ['a number in the list', JSON.stringify(words({ settles: [7] }))],
    ['six lines settled', JSON.stringify(words({ settles: Array(6).fill('a') }))],
    ['no reason', JSON.stringify({ words: 'fix the gate', settles: [], replaces: null })],
    ['replaces of another form', JSON.stringify(words({ replaces: id('A') }))],
    ['replaces with two keys', JSON.stringify(words({ replaces: { card: id('A'), item: 'item-gate' } }))],
    ['a deep value', '['.repeat(100_000) + ']'.repeat(100_000)],
    ['a million characters', JSON.stringify(words({ reason: 'a'.repeat(1_000_000) }))],
  ])('with %s', (_, body) => {
    const got = read(fence(body));
    expect(got.card).toBeNull();
    expect(got.text).toBe('');
    expect(['shape', 'text']).toContain(got.why);
  });

  it.each<[string, Record<string, unknown>]>([
    ['empty words', { words: '' }],
    ['words of white space', { words: ' ' }],
    ['no reason to see', { reason: '' }],
    ['a reason too long', { reason: 'a'.repeat(501) }],
    ['a settled line too long', { settles: ['a'.repeat(201)] }],
    ['an empty settled line', { settles: [''] }],
    ['a barred character', { reason: 'a' + String.fromCharCode(0x202e) + 'b' }],
    ['half a pair', { reason: 'a' + String.fromCharCode(0xd800) }],
  ])('with %s, by the rules of a card', (_, over) => {
    refused(words(over), 'text');
  });

  it('with words too long, though the principal said them', () => {
    const long = 'a'.repeat(2001);
    expect(offerOf(offer(words({ words: long })), { ...world, said: [long] }).why).toBe('text');
  });

  const mail = 'ana@quill.test';
  const phone = '+44 20 7946 0958';
  const key = 'sk-' + 'Zq9x'.repeat(9);
  it.each([
    ['an address', mail],
    ['a number', phone],
    ['a key', key],
  ])('that holds %s anywhere the site or the screen would see it', (_, what) => {
    const w = { ...world, said: [`Write to ${what} today.`] };
    expect(offerOf(offer(words({ words: what })), w).why).toBe('screened');
    refused(words({ reason: `For ${what}` }), 'screened');
    refused(words({ settles: ['fine', `Use ${what}`] }), 'screened');
  });

  it('that holds a value of the Mac\'s own, which nothing else would tell from any hash', () => {
    const own = 'c3d2e1f08796a5b4'.repeat(4);
    const w = { ...world, said: [`Keep ${own} at hand.`], own: [own] };
    expect(offerOf(offer(words({ words: own })), w).why).toBe('screened');
    expect(offerOf(offer(words({ words: own })), { ...w, own: [] }).why).toBeNull();
  });

  it('says why in a fixed word that holds nothing of the reply', () => {
    for (const body of ['SECRET', '{"SECRET":1}', '{"item":"SECRET"}', JSON.stringify(words({ words: 'SECRET' }))]) {
      const { why } = read(fence(body));
      expect(WHY).toContain(why);
    }
  });
});

describe('the place of the words', () => {
  const [lsq, rsq, ldq, rdq, dots] = [cp(0x2018), cp(0x2019), cp(0x201c), cp(0x201d), cp(0x2026)];
  const offered = (w: string, ...messages: string[]): ReturnType<typeof offerOf> => offerOf(fence(JSON.stringify(words({ words: w }))), { ...world, said: messages });
  const on = (w: string, ...messages: string[]): string => {
    const { card, why } = offered(w, ...messages);
    return card !== null && 'words' in card ? card.words : String(why);
  };

  const curly = `I don${rsq}t want to paint the shed green. Paint it blue, and call it ${ldq}the hut${rdq}${dots}`;
  const second = `Paint it blue, and call it ${ldq}the hut${rdq}${dots}`;

  it.each([
    ['another apostrophe', 'I don\'t want to paint the shed green.'],
    ['other quotes', 'call it "the hut"'],
    ['other quotes still', `call it ${cp(0xab)}the hut${cp(0xbb)}`],
    ['other case', 'paint it BLUE'],
    ['white space around', ' \n Paint it blue \t'],
    ['other white space between', `Paint  it \n\n\t blue,${cp(0xa0)} and`],
    ['three dots for an ellipsis', '"the hut"...'],
  ])('is found with %s, and the card has the principal\'s characters', (_, w) => {
    expect(on(w, curly)).toBe(curly);
  });

  it('is found across runs of white space and either way of writing an ellipsis or an accent', () => {
    const [composed, apart] = [`Caf${cp(0xe9)}`, `Cafe${cp(0x301)}`];
    for (const [w, message] of [
      ['paint it blue', 'Paint   it\r\n\r\nblue'],
      [`Wait${dots} now`, 'Wait... now'],
      [`${composed} first`, `${apart} first`],
      [`${apart} first`, `${composed} first`],
    ] as const) {
      expect(on(w, message)).toBe(message);
    }
  });

  it('takes one dash for another, and one white space for another', () => {
    expect(on('red - not blue', `Buy red ${cp(0x2014)} not${cp(0xa0)}blue.`)).toBe(`Buy red ${cp(0x2014)} not${cp(0xa0)}blue.`);
    expect(on(`${lsq}hut${rsq}`, 'The \'hut\' stays.')).toBe('The \'hut\' stays.');
  });

  it('keeps single and double quotes apart, and takes the letter apostrophe for an apostrophe', () => {
    expect(on('the \'hut\' stays', 'The "hut" stays.')).toBe('not-said');
    expect(on('don\'t paint', `Please don${cp(0x2bc)}t paint.`)).toBe(`Please don${cp(0x2bc)}t paint.`);
  });

  it('forgives nothing else', () => {
    for (const w of ['I do not want to paint the shed green', 'want to paint shed green', 'I do want to paint', 'call it "the hut"!', 'paint it blue and', 'paintit blue']) expect(on(w, curly)).toBe('not-said');
  });

  it.each([
    ['inside a word', 'ever', 'The evergreen stays.'],
    ['at a word\'s end', 'green', 'The evergreen stays.'],
    ['inside a number', '12', 'Buy 120 nails.'],
    ['before a letter of another script', 'paint', `paint${cp(0x44f)} it`],
    ['after a letter outside the first plane', 'paint', `${cp(0x1d400)}paint it`],
    ['before such a letter', 'paint', `paint${cp(0x1d400)} it`],
    ['before a mark on its last letter', 'cafe', `The cafe${cp(0x301)} stays.`],
    ['before a mark that composes with nothing', 'box', `The box${cp(0x301)} stays.`],
  ])('is no place %s', (_, w, message) => {
    expect(on(w, message)).toBe('not-said');
  });

  it('may start or end beside a sign', () => {
    expect(on(', please', 'Green, please.')).toBe('Green, please.');
    expect(on('green,', 'Green,please.')).toBe('Green,please.');
  });

  it('passes over a place inside a word for one further on', () => {
    expect(on('green', 'Evergreen. Not green.')).toBe('Evergreen. Not green.');
  });

  it('is in the newest message that has one', () => {
    expect(on('paint it', 'Paint it. Not now.', 'Never paint it.', 'Good.')).toBe('Never paint it.');
    expect(on('paint it', 'Never paint it.', 'Paint it, not now.', 'The repaint itself.')).toBe('Paint it, not now.');
  });

  it.each([
    ['green', 'Things I do not want\n\nPaint the shed green'],
    ['green', 'Not these:\n\n1. Paint the shed green.\n2. Paint the fence.'],
    ['Paint the shed green', 'Paint the shed green. No wait, do not.'],
    ['Paint the shed green', '  Paint the shed green\r\n\t'],
  ])('shows for %j the whole message, as it was signed: %j', (w, message) => {
    expect(on(w, message)).toBe(message);
  });

  it('gives the same words for two cards of one message', () => {
    const message = 'Paint the shed green. And fix the gate.';
    expect([on('Paint the shed green', message), on('fix the gate', message)]).toEqual([message, message]);
  });

  it('holds the card to its rules and the screen by the whole message', () => {
    expect(on('Paint it', `Paint it. ${'A'.repeat(3000)}.`)).toBe('text');
    expect(on('Paint it', `Paint it.\nThen ${cp(0x202e)}.`)).toBe('text');
    expect(on('Paint it', 'Paint it.\n\nThen write to ana@quill.test.')).toBe('screened');
    expect(on('Paint it', `Paint it.\n\nUse ${'sk-' + 'Zq9x'.repeat(9)}.`)).toBe('screened');
  });
});

describe('what a copy leaves out of a card', () => {
  const bare = (over: Record<string, unknown>): Record<string, unknown> => {
    const { replaces: _, ...rest } = words();
    return { ...rest, ...over };
  };

  it('a missing replaces is none', () => {
    expect(read(offer(bare({})))).toEqual({ text: 'Here is a card.', card: whole(), why: null });
  });

  it('a line break or a tab in the reason or a settled line is a space', () => {
    expect(read(offer(words({ reason: 'a\nb\r\nc\td\re', settles: ['f\ng', 'h\ti'] }))).card).toEqual(whole({ reason: 'a b c d e', settles: ['f g', 'h i'] }));
  });

  it('a missing list or reason, or another key, is still refused', () => {
    const { settles: _, ...noList } = words();
    const { reason: __, ...noReason } = words();
    for (const value of [noList, noReason, bare({ replace: null }), bare({ at: 'now' })]) expect(read(offer(value)).why).toBe('shape');
  });
});

describe('a first line with what nobody can see', () => {
  const unseen: [string, string][] = [
    ['a zero width space', cp(0x200b)],
    ['a picture selector', cp(0xfe0f)],
    ['a joiner', cp(0x200d)],
    ['a soft hyphen', cp(0xad)],
    ['a byte order mark', cp(0xfeff)],
    ['an empty braille sign', cp(0x2800)],
    ['a tag', cp(0xe0041)],
    ['a line separator', cp(0x2028)],
    ['half a pair', String.fromCharCode(0xd800)],
  ];
  const starts = (x: string): string[] => [`${x}\`\`\`card`, `\`\`${x}\`card`, `\`\`\`${x}card`, `\`\`\`ca${x}rd`, `\`\`\`card${x}`, `${x}   ~~~ card`];
  const screened = (text: string): string => {
    const s = screener([]);
    return s.add(text) + s.end();
  };

  it.each(unseen)('starts its block as without %s, so that the screen shows none', (_, x) => {
    for (const start of starts(x)) {
      const text = `A.\n${start}\nHIDDEN`;
      expect(screened(shown(text, true)), JSON.stringify(start)).toBe('A.');
      let before = '';
      for (let i = 0; i <= text.length; i++) {
        const now = shown(text.slice(0, i), false);
        expect(now.startsWith(before), JSON.stringify([text, i])).toBe(true);
        expect(now).not.toContain('HIDDEN');
        before = now;
      }
    }
  });

  it('gives a card like any other', () => {
    const text = `A.\n\`\`${cp(0x200b)}\`card\n{"item":"item-shed"}\n\`\`\``;
    expect(read(text)).toEqual({ text: 'A.', card: { item: 'item-shed' }, why: null });
  });
});

/** The lines outside every card's block, read a second way, by characters, for the random test. */
function apartFromTheSource(text: string): string {
  const seen = (l: string): string => [...l].filter((c) => c === '\t' || !(hasBarred(c) || c === cp(0x2800))).join('');
  const fenceAt = (l: string): { sign: string; many: number; end: number } | null => {
    let i = 0;
    while (i < 3 && l[i] === ' ') i++;
    const sign = l[i];
    if (sign !== '`' && sign !== '~') return null;
    let many = 0;
    while (l[i + many] === sign) many++;
    return { sign, many, end: i + many };
  };
  const blank = (l: string, from: number): number => {
    let i = from;
    while (l[i] === ' ' || l[i] === '\t') i++;
    return i;
  };
  let open: { sign: string; many: number } | null = null;
  let out = '';
  for (const piece of text.match(/[^\r\n]*(\r\n|\r|\n)?/g)!) {
    const raw = piece.replace(/[\r\n]+$/, '');
    if (open !== null) {
      const f = fenceAt(raw);
      if (f && f.sign === open.sign && f.many >= open.many && blank(raw, f.end) === raw.length) open = null;
      continue;
    }
    const l = seen(raw);
    const f = fenceAt(l);
    if (f && f.many >= 3) {
      const at = blank(l, f.end);
      const rest = l.slice(at + 4);
      if (l.slice(at, at + 4).toLowerCase() === 'card' && (rest === '' || rest[0]!.trim() === '') && !(f.sign === '`' && rest.includes('`'))) {
        open = f;
        continue;
      }
    }
    out += piece;
  }
  return out.trimEnd();
}

describe('where a block starts and ends', () => {
  const hidden = (text: string, left = 'A.'): void => expect(shown(text, true)).toBe(left);
  const plain = (text: string): void => expect(shown(text, true)).toBe(text);

  it.each(['```card', '~~~card', '``````card', ' ```card', '   ```card', '``` card', '```card  ', '```\tcard', '```Card', '```CARD', '```card json', '``` card {"item": 1}', '~~~card a`b`'])('a line %j starts one', (start) => {
    hidden(`A.\n${start}\nhidden`);
  });

  it.each(['    ```card', '``card', '```cards', '```car', '```card game```', '``` card `a`', '```json','see ```card', '``~card', '```', 'card'])('a line %j does not', (start) => {
    plain(`A.\n${start}\nshown`);
  });

  it('closes on the same sign, at least as many, with nothing else', () => {
    for (const close of ['```', '````', '  ```  ']) hidden(`A.\n\`\`\`card\nhidden\n${close}\nB.`, 'A.\nB.');
    for (const close of ['~~~', '``', '```x', '    ```']) hidden(`A.\n\`\`\`card\nhidden\n${close}\nstill hidden`);
    hidden('A.\n````card\n```\nstill hidden\n````\nB.', 'A.\nB.');
  });

  it('reads any line break', () => {
    for (const br of ['\r\n', '\r']) {
      const got = read(`A.${br}\`\`\`card${br}{"item":"item-shed"}${br}\`\`\`${br}`);
      expect(got).toEqual({ text: 'A.', card: { item: 'item-shed' }, why: null });
    }
  });
});

describe('shown while the reply is written', () => {
  it.each([
    ['', ''],
    ['Hello wor', 'Hello wor'],
    ['A \n\n', 'A'],
    ['A.\n', 'A.'],
    ['A.\n  ', 'A.'],
    ['A.\n`', 'A.'],
    ['A.\n~~', 'A.'],
    ['A.\n```', 'A.'],
    ['A.\n``` ', 'A.'],
    ['A.\n```c', 'A.'],
    ['A.\n```card', 'A.'],
    ['A.\n```card ', 'A.'],
    ['A.\n```cards', 'A.\n```cards'],
    ['A.\n```card j', 'A.'],
    ['A.\n```card {"item"', 'A.'],
    ['A.\n```card game', 'A.'],
    ['A.\n```card game`', 'A.\n```card game`'],
    ['A.\n```card game```', 'A.\n```card game```'],
    ['A.\n~~~card a`', 'A.'],
    ['A.\n```js', 'A.\n```js'],
    ['A.\n``x', 'A.\n``x'],
    ['A.\n    ', 'A.'],
    ['A.\n    `', 'A.\n    `'],
    ['A `', 'A `'],
  ])('%j shows %j', (soFar, want) => {
    expect(shown(soFar, false)).toBe(want);
  });

  it('gives back at the end what was held and became no block', () => {
    for (const text of ['A.\n```', 'A.\n```car', 'A.\n`', 'A.\n~~~ca']) expect(shown(text, true)).toBe(text);
  });

  const body = JSON.stringify(words({ reason: 'HIDDEN' }));
  const texts = [
    'Plain words.\n\nMore.  \n',
    `Here.\n\n${fence(body)}`,
    `Here.\n\n${fence(body)}\n`,
    `Here.\n${fence(body)}\nAfter it.`,
    `${fence('HIDDEN', '~~~~')}\n${fence('HIDDEN')}`,
    'A.\n```card\nHIDDEN and never closed',
    'A.\n```card\nHIDDEN\n```x\nHIDDEN\n~~~\nHIDDEN',
    `\`\`\`js\nx\n\`\`\`\n\n  \`\`\`\`  CARD \nHIDDEN\n\`\`\`\`\n`,
    `\`\`\`text\n${fence('HIDDEN')}\n\`\`\`\nend`,
    'A.\r\n```card\r\nHIDDEN\r\n```\r\nB.\r\n',
    'A.\n```\n```cardx\n~~~ c\n   `\n    ```card\nshown\n',
    'A face ' + String.fromCodePoint(0x1f600) + '\n' + fence('HIDDEN'),
    'A.\n```card game```\nB.\n```card json\nHIDDEN\n```',
  ];

  /** No step takes back what an earlier one gave, none shows a block, and the last is the stored reply. */
  function grows(text: string): void {
    const last = shown(text, true);
    let before = '';
    for (let i = 0; i <= text.length; i++) {
      const now = shown(text.slice(0, i), false);
      expect(now.startsWith(before), JSON.stringify([text, i])).toBe(true);
      expect(now).not.toContain('HIDDEN');
      before = now;
    }
    expect(last.startsWith(before), JSON.stringify(text)).toBe(true);
    expect(last).not.toContain('HIDDEN');
    expect(offerOf(text, world).text).toBe(last);
  }

  it.each(texts)('only grows, cut at every place: %j', (text) => {
    grows(text);
  });

  it('only grows over made-up mixtures, and at each cut agrees with the offer', () => {
    const pieces = ['A', ' ', '\n', '\r', '`', '``', '```', '~~~', 'card', 'CARD', 'c', '    ', '{', '"item"', '.', '\t', cp(0x200b), String.fromCharCode(0xd800)];
    let seed = 11;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 3000; run++) {
      const text = Array.from({ length: next(24) }, () => pieces[next(pieces.length)]).join('');
      let before = '';
      for (let i = 0; i <= text.length; i++) {
        const now = shown(text.slice(0, i), false);
        if (!now.startsWith(before)) expect([text, i, before, now]).toEqual('grows');
        before = now;
        const ended = shown(text.slice(0, i), true);
        if (!ended.startsWith(now)) expect([text, i, now, ended]).toEqual('grows');
        if (offerOf(text.slice(0, i), world).text !== ended) expect([text, i]).toEqual('agrees');
        if (ended !== apartFromTheSource(text.slice(0, i))) expect([text, i, ended]).toEqual(apartFromTheSource(text.slice(0, i)));
      }
    }
  });

  it('takes a million characters', () => {
    const text = 'a\n'.repeat(500_000);
    expect(shown(text, false)).toHaveLength(999_999);
    expect(shown('`'.repeat(1_000_000), true)).toHaveLength(1_000_000);
    expect(offerOf(' '.repeat(1_000_000) + 'x', world).card).toBeNull();
  });
});
