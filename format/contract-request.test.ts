import { OPEN_ROUTES, LOCK_HEADER_RE, REQUEST_SKEW_MS, LOCK_BODY_MAX, LOCK_HEADER, isOpenRoute, requestMessage } from './contract.js';

const ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const SIG = 'A'.repeat(86);

describe('requestMessage', () => {
  it('builds the six-string array', () => {
    expect(requestMessage('S', '1', 'GET', '/api/state', '-')).toBe(JSON.stringify(['request', 'S', '1', 'GET', '/api/state', '-']));
  });

  it('differs from answer, session and switch messages', () => {
    const parsed = JSON.parse(requestMessage('S', '1', 'GET', '/api/state', '-'));
    expect(parsed[0]).toBe('request');
    expect(parsed).toHaveLength(6);
  });
});

describe('the open list', () => {
  it('is exact', () => {
    expect(OPEN_ROUTES).toEqual([
      ['GET', '/api/lock'],
      ['POST', '/api/answering/begin'],
      ['POST', '/api/answering/start'],
      ['POST', '/api/register/challenge'],
      ['POST', '/api/register'],
      ['POST', '/api/answering/switch/begin'],
      ['POST', '/api/answering/switch'],
      ['POST', '/api/answers'],
    ]);
    expect(Object.isFrozen(OPEN_ROUTES)).toBe(true);
  });

  it('matches on the upper-cased method and the exact path', () => {
    expect(isOpenRoute('post', '/api/answers')).toBe(true);
    expect(isOpenRoute('GET', '/api/answers')).toBe(false);
    expect(isOpenRoute('POST', '/api/answers/held')).toBe(false);
    expect(isOpenRoute('GET', '/api/state')).toBe(false);
    expect(isOpenRoute('POST', '/api/answers?x=1')).toBe(false);
  });

  it('has the fixed values', () => {
    expect(REQUEST_SKEW_MS).toBe(300_000);
    expect(LOCK_BODY_MAX).toBe(65_536);
    expect(LOCK_HEADER).toBe('Wideawake-Session');
  });
});

describe('the header regex', () => {
  it('takes a 26-char id, digits and 86 base64url chars', () => {
    expect(LOCK_HEADER_RE.test(`${ID}.1700000000000.${SIG}`)).toBe(true);
  });

  it('refuses a short id, a signed t, a short signature and extra dots', () => {
    expect(LOCK_HEADER_RE.test(`${ID.slice(1)}.1.${SIG}`)).toBe(false);
    expect(LOCK_HEADER_RE.test(`${ID}.-1.${SIG}`)).toBe(false);
    expect(LOCK_HEADER_RE.test(`${ID}.+1.${SIG}`)).toBe(false);
    expect(LOCK_HEADER_RE.test(`${ID}.1.${SIG.slice(1)}`)).toBe(false);
    expect(LOCK_HEADER_RE.test(`${ID}.1.${SIG}.x`)).toBe(false);
    expect(LOCK_HEADER_RE.test(`${ID}.1.2.${SIG}`)).toBe(false);
  });
});
