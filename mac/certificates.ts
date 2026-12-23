// Whether the certificate of a session holds by what a project's adapter hands over from its `main`.
import { certificateFault, certificateOf } from '../format/certificate.js';
import type { Certificate } from '../format/certificate.js';
import { nodeSha256, nodeVerifyDer, nodeVerifyRaw } from './node-crypto.ts';

/**
 * What a project's `main` says about certificates. An adapter gives null instead when it holds no key.
 * Everything is read before `certificates` returns; `another` answers `true` or `false` at once and reads nothing.
 */
export interface CertificateRecords {
  where: { project: string; hostname: string; keys: unknown[]; timeZone: string };
  /** Whether `main` holds another certificate under this one's id, by the line this project's records use. */
  another(certificate: Certificate): boolean;
}

const CRYPTO = { sha256: nodeSha256, verifyDer: nodeVerifyDer, verifyRaw: nodeVerifyRaw };

/**
 * True only when there are records, `value` is a certificate, `main` holds no other under its id and
 * the shared check finds no fault. Never rejects.
 * True also for a certificate made with the check switched off (`mode` is `off`), and for one whose time
 * is over: both are the caller's to refuse.
 */
export async function certificateHolds(records: CertificateRecords | null, value: unknown): Promise<boolean> {
  try {
    if (records === null) return false;
    // The copy alone is asked about and checked, so a later change of `value` changes nothing.
    const certificate = certificateOf(value);
    if (certificate === null) return false;
    // `another` gets a copy of its own, so nothing it does to its argument reaches the check.
    if (records.another({ ...certificate }) !== false) return false;
    return (await certificateFault(certificate, records.where, CRYPTO)) === null;
  } catch {
    return false;
  }
}
