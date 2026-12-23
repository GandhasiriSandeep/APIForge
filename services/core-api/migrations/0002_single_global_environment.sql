-- There is one global environment. NULLs do not collide in a unique key, so
-- only rows with scope 'global' are limited.
ALTER TABLE environments
  ADD COLUMN global_marker TINYINT GENERATED ALWAYS AS (IF(scope = 'global', 1, NULL)) VIRTUAL,
  ADD UNIQUE KEY uq_environments_global (global_marker);
