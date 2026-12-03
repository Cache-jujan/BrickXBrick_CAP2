-- 070_account_integrity_constraints.sql
-- Post-defense revision C2: back the account rules with database constraints.
--
-- A rule that lives only in the web app can be skipped by calling the API
-- directly. These constraints are the last line: a bug or a direct request
-- cannot create a duplicate or broken account.
--
--   email     stored lower-case, unique ignoring case
--   username  unique ignoring case (only when set), 3-30 letters/digits/underscore
--   name      never blank
--
-- Run infra/db/checks/users-duplicates.sql first (read-only). This migration
-- stops with a clear message if two accounts already share an email or a
-- username ignoring case, because someone has to decide which one keeps it.
-- Upper-case emails are lower-cased here (Supabase treats emails as
-- case-insensitive, and login already looks them up with LOWER(email)).
--
-- The CHECKs are added NOT VALID (they apply to every new or changed row at
-- once), then validated against the old rows. If an old row breaks one, the
-- constraint stays NOT VALID and a NOTICE says so. Safe to re-run.

DO $$
DECLARE
  dup_emails INT;
  dup_usernames INT;
BEGIN
  SELECT COUNT(*) INTO dup_emails FROM (
    SELECT 1 FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1
  ) d;
  SELECT COUNT(*) INTO dup_usernames FROM (
    SELECT 1 FROM users WHERE username IS NOT NULL GROUP BY LOWER(username) HAVING COUNT(*) > 1
  ) d;
  IF dup_emails > 0 OR dup_usernames > 0 THEN
    RAISE EXCEPTION
      '070 stopped: % email(s) and % username(s) are shared by more than one account ignoring case. Run infra/db/checks/users-duplicates.sql, fix those accounts by hand, then run the migration again.',
      dup_emails, dup_usernames;
  END IF;
END $$;

UPDATE users SET email = LOWER(email) WHERE email <> LOWER(email);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uq ON users (LOWER(email));
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_uq ON users (LOWER(username)) WHERE username IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_email_lowercase_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_email_lowercase_check CHECK (email = LOWER(email)) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_name_not_blank_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_name_not_blank_check CHECK (char_length(btrim(name)) > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_username_format_check') THEN
    ALTER TABLE users ADD CONSTRAINT users_username_format_check
      CHECK (username IS NULL OR username ~ '^[A-Za-z0-9_]{3,30}$') NOT VALID;
  END IF;
END $$;

DO $$
DECLARE
  c TEXT;
BEGIN
  FOREACH c IN ARRAY ARRAY['users_email_lowercase_check', 'users_name_not_blank_check', 'users_username_format_check'] LOOP
    BEGIN
      EXECUTE format('ALTER TABLE users VALIDATE CONSTRAINT %I', c);
    EXCEPTION WHEN check_violation THEN
      RAISE NOTICE '% left NOT VALID: an existing row breaks it. New and changed rows are still checked.', c;
    END;
  END LOOP;
END $$;
