CREATE TABLE IF NOT EXISTS display_chunk (project TEXT, version TEXT, seq INTEGER, data TEXT NOT NULL, PRIMARY KEY (project, version, seq));
CREATE TABLE IF NOT EXISTS display_current (project TEXT PRIMARY KEY, version TEXT NOT NULL, built_commit TEXT NOT NULL, built_at TEXT NOT NULL, received_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, project TEXT NOT NULL, item TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, picked_up_at TEXT);
CREATE TABLE IF NOT EXISTS chat (project TEXT, item TEXT, settled_at TEXT, PRIMARY KEY (project, item));
CREATE TABLE IF NOT EXISTS hold (project TEXT, item TEXT, at TEXT NOT NULL, PRIMARY KEY (project, item));
CREATE TABLE IF NOT EXISTS visit (reader TEXT, project TEXT, at TEXT NOT NULL, previous_at TEXT, PRIMARY KEY (reader, project));
