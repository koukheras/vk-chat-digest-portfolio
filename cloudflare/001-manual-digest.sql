-- Additive migration. No changes to existing message rows or scheduled digest state.
CREATE INDEX IF NOT EXISTS idx_vk_messages_peer_date_cmid
  ON vk_chat_messages(peer_id, date, conversation_message_id);
CREATE TABLE IF NOT EXISTS vk_manual_events (
  event_key TEXT PRIMARY KEY, callback_id TEXT, peer_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL, cmid INTEGER NOT NULL, text TEXT NOT NULL,
  received_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
  execution_id TEXT, claimed_at INTEGER, response_json TEXT, error TEXT,
  UNIQUE(peer_id, cmid)
);
CREATE INDEX IF NOT EXISTS idx_vk_manual_events_queue ON vk_manual_events(state, received_at, cmid);
CREATE TABLE IF NOT EXISTS vk_manual_sessions (
  peer_id INTEGER NOT NULL, user_id INTEGER NOT NULL, state_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY(peer_id, user_id)
);
CREATE TABLE IF NOT EXISTS vk_manual_locks (
  peer_id INTEGER PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vk_manual_jobs (
  job_id TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL,
  source_peer_id INTEGER NOT NULL, destination_peer_id INTEGER NOT NULL,
  chat_name TEXT NOT NULL, timezone TEXT NOT NULL, from_ts INTEGER NOT NULL,
  to_ts INTEGER NOT NULL, snapshot_cmid INTEGER NOT NULL, expected_count INTEGER NOT NULL,
  status TEXT NOT NULL, execution_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, error TEXT,
  CHECK(source_peer_id <> destination_peer_id), CHECK(from_ts < to_ts)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_vk_manual_one_active
  ON vk_manual_jobs(destination_peer_id) WHERE status IN ('queued','running','sending');
CREATE TABLE IF NOT EXISTS vk_manual_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, dedupe_key TEXT NOT NULL UNIQUE,
  event_key TEXT, job_id TEXT, part_no INTEGER, destination_peer_id INTEGER NOT NULL,
  text TEXT NOT NULL, sent_at INTEGER, vk_message_id INTEGER,
  CHECK(id <= 2147483647)
);
