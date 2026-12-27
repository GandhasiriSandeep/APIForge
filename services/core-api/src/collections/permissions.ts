import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { audit } from "../audit/audit.js";
import { transaction } from "../db/transaction.js";
import { ApiError } from "../errors.js";
import { teamRole } from "../teams/teams.js";
import type { User } from "../users/users.js";
import type { Collections } from "./collections.js";

const permission = z.enum(["viewer", "editor", "admin"]);
export const newPermission = z.union([z.object({ email: z.email(), permission }), z.object({ teamId: z.number().int(), permission })]);

type Db = Pool | PoolConnection;

/** Gives people and teams access to a single collection, on top of what its own team gives. */
export function createPermissions(pool: Pool, collections: Collections) {
  async function list(db: Db, collectionId: number) {
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT p.id, IF(p.team_id IS NULL, 'user', 'team') AS kind, COALESCE(t.name, u.display_name, u.email) AS name, u.email, p.team_id AS teamId, p.permission
         FROM collection_permissions p
         LEFT JOIN teams t ON t.id = p.team_id
         LEFT JOIN users u ON u.id = p.user_id
        WHERE p.collection_id = ? ORDER BY kind, name, p.id`,
      [collectionId],
    );
    return rows;
  }

  async function findUser(db: Db, email: string) {
    const [rows] = await db.execute<RowDataPacket[]>("SELECT id FROM users WHERE email = ?", [email]);
    if (!rows[0]) throw new ApiError(404, "unknown_user", `${email} has not used APIForge yet. Ask them to sign in once, then share it with them.`);
    return rows[0].id as number;
  }

  async function remove(user: User, collectionId: number, column: "id" | "user_id", value: number) {
    await transaction(pool, async (db) => {
      const [rows] = await db.execute<RowDataPacket[]>(
        `SELECT id, user_id AS userId, team_id AS teamId, permission FROM collection_permissions WHERE collection_id = ? AND ${column} = ? FOR UPDATE`,
        [collectionId, value],
      );
      if (!rows[0]) throw new ApiError(404, "not_found", "That permission does not exist");
      const { id, ...metadata } = rows[0];
      await db.execute("DELETE FROM collection_permissions WHERE id = ?", [id]);
      await audit(db, user, { action: "collection.unshared", entityType: "collection", entityId: collectionId, metadata });
    });
  }

  return {
    async list(user: User, collectionId: number) {
      await collections.requireAdmin(user, collectionId);
      return list(pool, collectionId);
    },

    /** Someone who already has a permission gets the new one instead. */
    async grant(user: User, collectionId: number, input: z.infer<typeof newPermission>) {
      const collection = await collections.requireAdmin(user, collectionId);
      await transaction(pool, async (db) => {
        let userId: number | null = null;
        let teamId: number | null = null;
        if ("email" in input) {
          userId = await findUser(db, input.email);
          if (userId === collection.ownerId) throw new ApiError(409, "already_owner", "This collection already belongs to that person");
        } else {
          teamId = input.teamId;
          // Naming other teams would tell people which ones exist.
          if (!(await teamRole(db, user, teamId))) throw new ApiError(404, "not_found", "You can only share with teams that you are in");
          if (teamId === collection.teamId) throw new ApiError(409, "already_owner", "This collection already belongs to that team");
        }
        await db.execute(
          `INSERT INTO collection_permissions (collection_id, team_id, user_id, permission, granted_by) VALUES (?, ?, ?, ?, ?) AS new
           ON DUPLICATE KEY UPDATE permission = new.permission, granted_by = new.granted_by, granted_at = CURRENT_TIMESTAMP`,
          [collectionId, teamId, userId, input.permission, user.id],
        );
        const metadata = { userId, teamId, permission: input.permission };
        await audit(db, user, { action: "collection.shared", entityType: "collection", entityId: collectionId, metadata });
      });
      return list(pool, collectionId);
    },

    async revoke(user: User, collectionId: number, permissionId: number) {
      await collections.requireAdmin(user, collectionId);
      await remove(user, collectionId, "id", permissionId);
    },

    /** Gives up one's own access. */
    async leave(user: User, collectionId: number) {
      await remove(user, collectionId, "user_id", user.id);
    },
  };
}
export type Permissions = ReturnType<typeof createPermissions>;
