-- Acciones de voz que controlan una entidad de Home Assistant (vía loro-casa).
ALTER TABLE actions DROP CONSTRAINT IF EXISTS actions_kind_check;
ALTER TABLE actions ADD CONSTRAINT actions_kind_check CHECK (kind IN ('trigger', 'flow', 'ha'));
