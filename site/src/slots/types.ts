import type { AnswerStore, Reverify } from '../answers-store.ts';
import type { HeavyStore } from '../heavy-store.ts';
import type { LiveStore } from '../live-store.ts';
import type { RoomPort } from '../room-port.ts';
import type { Which } from '../pulse.ts';
import type { Settings } from '../settings.ts';
import type { Store } from '../store.ts';

export interface SlotContext {
  settings: Settings;
  store: Store;
  answers: AnswerStore;
  now: () => number;
  newId: () => string;
  keys: Reverify;
}

/** What a route's answer says about the pulse: a counter, bumped on a 201 or 204, or a reader of the answer. */
export type Bumps = Which | ((res: Response) => Promise<Which | null>);

export interface SlotRoute {
  method: 'GET' | 'POST';
  path: RegExp;
  setting: 'ANSWERS' | 'REGISTRATION' | 'CHECK_OFF';
  /** The route also needs `settings.live` and a live store; its `setting` is 'ANSWERS'. */
  live?: true;
  /** The route also needs `settings.sendNow`; its `setting` is 'ANSWERS'. */
  sendNow?: true;
  /**
   * `heavy` is the heavy store while HEAVY and answering are on, else null; only the heavy routes read it.
   * `live` is given to a `live` route alone.
   */
  handle(req: Request, ctx: SlotContext, heavy?: HeavyStore | null, live?: LiveDeps | null): Promise<Response>;
  bumps?: Bumps;
}

export interface LiveDeps {
  store: LiveStore;
  room: RoomPort | null;
}

export interface RouteSlot {
  reader: SlotRoute[];
  mac: SlotRoute[];
}
