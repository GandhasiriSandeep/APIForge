import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { ApiError } from "../errors.js";
import type { User } from "../users/users.js";
import type { Collections } from "./collections.js";
import { CONTENT_COLUMNS, fromColumns } from "./content.js";

export const newComment = z.object({ body: z.string().trim().min(1).max(5000) });

const toIso = (seconds: unknown) => new Date(Number(seconds) * 1000).toISOString();

/** Reading a request's history, and talking about it. Anyone who can open the request can do both. */
export function createVersions(pool: Pool, collections: Collections) {
  async function findVersion(user: User, requestId: number, number: number) {
    await collections.requireReadable(user, requestId);
    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT id, ${CONTENT_COLUMNS.join(", ")} FROM api_versions WHERE api_definition_id = ? AND version_number = ?`,
      [requestId, number],
    );
    if (!rows[0]) throw new ApiError(404, "not_found", "That version does not exist");
    return rows[0];
  }

  return {
    async list(user: User, requestId: number) {
      await collections.requireReadable(user, requestId);
      const [rows] = await pool.execute<RowDataPacket[]>(
        `SELECT v.version_number, v.change_comment, v.is_breaking_change, UNIX_TIMESTAMP(v.created_at) AS created_sec,
                COALESCE(u.display_name, u.email) AS author,
                (SELECT COUNT(*) FROM version_comments c WHERE c.api_version_id = v.id) AS comment_count
           FROM api_versions v JOIN users u ON u.id = v.created_by
          WHERE v.api_definition_id = ? ORDER BY v.version_number DESC`,
        [requestId],
      );
      return rows.map((r) => ({
        number: r.version_number,
        comment: r.change_comment,
        isBreakingChange: Boolean(r.is_breaking_change),
        createdBy: r.author,
        createdAt: toIso(r.created_sec),
        commentCount: r.comment_count,
      }));
    },

    async get(user: User, requestId: number, number: number) {
      const version = await findVersion(user, requestId, number);
      const [comments] = await pool.execute<RowDataPacket[]>(
        `SELECT c.id, c.body, c.user_id, UNIX_TIMESTAMP(c.created_at) AS created_sec, COALESCE(u.display_name, u.email) AS author
           FROM version_comments c JOIN users u ON u.id = c.user_id
          WHERE c.api_version_id = ? ORDER BY c.id`,
        [version.id],
      );
      return {
        number,
        content: fromColumns(version),
        comments: comments.map((c) => ({ id: c.id, body: c.body, author: c.author, isMine: c.user_id === user.id, createdAt: toIso(c.created_sec) })),
      };
    },

    async addComment(user: User, requestId: number, number: number, body: string) {
      const version = await findVersion(user, requestId, number);
      const [result] = await pool.execute<ResultSetHeader>("INSERT INTO version_comments (api_version_id, user_id, body) VALUES (?, ?, ?)", [version.id, user.id, body]);
      return { id: result.insertId };
    },

    async removeComment(user: User, requestId: number, number: number, commentId: number) {
      const version = await findVersion(user, requestId, number);
      const [result] = await pool.execute<ResultSetHeader>("DELETE FROM version_comments WHERE id = ? AND api_version_id = ? AND user_id = ?", [
        commentId,
        version.id,
        user.id,
      ]);
      if (result.affectedRows === 0) throw new ApiError(404, "not_found", "That comment does not exist or is not yours");
    },
  };
}
export type Versions = ReturnType<typeof createVersions>;
