// A Mac with the chat's screen before a site that still looks as strictly as the display is looked at.
import { vi } from 'vitest';
import { screenText } from '../../format/screen.ts';
import { HOUR, MINUTE, SECOND, deskWorld } from './desk-world.ts';

// The older site: its routes and its room ask `screenText`. The Mac's screen is the one of the source.
vi.mock('../../format/screen-reply.ts', async (original) => ({
  ...(await original<typeof import('../../format/screen-reply.ts')>()),
  screenReply: (await import('../../format/screen.ts')).screenText,
}));

test('a reply with a form only the Mac allows is refused, the phone is told so, and it is not tried again', async () => {
  const text = 'The nightly20261223 build is out. ';
  const { screenReply } = await vi.importActual<typeof import('../../format/screen-reply.ts')>('../../format/screen-reply.ts');
  expect([screenReply(text), screenText(text)]).toEqual([null, 'phone']);

  const h = await deskWorld();
  const id = await h.say('Is the build out?');
  h.copy().words(text);
  await h.pass(SECOND);
  h.copy().finish();
  await h.settle();
  // The Mac left the form in, and posted it.
  expect(h.posted.map((r) => r.text)).toEqual([text.trimEnd()]);
  await h.run(10 * MINUTE, MINUTE);
  await h.pass(HOUR);

  // Stopped by the screen, as a refused reply is, and not as one that broke off.
  expect(h.stoppedSeen().map((s) => s.why)).toEqual(['screen']);
  expect(h.shownAt(h.started()[0]!.reply)).toBe('');
  expect(h.replies()).toEqual([]);
  expect(h.state_of(id)).toEqual(['stopped', 'time']);
  expect([h.site.count('reply'), h.site.count('stopped'), h.copies.length]).toEqual([1, 1, 1]);
  expect(h.log).toContain('the site refused a reply');
  expect([h.slots.held, h.violations]).toEqual([0, []]);
  await h.desk.close();
  h.remove();
});
