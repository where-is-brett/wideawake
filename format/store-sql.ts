import { COMMIT_RE, ID_RE, MAX_DISPLAY_BYTES, TIME_RE, validateDisplay } from './display.ts';
import type { Display } from './display.ts';
import { sha256Hex } from './hash.ts';
import { screenDisplay } from './screen.ts';
import type { Finding } from './screen.ts';

export const CHUNK_CHARS = 60_000;

const VERSION_RE = /^[0-9a-z-]{8,64}$/;

function checked(value: string, re: RegExp, name: string): string {
  if (typeof value !== 'string' || !re.test(value)) throw new Error(`${name} has the wrong shape`);
  return `'${value}'`;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function displayStatements(input: {
  project: string;
  version: string;
  json: string;
  builtCommit: string;
  builtAt: string;
  receivedAt: string;
}): string[] {
  const project = checked(input.project, ID_RE, 'project');
  const version = checked(input.version, VERSION_RE, 'version');
  const commit = checked(input.builtCommit, COMMIT_RE, 'builtCommit');
  const builtAt = checked(input.builtAt, TIME_RE, 'builtAt');
  const receivedAt = checked(input.receivedAt, TIME_RE, 'receivedAt');

  const encoded = toBase64(new TextEncoder().encode(input.json));
  const out: string[] = [];
  let seq = 0;
  for (let i = 0; i < encoded.length || seq === 0; i += CHUNK_CHARS) {
    const data = encoded.slice(i, i + CHUNK_CHARS);
    out.push(
      `INSERT OR REPLACE INTO display_chunk (project, version, seq, data) VALUES (${project}, ${version}, ${seq}, '${data}')`,
    );
    seq += 1;
  }
  out.push(`DELETE FROM display_chunk WHERE project = ${project} AND version = ${version} AND seq >= ${seq}`);
  out.push(
    `INSERT OR REPLACE INTO display_current (project, version, built_commit, built_at, received_at) VALUES (${project}, ${version}, ${commit}, ${builtAt}, ${receivedAt})`,
  );
  out.push(`DELETE FROM display_chunk WHERE project = ${project} AND version <> ${version}`);
  return out;
}

export function decodeChunks(chunks: string[]): string {
  const binary = atob(chunks.join(''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export type PreparedWrite =
  | { ok: true; display: Display; json: string; sha256: string; statements: string[] }
  | { ok: false; status: 413 | 400 | 422; error: string; findings?: Finding[] };

export async function prepareDisplayWrite(bodyText: string, receivedAt: string): Promise<PreparedWrite> {
  const bytes = new TextEncoder().encode(bodyText);
  if (bytes.length > MAX_DISPLAY_BYTES) return { ok: false, status: 413, error: 'display is too large' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { ok: false, status: 400, error: 'body is not JSON' };
  }
  const checked = validateDisplay(parsed);
  if (!checked.ok) return { ok: false, status: 422, error: checked.error };
  const display = checked.display;
  const findings = screenDisplay(display);
  if (findings.length > 0) return { ok: false, status: 422, error: 'display holds an email address or phone number', findings };
  const json = JSON.stringify(display);
  const sha256 = await sha256Hex(new TextEncoder().encode(json));
  const statements = displayStatements({
    project: display.project.id,
    version: sha256,
    json,
    builtCommit: display.built.commit,
    builtAt: display.built.at,
    receivedAt,
  });
  return { ok: true, display, json, sha256, statements };
}
