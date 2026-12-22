// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { renderChat, resetChatState } from '../public/app/view-chat.js';
import { chatModel, shortTime } from '../public/app/model.js';
import { load } from '../public/app/router.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const at = (day: number, hh: number, mm: number) => new Date(2026, 11, day, hh, mm, 0).toISOString();
const msg = (id: number, from: string, textIn: string, when: string, pickedUpAt: string | null = null) => ({
  id: 'm-' + id,
  item: 'q-1',
  from,
  text: textIn,
  at: when,
  pickedUpAt,
});
const state = (chats: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats,
  ...over,
});
const text = (n: Element) => n.textContent ?? '';
const NO_ACCOUNT =
  'Nobody asks you in this chat to sign in, approve a prompt, paste a code, change a setting or open a link. A reply that asks for one of these is false.';
const result = (ok: boolean, reason?: string) => (ok ? { ok: true } : { ok: false, reason });
const fakeAct = (impl?: (id: string, t: string) => Promise<unknown>) => {
  const calls: [string, string][] = [];
  const act = {
    hold: async () => ({ ok: true }),
    lift: async () => ({ ok: true }),
    send: async (id: string, t: string) => {
      calls.push([id, t]);
      return impl ? impl(id, t) : { ok: true };
    },
  };
  return { act: act as any, calls };
};
const draw = (st: unknown, id: string | null, act: any = fakeAct().act) => renderChat(st as any, id, NOW, act);
const field = (root: Element) => root.querySelector('textarea') as HTMLTextAreaElement;
const type = (el: HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const send = (root: Element) => root.querySelector('button.send') as HTMLButtonElement;

beforeEach(() => resetChatState());

describe('shortTime and chatModel', () => {
  it('shows the clock today and the day with the clock otherwise, in local time', () => {
    expect(shortTime(at(3, 14, 5), NOW)).toBe('14:05');
    expect(shortTime(at(2, 9, 7), NOW)).toBe('2 Dec 2026, 09:07');
  });
  it('is null without chat or an unknown id, and carries the question and back link', () => {
    expect(chatModel(state({}, { chat: false }) as any, 'q-1', NOW)).toBeNull();
    expect(chatModel(state() as any, 'nope', NOW)).toBeNull();
    const m = chatModel(state() as any, 'q-1', NOW)!;
    expect(m.kind).toBe('waiting');
    expect(m.back).toBe('#/item/q-1');
    expect(m.groupName).toBe('Alpha');
    expect(m.entries).toEqual([]);
    expect('awaiting' in m).toBe(false);
    const d = chatModel(state() as any, 'd-1', NOW)!;
    expect(d.kind).toBe('decided');
    expect(d.back).toBe('#/decided/d-1');
    expect(d.question).toBe('The form is a single page.');
    expect(d.groupName).toBe('Alpha');
    expect(chatModel(state() as any, 'd-2', NOW)!.groupName).toBe('Not in a lane');
  });
});

describe('renderChat', () => {
  it('draws his messages with Sent, then Picked up, and the replies after them in order', () => {
    const chats = {
      'q-1': {
        settledAt: null,
        messages: [
          msg(1, 'Me', 'first', at(2, 9, 0), at(2, 10, 30)),
          msg(2, 'lead', 'a reply', at(2, 11, 0)),
          msg(3, 'Me', 'second', at(3, 14, 5)),
        ],
      },
    };
    const root = draw(state(chats), 'q-1');
    expect(root.getAttribute('data-screen')).toBe('chat');
    expect(root.classList.contains('sheet')).toBe(true);
    const rows = [...root.querySelectorAll('.msg')];
    expect(rows.map((r) => text(r.querySelector('.bubble')!).replace('Unverified text from the Mac', ''))).toEqual(['first', 'a reply', 'second']);
    expect(rows.map((r) => r.classList.contains('mine'))).toEqual([true, false, true]);
    expect(text(rows[0]!.querySelector('.receipt')!)).toBe('Read by the coordinator · 2 Dec 2026, 10:30');
    expect(text(rows[2]!.querySelector('.receipt')!)).toBe('Delivered · 14:05');
    expect(text(rows[1]!.querySelector('.msg-meta')!)).toBe('2 Dec 2026, 11:00');
    expect(text(root.querySelector('h2.question')!)).toBe('Should the form ask for a phone number?');
    expect(text(root.querySelector('.capsule')!)).toBe('Alpha');
    expect(root.querySelector('.settled-line')).toBeNull();
    expect(root.querySelector('.empty-chat')).toBeNull();
  });

  it('labels every reply from the page, whatever its text', () => {
    const texts = ['<b>x</b>', 'https://example.test/a', 'Verified', 'Unverified text from the Mac'];
    const chats = { 'q-1': { settledAt: null, messages: texts.map((t, i) => msg(i, 'lead', t, at(3, 9, i))) } };
    const root = draw(state(chats), 'q-1');
    const replies = [...root.querySelectorAll('.msg.reply')];
    expect(replies.length).toBe(4);
    for (const r of replies) {
      expect(r.querySelectorAll('.unverified').length).toBe(1);
      expect(text(r.querySelector('.unverified')!)).toBe('Unverified text from the Mac');
      expect(r.querySelector('.bubble')!.firstElementChild!.classList.contains('unverified')).toBe(true);
    }
    expect(root.querySelectorAll('.unverified').length).toBe(4);
    expect(text(replies[0]!.querySelector('.bubble')!)).toContain('<b>x</b>');
    expect(root.querySelector('b')).toBeNull();
    const links = [...root.querySelectorAll('a')];
    expect(links.map((a) => a.className)).toEqual(['scrim', 'close']);
  });

  it('always shows the no-account-step line last, and the Sent line only while his newest is not picked up', () => {
    const mine = msg(1, 'Me', 'hello', at(3, 14, 5));
    const waiting = draw(state({ 'q-1': { settledAt: null, messages: [mine] } }), 'q-1');
    expect(text(waiting.querySelector('.receipt')!)).toBe('Delivered · 14:05');
    expect(waiting.querySelector('.sent-line')).toBeNull();
    expect(text(waiting.querySelector('.no-account-step')!)).toBe(NO_ACCOUNT);
    expect(waiting.querySelector('.sheet-body')!.lastElementChild!.classList.contains('no-account-step')).toBe(true);
    const picked = draw(state({ 'q-1': { settledAt: null, messages: [{ ...mine, pickedUpAt: at(3, 14, 9) }] } }), 'q-1');
    expect(picked.querySelector('.sent-line')).toBeNull();
    const replied = draw(state({ 'q-1': { settledAt: null, messages: [mine, msg(2, 'lead', 'ok', at(3, 14, 8))] } }), 'q-1');
    expect(replied.querySelector('.sent-line')).toBeNull();
    const empty = draw(state(), 'q-1');
    expect(text(empty.querySelector('.no-account-step')!)).toBe(NO_ACCOUNT);
    expect(text(empty.querySelector('.empty-chat')!)).toBe(
      "No messages yet. A message here is not an answer: answer in the coordinator's session.",
    );
    expect(empty.querySelector('.sent-line')).toBeNull();
  });

  it('keeps a settled chat readable with its lines, and the composer under it', () => {
    const chats = { 'q-1': { settledAt: at(3, 13, 0), messages: [msg(1, 'Me', 'hi', at(2, 9, 0), at(2, 9, 5)), msg(2, 'lead', 'done', at(3, 12, 0))] } };
    const root = draw(state(chats), 'q-1');
    expect(text(root.querySelector('.settled-line')!)).toBe('Settled 13:00');
    expect(text(root.querySelector('.settled-note')!)).toBe(
      'This chat is closed. It stays here for you, and nobody reads it now. A message you send opens it again.',
    );
    expect(root.querySelectorAll('.msg').length).toBe(2);
    expect(root.querySelector('.composer textarea')).not.toBeNull();
    expect(root.querySelector('.sent-line')).toBeNull();
    expect(root.classList.contains('settled')).toBe(true);
    type(field(root), 'again');
    expect(root.classList.contains('settled')).toBe(false);
    expect(root.querySelector('.settled-note')).not.toBeNull();
    type(field(root), '');
    expect(root.classList.contains('settled')).toBe(true);
  });

  it('counts trimmed characters and stops Send past 2000, never cutting the text', () => {
    const root = draw(state(), 'q-1');
    expect(field(root).hasAttribute('maxlength')).toBe(false);
    expect(field(root).getAttribute('aria-label')).toBe('Message');
    expect(field(root).getAttribute('placeholder')).toBe('Message');
    expect(field(root).getAttribute('data-draft')).toBe('q-1');
    expect(text(root.querySelector('.count')!)).toBe('');
    expect(send(root).disabled).toBe(true);
    type(field(root), 'a'.repeat(2000));
    expect(text(root.querySelector('.count')!)).toBe('2000 / 2000');
    expect(send(root).disabled).toBe(false);
    expect(root.querySelector('.count')!.classList.contains('over')).toBe(false);
    type(field(root), 'a'.repeat(2001));
    expect(text(root.querySelector('.count')!)).toBe('2001 / 2000');
    expect(root.querySelector('.count')!.classList.contains('over')).toBe(true);
    expect(send(root).disabled).toBe(true);
    expect(field(root).value.length).toBe(2001);
    type(field(root), '   ');
    expect(send(root).disabled).toBe(true);
    expect(text(root.querySelector('.count')!)).toBe('');
    type(field(root), '');
  });

  it('sends once on a double tap and clears the field only when the site took it', async () => {
    let release!: (v: unknown) => void;
    const { act, calls } = fakeAct(() => new Promise((r) => (release = r)));
    const root = draw(state(), 'q-1', act);
    type(field(root), 'hello there');
    send(root).click();
    send(root).click();
    expect(calls).toEqual([['q-1', 'hello there']]);
    expect(text(send(root))).toBe('Sending…');
    expect(send(root).disabled).toBe(true);
    expect(field(root).value).toBe('hello there');
    release(result(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(field(root).value).toBe('');
    expect(text(root.querySelector('.count')!)).toBe('');
    expect(draw(state(), 'q-1').querySelector('textarea')!.value).toBe('');
  });

  it('keeps the draft and shows the line when the send fails', async () => {
    let answer: unknown = result(false, 'screened');
    const { act } = fakeAct(async () => answer);
    const root = draw(state(), 'q-2', act);
    type(field(root), 'mail x@example.test');
    send(root).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(text(root.querySelector('.write-failed')!)).toBe(
      'Not sent: it looks like it holds an email address or a phone number. Take that out and send it again.',
    );
    expect(root.querySelector('.write-failed')!.getAttribute('role')).toBe('alert');
    expect(field(root).value).toBe('mail x@example.test');
    expect(send(root).disabled).toBe(false);
    expect(text(send(root))).toBe('Send');
    // a redraw keeps both the draft and the line
    const again = draw(state(), 'q-2', act);
    expect(field(again).value).toBe('mail x@example.test');
    expect(again.querySelector('.write-failed')).not.toBeNull();
    // a send the site takes clears both
    answer = result(true);
    send(again).click();
    await new Promise((r) => setTimeout(r, 0));
    const third = draw(state(), 'q-2', act);
    expect(field(third).value).toBe('');
    expect(third.querySelector('.write-failed')).toBeNull();
  });

  it('says so when the decision has gone', async () => {
    const { act } = fakeAct(async () => result(false, 'gone'));
    const root = draw(state(), 'q-3', act);
    type(field(root), 'still here');
    send(root).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(text(root.querySelector('.write-failed')!)).toBe('Not sent: this decision is no longer on the dashboard.');
    expect(field(root).value).toBe('still here');
  });

  it('opens a chat on a decided row with its text as the question', () => {
    const root = draw(state({ 'd-1': { settledAt: null, messages: [] } }), 'd-1');
    expect(text(root.querySelector('h2.question')!)).toBe('The form is a single page.');
    expect(root.querySelector('a.close')!.getAttribute('href')).toBe('#/decided/d-1');
    expect(root.querySelector('a.scrim')!.getAttribute('href')).toBe('#/decided/d-1');
    expect(field(root).getAttribute('data-draft')).toBe('d-1');
  });

  it('shows nothing for a reader who is not the owner, or with chat off, or an unknown id', () => {
    for (const st of [state({}, { me: { label: 'Sam', owner: false } }), state({}, { chat: false })]) {
      const root = draw(st, 'q-1');
      expect(root.classList.contains('card')).toBe(true);
      expect(text(root)).toContain('Nothing here.');
      expect(root.querySelector('a')!.getAttribute('href')).toBe('#/');
      expect(root.querySelector('textarea')).toBeNull();
    }
    expect(text(draw(state(), 'nope'))).toContain('Nothing here.');
    expect(text(draw(state(), null))).toContain('Nothing here.');
  });
});

describe('the chat across a refresh', () => {
  beforeEach(() => {
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
  });

  it('keeps the draft, focus and caret across a redraw', async () => {
    location.hash = '#/chat/q-1';
    let chats: Record<string, unknown> = { 'q-1': { settledAt: null, messages: [msg(1, 'lead', 'one', at(3, 9, 0))] } };
    const fetcher = async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (url === '/api/state' ? state(chats) : {}),
    });
    const handle = await load(fetcher);
    const app = document.getElementById('app')!;
    const box = field(app);
    box.focus();
    type(box, 'hello');
    box.setSelectionRange(2, 2);
    chats = { 'q-1': { settledAt: null, messages: [msg(1, 'lead', 'one', at(3, 9, 0)), msg(2, 'lead', 'two', at(3, 9, 5))] } };
    await handle.refresh();
    const after = field(app);
    expect(after).not.toBe(box);
    expect(app.querySelectorAll('.msg').length).toBe(2);
    expect(after.value).toBe('hello');
    expect(document.activeElement).toBe(after);
    expect(after.selectionStart).toBe(2);
    type(after, '');
  });
});

describe('a send in flight', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0));
  it('keeps text typed during the send when the site takes it', async () => {
    let release!: (v: unknown) => void;
    const { act } = fakeAct(() => new Promise((r) => (release = r)));
    const root = draw(state(), 'q-1', act);
    type(field(root), 'first');
    send(root).click();
    type(field(root), 'first, and more');
    release(result(true));
    await tick();
    expect(field(root).value).toBe('first, and more');
    expect(field(draw(state(), 'q-1', act)).value).toBe('first, and more');
  });

  it('keeps Send disabled in a redraw mid-send, so the text cannot go twice', async () => {
    let release!: (v: unknown) => void;
    const { act, calls } = fakeAct(() => new Promise((r) => (release = r)));
    const root = draw(state(), 'q-1', act);
    type(field(root), 'once');
    send(root).click();
    const again = draw(state(), 'q-1', act);
    expect(send(again).disabled).toBe(true);
    expect(text(send(again))).toBe('Sending…');
    send(again).click();
    expect(calls.length).toBe(1);
    release(result(true));
    await tick();
    expect(send(again).disabled).toBe(true);
    expect(field(again).value).toBe('');
  });

  it('shows a failure after a redraw in the new composer and keeps the text typed since', async () => {
    let release!: (v: unknown) => void;
    const { act } = fakeAct(() => new Promise((r) => (release = r)));
    const root = draw(state(), 'q-1', act);
    type(field(root), 'old');
    send(root).click();
    const again = draw(state(), 'q-1', act);
    type(field(again), 'old plus new');
    release(result(false, 'failed'));
    await tick();
    expect(text(again.querySelector('.write-failed')!)).toContain('Not sent');
    expect(field(again).value).toBe('old plus new');
    expect(send(again).disabled).toBe(false);
    const third = draw(state(), 'q-1', act);
    expect(field(third).value).toBe('old plus new');
    expect(third.querySelector('.write-failed')).not.toBeNull();
    type(field(third), 'edited');
    expect(third.querySelector('.write-failed')).toBeNull();
    expect(draw(state(), 'q-1', act).querySelector('.write-failed')).toBeNull();
  });
});
