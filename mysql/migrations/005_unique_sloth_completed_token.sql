-- 005_unique_sloth_completed_token.sql
--
-- Issue #627: allow only one sloth_completed row per game token, so concurrent
-- /slothComplete requests for the same game cannot both record it. Run against
-- the `sloth` database.
--
-- Re-runnable: a no-op once uq_token exists. Rows with a NULL token are not
-- affected, because a UNIQUE index allows any number of NULLs.
--
-- Preflight (the ALTER fails with error 1062 and changes nothing while any
-- duplicates remain):
--
--   SHOW INDEX FROM sloth_completed;
--     -- must not contain a unique index on token under another name
--
--   SELECT token, COUNT(*) AS n, COUNT(DISTINCT userid) AS users,
--          MIN(id) AS first_id, MAX(id) AS last_id
--   FROM sloth_completed
--   WHERE token IS NOT NULL
--   GROUP BY token
--   HAVING n > 1;
--     -- must return no rows
--
-- If it does return rows, review them, then keep only the first row of each
-- game (this deletes data, so it is deliberately not run by this file):
--
--   DELETE dup
--   FROM sloth_completed dup
--   JOIN sloth_completed first
--     ON first.token = dup.token
--    AND first.userid = dup.userid
--    AND first.id < dup.id;
--
-- Legacy rows that store an empty string instead of NULL also count as
-- duplicates. They can be set to NULL:
--
--   UPDATE sloth_completed SET token = NULL WHERE token = '';

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'sloth_completed'
    AND INDEX_NAME = 'uq_token'
);

SET @ddl := IF(@idx_exists = 0,
  'ALTER TABLE sloth_completed ADD UNIQUE INDEX uq_token (token)',
  'DO 0');

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
