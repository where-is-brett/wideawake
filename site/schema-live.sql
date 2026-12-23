CREATE TABLE IF NOT EXISTS live_message (seq INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, names TEXT, at TEXT NOT NULL, received_at TEXT NOT NULL, session TEXT, signature TEXT, model TEXT, effort TEXT, state TEXT NOT NULL, reason TEXT, read_at TEXT, tries INTEGER NOT NULL DEFAULT 0, reply TEXT, again TEXT, UNIQUE (project, id));
CREATE INDEX IF NOT EXISTS live_message_chat ON live_message (project, chat, seq);
CREATE INDEX IF NOT EXISTS live_message_recent ON live_message (project, received_at);
CREATE INDEX IF NOT EXISTS live_message_waiting ON live_message (project, seq) WHERE state = 'waiting';
CREATE TABLE IF NOT EXISTS live_card (seq INTEGER PRIMARY KEY, project TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, reply TEXT NOT NULL, words TEXT, settles TEXT, why TEXT, replaces TEXT, item TEXT, state TEXT NOT NULL, line TEXT, session TEXT, signature TEXT, at TEXT, sent_at TEXT, had_at TEXT, done_at TEXT, UNIQUE (project, id), UNIQUE (project, reply));
CREATE INDEX IF NOT EXISTS live_card_waiting ON live_card (project, seq) WHERE state = 'sent';
