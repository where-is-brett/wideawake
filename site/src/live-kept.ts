// The projects whose chats the daily timer must never forget: each one that holds a live message, whatever the
// settings say. It reads over every project, so it is not one of the stores a request is bound to.
import type { D1Like } from './store.ts';

// A row for each column, none without the table. Not sqlite_master, so the timer never reads the whole schema; D1 supports it (developers.cloudflare.com/d1/sql-api/sql-statements/).
const TABLE = 'PRAGMA table_info(live_message)';

// One index search for each project: the first, then each time the next after the one before.
const PROJECTS = `WITH RECURSIVE held (project) AS (
  SELECT MIN(project) FROM live_message INDEXED BY live_message_chat
  UNION ALL
  SELECT (SELECT MIN(project) FROM live_message INDEXED BY live_message_chat WHERE project > held.project)
  FROM held WHERE held.project IS NOT NULL
)
SELECT project FROM held WHERE project IS NOT NULL`;

/**
 * The projects with a row in `live_message`; none where the table was never made, which takes two answers: no row from
 * the PRAGMA and a project query that fails. Throws when the PRAGMA fails, or the query does where the table is there.
 */
export async function liveProjects(db: D1Like): Promise<string[]> {
  const table = await db.prepare(TABLE).bind().first();
  try {
    const read = await db.prepare(PROJECTS).bind().all<{ project: string }>();
    return read.results.map((r) => r.project);
  } catch (error) {
    if (table === null) return [];
    throw error;
  }
}
