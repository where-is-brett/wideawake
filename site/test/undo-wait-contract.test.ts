import { WAIT_SECONDS, certJson, switchJson, waitJson } from '../../format/contract.js';

const ID = '0123456789ABCDEFGHJKMNPQRS';
const FROM = '2026-12-09T10:00:00Z';
const KEY = 'BB' + 'A'.repeat(85);

describe('waitJson', () => {
  it('puts the tag first and the fields in order', () => {
    expect(waitJson({ wait: ID, project: 'p', seconds: 10, from: FROM })).toBe(`["wait","${ID}","p",10,"${FROM}"]`);
  });

  it('throws on any seconds outside 0, 10, 30, 60', () => {
    for (const seconds of [0, 10, 30, 60]) {
      expect(() => waitJson({ wait: ID, project: 'p', seconds: seconds as never, from: FROM })).not.toThrow();
    }
    for (const seconds of [5, '10', -1, 61]) {
      expect(() => waitJson({ wait: ID, project: 'p', seconds: seconds as never, from: FROM })).toThrow();
    }
  });

  it('never equals the switch or certificate text for the same id, project and from', () => {
    for (const seconds of WAIT_SECONDS) {
      const w = waitJson({ wait: ID, project: 'p', seconds, from: FROM });
      expect(w).not.toBe(switchJson({ switch: ID, project: 'p', to: 'on', from: FROM }));
      expect(w).not.toBe(switchJson({ switch: ID, project: 'p', to: 'off', deviceKey: KEY, from: FROM }));
      expect(w).not.toBe(certJson({ session: ID, project: 'p', mode: 'off', publicKey: KEY, from: FROM, until: '-' }));
      expect(w).not.toBe(certJson({ session: ID, project: 'p', mode: 'on', publicKey: KEY, from: FROM, until: FROM }));
      expect(JSON.parse(w)[0]).toBe('wait');
    }
  });
});

describe('WAIT_SECONDS', () => {
  it('is frozen and exactly [0, 10, 30, 60]', () => {
    expect([...WAIT_SECONDS]).toEqual([0, 10, 30, 60]);
    expect(Object.isFrozen(WAIT_SECONDS)).toBe(true);
  });
});
