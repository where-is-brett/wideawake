import { ID_RE } from '../../format/display.ts';
import { DEFAULT_DAY_TIME_ZONE, base64urlDecode, checkTimeZone, fingerprint, parseAnswerKey } from '../../format/contract.js';
import type { AnswerKey, Sha256 } from '../../format/contract.js';
import { LEAD_AUTHOR, STAND_IN_AUTHOR } from './store.ts';
export { notSetUp, withHeaders } from './headers.ts';

export interface Reader {
  label: string;
  address: string;
  owner: boolean;
}
export interface Core {
  teamDomain: string;
  audSite: string;
  readers: Reader[];
}
export interface Mac {
  audMac: string;
  keyId: string;
}
export interface Settings {
  core: Core | null;
  mac: Mac | null;
  project: string | null;
  chat: boolean;
  siteHost: string | null;
  registration: boolean;
  answers: { key: AnswerKey } | null;
  checkOff: boolean;
  /** HEAVY is `on`. The heavy routes also need answering on; see routes.ts. */
  heavy: boolean;
  /** The zone whose midnight ends the site's day: DAY_TIME_ZONE, UTC when it is absent, null when it is there and is not a time zone. */
  dayTimeZone: string | null;
  /** PLAN is exactly `on`; present only then. */
  plan?: true;
  /** LIVE is exactly `on`, with chat and answering on and no reader labelled `stand-in`; present only then, and only from `readSettingsChecked`. */
  live?: true;
  /** SEND_NOW is exactly `on`, with answering on; present only then, and only from `readSettingsChecked`. */
  sendNow?: true;
}

/** What a route that needs the day answers (500) when DAY_TIME_ZONE is there and is not a time zone. */
export const DAY_ZONE_REFUSED = "the site's DAY_TIME_ZONE is not a time zone";
export const dayZoneRefused = (): Response => new Response(DAY_ZONE_REFUSED, { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

const TEAM_DOMAIN = /^[a-z0-9][a-z0-9-]{0,62}\.cloudflareaccess\.com$/;
const AUD = /^[0-9a-f]{64}$/;
const KEY_ID = /^[0-9a-f]{32}\.access$/;
const LABEL = /^[a-z][a-z0-9-]{0,23}$/;
const ADDRESS = /^[^\s@;=]+@[^\s@;=]+\.[^\s@;=]+$/;

function shaped(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

export function parseReaders(raw: unknown): Reader[] | null {
  if (typeof raw !== 'string') return null;
  const readers: Reader[] = [];
  const labels = new Set<string>();
  const addresses = new Set<string>();
  for (const part of raw.split(';')) {
    if (part.trim() === '') continue;
    const halves = part.split('=');
    if (halves.length !== 2) return null;
    const label = halves[0]!.trim();
    const address = halves[1]!.trim().toLowerCase();
    if (!LABEL.test(label) || label === LEAD_AUTHOR || !ADDRESS.test(address)) return null;
    if (labels.has(label) || addresses.has(address)) return null;
    labels.add(label);
    addresses.add(address);
    readers.push({ label, address, owner: label === 'owner' });
  }
  if (readers.filter((r) => r.owner).length !== 1) return null;
  return readers;
}

export const HOST_RE =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

interface Read {
  settings: Settings;
  wantAnswers: boolean;
  wantCheckOff: boolean;
  wantLive: boolean;
  wantSendNow: boolean;
  rawKey: unknown;
}

function readAll(env: Record<string, unknown>): Read {
  const teamDomain = shaped(env.ACCESS_TEAM_DOMAIN, TEAM_DOMAIN);
  const audSite = shaped(env.ACCESS_AUD_SITE, AUD);
  const readers = parseReaders(env.READERS);
  const core: Core | null =
    teamDomain !== null && audSite !== null && readers !== null
      ? { teamDomain, audSite, readers }
      : null;

  const audMac = shaped(env.ACCESS_AUD_MAC, AUD);
  const keyId = shaped(env.MAC_KEY_ID, KEY_ID);
  const project = shaped(env.PROJECT, ID_RE);
  const macRoutes = env.MAC_ROUTES;
  const mac: Mac | null =
    project !== null && macRoutes === 'on' && audMac !== null && keyId !== null ? { audMac, keyId } : null;
  const chat = env.CHAT === 'on';

  const siteHost = shaped(env.SITE_HOST, HOST_RE);
  const answersOn = env.ANSWERS === 'on';
  const registrationOn = env.REGISTRATION === 'on';
  const checkOffOn = env.CHECK_OFF === 'on';
  const rawKey = env.ANSWER_KEY;
  const placed = project !== null && siteHost !== null;
  const registration = registrationOn && !answersOn && placed;
  const wantAnswers = answersOn && !registrationOn && placed;

  return {
    settings: { core, mac, project, chat, siteHost, registration, answers: null, checkOff: false, heavy: env.HEAVY === 'on', dayTimeZone: env.DAY_TIME_ZONE === undefined ? DEFAULT_DAY_TIME_ZONE : checkTimeZone(env.DAY_TIME_ZONE), ...(env.PLAN === 'on' ? { plan: true as const } : {}) },
    wantAnswers,
    wantCheckOff: checkOffOn,
    // Off while a reader is labelled as a copy's replies are stored, so the two never carry one name.
    wantLive: chat && env.LIVE === 'on' && !readers?.some((r) => r.label === STAND_IN_AUTHOR),
    wantSendNow: env.SEND_NOW === 'on',
    rawKey,
  };
}

const OFF: Readonly<Settings> = Object.freeze({
  core: null,
  mac: null,
  project: null,
  chat: false,
  siteHost: null,
  registration: false,
  answers: null,
  checkOff: false,
  heavy: false,
  dayTimeZone: DEFAULT_DAY_TIME_ZONE,
});

export function readSettings(env: Record<string, unknown>): Settings {
  try {
    return readAll(env).settings;
  } catch {
    return { ...OFF };
  }
}

export async function readSettingsChecked(env: Record<string, unknown>, sha256: Sha256): Promise<Settings> {
  let read: Read;
  try {
    read = readAll(env);
  } catch {
    return { ...OFF };
  }
  const settings = read.settings;
  if (!read.wantAnswers) return settings;
  try {
    const k = parseAnswerKey(read.rawKey);
    if (k === null) return settings;
    const bytes = base64urlDecode(k.spki);
    if (bytes === null) return settings;
    const worked = await fingerprint(bytes, sha256);
    if (typeof worked !== 'string' || worked !== k.fingerprint) return settings;
    return {
      ...settings,
      answers: { key: { fingerprint: worked, spki: k.spki, from: k.from, until: null } },
      checkOff: read.wantCheckOff,
      ...(read.wantLive ? { live: true as const } : {}),
      ...(read.wantSendNow ? { sendNow: true as const } : {}),
    };
  } catch {
    return settings;
  }
}
