-- Acciones por voz: frases que disparan un Routine Trigger o un Flow.
CREATE TABLE actions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  phrases    text[] NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('trigger', 'flow')),
  target     text NOT NULL,
  confirm    boolean NOT NULL DEFAULT true,
  enabled    boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Horarios: corren un Flow ciertos días a cierta hora (hora de Argentina).
CREATE TABLE schedules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  flow_slug   text NOT NULL,
  days        int[] NOT NULL,           -- 0 = domingo … 6 = sábado
  time        text NOT NULL CHECK (time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  variables   jsonb NOT NULL DEFAULT '{}',
  enabled     boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX schedules_due ON schedules(next_run_at) WHERE enabled;

-- No molestar por Speaker.
ALTER TABLE speakers
  ADD COLUMN quiet_start text CHECK (quiet_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD COLUMN quiet_end   text CHECK (quiet_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  ADD COLUMN quiet_mode  text NOT NULL DEFAULT 'hold' CHECK (quiet_mode IN ('hold', 'drop'));

-- Anuncios guardados durante "no molestar", para decirlos al terminar.
CREATE TABLE deferred_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  speaker_id  uuid NOT NULL REFERENCES speakers(id) ON DELETE CASCADE,
  parts       jsonb NOT NULL,
  deliver_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  error       text
);
CREATE INDEX deferred_due ON deferred_messages(deliver_at) WHERE sent_at IS NULL;

-- Historial: anuncios entregados se conservan (sin borrar) para el panel.
CREATE INDEX pending_messages_created ON pending_messages(created_at DESC);
