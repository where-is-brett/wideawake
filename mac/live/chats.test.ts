// The chats over made-up ports: no keychain, no net, no model's program, no real clock. The processes started are a
// made-up script in the place of the tool that keeps the Mac awake, git in made-up folders, and in one row the program
// that stands in for the model's.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { HOST, P } from '../../site/test/answer-chains.ts';
import { makeRoom } from '../../site/test/fake-room.ts';
import { NOW, liveWorld } from '../../site/test/live-world.ts';
import { chats } from './chats.ts';
import type { Chats, ChatsParts, ListedProject } from './chats.ts';
import { copyArgs } from './copy.ts';
import { FakeCopy, ZONE } from './desk-world.ts';
import { desk } from './desk.ts';
import type { Desk, DeskParts } from './desk.ts';
import { flush, keychainTool, madeUpSockets, madeUpToken, manualClock, FIRST } from './net-world.ts';
import { openRecord } from './record.ts';
import { SETTING_MAX } from './setting.ts';
import { siteGate } from './site-world.ts';
import { token } from './token.ts';
import type { TokenParts } from './token.ts';
import { checked } from './wall.ts';
import type { WallParts } from './wall.ts';

const S = 1000;
const MINUTE = 60 * S;
const CHAT = 'v2-tap';
const Q = 'second-project';
const SESSION = ['0f8e2a11', '4c3b', '4d92', '9a7e', '1b2c3d4e5f60'].join('-');

const base = realpathSync(mkdtempSync(join(tmpdir(), 'live-chats-')));
const made: { chats: Chats }[] = [];
const awake: number[] = [];
afterEach(async () => {
  for (const h of made.splice(0)) {
    const closing = h.chats.close();
    await closing;
  }
  // Only the made-up script's own processes.
  for (const pid of awake.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL');
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync('/usr/bin/git', args, { cwd, env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
};

/** A desk that does nothing but what a test says. */
function fakeDesk(parts: DeskParts) {
  const h = {
    parts,
    looks: 0,
    closes: 0,
    leadChanges: 0,
    working: false,
    /** Which of the desk's calls throws. */
    throws: null as null | 'look' | 'heard' | 'opened' | 'leadChanged' | 'busy' | 'quietFor' | 'giveWay' | 'close',
    /** What `quietFor` says. */
    quiet: null as number | null,
    gaveWay: 0,
    /** `close` settles only when this is called. */
    release: null as null | (() => void),
    holdClose: false,
    desk: null as unknown as Desk,
  };
  const may = (call: typeof h.throws): void => {
    if (h.throws === call) throw new Error('MADEUPERROR');
  };
  h.desk = {
    heard: () => may('heard'),
    opened: () => may('opened'),
    look: () => {
      may('look');
      h.looks++;
    },
    leadChanged: () => {
      may('leadChanged');
      h.leadChanges++;
    },
    quietFor: () => {
      may('quietFor');
      return h.quiet;
    },
    giveWay: () => {
      may('giveWay');
      h.gaveWay++;
    },
    busy: () => {
      may('busy');
      return h.working;
    },
    close: () => {
      h.closes++;
      may('close');
      return h.holdClose ? new Promise<void>((r) => (h.release = r)) : Promise.resolve();
    },
  };
  return h;
}

interface Options {
  /** `real` puts the real desk over the site's real routes and the real rules of the room. */
  desk?: 'real';
  projects?: string[];
  site?: null;
  certificates?: 'none' | 'throws';
}

async function world(o: Options = {}) {
  const clock = manualClock(Date.parse(NOW));
  const room = makeRoom(() => Date.parse(w.now()));
  const w = await liveWorld({ rooms: () => room.port, list: true });
  const root = mkdtempSync(join(base, 'w-'));
  const listed: ListedProject[] = (o.projects ?? [P]).map((id) => {
    const repo = join(root, id, 'repo');
    const folder = join(root, id, 'spool');
    mkdirSync(repo, { recursive: true });
    mkdirSync(folder);
    git(repo, 'init', '-q', '-b', 'main', '--template=');
    return { id, repo, folder, site: o.site === null ? null : HOST };
  });
  const tool = join(root, 'awake-tool');
  writeFileSync(tool, `#!/bin/sh\nprintf '%s %s\\n' "$$" "$*" >> '${join(root, 'awake')}'\nexec /bin/sleep 600\n`);
  chmodSync(tool, 0o755);

  const gate = siteGate({ w, room, base: `https://${HOST}/mac/p/${P}`, admitted: (h) => h.get('CF-Access-Client-Id') === FIRST.id });
  const sockets = madeUpSockets();
  const h = {
    w,
    clock,
    listed,
    sockets,
    log: [] as string[],
    /** What the ports were asked to make, in order: `token p`, `record p`, `desk p`, … */
    made: [] as string[],
    loaded: [] as string[],
    certified: [] as unknown[],
    fetched: [] as string[],
    desks: [] as ReturnType<typeof fakeDesk>[],
    deskParts: [] as DeskParts[],
    wall: [] as WallParts[],
    wallClosed: 0,
    tokens: [] as { parts: TokenParts; token: ReturnType<typeof madeUpToken>; closed: boolean }[],
    recorded: [] as [file: string, now: number][],
    copies: [] as FakeCopy[],
    args: [] as string[][],
    certificates: o.certificates ?? ('good' as 'good' | 'none' | 'throws'),
    deskThrows: false,
    recordThrows: false,
    addThrows: false,
    chats: null as unknown as Chats,
    parts: null as unknown as ChatsParts,
    write(name: string, text: string | null, id = listed[0]!.id): void {
      const file = join(listed.find((p) => p.id === id)!.folder, name);
      if (text === null) rmSync(file, { force: true });
      else writeFileSync(file, text);
    },
    lead(folder: string, id = listed[0]!.id): void {
      h.write('conversation', `session ${SESSION}\nfolder ${folder}\n`, id);
    },
    held: (name: string, id = listed[0]!.id): boolean => existsSync(join(listed.find((p) => p.id === id)!.folder, name)),
    awake: (): string[] => (existsSync(join(root, 'awake')) ? readFileSync(join(root, 'awake'), 'utf8').split('\n').filter(Boolean) : []),
    async settle(): Promise<void> {
      let quiet = 0;
      const until = performance.now() + 20_000;
      while (quiet < 4) {
        if (performance.now() > until) throw new Error('does not come to rest');
        await flush();
        quiet = gate.underWay() === 0 && gate.pump() === 0 ? quiet + 1 : 0;
      }
    },
    async pass(ms: number, step = S): Promise<void> {
      for (let left = ms; left > 0; left -= step) {
        w.advance(Math.min(step, left));
        await clock.pass(Math.min(step, left));
        await h.settle();
      }
    },
    async say(text: string): Promise<string> {
      const res = await w.say(text, { chat: CHAT });
      expect(res.status).toBe(201);
      await h.pass(70 * S, 10 * S);
      return ((await res.json()) as { id: string }).id;
    },
    message: (id: string) => w.rows().messages.find((m) => m.id === id)!,
    replies: () => w.rows().messages.filter((m) => m.kind === 'reply').map((m) => m.text),
  };

  h.parts = {
    projects: listed,
    adapter: async (id) => {
      h.loaded.push(id);
      return {
        timeZone: ZONE,
        ...(h.certificates === 'none' ? {} : {
          certificates: (input) => {
            h.certified.push(input);
            if (h.certificates === 'throws') throw new Error('MADEUPERROR');
            return { where: { project: P, hostname: HOST, keys: JSON.parse(w.chains.answerKeyText()) as unknown[], timeZone: ZONE }, another: () => false };
          },
        }),
      };
    },
    home: '/made/up/home',
    program: '/made/up/program',
    env: { HOME: '/made/up/home', USER: 'someone', PATH: '/usr/bin:/bin' },
    temp: root,
    security: '/made/up/security',
    caffeinate: tool,
    fetch: o.desk === 'real' ? gate.fetch : ((async (url: string) => {
      h.fetched.push(String(url));
      throw new Error('no net here');
    }) as unknown as typeof fetch),
    socket: o.desk === 'real' ? gate.socket : sockets.maker,
    token: (p) => {
      h.made.push(`token ${p.project}`);
      const one = { parts: p, token: madeUpToken(), closed: false };
      h.tokens.push(one);
      return { ...one.token, close: () => void (one.closed = true) };
    },
    copies: (parts) => {
      h.wall.push(parts);
      h.made.push('copies');
      return {
        ready: () => 'yes',
        broken: () => null,
        close: async () => void h.wallClosed++,
        start(chat, choice, on) {
          const lead = parts.lead();
          if (lead === null) throw new Error('no lead to copy');
          h.args.push([lead.folder, ...copyArgs(lead.session, choice, parts.refused(lead.folder))]);
          const copy = new FakeCopy(chat, choice, on, new Set<string>());
          h.copies.push(copy);
          return copy;
        },
      };
    },
    record: (file, now) => {
      if (h.recordThrows) throw new Error('record cannot be held');
      h.made.push('record');
      h.recorded.push([file, now]);
      const real = openRecord(file, now);
      return { ...real, begun: real.begun, add: (...e) => {
        if (h.addThrows) throw new Error('record takes no more');
        real.add(...e);
      } };
    },
    desk: (parts) => {
      if (h.deskThrows) throw new Error('MADEUPERROR');
      h.made.push(`desk ${parts.project}`);
      h.deskParts.push(parts);
      if (o.desk === 'real') return desk(parts);
      const fake = fakeDesk(parts);
      h.desks.push(fake);
      return fake.desk;
    },
    now: () => Date.parse(w.now()),
    ticks: clock.now,
    after: clock.after,
    random: () => 0,
    log: (line) => void h.log.push(line),
  };
  for (const { id, repo } of listed) h.lead(repo, id);
  return h;
}

/** Made, and looked at once. Each project has a lead unless a row says otherwise. */
async function begin(h: Awaited<ReturnType<typeof world>>): Promise<void> {
  h.chats = chats(h.parts);
  made.push(h);
  await h.pass(S);
}

describe('off means nothing', () => {
  it('makes, asks and says nothing while no project has live', async () => {
    const h = await world({ projects: [P, Q] });
    h.write('conversation', 'anything');
    await begin(h);
    await h.pass(2 * MINUTE, 10 * S);
    expect([h.made, h.loaded, h.fetched, h.log, h.held('live-record'), h.held('live-usage.json'), h.chats.on()]).toEqual([[], [], [], [], false, false, false]);
    expect(h.clock.timers()).toBeLessThanOrEqual(1);
    await h.chats.close();
    expect(h.clock.timers()).toBe(0);
  });

  it('gives the one live project its parts and the other none', async () => {
    const h = await world({ projects: [P, Q] });
    h.write('live', 'on\n');
    await begin(h);
    expect([h.made.filter((m) => m !== 'copies' && m !== 'record'), h.loaded, h.held('live-record'), h.held('live-record', Q)]).toEqual([[`token ${P}`, `desk ${P}`], [P], true, false]);
    expect(h.chats.on()).toBe(true);
  });

  it('says once why a file that is there means off, and again when the file has changed', async () => {
    const h = await world();
    h.write('live', 'on\ncold-starts 21\n');
    await begin(h);
    await h.pass(MINUTE, 10 * S);
    h.write('live', 'on\nrubbish\n');
    await h.pass(MINUTE, 10 * S);
    expect(h.log).toEqual([`${P}: live is off: number`, `${P}: live is off: line`]);
    expect(h.made).toEqual([]);
  });

  it.each(['', 'off\n'])('says nothing of a live that holds %j', async (held) => {
    const h = await world();
    h.write('live', held);
    await begin(h);
    await h.pass(MINUTE, 10 * S);
    expect([h.made, h.log]).toEqual([[], []]);
  });

  it('has no chat for a project without a site, and says so once', async () => {
    const h = await world({ site: null });
    h.write('live', 'on\n');
    await begin(h);
    await h.pass(MINUTE, 10 * S);
    expect([h.made, h.log]).toEqual([[], [`${P}: no chat: the machine's list gives no site`]]);
  });

  it('has no chat for an adapter without certificates, asks for no token and says so once', async () => {
    const h = await world({ certificates: 'none' });
    h.write('live', 'on\n');
    await begin(h);
    await h.pass(MINUTE, 10 * S);
    expect([h.made, h.loaded, h.log, h.held('live-record')]).toEqual([[], [P], [`${P}: no chat: the adapter gives no certificates`], false]);
  });
});

describe('what a desk is given', () => {
  it('has the names and the most of live, the zone of the adapter and the certificates of main at each call', async () => {
    const h = await world();
    h.write('live', 'on\nmodels m-1 m-2\nefforts low\ncold-starts 5\n');
    await begin(h);
    const parts = h.deskParts[0]!;
    expect([parts.project, parts.timeZone, parts.choices, parts.coldStarts]).toEqual([P, ZONE, { models: ['m-1', 'm-2'], efforts: ['low'] }, 5]);
    await parts.records();
    await parts.records();
    expect(h.certified).toEqual(Array(2).fill({ repo: h.listed[0]!.repo, hostname: HOST, project: P }));
    h.certificates = 'throws';
    await expect(parts.records()).rejects.toThrow();
    expect(parts.newId()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(new Set(Array.from({ length: 200 }, () => parts.newId())).size).toBe(200);
    expect(h.loaded).toEqual([P]);
  });

  it('tells the item and what waits from the display, and the lines of keep-out, each asked anew', async () => {
    const h = await world();
    h.write('live', 'on\n');
    await begin(h);
    const told = () => h.deskParts[0]!.told(CHAT);
    expect(told()).toEqual({ item: null, waiting: [], cards: [], keepOut: [] });
    h.write('display.json', JSON.stringify(exampleDisplayV2));
    h.write('keep-out', 'the pricing talk\n');
    const t = told();
    expect(t.item?.id).toBe(CHAT);
    expect(t.waiting.map((x) => x.id)).toEqual(exampleDisplayV2.items.map((i) => i.id));
    expect(t.waiting.every((x) => x.question !== '')).toBe(true);
    expect([t.keepOut.filter(Boolean), t.cards]).toEqual([['the pricing talk'], []]);
    expect(h.deskParts[0]!.told('running').item).toBeNull();
    h.write('display.json', '{');
    expect(told()).toMatchObject({ item: null, waiting: [] });
  });

  it('names a lead only for the listed repository or its worktree, asked again at each start', async () => {
    const h = await world();
    const { repo } = h.listed[0]!;
    h.write('live', 'on\n');
    h.write('conversation', null);
    await begin(h);
    const parts = h.deskParts[0]!;
    expect([parts.lead(), h.wall[0]!.lead()]).toEqual([null, null]);
    h.lead(repo);
    await h.pass(10 * S);
    expect([parts.lead(), h.wall[0]!.lead(), h.desks[0]!.leadChanges]).toEqual([{ model: null }, { session: SESSION, folder: repo }, 1]);
    h.lead('/');
    // Asked at the start itself, before the next look at the file.
    expect(h.wall[0]!.lead()).toBeNull();
    await h.pass(10 * S);
    expect([parts.lead(), h.desks[0]!.leadChanges]).toEqual([null, 2]);
    await h.pass(10 * S);
    expect(h.desks[0]!.leadChanges).toBe(2);
  });

  it('says why there is no lead, once until that changes', async () => {
    const h = await world();
    const { repo, folder } = h.listed[0]!;
    h.write('live', 'on\n');
    h.write('conversation', null);
    await begin(h);
    await h.pass(MINUTE, 10 * S);
    const said = [`${P}: no lead: \`conversation\` is missing`];
    expect(h.log).toEqual(said);
    const next = async (line: string | null): Promise<void> => {
      await h.pass(MINUTE, 10 * S);
      if (line !== null) said.push(`${P}: no lead: ${line}`);
      expect(h.log).toEqual(said);
    };
    h.write('conversation', 'rubbish\n');
    await next('`conversation` cannot be used');
    h.write('conversation', 'other rubbish\n');
    await next(null);
    h.lead('/');
    await next('`conversation` names a folder that is not the project\'s');
    h.lead(repo);
    await next(null);
    expect(h.deskParts[0]!.lead()).toEqual({ model: null });
    symlinkSync('/made/up', join(folder, 'keep-out'));
    await next('`keep-out` cannot be read');
    h.write('keep-out', null);
    await next(null);
    h.write('conversation', null);
    await next('`conversation` is missing');
  });

  it.each<[string, (file: string) => void]>([
    ['is a link', (file) => {
      writeFileSync(`${file}-other`, 'the pricing talk\n');
      symlinkSync(`${file}-other`, file);
    }],
    ['is too long', (file) => writeFileSync(file, 'x'.repeat(SETTING_MAX + 1))],
    ['may not be opened', (file) => {
      writeFileSync(file, 'the pricing talk\n');
      chmodSync(file, 0);
    }],
    ['is a folder', (file) => mkdirSync(file)],
  ])('has no lead while keep-out %s', async (_name, spoil) => {
    const h = await world();
    const { repo, folder } = h.listed[0]!;
    h.write('live', 'on\n');
    h.lead(repo);
    await begin(h);
    const parts = h.deskParts[0]!;
    expect([parts.lead(), parts.told(CHAT).keepOut]).toEqual([{ model: null }, []]);
    spoil(join(folder, 'keep-out'));
    // Asked at the start itself, before the next look at the files.
    expect(() => parts.told(CHAT)).toThrow();
    expect(h.wall[0]!.lead()).toBeNull();
    await h.pass(MINUTE, 10 * S);
    expect([parts.lead(), h.desks[0]!.leadChanges]).toEqual([null, 1]);
    expect(h.log).toEqual([`${P}: no lead: \`keep-out\` cannot be read`]);
    rmSync(join(folder, 'keep-out'), { recursive: true });
    await h.pass(10 * S);
    expect([parts.lead(), parts.told(CHAT).keepOut, h.log.length]).toEqual([{ model: null }, [], 1]);
  });

  it('says once that the display cannot be read, and nothing of one that is not there', async () => {
    const h = await world();
    h.write('live', 'on\n');
    await begin(h);
    const told = () => h.deskParts[0]!.told(CHAT);
    told();
    expect(h.log).toEqual([]);
    const line = `${P}: what waits is not told: \`display.json\` cannot be read`;
    h.write('display.json', '{');
    told();
    h.write('display.json', '{}');
    told();
    expect(h.log).toEqual([line]);
    h.write('display.json', JSON.stringify(exampleDisplayV2));
    told();
    h.write('display.json', '{');
    told();
    expect(h.log).toEqual([line, line]);
  });

  it('has each part made with what is its own', async () => {
    const h = await world({ projects: [P, Q] });
    // The wall's time is a day off the other clock.
    const DAY = 24 * 60 * MINUTE;
    h.parts.now = () => Date.parse(h.w.now()) - DAY;
    h.write('live', 'on\n');
    h.write('live', 'on\n', Q);
    await begin(h);
    for (const [i, { id, folder, repo }] of h.listed.entries()) {
      const [desks, wall, tok] = [h.deskParts[i]!, h.wall[i]!, h.tokens[i]!];
      // Made within the second that `begin` lets pass.
      expect(h.recorded[i]).toEqual([join(folder, 'live-record'), Date.parse(NOW) + S - DAY]);
      expect(tok.parts).toMatchObject({ project: id, tool: h.parts.security, home: h.parts.home });
      expect(wall).toMatchObject({ program: h.parts.program, env: h.parts.env, temp: h.parts.temp });
      expect([wall.refused(repo).at(-1), desks.own()]).toEqual([join(repo, '.git/'), [FIRST.id, FIRST.secret]]);
      expect(h.sockets.made[i]!.url).toBe(`wss://${HOST}/mac/p/${id}/live`);
      expect(Object.values(h.sockets.made[i]!.headers)).toEqual([FIRST.id, FIRST.secret]);
      await expect(desks.site.waiting()).rejects.toThrow();
      expect(h.fetched.at(-1)).toBe(`https://${HOST}/mac/p/${id}/live/waiting`);
      // Each clock is the one it asks for.
      expect([desks.now(), desks.ticks(), wall.ticks(), tok.parts.now()]).toEqual([h.parts.now(), h.clock.now(), h.clock.now(), h.clock.now()]);
      h.log.length = 0;
      for (const { log } of [desks, wall, tok.parts]) log('made up');
      expect(h.log).toEqual(Array(3).fill(`${id}: made up`));
      const rang: string[] = [];
      void desks.sleep(5 * S).then(() => rang.push('desk'));
      tok.parts.after(5 * S, () => rang.push('token'));
      wall.after(5 * S, () => rang.push('wall'));
      await h.clock.pass(5 * S - 1);
      expect(rang).toEqual([]);
      await h.clock.pass(1);
      expect(rang.sort()).toEqual(['desk', 'token', 'wall']);
    }
  });

  it('has the lead\'s model for its desk, and the line to the phones', async () => {
    const h = await world();
    const { repo } = h.listed[0]!;
    h.write('live', 'on\n');
    h.write('conversation', `session ${SESSION}\nfolder ${repo}\nmodel made-up\n`);
    await begin(h);
    expect(h.deskParts[0]!.lead()).toEqual({ model: 'made-up' });
    h.sockets.made[0]!.open();
    const said = { t: 'start', chat: CHAT, reply: 'R' } as const;
    h.deskParts[0]!.line.send(said);
    expect(h.sockets.made[0]!.sent.map((text) => JSON.parse(text) as unknown)).toContainEqual(said);
  });

  it('counts by the day of the project, and says so where the count could not be read', async () => {
    const h = await world();
    const { adapter } = h.parts;
    // The day there is a later one than in the zone of the other rows, and than in UTC.
    h.parts.adapter = async (id) => ({ ...(await adapter(id)), timeZone: 'Pacific/Kiritimati' });
    h.write('live', 'on\n');
    h.write('live-usage.json', 'not a count');
    h.lead(h.listed[0]!.repo);
    await begin(h);
    h.deskParts[0]!.copies.start(CHAT, { model: null, effort: null }, () => {});
    h.copies[0]!.used(2, 1, 3);
    await h.chats.close();
    const kept = JSON.parse(readFileSync(join(h.listed[0]!.folder, 'live-usage.json'), 'utf8')) as { days: object };
    expect(Object.keys(kept.days)).toEqual(['2026-12-04']);
    expect(h.log).toEqual([`${P}: the count of what was used could not be read: it is begun anew`]);
  });

  it('has a call of the site given up in time, and told where the token is refused', async () => {
    const h = await world();
    let answer = Promise.resolve(new Response(null, { status: 403 }));
    h.parts.fetch = (async () => answer) as typeof fetch;
    h.write('live', 'on\n');
    await begin(h);
    const { site } = h.deskParts[0]!;
    await expect(site.waiting()).rejects.toThrow();
    expect(h.log).toEqual([expect.stringMatching(new RegExp(`^${P}: the site did not take the token`))]);
    answer = new Promise(() => {});
    let over = false;
    site.waiting().catch(() => (over = true));
    await h.clock.pass(MINUTE - 1);
    expect(over).toBe(false);
    await h.clock.pass(1);
    expect(over).toBe(true);
  });

  it('shares three slots among all projects', async () => {
    const h = await world({ projects: [P, Q] });
    h.write('live', 'on\n');
    h.write('live', 'on\n', Q);
    await begin(h);
    const [a, b] = h.deskParts;
    expect([a!.slots.take(), b!.slots.take(), a!.slots.take(), b!.slots.take()]).toEqual([true, true, true, false]);
  });

  it('looks at each desk once a second', async () => {
    const h = await world();
    h.write('live', 'on\n');
    await begin(h);
    const was = h.desks[0]!.looks;
    await h.pass(10 * S);
    expect(h.desks[0]!.looks - was).toBe(10);
  });
});

describe('live changed', () => {
  it('closes the parts, and begins them anew where it still says on', async () => {
    const h = await world();
    h.write('live', 'on\n');
    await begin(h);
    h.write('live', 'on\ncold-starts 3\n');
    await h.pass(12 * S);
    expect([h.desks.length, h.desks[0]!.closes, h.wallClosed, h.deskParts[1]!.coldStarts]).toEqual([2, 1, 1, 3]);
    // The adapter is loaded once.
    expect(h.loaded).toEqual([P]);
    h.write('live', null);
    await h.pass(12 * S);
    expect([h.desks.length, h.desks[1]!.closes, h.chats.on()]).toEqual([2, 1, false]);
    openRecord(join(h.listed[0]!.folder, 'live-record'), 1).close();
  });

  it('twice while the first parts still close makes one set of parts in the end', async () => {
    const h = await world();
    h.write('live', 'on\n');
    await begin(h);
    h.desks[0]!.holdClose = true;
    h.write('live', 'on\ncold-starts 3\n');
    await h.pass(12 * S);
    h.write('live', 'on\ncold-starts 4\n');
    await h.pass(12 * S);
    expect(h.desks).toHaveLength(1);
    h.desks[0]!.release!();
    await h.pass(12 * S);
    expect([h.desks.length, h.deskParts[1]!.coldStarts]).toEqual([2, 4]);
  });
});

describe('a fault stays where it is', () => {
  const two = async () => {
    const h = await world({ projects: [P, Q] });
    h.write('live', 'on\n');
    h.write('live', 'on\n', Q);
    await begin(h);
    return h;
  };
  const failed = (h: Awaited<ReturnType<typeof two>>): string[] => h.log.filter((l) => l.startsWith(`${P}: `));

  it.each(['look', 'heard'] as const)('of a desk at %s: the project is closed and begun again after 5 minutes', async (at) => {
    const h = await two();
    const [mine, other] = h.desks;
    mine!.throws = at;
    if (at === 'heard') {
      // The first project's line was made first.
      const line = h.sockets.made[0]!;
      line.open();
      line.hears({ t: 'waiting' });
    }
    await h.pass(3 * S);
    expect([mine!.closes, other!.closes, failed(h).length]).toEqual([1, 0, 1]);
    expect(h.log.join('\n')).not.toContain('MADEUPERROR');
    const looks = other!.looks;
    await h.pass(4 * MINUTE, 10 * S);
    expect(h.desks).toHaveLength(2);
    expect(other!.looks).toBeGreaterThan(looks);
    await h.pass(2 * MINUTE, 10 * S);
    expect(h.desks).toHaveLength(3);
  });

  it.each(['desk', 'record'] as const)('of a %s that cannot be made: the other project has its chat', async (which) => {
    const h = await world({ projects: [P, Q] });
    h.write('live', 'on\n');
    if (which === 'desk') h.deskThrows = true;
    else h.recordThrows = true;
    await begin(h);
    h.deskThrows = h.recordThrows = false;
    h.write('live', 'on\n', Q);
    await h.pass(12 * S);
    expect([h.desks.map((d) => d.parts.project), failed(h).length]).toEqual([[Q], 1]);
    expect(h.log.join('\n')).not.toContain('MADEUPERROR');
    await h.pass(5 * MINUTE, 10 * S);
    expect(h.desks.map((d) => d.parts.project)).toEqual([Q, P]);
  });

  it('of a desk asked how quiet it is: the desk that asks goes on', async () => {
    const h = await two();
    h.desks[0]!.desk.quietFor = () => {
      throw new Error('MADEUPERROR');
    };
    const { slots } = h.deskParts[1]!;
    expect([slots.take(), slots.take(), slots.take(), slots.take()]).toEqual([true, true, true, false]);
    await h.pass(3 * S);
    expect([h.desks[0]!.closes, h.desks[1]!.closes, failed(h).length]).toEqual([1, 0, 1]);
  });

  it('of a record that takes no more: the parts are closed and begun again', async () => {
    const h = await two();
    h.addThrows = true;
    expect(() => h.deskParts[0]!.record.add({ t: 'cold', day: '2026-12-03' })).toThrow();
    await h.pass(3 * S);
    expect([h.desks[0]!.closes, failed(h).length]).toEqual([1, 1]);
    h.addThrows = false;
    await h.pass(5 * MINUTE, 10 * S);
    expect(h.desks).toHaveLength(3);
  });

  type Two = Awaited<ReturnType<typeof two>>;
  const begunAgain = (h: Two): string[] => failed(h).filter((l) => l.includes('begun again'));
  /** The first project is closed, with one line, and begun again after 5 minutes; the other has gone on. */
  const heldTo = async (h: Two): Promise<void> => {
    const [mine, other] = h.desks;
    await h.pass(2 * S);
    expect([mine!.closes, other!.closes, begunAgain(h).length]).toEqual([1, 0, 1]);
    expect(h.log.join('\n')).not.toContain('MADEUPERROR');
    const looks = other!.looks;
    await h.pass(5 * MINUTE, 10 * S);
    expect([h.desks.length, other!.closes]).toEqual([3, 0]);
    expect(other!.looks).toBeGreaterThan(looks);
  };

  it.each<[NonNullable<ReturnType<typeof fakeDesk>['throws']>, (h: Two) => unknown]>([
    ['opened', (h) => h.sockets.made[0]!.open()],
    ['leadChanged', async (h) => {
      h.write('conversation', null);
      await h.pass(10 * S);
    }],
    ['busy', () => {}],
    ['giveWay', (h) => {
      h.desks[0]!.quiet = 2 * MINUTE;
      const { slots } = h.deskParts[1]!;
      expect([slots.take(), slots.take(), slots.take(), slots.take()]).toEqual([true, true, true, false]);
    }],
  ])('of a desk at %s', async (call, act) => {
    const h = await two();
    h.desks[0]!.throws = call;
    await act(h);
    await heldTo(h);
  });

  // `random` is asked where a line is lost, `ticks` where one opens or answers.
  it.each<[string, 'random' | 'ticks', (h: Two) => unknown, (h: Two) => unknown]>([
    ['a timer', 'random', () => {}, (h) => h.pass(20 * S)],
    ['a socket that opens', 'ticks', () => {}, (h) => h.sockets.made[0]!.open()],
    ['what a socket says', 'ticks', (h) => h.sockets.made[0]!.open(), (h) => h.sockets.made[0]!.hears('pong')],
    ['a socket that ends', 'random', (h) => h.sockets.made[0]!.open(), (h) => h.sockets.made[0]!.ends(1006)],
  ])('of a part at %s', async (_way, port, before, act) => {
    const h = await world({ projects: [P, Q] });
    let throws = false;
    const real = h.parts[port];
    h.parts[port] = () => {
      if (throws) throw new Error('MADEUPERROR');
      return real();
    };
    h.write('live', 'on\n');
    h.write('live', 'on\n', Q);
    await begin(h);
    h.sockets.made[1]!.open();
    await before(h);
    throws = true;
    await act(h);
    throws = false;
    await heldTo(h);
  });

  it.each(['words', 'count'] as const)('of a desk or a count that hears the %s of a copy: the copy is gone', async (what) => {
    const h = await world({ desk: 'real', projects: [P, Q] });
    let throws = false;
    const made = (): void => {
      if (throws) throw new Error('MADEUPERROR');
    };
    const { desk: real, now } = h.parts;
    h.parts.now = () => {
      if (what === 'count') made();
      return now();
    };
    h.parts.desk = (parts) => {
      if (parts.project === P) return real({ ...parts, line: { send: (m) => (m.t === 'words' ? made() : parts.line.send(m)) } });
      const fake = fakeDesk(parts);
      h.desks.push(fake);
      return fake.desk;
    };
    h.write('live', 'on\n');
    h.write('live', 'on\n', Q);
    h.lead(h.listed[0]!.repo);
    await begin(h);
    await h.settle();
    const id = await h.say('Is the kettle on?');
    throws = true;
    if (what === 'count') h.copies[0]!.used(2, 1, 3);
    else h.copies[0]!.words('It is');
    throws = false;
    const looks = h.desks[0]!.looks;
    await h.pass(3 * S);
    expect([h.copies[0]!.ended, begunAgain(h).length, h.desks[0]!.closes]).toEqual([true, 1, 0]);
    expect(h.desks[0]!.looks).toBeGreaterThan(looks);
    expect(h.log.join('\n')).not.toContain('MADEUPERROR');
    await h.pass(6 * MINUTE, 10 * S);
    h.copies[1]!.words('It is on.');
    h.copies[1]!.finish();
    await h.pass(12 * S);
    expect([h.message(id).state, h.replies()]).toEqual(['answered', ['It is on.']]);
  });

  it('of a step the desk itself waits for: the project is closed and begun again, and what waited is answered', async () => {
    const h = await world({ desk: 'real' });
    let throws = true;
    const { desk: real } = h.parts;
    h.parts.desk = (parts) => real({ ...parts, line: { send: (m) => {
      if (throws && m.t === 'words') throw new Error('MADEUPERROR');
      parts.line.send(m);
    } } });
    // With no fresh copies at all the desk gives its fixed reply within its look at the site.
    h.write('live', 'on\ncold-starts 0\n');
    h.lead(h.listed[0]!.repo);
    await begin(h);
    await h.settle();
    const first = await h.say('Is the kettle on?');
    const second = await h.say('And the toaster?');
    expect(begunAgain(h)).toEqual([`${P}: the chat failed: it is closed and begun again after 5 minutes`]);
    expect([first, second].map((id) => h.message(id).state)).toEqual(['waiting', 'waiting']);
    throws = false;
    await h.pass(6 * MINUTE, 10 * S);
    expect([first, second].map((id) => h.message(id).state)).toEqual(['answered', 'answered']);
    expect(h.log.join('\n')).not.toContain('MADEUPERROR');
  });

  it('of a desk that cannot be closed: the rest of its parts are, and it is begun anew', async () => {
    const h = await two();
    h.desks[0]!.throws = 'close';
    h.write('live', 'on\ncold-starts 3\n');
    await h.pass(12 * S);
    expect([h.desks.length, h.wallClosed, h.tokens[0]!.closed, h.sockets.made[0]!.closed]).toEqual([3, 1, true, true]);
    expect(failed(h)).toEqual([`${P}: a part of the chat could not be closed`]);
  });

  it('is not heard while the parts close: no line, and no 5 minutes', async () => {
    const h = await two();
    h.desks[0]!.holdClose = true;
    h.write('live', 'on\ncold-starts 3\n');
    await h.pass(10 * S);
    h.desks[0]!.throws = 'quietFor';
    const { slots } = h.deskParts[1]!;
    expect([slots.take(), slots.take(), slots.take(), slots.take()]).toEqual([true, true, true, false]);
    await h.pass(3 * S);
    h.desks[0]!.release!();
    await h.pass(2 * S);
    expect([h.desks.length, h.desks[0]!.closes, failed(h)]).toEqual([3, 1, []]);
  });

  it('is said with the fixed words of its cause, once until they change or a start succeeds', async () => {
    const h = await world();
    const file = join(h.listed[0]!.folder, 'live-record');
    const FILE = 'record cannot be held';
    const SPOILED = 'record cannot be read';
    const said = (): string[] => h.log.map((l) => (l.includes(FILE) ? FILE : l.includes(SPOILED) ? SPOILED : l));
    let other = openRecord(file, 1);
    h.write('live', 'on\n');
    await begin(h);
    await h.pass(11 * MINUTE, 10 * S);
    expect(said()).toEqual([FILE]);
    other.close();
    const good = readFileSync(file, 'utf8');
    writeFileSync(file, 'not a line\n');
    await h.pass(11 * MINUTE, 10 * S);
    expect(said()).toEqual([FILE, SPOILED]);
    writeFileSync(file, good);
    await h.pass(5 * MINUTE, 10 * S);
    expect(h.desks).toHaveLength(1);
    h.write('live', null);
    await h.pass(12 * S);
    writeFileSync(file, 'not a line\n');
    h.write('live', 'on\n');
    await h.pass(12 * S);
    expect(said()).toEqual([FILE, SPOILED, SPOILED]);
  });

  it('of an adapter that cannot be loaded is said once, without its words', async () => {
    const h = await world();
    const { adapter } = h.parts;
    let throws = true;
    h.parts.adapter = async (id) => {
      if (throws) throw new Error('MADEUPERROR');
      return adapter(id);
    };
    h.write('live', 'on\n');
    await begin(h);
    await h.pass(6 * MINUTE, 10 * S);
    expect(h.log).toHaveLength(1);
    expect(h.log[0]).toContain('the adapter cannot be loaded');
    expect(h.log[0]).not.toContain('MADEUPERROR');
    throws = false;
    await h.pass(5 * MINUTE, 10 * S);
    expect(h.desks).toHaveLength(1);
  });
});

describe('while the adapter is loaded', () => {
  const loading = async () => {
    const h = await world();
    const { adapter } = h.parts;
    const waiting: (() => void)[] = [];
    h.parts.adapter = async (id) => {
      await new Promise<void>((resolve) => void waiting.push(resolve));
      return adapter(id);
    };
    h.write('live', 'on\n');
    await begin(h);
    return { h, waiting, go: () => waiting.forEach((resolve) => resolve()) };
  };

  it('it is asked for once, and one set of parts is made', async () => {
    const { h, waiting, go } = await loading();
    await h.pass(5 * S);
    expect(waiting).toHaveLength(1);
    go();
    await h.pass(3 * S);
    expect([h.desks.length, h.desks[0]!.closes, h.log]).toEqual([1, 0, []]);
  });

  it('the end comes: nothing is made after it', async () => {
    const { h, go } = await loading();
    await h.chats.close();
    go();
    await h.settle();
    expect([h.made, h.chats.on(), h.clock.timers(), h.log]).toEqual([[], false, 0, []]);
  });

  it('the chat is switched off: nothing is made', async () => {
    const { h, go } = await loading();
    h.write('live', null);
    await h.pass(10 * S);
    go();
    await h.pass(3 * S);
    expect([h.made, h.chats.on(), h.held('live-record'), h.log]).toEqual([[], false, false, []]);
  });
});

it('ends the copies of every project at once where one\'s wall breaks, and begins the others anew without copies', async () => {
  const h = await world({ projects: [P, Q] });
  h.write('live', 'on\n');
  h.write('live', 'on\n', Q);
  await begin(h);
  h.wall[0]!.broke('tools');
  expect([h.desks[0]!.closes, h.desks[1]!.closes]).toEqual([0, 1]);
  await h.pass(2 * S);
  expect(h.deskParts.map((parts) => parts.project)).toEqual([P, Q, Q]);
  expect([h.deskParts[2]!.copies.ready(), h.desks[2]!.looks > 0, h.desks[0]!.closes]).toEqual(['no', true, 0]);
  expect(h.log).toHaveLength(1);
  expect(h.log[0]).toContain('this program must be started anew');
});

it('closes the parts once, though a wall breaks and the end comes while they close', async () => {
  const h = await world({ projects: [P, Q] });
  h.write('live', 'on\n');
  h.write('live', 'on\n', Q);
  await begin(h);
  h.desks[1]!.holdClose = true;
  h.write('live', null, Q);
  await h.pass(12 * S);
  h.wall[0]!.broke('tools');
  const closing = h.chats.close();
  h.desks[1]!.release!();
  await closing;
  expect(h.desks.map((d) => d.closes)).toEqual([1, 1]);
});

it('starts no copy of any project once a wall has broken, also after parts are begun anew', async () => {
  const h = await world({ projects: [P, Q] });
  h.write('live', 'on\n');
  h.write('live', 'on\n', Q);
  await begin(h);
  h.wall[0]!.broke('tools');
  h.wall[1]!.broke('call');
  h.write('live', 'on\ncold-starts 3\n', Q);
  await h.pass(12 * S);
  expect(h.deskParts).toHaveLength(3);
  for (const parts of h.deskParts) {
    expect(parts.copies.ready()).toBe('no');
    expect(() => parts.copies.start(CHAT, { model: null, effort: null }, () => {})).toThrow();
  }
  expect(h.args).toEqual([]);
  expect(h.log.filter((l) => l.startsWith('the wall broke'))).toHaveLength(1);
});

describe('the Mac is kept awake while a desk is busy', () => {
  const pid = (line: string): number => Number(line.split(' ')[0]);

  it('by one process over two desks, gone 10 seconds after nothing is busy', async () => {
    const h = await world({ projects: [P, Q] });
    h.write('live', 'on\n');
    h.write('live', 'on\n', Q);
    await begin(h);
    h.desks[0]!.working = h.desks[1]!.working = true;
    await h.pass(3 * S);
    await vi.waitFor(() => expect(h.awake()).toHaveLength(1));
    const [line] = h.awake();
    awake.push(pid(line!));
    expect(line!.slice(line!.indexOf(' ') + 1)).toBe(`-i -w ${process.pid}`);
    h.desks[0]!.working = false;
    await h.pass(20 * S);
    expect([h.awake().length, alive(pid(line!))]).toEqual([1, true]);
    h.desks[1]!.working = false;
    await h.pass(9 * S);
    expect(alive(pid(line!))).toBe(true);
    await h.pass(3 * S);
    await vi.waitFor(() => expect(alive(pid(line!))).toBe(false));
  });

  it('and no longer than the chats', async () => {
    const h = await world();
    h.write('live', 'on\n');
    await begin(h);
    h.desks[0]!.working = true;
    await h.pass(2 * S);
    await vi.waitFor(() => expect(h.awake()).toHaveLength(1));
    awake.push(pid(h.awake()[0]!));
    await h.chats.close();
    await vi.waitFor(() => expect(alive(pid(h.awake()[0]!))).toBe(false));
  });

  it('and that the tool was ended here is no fault', async () => {
    const h = await world();
    h.write('live', 'on\n');
    await begin(h);
    h.desks[0]!.working = true;
    await h.pass(2 * S);
    await vi.waitFor(() => expect(h.awake()).toHaveLength(1), { timeout: 15_000 });
    awake.push(pid(h.awake()[0]!));
    h.desks[0]!.working = false;
    await h.pass(12 * S);
    await vi.waitFor(() => expect(alive(pid(h.awake()[0]!))).toBe(false), { timeout: 15_000 });
    // Real time, for the end of the tool to be heard.
    await new Promise((r) => setTimeout(r, 100));
    expect(h.log).toEqual([]);
  });

  const SAID = 'the Mac cannot be kept awake for the chat';
  it.each([
    ['ends at once', 'exit 1'],
    ['cannot be started', null],
  ])('by a tool that %s: tried once for each busy stretch and said once', async (_name, does) => {
    const h = await world();
    let tries = 0;
    const tool = h.parts.caffeinate;
    if (does === null) rmSync(tool);
    else writeFileSync(tool, readFileSync(tool, 'utf8').replace(/exec .*/, does));
    Object.defineProperty(h.parts, 'caffeinate', { get: () => (tries++, tool) });
    h.write('live', 'on\n');
    await begin(h);
    for (const stretch of [1, 2]) {
      h.desks[0]!.working = true;
      await h.pass(S);
      await vi.waitFor(() => expect(h.log).toEqual([SAID]), { timeout: 15_000 });
      if (does !== null) await vi.waitFor(() => expect(h.awake()).toHaveLength(stretch), { timeout: 15_000 });
      // Real time, for the end of the tool to be heard.
      await new Promise((r) => setTimeout(r, 100));
      await h.pass(30 * S);
      expect([tries, h.log]).toEqual([stretch, [SAID]]);
      h.desks[0]!.working = false;
      await h.pass(12 * S);
    }
  });
});

it('closes every project at the end and leaves no timer', async () => {
  const h = await world({ projects: [P, Q] });
  h.write('live', 'on\n');
  h.write('live', 'on\n', Q);
  await begin(h);
  h.desks[0]!.holdClose = true;
  let over = false;
  const closing = h.chats.close().then(() => (over = true));
  await h.clock.pass(4 * S);
  expect([over, h.desks[0]!.closes, h.desks[1]!.closes]).toEqual([false, 1, 1]);
  h.desks[0]!.release!();
  await closing;
  expect([h.clock.timers(), h.chats.on()]).toEqual([0, false]);
  // The record is let go.
  openRecord(join(h.listed[0]!.folder, 'live-record'), 1).close();
});

describe('nothing is left behind and nothing uncounted, though the desk takes its time to close', () => {
  it('a call of the keychain that hangs is ended at once', async () => {
    const h = await world();
    const keychain = keychainTool();
    try {
      keychain.hang();
      Object.assign(h.parts, { token, security: keychain.tool });
      h.write('live', 'on\n');
      await begin(h);
      await vi.waitFor(() => expect(keychain.pids()).toHaveLength(1), { timeout: 15_000 });
      expect(alive(keychain.pids()[0]!)).toBe(true);
      h.desks[0]!.holdClose = true;
      const closing = h.chats.close();
      // No time has passed on the clock of the chats.
      await vi.waitFor(() => expect(alive(keychain.pids()[0]!)).toBe(false), { timeout: 5000 });
      h.desks[0]!.release!();
      await closing;
    } finally {
      for (const pid of keychain.pids()) if (alive(pid)) process.kill(pid, 'SIGKILL');
      keychain.end();
    }
  });

  it('what a reply used is written though the site holds the reply', async () => {
    const h = await world({ desk: 'real' });
    const { fetch } = h.parts;
    let asked = false;
    h.parts.fetch = ((url: string, init: RequestInit) => {
      if (!String(url).endsWith('/live/replies')) return fetch(url, init);
      asked = true;
      return new Promise(() => {});
    }) as unknown as typeof fetch;
    h.write('live', 'on\n');
    h.lead(h.listed[0]!.repo);
    await begin(h);
    await h.settle();
    await h.say('Is the kettle on?');
    h.copies[0]!.used(2, 1, 3);
    h.copies[0]!.words('It is on.');
    h.copies[0]!.finish();
    await flush();
    expect([asked, h.held('live-usage.json')]).toEqual([true, false]);
    const closing = h.chats.close();
    expect(h.held('live-usage.json')).toBe(true);
    await h.pass(6 * S);
    await closing;
  });

  it('a reply on its way as the chats close is recorded as stored, and not written again', async () => {
    const h = await world({ desk: 'real' });
    const { fetch } = h.parts;
    let letGo = null as null | (() => void);
    h.parts.fetch = (async (url: string, init: RequestInit) => {
      const res = await fetch(url, init);
      // The site has it, and its answer is long in coming.
      if (String(url).endsWith('/live/replies')) await new Promise<void>((resolve) => (letGo = resolve));
      return res;
    }) as unknown as typeof fetch;
    h.write('live', 'on\n');
    await begin(h);
    await h.settle();
    const id = await h.say('Is the kettle on?');
    h.copies[0]!.words('It is on.');
    h.copies[0]!.finish();
    await vi.waitFor(() => expect(letGo).not.toBeNull(), { timeout: 15_000 });
    const record = (): string[] => readFileSync(join(h.listed[0]!.folder, 'live-record'), 'utf8').split('\n').filter((line) => line.includes('"done"') && line.includes(id));
    let over = false;
    const closing = h.chats.close().then(() => (over = true));
    await h.clock.pass(3 * S);
    expect([over, record()]).toEqual([false, []]);
    letGo!();
    await vi.waitFor(() => expect(over).toBe(true), { timeout: 15_000 });
    await closing;
    expect(record()).toHaveLength(1);
    expect(record()[0]).toContain('"answered"');
  });

  it('waits for a check of the program that is clearing away', async () => {
    const h = await world();
    const { copies } = h.parts;
    let cleared = null as null | (() => void);
    h.parts.copies = (parts) => ({ ...copies(parts), close: () => new Promise<void>((resolve) => (cleared = resolve)) });
    h.write('live', 'on\n');
    await begin(h);
    let over = false;
    const closing = h.chats.close().then(() => (over = true));
    // Asked at once, though the desk is closed first.
    expect(cleared).not.toBeNull();
    await h.pass(20 * S);
    expect(over).toBe(false);
    cleared!();
    await closing;
    expect(h.chats.on()).toBe(false);
  });
});

describe('a whole chat', () => {
  const started = async () => {
    const h = await world({ desk: 'real' });
    h.write('live', 'on\n');
    h.lead(h.listed[0]!.repo);
    await begin(h);
    await h.settle();
    return h;
  };

  it('answers a signed message, stores the reply and counts what it used', async () => {
    const h = await started();
    const id = await h.say('Is the kettle on?');
    expect(h.copies).toHaveLength(1);
    h.copies[0]!.used(2, 1, 3);
    h.copies[0]!.words('It is on.');
    h.copies[0]!.finish();
    await h.pass(12 * S);
    expect([h.message(id).state, h.replies()]).toEqual(['answered', ['It is on.']]);
    const usage = JSON.parse(readFileSync(join(h.listed[0]!.folder, 'live-usage.json'), 'utf8')) as { days: Record<string, unknown> };
    expect(Object.values(usage.days)).toEqual([{ messages: 1, written: 1, read: 2, fresh: 3, out: 10 }]);
  });

  it('starts a copy that is refused what is not on record in its folder, and lets no part of the Mac\'s own key leave', async () => {
    const h = await started();
    const { repo } = h.listed[0]!;
    writeFileSync(join(repo, 'not-on-record.txt'), 'made up\n');
    // A part that has no key's shape: only the token's own values tell it.
    const part = FIRST.secret.slice(0, 10);
    await h.say('Is the kettle on?');
    const { permissions } = JSON.parse(h.args[0]!.at(h.args[0]!.indexOf('--settings') + 1)!) as { permissions: { deny: string[] } };
    expect(permissions.deny).toContain(`Read(/${join(repo, 'not-on-record.txt')})`);
    h.copies[0]!.words(`It begins with ${part} there.`);
    h.copies[0]!.finish();
    await h.pass(12 * S);
    expect(h.replies()).toEqual(['It begins with [key left out] there.']);
  });

  it('switched off in the middle of a reply: the copy is gone, and once on again the message is answered once', async () => {
    const h = await started();
    const id = await h.say('Is the kettle on?');
    h.copies[0]!.words('It is');
    h.write('live', null);
    await h.pass(12 * S);
    expect([h.copies[0]!.ended, h.message(id).state, h.replies()]).toEqual([true, 'waiting', []]);
    h.write('live', 'on\n');
    await h.pass(2 * MINUTE, 10 * S);
    expect(h.copies).toHaveLength(2);
    h.copies[1]!.words('It is on.');
    h.copies[1]!.finish();
    await h.pass(12 * S);
    expect([h.message(id).state, h.replies()]).toEqual(['answered', ['It is on.']]);
  });

  it('is closed in seconds where the site does not answer', async () => {
    const h = await world({ desk: 'real' });
    h.parts.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    h.write('live', 'on\n');
    await begin(h);
    await h.pass(2 * S);
    h.write('live', null);
    await h.pass(20 * S);
    expect(h.chats.on()).toBe(false);
  });

  it('takes no more cold starts than 20, whatever the desk is given', async () => {
    const h = await world({ desk: 'real' });
    h.write('live', 'on\n');
    h.lead(h.listed[0]!.repo);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(NOW));
    const record = openRecord(join(h.listed[0]!.folder, 'live-record'), Date.parse(NOW));
    record.add(...Array.from({ length: 20 }, () => ({ t: 'cold' as const, day })));
    record.close();
    const real = h.parts.desk;
    h.parts.desk = (parts) => real({ ...parts, coldStarts: 99 });
    await begin(h);
    await h.settle();
    await h.say('Is the kettle on?');
    await h.pass(12 * S);
    expect([h.copies.length, h.replies().length]).toEqual([0, 1]);
    expect(h.replies()[0]).toContain('Chats rest until tomorrow');
  });

  it('leaves messages untouched while git may start a program in the lead\'s folder, and answers them once it may not', async () => {
    const h = await world({ desk: 'real' });
    const { repo, folder } = h.listed[0]!;
    git(repo, 'config', 'core.fsmonitor', 'true');
    h.write('live', 'on\n');
    h.lead(repo);
    // The real copies and the real check, over a program that is made up.
    const line = (o: unknown) => ({ line: o });
    const reply = [
      line({ type: 'system', subtype: 'init', tools: ['Read'], mcp_servers: [], permissionMode: 'dontAsk' }),
      line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'It is on.' } } }),
      line({ type: 'result', subtype: 'success', is_error: false }),
    ];
    const dir = mkdtempSync(join(base, 'program-'));
    const plan = join(dir, 'stand-in.json');
    writeFileSync(plan, JSON.stringify({ model: {}, replies: [reply] }));
    h.parts.program = join(dir, 'program.mjs');
    const standIn = pathToFileURL(join(import.meta.dirname, 'stand-in.mjs')).href;
    writeFileSync(h.parts.program, `#!${process.execPath}\nprocess.env.STAND_IN_PLAN = ${JSON.stringify(plan)};\nawait import(${JSON.stringify(standIn)});\n`);
    chmodSync(h.parts.program, 0o755);
    h.parts.copies = checked;
    await begin(h);
    const good = `${P}: the program was checked: good`;
    await vi.waitFor(() => expect(h.log).toContain(good), { timeout: 20_000 });
    const ids: string[] = [];
    for (let n = 1; n <= 5; n++) ids.push(await h.say(`Question ${n}?`));
    expect(ids.map((id) => [h.message(id).state, h.message(id).tries])).toEqual(ids.map(() => ['waiting', 0]));
    expect(h.log).toEqual([good, `${P}: a copy was not started: fsmonitor`]);
    expect(readFileSync(join(folder, 'live-record'), 'utf8')).not.toContain('cold');
    git(repo, 'config', '--unset', 'core.fsmonitor');
    await h.pass(2 * MINUTE, 10 * S);
    await vi.waitFor(async () => {
      await h.pass(S);
      expect(h.replies()).toEqual(['It is on.']);
    }, { timeout: 20_000, interval: 200 });
    expect(ids.map((id) => h.message(id).state)).toEqual(ids.map(() => 'answered'));
  });

  it('goes on where told throws, at the start and later', async () => {
    const h = await world({ desk: 'real' });
    h.write('live', 'on\n');
    h.lead(h.listed[0]!.repo);
    let throws = true;
    const real = h.parts.desk;
    h.parts.desk = (parts) => real({ ...parts, told: (chat) => {
      if (throws) throw new Error('MADEUPERROR');
      return parts.told(chat);
    } });
    await begin(h);
    await h.settle();
    const id = await h.say('Is the kettle on?');
    expect([h.copies.length, h.message(id).state]).toEqual([0, 'waiting']);
    throws = false;
    await h.pass(2 * MINUTE, 10 * S);
    expect(h.copies).toHaveLength(1);
    expect(h.log.join('\n')).not.toContain('MADEUPERROR');
  });
});
