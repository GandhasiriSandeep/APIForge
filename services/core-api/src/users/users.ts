import type { Pool, RowDataPacket } from "mysql2/promise";
import type { Identity } from "../auth/identity.js";
import { ApiError } from "../errors.js";

export type User = {
  id: number;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  isPlatformAdmin: boolean;
};

/**
 * Finds the user for an SSO identity, creating it on first sign-in and copying
 * over a changed email or name. SSO owns these fields; we never edit them.
 */
export async function syncUser(pool: Pool, identity: Identity): Promise<User> {
  const existing = await findBySsoId(pool, identity.ssoId);
  if (existing && !hasChanged(existing, identity)) return existing;

  try {
    if (existing) {
      await pool.execute("UPDATE users SET email = ?, display_name = COALESCE(?, display_name) WHERE id = ?", [
        identity.email,
        identity.displayName,
        existing.id,
      ]);
    } else {
      await pool.execute("INSERT INTO users (sso_id, email, display_name) VALUES (?, ?, ?)", [
        identity.ssoId,
        identity.email,
        identity.displayName,
      ]);
    }
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    // Either a parallel first request already created this user, which is fine,
    // or the email belongs to another SSO id. Never link accounts by email.
    const winner = await findBySsoId(pool, identity.ssoId);
    if (!winner || hasChanged(winner, identity)) {
      throw new ApiError(409, "email_in_use", "This email already belongs to another account. Contact an administrator.", {
        cause: err,
      });
    }
    return winner;
  }

  const saved = await findBySsoId(pool, identity.ssoId);
  if (!saved) throw new Error("User disappeared while signing in");
  return saved;
}

function hasChanged(user: User, identity: Identity) {
  return user.email !== identity.email || (identity.displayName !== null && user.displayName !== identity.displayName);
}

async function findBySsoId(pool: Pool, ssoId: string): Promise<User | null> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT id, email, display_name, avatar_url, is_platform_admin FROM users WHERE sso_id = ?",
    [ssoId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    isPlatformAdmin: Boolean(row.is_platform_admin),
  };
}

function isDuplicateKey(err: unknown) {
  return err instanceof Error && "code" in err && err.code === "ER_DUP_ENTRY";
}
