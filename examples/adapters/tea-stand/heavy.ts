// The example approves nothing heavy: no actions, nothing offered, no pins.
import type { HeavyEntry } from '../../../format/display.ts';
import type { HeavyAction } from '../../../mac/registry.ts';

export const HEAVY_ACTIONS: HeavyAction[] = [];

export const heavyOn = (): boolean => false;

export async function heavy(_input: { repo: string; now: Date }): Promise<{ entries: HeavyEntry[]; leaveOut: Set<string> }> {
  return { entries: [], leaveOut: new Set() };
}

export const heavyGroup = (_action: string, _params: Record<string, string>): string | null => null;

export async function heavyText(_action: string, _params: Record<string, string>, _repo: string): Promise<string[] | null> {
  return null;
}

export async function heavyPins(_repo: string, _from: string): Promise<{ hostname: string; spki: string; project: string } | null> {
  return null;
}
