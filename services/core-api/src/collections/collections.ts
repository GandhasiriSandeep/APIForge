import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { transaction } from "../db/transaction.js";
import { ApiError } from "../errors.js";
import type { Environments } from "../environments/environments.js";
import { teamRole } from "../teams/teams.js";
import type { User } from "../users/users.js";
import { MAX_FOLDER_DEPTH } from "./limits.js";
import { parseImport } from "./import-file.js";
import type { ImportedFolder } from "./imported.js";
import { CONTENT_COLUMNS, fromColumns, requestContent, toColumns, type RequestContent } from "./content.js";

const name = z.string().trim().min(1).max(255);
const comment = z.string().trim().min(1, "Say what changed").max(5000);

export const named = z.object({ name });
export const newCollection = z.object({ name, teamId: z.number().int().nullable() });
export const importedFile = z.object({ teamId: z.number().int().nullable(), file: z.string().max(10_000_000, "A file can have up to 10 MB") });
export const newFolder = z.object({ name, parentId: z.number().int().nullable() });
export const newRequest = z.object({ name, folderId: z.number().int().nullable(), content: requestContent, comment });
export const newVersion = z.object({ content: requestContent, comment, isBreakingChange: z.boolean() });

type Db = Pool | PoolConnection;
type Collection = { id: number; name: string; teamId: number | null; teamName: string | null; canEdit: boolean };

const missing = (what: string) => new ApiError(404, "not_found", `That ${what} does not exist or is not shared with you`);

export function createCollections(pool: Pool, environments: Environments) {
  /** The one place that decides who sees which collection. */
  async function visible(db: Db, user: User, id?: number): Promise<Collection[]> {
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT c.id, c.name, c.team_id, t.name AS team_name, m.role
         FROM collections c
         LEFT JOIN teams t ON t.id = c.team_id
         LEFT JOIN team_members m ON m.team_id = c.team_id AND m.user_id = ?
        WHERE (c.owner_user_id = ? OR m.user_id IS NOT NULL)
          ${id === undefined ? "" : "AND c.id = ?"}
        ORDER BY c.name, c.id`,
      id === undefined ? [user.id, user.id] : [user.id, user.id, id],
    );
    return rows.map((r) => ({ id: r.id, name: r.name, teamId: r.team_id, teamName: r.team_name, canEdit: r.team_id === null || r.role !== "viewer" }));
  }

  async function access(db: Db, user: User, collectionId: number, need: "read" | "edit", what = "collection") {
    const [collection] = await visible(db, user, collectionId);
    if (!collection) throw missing(what);
    if (need === "edit" && !collection.canEdit) throw new ApiError(403, "forbidden", "You can use this collection but not change it");
    return collection;
  }

  /** Checks access to the collection that a folder or request is in. */
  async function accessVia(db: Db, user: User, table: "folders" | "api_definitions", id: number, need: "read" | "edit") {
    const what = table === "folders" ? "folder" : "request";
    const [rows] = await db.execute<RowDataPacket[]>(`SELECT collection_id FROM ${table} WHERE id = ?`, [id]);
    if (!rows[0]) throw missing(what);
    return access(db, user, rows[0].collection_id, need, what);
  }

  async function folderIn(db: Db, collectionId: number, folderId: number) {
    const [rows] = await db.execute<RowDataPacket[]>("SELECT parent_id FROM folders WHERE id = ? AND collection_id = ?", [folderId, collectionId]);
    if (!rows[0]) throw missing("folder");
    return rows[0].parent_id as number | null;
  }

  async function insertVersion(db: PoolConnection, user: User, requestId: number, number: number, input: { content: RequestContent; comment: string; isBreakingChange: boolean }) {
    const columns = ["api_definition_id", "version_number", "change_comment", "is_breaking_change", "created_by", ...CONTENT_COLUMNS];
    const [version] = await db.execute<ResultSetHeader>(
      `INSERT INTO api_versions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      [requestId, number, input.comment, input.isBreakingChange, user.id, ...toColumns(input.content)],
    );
    await db.execute("UPDATE api_definitions SET current_version_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [version.insertId, requestId]);
  }

  async function insertRequest(db: PoolConnection, user: User, collectionId: number, input: z.infer<typeof newRequest>) {
    const [definition] = await db.execute<ResultSetHeader>("INSERT INTO api_definitions (collection_id, folder_id, name, created_by) VALUES (?, ?, ?, ?)", [
      collectionId,
      input.folderId,
      input.name,
      user.id,
    ]);
    await insertVersion(db, user, definition.insertId, 1, { ...input, isBreakingChange: false });
    return definition.insertId;
  }

  async function insertFolder(db: Db, collectionId: number, parentId: number | null, name: string) {
    const [result] = await db.execute<ResultSetHeader>("INSERT INTO folders (collection_id, parent_id, name) VALUES (?, ?, ?)", [collectionId, parentId, name]);
    return result.insertId;
  }

  async function insertCollection(db: Db, user: User, name: string, teamId: number | null, description: string | null = null) {
    const [result] = await db.execute<ResultSetHeader>(
      "INSERT INTO collections (team_id, owner_user_id, name, description, created_by) VALUES (?, ?, ?, ?, ?)",
      [teamId, teamId === null ? user.id : null, name, description, user.id],
    );
    return result.insertId;
  }

  async function requireTeamEditor(user: User, teamId: number | null) {
    if (teamId === null) return;
    const role = await teamRole(pool, user, teamId);
    if (!role) throw new ApiError(404, "not_found", "You are not a member of that team");
    if (role === "viewer") throw new ApiError(403, "forbidden", "Viewers cannot add collections to a team");
  }

  async function getRequest(user: User, id: number) {
    const collection = await accessVia(pool, user, "api_definitions", id, "read");
    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT d.name, v.version_number, v.change_comment, v.is_breaking_change, UNIX_TIMESTAMP(v.created_at) AS created_sec,
              COALESCE(u.display_name, u.email) AS author, ${CONTENT_COLUMNS.map((c) => `v.${c}`).join(", ")}
         FROM api_definitions d
         JOIN api_versions v ON v.id = d.current_version_id
         JOIN users u ON u.id = v.created_by
        WHERE d.id = ?`,
      [id],
    );
    const found = rows[0];
    if (!found) throw missing("request");
    return {
      id,
      collectionId: collection.id,
      name: found.name as string,
      canEdit: collection.canEdit,
      content: fromColumns(found),
      version: {
        number: found.version_number as number,
        comment: found.change_comment as string,
        isBreakingChange: Boolean(found.is_breaking_change),
        createdBy: found.author as string,
        createdAt: new Date(Number(found.created_sec) * 1000).toISOString(),
      },
    };
  }

  return {
    /** Everything the sidebar shows: collections with their folders and requests, without request contents. */
    async tree(user: User) {
      const collections = await visible(pool, user);
      if (collections.length === 0) return [];
      const ids = [collections.map((c) => c.id)];
      const [[folders], [requests]] = await Promise.all([
        pool.query<RowDataPacket[]>("SELECT id, collection_id, parent_id, name FROM folders WHERE collection_id IN (?) ORDER BY order_index, name, id", ids),
        pool.query<RowDataPacket[]>(
          `SELECT d.id, d.collection_id, d.folder_id, d.name, v.method, v.version_number
             FROM api_definitions d JOIN api_versions v ON v.id = d.current_version_id
            WHERE d.collection_id IN (?) ORDER BY d.order_index, d.name, d.id`,
          ids,
        ),
      ]);
      const foldersOf = Map.groupBy(folders, (f) => f.collection_id as number);
      const requestsOf = Map.groupBy(requests, (r) => r.collection_id as number);
      return collections.map((c) => ({
        ...c,
        folders: (foldersOf.get(c.id) ?? []).map((f) => ({ id: f.id, parentId: f.parent_id, name: f.name })),
        requests: (requestsOf.get(c.id) ?? []).map((r) => ({ id: r.id, folderId: r.folder_id, name: r.name, method: r.method, version: r.version_number })),
      }));
    },

    async create(user: User, { name, teamId }: z.infer<typeof newCollection>) {
      await requireTeamEditor(user, teamId);
      return { id: await insertCollection(pool, user, name, teamId) };
    },

    /** All or nothing: a file that fails halfway leaves no partial collection. */
    async importFile(user: User, { teamId, file: text }: z.infer<typeof importedFile>) {
      await requireTeamEditor(user, teamId);
      const { source, collection: file } = parseImport(text);
      let folderCount = 0;
      let requestCount = 0;

      const id = await transaction(pool, async (db) => {
        const collectionId = await insertCollection(db, user, file.name, teamId, file.description);
        const fill = async (parentId: number | null, { folders, requests }: Omit<ImportedFolder, "name">) => {
          for (const { name, content } of requests) {
            await insertRequest(db, user, collectionId, { name, folderId: parentId, content, comment: `Imported from ${source}` });
            requestCount++;
          }
          for (const folder of folders) {
            folderCount++;
            await fill(await insertFolder(db, collectionId, parentId, folder.name), folder);
          }
        };
        await fill(null, file);
        if (file.variables.length) await environments.insertFilled(db, user, { name: file.name, teamId, variables: file.variables });
        return collectionId;
      });
      return { id, name: file.name, folderCount, requestCount, environmentName: file.variables.length ? file.name : null, warnings: file.warnings };
    },

    async rename(user: User, id: number, name: string) {
      await access(pool, user, id, "edit");
      await pool.execute("UPDATE collections SET name = ? WHERE id = ?", [name, id]);
    },

    async remove(user: User, id: number) {
      await access(pool, user, id, "edit");
      await pool.execute("DELETE FROM collections WHERE id = ?", [id]);
    },

    async addFolder(user: User, collectionId: number, { name, parentId }: z.infer<typeof newFolder>) {
      await access(pool, user, collectionId, "edit");
      let depth = 1;
      for (let parent = parentId; parent !== null; parent = await folderIn(pool, collectionId, parent)) depth++;
      if (depth > MAX_FOLDER_DEPTH) throw new ApiError(400, "too_deep", `Folders can be nested ${MAX_FOLDER_DEPTH} levels deep`);
      return { id: await insertFolder(pool, collectionId, parentId, name) };
    },

    async renameFolder(user: User, id: number, name: string) {
      await accessVia(pool, user, "folders", id, "edit");
      await pool.execute("UPDATE folders SET name = ? WHERE id = ?", [name, id]);
    },

    /** Also deletes the folders and requests inside. */
    async removeFolder(user: User, id: number) {
      await accessVia(pool, user, "folders", id, "edit");
      await pool.execute("DELETE FROM folders WHERE id = ?", [id]);
    },

    getRequest,

    async requireReadable(user: User, requestId: number) {
      await accessVia(pool, user, "api_definitions", requestId, "read");
    },

    async addRequest(user: User, collectionId: number, input: z.infer<typeof newRequest>) {
      await access(pool, user, collectionId, "edit");
      if (input.folderId !== null) await folderIn(pool, collectionId, input.folderId);
      const id = await transaction(pool, (db) => insertRequest(db, user, collectionId, input));
      return getRequest(user, id);
    },

    /** Earlier versions are never changed, so two people saving at once lose nothing. */
    async addVersion(user: User, id: number, input: z.infer<typeof newVersion>) {
      await transaction(pool, async (db) => {
        await db.execute("SELECT id FROM api_definitions WHERE id = ? FOR UPDATE", [id]);
        await accessVia(db, user, "api_definitions", id, "edit");
        const [rows] = await db.execute<RowDataPacket[]>("SELECT MAX(version_number) AS latest FROM api_versions WHERE api_definition_id = ?", [id]);
        await insertVersion(db, user, id, rows[0]!.latest + 1, input);
      });
      return getRequest(user, id);
    },

    async renameRequest(user: User, id: number, name: string) {
      await accessVia(pool, user, "api_definitions", id, "edit");
      await pool.execute("UPDATE api_definitions SET name = ? WHERE id = ?", [name, id]);
    },

    /** Also deletes every version. */
    async removeRequest(user: User, id: number) {
      await accessVia(pool, user, "api_definitions", id, "edit");
      await pool.execute("DELETE FROM api_definitions WHERE id = ?", [id]);
    },
  };
}
export type Collections = ReturnType<typeof createCollections>;
