-- 003_add_quiz_detail_recency_index.sql
--
-- Issue #747: let /getQuizList's completed search find recently answered quiz
-- ids from (user_id, last_answered) instead of scanning every quiz_user_detail
-- row the user owns. Run against the `quiz` database.
--
-- Re-runnable: a no-op once idx_user_detail_last_answered exists.
--
-- Preflight (check no equivalent index exists under another name):
--
--   SHOW INDEX FROM quiz_user_detail;
--     -- must not contain an index leading with (user_id, last_answered)
--
-- Adding a secondary index on the large quiz_user_detail table can take a
-- while; MySQL 8 performs this online.

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'quiz_user_detail'
    AND INDEX_NAME = 'idx_user_detail_last_answered'
);

SET @ddl := IF(@idx_exists = 0,
  'ALTER TABLE quiz_user_detail ADD INDEX idx_user_detail_last_answered (user_id, last_answered, quiz_id)',
  'DO 0');

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
