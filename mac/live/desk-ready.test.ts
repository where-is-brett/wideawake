// The desk and a program that is being checked, or has not passed: the copies say `soon` or `no`.
import { CHAT, MINUTE, SECOND, START, TODAY, deskWorld } from './desk-world.ts';
import type { Options, World } from './desk-world.ts';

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
const state = (h: World) => h.sent.findLast((m) => m.t === 'state')!;
/** Nothing has been taken for this message: no slot, no line on the disk, no try, no mark. */
function untouched(h: World, id: string): void {
  expect({ takes: h.slots.takes, held: h.slots.held, starts: h.starts, copies: h.copies.length, reads: h.site.count('read'), marks: h.site.count('stopped') }).toEqual({ takes: 0, held: 0, starts: [], copies: 0, reads: 0, marks: 0 });
  expect([h.message(id).state, h.message(id).tries]).toEqual(['waiting', 0]);
}

it.each(['soon', 'no'] as const)('keeps a message that needs a fresh copy in line while the copies say %s, and takes nothing for it', async (ready) => {
  const h = await world();
  h.ready = ready;
  const id = await h.say('Is the kettle on?', CHAT);
  untouched(h, id);
  expect(state(h).line).toEqual([CHAT]);
});

it('sees a check that has passed within a second, and asks the site once for it', async () => {
  const h = await world();
  h.ready = 'soon';
  const id = await h.say('Is the kettle on?', CHAT);
  const before = h.site.count('waiting');
  await h.pass(10 * SECOND);
  expect(h.site.count('waiting')).toBe(before);
  h.ready = 'yes';
  await h.pass(SECOND);
  expect([h.site.count('waiting'), h.copies.length, h.message(id).tries]).toEqual([before + 1, 1, 1]);
  await h.pass(10 * SECOND);
  expect(h.site.count('waiting')).toBe(before + 1);
});

it('says other while no copy can be started, and is good again with the line moving when one can', async () => {
  const h = await world();
  h.ready = 'no';
  const id = await h.say('Is the kettle on?', CHAT);
  await h.pass(SECOND);
  expect(state(h).model).toEqual({ ok: false, why: 'other', until: null });
  untouched(h, id);
  h.ready = 'yes';
  await h.pass(SECOND);
  expect([state(h).model, state(h).line, h.copies.length]).toEqual([{ ok: true }, [], 1]);
});

it('says nothing of it while a check is under way', async () => {
  const h = await world();
  h.ready = 'soon';
  await h.say('Is the kettle on?', CHAT);
  await h.pass(SECOND);
  expect(state(h).model).toEqual({ ok: true });
});

it.each(['soon', 'no'] as const)('goes on with a copy that runs while the copies say %s', async (ready) => {
  const h = await world();
  await h.say('Is the kettle on?', CHAT);
  await h.answer('It is on.', CHAT);
  h.ready = ready;
  await h.say('And the toaster?', CHAT);
  expect([h.copies.length, h.copy(CHAT).said.length, state(h).line]).toEqual([1, 2, []]);
});

it('keeps in line a message whose quiet copy is not the one to answer it', async () => {
  const h = await world();
  await h.say('Is the kettle on?', CHAT);
  await h.answer('It is on.', CHAT);
  h.ready = 'soon';
  const id = await h.say('And the toaster?', CHAT, { model: 'm-2' });
  expect([h.copies.length, h.copy(CHAT).said.length, h.message(id).tries, state(h).line]).toEqual([1, 1, 0, [CHAT]]);
  h.ready = 'yes';
  await h.pass(SECOND);
  expect([h.copies.length, h.copy(CHAT).choice.model]).toEqual([2, 'm-2']);
});

it('writes no cold line where the program changes while the message is being read', async () => {
  const h = await world();
  const release = h.site.hold('read', 'after');
  await h.say('Is the kettle on?', CHAT);
  h.ready = 'soon';
  release();
  await h.settle();
  expect([h.starts, h.copies.length, h.slots.held, state(h).line]).toEqual([[], 0, 0, [CHAT]]);
  h.ready = 'yes';
  await h.pass(SECOND);
  expect([h.copies.length, h.starts.length]).toEqual([1, 1]);
});

it('writes no start where the program changes while the copy before is still going', async () => {
  const h = await world();
  h.slowEnd = true;
  await h.say('Is the kettle on?', CHAT);
  await h.answer('It is on.', CHAT);
  const first = h.copy(CHAT);
  await h.say('And the toaster?', CHAT, { model: 'm-2' });
  h.ready = 'soon';
  first.leave();
  await h.settle();
  // The line written for the start that is not made is taken back.
  h.allowCold = 'a start was written down and taken back';
  expect([h.copies.length, h.starts.map((e) => e.t), h.slots.held, state(h).line]).toEqual([1, ['cold', 'cold', 'warm'], 0, [CHAT]]);
  h.ready = 'yes';
  await h.pass(SECOND);
  expect([h.copies.length, h.copy(CHAT).choice.model]).toEqual([2, 'm-2']);
});

it('answers that the chats rest, on a day at its most, while the copies say no', async () => {
  const h = await world();
  h.ready = 'no';
  h.record(...Array.from({ length: 20 }, () => ({ t: 'cold' as const, day: TODAY })));
  const id = await h.say('Is the kettle on?', CHAT);
  expect([h.copies.length, h.message(id).state !== 'waiting', state(h).line]).toEqual([0, true, []]);
});

it('ends a running reply as a crash does at a broken wall, and begins none again', async () => {
  const h = await world();
  const id = await h.say('Is the kettle on?', CHAT);
  const copy = h.copy(CHAT);
  h.ready = 'no';
  copy.die();
  await h.settle();
  expect(h.sent.filter((m) => m.t === 'stopped').map((m) => m.why)).toEqual(['error']);
  await h.pass(2 * MINUTE);
  expect([h.copies.length, h.message(id).state, state(h).model.ok, state(h).line]).toEqual([1, 'waiting', false, [CHAT]]);
});

it('begins no new pause where the program changes as the one try after a pause is about to begin', async () => {
  const h = await world();
  h.slowEnd = true;
  await h.say('Is the kettle on?', CHAT);
  await h.answer('It is on.', CHAT);
  const first = h.copy(CHAT);
  await h.say('Is the toaster on?', OTHER);
  h.copy(OTHER).die('used-up', new Date(START + 2 * MINUTE).toISOString());
  await h.settle();
  await h.say('And the kettle now?', CHAT, { model: 'm-2' });
  await h.pass(2 * MINUTE);
  h.ready = 'soon';
  first.leave();
  await h.settle();
  // The line written for the start that is not made is taken back.
  h.allowCold = 'a start was written down and taken back';
  expect([h.copies.length, state(h).line.includes(CHAT)]).toEqual([2, true]);
  h.ready = 'yes';
  // The one try is made at once, not ten minutes on.
  await h.pass(SECOND);
  expect(h.copies).toHaveLength(3);
});

it('takes a program that cannot be asked about for one that starts no copy, and says so once', async () => {
  const h = await world();
  h.ready = 'throws';
  const id = await h.say('Is the kettle on?', CHAT);
  await h.pass(10 * SECOND);
  untouched(h, id);
  expect(state(h).model).toEqual({ ok: false, why: 'other', until: null });
  expect(h.log.filter((l) => l === 'whether a copy can be started could not be asked')).toHaveLength(1);
  h.ready = 'yes';
  await h.pass(SECOND);
  expect([h.copies.length, state(h).line]).toEqual([1, []]);
});

/** The day's cold starts that were kept. */
const colds = (h: World): number => h.starts.filter((e) => e.t === 'cold').length - h.starts.filter((e) => e.t === 'warm').length;

it('leaves six messages untouched for as long as the folder allows no copy, and answers all once it does', async () => {
  const h = await world({ chats: 3 });
  h.refuses = 'a look';
  const ids: string[] = [];
  const seen: boolean[] = [];
  for (let n = 0; n < 6; n++) {
    ids.push(await h.say(`Question ${n}?`, `c-${1 + (n % 3)}`));
    for (let left = 5 * MINUTE; left > 0; left -= 20 * SECOND) {
      await h.pass(20 * SECOND);
      seen.push(state(h).model.ok);
    }
  }
  // Never good for a moment in between, and the line is there for the phones.
  expect([seen.includes(true), h.sent.filter((m) => m.t === 'state' && m.model.ok).length, state(h)]).toEqual([
    false, 1, { t: 'state', lead: true, model: { ok: false, why: 'other', until: null }, line: ['c-1', 'c-2', 'c-3'] },
  ]);
  for (const id of ids) untouched(h, id);
  h.refuses = null;
  await h.pass(MINUTE);
  for (const chat of ['c-1', 'c-2', 'c-3']) await h.answer('It is so.', chat);
  expect(ids.map((id) => h.state_of(id))).toEqual(ids.map(() => ['answered', null]));
  expect([h.copies.length, colds(h)]).toEqual([3, 3]);
});

it('keeps no cold start where only the start itself was refused, and the message waits in line', async () => {
  const h = await world();
  h.refuses = 'the start';
  h.allowCold = 'a start was written down and taken back';
  const id = await h.say('Is the kettle on?', CHAT);
  expect([h.copies.length, h.starts.map((e) => e.t), h.slots.held, state(h).line]).toEqual([0, ['cold', 'warm'], 0, [CHAT]]);
  expect(state(h).model).toEqual({ ok: false, why: 'other', until: null });
  h.refuses = null;
  await h.pass(MINUTE);
  await h.answer('It is on.', CHAT);
  expect([h.state_of(id), colds(h)]).toEqual([['answered', null], 1]);
});

it('begins no new pause where the one try after a pause was refused its start', async () => {
  const h = await world();
  await h.say('Is the kettle on?', CHAT);
  h.copy(CHAT).die('used-up', new Date(START + 2 * MINUTE).toISOString());
  await h.settle();
  h.refuses = 'the start';
  h.allowCold = 'a start was written down and taken back';
  await h.pass(2 * MINUTE);
  expect([h.copies.length, state(h).line]).toEqual([1, [CHAT]]);
  h.refuses = null;
  // The one try is made with the first look that finds the folder good, not ten minutes on.
  await h.pass(MINUTE);
  expect(h.copies).toHaveLength(2);
});

it('says once that no copy could be started, until one is', async () => {
  const h = await world();
  h.startThrows = true;
  h.allowCold = 'a start was written down and taken back';
  await h.say('Is the kettle on?', CHAT);
  await h.pass(MINUTE);
  const said = (): number => h.log.filter((l) => l === 'a copy could not be started').length;
  expect([h.site.count('read'), said()]).toEqual([2, 1]);
  h.startThrows = false;
  await h.pass(MINUTE);
  await h.answer('It is on.', CHAT);
  h.startThrows = true;
  h.allowWaiting = 'no copy can be started';
  await h.say('And the toaster?', OTHER);
  expect(said()).toBe(2);
});

it('puts two chats in line and moves both with one look at the site', async () => {
  const h = await world();
  h.ready = 'soon';
  await h.say('Is the kettle on?', CHAT);
  await h.say('And the toaster?', OTHER);
  const before = h.site.count('waiting');
  h.ready = 'yes';
  await h.pass(SECOND);
  expect([h.site.count('waiting'), h.copies.length]).toEqual([before + 1, 2]);
});
