import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { audit } from "../audit/audit.js";
import { isDuplicateKey } from "../db/errors.js";
import { transaction } from "../db/transaction.js";
import { ApiError } from "../errors.js";
import type { User } from "../users/users.js";

const role = z.enum(["owner", "admin", "member", "viewer"]);
export type Role = z.infer<typeof role>;

export const teamInput = z.object({
  name: z.string().trim().max(100).regex(/[\p{L}\p{N}]/u, "A team name needs at least one letter or digit"),
});
export const newMember = z.object({ email: z.email(), role });
export const memberRole = z.object({ role });

type Membership = { id: number; name: string; role: Role };

/** The person's role in a team, or null if they are not in it. */
export async function teamRole(db: Pool | PoolConnection, user: User, teamId: number): Promise<Role | null> {
  return memberRoleOf(db, teamId, user.id);
}

async function memberRoleOf(db: Pool | PoolConnection, teamId: number, userId: number): Promise<Role | null> {
  const [rows] = await db.execute<RowDataPacket[]>("SELECT role FROM team_members WHERE team_id = ? AND user_id = ?", [teamId, userId]);
  return rows[0]?.role ?? null;
}

/**
 * Who may do what:
 * - owners do everything, and a team always has at least one;
 * - admins rename the team and manage everyone except owners;
 * - members and viewers can only leave.
 */
export function createTeams(pool: Pool) {
  async function myRole(db: Pool | PoolConnection, user: User, teamId: number): Promise<Role> {
    const mine = await teamRole(db, user, teamId);
    if (!mine) throw new ApiError(404, "not_found", "That team does not exist or you are not in it");
    return mine;
  }

  async function requireManager(db: Pool | PoolConnection, user: User, teamId: number): Promise<Role> {
    const mine = await myRole(db, user, teamId);
    if (mine !== "owner" && mine !== "admin") throw new ApiError(403, "forbidden", "Only owners and admins of the team can do that");
    return mine;
  }

  /** Changes to members go one at a time per team, or two owners could both leave. */
  function changeMembers<T>(teamId: number, work: (connection: PoolConnection) => Promise<T>) {
    return transaction(pool, async (connection) => {
      await connection.execute("SELECT id FROM teams WHERE id = ? FOR UPDATE", [teamId]);
      return work(connection);
    });
  }

  async function currentRole(db: PoolConnection, teamId: number, userId: number): Promise<Role> {
    const current = await memberRoleOf(db, teamId, userId);
    if (!current) throw new ApiError(404, "not_found", "That person is not in this team");
    return current;
  }

  async function keepAnOwner(db: PoolConnection, teamId: number, leaving: Role) {
    if (leaving !== "owner") return;
    const [rows] = await db.execute<RowDataPacket[]>("SELECT COUNT(*) AS owners FROM team_members WHERE team_id = ? AND role = 'owner'", [teamId]);
    if (rows[0]!.owners <= 1) throw new ApiError(409, "last_owner", "A team needs an owner. Make someone else an owner first.");
  }

  return {
    /** For features that belong to a team. */
    requireManager: (user: User, teamId: number) => requireManager(pool, user, teamId),

    async list(user: User): Promise<Membership[]> {
      const [rows] = await pool.execute<RowDataPacket[]>(
        "SELECT t.id, t.name, m.role FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? ORDER BY t.name",
        [user.id],
      );
      return rows as Membership[];
    },

    async get(user: User, teamId: number) {
      const mine = await myRole(pool, user, teamId);
      const [teams] = await pool.execute<RowDataPacket[]>("SELECT name FROM teams WHERE id = ?", [teamId]);
      const [members] = await pool.execute<RowDataPacket[]>(
        `SELECT u.id AS userId, u.email, u.display_name AS displayName, m.role
           FROM team_members m JOIN users u ON u.id = m.user_id
          WHERE m.team_id = ? ORDER BY COALESCE(u.display_name, u.email), u.id`,
        [teamId],
      );
      return { id: teamId, name: teams[0]!.name as string, role: mine, members };
    },

    async create(user: User, { name }: z.infer<typeof teamInput>): Promise<Membership> {
      const id = await uniqueName(name, () =>
        transaction(pool, async (connection) => {
          const [result] = await connection.execute<ResultSetHeader>("INSERT INTO teams (name, slug, created_by) VALUES (?, ?, ?)", [name, slug(name), user.id]);
          await connection.execute("INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'owner')", [result.insertId, user.id]);
          await audit(connection, user, { action: "team.created", entityType: "team", entityId: result.insertId });
          return result.insertId;
        }),
      );
      return { id, name, role: "owner" };
    },

    async rename(user: User, teamId: number, { name }: z.infer<typeof teamInput>): Promise<Membership> {
      const mine = await requireManager(pool, user, teamId);
      await uniqueName(name, () =>
        transaction(pool, async (db) => {
          await audit(db, user, { action: "team.renamed", entityType: "team", entityId: teamId, metadata: { to: name } });
          await db.execute("UPDATE teams SET name = ?, slug = ? WHERE id = ?", [name, slug(name), teamId]);
        }),
      );
      return { id: teamId, name, role: mine };
    },

    async remove(user: User, teamId: number) {
      if ((await myRole(pool, user, teamId)) !== "owner") throw new ApiError(403, "forbidden", "Only an owner can delete the team");
      try {
        await transaction(pool, async (db) => {
          await audit(db, user, { action: "team.deleted", entityType: "team", entityId: teamId });
          await db.execute("DELETE FROM collection_permissions WHERE team_id = ?", [teamId]);
          await db.execute("DELETE FROM teams WHERE id = ?", [teamId]);
        });
      } catch (err) {
        // Foreign keys stop this while the team still owns something.
        if (err instanceof Error && "code" in err && err.code === "ER_ROW_IS_REFERENCED_2") {
          throw new ApiError(409, "team_in_use", "Delete the team’s environments and collections first", { cause: err });
        }
        throw err;
      }
    },

    async addMember(user: User, teamId: number, input: z.infer<typeof newMember>) {
      await changeMembers(teamId, async (db) => {
        const mine = await requireManager(db, user, teamId);
        if (input.role === "owner" && mine !== "owner") throw onlyOwners();

        const [users] = await db.execute<RowDataPacket[]>("SELECT id FROM users WHERE email = ?", [input.email]);
        const userId = users[0]?.id as number | undefined;
        if (!userId) {
          throw new ApiError(404, "unknown_user", `${input.email} has not used APIForge yet. Ask them to sign in once, then add them.`);
        }
        if (await memberRoleOf(db, teamId, userId)) throw new ApiError(409, "already_member", `${input.email} is already in this team`);

        await db.execute("INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, ?)", [teamId, userId, input.role]);
        await audit(db, user, { action: "team.member_added", entityType: "team", entityId: teamId, metadata: { userId, role: input.role } });
      });
    },

    async setRole(user: User, teamId: number, userId: number, next: Role) {
      await changeMembers(teamId, async (db) => {
        const mine = await requireManager(db, user, teamId);
        const current = await currentRole(db, teamId, userId);
        if (current === next) return;
        if ((current === "owner" || next === "owner") && mine !== "owner") throw onlyOwners();
        await keepAnOwner(db, teamId, current);

        await db.execute("UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?", [next, teamId, userId]);
        await audit(db, user, { action: "team.role_changed", entityType: "team", entityId: teamId, metadata: { userId, from: current, to: next } });
      });
    },

    async removeMember(user: User, teamId: number, userId: number) {
      await changeMembers(teamId, async (db) => {
        const isLeaving = userId === user.id;
        const mine = isLeaving ? await myRole(db, user, teamId) : await requireManager(db, user, teamId);
        const current = await currentRole(db, teamId, userId);
        if (current === "owner" && mine !== "owner") throw onlyOwners();
        await keepAnOwner(db, teamId, current);

        await db.execute("DELETE FROM team_members WHERE team_id = ? AND user_id = ?", [teamId, userId]);
        await audit(db, user, { action: "team.member_removed", entityType: "team", entityId: teamId, metadata: { userId, role: current } });
      });
    },
  };
}
export type Teams = ReturnType<typeof createTeams>;

const onlyOwners = () => new ApiError(403, "forbidden", "Only an owner can add, change or remove owners");

/** The unique form of a name: "Core  Payments" and "core payments" are the same team. */
function slug(name: string) {
  return name.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
}

async function uniqueName<T>(name: string, save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (err) {
    if (isDuplicateKey(err)) throw new ApiError(409, "already_exists", `There is already a team called "${name}"`, { cause: err });
    throw err;
  }
}
