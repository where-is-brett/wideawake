// A long reply of harmless forms, cut into pieces as the Mac cuts them, through the real room and routes.
import { TEXTS, UUID_FIGURES } from '../../format/screen-reply-texts.ts';
import { SECOND, deskWorld } from './desk-world.ts';
import type { World } from './desk-world.ts';

const made: World[] = [];
afterEach(async () => {
  for (const h of made.splice(0)) await h.finish();
});

const forms = TEXTS.filter((t) => t.becomes === 'whole').map((t) => t.text);
forms.push(`uuid ${UUID_FIGURES}`);
/** The forms one behind the other, a line and a word between them, until the text has `least` characters. */
function long(least: number): string {
  let text = '';
  for (let i = 0; text.length < least; i++) text += `${forms[i % forms.length]} and\n`;
  return `${text}end.`;
}

async function begun(): Promise<World> {
  const h = await deskWorld();
  made.push(h);
  await h.say('Is the kettle on?');
  return h;
}

/** Nothing was stopped, the phone has the whole text, and no piece but the last ends inside a word. */
function wholeAtTheEnd(h: World, text: string): void {
  expect(h.stoppedSeen()).toEqual([]);
  const stored = h.replies().map((r) => r.text);
  expect(stored).toEqual([text]);
  expect(h.shownAt(h.started()[0]!.reply)).toBe(text);
  const inside = h.sent.flatMap((m) => {
    if (m.t !== 'words') return [];
    const end = m.at + m.text.length;
    return end === text.length || /\s/.test(text.charAt(end - 1)) || /\s/.test(text.charAt(end)) ? [] : [end];
  });
  expect(inside).toEqual([]);
}

test('written a few words at a time, over 4,000 characters of them', async () => {
  const h = await begun();
  const text = long(4500);
  for (let at = 0; at < text.length; at += 37) {
    h.copy().words(text.slice(at, at + 37));
    await h.pass(SECOND);
  }
  h.copy().finish();
  await h.settle();
  wholeAtTheEnd(h, text);
});

for (const least of [9000, 15_600]) {
  test(`written at once, ${least} characters of them`, async () => {
    const h = await begun();
    const text = long(least);
    await h.answer(text);
    wholeAtTheEnd(h, text);
  });
}
