// The rows of attrs-land.test.mjs about core.autocrlf. A file of its own, so that the long rows run side by
// side.
import { lineEndingRows } from './attrs-land-kit.mjs';

// ---- line endings ----

lineEndingRows((name) => name !== 'eol=crlf');
