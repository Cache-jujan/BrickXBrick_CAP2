-- Read-only: run this BEFORE migration 070 (C2). It changes nothing.
-- Every query should return zero rows. Any row is an account that has to be
-- fixed by hand (rename or deactivate one of the pair) before 070 can add the
-- case-insensitive unique indexes. 070 also stops with a clear message when it
-- finds any of these.

-- 1. The same email written in different case
SELECT LOWER(email) AS email, COUNT(*) AS accounts, array_agg(userid) AS userids
  FROM users GROUP BY LOWER(email) HAVING COUNT(*) > 1;

-- 2. The same username written in different case
SELECT LOWER(username) AS username, COUNT(*) AS accounts, array_agg(userid) AS userids
  FROM users WHERE username IS NOT NULL GROUP BY LOWER(username) HAVING COUNT(*) > 1;

-- 3. Emails stored with upper-case letters (070 lower-cases these itself)
SELECT userid, email FROM users WHERE email <> LOWER(email);

-- 4. Usernames that break the format rule, and blank names
SELECT userid, username FROM users WHERE username IS NOT NULL AND username !~ '^[A-Za-z0-9_]{3,30}$';
SELECT userid, name FROM users WHERE char_length(btrim(name)) = 0;
