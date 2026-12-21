-- Audios propios convertidos al formato que exige Alexa (MP3 MPEG-2, 48 kbps, 24000 Hz).
-- Se sirven sin autenticación en /media/<id>.mp3 (Alexa los descarga así): no subas nada privado.
CREATE TABLE media (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  data       bytea NOT NULL,
  bytes      int NOT NULL,
  seconds    real NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
