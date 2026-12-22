import { giveChallenge, givePendingKey, takeRegistration } from '../registration.ts';
import type { RouteSlot, SlotRoute } from './types.ts';

const reader: SlotRoute[] = [
  { method: 'POST', path: /^\/api\/register\/challenge$/, setting: 'REGISTRATION', handle: giveChallenge },
  { method: 'POST', path: /^\/api\/register$/, setting: 'REGISTRATION', handle: takeRegistration, bumps: 'both' },
];
const mac: SlotRoute[] = [{ method: 'GET', path: /^\/mac\/pending-key$/, setting: 'REGISTRATION', handle: givePendingKey }];

for (const route of reader) Object.freeze(route);
for (const route of mac) Object.freeze(route);
Object.freeze(reader);
Object.freeze(mac);

export const slot: RouteSlot = { reader, mac };
Object.freeze(slot);
