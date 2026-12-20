-- 002_add_leaderboard_datestamp_index.sql
--
-- Issue #100: index leaderboard(dateStamp) so the dated leaderboard queries
-- (today/yesterday/this week/this month/this year) don't scan the whole table.
-- Run against the `stats` database.
--
-- Re-runnable: every statement is a no-op once `idx_datestamp` exists.
--
-- Preflight (check the index is not already present under another name):
--
--   SHOW INDEX FROM leaderboard;
--     -- must not contain a dateStamp index unless it is idx_datestamp

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'leaderboard'
    AND COLUMN_NAME = 'dateStamp'
    AND SEQ_IN_INDEX = 1
);

SET @ddl := IF(@idx_exists = 0,
  'ALTER TABLE leaderboard ADD INDEX idx_datestamp (dateStamp)',
  'DO 0');

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
