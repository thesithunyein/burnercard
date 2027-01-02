-- BurnerCard production schema for Cloudflare D1 (multi-user persistence)
-- Bind with: npx wrangler d1 create burnercard-db
-- Apply with: npx wrangler d1 execute burnercard-db --file=schema.sql

CREATE TABLE IF NOT EXISTS wallets (
  address TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  wallet_address TEXT,
  label TEXT NOT NULL DEFAULT 'Single-use card',
  planned_cap_usd REAL NOT NULL,
  charged_usd REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  livemode INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  frozen_at TEXT,
  FOREIGN KEY (wallet_address) REFERENCES wallets(address)
);

CREATE TABLE IF NOT EXISTS recovery_events (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  amount_usdc REAL NOT NULL,
  network TEXT NOT NULL DEFAULT 'solana-devnet',
  tx_signature TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (card_id) REFERENCES cards(id)
);

CREATE INDEX IF NOT EXISTS idx_cards_wallet ON cards(wallet_address);
CREATE INDEX IF NOT EXISTS idx_recovery_card ON recovery_events(card_id);


CREATE TABLE IF NOT EXISTS payments (
  payment_id TEXT PRIMARY KEY,
  user_id TEXT,
  card_id TEXT,
  amount_usd REAL NOT NULL,
  pay_amount REAL NOT NULL,
  pay_currency TEXT NOT NULL DEFAULT 'USDC',
  pay_network TEXT NOT NULL DEFAULT 'solana',
  status TEXT NOT NULL DEFAULT 'waiting',
  received_usdc REAL,
  tx_signature TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT,
  FOREIGN KEY (card_id) REFERENCES cards(id)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  card_id TEXT,
  payment_id TEXT,
  signature_verified INTEGER NOT NULL DEFAULT 0,
  action_taken TEXT NOT NULL DEFAULT 'none',
  processed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_payments_card ON payments(card_id);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);

CREATE TABLE IF NOT EXISTS webhook_events_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT,
  event_id TEXT,
  event_type TEXT NOT NULL,
  source TEXT,
  livemode INTEGER DEFAULT 0,
  card_id TEXT,
  payment_id TEXT,
  amount_usd REAL,
  tx_status TEXT,
  tx_type TEXT,
  description TEXT,
  action TEXT,
  freeze_http_status INTEGER,
  processed INTEGER NOT NULL DEFAULT 0,
  processed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wel_dedupe ON webhook_events_log (dedupe_key, processed);

CREATE TABLE IF NOT EXISTS card_owners (
  card_id TEXT PRIMARY KEY,
  owner_session_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devnet_recovery_events (
  card_id TEXT PRIMARY KEY,
  owner_session_hash TEXT NOT NULL,
  recipient_address TEXT NOT NULL,
  amount_usdc REAL NOT NULL,
  nonce TEXT NOT NULL,
  status TEXT NOT NULL,
  tx_signature TEXT,
  explorer_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_nonces (
  nonce TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  owner_session_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS devnet_ip_limits (
  day_ip TEXT PRIMARY KEY,
  count INTEGER NOT NULL
);
