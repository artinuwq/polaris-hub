-- Устройства приложений Polaris (Polaris Forge и будущие клиенты).
-- Одноразовые ключи регистрации и постоянные индивидуальные токены хранятся только в виде SHA-256.

CREATE TABLE IF NOT EXISTS devices (
    id                 TEXT PRIMARY KEY,
    name               TEXT NOT NULL,
    hostname           TEXT NOT NULL DEFAULT '',
    os                 TEXT NOT NULL DEFAULT '',
    architecture       TEXT NOT NULL DEFAULT '',
    app_version        TEXT NOT NULL DEFAULT '',
    device_token_hash  TEXT,
    token_hint         TEXT NOT NULL DEFAULT '',
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    last_seen           TEXT,
    revoked_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_devices_last_seen ON devices(last_seen);
CREATE INDEX IF NOT EXISTS idx_devices_token_hash ON devices(device_token_hash);

CREATE TABLE IF NOT EXISTS device_registration_tokens (
    id          TEXT PRIMARY KEY,
    token_hash  TEXT NOT NULL UNIQUE,
    expires_at  TEXT NOT NULL,
    used_at     TEXT,
    created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_device_registration_tokens_hash
    ON device_registration_tokens(token_hash);
