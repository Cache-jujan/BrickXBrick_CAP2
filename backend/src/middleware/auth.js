const { createRemoteJWKSet, jwtVerify } = require("jose");
const { query } = require("../lib/db");
const { GENERIC_ERROR_MESSAGE } = require("../lib/errorMessages");

if (!process.env.SUPABASE_JWKS_URL) {
  // Fail loudly at boot rather than crashing cryptically on the first request.
  throw new Error(
    "SUPABASE_JWKS_URL is not set. requireAuth cannot verify tokens without it."
  );
}
if (!process.env.SUPABASE_URL) {
  throw new Error(
    "SUPABASE_URL is not set. requireAuth needs it to validate the token issuer."
  );
}

const JWKS = createRemoteJWKSet(new URL(process.env.SUPABASE_JWKS_URL), {
  cooldownDuration: 30_000, // ms between refetches after a failed key lookup
  timeoutDuration: 5_000,   // ms before a JWKS fetch is aborted
});

const EXPECTED_ISSUER =
  `${process.env.SUPABASE_URL.trim( ).replace(/\/+$/, "")}/auth/v1`;
const EXPECTED_AUDIENCE = "authenticated";

// C7: remember when someone last used the system, so accounts nobody uses can be archived.
// One small write per person every few minutes (not one per request), and never on the
// request's critical path: a failure here must not stop anyone from working.
const SEEN_EVERY_MS = 10 * 60 * 1000;
const lastTouched = new Map(); // userId -> ms of the last write from this server
function touchLastSeen(userId) {
  const now = Date.now();
  if (now - (lastTouched.get(userId) || 0) < SEEN_EVERY_MS) return;
  lastTouched.set(userId, now);
  Promise.resolve().then(() => query("UPDATE users SET lastSeenAt = NOW() WHERE userid = $1", [userId])).catch((err) => {
    lastTouched.delete(userId); // try again on the next request
    console.error("lastSeenAt update failed:", err.message);
  });
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "No token provided" });

  // --- Step 1: verify the JWT itself. Failures here are genuine auth failures. 
  let payload;
  try {
    const verified = await jwtVerify(token, JWKS, {
      issuer: EXPECTED_ISSUER,
      audience: EXPECTED_AUDIENCE,
    });
    payload = verified.payload;
  } catch (err) {
    console.error("JWT verify failed:", err.message);
    return res.status(401).json({ error: "Invalid or expired token" });
  }

  // --- Step 2: look up the user in Neon. Failures here are DB failures, not auth failures.
  let dbUser;
  try {
    const result = await query(
      `SELECT userid, name, username, email, role, status, lockoutuntil, avatarurl FROM users WHERE supabaseuserid = $1`,
      [payload.sub]
    );

    if (result.rowCount === 0) {
      return res.status(401).json({ error: "User not found" });
    }
    dbUser = result.rows[0];
  } catch (err) {
    console.error("DB error in requireAuth:", err.message);
    return res.status(500).json({ error: GENERIC_ERROR_MESSAGE });
  }

  if (dbUser.status !== "Active") {
    return res.status(403).json({ error: "Account is not active" });
  }

  // The failed-login lockout is set by POST /api/auth/login, but someone can
  // also sign in straight against Supabase with the public anon key and skip
  // that route. Honour the lockout here too, so a locked account is refused
  // on every API call, even with a token that was already issued.
  if (dbUser.lockoutuntil && new Date(dbUser.lockoutuntil) > new Date()) {
    return res.status(423).json({
      error: "Account locked due to repeated failed logins.",
      lockoutUntil: dbUser.lockoutuntil,
    });
  }

  touchLastSeen(dbUser.userid);

  req.user = {
    id: dbUser.userid,
    name: dbUser.name,
    username: dbUser.username,
    email: dbUser.email,
    role: dbUser.role,
    avatarUrl: dbUser.avatarurl || null,
  };
  next();
}

module.exports = { requireAuth };