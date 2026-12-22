CREATE TABLE IF NOT EXISTS heavy_items (key TEXT PRIMARY KEY, project TEXT NOT NULL, action TEXT NOT NULL, params TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, group_key TEXT NOT NULL, asked_at TEXT NOT NULL, gone_at TEXT);
CREATE TABLE IF NOT EXISTS heavy_approvals (id TEXT PRIMARY KEY, project TEXT NOT NULL, key TEXT NOT NULL, text_hash TEXT NOT NULL, from_at TEXT NOT NULL, issued_at TEXT NOT NULL, approved_at TEXT, authenticator_data TEXT, client_data_json TEXT, signature TEXT, withdrawn_at TEXT, withdrawn_by TEXT, handed_at TEXT, delivered_at TEXT);
CREATE TABLE IF NOT EXISTS heavy_receipts (id TEXT PRIMARY KEY, project TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS paused (project TEXT PRIMARY KEY, since TEXT, resume_id TEXT, resume_from TEXT);
