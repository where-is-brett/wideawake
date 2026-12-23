import type { Display } from '../../format/display.ts';

/** What a chat or a lead reply may name: live items, decided ones, and the Being-reworked heads. */
export function chatItemsOf(display: Display): Set<string> {
  return new Set([
    ...display.items.map((i) => i.id),
    ...display.decided.map((d) => d.id),
    ...(display.reworked ?? []).filter((r) => r.replacedBy === null).map((r) => r.id),
  ]);
}
