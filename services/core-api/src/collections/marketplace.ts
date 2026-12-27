import type { Pool, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { audit } from "../audit/audit.js";
import { transaction } from "../db/transaction.js";
import { ApiError } from "../errors.js";
import { withoutCredentials } from "../history/credentials.js";
import type { User } from "../users/users.js";
import type { Collections } from "./collections.js";
import { CONTENT_COLUMNS, fromColumns } from "./content.js";

export const search = z.object({ q: z.string().trim().max(255).default("") });
export const publication = z.object({ description: z.string().trim().max(5000).nullable() });

const PAGE = 100;
const missing = () => new ApiError(404, "not_found", "That is not in the marketplace");

/**
 * Collections that their admins opened to everyone who is signed in. Only the
 * newest versions are shown: earlier ones and comments were not written for everyone.
 */
export function createMarketplace(pool: Pool, collections: Collections) {
  const listing = `SELECT c.id, c.name, c.description, COALESCE(t.name, u.display_name, u.email) AS owner
                     FROM collections c
                     LEFT JOIN teams t ON t.id = c.team_id
                     LEFT JOIN users u ON u.id = c.owner_user_id
                    WHERE c.is_public`;

  return {
    async list({ q }: z.infer<typeof search>) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT l.*, (SELECT COUNT(*) FROM api_definitions d WHERE d.collection_id = l.id) AS requestCount
           FROM (${listing}) l
          WHERE CONCAT_WS('\\n', l.name, l.description, l.owner) LIKE ? ORDER BY l.name, l.id LIMIT ${PAGE + 1}`,
        [`%${q.replace(/[\\%_]/g, "\\$&")}%`],
      );
      return { collections: rows.slice(0, PAGE), hasMore: rows.length > PAGE };
    },

    async get(id: number) {
      const [[found]] = await pool.execute<RowDataPacket[]>(`${listing} AND c.id = ?`, [id]);
      if (!found) throw missing();
      return { ...found, ...(await collections.outline(id)) };
    },

    async getRequest(id: number) {
      const [[found]] = await pool.execute<RowDataPacket[]>(
        `SELECT d.name, ${CONTENT_COLUMNS.map((c) => `v.${c}`).join(", ")}
           FROM api_definitions d
           JOIN collections c ON c.id = d.collection_id
           JOIN api_versions v ON v.id = d.current_version_id
          WHERE d.id = ? AND c.is_public`,
        [id],
      );
      if (!found) throw missing();
      return { name: found.name as string, content: withoutCredentials(fromColumns(found)).request };
    },

    async publicationOf(user: User, id: number) {
      await collections.requireAdmin(user, id);
      const [[found]] = await pool.execute<RowDataPacket[]>("SELECT is_public, description FROM collections WHERE id = ?", [id]);
      return { isPublic: Boolean(found?.is_public), description: (found?.description ?? null) as string | null };
    },

    /** Also changes the description of a collection that is already published. */
    async publish(user: User, id: number, { description }: z.infer<typeof publication>) {
      await collections.requireAdmin(user, id);
      await transaction(pool, async (db) => {
        await db.execute("UPDATE collections SET is_public = TRUE, description = ? WHERE id = ?", [description || null, id]);
        await audit(db, user, { action: "collection.published", entityType: "collection", entityId: id, metadata: {} });
      });
    },

    async unpublish(user: User, id: number) {
      await collections.requireAdmin(user, id);
      await transaction(pool, async (db) => {
        await db.execute("UPDATE collections SET is_public = FALSE WHERE id = ?", [id]);
        await audit(db, user, { action: "collection.unpublished", entityType: "collection", entityId: id, metadata: {} });
      });
    },
  };
}
export type Marketplace = ReturnType<typeof createMarketplace>;
