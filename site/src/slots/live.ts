import {
  getChat, getMacLine, getPhoneLine, getWaiting, postAgain, postCard, postCardState, postRead, postReply, postSay, postStopped, postTicket,
} from '../live-routes.ts';
import type { Which } from '../pulse.ts';
import type { LiveDeps, RouteSlot, SlotContext, SlotRoute } from './types.ts';

/** `read` and `stopped` answer 200 whether or not they changed a message, so their answer is read. */
const whenMoved = async (res: Response): Promise<Which | null> => {
  if (res.status !== 200) return null;
  const b = (await res.clone().json()) as { read?: string[]; stopped?: string[]; marked?: number };
  return (b.read?.length ?? 0) + (b.stopped?.length ?? 0) + (b.marked ?? 0) > 0 ? 'page' : null;
};

type Handler = (req: Request, ctx: SlotContext, live: LiveDeps) => Promise<Response>;

// routes.ts gives a live route its parts or answers 404 itself; without them there is nothing to serve.
const withLive = (handle: Handler): SlotRoute['handle'] => async (req, ctx, _heavy, live) =>
  live ? handle(req, ctx, live) : new Response(null, { status: 404 });

const reader: SlotRoute[] = [
  { method: 'POST', path: /^\/api\/live\/chats\/[^/]+$/, setting: 'ANSWERS', live: true, handle: withLive(postSay), bumps: 'page' },
  { method: 'POST', path: /^\/api\/live\/chats\/[^/]+\/again$/, setting: 'ANSWERS', live: true, handle: withLive(postAgain), bumps: 'page' },
  { method: 'GET', path: /^\/api\/live\/chats\/[^/]+$/, setting: 'ANSWERS', live: true, handle: withLive(getChat) },
  { method: 'POST', path: /^\/api\/live\/cards\/[^/]+$/, setting: 'ANSWERS', live: true, handle: withLive(postCard), bumps: 'page' },
  { method: 'POST', path: /^\/api\/live\/ticket$/, setting: 'ANSWERS', live: true, handle: withLive(postTicket) },
  { method: 'GET', path: /^\/api\/live$/, setting: 'ANSWERS', live: true, handle: withLive(getPhoneLine) },
];
const mac: SlotRoute[] = [
  { method: 'GET', path: /^\/mac\/live\/waiting$/, setting: 'ANSWERS', live: true, handle: withLive(getWaiting) },
  { method: 'POST', path: /^\/mac\/live\/read$/, setting: 'ANSWERS', live: true, handle: withLive(postRead), bumps: whenMoved },
  { method: 'POST', path: /^\/mac\/live\/replies$/, setting: 'ANSWERS', live: true, handle: withLive(postReply), bumps: 'page' },
  { method: 'POST', path: /^\/mac\/live\/stopped$/, setting: 'ANSWERS', live: true, handle: withLive(postStopped), bumps: whenMoved },
  { method: 'POST', path: /^\/mac\/live\/cards$/, setting: 'ANSWERS', live: true, handle: withLive(postCardState), bumps: 'page' },
  { method: 'GET', path: /^\/mac\/live$/, setting: 'ANSWERS', live: true, handle: withLive(getMacLine) },
];

for (const route of reader) Object.freeze(route);
Object.freeze(reader);
for (const route of mac) Object.freeze(route);
Object.freeze(mac);

export const slot: RouteSlot = { reader, mac };
Object.freeze(slot);
