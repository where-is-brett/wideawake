// The chats of all projects: of each, its desk over the real parts, made while its `live` says on. Everything that
// touches the Mac or the net comes in as a port. A fault of one project's parts stays with that project.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

import { MAX_DISPLAY_BYTES, validateDisplay } from '../../format/display.ts';
import type { Display } from '../../format/display.ts';
import type { Adapter } from '../registry.ts';
import type { Desk, DeskParts, Slots } from './desk-ports.ts';
import { CLOSE_WAIT_MS } from './desk.ts';
import { Fixed } from './fixed.ts';
import { liveLine } from './line.ts';
import type { SocketMaker } from './line.ts';
import type { OwnRecord } from './record.ts';
import { refusedPaths } from './reading.ts';
import { keepOutLines, leadSession, liveSetting, readSetting, repositoryFolder } from './setting.ts';
import type { LeadSession, Live, Setting } from './setting.ts';
import { siteClient } from './site.ts';
import { slotsOf } from './slots.ts';
import type { After, Token, TokenParts } from './token.ts';
import { usedRecord } from './used.ts';
import type { Checked, WallParts } from './wall.ts';

const LOOK_MS = 1000;
const FILES_MS = 10_000;
/** After a fault a project's parts are begun again this much later. */
const AGAIN_MS = 5 * 60_000;
/** The Mac is let sleep this long after no desk has been busy. */
const AWAKE_MS = 10_000;
/** Copies at once, over all projects. */
const COPIES = 3;
/** The signs of an id, as the record and the site take it. */
const ID_SIGNS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `folder`: the project's spool, `<base>/spool`. */
export interface ListedProject { id: string; repo: string; folder: string; site: string | null }

export interface ProjectAdapter { timeZone: string; certificates?: NonNullable<Adapter['certificates']> }

export interface ChatsParts {
  projects: readonly ListedProject[];
  adapter(id: string): Promise<ProjectAdapter>;
  home: string;
  /** The model's program, its environment and the folder for temporary files. */
  program: string;
  env: NodeJS.ProcessEnv;
  temp: string;
  /** The keychain tool and the tool that keeps the Mac awake. */
  security: string;
  caffeinate: string;
  fetch: typeof fetch;
  socket: SocketMaker;
  token(parts: TokenParts): Token;
  copies(parts: WallParts): Checked;
  record(file: string, now: number): OwnRecord;
  desk(parts: DeskParts): Desk;
  /** The wall's time. */
  now(): number;
  /** Milliseconds that count on through a sleep. */
  ticks(): number;
  after: After;
  random(): number;
  log(line: string): void;
}

export interface Chats {
  /** Whether any project has parts, or had them and is closing. */
  on(): boolean;
  /** Closes every project. What must be done at the end is done, or asked for, when it returns; the wait is for the rest. */
  close(): Promise<void>;
}

/** Timers that can all be taken back at once. */
function tracked(after: After): { after: After; clear(): void } {
  const under = new Set<() => void>();
  return {
    after(ms, run) {
      const takeBack = after(ms, () => {
        under.delete(takeBack);
        run();
      });
      under.add(takeBack);
      return () => {
        under.delete(takeBack);
        takeBack();
      };
    },
    clear() {
      for (const takeBack of under) takeBack();
      under.clear();
    },
  };
}

/** The display the Mac built. */
function displayIn(folder: string): Display | 'missing' | 'unreadable' {
  const read = readSetting(join(folder, 'display.json'), MAX_DISPLAY_BYTES);
  if (read.t !== 'text') return read.t;
  try {
    const checked = validateDisplay(JSON.parse(read.text));
    return checked.ok ? checked.display : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

const newId = (): string => Array.from(randomBytes(26), (b) => ID_SIGNS[b % ID_SIGNS.length]).join('');

interface Parts {
  desk: Desk;
  /** What `live` held when these were made. */
  from: string;
  close(): Promise<void>;
}

interface Project {
  listed: ListedProject;
  log(line: string): void;
  /** What `live` holds, as one text, and what it means: null where off. */
  liveKey: string;
  live: Live | null;
  lead: LeadSession | null;
  /** What keeps the project from having a lead, in words the log may say. */
  noLead: string | null;
  /** The lead as the desk was last told of it. */
  toldLead: string;
  slots: Slots;
  adapter: ProjectAdapter | null;
  parts: Parts | null;
  making: boolean;
  closing: Promise<void> | null;
  /** A fault that was heard of, in words the log may say; the next look acts on it. */
  failed: string | null;
  /** The fault the log said last, until parts could be made. */
  toldFault: string | null;
  notBefore: number;
  said: Set<string>;
  /** What the log said last of the lead and of the display; null where all was well since. */
  noted: { lead: string | null; display: string | null };
}

export function chats(p: ChatsParts): Chats {
  const slotsFor = slotsOf(COPIES, p.ticks);
  let closed: Promise<void> | null = null;
  /** The wall broke: no copy of any project until the program starts anew. */
  let broken = false;
  let filesAt = -Infinity;
  let nextTick = (): void => {};
  let awake: ChildProcess | null = null;
  /** When a desk was last busy; null where the Mac may sleep. */
  let busyAt: number | null = null;
  let unawake = false;

  const projects = p.projects.map((listed): Project => {
    const s = {
      listed, log: (line: string) => p.log(`${listed.id}: ${line}`), liveKey: '', live: null, lead: null, noLead: null, toldLead: '',
      adapter: null, parts: null, making: false, closing: null, failed: null, toldFault: null, notBefore: -Infinity, said: new Set<string>(),
      noted: { lead: null, display: null },
    } as Omit<Project, 'slots'> as Project;
    // One registration for the project's life: the slots forget none.
    s.slots = slotsFor({
      quietFor: () => held(s, () => s.parts?.desk.quietFor()) ?? null,
      giveWay: () => void held(s, () => s.parts?.desk.giveWay()),
    });
    return s;
  });

  function fault(s: Project, error: unknown, what = 'the chat failed'): void {
    s.failed ??= error instanceof Fixed ? `${what}: ${error.message}` : what;
  }

  /**
   * Every way into a project's parts goes through here: a look, the news of a copy, a timer, what a line hears, another
   * project's question. What is thrown there would end the whole program, the builds with it. It stays with the
   * project instead, whose parts the next look closes: none is closed inside a call of its own.
   */
  function held<T>(s: Project, call: () => T): T | undefined {
    try {
      return call();
    } catch (error) {
      fault(s, error);
      return undefined;
    }
  }

  function once(s: Project, line: string): void {
    if (s.said.has(line)) return;
    s.said.add(line);
    s.log(line);
  }

  /** Said once, until it changes. */
  function note(s: Project, of: keyof Project['noted'], line: string | null): void {
    if (line !== null && line !== s.noted[of]) s.log(line);
    s.noted[of] = line;
  }

  /** The lines a copy is asked to keep to itself; null where there may be some that cannot be read. */
  function keepOutOf(s: Project): string[] | null {
    const read = readSetting(join(s.listed.folder, 'keep-out'));
    return read.t === 'unreadable' ? null : keepOutLines(read);
  }

  /** The lead as `conversation` has it now, where its folder is taken and all that a copy must be told can be. */
  function leadNow(s: Project): LeadSession | null {
    const read = readSetting(join(s.listed.folder, 'conversation'));
    const named = leadSession(read);
    const folder = named === null ? null : repositoryFolder(named.folder, s.listed.repo);
    if (read.t === 'missing') s.noLead = '`conversation` is missing';
    else if (named === null) s.noLead = '`conversation` cannot be used';
    else if (folder === null) s.noLead = '`conversation` names a folder that is not the project\'s';
    else if (keepOutOf(s) === null) s.noLead = '`keep-out` cannot be read';
    else s.noLead = null;
    s.lead = s.noLead === null ? { ...named!, folder: folder! } : null;
    return s.lead;
  }

  function readFiles(s: Project): void {
    const read: Setting = readSetting(join(s.listed.folder, 'live'));
    const key = JSON.stringify(read);
    if (key !== s.liveKey) {
      s.liveKey = key;
      const setting = liveSetting(read);
      s.live = setting.on ? setting.live : null;
      if (!setting.on && setting.fault !== null) s.log(`live is off: ${setting.fault}`);
    }
    if (s.live !== null) leadNow(s);
  }

  function make(s: Project, adapter: ProjectAdapter, live: Live, site: string): Parts {
    const { id, repo, folder } = s.listed;
    const timers = tracked(p.after);
    const after: After = (ms, run) => timers.after(ms, () => void held(s, run));
    const { log } = s;
    // First: where another program has it, nothing else is made.
    const real = p.record(join(folder, 'live-record'), p.now());
    try {
      const record: OwnRecord = {
        ...real,
        add(...entries) {
          try {
            real.add(...entries);
          } catch (error) {
            fault(s, error);
            throw error;
          }
        },
      };
      const tok = p.token({ project: id, tool: p.security, home: p.home, now: p.ticks, after, log });
      const base = `https://${site}/mac/p/${id}`;
      const client = siteClient({ base, token: tok, fetch: p.fetch, after, log });
      const socket: SocketMaker = (url, headers, on) =>
        p.socket(url, headers, {
          open: () => void held(s, () => on.open()),
          message: (data) => void held(s, () => on.message(data)),
          close: (code) => void held(s, () => on.close(code)),
        });
      const line = liveLine({ base, token: tok, socket, now: p.ticks, random: p.random, after, log });
      const copies = p.copies({
        program: p.program,
        env: p.env,
        temp: p.temp,
        ticks: p.ticks,
        after,
        log,
        lead() {
          const named = leadNow(s);
          return named === null ? null : { session: named.session, folder: named.folder };
        },
        refused: refusedPaths,
        // The copies of this project are cut where the wall is.
        broke() {
          if (broken) return;
          broken = true;
          p.log('the wall broke: this program must be started anew, and no copy of any project is started until then');
          for (const other of projects) if (other !== s) stop(other);
        },
      });
      const used = usedRecord({ file: join(folder, 'live-usage.json'), timeZone: adapter.timeZone, now: p.now, after, log });
      const desk = p.desk({
        project: id,
        timeZone: adapter.timeZone,
        now: p.now,
        ticks: p.ticks,
        sleep: (ms) => new Promise<void>((resolve) => void after(ms, resolve)),
        newId,
        record,
        site: client,
        line,
        copies: {
          ready: (look) => (broken ? 'no' : copies.ready(look)),
          start(chat, choice, on) {
            // Parts that were begun anew know nothing of the wall that broke.
            if (broken) throw new Error('the wall broke');
            return copies.start(chat, choice, (news) => void held(s, () => {
              if (news.t === 'used') used.add(news);
              on(news);
            }));
          },
        },
        records: async () => adapter.certificates!({ repo, hostname: site, project: id }),
        told(chat) {
          const keepOut = keepOutOf(s);
          // Rather no copy than one that is not told all: the next look takes the lead away.
          if (keepOut === null) throw new Fixed('keep-out cannot be read');
          const display = displayIn(folder);
          note(s, 'display', display === 'unreadable' ? 'what waits is not told: `display.json` cannot be read' : null);
          const items = typeof display === 'string' ? [] : display.items;
          return {
            item: items.find((item) => item.id === chat) ?? null,
            waiting: items.map((item) => ({ id: item.id, question: item.fields.find((f) => f.name === 'question')?.text ?? '' })),
            cards: [],
            keepOut,
          };
        },
        lead: () => (s.lead === null ? null : { model: s.lead.model }),
        choices: { models: live.models, efforts: live.efforts },
        own: tok.own,
        slots: s.slots,
        log,
        failed: (error) => fault(s, error),
        coldStarts: live.coldStarts,
      });
      s.toldLead = JSON.stringify(s.lead);
      // Held here too: the line would take it for a fault of its own.
      line.start({ opened: () => void held(s, () => desk.opened()), heard: (m) => void held(s, () => desk.heard(m)) });

      /** One part that cannot be closed keeps none of the others open. */
      const safely = async (step: () => void | Promise<void>): Promise<void> => {
        try {
          await step();
        } catch {
          log('a part of the chat could not be closed');
        }
      };
      async function close(): Promise<void> {
        const deskGone = safely(() => desk.close());
        // Its copies have been ended: nothing more is counted or asked. The end of the program may not wait for the
        // desk, so the count is written and a call of the keychain given up now.
        const others = [() => used.close(), () => tok.close(), () => line.close(), () => copies.close()].map(safely);
        await Promise.race([deskGone, new Promise<void>((resolve) => void after(CLOSE_WAIT_MS, resolve))]);
        // A call of the site's that has not come back is ended, so that the desk can end.
        await safely(() => client.close());
        await deskGone;
        await Promise.all(others);
        await safely(() => record.close());
        timers.clear();
      }
      return { desk, from: s.liveKey, close };
    } catch (error) {
      // No other part begins anything before the line is started.
      real.close();
      throw error;
    }
  }

  async function begin(s: Project): Promise<void> {
    const { site, id } = s.listed;
    if (site === null) return once(s, 'no chat: the machine\'s list gives no site');
    s.making = true;
    try {
      s.adapter ??= await p.adapter(id).catch(() => {
        throw new Fixed('the adapter cannot be loaded');
      });
      if (closed !== null) return;
      if (s.adapter.certificates === undefined) return once(s, 'no chat: the adapter gives no certificates');
      // As they are now: the chat may have been switched off while the adapter was loaded.
      readFiles(s);
      if (s.live === null) return;
      s.parts = make(s, s.adapter, s.live, site);
      s.toldFault = null;
    } catch (error) {
      fault(s, error, 'the chat cannot be begun');
    } finally {
      s.making = false;
    }
  }

  function stop(s: Project): void {
    if (s.parts === null || s.closing !== null) return;
    // What was thrown as they closed is of no more interest.
    s.closing = s.parts.close().then(() => void (s.parts = s.closing = s.failed = null));
  }

  /** Whether the project's desk is busy. */
  function look(s: Project, files: boolean): boolean {
    if (files) readFiles(s);
    if (s.closing !== null) return false;
    if (s.failed !== null) {
      if (s.failed !== s.toldFault) s.log(`${s.failed}: it is closed and begun again after 5 minutes`);
      s.toldFault = s.failed;
      s.failed = null;
      s.notBefore = p.ticks() + AGAIN_MS;
      stop(s);
      return false;
    }
    if (s.parts === null) {
      if (!s.making && s.live !== null && p.ticks() >= s.notBefore) void begin(s);
      return false;
    }
    if (s.parts.from !== s.liveKey) {
      stop(s);
      return false;
    }
    const { desk } = s.parts;
    note(s, 'lead', s.noLead === null ? null : `no lead: ${s.noLead}`);
    const lead = JSON.stringify(s.lead);
    if (lead !== s.toldLead) {
      s.toldLead = lead;
      desk.leadChanged();
    }
    desk.look();
    return desk.busy();
  }

  function sleepAgain(): void {
    const child = awake;
    awake = busyAt = null;
    child?.kill();
  }

  /** The tool is started once for each stretch of work: one that ends early is not tried again until the next. */
  function keepAwake(busy: boolean): void {
    const working = busyAt !== null;
    if (busy) busyAt = p.ticks();
    else if (busyAt !== null && p.ticks() - busyAt >= AWAKE_MS) sleepAgain();
    if (!busy || working) return;
    const unable = (): void => {
      if (!unawake) p.log('the Mac cannot be kept awake for the chat');
      unawake = true;
    };
    try {
      // It ends by itself when this process is gone.
      const child = spawn(p.caffeinate, ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
      awake = child;
      const gone = (): void => {
        // Ended from here.
        if (awake !== child) return;
        awake = null;
        unable();
      };
      child.on('error', gone);
      child.on('exit', gone);
    } catch {
      unable();
    }
  }

  function tick(): void {
    const files = p.ticks() - filesAt >= FILES_MS;
    if (files) filesAt = p.ticks();
    // Each is looked at, whatever another says.
    const busy = projects.map((s) => held(s, () => look(s, files)) ?? false);
    keepAwake(busy.includes(true));
    nextTick = p.after(LOOK_MS, tick);
  }

  tick();

  return {
    on: () => projects.some((s) => s.parts !== null),
    close() {
      return (closed ??= (async () => {
        nextTick();
        for (const s of projects) stop(s);
        sleepAgain();
        await Promise.all(projects.map((s) => s.closing));
      })());
    },
  };
}
