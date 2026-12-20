-- Loro: esquema inicial (Fase 1)

CREATE TABLE speakers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,30}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 32),
  endpoint_kind text NOT NULL DEFAULT 'contact' CHECK (endpoint_kind IN ('contact', 'button')),
  voice         text,
  pairing_until timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- deviceId de Alexa (por skill) -> Speaker. Un Echo pertenece a un solo Speaker.
CREATE TABLE speaker_devices (
  device_id  text PRIMARY KEY,
  speaker_id uuid NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  locale     text,
  paired_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz
);
CREATE INDEX speaker_devices_speaker ON speaker_devices(speaker_id);

CREATE TABLE triggers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,30}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 32),
  endpoint_kind text NOT NULL DEFAULT 'contact' CHECK (endpoint_kind IN ('contact', 'button')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE flows (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug            text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  name            text NOT NULL,
  current_version int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE flow_versions (
  flow_id    uuid NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  version    int NOT NULL,
  definition jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (flow_id, version)
);

CREATE TABLE flow_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_id     uuid NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
  version     int NOT NULL,
  status      text NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled')),
  wait_kind   text CHECK (wait_kind IN ('timer', 'answer')),
  cursor      text,
  variables   jsonb NOT NULL DEFAULT '{}',
  node_states jsonb NOT NULL DEFAULT '{}',
  steps       int NOT NULL DEFAULT 0,
  wake_at     timestamptz,
  lease_until timestamptz,
  error       text,
  source      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX flow_runs_ready ON flow_runs(status, wake_at) WHERE status IN ('queued', 'waiting', 'running');
CREATE INDEX flow_runs_flow ON flow_runs(flow_id, created_at DESC);

CREATE TABLE pending_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id   uuid NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  parts        jsonb NOT NULL,
  question     boolean NOT NULL DEFAULT false,
  run_id       uuid REFERENCES flow_runs(id) ON DELETE SET NULL,
  node_id      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  delivered_at timestamptz,
  device_id    text,
  outcome_noted boolean NOT NULL DEFAULT false
);
CREATE INDEX pending_ready ON pending_messages(speaker_id, created_at) WHERE delivered_at IS NULL;

CREATE TABLE variables (
  key        text PRIMARY KEY CHECK (key ~ '^[a-zA-Z_][a-zA-Z0-9_]{0,40}$'),
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  token_hash   bytea NOT NULL UNIQUE,
  prefix       text NOT NULL,
  scopes       text[] NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

CREATE TABLE idempotency_keys (
  token_id     uuid NOT NULL REFERENCES api_tokens(id) ON DELETE CASCADE,
  key          text NOT NULL,
  request_hash text NOT NULL,
  status       int,
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (token_id, key)
);

CREATE TABLE bridge_status (
  id            int PRIMARY KEY CHECK (id = 1),
  connected     boolean NOT NULL DEFAULT false,
  connected_at  timestamptz,
  last_seen_at  timestamptz,
  commissioned  boolean,
  endpoints     jsonb NOT NULL DEFAULT '[]',
  updated_at    timestamptz NOT NULL DEFAULT now()
);
INSERT INTO bridge_status (id) VALUES (1);

CREATE TABLE event_log (
  id    bigserial PRIMARY KEY,
  at    timestamptz NOT NULL DEFAULT now(),
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  kind  text NOT NULL,
  data  jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX event_log_at ON event_log(at DESC);

CREATE TABLE admin_sessions (
  id_hash    bytea PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
