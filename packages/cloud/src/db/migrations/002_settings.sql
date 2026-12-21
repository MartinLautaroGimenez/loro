-- Ajustes editables desde el panel (sin secretos: las claves de API quedan en variables de entorno).
CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
