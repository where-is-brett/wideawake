// `wideawake/testing`: what a project's own tests import. The keys and answers it makes are made up, for tests only,
// never for a real passkey or device. The group from site/src/passkey.ts is the site's own checks and its id maker.
// A name is added or taken away here together with package/surface.test.ts.

export { madeUpKey, rawToDer, signRaw, signUntil } from '../format/test-p256.ts';
export type { MadeUpKey, SignForm } from '../format/test-p256.ts';

export { madeUpAssertion } from '../heavy/test-assertion.ts';

export { newId, webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../site/src/passkey.ts';

export { madeUpAnswers } from './made-up-answers.ts';
export type { MadeUpAnswer, MadeUpAnswersOptions, MadeUpSession } from './made-up-answers.ts';
