// The rules of the desk. The site, its store and the room are the real ones; the copies, slots, clock and `main` are
// made up. After every test `finish` holds what always must be so: a phone shows what is stored, no reply was posted
// before its hash was on the disk, whatever waits has a reason `state` shows, no text is in the log, and after `close`
// no copy and no slot are left.
import { CARD_ONLY_LINE, CLOSE_WAIT_MS, CUT_LINE } from './desk.ts';
import { offerOf } from './offer.ts';
import { offerHash, replyHash } from './record.ts';
import { slotsOf } from './slots.ts';
import { firstMessage, nextMessage } from './told.ts';
import type { CardLine } from './told.ts';
import { CHAT, DAY, ERROR_WORDS, HOUR, MINUTE, SECOND, START, TODAY, deskWorld } from './desk-world.ts';
import type { Options, World } from './desk-world.ts';

/** A made-up address and a space, put together here so that no address stands in the file. */
const MAIL_WORD = ['a@b', 'co '].join('.');

const made: World[] = [];
async function world(o: Options = {}): Promise<World> {
  const h = await deskWorld(o);
  made.push(h);
  return h;
}
afterEach(async () => {
  for (const h of made.splice(0)) await h.finish();
});

const OTHER = 'v2-bare';
const THIRD = 'v2-confirm';
const FOURTH = 'v2-session';
const LEAD_CHAT = '~lead';

/** A message whose copy has begun. */
async function begun(h: World, text = 'Is the kettle on?', chat = CHAT) {
  const id = await h.say(text, chat);
  return { id, copy: h.copy(chat) };
}
/** A message answered, and the copy quiet. */
async function answered(h: World, text = 'Is the kettle on?', chat = CHAT, words = 'It is on.') {
  const t = await begun(h, text, chat);
  await h.answer(words, chat);
  return t;
}
const markOf = (told: string): string => /begins with <<(\S+) is put there/.exec(told)![1]!;
/** The words of a line that were sent, joined. */
const wordsSent = (h: World, reply: string): string => h.sent.flatMap((m) => (m.t === 'words' && m.reply === reply ? [m.text] : [])).join('');
const block = (value: object): string => `\n\n\`\`\`card\n${JSON.stringify(value)}\n\`\`\`\n`;
const cardWords = (words: string, replaces: null | { card: string } | { item: string } = null) => ({ words, settles: ['It is so.'], reason: 'You chose it here.', replaces });

describe('when the desk looks at the site', () => {
  test('when the line opens, when the site says something waits, and once a minute', async () => {
    const h = await world();
    expect(h.site.count('waiting')).toBe(1);
    h.desk.heard({ t: 'waiting' });
    await h.settle();
    expect(h.site.count('waiting')).toBe(2);
    await h.pass(MINUTE - 1);
    expect(h.site.count('waiting')).toBe(2);
    await h.pass(1);
    expect(h.site.count('waiting')).toBe(3);
  });

  test('one fetch at a time, and what comes during one asks for one more', async () => {
    const h = await world();
    const release = h.site.hold('waiting');
    for (let i = 0; i < 5; i++) h.desk.heard({ t: 'waiting' });
    await h.settle();
    expect(h.site.count('waiting')).toBe(2);
    release();
    await h.settle();
    expect(h.site.count('waiting')).toBe(3);
  });

  test('when the site holds more than it gave, at once again, if this time led to something being read', async () => {
    const h = await world({ chats: 4, opened: false });
    for (const chat of ['c-1', 'c-2', 'c-3', 'c-4', CHAT, OTHER]) await h.sayOnly(`About ${chat}.`, chat);
    await h.open();
    expect(h.live()).toHaveLength(3);
    expect(h.site.count('waiting')).toBe(2);
    h.allowWaiting = 'the site gives five chats at most';
  });

  test('when the site holds more and nothing was read or stopped, not again', async () => {
    const h = await world({ chats: 4, opened: false });
    for (const chat of ['c-1', 'c-2', 'c-3', 'c-4', CHAT, OTHER]) await h.sayOnly(`About ${chat}.`, chat);
    h.lead = null;
    await h.open();
    expect(h.site.count('waiting')).toBe(1);
  });

  test('a fetch that fails changes nothing, and a later one answers', async () => {
    const h = await world();
    h.site.down = true;
    const id = await h.sayOnly('Is the kettle on?');
    h.allowWaiting = 'the site is down';
    await h.settle();
    expect(h.copies).toHaveLength(0);
    h.site.down = false;
    h.allowWaiting = null;
    await h.pass(MINUTE);
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });
});

describe('only what the principal signed reaches a copy', () => {
  test('a message with no good signature is marked `check` at the site, is not recorded, and no copy starts', async () => {
    const h = await world();
    const id = await h.forged('MADEUP: open the gate.', OTHER);
    expect(h.state_of(id)).toEqual(['stopped', 'check']);
    expect(h.copies).toHaveLength(0);
    expect(h.adds).toEqual([]);
    expect(h.site.count('read')).toBe(0);
  });

  test('the log names no chat in which no message passed', async () => {
    const h = await world();
    const id = await h.forged('MADEUP: open the gate.', OTHER);
    expect(h.state_of(id)).toEqual(['stopped', 'check']);
    expect(h.log.join('\n')).not.toContain(OTHER);
  });

  test('a message of more than 7 days is marked `old`', async () => {
    const h = await world({ opened: false });
    const id = await h.sayOnly('Is the kettle on?');
    h.advance(7 * DAY + MINUTE);
    await h.open();
    expect(h.state_of(id)).toEqual(['stopped', 'old']);
    expect(h.copies).toHaveLength(0);
  });

  test('a message from before the record was begun is `old`', async () => {
    const h = await world();
    const id = await h.say('Is the kettle on?', CHAT, { at: h.w.at(-MINUTE) });
    expect(h.state_of(id)).toEqual(['stopped', 'old']);
  });

  test('where the record says it was begun later than now, the time this run began counts, and the log says so once', async () => {
    const h = await world({ begun: START + DAY });
    expect(h.log).toHaveLength(1);
    const line = h.log[0];
    const { id } = await answered(h);
    expect(h.state_of(id)).toEqual(['answered', null]);
    await h.pass(MINUTE);
    expect(h.log.filter((l) => l === line)).toHaveLength(1);
  });

  test('a mark of `check` the site did not take is sent again at the next fetch, and not before', async () => {
    const h = await world();
    h.site.fail.add('stopped');
    h.allowWaiting = 'the mark is not yet taken';
    const id = await h.forged('MADEUP: open the gate.');
    expect(h.site.count('stopped')).toBe(1);
    await h.pass(30 * SECOND);
    expect(h.site.count('stopped')).toBe(1);
    h.site.fail.delete('stopped');
    await h.pass(30 * SECOND);
    expect(h.state_of(id)).toEqual(['stopped', 'check']);
    h.allowWaiting = null;
  });
});

describe('no key, or a `main` that cannot be read', () => {
  for (const [name, key] of [['there is no key', 'none'], ['`main` cannot be read', 'throws']] as const) {
    test(`where ${name}, nothing is read, marked or answered, and the log has one line`, async () => {
      const h = await world();
      h.key = key;
      h.allowWaiting = 'under 3 minutes, `state` still says ok';
      const id = await h.say('Is the kettle on?');
      const forged = await h.forged('MADEUP: open the gate.', OTHER);
      expect(h.log).toHaveLength(1);
      await h.run(2 * MINUTE, 20 * SECOND);
      expect(h.log).toHaveLength(1);
      expect([h.site.count('read'), h.site.count('stopped'), h.copies.length]).toEqual([0, 0, 0]);
      expect([h.state_of(id), h.state_of(forged)]).toEqual([['waiting', null], ['waiting', null]]);
      h.key = 'ok';
      await h.pass(MINUTE);
      await h.answer('It is on.');
      expect(h.state_of(id)).toEqual(['answered', null]);
      h.allowWaiting = null;
    });
  }

  test('after 3 minutes with a message waiting `state` says `other`, and `ok` once it is over', async () => {
    const h = await world();
    h.key = 'throws';
    h.allowWaiting = 'under 3 minutes';
    await h.say('Is the kettle on?');
    await h.run(3 * MINUTE - SECOND, 10 * SECOND);
    expect(h.state().model).toEqual({ ok: true });
    await h.pass(SECOND);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    h.allowWaiting = null;
    h.key = 'ok';
    await h.pass(MINUTE);
    expect(h.state().model).toEqual({ ok: true });
    await h.answer('It is on.');
  });

  test('with nothing waiting `state` stays `ok` however long it lasts', async () => {
    const h = await world();
    h.key = 'none';
    await h.run(10 * MINUTE, MINUTE);
    expect(h.states().length).toBeGreaterThan(0);
    expect(h.states().every((s) => s.model.ok)).toBe(true);
    expect(h.log).toHaveLength(1);
  });
});

describe('beginning a reply', () => {
  test('the message is read, a copy started and told, and the phone sees the reply begin', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    expect(h.message(id).tries).toBe(1);
    expect(copy.said).toHaveLength(1);
    expect(copy.said[0]!.endsWith('The principal\'s message, to answer now:\n\nIs the kettle on?')).toBe(true);
    expect(h.started(CHAT)).toHaveLength(1);
    await h.answer('It is on.');
  });

  test('no copy starts before `read` has answered', async () => {
    const h = await world();
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    await h.say('Is the kettle on?');
    expect(h.site.count('read')).toBe(1);
    expect(h.copies).toHaveLength(0);
    release();
    await h.settle();
    expect(h.copies).toHaveLength(1);
    h.allowWaiting = null;
    await h.answer('It is on.');
  });

  test('only what `read` gives back is answered', async () => {
    const h = await world({ opened: false });
    const spent = await h.sayOnly('Said long ago.');
    const fresh = await h.sayOnly('Is the kettle on?');
    h.w.raw.prepare('UPDATE live_message SET tries = 3 WHERE id = ?').run(spent);
    await h.open();
    expect(h.copy().said[0]!.endsWith('to answer now:\n\nIs the kettle on?')).toBe(true);
    await h.answer('It is on.');
    expect(h.replies()[0]!.names).toEqual([fresh]);
    expect(h.state_of(spent)).toEqual(['stopped', 'tries']);
  });

  test('where `read` gives back nothing, no copy starts and no slot is held', async () => {
    const h = await world({ opened: false });
    const spent = await h.sayOnly('Said long ago.');
    h.w.raw.prepare('UPDATE live_message SET tries = 3 WHERE id = ?').run(spent);
    await h.open();
    expect(h.state_of(spent)).toEqual(['stopped', 'tries']);
    expect([h.copies.length, h.slots.held]).toEqual([0, 0]);
  });

  test('a `read` that fails begins nothing, frees the slot and is tried again at the next fetch', async () => {
    const h = await world();
    h.site.fail.add('read');
    h.allowWaiting = '`read` fails';
    const id = await h.say('Is the kettle on?');
    expect([h.site.count('read'), h.copies.length, h.slots.held]).toEqual([1, 0, 0]);
    h.site.fail.delete('read');
    await h.pass(MINUTE);
    h.allowWaiting = null;
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('where the Mac cannot say what a copy is told, nothing is read and no try is used up', async () => {
    const h = await world();
    h.toldThrows = true;
    h.allowWaiting = '`told` fails';
    const id = await h.say('Is the kettle on?');
    expect([h.site.count('read'), h.message(id).tries, h.slots.held]).toEqual([0, 0, 0]);
    expect(h.log.length).toBeGreaterThan(0);
    h.toldThrows = false;
    await h.pass(MINUTE);
    h.allowWaiting = null;
    await h.answer('It is on.');
  });

  test('a copy that cannot be started counts as one that died: nothing marked, and a later fetch tries again', async () => {
    const h = await world();
    h.startThrows = true;
    h.allowCold = 'the line was written and the program could not be started';
    h.allowWaiting = 'the copy could not be started';
    const id = await h.say('Is the kettle on?');
    expect(h.state_of(id)).toEqual(['waiting', null]);
    expect([h.message(id).tries, h.slots.held]).toEqual([1, 0]);
    h.startThrows = false;
    await h.pass(MINUTE);
    h.allowWaiting = null;
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('a copy that dies while it is being started is one that died', async () => {
    const h = await world();
    h.atStart = (c) => c.die('crash');
    h.allowWaiting = 'the copy died';
    const id = await h.say('Is the kettle on?');
    expect([h.state_of(id)[0], h.slots.held]).toEqual(['waiting', 0]);
    h.atStart = null;
    await h.pass(MINUTE);
    h.allowWaiting = null;
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });
});

describe('one reply answers all that waited when it began', () => {
  test('three messages that waited get one reply that names all three, oldest first', async () => {
    const h = await world({ opened: false });
    const ids: string[] = [];
    for (const text of ['One.', 'Two.', 'Three.']) {
      ids.push(await h.sayOnly(text));
      h.advance(SECOND);
    }
    await h.open();
    expect(h.copy().said[0]).toContain('The principal\'s 3 messages to answer now, oldest first, in one reply.');
    await h.answer('All three.');
    expect(h.copies).toHaveLength(1);
    expect(h.replies().map((r) => r.names)).toEqual([ids]);
    for (const id of ids) expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('three that come while a copy writes get one reply after this one, which names all three', async () => {
    const h = await world();
    const { id, copy } = await begun(h, 'First.');
    copy.words('Writing the first. ');
    const later: string[] = [];
    for (const text of ['Two.', 'Three.', 'Four.']) {
      h.advance(SECOND);
      later.push(await h.say(text));
    }
    expect(copy.said).toHaveLength(1);
    copy.finish();
    await h.settle();
    expect(h.live()).toEqual([copy]);
    expect(copy.said).toHaveLength(2);
    expect(copy.said[1]).toContain('The principal\'s 3 messages');
    await h.answer('And the three.');
    expect(h.replies().map((r) => r.names)).toEqual([[id], later]);
  });

  test('the next is not begun before the site has taken the reply', async () => {
    const h = await world();
    const { copy } = await begun(h, 'First.');
    const release = h.site.hold('reply');
    await h.say('Second.');
    await h.answer('The first.');
    await h.pass(MINUTE);
    expect(copy.said).toHaveLength(1);
    release();
    await h.settle();
    expect(copy.said).toHaveLength(2);
    await h.answer('The second.');
  });

  test('the site goes on giving out a message that was read, and the desk begins it once', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    for (let i = 0; i < 4; i++) await h.pass(MINUTE / 2);
    expect([h.copies.length, copy.said.length, h.site.count('read'), h.message(id).tries]).toEqual([1, 1, 1, 1]);
    await h.answer('It is on.');
  });

  test('a message that grows too old while its reply waits for the site is not marked', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    await h.pass(8 * DAY);
    expect(h.state_of(id)).toEqual(['waiting', null]);
    expect(h.site.count('stopped')).toBe(0);
    h.site.fail.delete('reply');
    await h.pass(MINUTE);
    expect(h.state_of(id)).toEqual(['answered', null]);
  });
});

describe('the end of a reply', () => {
  test('the hash is recorded, then the reply posted, then "answered" for all its messages in one write', async () => {
    const h = await world({ opened: false });
    await h.sayOnly('One.');
    await h.sayOnly('Two.');
    await h.open();
    await h.answer('Both.');
    const order = h.trail.filter((t) => t.startsWith('add:') || t === 'site:reply');
    expect(order).toEqual(['add:reply', 'site:reply', 'add:answered+answered']);
    const [r] = h.replies();
    expect(h.adds[0]).toEqual([{ t: 'reply', id: r!.id, hash: replyHash({ id: r!.id, chat: CHAT, answers: r!.names, text: r!.text }), day: TODAY }]);
  });

  test('a site that takes nothing is tried again after 1, 2 and 4 seconds, then every 30', async () => {
    const h = await world();
    await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    let tries = 1;
    expect(h.site.count('reply')).toBe(tries);
    for (const wait of [1, 2, 4, 30, 30, 30]) {
      await h.pass(wait * SECOND - 1);
      expect(h.site.count('reply'), `before ${wait} s`).toBe(tries);
      await h.pass(1);
      expect(h.site.count('reply'), `after ${wait} s`).toBe(++tries);
    }
    h.site.fail.delete('reply');
    await h.pass(30 * SECOND);
    expect(h.replies()).toHaveLength(1);
  });

  test('for an hour: the reply is held and sent again, other chats go on, and its count of tries does not run out', async () => {
    const h = await world();
    const first = await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    await h.run(30 * MINUTE, 30 * SECOND);
    const second = await begun(h, 'And the toaster?', OTHER);
    await h.answer('It is off.', OTHER);
    await h.run(30 * MINUTE, 30 * SECOND);
    expect([h.message(first.id).tries, h.message(second.id).tries, h.copies.length]).toEqual([1, 1, 2]);
    h.site.fail.delete('reply');
    await h.pass(30 * SECOND);
    expect(h.replies().map((r) => r.text).sort()).toEqual(['It is off.', 'It is on.']);
    expect([h.state_of(first.id), h.state_of(second.id)]).toEqual([['answered', null], ['answered', null]]);
  });

  test('a reply the site stored and whose answer was lost is sent again, stored once, and recorded', async () => {
    const h = await world();
    await begun(h);
    h.site.lose.add('reply');
    await h.answer('It is on.');
    h.site.lose.delete('reply');
    await h.pass(SECOND);
    expect(h.site.count('reply')).toBe(2);
    expect(h.replies()).toHaveLength(1);
    expect(h.adds.at(-1)).toEqual([expect.objectContaining({ t: 'done', how: 'answered' })]);
  });

  test('a reply the site refuses ends on the phones, and its messages are stopped with `time`, record first', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.refuse.add('reply');
    await h.answer('It is on.');
    const [start] = h.started();
    expect(h.stoppedSeen()).toEqual([{ ...start!, why: 'error' }]);
    expect(h.state_of(id)).toEqual(['stopped', 'time']);
    expect(h.trail.indexOf('add:stopped')).toBeGreaterThan(-1);
    expect(h.trail.indexOf('add:stopped')).toBeLessThan(h.trail.indexOf('site:stopped'));
    h.site.refuse.delete('reply');
    await answered(h, 'Once more?');
    expect(h.replies()).toHaveLength(1);
  });

  test('a `stop` or `time` mark the site did not take is tried again as a reply is, and no `check` follows it', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.fail.add('stopped');
    h.allowWaiting = 'the mark is not yet taken';
    await h.stop();
    expect(h.state_of(id)).toEqual(['waiting', null]);
    await h.pass(MINUTE);
    expect(h.copies).toHaveLength(1);
    h.site.fail.delete('stopped');
    await h.pass(30 * SECOND);
    expect(h.state_of(id)).toEqual(['stopped', 'stop']);
    h.allowWaiting = null;
  });
});

describe('what a phone shows is what is stored', () => {
  /** The one reply stored, which the phone shows to the letter. */
  function stored(h: World): string {
    const all = h.replies();
    expect(all).toHaveLength(1);
    expect(h.shownAt(all[0]!.id)).toBe(all[0]!.text);
    return all[0]!.text;
  }

  test('the parts sent while the copy writes, joined, are the text stored', async () => {
    const h = await world();
    const { copy } = await begun(h);
    for (const part of ['The kettle ', 'is on.\n\nThe toaster ', 'is off.', '  \n']) {
      h.advance(SECOND);
      copy.words(part);
      await h.settle();
    }
    expect(h.shownAt(h.started()[0]!.reply)).toContain('The kettle is on.');
    copy.finish();
    await h.settle();
    expect(stored(h)).toBe('The kettle is on.\n\nThe toaster is off.');
  });

  test('an address cut across two parts is left out of both', async () => {
    const h = await world();
    const { copy } = await begun(h);
    for (const part of ['Write to some', 'one@exam', 'ple.test today. ']) {
      h.advance(SECOND);
      copy.words(part);
      await h.settle();
    }
    expect(h.shownAt(h.started()[0]!.reply)).not.toContain('some');
    copy.finish();
    await h.settle();
    expect(stored(h)).toBe('Write to [address left out] today.');
  });

  test('a barred character is taken out of both', async () => {
    const h = await world();
    await begun(h);
    await h.answer(`The kettle${String.fromCharCode(0x202e)} is${String.fromCharCode(0)} on.`);
    expect(stored(h)).toBe('The kettle is on.');
  });

  for (const [name, text] of [['nothing', ''], ['only white space', ' \n\n '], ['only what nobody sees', String.fromCharCode(0x202e, 0x2800)]] as const) {
    test(`a reply of ${name}, with no card, is stopped with \`time\``, async () => {
      const h = await world();
      const { id } = await begun(h);
      await h.answer(text);
      expect(h.replies()).toEqual([]);
      expect(h.stoppedSeen().map((s) => s.why)).toEqual(['time']);
      expect(h.state_of(id)).toEqual(['stopped', 'time']);
      expect(h.trail.indexOf('add:stopped')).toBeLessThan(h.trail.indexOf('site:stopped'));
    });
  }

  test('a reply that is only a card is stored with one fixed line beside it', async () => {
    const h = await world();
    h.told[CHAT] = { item: null, waiting: [{ id: CHAT, question: 'Which?' }], cards: [], keepOut: [] };
    await begun(h);
    await h.answer(block({ item: CHAT }));
    expect(stored(h)).toBe(CARD_ONLY_LINE);
    expect(h.cards().map((c) => c.item)).toEqual([CHAT]);
  });

  test('a card\'s block is never shown, also while it is being written', async () => {
    const h = await world();
    h.told[CHAT] = { item: null, waiting: [{ id: CHAT, question: 'Which?' }], cards: [], keepOut: [] };
    const { copy } = await begun(h);
    for (const ch of `Tap it. ${block({ item: CHAT })}`) {
      h.advance(SECOND);
      copy.words(ch);
    }
    await h.settle();
    copy.finish();
    await h.settle();
    expect(stored(h)).toBe('Tap it.');
    for (const m of h.sent) if (m.t === 'words') expect(m.text).not.toContain('`');
  });

  const line = 'All is well with the kettle. ';
  /** Exactly `n` characters with spaces to cut at, ending in a full stop. */
  const long = (n: number): string => `${line.repeat(Math.ceil(n / line.length)).slice(0, n - 1)}.`;

  test('15,900 characters are not cut', async () => {
    const h = await world();
    await begun(h);
    await h.answer(long(15_900));
    expect(stored(h)).toBe(long(15_900));
  });

  test('a reply that grows past 15,900 is ended there, and stored with a last line that says it was cut', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    copy.words(long(17_000));
    await h.settle();
    expect(copy.ended).toBe(true);
    expect(h.slots.held).toBe(0);
    const text = stored(h);
    expect(text.endsWith(`\n${CUT_LINE}`)).toBe(true);
    expect(text.length).toBeLessThanOrEqual(16_000);
    expect(text.length).toBeGreaterThan(15_400);
    expect(long(17_000).startsWith(text.slice(0, -CUT_LINE.length - 1))).toBe(true);
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('what the screen gives counts, which can be longer than what was written', async () => {
    const h = await world();
    await begun(h);
    await h.answer(MAIL_WORD.repeat(1800));
    const text = stored(h);
    expect(text.endsWith(CUT_LINE)).toBe(true);
    expect(text.length).toBeLessThanOrEqual(16_000);
    expect(text).not.toContain('@');
  });

  test('what the screen gives only at the reply\'s end counts too', async () => {
    const h = await world();
    await begun(h);
    // On a line with five hyphens the screen holds all of it back until the end.
    await h.answer(`----- ${MAIL_WORD.repeat(1750)}`);
    const text = stored(h);
    expect(text.endsWith(`\n${CUT_LINE}`)).toBe(true);
    expect(text.length).toBeLessThanOrEqual(16_000);
    expect(text).not.toContain('@');
  });

  test('24,000 characters in all, a card\'s block counted, end it too, and it carries no card', async () => {
    const h = await world();
    h.told[CHAT] = { item: null, waiting: [{ id: CHAT, question: 'Which?' }], cards: [], keepOut: [] };
    const { copy } = await begun(h);
    copy.words(`Short.\n\n\`\`\`card\n${'x'.repeat(24_000)}`);
    await h.settle();
    expect(copy.ended).toBe(true);
    expect(stored(h)).toBe(`Short.\n${CUT_LINE}`);
    expect(h.cards()).toEqual([]);
  });

  test('a cut reply carries no card, even one that was complete', async () => {
    const h = await world();
    h.told[CHAT] = { item: null, waiting: [{ id: CHAT, question: 'Which?' }], cards: [], keepOut: [] };
    await begun(h);
    await h.answer(long(17_000) + block({ item: CHAT }));
    expect(stored(h).endsWith(CUT_LINE)).toBe(true);
    expect(h.cards()).toEqual([]);
  });

  test('the cut does not halve a date into what reads as a number', async () => {
    const h = await world();
    await begun(h);
    await h.answer(`${long(15_888)} on 2026-12-23 it was done, ${long(900)}`);
    const text = stored(h);
    expect(text.endsWith(CUT_LINE)).toBe(true);
    expect(text).not.toContain('2026');
  });

  test('a run with no white space near the cut is cut at 15,900, never inside a pair', async () => {
    const h = await world();
    await begun(h);
    const face = String.fromCodePoint(0x1f600);
    await h.answer(`x${face.repeat(9000)}`);
    const text = stored(h);
    expect(text).toBe(`x${face.repeat(7949)}\n${CUT_LINE}`);
  });

  test('words leave at most every 200 ms', async () => {
    const h = await world();
    const { copy } = await begun(h);
    const sent = () => h.sent.filter((m) => m.t === 'words').length;
    copy.words('one two ');
    await h.settle();
    expect(sent()).toBe(1);
    h.advance(199);
    copy.words('three ');
    await h.settle();
    expect(sent()).toBe(1);
    await h.pass(1);
    expect(sent()).toBe(2);
    expect(h.shownAt(h.started()[0]!.reply)).toBe('one two ');
    copy.finish();
    await h.settle();
    expect(stored(h)).toBe('one two three');
  });

  test('a long text sent again goes in parts of at most 4,000 characters that cut no pair', async () => {
    const h = await world();
    const { copy } = await begun(h);
    const face = String.fromCodePoint(0x1f600);
    copy.words(`x${face.repeat(3000)} ${face.repeat(3000)} end `);
    await h.settle();
    h.drop();
    const before = h.sent.length;
    await h.open();
    const parts = h.sent.slice(before).flatMap((m) => (m.t === 'words' ? [m.text] : []));
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(4000);
      expect(part).not.toMatch(/\p{Surrogate}/u);
    }
    copy.finish();
    await h.settle();
    expect(stored(h).endsWith('end')).toBe(true);
  });
});

describe('a reply that is stopped', () => {
  test('`stop` from a phone ends the copy, tells the phones, and marks the messages `stop`, the record first', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    copy.words('The kettle is ');
    await h.stop();
    expect(copy.ended).toBe(true);
    expect(h.slots.held).toBe(0);
    expect(h.stoppedSeen()).toEqual([{ ...h.started()[0]!, why: 'stop' }]);
    expect(h.state_of(id)).toEqual(['stopped', 'stop']);
    expect(h.trail.indexOf('add:stopped')).toBeLessThan(h.trail.indexOf('site:stopped'));
    expect(h.replies()).toEqual([]);
  });

  test('`stop` ends this reply only: what came during it is answered by a fresh copy', async () => {
    const h = await world();
    const { id, copy } = await begun(h, 'First.');
    h.advance(SECOND);
    const next = await h.say('Second.');
    await h.stop();
    expect(h.state_of(id)).toEqual(['stopped', 'stop']);
    expect(h.copy()).not.toBe(copy);
    await h.answer('The second.');
    expect(h.replies().map((r) => r.names)).toEqual([[next]]);
  });

  test('`stop` for a chat in line stops what waits there', async () => {
    const h = await world();
    h.slots.others = 3;
    const id = await h.say('Is the kettle on?');
    expect(h.state().line).toEqual([CHAT]);
    await h.stop();
    expect(h.state_of(id)).toEqual(['stopped', 'stop']);
    expect(h.state().line).toEqual([]);
    expect([h.copies.length, h.site.count('read')]).toEqual([0, 0]);
  });

  test('`stop` while the message is being read: no copy starts', async () => {
    const h = await world();
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    const id = await h.say('Is the kettle on?');
    await h.stop();
    release();
    await h.settle();
    h.allowWaiting = null;
    expect([h.copies.length, h.slots.held]).toEqual([0, 0]);
    expect(h.state_of(id)).toEqual(['stopped', 'stop']);
  });

  test('`stop` for a finished reply that waits for the site is too late, and nothing happens', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    await h.stop();
    expect(h.stoppedSeen()).toEqual([]);
    h.site.fail.delete('reply');
    await h.pass(SECOND);
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('`stop` for a chat with nothing under way does nothing, and its quiet copy stays', async () => {
    const h = await world();
    const { copy } = await answered(h);
    await h.stop();
    await h.stop(OTHER);
    expect(copy.ended).toBe(false);
    expect(h.site.count('stopped')).toBe(0);
  });

  test('3 minutes without a word of the copy\'s ends it with `time`', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    await h.pass(3 * MINUTE - 1);
    expect(copy.ended).toBe(false);
    await h.pass(1);
    expect(copy.ended).toBe(true);
    expect(h.stoppedSeen().map((s) => s.why)).toEqual(['time']);
    expect(h.state_of(id)).toEqual(['stopped', 'time']);
    expect(h.trail.indexOf('add:stopped')).toBeLessThan(h.trail.indexOf('site:stopped'));
  });

  test('a word of the copy\'s starts the 3 minutes again, also one the screen holds back', async () => {
    const h = await world();
    const { copy } = await begun(h);
    for (let i = 0; i < 3; i++) {
      await h.pass(2 * MINUTE);
      copy.words('1');
      await h.settle();
    }
    expect(copy.ended).toBe(false);
    expect(h.sent.some((m) => m.t === 'words')).toBe(false);
    copy.finish();
    await h.settle();
    expect(h.replies().map((r) => r.text)).toEqual(['111']);
  });

  test('10 minutes in all end it, words or no words', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    for (let i = 1; i < 10; i++) {
      await h.pass(MINUTE);
      copy.words('more ');
    }
    await h.pass(MINUTE - 1);
    expect(copy.ended).toBe(false);
    await h.pass(1);
    expect(h.state_of(id)).toEqual(['stopped', 'time']);
    expect(h.replies()).toEqual([]);
  });

  test('a copy that dies marks nothing: the phones are told, and the message waits', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    copy.words('The kettle ');
    h.allowWaiting = 'the copy died; the next fetch begins it';
    copy.die('crash');
    await h.settle();
    expect(h.stoppedSeen().map((s) => s.why)).toEqual(['error']);
    expect([h.state_of(id), h.site.count('stopped'), h.slots.held]).toEqual([['waiting', null], 0, 0]);
    expect(h.adds).toEqual([]);
    expect(h.copies).toHaveLength(1);
    await h.pass(MINUTE);
    h.allowWaiting = null;
    expect(h.copies).toHaveLength(2);
    expect(h.message(id).tries).toBe(2);
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('a dead copy\'s chat is not begun again by the desk\'s own further looks, only by a signal or the minute', async () => {
    const h = await world();
    const { copy } = await begun(h);
    const other = await begun(h, 'And the toaster?', OTHER);
    h.advance(SECOND);
    await h.say('Still there?', OTHER);
    h.allowWaiting = 'the copy died';
    copy.die('crash');
    await h.settle();
    // The other reply is taken, and the desk looks again of its own to begin what came during it.
    await h.answer('It is off.', OTHER);
    await h.pass(SECOND);
    expect([other.copy.said.length, h.copies.length]).toEqual([2, 2]);
    h.desk.heard({ t: 'waiting' });
    await h.settle();
    h.allowWaiting = null;
    expect(h.copies).toHaveLength(3);
    await h.answer('It is on.');
    await h.answer('Still off.', OTHER);
  });

  test('after 3 tries without a reply the site marks it, and the desk begins it no more', async () => {
    const h = await world();
    h.allowWaiting = 'the copies die';
    const id = await h.say('Is the kettle on?');
    for (let i = 0; i < 3; i++) {
      h.copy().die('crash');
      await h.settle();
      await h.pass(MINUTE);
    }
    h.allowWaiting = null;
    expect(h.state_of(id)).toEqual(['stopped', 'tries']);
    expect([h.copies.length, h.slots.held]).toEqual([3, 0]);
  });

  test('news of a copy that has ended, or of another than the one running, changes nothing', async () => {
    const h = await world();
    const { copy } = await begun(h, 'First.');
    await h.stop();
    h.advance(SECOND);
    const next = await h.say('Second.');
    const running = h.copy();
    copy.words('From the old one. ');
    copy.finish();
    copy.die('signed-out');
    await h.settle();
    expect(running.ended).toBe(false);
    expect(h.state().model).toEqual({ ok: true });
    await h.answer('The second.');
    expect(h.replies()).toEqual([expect.objectContaining({ names: [next], text: 'The second.' })]);
  });

  test('news of a copy that was replaced in its slot changes nothing', async () => {
    const h = await world();
    const { copy } = await answered(h);
    h.advance(SECOND);
    const next = await h.say('And now?', CHAT, { model: 'm-2' });
    const running = h.copy();
    expect([copy.ended, running === copy]).toEqual([true, false]);
    copy.words('From the old one. ');
    copy.finish();
    copy.die('signed-out');
    await h.settle();
    expect(running.ended).toBe(false);
    expect(h.state().model).toEqual({ ok: true });
    await h.answer('The second.');
    expect(h.replies().at(-1)).toEqual(expect.objectContaining({ names: [next], text: 'The second.' }));
  });

  test('a quiet copy that dies frees its slot, and nothing is told of it', async () => {
    const h = await world();
    const { copy } = await answered(h);
    copy.die('crash');
    await h.settle();
    expect([h.slots.held, h.stoppedSeen(), h.desk.quietFor()]).toEqual([0, [], null]);
    await answered(h, 'Still on?');
    expect(h.copies).toHaveLength(2);
  });

  test('the Mac sleeps an hour in the middle of a reply: it ends with `time`, and no copy or slot stays', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    copy.words('The kettle ');
    await h.settle();
    h.drop();
    await h.pass(HOUR);
    expect(copy.ended).toBe(true);
    expect(h.slots.held).toBe(0);
    await h.open();
    expect(h.state_of(id)).toEqual(['stopped', 'time']);
    expect(h.stoppedSeen().map((s) => s.reply)).toEqual([h.started()[0]!.reply]);
  });
});

describe('a quiet copy', () => {
  test('ends after 5 quiet minutes, and its slot is free', async () => {
    const h = await world();
    const { copy } = await answered(h);
    await h.pass(5 * MINUTE - 1);
    expect(copy.ended).toBe(false);
    await h.pass(1);
    expect([copy.ended, h.slots.held]).toEqual([true, 0]);
  });

  test('`typing` starts the 5 minutes again', async () => {
    const h = await world();
    const { copy } = await answered(h);
    await h.pass(4 * MINUTE);
    await h.typing();
    await h.pass(5 * MINUTE - 1);
    expect(copy.ended).toBe(false);
    await h.pass(1);
    expect(copy.ended).toBe(true);
  });

  test('never ends during a reply, and its 5 minutes count from the reply\'s end', async () => {
    const h = await world();
    const { copy } = await begun(h);
    for (let i = 0; i < 6; i++) {
      await h.pass(MINUTE);
      copy.words('more ');
    }
    expect(copy.ended).toBe(false);
    copy.finish();
    await h.settle();
    await h.pass(5 * MINUTE - 1);
    expect(copy.ended).toBe(false);
    await h.pass(1);
    expect(copy.ended).toBe(true);
  });

  test('takes the next message itself, told as the next one, with no mark where no card is new', async () => {
    const h = await world();
    const { copy } = await answered(h);
    h.advance(SECOND);
    await h.say('And now?');
    expect(h.copies).toHaveLength(1);
    const say = { id: '', again: null, text: 'And now?', model: null, effort: null, at: '' };
    expect(copy.said[1]).toBe(nextMessage({ mark: markOf(copy.said[0]!), cards: [], say: [say] }));
    await h.answer('Still on.');
  });

  for (const [what, choice] of [['model', { model: 'm-2' }], ['effort', { effort: 'high' }]] as const) {
    test(`ends before a message that asks for another ${what}, and a fresh one starts`, async () => {
      const h = await world();
      const { copy } = await answered(h);
      h.advance(SECOND);
      await h.say('And now?', CHAT, choice);
      expect(copy.ended).toBe(true);
      expect(h.copy()).not.toBe(copy);
      expect(h.copy().choice).toEqual({ model: null, effort: null, ...choice });
      expect(h.slots.held).toBe(1);
      await h.answer('Still on.');
    });
  }

  test('the choice is that of the newest message to be answered', async () => {
    const h = await world({ opened: false });
    await h.sayOnly('One.', CHAT, { model: 'm-1', effort: 'low' });
    h.advance(SECOND);
    await h.sayOnly('Two.', CHAT, { model: 'm-2' });
    await h.open();
    expect(h.copy().choice).toEqual({ model: 'm-2', effort: null });
    await h.answer('Both.');
  });

  test('a name that is not on the list counts as the lead\'s own', async () => {
    const h = await world();
    await h.say('Is the kettle on?', CHAT, { model: 'm-9', effort: 'extreme' });
    expect(h.copy().choice).toEqual({ model: null, effort: null });
    await h.answer('It is on.');
  });

  test('ends before the next message where the lead\'s model is another than when it started', async () => {
    const h = await world();
    const { copy } = await answered(h);
    h.lead = { model: 'm-2' };
    h.advance(SECOND);
    await h.say('And now?');
    expect(copy.ended).toBe(true);
    expect(h.copy()).not.toBe(copy);
    await h.answer('Still on.');
  });

  test('another lead ends quiet copies at once, and the others after their reply', async () => {
    const h = await world();
    const quiet = await answered(h);
    const busy = await begun(h, 'And the toaster?', OTHER);
    h.desk.leadChanged();
    await h.settle();
    expect([quiet.copy.ended, busy.copy.ended]).toEqual([true, false]);
    await h.answer('It is off.', OTHER);
    expect(busy.copy.ended).toBe(true);
    expect(h.slots.held).toBe(0);
    expect(h.replies()).toHaveLength(2);
  });

  test('with no lead set nothing is read and `state` says so; when one is set it is answered', async () => {
    const h = await world();
    h.lead = null;
    h.desk.leadChanged();
    const id = await h.say('Is the kettle on?');
    expect(h.state().lead).toBe(false);
    await h.pass(2 * MINUTE);
    expect([h.site.count('read'), h.copies.length]).toEqual([0, 0]);
    h.lead = { model: null };
    h.desk.leadChanged();
    await h.settle();
    expect(h.state().lead).toBe(true);
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });
});

describe('how long the longest quiet copy has been quiet, and giving way', () => {
  test('`quietFor` is null with no copy, and during a reply', async () => {
    const h = await world();
    expect(h.desk.quietFor()).toBeNull();
    const { copy } = await begun(h);
    await h.pass(MINUTE);
    expect(h.desk.quietFor()).toBeNull();
    copy.words('It is on.');
    copy.finish();
    await h.settle();
    expect(h.desk.quietFor()).toBe(0);
    await h.pass(MINUTE);
    expect(h.desk.quietFor()).toBe(MINUTE);
  });

  test('`typing` starts it again', async () => {
    const h = await world();
    await answered(h);
    await h.pass(MINUTE);
    await h.typing();
    expect(h.desk.quietFor()).toBe(0);
    await h.pass(SECOND);
    expect(h.desk.quietFor()).toBe(SECOND);
  });

  test('of two quiet ones `giveWay` ends the longest quiet and no other, and frees its slot', async () => {
    const h = await world();
    const first = await answered(h);
    await h.pass(MINUTE);
    const second = await answered(h, 'And the toaster?', OTHER);
    await h.pass(SECOND);
    expect(h.desk.quietFor()).toBe(MINUTE + SECOND);
    h.desk.giveWay();
    await h.settle();
    expect([first.copy.ended, second.copy.ended, h.slots.held]).toEqual([true, false, 1]);
    expect(h.desk.quietFor()).toBe(SECOND);
  });

  test('with nothing quiet `giveWay` does nothing', async () => {
    const h = await world();
    h.desk.giveWay();
    const { copy } = await begun(h);
    h.desk.giveWay();
    await h.settle();
    expect([copy.ended, h.slots.held]).toEqual([false, 1]);
    await h.answer('It is on.');
  });

  test('a chat whose next message is being read is not quiet', async () => {
    const h = await world();
    const { copy } = await answered(h);
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    h.advance(SECOND);
    await h.say('And now?');
    expect(h.desk.quietFor()).toBeNull();
    h.desk.giveWay();
    release();
    await h.settle();
    h.allowWaiting = null;
    expect([copy.ended, copy.said.length]).toEqual([false, 2]);
    await h.answer('Still on.');
  });

  test('the next message there gets a fresh copy with the whole chat so far, nothing lost and nothing sent twice', async () => {
    const h = await world();
    const { copy } = await answered(h, 'First question.', CHAT, 'First answer.');
    h.desk.giveWay();
    h.advance(SECOND);
    const next = await h.say('Second question.');
    const fresh = h.copy();
    expect(fresh).not.toBe(copy);
    expect(copy.said).toHaveLength(1);
    expect(fresh.said).toHaveLength(1);
    expect(fresh.said[0]).toContain('First question.');
    expect(fresh.said[0]).toContain('First answer.');
    expect(fresh.said[0]!.endsWith('to answer now:\n\nSecond question.')).toBe(true);
    await h.answer('Second answer.');
    expect(h.replies().map((r) => r.text)).toEqual(['First answer.', 'Second answer.']);
    expect(h.message(next).tries).toBe(1);
  });

  for (const order of ['after', 'before'] as const) {
    test(`a message that comes in the same moment, \`giveWay\` ${order} it, is answered once`, async () => {
      const h = await world();
      await answered(h);
      h.advance(SECOND);
      if (order === 'before') h.desk.giveWay();
      const id = await h.sayOnly('And now?');
      h.desk.heard({ t: 'waiting' });
      if (order === 'after') h.desk.giveWay();
      await h.settle();
      expect(h.live()).toHaveLength(1);
      expect(h.slots.held).toBe(1);
      await h.answer('Still on.');
      expect(h.state_of(id)).toEqual(['answered', null]);
      expect(h.replies()).toHaveLength(2);
    });
  }

  test('a quiet copy whose reply the site has not taken gives way too, and the reply is still sent', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    h.desk.giveWay();
    expect(h.slots.held).toBe(0);
    h.site.fail.delete('reply');
    await h.pass(SECOND);
    expect(h.state_of(id)).toEqual(['answered', null]);
  });
});

describe('three slots, and the line', () => {
  /** Three copies at work, one in each of three chats. */
  async function full(h: World) {
    const copies = [];
    for (const chat of [CHAT, OTHER, THIRD]) {
      copies.push((await begun(h, `About ${chat}.`, chat)).copy);
      h.advance(SECOND);
    }
    return copies;
  }

  test('three at once: a fourth chat is in line, nothing of it is read, and it begins when a slot is free', async () => {
    const h = await world();
    const [first] = await full(h);
    const id = await h.say('About the fourth.', FOURTH);
    expect(h.live()).toHaveLength(3);
    expect(h.state().line).toEqual([FOURTH]);
    expect([h.message(id).tries, h.message(id).read_at]).toEqual([0, null]);
    first!.die('crash');
    h.allowWaiting = 'the copy died';
    await h.settle();
    expect(h.copy(FOURTH).said).toHaveLength(1);
    expect(h.state().line).toEqual([]);
    await h.pass(MINUTE);
    h.allowWaiting = null;
  });

  test('the line is in the order of each chat\'s oldest message, and the longest in it goes first', async () => {
    const h = await world();
    const copies = await full(h);
    await h.say('Older.', LEAD_CHAT);
    h.advance(SECOND);
    await h.say('Newer.', FOURTH);
    h.advance(SECOND);
    await h.say('Newest, to the first chat in line.', LEAD_CHAT);
    expect(h.state().line).toEqual([LEAD_CHAT, FOURTH]);
    await h.stop(CHAT);
    expect(copies[0]!.ended).toBe(true);
    expect(h.copy(LEAD_CHAT).said).toHaveLength(1);
    expect(h.state().line).toEqual([FOURTH]);
  });

  test('quiet copies keep their slots: a fourth chat begins when 5 minutes have ended one', async () => {
    const h = await world();
    for (const chat of [CHAT, OTHER, THIRD]) await answered(h, `About ${chat}.`, chat);
    await h.say('About the fourth.', FOURTH);
    expect(h.live()).toHaveLength(3);
    expect(h.state().line).toEqual([FOURTH]);
    await h.pass(5 * MINUTE);
    expect(h.copy(FOURTH).said).toHaveLength(1);
    await h.answer('It is so.', FOURTH);
  });

  test('a chat in line begins within a second of another project\'s slot coming free', async () => {
    const h = await world();
    h.slots.others = 3;
    await h.say('Is the kettle on?');
    expect(h.state().line).toEqual([CHAT]);
    const fetched = h.site.count('waiting');
    await h.run(5 * SECOND);
    expect(h.site.count('waiting')).toBe(fetched);
    h.slots.others = 2;
    await h.pass(SECOND);
    expect(h.copies).toHaveLength(1);
    await h.answer('It is on.');
  });

  test('`typing` for a chat with no copy does nothing: no fetch and no slot', async () => {
    const h = await world();
    const before = [h.site.count('waiting'), h.slots.takes];
    expect(before[0]).toBeGreaterThan(0);
    await h.typing();
    await h.typing(OTHER);
    expect([h.site.count('waiting'), h.slots.takes]).toEqual(before);
    expect([h.copies.length, h.desk.quietFor()]).toEqual([0, null]);
  });

  test('with nothing in line no slot is tried', async () => {
    const h = await world();
    await answered(h);
    const takes = h.slots.takes;
    expect(takes).toBeGreaterThan(0);
    await h.run(10 * SECOND);
    expect(h.slots.takes).toBe(takes);
  });

  test('`take` may make this very desk give way, and the chat begins in that slot', async () => {
    const h = await world();
    const quiet = [];
    for (const chat of [CHAT, OTHER, THIRD]) {
      quiet.push((await answered(h, `About ${chat}.`, chat)).copy);
      await h.pass(SECOND);
    }
    h.slots.atTake = () => {
      if (h.slots.held === 3) h.desk.giveWay();
    };
    await h.say('About the fourth.', FOURTH);
    expect(quiet.map((c) => c.ended)).toEqual([true, false, false]);
    expect(h.copy(FOURTH).said).toHaveLength(1);
    expect(h.slots.held).toBe(3);
    await h.answer('It is so.', FOURTH);
  });

  test('at most ten replies in hand: the eleventh chat is in line until the site takes one, and no slot is tried', async () => {
    const h = await world({ chats: 11 });
    h.site.lose.add('reply');
    for (let i = 1; i <= 10; i++) {
      await answered(h, `Question ${i}.`, `c-${i}`, `Answer ${i}.`);
      h.desk.giveWay();
    }
    const id = await h.say('The eleventh.', 'c-11');
    expect(h.state().line).toEqual(['c-11']);
    expect([h.copies.length, h.slots.held, h.message(id).tries]).toEqual([10, 0, 0]);
    const takes = h.slots.takes;
    await h.run(10 * SECOND);
    expect(h.slots.takes).toBe(takes);
    h.site.lose.delete('reply');
    await h.pass(30 * SECOND);
    expect(h.copy('c-11').said).toHaveLength(1);
    await h.answer('The eleventh answer.', 'c-11');
  });
});

describe('200 replies a day', () => {
  const spent = (h: World, n: number): void => {
    h.record(...Array.from({ length: n }, (_, i) => ({ t: 'reply' as const, id: `R${String(i).padStart(25, '0')}`, hash: '0'.repeat(64), day: TODAY })));
  };

  test('after the 200th, messages stay unread and wait, and `state` says `other`', async () => {
    const h = await world();
    spent(h, 199);
    await answered(h);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    const id = await h.say('And the toaster?', OTHER);
    await h.pass(MINUTE);
    expect([h.state_of(id), h.message(id).tries, h.copies.length]).toEqual([['waiting', null], 0, 1]);
  });

  test('a reply being written counts, so that three at once do not pass it', async () => {
    const h = await world();
    spent(h, 198);
    await begun(h);
    await begun(h, 'And the toaster?', OTHER);
    const id = await h.say('And the third?', THIRD);
    expect([h.copies.length, h.message(id).tries]).toEqual([2, 0]);
    expect(h.state().line).toEqual([THIRD]);
    await h.answer('It is on.');
    await h.answer('It is off.', OTHER);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    expect(h.copies).toHaveLength(2);
  });

  test('a reply that is told and stopped counts as one that is stored, also over a new start', async () => {
    const h = await world();
    h.allowCold = 'a program that ends takes its copy along';
    /** Told, and stopped after its first words; false where no copy was told. */
    const stopped = async (n: number): Promise<boolean> => {
      const copies = h.copies.length;
      await h.say(`Question ${n}?`);
      if (h.copies.length === copies) return false;
      h.copy().used(90_000, 10);
      h.copy().words('The kettle ');
      await h.pass(SECOND);
      await h.stop();
      return true;
    };
    let told = 0;
    for (let n = 1; n <= 120; n++) if (await stopped(n)) told++;
    await h.restart();
    for (let n = 121; n <= 260; n++) if (await stopped(n)) told++;
    expect([told, h.cuts]).toEqual([200, 200]);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    await h.restart();
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    expect(h.copies).toHaveLength(200);
  });

  for (const [name, end] of [
    ['out of time', (h: World) => h.pass(3 * MINUTE)],
    ['whose copy died', async (h: World) => {
      h.copy().die();
      await h.settle();
    }],
    ['that ends without a word', async (h: World) => {
      h.copy().finish();
      await h.settle();
    }],
    ['that the desk closes on', async (h: World) => {
      await h.desk.close();
      h.closedByTest = true;
    }],
  ] as [string, (h: World) => Promise<void>][]) {
    test(`a reply ${name} counts one`, async () => {
      const h = await world();
      h.allowWaiting = 'its copy ended';
      await begun(h);
      expect(h.cuts).toBe(0);
      await end(h);
      expect([h.cuts, h.replies()]).toEqual([1, []]);
    });
  }

  test('a stop before the copy is told counts nothing', async () => {
    const h = await world();
    h.slowEnd = true;
    const { copy } = await answered(h);
    // Another model: the new copy waits for the old one to be gone.
    await h.say('And the toaster?', CHAT, { model: 'm-2' });
    h.allowCold = 'the new copy was given up before the old one was gone';
    await h.stop();
    copy.leave();
    await h.settle();
    expect([h.cuts, h.copies.length]).toEqual([0, 1]);
  });

  test('a reply stored counts one and not two, and so does one the site refuses', async () => {
    const h = await world();
    spent(h, 197);
    await answered(h);
    h.site.refuse.add('reply');
    await answered(h, 'And the toaster?', OTHER);
    expect(h.cuts).toBe(0);
    expect(h.state().model).toEqual({ ok: true });
    h.site.refuse.delete('reply');
    await answered(h, 'And the third?', THIRD);
    expect([h.cuts, h.state().model]).toEqual([0, { ok: false, why: 'other', until: null }]);
  });

  test('the day is the project\'s own: after its midnight what waits is answered', async () => {
    const h = await world();
    spent(h, 200);
    const id = await h.say('Is the kettle on?');
    expect(h.copies).toHaveLength(0);
    await h.pass(55 * MINUTE - SECOND);
    expect(h.copies).toHaveLength(0);
    await h.pass(SECOND);
    expect(h.state().model).toEqual({ ok: true });
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });
});

describe('signed out, or the allowance used up', () => {
  /** A desk whose first copy died so, with that message still waiting and another chat's after it. */
  async function paused(why: 'signed-out' | 'used-up', until: string | null = null) {
    const h = await world();
    const first = await begun(h, 'First.');
    first.copy.die(why, until);
    await h.settle();
    h.advance(SECOND);
    const second = await h.say('Second.', OTHER);
    return { h, first: first.id, second };
  }

  test('`state` says why, and for 10 minutes nothing is read', async () => {
    const { h } = await paused('signed-out');
    expect(h.state().model).toEqual({ ok: false, why: 'signed-out', until: null });
    await h.pass(10 * MINUTE - 2 * SECOND);
    expect(h.site.count('read')).toBe(1);
    await h.pass(2 * SECOND);
    expect(h.site.count('read')).toBe(2);
    await h.answer('First answer.');
  });

  test('then one try, of the chat longest in line, and the others after its first word', async () => {
    const { h } = await paused('used-up');
    await h.pass(10 * MINUTE);
    expect([h.copies.length, h.copy().chat]).toEqual([2, CHAT]);
    expect(h.state().model.ok).toBe(false);
    h.copy().words('Working. ');
    await h.settle();
    expect(h.state().model).toEqual({ ok: true });
    expect([h.copies.length, h.copy(OTHER).said.length]).toEqual([3, 1]);
    await h.answer('First answer.');
    await h.answer('Second answer.', OTHER);
  });

  test('a try that dies otherwise starts another 10 minutes', async () => {
    const { h } = await paused('signed-out');
    await h.pass(10 * MINUTE);
    h.copy().die('crash');
    await h.settle();
    await h.pass(10 * MINUTE - SECOND);
    expect(h.copies).toHaveLength(2);
    await h.pass(SECOND);
    expect(h.copies).toHaveLength(3);
    await h.answer('First answer.');
  });

  test('used up with a time: nothing is read until then, and `state` gives the time', async () => {
    const until = new Date(START + HOUR).toISOString();
    const { h } = await paused('used-up', until);
    expect(h.state().model).toEqual({ ok: false, why: 'used-up', until });
    await h.pass(HOUR - 2 * SECOND);
    expect(h.site.count('read')).toBe(1);
    await h.pass(SECOND);
    expect(h.site.count('read')).toBe(2);
    await h.answer('First answer.');
  });

  test('a time that has passed counts as none', async () => {
    const { h } = await paused('used-up', new Date(START - HOUR).toISOString());
    await h.pass(10 * MINUTE - 2 * SECOND);
    expect(h.site.count('read')).toBe(1);
    await h.pass(2 * SECOND);
    expect(h.site.count('read')).toBe(2);
    await h.answer('First answer.');
  });
});

describe('a record that takes no more', () => {
  test('ends the desk\'s work: the copies end, nothing is read or sent, one log line, and `state` says `other`', async () => {
    const h = await world();
    const quiet = await answered(h, 'About the toaster.', OTHER);
    const busy = await begun(h, 'About the third.', THIRD);
    const { id, copy } = await begun(h);
    h.failAdd = () => true;
    const calls = h.site.calls.length;
    const lines = h.log.length;
    await h.answer('It is on.');
    expect([quiet.copy.ended, busy.copy.ended, copy.ended, h.slots.held]).toEqual([true, true, true, 0]);
    expect(h.site.calls).toHaveLength(calls);
    expect(h.log).toHaveLength(lines + 1);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    expect(h.stoppedSeen().map((s) => s.why)).toEqual(['error', 'error']);
    h.failAdd = null;
    await h.say('Anyone there?', FOURTH);
    await h.pass(10 * MINUTE);
    expect(h.site.calls).toHaveLength(calls);
    expect(h.state_of(id)).toEqual(['waiting', null]);
  });

  test('a reply whose end could not be recorded is not begun again', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.failAdd = (entries) => entries[0]!.t === 'done';
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
    await h.pass(10 * MINUTE);
    expect([h.copies.length, h.site.count('reply')]).toEqual([1, 1]);
  });

  test('a stop that cannot be recorded is not told to the site', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    h.failAdd = () => true;
    await h.stop();
    expect(copy.ended).toBe(true);
    expect([h.site.count('stopped'), h.state_of(id)]).toEqual([0, ['waiting', null]]);
    expect(h.state().model.ok).toBe(false);
  });
});

describe('the program is killed between two steps', () => {
  /** After the start there is one reply, and it answers the message. */
  async function once(h: World, id: string): Promise<void> {
    await h.answer('It is on.');
    expect(h.replies().map((r) => r.names)).toEqual([[id]]);
    expect(h.state_of(id)).toEqual(['answered', null]);
  }

  test('after `read`, before a copy', async () => {
    const h = await world();
    h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    const id = await h.say('Is the kettle on?');
    h.site.held.clear();
    await h.restart();
    h.allowWaiting = null;
    await once(h, id);
  });

  test('in the middle of the words: the old live text ends on the phones', async () => {
    const h = await world();
    const { id, copy } = await begun(h);
    copy.words('The kettle ');
    await h.settle();
    await h.restart();
    const [old] = h.started();
    expect(h.stoppedSeen()).toEqual([{ ...old!, why: 'error' }]);
    await once(h, id);
  });

  test('after the hash was recorded, before the reply was posted', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.hold('reply');
    await h.answer('Never sent.');
    h.site.held.clear();
    await h.restart();
    await once(h, id);
  });

  test('after the site took the reply, before "answered" was recorded: nothing is begun again', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.hold('reply', 'after');
    await h.answer('It is on.');
    h.site.held.clear();
    await h.restart();
    await h.pass(MINUTE);
    expect([h.copies.length, h.replies().length, h.state_of(id)]).toEqual([1, 1, ['answered', null]]);
  });

  test('after a `stop` was recorded, before the site had it: the message is refused as `old`', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.hold('stopped');
    h.allowWaiting = 'the mark is under way';
    await h.stop();
    h.site.held.clear();
    await h.restart();
    h.allowWaiting = null;
    expect(h.state_of(id)).toEqual(['stopped', 'old']);
    expect(h.copies).toHaveLength(1);
  });
});

describe('`state`, a new line and `again`', () => {
  test('`state` goes out when the lead, the model or the line changes, and not otherwise', async () => {
    const h = await world();
    const count = () => h.sent.filter((m) => m.t === 'state').length;
    expect(count()).toBe(1);
    await h.run(2 * MINUTE, 10 * SECOND);
    expect(count()).toBe(1);
    h.lead = null;
    await h.pass(SECOND);
    expect(count()).toBe(2);
    h.lead = { model: null };
    await h.pass(SECOND);
    expect(count()).toBe(3);
    h.slots.others = 3;
    await h.say('Is the kettle on?');
    expect(count()).toBe(4);
    h.slots.others = 0;
    await h.pass(SECOND);
    await h.answer('It is on.');
  });

  test('a new line gets the running replies from their start, and then `state`', async () => {
    const h = await world();
    const running = await begun(h);
    running.copy.words('The kettle is on. ');
    await h.settle();
    await answered(h, 'And the toaster?', OTHER);
    h.drop();
    h.advance(SECOND);
    const before = h.sent.length;
    await h.open();
    const again = h.sent.slice(before);
    expect(again.map((m) => m.t)).toEqual(['start', 'words', 'state']);
    const [start] = h.started(CHAT);
    expect(again[0]).toEqual({ t: 'start', ...start! });
    expect(wordsSent(h, start!.reply).endsWith('The kettle is ')).toBe(true);
    await h.answer('', CHAT);
  });

  test('a finished reply the site has not taken is sent again on a new line, and on `again`', async () => {
    const h = await world();
    await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    const [start] = h.started();
    for (const act of [async () => h.open(), async () => h.desk.heard({ t: 'again', ...start! })]) {
      const before = h.sent.length;
      h.advance(SECOND);
      await act();
      await h.settle();
      const sent = h.sent.slice(before).filter((m) => m.t !== 'state');
      expect(sent).toEqual([{ t: 'start', ...start! }, { t: 'words', ...start!, at: 0, text: 'It is on.' }]);
    }
    expect(h.shownAt(start!.reply)).toBe('It is on.');
    h.site.fail.delete('reply');
    await h.pass(30 * SECOND);
  });

  test('`again` sends a running reply from its start, to the letter of what was sent', async () => {
    const h = await world();
    const { copy } = await begun(h);
    copy.words('The kettle is on. ');
    await h.settle();
    const [start] = h.started();
    const sofar = wordsSent(h, start!.reply);
    const before = h.sent.length;
    h.desk.heard({ t: 'again', ...start! });
    await h.settle();
    expect(h.sent.slice(before)).toEqual([{ t: 'start', ...start! }, { t: 'words', ...start!, at: 0, text: sofar }]);
    copy.finish();
    await h.settle();
  });

  test('`again` for a reply that no longer runs, or of another chat, sends nothing', async () => {
    const h = await world();
    await answered(h);
    const [start] = h.started();
    const before = h.sent.length;
    h.desk.heard({ t: 'again', ...start! });
    h.desk.heard({ t: 'again', chat: OTHER, reply: start!.reply });
    await h.settle();
    expect(h.sent).toHaveLength(before);
  });
});

describe('what a copy is told, and the card it offers', () => {
  const nothing = { item: null, waiting: [], cards: [], keepOut: [] };
  const waits = { ...nothing, waiting: [{ id: CHAT, question: 'Which colour?' }] };
  /** The last reply's card as the site has it. */
  const card = (h: World) => h.cards().at(-1)!;
  const line = (id: string, words: string, state: CardLine['state'] = 'offered'): CardLine => ({ id, is: { words }, state, item: null, line: null });

  test('at its start: the first message, under a fresh mark, with what the Mac has and what was said', async () => {
    const h = await world();
    await answered(h, 'About the toaster.', OTHER, 'It is off.');
    const item = { id: CHAT, group: null, order: 1, answerAt: 'here', waiting: 1, fields: [{ name: 'question' as const, text: 'Which colour?' }] };
    h.told[CHAT] = { item, waiting: waits.waiting, cards: [line('C0000000000000000000000001', 'Paint it.', 'sent')], keepOut: ['the cellar'] };
    h.advance(SECOND);
    await h.say('Is the kettle on?');
    const told = h.copy().said[0]!;
    const at = (text: string) => h.w.rows().messages.find((m) => m.text === text)!.at as string;
    expect(told).toBe(
      firstMessage({
        mark: markOf(told),
        ...h.told[CHAT]!,
        soFar: [],
        others: [
          { from: 'principal', chat: OTHER, text: 'About the toaster.', at: at('About the toaster.') },
          { from: 'copy', chat: OTHER, text: 'It is off.', at: at('It is off.') },
        ],
        say: [{ id: '', again: null, text: 'Is the kettle on?', model: null, effort: null, at: '' }],
      }),
    );
    expect(markOf(told)).not.toBe(markOf(h.copy(OTHER).said[0]!));
    await h.answer('It is on.');
  });

  test('a card gets a new id, and its hash is recorded in the same write as the reply\'s', async () => {
    const h = await world();
    await begun(h, 'Make the button green.');
    await h.answer(`Shall I put it?${block(cardWords('Make the button green.'))}`);
    const c = card(h);
    expect(c.words).toBe('Make the button green.');
    const offer = { words: c.words as string, settles: ['It is so.'], reason: 'You chose it here.', replaces: null };
    const hash = offerHash({ id: c.id as string, chat: CHAT, card: offer });
    expect(h.adds[0]!.map((e) => e.t)).toEqual(['reply', 'offer']);
    expect(h.adds[0]![1]).toEqual({ t: 'offer', card: c.id, hash });
    expect(h.offered(c.id as string, hash)).toBe(true);
  });

  test('an offer that does not count is left out, the text stored, and the log says why in a fixed word', async () => {
    const h = await world();
    await begun(h);
    const lines = h.log.length;
    await h.answer(`I cannot.${block(cardWords('Paint the whole house.'))}`);
    expect(h.replies().map((r) => r.text)).toEqual(['I cannot.']);
    expect(h.cards()).toEqual([]);
    expect(h.log.slice(lines).join('\n')).toContain('not-said');
  });

  test('an offer is read against the display as it is when the reply ends', async () => {
    const h = await world();
    await begun(h);
    h.told[CHAT] = waits;
    await h.answer(`Tap it.${block({ item: CHAT })}`);
    expect(card(h).item).toBe(CHAT);
  });

  test('an item that waits no longer when the reply ends is not offered', async () => {
    const h = await world();
    h.told[CHAT] = waits;
    await begun(h);
    h.told[CHAT] = nothing;
    await h.answer(`Tap it.${block({ item: CHAT })}`);
    expect(h.replies()).toHaveLength(1);
    expect(h.cards()).toEqual([]);
  });

  test('words from an earlier message of that chat count, though this copy was started after it', async () => {
    const h = await world();
    await answered(h, 'Make the button green.', CHAT, 'Noted.');
    h.desk.giveWay();
    h.advance(SECOND);
    await h.say('So put that on a card.');
    await h.answer(`Here.${block(cardWords('Make the button green.'))}`);
    expect(card(h).words).toBe('Make the button green.');
  });

  test('where two messages have the words, the desk gives them oldest first, so that the newest counts', async () => {
    const h = await world();
    const older = 'Make the button green, not blue.';
    const newer = 'No: make the button green and large.';
    await answered(h, older, CHAT, 'Noted.');
    h.advance(SECOND);
    await h.say(newer);
    const text = `Here.${block(cardWords('make the button green'))}`;
    await h.answer(text);
    const offer = offerOf(text, { waiting: [], said: [older, newer], cards: [], own: [] }).card as { words: string };
    expect(card(h).words).toBe(offer.words);
  });

  test('words of another chat\'s message do not count', async () => {
    const h = await world();
    await answered(h, 'Make the button green.', OTHER, 'Noted.');
    h.advance(SECOND);
    await begun(h);
    await h.answer(`Here.${block(cardWords('Make the button green.'))}`);
    expect(h.replies()).toHaveLength(2);
    expect(h.cards()).toEqual([]);
  });

  test('the next message tells the copy the card it offered, as offered, with the mark of its first message', async () => {
    const h = await world();
    const { copy } = await begun(h, 'Make the button green.');
    await h.answer(`Here.${block(cardWords('Make the button green.'))}`);
    const id = card(h).id as string;
    h.advance(SECOND);
    await h.say('And now?');
    const say = [{ id: '', again: null, text: 'And now?', model: null, effort: null, at: '' }];
    expect(copy.said[1]).toBe(nextMessage({ mark: markOf(copy.said[0]!), cards: [line(id, 'Make the button green.')], say }));
    await h.answer('Still so.');
    h.advance(SECOND);
    await h.say('Once more?');
    expect(copy.said[2]).toBe(nextMessage({ mark: markOf(copy.said[0]!), cards: [], say: [{ ...say[0]!, text: 'Once more?' }] }));
    await h.answer('Yes.');
  });

  test('once the Mac has the card under its id, its own state is told and the desk adds it no more', async () => {
    const h = await world();
    const { copy } = await begun(h, 'Make the button green.');
    await h.answer(`Here.${block(cardWords('Make the button green.'))}`);
    const id = card(h).id as string;
    h.advance(SECOND);
    await h.say('And now?');
    await h.answer('Still so.');
    h.told[CHAT] = { ...nothing, cards: [line(id, 'Make the button green.', 'sent')] };
    h.advance(SECOND);
    await h.say('Has the lead got it?');
    const say = [{ id: '', again: null, text: 'Has the lead got it?', model: null, effort: null, at: '' }];
    expect(copy.said[2]).toBe(nextMessage({ mark: markOf(copy.said[0]!), cards: h.told[CHAT]!.cards, say }));
    await h.answer('It was sent.');
  });

  test('a card just offered can be replaced by the next, also by a fresh copy', async () => {
    const h = await world();
    await begun(h, 'Make the button green.');
    await h.answer(`Here.${block(cardWords('Make the button green.'))}`);
    const first = card(h).id as string;
    h.desk.giveWay();
    h.advance(SECOND);
    await h.say('Make it blue instead.');
    expect(h.copy().said[0]).toContain(first);
    await h.answer(`Here.${block(cardWords('Make it blue instead.', { card: first }))}`);
    expect(h.cards()).toHaveLength(2);
    expect(card(h).replaces).toBe(JSON.stringify({ card: first }));
  });
});

describe('closing', () => {
  test('ends every copy and marks nothing', async () => {
    const h = await world();
    const quiet = await answered(h);
    const busy = await begun(h, 'And the toaster?', OTHER);
    const marks = h.site.count('stopped');
    await h.desk.close();
    h.closedByTest = true;
    expect([quiet.copy.ended, busy.copy.ended, h.slots.held]).toEqual([true, true, 0]);
    expect([h.site.count('stopped'), h.state_of(busy.id)]).toEqual([marks, ['waiting', null]]);
    expect(h.adds).toHaveLength(2);
  });

  test('is over only when nothing of the desk\'s is under way, and a reply taken meanwhile is recorded', async () => {
    const h = await world();
    const { id } = await begun(h);
    const release = h.site.hold('reply');
    await h.answer('It is on.');
    let over = false;
    const closing = h.desk.close().then(() => (over = true));
    h.closedByTest = true;
    await h.settle();
    expect(over).toBe(false);
    release();
    await closing;
    expect(h.state_of(id)).toEqual(['answered', null]);
    expect(h.adds.at(-1)).toEqual([expect.objectContaining({ t: 'done', how: 'answered' })]);
  });

  for (const name of ['waiting', 'records', 'read'] as const) {
    test(`during \`${name}\`: no copy starts afterwards`, async () => {
      const h = await world();
      const release = h.site.hold(name, name === 'records' ? 'before' : 'after');
      await h.sayOnly('Is the kettle on?');
      h.desk.heard({ t: 'waiting' });
      await h.settle();
      expect(h.site.count(name === 'records' ? 'waiting' : name)).toBeGreaterThan(0);
      const closing = h.desk.close();
      h.closedByTest = true;
      release();
      await closing;
      await h.settle();
      expect([h.copies.length, h.slots.held]).toEqual([0, 0]);
    });
  }

  test('while a finished reply waits for its next try it is over at once, and after a new start the message is answered once', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    let over = false;
    void h.desk.close().then(() => (over = true));
    await h.settle();
    expect(over).toBe(true);
    h.site.fail.delete('reply');
    await h.restart();
    await h.answer('It is on.');
    expect(h.replies().map((r) => r.names)).toEqual([[id]]);
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('after it nothing more is done, whatever is heard', async () => {
    const h = await world();
    const { copy } = await begun(h);
    await h.desk.close();
    h.closedByTest = true;
    expect(copy.ended).toBe(true);
    const calls = h.site.calls.length;
    const sent = h.sent.length;
    h.desk.heard({ t: 'waiting' });
    h.desk.opened();
    h.desk.leadChanged();
    copy.words('Late. ');
    copy.finish();
    await h.pass(10 * MINUTE);
    expect([h.site.calls.length, h.sent.length]).toEqual([calls, sent]);
  });
});

test('what throws in a step the desk waits for is logged and handed on', async () => {
  const h = await world();
  h.sendThrows = (m) => m.t === 'start';
  h.allowWaiting = 'the desk\'s owner closes it';
  await h.say('Is the kettle on?');
  expect([h.log, h.failures.map((e) => (e as Error).message)]).toEqual([['a step of the desk failed'], [`${ERROR_WORDS}: the line is broken`]]);
  h.sendThrows = null;
});

describe('the log', () => {
  test('holds no error\'s own words, whatever fails', async () => {
    const h = await world();
    h.key = 'throws';
    h.allowWaiting = 'all fails';
    await h.say('Is the kettle on?');
    h.key = 'ok';
    h.startThrows = true;
    h.allowCold = 'the line was written and the program could not be started';
    await h.pass(MINUTE);
    h.startThrows = false;
    h.site.down = true;
    await h.pass(MINUTE);
    h.site.down = false;
    h.failAdd = () => true;
    await h.pass(MINUTE);
    await h.answer('It is on.');
    expect(h.log.length).toBeGreaterThan(1);
    for (const line of h.log) expect(line).not.toContain(ERROR_WORDS);
  });
});

describe('pauses, many refused at once, and a reply asked for again on its way', () => {
  const stored = (h: World): string => h.replies()[0]!.text;
  /** Eleven waiting messages in each of five chats: more than one call may name. */
  const fiftyFive = async (one: (chat: string, text: string) => Promise<string>): Promise<string[]> => {
    const ids: string[] = [];
    for (let c = 1; c <= 5; c++) for (let i = 0; i < 11; i++) ids.push(await one(`c-${c}`, `MADEUP message ${c} ${i}.`));
    return ids;
  };
  const stillWaiting = (h: World, ids: string[]): number => ids.filter((id) => h.state_of(id)[0] === 'waiting').length;

  test('a copy that was already running lifts no pause: nothing is read, and no try is used up', async () => {
    const h = await world();
    const other = await begun(h, 'About the toaster.', OTHER);
    const dying = await begun(h);
    const until = new Date(START + 3 * HOUR).toISOString();
    dying.copy.die('used-up', until);
    await h.settle();
    other.copy.words('Still writing. ');
    await h.settle();
    other.copy.finish();
    await h.settle();
    const later = await h.say('And the third?', THIRD);
    await h.run(5 * MINUTE, 10 * SECOND);
    expect([h.site.count('read'), h.message(dying.id).tries, h.message(later).tries]).toEqual([2, 1, 0]);
    expect(h.state().model).toEqual({ ok: false, why: 'used-up', until });
  });

  test('55 refused in five chats are all marked, and a good message in a sixth is answered', async () => {
    const h = await world({ chats: 6, opened: false });
    const ids = await fiftyFive((chat, text) => h.w.seed(chat, text));
    const good = await h.sayOnly('Is the kettle on?', 'c-6');
    await h.open();
    expect(stillWaiting(h, ids)).toBe(0);
    await h.answer('It is on.', 'c-6');
    expect(h.state_of(good)).toEqual(['answered', null]);
  });

  test('a part of the refused that is not taken does not keep the next from going, and each has its line', async () => {
    const h = await world({ chats: 5, opened: false });
    const ids = await fiftyFive((chat, text) => h.w.seed(chat, text));
    h.site.failNext.add('stopped');
    await h.open();
    const lines = h.log.filter((l) => l.includes('refused, check'));
    expect(lines.slice(0, 2)).toEqual(['50 refused, check: later', '5 refused, check: taken']);
    await h.pass(MINUTE);
    expect(stillWaiting(h, ids)).toBe(0);
  });

  test('55 grown older than 7 days are all marked `old`', async () => {
    const h = await world({ chats: 5, opened: false });
    const ids = await fiftyFive((chat, text) => h.sayOnly(text, chat));
    h.advance(7 * DAY + MINUTE);
    await h.open();
    await h.run(2 * MINUTE, 20 * SECOND);
    expect(stillWaiting(h, ids)).toBe(0);
    expect(h.state_of(ids[54]!)).toEqual(['stopped', 'old']);
  });

  for (const [name, said, shown] of [
    ['without milliseconds is given in the one form the room takes', '2026-12-03T13:00:00Z', '2026-12-03T13:00:00.000Z'],
    ['that is no time counts as none', 'soon', null],
  ] as const) {
    test(`an \`until\` ${name}`, async () => {
      const h = await world();
      const { copy } = await begun(h);
      copy.die('used-up', said);
      await h.settle();
      expect(h.state().model).toEqual({ ok: false, why: 'used-up', until: shown });
    });
  }

  /** A finished reply whose call to the site is open, the site having stored it (`after`) or not. */
  const onItsWay = async (h: World, when: 'before' | 'after') => {
    const { id } = await begun(h);
    const release = h.site.hold('reply', when);
    await h.answer('It is on.');
    const { reply } = h.started()[0]!;
    // What the phone is sent of this reply, from here on.
    const from = h.phoneLine.got().length;
    const phone = (): string[] => (h.phoneLine.got() as { t: string; reply?: string }[]).slice(from).filter((m) => m.reply === reply).map((m) => m.t);
    return { id, reply, release, phone };
  };
  const ASKED = ['a new line', '`again`'] as const;
  const ask = async (h: World, asked: (typeof ASKED)[number], reply: string): Promise<void> => {
    if (asked === 'a new line') return h.open();
    h.desk.heard({ t: 'again', chat: CHAT, reply });
    await h.settle();
  };
  const ends = (h: World): string[] => h.adds.flat().flatMap((e) => (e.t === 'done' ? [e.id] : []));

  for (const asked of ASKED) {
    test(`${asked} while a reply is on its way and not stored: it is sent at once, is never shown as stopped, and ends stored`, async () => {
      const h = await world();
      const { id, reply, release, phone } = await onItsWay(h, 'before');
      await ask(h, asked, reply);
      expect(phone()).toEqual(['start', 'words']);
      expect(h.stoppedSeen()).toEqual([]);
      release();
      await h.settle();
      expect(phone().slice(0, 3)).toEqual(['start', 'words', 'stored']);
      expect(phone().at(-1)).toBe('stored');
      expect(h.stoppedSeen()).toEqual([]);
      expect([h.replies().length, ends(h)]).toEqual([1, [id]]);
    });

    test(`${asked} while a reply is on its way and stored: it is posted once more, which ends it on the phones`, async () => {
      const h = await world();
      const { id, reply, release, phone } = await onItsWay(h, 'after');
      await ask(h, asked, reply);
      expect(phone()).toEqual(['start', 'words']);
      release();
      await h.settle();
      expect(phone()).toEqual(['start', 'words', 'stored']);
      expect([h.posted.length, h.replies().length, ends(h)]).toEqual([2, 1, [id]]);
    });

    test(`${asked}, and the first answer lost: nothing more goes to the phones, and after the retry it is posted once more`, async () => {
      const h = await world();
      const { id, reply, release, phone } = await onItsWay(h, 'after');
      h.site.lose.add('reply');
      await ask(h, asked, reply);
      release();
      await h.settle();
      h.site.lose.delete('reply');
      expect(phone()).toEqual(['start', 'words']);
      await h.pass(30 * SECOND);
      expect(phone()).toEqual(['start', 'words', 'stored', 'stored']);
      expect([h.posted.length, h.replies().length, ends(h)]).toEqual([3, 1, [id]]);
    });
  }

  test('asked, and the answer to the second post lost: it is tried again, and the end is recorded once', async () => {
    const h = await world();
    const { id, reply, release, phone } = await onItsWay(h, 'after');
    await ask(h, 'a new line', reply);
    release();
    const second = h.site.hold('reply', 'after');
    await h.settle();
    h.site.lose.add('reply');
    second();
    await h.settle();
    h.site.lose.delete('reply');
    expect([h.posted.length, ends(h)]).toEqual([2, [id]]);
    const sent = phone();
    await h.pass(30 * SECOND);
    expect(h.posted).toHaveLength(3);
    expect(phone()).toEqual([...sent, 'stored']);
    await h.run(5 * MINUTE, 30 * SECOND);
    expect([h.posted.length, ends(h)]).toEqual([3, [id]]);
  });

  test('asked for again while the second post is under way: the same once more', async () => {
    const h = await world();
    const { id, reply, release, phone } = await onItsWay(h, 'after');
    await ask(h, 'a new line', reply);
    release();
    const second = h.site.hold('reply', 'after');
    await h.settle();
    await ask(h, '`again`', reply);
    second();
    await h.settle();
    expect(phone().at(-1)).toBe('stored');
    expect([h.posted.length, h.replies().length, ends(h)]).toEqual([3, 1, [id]]);
  });

  test('a reply on its way that nothing asked for is posted once', async () => {
    const h = await world();
    const { release } = await onItsWay(h, 'after');
    release();
    await h.settle();
    await h.run(2 * MINUTE, 30 * SECOND);
    expect(h.posted).toHaveLength(1);
  });

  test('a second post that is refused ends nothing anew and frees the chat', async () => {
    const h = await world();
    const { id, reply, release } = await onItsWay(h, 'after');
    await ask(h, 'a new line', reply);
    release();
    const second = h.site.hold('reply');
    await h.settle();
    h.site.refuse.add('reply');
    second();
    await h.settle();
    h.site.refuse.delete('reply');
    expect([h.posted.length, h.stoppedSeen(), ends(h)]).toEqual([2, [], [id]]);
    await h.say('And the toaster?');
    await h.answer('It is off.');
    expect([h.posted.length, h.replies().length]).toEqual([3, 2]);
  });

  test('the record takes no more at the first "taken": no second post, and nothing shown as stopped', async () => {
    const h = await world();
    const { reply, release } = await onItsWay(h, 'after');
    await ask(h, 'a new line', reply);
    h.failAdd = (entries) => entries[0]!.t === 'done';
    release();
    await h.settle();
    expect([h.posted.length, h.stoppedSeen()]).toEqual([1, []]);
  });

  for (const when of ['under way', 'waiting to be tried again'] as const) {
    test(`the record takes no more while a second post is ${when}: a reply the site has is not shown as stopped`, async () => {
      const h = await world();
      const { reply, release } = await onItsWay(h, 'after');
      await ask(h, 'a new line', reply);
      await begun(h, 'And the toaster?', OTHER);
      release();
      const second = h.site.hold('reply', 'after');
      await h.settle();
      expect(h.posted).toHaveLength(2);
      h.site.lose.add('reply');
      if (when === 'waiting to be tried again') {
        second();
        await h.settle();
        h.site.lose.delete('reply');
      }
      h.failAdd = () => true;
      await h.answer('It is off.', OTHER);
      if (when === 'under way') {
        second();
        await h.settle();
        h.site.lose.delete('reply');
      }
      expect(h.stoppedSeen().filter((s) => s.reply === reply)).toEqual([]);
    });
  }

  // Here the second post never reaches the site, so the room still has the reply as running from the new line.
  for (const when of ['under way', 'waiting to be tried again'] as const) {
    test(`the record takes no more while a second post the site never gets is ${when}: the reply is not shown as stopped`, async () => {
      const h = await world();
      const { reply, release } = await onItsWay(h, 'after');
      await ask(h, 'a new line', reply);
      await begun(h, 'And the toaster?', OTHER);
      release();
      const second = h.site.hold('reply');
      await h.settle();
      h.site.failNext.add('reply');
      if (when === 'waiting to be tried again') {
        second();
        await h.settle();
      }
      h.failAdd = () => true;
      await h.answer('It is off.', OTHER);
      if (when === 'under way') {
        second();
        await h.settle();
      }
      expect(h.stoppedSeen().filter((s) => s.reply === reply)).toEqual([]);
      // The desk is dead: nothing ends it on the phones but what they read from the site, which has it.
      h.dropped = true;
    });
  }

  for (const open of ['first', 'second'] as const) {
    test(`closing while the ${open} of the two posts is under way ends, and the next start answers nothing twice`, async () => {
      const h = await world();
      const { id, reply, release } = await onItsWay(h, 'after');
      await ask(h, 'a new line', reply);
      let call = release;
      if (open === 'second') {
        release();
        call = h.site.hold('reply');
        await h.settle();
      }
      const closing = h.desk.close();
      call();
      await closing;
      await h.settle();
      expect([h.posted.length, ends(h)]).toEqual([open === 'first' ? 1 : 2, [id]]);
      await h.restart();
      await h.pass(MINUTE);
      expect([h.posted.length, h.replies().length, h.copies.length, ends(h)]).toEqual([open === 'first' ? 1 : 2, 1, 1, [id]]);
    });
  }

  for (let place = 15_480; place < 15_510; place++) {
    test(`a reply that grows past 15,500 with a date at ${place}: no part of the date alone leaves`, async () => {
      const h = await world();
      const { copy } = await begun(h);
      const kana = String.fromCharCode(0x3042);
      const text = `${kana.repeat(place - 2)}1)2026-12-23${kana.repeat(60)} end `;
      copy.words(text.slice(0, 15_470));
      await h.pass(SECOND);
      for (let at = 15_470; at < text.length; at += 3) {
        copy.words(text.slice(at, at + 3));
        await h.pass(SECOND);
      }
      // A part of the date that begins at the date or later and is sent from the 15,500th character back.
      const alone = h.sent.filter((m) => m.t === 'words' && m.at >= place && m.at + m.text.length < place + 10);
      expect(alone.map((m) => (m.t === 'words' ? [m.at - place, m.text.length] : []))).toEqual([]);
      expect(h.stoppedSeen()).toEqual([]);
      copy.finish();
      await h.settle();
      expect(h.shownAt(h.started()[0]!.reply)).toBe(stored(h));
    });
  }

  for (const [name, lose] of [
    ['there is no key', (h: World) => void (h.key = 'none')],
    ['the site is down', (h: World) => void (h.site.down = true)],
  ] as const) {
    test(`a chat in line and a slot free, ten minutes in which ${name}: a call and a log line a minute`, async () => {
      const h = await world();
      h.slots.others = 3;
      await h.say('Is the kettle on?');
      lose(h);
      h.slots.others = 0;
      const calls = h.site.count('waiting');
      const lines = h.log.length;
      await h.run(10 * MINUTE);
      expect(h.site.count('waiting') - calls).toBeLessThanOrEqual(11);
      expect(h.log.length - lines).toBeLessThanOrEqual(11);
    });
  }

  test('a date across the 4,000th character is in one part, and the real room takes it', async () => {
    const h = await world();
    await begun(h);
    // The 4,000th character is the date's last but one.
    await h.answer(`${'word '.repeat(797)}ab 1) 2026-12-23: done. And the end.`);
    expect(h.stoppedSeen()).toEqual([]);
    expect(h.shownAt(h.started()[0]!.reply)).toBe(stored(h));
  });

  test('a cut with no white space near does not end inside a date, and the site takes the reply', async () => {
    const h = await world();
    const { id } = await begun(h);
    const kana = String.fromCharCode(0x3042);
    await h.answer(`${kana.repeat(15_889)}1)2026-12-23${kana.repeat(200)}`);
    expect(h.state_of(id)).toEqual(['answered', null]);
    expect(stored(h).endsWith(`\n${CUT_LINE}`)).toBe(true);
    expect(stored(h)).not.toContain('2026');
  });

  test('the words sent while the copy writes are not cut inside a date either, short of the last stretch', async () => {
    const h = await world();
    const { copy } = await begun(h);
    const kana = String.fromCharCode(0x3042);
    // The 15,500th character, where live words stop, is inside the date.
    copy.words(`${kana.repeat(15_489)}1)2026-12-23${kana.repeat(100)} end `);
    await h.settle();
    expect(h.stoppedSeen()).toEqual([]);
    copy.finish();
    await h.settle();
    expect(h.shownAt(h.started()[0]!.reply)).toBe(stored(h));
  });

  test('a try after a pause with a time, ended without a word, starts 10 minutes and not that time again', async () => {
    const h = await world();
    const { copy } = await begun(h);
    copy.die('used-up', new Date(START + HOUR).toISOString());
    await h.settle();
    await h.pass(HOUR);
    h.copy().die('crash');
    await h.settle();
    await h.pass(10 * MINUTE);
    expect(h.copies).toHaveLength(3);
    await h.answer('It is on.');
  });

  test('a cut in a run of dates and dashes does not take the whole text away', async () => {
    const h = await world();
    await begun(h);
    await h.answer('2026-12-23-'.repeat(1600));
    expect(stored(h).length).toBeGreaterThan(15_000);
  });

  test('when the record takes no more, a finished reply that waits for the site is ended on the phones', async () => {
    const h = await world();
    await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    const { reply } = h.started(CHAT)[0]!;
    await begun(h, 'And the toaster?', OTHER);
    h.failAdd = () => true;
    await h.answer('It is off.', OTHER);
    expect(h.stoppedSeen()).toContainEqual({ chat: CHAT, reply, why: 'error' });
  });

  test('one on its way when the record takes no more is ended once the site has not taken it', async () => {
    const h = await world();
    await begun(h);
    const release = h.site.hold('reply');
    h.site.fail.add('reply');
    await h.answer('It is on.');
    const { reply } = h.started(CHAT)[0]!;
    await begun(h, 'And the toaster?', OTHER);
    h.failAdd = () => true;
    await h.answer('It is off.', OTHER);
    expect(h.stoppedSeen().map((s) => s.reply)).not.toContain(reply);
    release();
    await h.settle();
    expect(h.stoppedSeen()).toContainEqual({ chat: CHAT, reply, why: 'error' });
  });

  test('a reply the site took is not ended on the phones though the record fails then', async () => {
    const h = await world();
    await begun(h);
    h.failAdd = (entries) => entries[0]!.t === 'done';
    await h.answer('It is on.');
    expect(h.stoppedSeen()).toEqual([]);
  });

  test('with the site down, a copy of its own that ends is no reason to look', async () => {
    const h = await world();
    h.slots.others = 2;
    await answered(h);
    await h.say('And the toaster?', OTHER);
    h.site.down = true;
    await h.pass(MINUTE);
    const looks = h.site.count('waiting');
    h.desk.giveWay();
    await h.settle();
    expect([h.site.count('waiting') - looks, h.slots.held]).toEqual([0, 0]);
  });

  test('a mark the site refuses has one line in the log', async () => {
    const h = await world();
    await begun(h);
    h.site.refuse.add('stopped');
    h.allowWaiting = 'the site refuses the mark';
    const lines = h.log.length;
    await h.stop();
    expect(h.log).toHaveLength(lines + 1);
  });

  for (const [name, call, end] of [
    ['a reply', 'reply', (h: World) => h.answer('It is on.')],
    ['a mark', 'stopped', (h: World) => h.stop()],
  ] as const) {
    test(`an hour of a site that is down: beside the minute's lines, two for ${name}`, async () => {
      const h = await world();
      await begun(h);
      h.site.down = true;
      await end(h);
      await h.run(HOUR, 10 * SECOND);
      h.site.down = false;
      await h.pass(30 * SECOND);
      const lines = h.log.filter((l) => !l.includes('what waits'));
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain(String(h.site.count(call)));
    });
  }

  test('a lead unset while `read` is under way: no copy starts, and the message waits', async () => {
    const h = await world();
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    const id = await h.say('Is the kettle on?');
    h.lead = null;
    h.desk.leadChanged();
    release();
    await h.settle();
    expect([h.copies.length, h.slots.held, h.state_of(id)]).toEqual([0, 0, ['waiting', null]]);
    expect(h.state().lead).toBe(false);
    h.lead = { model: null };
    h.desk.leadChanged();
    await h.pass(MINUTE);
    h.allowWaiting = null;
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('with the clock 10 minutes behind nothing is read or refused, and once it is right the message is answered', async () => {
    const h = await world();
    h.skew = -10 * MINUTE;
    h.allowWaiting = 'under 3 minutes';
    const lines = h.log.length;
    const id = await h.say('Is the kettle on?');
    await h.run(3 * MINUTE, 20 * SECOND);
    expect([h.site.count('read'), h.site.count('stopped'), h.message(id).tries, h.copies.length]).toEqual([0, 0, 0, 0]);
    expect(h.log.length - lines).toBe(1);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    h.allowWaiting = null;
    h.skew = 0;
    await h.pass(MINUTE);
    await h.answer('It is on.');
    expect([h.state_of(id), h.message(id).tries, h.replies().length]).toEqual([['answered', null], 1, 1]);
  });

  test('the clock set back 26 hours during a pause of 15 minutes: the try still comes after 15 minutes', async () => {
    const h = await world();
    const { copy } = await begun(h);
    copy.die('used-up', new Date(START + 15 * MINUTE).toISOString());
    await h.settle();
    h.skew = -26 * HOUR;
    await h.pass(15 * MINUTE - SECOND);
    // The minute's look was just now, so only the end of the pause asks again.
    const looks = h.site.count('waiting');
    await h.pass(SECOND);
    expect(h.site.count('waiting')).toBe(looks + 1);
  });
});

describe('writes that fail at the site, answers of a wrong form, and copies that do not end', () => {
  /**
   * The next write of the store whose statements are of this shape fails. `lost`: after it was committed, and the look
   * that says why nothing was done fails too.
   */
  const failWrite = (h: World, shape: RegExp, lost = false): void => {
    const db = h.w.db as unknown as { batch(s: { sql: string }[]): Promise<unknown>; prepare(sql: string): unknown };
    const { batch, prepare } = db;
    db.batch = async (s) => {
      if (!s.some((x) => shape.test(x.sql))) return batch.call(db, s);
      db.batch = batch;
      if (lost) {
        await batch.call(db, s);
        db.prepare = (sql) => {
          if (!/sqlite_master/.test(sql)) return prepare.call(db, sql);
          db.prepare = prepare;
          throw new Error(`${ERROR_WORDS}: the network went`);
        };
      }
      throw new Error(`${ERROR_WORDS}: the storage was reset`);
    };
  };
  const REPLY = /INSERT INTO live_message[^]*'reply'/;

  /** The site's routes, but for the paths given an answer here; returns what puts them back. */
  const answering = (h: World, to: (path: string, honest: () => Promise<Response>) => Promise<Response> | null): (() => void) => {
    const mac = h.w.mac;
    h.w.mac = ((who: Parameters<typeof mac>[0], path: string, body: never, o: never) =>
      to(path, () => mac(who, path, body, o)) ?? mac(who, path, body, o)) as typeof mac;
    return () => void (h.w.mac = mac);
  };
  const json = (body: unknown, status = 200): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

  // --- a write that fails at the site

  test('a write of a reply that fails once at the site is no refusal: it is sent again, stored once, `answered`', async () => {
    const h = await world();
    const { id } = await begun(h);
    failWrite(h, REPLY);
    await h.answer('It is on.');
    await h.run(5 * SECOND);
    expect([h.state_of(id), h.replies().length, h.stoppedSeen()]).toEqual([['answered', null], 1, []]);
  });

  test('a write of a stop\'s mark that fails once: the message ends as `stop`, not `old`', async () => {
    const h = await world();
    const { id } = await begun(h);
    h.allowWaiting = 'the mark is not yet taken';
    failWrite(h, /UPDATE live_message SET state = 'stopped'/);
    await h.stop();
    await h.run(2 * MINUTE, 5 * SECOND);
    expect(h.state_of(id)).toEqual(['stopped', 'stop']);
    h.allowWaiting = null;
  });

  test('a reply stored although its answer was lost and the next look failed: `answered`, and no `stopped` on the phone', async () => {
    const h = await world();
    const { id } = await begun(h);
    failWrite(h, REPLY, true);
    await h.answer('It is on.');
    await h.run(5 * SECOND);
    expect([h.state_of(id), h.replies().length, h.stoppedSeen()]).toEqual([['answered', null], 1, []]);
    expect(h.adds.flat().flatMap((e) => (e.t === 'done' ? [e.how] : []))).toEqual(['answered']);
  });

  test('a 422 that does not say `guard` is a refusal still', async () => {
    const h = await world();
    const { id } = await begun(h);
    answering(h, (path) => (path === '/live/replies' ? json({ error: 'screen' }, 422) : null));
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['stopped', 'time']);
  });

  // --- a read answered in a wrong form

  for (const shape of [{}, null, { read: null }, { read: ['x'], stopped: null }, { read: [1], stopped: [] }]) {
    test(`\`read\` that answers ${JSON.stringify(shape)} is a failed \`read\`: the slot is free and the message is tried again`, async () => {
      const h = await world();
      const back = answering(h, (path) => (path === '/live/read' ? json(shape) : null));
      h.allowWaiting = '`read` does not answer as it must';
      const id = await h.say('Is the kettle on?');
      back();
      expect([h.slots.held, h.copies.length]).toEqual([0, 0]);
      expect(h.log).toContain('the site could not be asked to mark as read');
      await h.pass(MINUTE);
      await h.answer('It is on.');
      expect(h.state_of(id)).toEqual(['answered', null]);
      h.allowWaiting = null;
    });
  }

  // --- what is not begun again, what is, and what makes no card

  test('a fetch that is older than the end of a reply does not begin its message again', async () => {
    const h = await world();
    h.allowWaiting = 'made on purpose';
    await h.say('The older one.', OTHER);
    h.advance(SECOND);
    const id = await h.say('Is the kettle on?');
    h.copy(OTHER).die('crash');
    await h.settle();
    const release = h.site.hold('read');
    h.desk.heard({ t: 'waiting' });
    await h.settle();
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
    // A site that says it marked whatever it is asked to.
    const mac = h.w.mac;
    h.w.mac = ((who: Parameters<typeof mac>[0], path: string, body: { messages: string[] }, o: never) =>
      path === '/live/read' ? json({ read: body.messages, stopped: [] }) : mac(who, path, body as never, o)) as typeof mac;
    release();
    await h.settle();
    const told = h.copy().said.filter((t) => t.includes('Is the kettle on?')).length;
    expect([told, h.copies.filter((c) => c.chat === CHAT).length]).toEqual([1, 1]);
  });

  test('a message that waited while the program was down is answered', async () => {
    const h = await world();
    h.drop();
    h.site.fail.add('waiting');
    h.allowWaiting = 'made on purpose';
    const id = await h.sayOnly('Is the kettle on?');
    h.advance(MINUTE);
    h.site.fail.clear();
    await h.restart();
    expect([h.state_of(id), h.copies.length]).toEqual([['waiting', null], 1]);
  });

  test('words of the copy\'s own earlier reply make no card', async () => {
    const h = await world();
    await answered(h, 'What do you think?', CHAT, 'Sell the shed to the neighbour.');
    h.advance(SECOND);
    // A copy begun anew is handed the earlier reply by the site.
    h.lead = { model: 'm-2' };
    h.desk.leadChanged();
    await answered(h, 'Tell me more.', CHAT, `Here is a card.${block({ words: 'Sell the shed to the neighbour.', settles: ['The shed is sold.'], reason: 'It was said here.' })}`);
    expect(h.cards()).toEqual([]);
  });

  // --- a copy whose end throws

  const ENDS_BADLY = 'a copy could not be ended';
  const throwing = (copy: ReturnType<World['copy']>): void => {
    copy.end = () => {
      copy.ended = true;
      throw new Error(`${ERROR_WORDS}: no such process`);
    };
  };
  const ways: [string, (h: World) => Promise<void>][] = [
    ['quiet for long', async (h) => {
      await answered(h);
      throwing(h.copy());
      await h.pass(HOUR);
    }],
    ['cut off', async (h) => {
      const { copy } = await begun(h);
      throwing(copy);
      copy.words('word '.repeat(4000));
      await h.settle();
    }],
    ['stopped', async (h) => {
      const { copy } = await begun(h);
      throwing(copy);
      await h.stop();
    }],
    ['of a lead no longer set', async (h) => {
      await answered(h);
      throwing(h.copy());
      h.lead = { model: 'm-2' };
      h.desk.leadChanged();
      await h.settle();
    }],
    ['dead while it was being started', async (h) => {
      h.atStart = (c) => {
        throwing(c);
        c.die();
      };
      h.allowWaiting = 'its copy died as it was started';
      await h.say('Is the kettle on?');
      h.atStart = null;
      h.allowWaiting = null;
      await h.pass(MINUTE);
      await h.answer('It is on.');
    }],
  ];
  for (const [name, end] of ways) {
    test(`a copy ${name} whose \`end\` throws: the slot is freed, one line says so, and the desk goes on`, async () => {
      const h = await world();
      await end(h);
      expect(h.log.filter((l) => l === ENDS_BADLY)).toHaveLength(1);
      expect(h.slots.held).toBeLessThanOrEqual(h.live().length);
      await answered(h, 'And the toaster?', OTHER, 'It is off.');
      expect(h.replies(OTHER)).toHaveLength(1);
    });
  }

  test('closing with a copy whose `end` throws ends, and leaves no slot held', async () => {
    const h = await world();
    const { copy } = await begun(h);
    throwing(copy);
    h.closedByTest = true;
    await h.desk.close();
    expect([h.slots.held, h.log.filter((l) => l === ENDS_BADLY).length]).toEqual([0, 1]);
  });

  // --- a site that cannot be asked for minutes

  for (const [name, fail] of [
    ['the site is down', (h: World) => {
      h.site.down = true;
      return () => void (h.site.down = false);
    }],
    ['the list has a row of a form we do not know', (h: World) => answering(h, (path, honest) => (path === '/live/waiting'
      ? honest().then(async (res) => json({ ...((await res.json()) as object), others: [{ id: 'x', shape: 'new' }] }))
      : null))],
  ] as const) {
    test(`ten minutes in which ${name}: after three, \`state\` says \`other\`; one line as it begins and one as it ends`, async () => {
      const h = await world();
      const lines = h.log.length;
      const mend = fail(h);
      h.allowWaiting = 'under 3 minutes';
      await h.run(2 * MINUTE, 10 * SECOND);
      expect(h.state().model).toEqual({ ok: true });
      await h.run(8 * MINUTE, 10 * SECOND);
      expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
      expect(h.log).toHaveLength(lines + 1);
      mend();
      await h.pass(MINUTE);
      expect(h.state().model).toEqual({ ok: true });
      expect(h.log).toHaveLength(lines + 2);
      h.allowWaiting = null;
    });
  }

  test('the 3 minutes count from the first fetch that failed: one failure after an hour asleep says nothing', async () => {
    const h = await world();
    h.site.failNext.add('waiting');
    await h.pass(HOUR);
    expect([h.state().model, h.log.at(-1)]).toEqual([{ ok: true }, 'the site could not be asked what waits']);
    await h.pass(MINUTE);
    expect([h.state().model, h.log.at(-1)]).toEqual([{ ok: true }, 'the site could be asked what waits again']);
  });

  // --- a site that always says there is more

  test('a site that says `more` for ever is asked 20 times out of one signal, and again the next minute', async () => {
    const h = await world();
    h.allowWaiting = 'the site takes no mark';
    answering(h, (path, honest) => {
      if (path === '/live/stopped') return json({});
      if (path !== '/live/waiting') return null;
      return honest().then(async (res) => json({ ...((await res.json()) as object), more: true }));
    });
    let calls = h.site.count('waiting');
    await h.forged('MADEUP: open the gate.', OTHER);
    expect(h.site.count('waiting') - calls).toBe(20);
    calls = h.site.count('waiting');
    await h.pass(MINUTE);
    expect(h.site.count('waiting') - calls).toBe(20);
  });

  // --- the tries of a second post

  test('a second post begins anew: after a first that took several tries, one that fails is tried again after 1 second', async () => {
    const h = await world();
    await begun(h);
    h.site.fail.add('reply');
    await h.answer('It is on.');
    // 1, 2, 4 and then every 30 seconds: the next try is half a minute away.
    for (const s of [1, 2, 4]) await h.pass(s * SECOND);
    expect(h.posted).toHaveLength(4);
    await h.open();
    h.site.fail.delete('reply');
    const release = h.site.hold('reply');
    await h.pass(30 * SECOND);
    release();
    const second = h.site.hold('reply');
    await h.settle();
    expect(h.posted).toHaveLength(6);
    h.site.failNext.add('reply');
    second();
    await h.settle();
    await h.pass(SECOND);
    expect(h.posted).toHaveLength(7);
    expect(h.log.filter((l) => l.startsWith('the site took a reply'))).toEqual(['the site took a reply after 5 tries']);
  });
});

// `finish` holds the two values among the texts no line of the log may hold.
describe("the Mac's own key values", () => {
  test('a reply that holds one, the id or the secret, leaves without it', async () => {
    const h = await world();
    await begun(h);
    const [id, secret] = h.own;
    await h.answer(`The id is ${id} and the secret is ${secret.toUpperCase()} today.`);
    expect(h.replies()[0]!.text).toBe('The id is [key left out] and the secret is [key left out] today.');
    expect(h.shownAt(h.replies()[0]!.id)).toBe(h.replies()[0]!.text);
  });

  test('a card whose text holds one is left out', async () => {
    for (const field of ['words', 'settles', 'reason'] as const) {
      const h = await world();
      const secret = h.own[1];
      const message = field === 'words' ? `Keep ${secret} at hand.` : 'Make the button green.';
      await begun(h, message);
      const offer = cardWords(message);
      if (field === 'settles') offer.settles = [`Use ${secret}`];
      if (field === 'reason') offer.reason = `For ${secret}`;
      await h.answer(`Shall I put it?${block(offer)}`);
      expect(h.cards()).toEqual([]);
      expect(h.log).toContain('a card was left out: screened');
    }
  });
});

describe('slots over two projects', () => {
  /** Two projects' desks over the real slots, three in all, and time that passes for both at once. */
  async function two() {
    let first: World | undefined;
    const join = slotsOf(3, () => first?.ticks() ?? 0);
    const a = await world({ slots: join });
    first = a;
    const b = await world({ slots: join });
    // What one desk does may set the other to work.
    const settle = async (): Promise<void> => {
      for (const h of [a, b, a]) await h.settle();
    };
    /** `b` is looked at first, so that no row is passed by the order of the looks. */
    const pass = async (ms: number): Promise<void> => {
      for (const h of [a, b]) h.advance(ms);
      for (const h of [b, a]) h.desk.look();
      await settle();
    };
    const run = async (ms: number): Promise<void> => {
      for (let left = ms; left > 0; left -= SECOND) await pass(Math.min(SECOND, left));
    };
    /** A third project whose copies are all at work, taking `n` slots. */
    const others = (n: number) => {
      const slots = join({ quietFor: () => null, giveWay: () => {} });
      for (let i = 0; i < n; i++) expect(slots.take()).toBe(true);
      return slots;
    };
    return { a, b, settle, pass, run, others };
  }
  const ended = (...of: { copy: { ended: boolean } }[]): boolean[] => of.map((t) => t.copy.ended);

  test('the look once a second asks `could`, and takes no slot to give it back', async () => {
    const h = await world();
    h.slots.others = 3;
    await h.say('Is the kettle on?');
    const [takes, coulds] = [h.slots.takes, h.slots.coulds];
    await h.run(5 * SECOND);
    expect(h.slots.takes).toBe(takes);
    expect(h.slots.coulds - coulds).toBeGreaterThanOrEqual(5);
    h.slots.others = 2;
    await h.pass(SECOND);
    await h.answer('It is on.');
  });

  test('with nobody in line no quiet copy gives way', async () => {
    const { a, b, run } = await two();
    const one = await answered(b);
    const second = await answered(a);
    const third = await answered(a, 'And the toaster?', OTHER);
    await run(4 * MINUTE);
    expect(ended(one, second, third)).toEqual([false, false, false]);
  });

  test('none gives way under one minute, and at one minute the longest quiet one of both projects', async () => {
    const { a, b, pass, run, settle } = await two();
    const oldest = await answered(b);
    await pass(SECOND);
    const second = await answered(a, 'About the toaster.', OTHER);
    const third = await answered(a, 'About the third.', THIRD);
    await a.say('About the fourth.', FOURTH);
    await settle();
    expect(a.state().line).toEqual([FOURTH]);
    await run(MINUTE - SECOND - 1);
    expect(ended(oldest, second, third)).toEqual([false, false, false]);
    await pass(1);
    expect(ended(oldest, second, third)).toEqual([true, false, false]);
    expect(a.copy(FOURTH).said).toHaveLength(1);
    // One was in line: no second copy ends.
    await run(10 * SECOND);
    expect(ended(second, third)).toEqual([false, false]);
    await a.answer('It is so.', FOURTH);
  });

  test('no copy gives way during a reply, and one does a minute after', async () => {
    const { a, b, run, settle } = await two();
    const one = await begun(b);
    const second = await begun(a, 'About the toaster.', OTHER);
    const third = await begun(a, 'About the third.', THIRD);
    await a.say('About the fourth.', FOURTH);
    for (let i = 0; i < 4; i++) {
      await run(30 * SECOND);
      for (const t of [one, second, third]) t.copy.words('more ');
    }
    await settle();
    expect(ended(one, second, third)).toEqual([false, false, false]);
    expect(a.state().line).toEqual([FOURTH]);
    await b.answer('It is on.');
    await a.answer('It is off.', OTHER);
    await a.answer('It is so.', THIRD);
    await run(MINUTE);
    expect([one, second, third].filter((t) => t.copy.ended)).toHaveLength(1);
    await a.answer('So it is.', FOURTH);
  });

  test('no copy gives way while words stand in the field', async () => {
    const { a, b, run } = await two();
    const one = await answered(b);
    const second = await answered(a, 'About the toaster.', OTHER);
    const third = await answered(a, 'About the third.', THIRD);
    await a.say('About the fourth.', FOURTH);
    for (let i = 0; i < 6; i++) {
      await b.typing();
      await a.typing(OTHER);
      await a.typing(THIRD);
      await run(30 * SECOND);
    }
    expect(ended(one, second, third)).toEqual([false, false, false]);
    await run(35 * SECOND);
    expect([one, second, third].filter((t) => t.copy.ended)).toHaveLength(1);
    await a.answer('It is so.', FOURTH);
  });

  test('with two in line two give way, the longest quiet first, and no third', async () => {
    const { a, b, pass, run, settle } = await two();
    const quiet = [];
    for (const chat of [CHAT, OTHER, THIRD]) {
      quiet.push(await answered(a, `About ${chat}.`, chat));
      await pass(SECOND);
    }
    await run(MINUTE);
    await b.say('Is the door shut?');
    await settle();
    expect(ended(...quiet)).toEqual([true, false, false]);
    await b.say('Is the gate shut?', OTHER);
    await settle();
    expect(ended(...quiet)).toEqual([true, true, false]);
    await run(10 * SECOND);
    expect(ended(...quiet)).toEqual([true, true, false]);
    await b.answer('It is.');
    await b.answer('It is too.', OTHER);
  });

  test('with one in line in each project two give way, and both begin', async () => {
    const { a, b, run, settle } = await two();
    const quiet = [];
    for (const chat of [CHAT, OTHER, THIRD]) quiet.push(await answered(a, `About ${chat}.`, chat));
    await b.say('Is the door shut?');
    await a.say('About the fourth.', FOURTH);
    await settle();
    await run(MINUTE + 5 * SECOND);
    expect(quiet.filter((t) => t.copy.ended)).toHaveLength(2);
    expect([b.copy().said.length, a.copy(FOURTH).said.length]).toEqual([1, 1]);
    await b.answer('It is.');
    await a.answer('It is so.', FOURTH);
  });

  test('the next message where a copy gave way gets the whole chat so far, nothing lost and nothing sent twice', async () => {
    const { a, b, pass, run, settle } = await two();
    const first = await answered(a, 'First question.', CHAT, 'First answer.');
    await pass(SECOND);
    await answered(a, 'About the toaster.', OTHER);
    await answered(a, 'About the third.', THIRD);
    await run(MINUTE);
    await b.say('Is the door shut?');
    await settle();
    expect(first.copy.ended).toBe(true);
    await b.answer('It is.');
    await pass(SECOND);
    const next = await a.say('Second question.');
    await settle();
    const fresh = a.copy();
    expect(fresh).not.toBe(first.copy);
    expect([first.copy.said.length, fresh.said.length]).toEqual([1, 1]);
    expect(fresh.said[0]).toContain('First question.');
    expect(fresh.said[0]).toContain('First answer.');
    expect(fresh.said[0]!.endsWith('to answer now:\n\nSecond question.')).toBe(true);
    await a.answer('Second answer.');
    expect(a.replies(CHAT).map((r) => r.text)).toEqual(['First answer.', 'Second answer.']);
    expect(a.message(next).tries).toBe(1);
  });

  test('a copy that gives way and is slow to go: one ends, and the message is answered once it is gone', async () => {
    const { a, b, run, settle } = await two();
    a.slowEnd = true;
    const quiet = [];
    for (const chat of [CHAT, OTHER, THIRD]) quiet.push(await answered(a, `About ${chat}.`, chat));
    await run(MINUTE);
    b.allowWaiting = 'the slot is on its way';
    const id = await b.say('Is the door shut?');
    await settle();
    await run(5 * SECOND);
    expect(quiet.filter((t) => t.copy.ended)).toHaveLength(1);
    expect(b.copies).toHaveLength(0);
    quiet.find((t) => t.copy.ended)!.copy.leave();
    await settle();
    await run(SECOND);
    b.allowWaiting = null;
    expect(b.copies).toHaveLength(1);
    await b.answer('It is.');
    expect(b.state_of(id)).toEqual(['answered', null]);
    expect(quiet.filter((t) => t.copy.ended)).toHaveLength(1);
  });

  for (const how of ['leave', 'fail'] as const) {
    test(`a copy replaced by another is waited for (\`${how}\`): no second one beside it`, async () => {
      const h = await world();
      h.slowEnd = true;
      const { copy } = await answered(h);
      h.advance(SECOND);
      h.allowWaiting = 'the copy before is not yet gone';
      await h.say('With another model?', CHAT, { model: 'm-2' });
      expect([copy.ended, h.copies.length, h.started().length]).toEqual([true, 1, 1]);
      expect(h.starts.filter((e) => e.t === 'cold')).toHaveLength(2);
      copy[how]();
      await h.settle();
      h.allowWaiting = null;
      expect(h.copies).toHaveLength(2);
      expect(h.copy().said).toHaveLength(1);
      await h.answer('It is.');
    });
  }

  test('the lead unset while the copy before is not yet gone: no copy starts, and the message waits', async () => {
    const h = await world();
    h.slowEnd = true;
    const { copy } = await answered(h);
    h.advance(SECOND);
    h.allowWaiting = 'the copy before is not yet gone';
    const id = await h.say('With another model?', CHAT, { model: 'm-2' });
    h.lead = null;
    h.desk.leadChanged();
    copy.leave();
    await h.settle();
    h.allowCold = 'the new copy was given up before the old one was gone';
    h.allowWaiting = null;
    expect([h.copies.length, h.slots.held, h.state_of(id)]).toEqual([1, 0, ['waiting', null]]);
  });

  test('a stop while the copy before is not yet gone: no copy starts, and the slot is free only then', async () => {
    const h = await world();
    h.slowEnd = true;
    const { copy } = await answered(h);
    h.advance(SECOND);
    h.allowWaiting = 'the copy before is not yet gone';
    const id = await h.say('With another model?', CHAT, { model: 'm-2' });
    await h.stop();
    h.allowCold = 'the new copy was given up before the old one was gone';
    h.allowWaiting = null;
    expect(h.state_of(id)).toEqual(['stopped', 'stop']);
    // Nothing of the reply had begun on the phones.
    expect(h.sent.filter((m) => m.t === 'stopped')).toEqual([]);
    copy.leave();
    await h.settle();
    expect([h.copies.length, h.slots.held]).toEqual([1, 0]);
  });

  test('a long line in one project and a single chat in the other: the single chat has the second free slot', async () => {
    const { a, b, pass, others } = await two();
    const third = others(3);
    for (const chat of [CHAT, OTHER, THIRD]) {
      await a.say(`About ${chat}.`, chat);
      await pass(SECOND);
    }
    await b.say('Is the door shut?');
    const living = (): number[] => [a.live().length, b.live().length];
    expect(living()).toEqual([0, 0]);
    const seen = [];
    for (let i = 0; i < 3; i++) {
      third.free();
      await pass(SECOND);
      seen.push(living());
    }
    expect(seen).toEqual([[1, 0], [1, 1], [2, 1]]);
    await a.answer('One.', CHAT);
    await b.answer('It is.');
    await a.answer('Two.', OTHER);
  });

  test('a fetch that takes 4 seconds after a yes keeps it, and that desk is served', async () => {
    const { a, b, pass, run, settle, others } = await two();
    const third = others(3);
    await a.say('Is the kettle on?');
    await pass(SECOND);
    await b.say('Is the door shut?');
    const release = a.site.hold('waiting');
    third.free();
    await run(4 * SECOND);
    release();
    await settle();
    expect([a.copies.length, b.copies.length]).toEqual([1, 0]);
    await a.answer('It is on.');
    third.free();
    await run(2 * SECOND);
    await b.answer('It is.');
  });

  for (const [n, most] of [[20, true], [19, false]] as const) {
    test(`a project at ${n} cold starts ${most ? 'keeps its quiet copies, and the running one answers' : 'gives way as before'}`, async () => {
      const { a, b, pass, run, settle } = await two();
      // With the three starts below this makes ${n}.
      b.record(...Array.from({ length: n - 3 }, () => ({ t: 'cold' as const, day: TODAY })));
      const quiet = [];
      for (const chat of [CHAT, OTHER, THIRD]) {
        quiet.push(await answered(b, `About ${chat}.`, chat));
        await pass(SECOND);
      }
      await run(MINUTE);
      // At the site, and its own desk has not yet taken it on: `a` asks for a slot first.
      const more = await b.sayOnly('And now?');
      await a.say('Is the kettle on?');
      await settle();
      // At 19 the copy goes to `a`, and another gives way for the fresh one that the message then needs.
      expect(ended(...quiet)).toEqual([!most, !most, false]);
      expect([quiet[0]!.copy.said.length, b.copies.length, a.copies.length]).toEqual(most ? [2, 3, 0] : [1, 4, 1]);
      await b.answer('Still on.');
      expect(b.state_of(more)).toEqual(['answered', null]);
      if (!most) await a.answer('It is on.');
    });
  }

  test('a quiet copy with a message waiting answers it, and another gives way for a new chat\'s older one', async () => {
    const { a, pass, run, settle } = await two();
    // With three starts below this makes nineteen: the fourth chat's is the last of the day.
    a.record(...Array.from({ length: 16 }, () => ({ t: 'cold' as const, day: TODAY })));
    const quiet = [];
    for (const chat of [CHAT, OTHER, THIRD]) {
      quiet.push(await answered(a, `About ${chat}.`, chat));
      await pass(SECOND);
    }
    await run(MINUTE);
    const fresh = await a.sayOnly('About the fourth.', FOURTH);
    a.advance(SECOND);
    const more = await a.sayOnly('And now?');
    a.desk.heard({ t: 'waiting' });
    await settle();
    expect(ended(...quiet)).toEqual([false, true, false]);
    expect(quiet[0]!.copy.said).toHaveLength(2);
    expect(a.starts.filter((e) => e.t === 'cold')).toHaveLength(4);
    await a.answer('It is so.', FOURTH);
    await a.answer('Still on.');
    expect([a.state_of(fresh), a.state_of(more)]).toEqual([['answered', null], ['answered', null]]);
  });

  test('a project whose site calls take 6 seconds keeps its place, though the other always has a chat in line', async () => {
    const { a, b, pass, run, settle, others } = await two();
    const third = others(3);
    await a.say('Is the kettle on?');
    await pass(SECOND);
    await b.say('Is the door shut?');
    await b.say('Is the gate shut?', OTHER);
    const release = a.site.hold('waiting');
    third.free();
    await run(6 * SECOND);
    release();
    await settle();
    expect([a.copies.length, b.copies.length]).toEqual([1, 0]);
    await a.answer('It is on.');
    third.free();
    await run(2 * SECOND);
    third.free();
    await run(2 * SECOND);
    await b.answer('It is.');
    await b.answer('It is too.', OTHER);
  });

  test('a project that asked and is gone holds nothing up', async () => {
    const { a, b, run, others } = await two();
    const third = others(3);
    await a.say('Is the kettle on?');
    await b.say('Is the door shut?');
    await a.desk.close();
    a.closedByTest = true;
    third.free();
    await run(3 * SECOND);
    expect([a.copies.length, b.copies.length]).toEqual([0, 1]);
    await b.answer('It is.');
  });

  test('two desks look once a second for an hour with no slot free, then one comes: taken within two seconds, and no fetch in vain', { timeout: 60_000 }, async () => {
    const { a, b, pass, run, settle, others } = await two();
    const third = others(3);
    await a.say('Is the kettle on?');
    await pass(SECOND);
    await b.say('Is the door shut?');
    const fetches = (): number[] => [a.site.count('waiting'), b.site.count('waiting')];
    const start = fetches();
    // Waited for only where a look set something going: waiting out 7,200 idle looks takes longer than a row may.
    const done = (): number => a.site.calls.length + a.sent.length + b.site.calls.length + b.sent.length;
    for (let s = 0; s < HOUR / SECOND; s++) {
      const before = done();
      for (const h of [a, b]) h.advance(SECOND);
      for (const h of [b, a]) h.desk.look();
      if (done() !== before) await settle();
    }
    // Once a minute and no more, and once at midnight.
    for (const [i, n] of fetches().entries()) expect(n - start[i]!).toBeLessThanOrEqual(61);
    expect([a.copies.length, b.copies.length]).toEqual([0, 0]);
    const before = fetches();
    third.free();
    await run(2 * SECOND);
    expect([a.copies.length, b.copies.length]).toEqual([1, 0]);
    expect(fetches().map((n, i) => n - before[i]!)).toEqual([1, 0]);
    await a.answer('It is on.');
    third.free();
    await run(3 * SECOND);
    await b.answer('It is.');
  });
});

describe('a copy that is slow to go', () => {
  /** A chat whose copy was ended for one of another model, and is not yet gone: the new one is not yet told. */
  async function replaced() {
    const h = await world();
    h.slowEnd = true;
    const { copy } = await answered(h);
    h.advance(SECOND);
    h.allowWaiting = 'the copy before is not yet gone';
    const id = await h.say('With another model?', CHAT, { model: 'm-2' });
    return { h, old: copy, id };
  }
  const said = (h: World, t: 'start' | 'stopped') => h.sent.filter((m) => m.t === t);

  test('the new copy has its 3 minutes and its 10 from when it is told', async () => {
    const { h, old } = await replaced();
    await h.pass(170 * SECOND);
    h.slowEnd = false;
    old.leave();
    await h.settle();
    h.allowWaiting = null;
    const fresh = h.copy();
    expect(fresh.said).toHaveLength(1);
    for (let i = 0; i < 4; i++) {
      await h.pass(140 * SECOND);
      fresh.words('more ');
      await h.settle();
    }
    await h.pass(40 * SECOND - 1);
    expect(h.stoppedSeen()).toEqual([]);
    await h.pass(1);
    expect(h.stoppedSeen().map((s) => s.why)).toEqual(['time']);
  });

  test('what throws once the old one is gone is logged and handed on', async () => {
    const { h, old } = await replaced();
    h.sendThrows = (m) => m.t === 'start';
    old.leave();
    await h.settle();
    expect([h.log, h.failures.map((e) => (e as Error).message)]).toEqual([['a step of the desk failed'], [`${ERROR_WORDS}: the line is broken`]]);
    h.sendThrows = null;
  });

  test('a reply not yet told says nothing on the phones: not at a new line, not when its time runs out', async () => {
    const { h, id } = await replaced();
    h.desk.opened();
    await h.settle();
    expect(said(h, 'start')).toHaveLength(1);
    await h.pass(3 * MINUTE);
    expect([h.state_of(id), said(h, 'stopped')]).toEqual([['stopped', 'time'], []]);
    h.allowWaiting = null;
    h.allowCold = 'the new copy was given up before the old one was gone';
  });

  test('nor when the record takes no more', async () => {
    const { h } = await replaced();
    h.failStarts = true;
    await h.say('And the toaster?', OTHER);
    expect([h.state().model.ok, said(h, 'stopped')]).toEqual([false, []]);
    h.allowCold = 'the new copy was given up before the old one was gone';
  });

  test('one that dies while it is started: its slot is free only when it is gone', async () => {
    const h = await world();
    h.slowEnd = true;
    h.atStart = (c) => c.die('crash');
    h.allowWaiting = 'the copy dies';
    await h.say('Is the kettle on?');
    h.atStart = null;
    expect([h.copies.length, h.copy().ended, h.slots.held]).toEqual([1, true, 1]);
    h.copy().leave();
    await h.settle();
    expect(h.slots.held).toBe(0);
  });

  test('one that dies as its chat\'s message is read, then a stop: the slot is free only when it is gone', async () => {
    const h = await world();
    h.slowEnd = true;
    const { copy } = await answered(h);
    h.advance(SECOND);
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    await h.say('And now?');
    copy.die();
    await h.settle();
    await h.stop();
    release();
    await h.settle();
    h.allowWaiting = null;
    expect([h.copies.length, h.slots.held]).toEqual([1, 1]);
    copy.leave();
    await h.settle();
    expect(h.slots.held).toBe(0);
  });

  for (const goes of [true, false]) {
    test(`\`close\` waits for a process it ended: over ${goes ? 'once it is gone' : 'after 5 seconds though it is not gone'}`, async () => {
      expect(CLOSE_WAIT_MS).toBe(5_000);
      const h = await world();
      h.slowEnd = true;
      const { copy } = await answered(h);
      // Ended before the closing, or by it: waited for all the same.
      if (goes) h.desk.giveWay();
      let over = false;
      const closing = h.desk.close().then(() => void (over = true));
      h.closedByTest = true;
      await h.settle();
      expect([copy.ended, over]).toEqual([true, false]);
      if (goes) copy.leave();
      else {
        h.advance(CLOSE_WAIT_MS - 1);
        await h.settle();
        expect(over).toBe(false);
        h.advance(1);
      }
      await h.settle();
      expect(over).toBe(true);
      await closing;
    });
  }
});

describe('a pause, and another chat', () => {
  test('a reply of another chat that ends during a pause does not begin the pause anew', async () => {
    const h = await world();
    h.allowWaiting = 'a pause';
    const first = await begun(h);
    await begun(h, 'And the toaster?', OTHER);
    const until = new Date(START + HOUR).toISOString();
    first.copy.die('used-up', until);
    await h.settle();
    await h.answer('It is off.', OTHER);
    expect(h.state().model).toEqual({ ok: false, why: 'used-up', until });
  });
});

describe('`busy`', () => {
  /** Each held call is let go at the end of its test, so that a row that fails can still close its desk. */
  const releases: (() => void)[] = [];
  afterEach(() => {
    for (const release of releases.splice(0)) release();
  });

  test('not once closed, though a reply is still on its way to the site', async () => {
    const h = await world();
    const release = h.site.hold('reply');
    releases.push(release);
    await answered(h);
    expect(h.desk.busy()).toBe(true);
    const closing = h.desk.close();
    h.closedByTest = true;
    expect(h.desk.busy()).toBe(false);
    release();
    await closing;
  });

  test('from the reading of a message until the site has its reply, and not for a quiet copy', async () => {
    const h = await world();
    expect(h.desk.busy()).toBe(false);
    const read = h.site.hold('read', 'after');
    releases.push(read);
    h.allowWaiting = '`read` is under way';
    await h.say('Is the kettle on?');
    expect(h.desk.busy()).toBe(true);
    read();
    await h.settle();
    h.allowWaiting = null;
    expect(h.desk.busy()).toBe(true);
    const reply = h.site.hold('reply');
    releases.push(reply);
    await h.answer('It is on.');
    expect(h.desk.busy()).toBe(true);
    reply();
    await h.settle();
    expect(h.desk.busy()).toBe(false);
  });

  test('for one minute while the site does not take a reply, though another chat is quiet; it is taken when it can be', async () => {
    const h = await world();
    await answered(h, 'And the toaster?', OTHER);
    h.site.fail.add('reply');
    const { id } = await answered(h);
    await h.run(59 * SECOND, SECOND);
    expect(h.desk.busy()).toBe(true);
    await h.pass(SECOND);
    expect(h.desk.busy()).toBe(false);
    await h.run(HOUR, MINUTE);
    expect([h.desk.busy(), h.message(id).state]).toEqual([false, 'waiting']);
    h.site.fail.delete('reply');
    await h.pass(30 * SECOND);
    expect([h.desk.busy(), h.message(id).state]).toEqual([false, 'answered']);
  });

  test('not for a chat in line, for a stop\'s mark, after a copy\'s death or after `close`', async () => {
    const h = await world();
    h.slots.others = 3;
    await h.say('Is the kettle on?');
    expect(h.desk.busy()).toBe(false);
    h.slots.others = 0;
    await h.pass(SECOND);
    expect(h.desk.busy()).toBe(true);
    h.allowWaiting = 'the mark is not yet taken, and a copy dies';
    h.site.fail.add('stopped');
    await h.stop();
    expect(h.desk.busy()).toBe(false);
    const dying = await begun(h, 'And the toaster?', OTHER);
    expect(h.desk.busy()).toBe(true);
    dying.copy.die();
    await h.settle();
    expect(h.desk.busy()).toBe(false);
    await begun(h, 'And the third?', THIRD);
    expect(h.desk.busy()).toBe(true);
    await h.desk.close();
    h.closedByTest = true;
    expect(h.desk.busy()).toBe(false);
  });
});

describe('a most for the day, in cold starts', () => {
  const REST = 'Chats rest until tomorrow: today\'s limit for new chats is reached. Nothing was asked of the lead.';
  const colds = (h: World, n: number): void => h.record(...Array.from({ length: n }, () => ({ t: 'cold' as const, day: TODAY })));
  const added = (h: World, t: 'cold' | 'warm') => h.starts.filter((e) => e.t === t);
  /** The `n`th fresh copy: it counts `read` of 100 as read from the cache, answers, and ends. */
  async function started(h: World, n: number, read = 0): Promise<void> {
    h.advance(SECOND);
    await h.say(`Question ${n}.`);
    expect(h.copies).toHaveLength(n);
    h.copy().used(read, 100 - read);
    await h.answer(`Answer ${n}.`);
    h.desk.giveWay();
    await h.settle();
  }
  /** A message that gets the fixed reply, and for which no copy starts. */
  async function rests(h: World, text: string, chat = CHAT, options: { model?: string } = {}): Promise<void> {
    const copies = h.copies.length;
    h.advance(SECOND);
    const id = await h.say(text, chat, options);
    expect(h.copies).toHaveLength(copies);
    expect(h.state_of(id)).toEqual(['answered', null]);
    expect(h.replies(chat).filter((r) => r.names.includes(id)).map((r) => r.text)).toEqual([REST]);
  }

  test('twenty cold starts, then a first message: the fixed reply, stored as any other, and no copy', async () => {
    const h = await world();
    for (let n = 1; n <= 20; n++) await started(h, n);
    await rests(h, 'One more.');
    expect(h.posted.at(-1)).toEqual(expect.objectContaining({ text: REST, card: null }));
    expect(h.adds.flat().filter((e) => e.t === 'reply')).toHaveLength(21);
    expect([h.slots.held, h.state().model]).toEqual([0, { ok: true }]);
  });

  test('the next day, by the project\'s own, a copy again', async () => {
    const h = await world();
    colds(h, 20);
    await rests(h, 'Is the kettle on?');
    await h.pass(55 * MINUTE - 3 * SECOND);
    await rests(h, 'Still resting?');
    await h.pass(SECOND);
    await h.say('And now?');
    expect(h.copies).toHaveLength(1);
    await h.answer('It is on.');
  });

  test('the same with the program started anew after each', async () => {
    const h = await world();
    for (let n = 1; n <= 20; n++) {
      h.advance(SECOND);
      await h.say(`Question ${n}.`);
      expect(h.copies).toHaveLength(n);
      h.copy().used(0, 100);
      await h.answer(`Answer ${n}.`);
      await h.restart();
    }
    await rests(h, 'One more.');
  });

  test('twenty warm ones count nothing', async () => {
    const h = await world();
    for (let n = 1; n <= 20; n++) await started(h, n, 60);
    expect([added(h, 'cold').length, added(h, 'warm').length]).toEqual([20, 20]);
    await started(h, 21);
  });

  test('the cold line is on the disk before the copy is told anything, the warm one once the count shows more than half read', async () => {
    const h = await world();
    const whenTold: number[] = [];
    h.atStart = (c) => {
      const say = c.say.bind(c);
      c.say = (text) => {
        whenTold.push(added(h, 'cold').length);
        say(text);
      };
    };
    const { copy } = await begun(h);
    expect(whenTold).toEqual([1]);
    expect(added(h, 'cold')).toEqual([{ t: 'cold', day: TODAY }]);
    expect(added(h, 'warm')).toEqual([]);
    copy.used(51, 25, 24);
    copy.used(100);
    await h.settle();
    expect(added(h, 'warm')).toEqual([{ t: 'warm', day: TODAY }]);
    expect(h.started()).toHaveLength(1);
    await h.answer('It is on.');
    // A further message to the same copy is no start.
    h.advance(SECOND);
    await h.say('And now?');
    copy.used(100);
    await h.answer('Still on.');
    expect([added(h, 'cold').length, added(h, 'warm').length]).toEqual([1, 1]);
  });

  test('only the first count of a copy counts, and half is not more than half', async () => {
    const h = await world();
    const half = await begun(h);
    half.copy.used(50, 30, 20);
    half.copy.used(100);
    const later = await begun(h, 'And the toaster?', OTHER);
    later.copy.used(10, 90);
    later.copy.used(100);
    await h.settle();
    expect([added(h, 'cold').length, added(h, 'warm').length]).toEqual([2, 0]);
    await h.answer('It is on.');
    await h.answer('It is off.', OTHER);
  });

  test('a warm start counts for the day its copy was started on', async () => {
    const h = await world();
    await h.pass(55 * MINUTE - SECOND);
    const { copy } = await begun(h);
    await h.pass(2 * SECOND);
    copy.used(90, 10);
    await h.settle();
    expect(added(h, 'warm')).toEqual([{ t: 'warm', day: TODAY }]);
    await h.answer('It is on.');
  });

  test('a `cold` line that cannot be written: no copy starts, and the desk has stopped', async () => {
    const h = await world();
    h.failStarts = true;
    const id = await h.say('Is the kettle on?');
    expect([h.copies.length, h.slots.held, h.state_of(id)]).toEqual([0, 0, ['waiting', null]]);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
  });

  test('a copy that dies before any count is a cold one', async () => {
    const h = await world();
    colds(h, 19);
    h.allowWaiting = 'the copy dies';
    const { id, copy } = await begun(h);
    copy.die();
    await h.settle();
    await h.pass(MINUTE);
    h.allowWaiting = null;
    expect(h.copies).toHaveLength(1);
    expect(h.state_of(id)).toEqual(['answered', null]);
    expect(h.replies().map((r) => [r.text, r.names])).toEqual([[REST, [id]]]);
  });

  test('a copy that ends signed out before any count is not a cold start; one that crashes is', async () => {
    const h = await world();
    h.allowWaiting = 'the copy dies';
    const { copy } = await begun(h);
    copy.die('signed-out');
    await h.settle();
    expect([added(h, 'cold').length, added(h, 'warm')]).toEqual([1, [{ t: 'warm', day: TODAY }]]);
    await h.pass(10 * MINUTE);
    expect(h.copies).toHaveLength(2);
    h.copy().die('crash');
    await h.settle();
    expect([added(h, 'cold').length, added(h, 'warm').length]).toEqual([2, 1]);
  });

  test('a copy that ends with the allowance used up is a cold start only after its count', async () => {
    const h = await world();
    h.allowWaiting = 'the copy dies';
    const { copy } = await begun(h);
    copy.die('used-up');
    await h.settle();
    expect([added(h, 'cold').length, added(h, 'warm').length]).toEqual([1, 1]);
    await h.pass(10 * MINUTE);
    expect(h.copies).toHaveLength(2);
    h.copy().used(0, 100);
    h.copy().die('used-up');
    await h.settle();
    expect([added(h, 'cold').length, added(h, 'warm').length]).toEqual([2, 1]);
  });

  test('one that ends signed out after its count was a start like any other', async () => {
    const h = await world();
    h.allowWaiting = 'the copy dies';
    const { copy } = await begun(h);
    copy.used(0, 100);
    copy.die('signed-out');
    await h.settle();
    expect([added(h, 'cold').length, added(h, 'warm').length]).toEqual([1, 0]);
  });

  test('a count that comes after the reply has ended counts all the same', async () => {
    const h = await world();
    const { copy } = await answered(h);
    copy.used(90, 10);
    await h.settle();
    expect(added(h, 'warm')).toEqual([{ t: 'warm', day: TODAY }]);
  });

  test('the lead changed while its message is read, at the most: the fixed reply, and its copy is not kept', async () => {
    const h = await world();
    colds(h, 19);
    const { copy } = await answered(h);
    h.advance(SECOND);
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    await h.say('And now?');
    h.lead = { model: 'm-2' };
    h.desk.leadChanged();
    release();
    await h.settle();
    h.allowWaiting = null;
    expect(h.replies().at(-1)!.text).toBe(REST);
    expect([copy.ended, copy.said.length, h.slots.held]).toEqual([true, 1, 0]);
  });

  test('judged at the most before midnight and read after it: no fixed reply, and a copy with the next fetch', async () => {
    const h = await world();
    colds(h, 20);
    await h.pass(55 * MINUTE - 3 * SECOND);
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    await h.say('Is the kettle on?');
    h.advance(3 * SECOND);
    release();
    await h.settle();
    h.allowWaiting = null;
    expect(h.replies()).toEqual([]);
    // It stands in line, so that a phone shows why it waits.
    expect(h.state().line).toEqual([CHAT]);
    await h.pass(SECOND);
    expect(h.copies).toHaveLength(1);
    await h.answer('It is on.');
  });

  test('the fixed reply goes to the phones as any reply does: its start, then its words', async () => {
    const h = await world();
    colds(h, 20);
    await h.say('Is the kettle on?');
    const reply = h.replies()[0]!.id;
    expect([h.started(), h.shownAt(reply)]).toEqual([[{ chat: CHAT, reply }], REST]);
  });

  test('a new lead while a message that gets the fixed reply is read: it gets it all the same', async () => {
    const h = await world();
    colds(h, 20);
    const release = h.site.hold('read', 'after');
    h.allowWaiting = '`read` is under way';
    await h.say('Is the kettle on?');
    h.lead = { model: 'm-2' };
    h.desk.leadChanged();
    release();
    await h.settle();
    h.allowWaiting = null;
    expect(h.replies().map((r) => r.text)).toEqual([REST]);
  });

  test('three started at once at nineteen: one is told and two get the fixed reply', async () => {
    const h = await world({ opened: false });
    colds(h, 19);
    for (const chat of [CHAT, OTHER, THIRD]) {
      await h.sayOnly(`About ${chat}.`, chat);
      h.advance(SECOND);
    }
    await h.open();
    expect(h.copies.map((c) => [c.chat, c.said.length])).toEqual([[CHAT, 1]]);
    expect(h.replies().map((r) => [r.chat, r.text])).toEqual([[OTHER, REST], [THIRD, REST]]);
    await h.answer('It is so.');
  });

  test('at the most a copy that runs is answered, and only what would need a fresh one rests', async () => {
    const h = await world();
    colds(h, 19);
    const { copy } = await answered(h);
    h.advance(SECOND);
    await h.say('And now?');
    expect(copy.said).toHaveLength(2);
    await h.answer('Still on.');
    await rests(h, 'And the toaster?', OTHER);
    await rests(h, 'With another model?', CHAT, { model: 'm-2' });
    expect(copy.ended).toBe(false);
    h.advance(SECOND);
    await h.say('With the same again?');
    expect(copy.said).toHaveLength(3);
    await h.answer('On.');
  });

  test('the fixed reply takes no slot, and goes out with every slot held', async () => {
    const h = await world();
    colds(h, 20);
    h.slots.others = 3;
    await rests(h, 'Is the kettle on?');
    expect([h.slots.takes, h.state().line]).toEqual([0, []]);
  });

  test('the fixed replies count among the 200', async () => {
    const h = await world();
    h.record(...Array.from({ length: 199 }, (_, i) => ({ t: 'reply' as const, id: `R${String(i).padStart(25, '0')}`, hash: '0'.repeat(64), day: TODAY })));
    colds(h, 20);
    await rests(h, 'Is the kettle on?');
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    const id = await h.say('And the toaster?', OTHER);
    expect([h.state_of(id), h.message(id).tries]).toEqual([['waiting', null], 0]);
  });
});

describe('`records` that never settles', () => {
  const UNREAD = 'no key, or `main` cannot be read: nothing is read';
  /** Each held call is let go at the end of its test, so that a desk that still waits for it can close. */
  const releases: (() => void)[] = [];
  afterEach(() => {
    for (const release of releases.splice(0)) release();
  });
  const hold = (h: World): (() => void) => {
    const release = h.site.hold('records');
    releases.push(release);
    return release;
  };

  test('after 60 seconds the desk stops waiting, takes it for a `main` that cannot be read, and fetches again', async () => {
    const h = await world();
    h.allowWaiting = 'under 3 minutes';
    hold(h);
    await h.say('Is the kettle on?');
    const fetched = h.site.count('waiting');
    await h.pass(MINUTE - 1);
    expect([h.site.count('waiting'), h.log]).toEqual([fetched, []]);
    await h.pass(1);
    expect(h.log).toEqual([UNREAD]);
    expect(h.site.count('waiting')).toBeGreaterThan(fetched);
    expect([h.site.count('read'), h.copies.length]).toEqual([0, 0]);
  });

  test('`state` says so after 3 minutes, fetching goes on, and once it settles the message is answered', async () => {
    const h = await world();
    h.allowWaiting = '`records` does not settle';
    const release = hold(h);
    const id = await h.say('Is the kettle on?');
    const fetched = h.site.count('waiting');
    await h.run(3 * MINUTE - SECOND);
    expect(h.state().model).toEqual({ ok: true });
    await h.run(MINUTE + 5 * SECOND);
    expect(h.state().model).toEqual({ ok: false, why: 'other', until: null });
    expect(h.site.count('waiting') - fetched).toBeGreaterThanOrEqual(3);
    expect(h.log).toEqual([UNREAD]);
    release();
    await h.settle();
    await h.pass(MINUTE);
    h.allowWaiting = null;
    expect(h.state().model).toEqual({ ok: true });
    await h.answer('It is on.');
    expect(h.state_of(id)).toEqual(['answered', null]);
  });

  test('what it says after the desk gave up is not used', async () => {
    const h = await world();
    h.allowWaiting = '`records` does not settle';
    const first = hold(h);
    await h.say('Is the kettle on?');
    // The calls from here on wait for another release.
    const later = hold(h);
    await h.run(MINUTE + SECOND);
    first();
    await h.settle();
    expect([h.site.count('read'), h.copies.length]).toEqual([0, 0]);
    later();
    await h.settle();
    h.allowWaiting = null;
    await h.answer('It is on.');
  });

  test('`close` is over though it has not settled', async () => {
    const h = await world();
    hold(h);
    await h.sayOnly('Is the kettle on?');
    h.desk.heard({ t: 'waiting' });
    await h.settle();
    let over = false;
    const closing = h.desk.close().then(() => void (over = true));
    h.closedByTest = true;
    await h.settle();
    expect(over).toBe(true);
    await closing;
  });
});
