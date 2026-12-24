// What the live chat's routes take and refuse, under the chat's screen.
import { describe, expect, it } from 'vitest';
import { TEXTS } from '../../format/screen-reply-texts.ts';
import { screener } from '../../mac/live/screened.ts';
import { SCREENED, got, liveWorld } from './live-world.ts';
import { HARMLESS, NUMBERS, SPLIT_CAUGHT, SPLIT_PASSING } from './screen-rows.ts';

/** The status of each place a text can come in: a message, a reply, a card's words in a reply, a line about a card. */
async function sent(text: string): Promise<[string, [number, unknown]][]> {
  const w = await liveWorld();
  const card = await w.offer('v2-tap');
  expect((await w.tapCard(card)).status).toBe(204);
  const reply = async (over: Record<string, unknown>): Promise<Response> => {
    const asked = await w.seed('v2-tap');
    return w.mac('POST', '/live/replies', { id: w.nextId(), chat: 'v2-tap', text: 'an answer', answers: [asked], card: null, ...over });
  };
  const offer = { id: w.nextId(), words: text, settles: [text], reason: text, replaces: null };
  const place = async (name: string, res: Promise<Response>): Promise<[string, [number, unknown]]> => {
    const [status, body] = await got(await res);
    return [name, [status, status === 422 ? body : null]];
  };
  return [
    await place('message', w.say(text)),
    await place('reply', reply({ text })),
    await place('card', reply({ card: offer })),
    await place('line', w.mac('POST', '/live/cards', { card: card.id, state: 'turned-down', item: null, line: text })),
  ];
}

const TAKEN = [
  ['message', [201, null]],
  ['reply', [201, null]],
  ['card', [201, null]],
  ['line', [204, null]],
];
const REFUSED = ['message', 'reply', 'card', 'line'].map((name) => [name, [422, SCREENED]]);
/** A character that no text may hold is refused before the screen is asked. */
const BARRED = [
  ['message', [422, { error: 'text' }]],
  ['reply', [422, { error: 'text' }]],
  ['card', [422, { error: 'card' }]],
  ['line', [422, { error: 'text' }]],
];
const HOLDS_BARRED = new Set(['a zero-width space', 'a word joiner', 'a soft hyphen']);
/** The joiner may stand behind a digit in a text, and not in a card's lines, which are held to no unseen sign at all. */
const JOINED = REFUSED.map(([name, answer]) => (name === 'card' ? [name, [422, { error: 'card' }]] : [name, answer]));

describe('the routes of the live chat', () => {
  it.each(HARMLESS)('take %j', async (text) => {
    expect(await sent(text)).toEqual(TAKEN);
  });

  it.each(NUMBERS)('refuse %j', async (text) => {
    expect(await sent(text)).toEqual(REFUSED);
  });

  it.each(SPLIT_CAUGHT)('refuse a number or an address written with %s', async (how, text) => {
    expect(await sent(text)).toEqual(HOLDS_BARRED.has(how) ? BARRED : how === 'a zero-width joiner' ? JOINED : REFUSED);
  });

  // The room passes these; the routes do not take them, for their characters and not for the screen.
  it.each(SPLIT_PASSING)('refuse one written with %s as text no route takes', async (_how, text) => {
    expect(await sent(text)).toEqual(BARRED);
  });

  it.each(TEXTS.map((t) => t.text))('take what the Mac lets pass of %j', async (text) => {
    const screen = screener([]);
    expect(await sent(screen.add(text) + screen.end())).toEqual(TAKEN);
  });
});
