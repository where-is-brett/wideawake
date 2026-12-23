// Short codes in the site's comments (W31, A112, R11 and the like) are references to the project's internal requirements.
import { chainIds } from '../../format/display.ts';
import { jwksKeySource } from './access.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from './answers-store.ts';
import { counted } from './counted-d1.ts';
import { heavyStore } from './heavy-store.ts';
import { liveProjects } from './live-kept.ts';
import { liveStore } from './live-store.ts';
import { lookAssets } from './look-assets.ts';
import { newId, webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from './passkey.ts';
import { makeHandler } from './routes.ts';
import { roomOf } from './room-port.ts';
import type { RoomNamespace } from './room-port.ts';
import { readSiteForm } from './projects.ts';
import { d1Store } from './store.ts';
import type { D1Like } from './store.ts';

export interface Env extends Record<string, unknown> {
  DB: D1Like;
  ASSETS: { fetch(req: Request): Promise<Response> };
  /** The rooms of the live lines, where the deploy binds them. */
  ROOM?: RoomNamespace;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const FORGET_AFTER_DAYS = 90;
// A working value the coordinator kept: an issued answer id is forgotten after this many days.
const ISSUED_KEEP_DAYS = 7;

// One key source for the isolate, so its 10-minute cache lasts across requests.
const keys = Object.freeze(jwksKeySource((...args: Parameters<typeof fetch>) => fetch(...args), Date.now));

const cache = newReverifyCache();

export default {
  async fetch(req: Request, env: Env, _ctx: unknown): Promise<Response> {
    // One counted database for the whole request, so every query, bumps included, counts.
    const c = counted(env.DB);
    const rooms = env.ROOM;
    const handler = makeHandler({
      store: d1Store(c.db),
      keys,
      now: Date.now,
      newId: () => crypto.randomUUID(),
      assets: lookAssets(env.ASSETS, env),
      db: c.db,
      heavy: heavyStore(c.db),
      live: liveStore(c.db),
      ...(rooms === undefined ? {} : { rooms: (project: string) => roomOf(rooms, project) }),
      queries: c.used,
      answering: { db: c.db, cache, sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId },
    });
    return handler(req, env);
  },

  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    const now = Date.now();
    const before = new Date(now - FORGET_AFTER_DAYS * DAY_MS).toISOString();
    ctx.waitUntil(
      (async () => {
        const store = d1Store(env.DB);
        const form = await readSiteForm(env, webcryptoSha256);
        // When the site form is off, keep stays empty: nothing is drawn.
        const projects: { id: string; live: boolean }[] = [];
        if (form.form === 'single') {
          if (form.settings.project !== null) projects.push({ id: form.settings.project, live: form.settings.live === true });
        } else if (form.form === 'list') {
          for (const e of form.entries) projects.push({ id: e.id, live: form.views.get(e.id)?.live === true });
        }
        const keep: { project: string; item: string }[] = [];
        // A project that holds a live message keeps its chats whatever the settings say, so a switch left out of one
        // deploy deletes nothing. If that cannot be told, this throws and no chat is forgotten in this run.
        const held = new Set(await liveProjects(env.DB));
        const skip: string[] = [...held];
        for (const { id: project, live } of projects) {
          if (held.has(project)) continue;
          // A live project's chats are kept for good: nothing of it is forgotten.
          if (live) {
            skip.push(project);
            continue;
          }
          try {
            const cur = await store.display(project);
            if (cur) for (const item of chainIds(cur.display)) keep.push({ project, item });
          } catch {
            // A display that cannot be read: nothing of this project is forgotten this run; the other projects go on.
            skip.push(project);
          }
        }
        await store.forgetSettled(before, keep, skip);
      })(),
    );
    ctx.waitUntil(
      (async () => {
        const form = await readSiteForm(env, webcryptoSha256);
        const on = form.form === 'single' ? form.settings.answers !== null : form.form === 'list' && form.entries.some((e) => e.answerKey !== null);
        if (!on) return;
        const c = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
        // No trust: the timer verifies nothing.
        const answers = d1AnswerStore(env.DB, reverifier(env.DB, null, cache, c));
        await answers.forgetIssued(new Date(now - ISSUED_KEEP_DAYS * DAY_MS).toISOString());
        await answers.forgetBegun(new Date(now).toISOString());
      })(),
    );
  },
};
