-- 004_chat_utf8mb4.sql
-- Issue #770: the live chat.chat string columns are latin1_swedish_ci, so
-- 4-byte characters (emoji, CJK, etc.) fail INSERT with error 3988 and the
-- service drops the post.
--
-- Run against the chat database as an account with ALTER privilege (the
-- `chat` service user does not have ALTER).
--
-- Preflight (2026-12-28 prod): all four string columns (userid, message,
-- milestoneType, milestoneOf) were latin1_swedish_ci; 2,111 rows; 11 rows
-- had non-ASCII bytes in message. latin1 -> utf8mb4 conversion preserves
-- those characters losslessly.
--
-- Re-runnable: CONVERT TO leaves the same schema and rows when already
-- utf8mb4_general_ci.

ALTER TABLE `chat`
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
