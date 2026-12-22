import type { AnswerStore, Reverify } from '../answers-store.ts';
import type { HeavyStore } from '../heavy-store.ts';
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
  /** `heavy` is the heavy store while HEAVY and answering are on, else null; only the heavy routes read it. */
  handle(req: Request, ctx: SlotContext, heavy?: HeavyStore | null): Promise<Response>;
  bumps?: Bumps;
}

export interface RouteSlot {
  reader: SlotRoute[];
  mac: SlotRoute[];
}
