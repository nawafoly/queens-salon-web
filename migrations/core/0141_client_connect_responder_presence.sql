-- Short-lived presence for an authorized responder viewing a Connect conversation.
CREATE TABLE IF NOT EXISTS client_connect_responder_presence (
  salon_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  actor_uid TEXT NOT NULL,
  session_id TEXT NOT NULL,
  employee_id TEXT,
  manage_all INTEGER NOT NULL CHECK (manage_all IN (0, 1)),
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (salon_id, conversation_id, actor_uid, session_id)
);

CREATE INDEX IF NOT EXISTS idx_client_connect_presence_expiry
  ON client_connect_responder_presence (salon_id, expires_at);
