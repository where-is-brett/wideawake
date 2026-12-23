import { getMacAnswers, postAnswer, postHeld, postMacReceipts, postNow, postStop, postWithdraw } from '../answer-routes.ts';
import type { Which } from '../pulse.ts';
import type { RouteSlot } from './types.ts';

// The answer's own body, read from a copy; null when it does not parse.
async function bodyOf(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = await res.clone().json();
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const afterWithdraw = async (res: Response): Promise<Which | null> => {
  if (res.status !== 200) return null;
  const b = await bodyOf(res);
  return b !== null && b.state === 'withdrawn' ? 'page' : null;
};

// A let-go answer is news to the page and to the Mac.
const afterNow = async (res: Response): Promise<Which | null> => {
  if (res.status !== 200) return null;
  const b = await bodyOf(res);
  return b !== null && b.state === 'released' ? 'both' : null;
};

const afterReceipts = async (res: Response): Promise<Which | null> => {
  if (res.status !== 200) return null;
  const b = await bodyOf(res);
  return b !== null && typeof b.marked === 'number' && b.marked > 0 ? 'page' : null;
};

export const slot: RouteSlot = {
  reader: [
    { method: 'POST', path: /^\/api\/answering\/stop$/, setting: 'ANSWERS', handle: postStop, bumps: 'page' },
    { method: 'POST', path: /^\/api\/answers$/, setting: 'ANSWERS', handle: postAnswer, bumps: 'both' },
    { method: 'POST', path: /^\/api\/answers\/held$/, setting: 'ANSWERS', handle: postHeld },
    { method: 'POST', path: /^\/api\/answers\/withdraw$/, setting: 'ANSWERS', handle: postWithdraw, bumps: afterWithdraw },
    { method: 'POST', path: /^\/api\/answers\/now$/, setting: 'ANSWERS', sendNow: true, handle: postNow, bumps: afterNow },
  ],
  mac: [
    { method: 'GET', path: /^\/mac\/answers$/, setting: 'ANSWERS', handle: getMacAnswers },
    { method: 'POST', path: /^\/mac\/answer-receipts$/, setting: 'ANSWERS', handle: postMacReceipts, bumps: afterReceipts },
  ],
};
