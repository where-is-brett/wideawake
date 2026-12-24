// What the room lets through of a reply written in pieces, under the chat's screen.
import { describe, expect, it } from 'vitest';
import { LIVE_REPLY_MAX } from '../../format/live-message.js';
import { TEXTS, UUID_FIGURES } from '../../format/screen-reply-texts.ts';
import { screenReply } from '../../format/screen-reply.ts';
import { screener } from '../../mac/live/screened.ts';
import { FakeRoom } from './fake-room.ts';
import type { FakeLine } from './fake-room.ts';
import { HARMLESS, NUMBERS, SPLIT_CAUGHT, SPLIT_PASSING, UUID } from './screen-rows.ts';

const CHAT = 'made-up-item';
const R = '1'.padStart(26, '0');

const start = { t: 'start', chat: CHAT, reply: R };
const words = (at: number, text: string) => ({ t: 'words', chat: CHAT, reply: R, at, text });

/** The words the phone has, and why the reply stopped, or null where it goes on. */
async function write(pieces: string[]): Promise<{ text: string; stopped: string | null }> {
  const room = new FakeRoom();
  const m = await room.mac();
  const p: FakeLine<any> = await room.phone();
  await room.fromMac(m, start);
  let at = 0;
  for (const piece of pieces) {
    await room.fromMac(m, words(at, piece));
    at += piece.length;
  }
  const got = p.got();
  return {
    text: got.filter((x) => x.t === 'words').map((x) => x.text).join(''),
    stopped: got.find((x) => x.t === 'stopped')?.why ?? null,
  };
}

/** Every way of cutting a text in two, never inside a character. */
function cuts(text: string): [string, string][] {
  const all = [...text];
  return all.slice(1).map((_, i) => [all.slice(0, i + 1).join(''), all.slice(i + 1).join('')]);
}

const atSpace = ([first, second]: [string, string]): boolean => /\s$/.test(first) || /^\s/.test(second);

describe('a harmless form over two pieces', () => {
  it.each(HARMLESS)('%j, cut at every place: the phone has it whole, unless the first piece alone is refused', async (text) => {
    const wrong: unknown[] = [];
    for (const [first, second] of cuts(text)) {
      const got = await write([first, second]);
      // The room shows a piece as it comes, so a first piece that reads as a number by itself stops there.
      const want = screenReply(first) === null ? { text, stopped: null } : { text: '', stopped: 'screen' };
      if (got.text !== want.text || got.stopped !== want.stopped) wrong.push([first, got.stopped]);
    }
    expect(wrong).toEqual([]);
  });

  it('these forms alone have a place where the first piece is refused, and none of those places is at white space', () => {
    const found = HARMLESS.filter((text) => cuts(text).some(([first]) => screenReply(first) !== null));
    expect(found).toEqual([
      `uuid ${UUID_FIGURES}`,
      '1766499600000 ms',
      '2024 2025 2026 were good',
      'git clone git@host.example:owner/repo.git',
      `sha256-${'AbCdEf0123456789'.repeat(3).slice(0, 43)}=`,
    ]);
    const atWhiteSpace = HARMLESS.flatMap((text) => cuts(text).filter((c) => atSpace(c) && screenReply(c[0]) !== null));
    expect(atWhiteSpace).toEqual([]);
  });
});

describe('what the Mac lets pass', () => {
  it.each(TEXTS.map((t) => t.text))('of %j is shown whole, in one piece and cut at any white space', async (raw) => {
    const screen = screener([]);
    const text = screen.add(raw) + screen.end();
    for (const pieces of [[text], ...cuts(text).filter(atSpace)]) expect(await write(pieces)).toEqual({ text, stopped: null });
  });
});

describe('where the look back begins', () => {
  const lead = 'word '.repeat(100);

  it.each(HARMLESS)('%j in a long reply stops nothing, wherever in it the 400 characters looked back begin', async (form) => {
    const wrong: number[] = [];
    for (let inside = 0; inside < form.length; inside++) {
      // As many letters behind the form as make the last 400 characters begin at this place of it.
      const first = `${lead}${form} ${'a'.repeat(400 - 1 - (form.length - inside))}`;
      const got = await write([first, ' next']);
      if (got.stopped !== null || got.text !== `${first} next`) wrong.push(inside);
    }
    expect(wrong).toEqual([]);
  });

  it.each([
    [398, 'screen'],
    [399, 'screen'],
    [798, 'screen'],
    [799, null],
  ])('it goes back to white space, 800 characters at most: an address begun %i + 2 before the end, behind a space, gives %s', async (run, outcome) => {
    const got = await write([`Note: q@${'a'.repeat(run)}`, '.invalid']);
    expect(got.stopped).toBe(outcome);
  });

  it('the white space it goes back to leaves 400 characters or more: a number begun before a later space is stopped', async () => {
    const first = `${lead}00000 `;
    expect((await write([first, '00000'])).stopped).toBe('screen');
  });

  it('without white space, the digits and dashes at the front are still taken off: a date cut there stops nothing', async () => {
    const kana = String.fromCodePoint(0x3042);
    // The last 400 characters begin behind the first digit of the date, which leaves eight digits with the one behind.
    const first = `${kana.repeat(900)}2026-12-23)1${kana.repeat(400 - 11)}`;
    expect(await write([first, kana])).toEqual({ text: `${first}${kana}`, stopped: null });
  });

  it('without white space in the last 800 characters it is as before: an id the 400 begin in is refused', async () => {
    const kana = String.fromCodePoint(0x3042);
    const id = UUID.slice('uuid '.length);
    const first = `${kana.repeat(900)}${id}${kana.repeat(400 - (id.length - 4))}`;
    expect(await write([first])).toEqual({ text: first, stopped: null });
    expect(await write([first, kana])).toEqual({ text: first, stopped: 'screen' });
  });
});

describe('a number or an address over two pieces', () => {
  it.each(NUMBERS)('%j stops the reply, wherever it is cut', async (text) => {
    const passed: string[] = [];
    for (const [first, second] of cuts(text)) if ((await write([first, second])).stopped !== 'screen') passed.push(first);
    expect(passed).toEqual([]);
  });

  it.each(SPLIT_CAUGHT)('written with %s it stops the reply, wherever it is cut', async (_how, text) => {
    const passed: number[] = [];
    for (const [first, second] of cuts(text)) if ((await write([first, second])).stopped !== 'screen') passed.push(first.length);
    expect(passed).toEqual([]);
  });

  it.each(SPLIT_PASSING)('written with %s it still passes, wherever it is cut', async (_how, text) => {
    const stopped: number[] = [];
    for (const [first, second] of cuts(text)) if ((await write([first, second])).stopped !== null) stopped.push(first.length);
    expect(stopped).toEqual([]);
    expect((await write([text])).stopped).toBeNull();
  });
});

describe('time', () => {
  // Words of 399 characters, so that each look back is near its longest.
  const word = 'see/mac/live/desk/'.repeat(23).slice(0, 399);

  it('a reply of the greatest length in pieces of 8 characters is looked through in under 3 seconds', async () => {
    const text = `${word} `.repeat(Math.ceil(LIVE_REPLY_MAX / 400)).slice(0, LIVE_REPLY_MAX);
    const room = new FakeRoom();
    const m = await room.mac();
    const p: FakeLine<any> = await room.phone();
    await room.fromMac(m, start);
    const began = performance.now();
    for (let at = 0; at < text.length; at += 8) await room.fromMac(m, words(at, text.slice(at, at + 8)));
    const took = performance.now() - began;
    expect(p.got().filter((x) => x.t === 'stopped')).toEqual([]);
    expect(took).toBeLessThan(3000);
  });
});
