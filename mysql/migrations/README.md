# MySQL migrations

`mysql/deploy_databases.sh` only bootstraps fresh databases (`0*.sql`). It does
not carry an existing database forward, and `mysql/<service>.sql` is a
drop-and-recreate reference dump. There is no migration framework.

Schema and reference-data changes to a live database therefore go in this
directory. They are applied by hand, once, to each environment.

## Convention

- One file per change, named `NNN_short_description.sql` with a zero-padded,
  increasing number. Apply files in numeric order.
- The file must be idempotent. Running it twice must leave the same rows behind.
- Use explicit ids where the table has no natural unique key, so
  `INSERT ... ON DUPLICATE KEY UPDATE` is idempotent. Record any preflight
  checks (id collisions, existing rows with different values) in the file.
- Update the matching `mysql/<service>.sql` reference dump in the same pull
  request, including `AUTO_INCREMENT`, so a fresh dev database matches a
  migrated one.
- Add a row to the ledger below when the migration has been applied.
- CI does not run these files. A `mysql/`-only push builds no containers and
  deploys nothing.

## Applying a migration

### Local / scratch database

Load the reference dump into a throwaway database, then apply the file:

```bash
mysql -h 127.0.0.1 -P 3306 -u root -e 'CREATE DATABASE quiz'
mysql -h 127.0.0.1 -P 3306 -u root quiz < mysql/quiz.sql
mysql -h 127.0.0.1 -P 3306 -u root quiz < mysql/migrations/001_blank_quiz_type.sql
```

Apply it a second time to prove it is a no-op, then run the verification
queries below.

### Prod

The prod host runs MySQL as a host service. The `quiz` database user already
has `INSERT`/`UPDATE` on `quiz.*` (see `mysql/03_grant_privileges.sql`).
`mysql.env` supplies the host and port, and `quiz.env` supplies the user,
password and database name. `MYSQL_PWD` is exported by `set -a`, so the
password never appears in the process list.

From a checkout that has the migration file, pipe it over SSH:

```bash
ssh <prod-host> '
  set -a
  . ~/.config/xerafin3/mysql.env
  . ~/.config/xerafin3/quiz.env
  set +a
  mysql --protocol=TCP -h "$MYSQL_HOST" -P "$MYSQL_PORT" -u "$MYSQL_USER" "$MYSQL_DB"
' < mysql/migrations/001_blank_quiz_type.sql
```

If the MySQL client is not installed on the prod host, use
`podman exec -i <mysql-container> mysql ...` instead.

## Verifying

Run these before and after the migration. Before, the first query must return
no row (or one `Blank`) and the second no rows (or the two `Daily Blank` rows);
after, they must return one and two rows. Running the migration again must not
change them.

```sql
SELECT quiz_type, description FROM quiz_type_master WHERE quiz_type = 8;

SELECT sub_id, sub_group, descr, frequency, quiz_type,
       quantity, min_length, max_length
FROM sub_master
WHERE descr IN ('Daily Blank 7s', 'Daily Blank 8s')
ORDER BY sub_id;

SHOW CREATE TABLE sub_master;
-- the trailing AUTO_INCREMENT should be 24 (or higher)
```

`information_schema.TABLES.AUTO_INCREMENT` can be stale until `ANALYZE TABLE`,
so read the value from `SHOW CREATE TABLE` instead.

## Ledger

| File | Issue | Environment | Applied | Result |
|---|---|---|---|---|
| `001_blank_quiz_type.sql` | #813 | prod | 2026-11-20 | Applied twice (idempotent); type 8 and sub_ids 22/23 verified; AUTO_INCREMENT 24 |
| `002_add_leaderboard_datestamp_index.sql` | #100 | dev snapshot | 2026-12-19 | Applied twice (idempotent); `SHOW INDEX` confirms `idx_datestamp` on `dateStamp`; prod pending manual apply before merge |
| `003_add_quiz_detail_recency_index.sql` | #747 | dev + prod | pending | Apply before/with the #747 deploy; verify `idx_user_detail_last_answered` on `quiz_user_detail` |
| `004_chat_utf8mb4.sql` | #770 | prod | pending | Apply as an admin/root account before/with the #770 deploy; verify all four string columns are `utf8mb4_general_ci` and a 4-byte emoji insert succeeds |
| `005_unique_sloth_completed_token.sql` | #627 | prod | pending | Run the duplicate scan in the file first; apply as an admin/root account before/with the #627 deploy; verify `uq_token` on `sloth_completed` is unique |
