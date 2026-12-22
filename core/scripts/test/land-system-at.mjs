// The test entry of the landing command for the system form. argv[2] is the day the landing runs
// on, argv[3] is a JSON { root, rootUid, up } naming the installed root, its owner's uid and the
// folders above it, and the rest is the command line. No environment variable can set any of them.
// land-at.mjs, the entry of the user form's tests, is not changed.
import { run } from '../land.mjs';

const { root, rootUid, up } = JSON.parse(process.argv[3]);
const system = Object.freeze({ root, rootUid, up: Object.freeze([...up]) });

process.exitCode = await run(process.argv.slice(4), { today: process.argv[2], system });
