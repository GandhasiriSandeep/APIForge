import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { audit } from "../audit/audit.js";
import { transaction } from "../db/transaction.js";
import { ApiError } from "../errors.js";
import type { Environments } from "../environments/environments.js";
import { withoutCredentials } from "../history/credentials.js";
import { teamRole, type Role } from "../teams/teams.js";
import { announceBreakingChange } from "../notifications/dispatcher.js";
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
const place = z.number().int().nullable();
export const folderChange = z.union([named, z.object({ parentId: place })]);
export const requestChange = z.union([named, z.object({ folderId: place })]);
export const newRequest = z.object({ name, folderId: z.number().int().nullable(), content: requestContent, comment });
export const newVersion = z.object({ content: requestContent, comment, isBreakingChange: z.boolean() });

type Db = Pool | PoolConnection;
const ACCESS = ["viewer", "editor", "admin"] as const;
type Collection = {
  id: number;
  name: string;
  teamId: number | null;
  teamName: string | null;
  ownerId: number | null;
  /** Whose personal collection this is. null when it is one's own or a team's. */
  ownerName: string | null;
  access: (typeof ACCESS)[number];
  canEdit: boolean;
  forkedFromId: number | null;
  /** Whether it was shared with this person directly, which they can give up. */
  canLeave: boolean;
};

/** What a team role gives in the team's own collections, as a level of ACCESS. 0 is nothing. */
function levelInTeam(role: Role | null, isCreator: boolean) {
  if (!role) return 0;
  if (role === "viewer") return 1;
  return role === "member" && !isCreator ? 2 : 3;
}

const missing = (what: string) => new ApiError(404, "not_found", `That ${what} does not exist or is not shared with you`);

const tooDeep = () => new ApiError(400, "too_deep", `Folders can be nested ${MAX_FOLDER_DEPTH} levels deep`);

/** Told about every change once it is stored. */
export type Listener = {
  changed(collectionId: number): Promise<void>;
  saved(user: User, requestId: number, version: number, content: RequestContent): Promise<void>;
};

export function createCollections(pool: Pool, environments: Environments, listener: Listener) {
  /** The one place that decides who sees which collection, and what they may do with it. */
  async function visible(db: Db, user: User, id?: number): Promise<Collection[]> {
    // `permission + 0` is its place in the ENUM, so a higher number allows more.
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT c.id, c.name, c.team_id, c.owner_user_id, c.created_by, c.forked_from, t.name AS team_name,
              COALESCE(o.display_name, o.email) AS owner_name, m.role, given.level, given.is_personal
         FROM collections c
         LEFT JOIN teams t ON t.id = c.team_id
         LEFT JOIN users o ON o.id = c.owner_user_id
         LEFT JOIN team_members m ON m.team_id = c.team_id AND m.user_id = ?
         LEFT JOIN (
           SELECT p.collection_id, MAX(IF(tm.role = 'viewer', 1, p.permission + 0)) AS level, MAX(p.user_id IS NOT NULL) AS is_personal
             FROM collection_permissions p
             LEFT JOIN team_members tm ON tm.team_id = p.team_id AND tm.user_id = ?
            WHERE p.user_id = ? OR tm.user_id IS NOT NULL
            GROUP BY p.collection_id
         ) given ON given.collection_id = c.id
        WHERE (c.owner_user_id = ? OR m.user_id IS NOT NULL OR given.level IS NOT NULL)
          ${id === undefined ? "" : "AND c.id = ?"}
        ORDER BY c.name, c.id`,
      [user.id, user.id, user.id, user.id, ...(id === undefined ? [] : [id])],
    );
    return rows.map((r) => {
      const isMine = r.owner_user_id === user.id;
      const level = Math.max(isMine ? 3 : levelInTeam(r.role, r.created_by === user.id), Number(r.level ?? 0));
      return {
        id: r.id,
        name: r.name,
        teamId: r.team_id,
        teamName: r.team_name,
        ownerId: r.owner_user_id,
        ownerName: isMine ? null : r.owner_name,
        access: ACCESS[level - 1]!,
        canEdit: level >= 2,
        forkedFromId: r.forked_from,
        canLeave: Boolean(r.is_personal),
      };
    });
  }

  async function access(db: Db, user: User, collectionId: number, need: "read" | "edit" | "admin", what = "collection") {
    const [collection] = await visible(db, user, collectionId);
    if (!collection) throw missing(what);
    if (need === "edit" && !collection.canEdit) throw new ApiError(403, "forbidden", "You can use this collection but not change it");
    if (need === "admin" && collection.access !== "admin") throw new ApiError(403, "forbidden", "Only admins of this collection can do that");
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
    await db.execute("UPDATE api_definitions SET current_version_id = ?, protocol = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [version.insertId, input.content.grpc ? "grpc" : "http", requestId]);
    return version.insertId;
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

  async function insertCollection(db: PoolConnection, user: User, name: string, teamId: number | null, description: string | null = null, metadata = {}) {
    const [result] = await db.execute<ResultSetHeader>(
      "INSERT INTO collections (team_id, owner_user_id, name, description, created_by) VALUES (?, ?, ?, ?, ?)",
      [teamId, teamId === null ? user.id : null, name, description, user.id],
    );
    await audit(db, user, { action: "collection.created", entityType: "collection", entityId: result.insertId, metadata });
    return result.insertId;
  }

  async function removeFrom(user: User, collectionId: number, table: "folders" | "api_definitions", what: "folder" | "request", id: number) {
    await transaction(pool, async (db) => {
      const [[found]] = await db.execute<RowDataPacket[]>(`SELECT name FROM ${table} WHERE id = ? FOR UPDATE`, [id]);
      if (!found) throw missing(what);
      await audit(db, user, { action: `collection.${what}_deleted`, entityType: "collection", entityId: collectionId, metadata: { [what]: found.name } });
      await db.execute(`DELETE FROM ${table} WHERE id = ?`, [id]);
    });
    await listener.changed(collectionId);
  }

  async function requireTeamEditor(user: User, teamId: number | null) {
    if (teamId === null) return;
    const role = await teamRole(pool, user, teamId);
    if (!role) throw new ApiError(404, "not_found", "You are not a member of that team");
    if (role === "viewer") throw new ApiError(403, "forbidden", "Viewers cannot add collections to a team");
  }

  /** The folders and requests of collections, without request contents. */
  async function outlines(collectionIds: number[]) {
    const [[folders], [requests]] = await Promise.all([
      pool.query<RowDataPacket[]>("SELECT id, collection_id, parent_id, name FROM folders WHERE collection_id IN (?) ORDER BY order_index, name, id", [collectionIds]),
      pool.query<RowDataPacket[]>(
        `SELECT d.id, d.collection_id, d.folder_id, d.name, v.method, v.version_number
           FROM api_definitions d JOIN api_versions v ON v.id = d.current_version_id
          WHERE d.collection_id IN (?) ORDER BY d.order_index, d.name, d.id`,
        [collectionIds],
      ),
    ]);
    const foldersOf = Map.groupBy(folders, (f) => f.collection_id as number);
    const requestsOf = Map.groupBy(requests, (r) => r.collection_id as number);
    return (id: number) => ({
      folders: (foldersOf.get(id) ?? []).map((f) => ({ id: f.id, parentId: f.parent_id, name: f.name })),
      requests: (requestsOf.get(id) ?? []).map((r) => ({ id: r.id, folderId: r.folder_id, name: r.name, method: r.method ?? "GRPC", version: r.version_number })),
    });
  }

  /**
   * For taking a copy of the newest versions, which published collections allow
   * everyone. Those who see it only for that reason get no typed credentials.
   */
  async function requireCopyable(user: User, id: number): Promise<{ name: string; clean: (content: RequestContent) => RequestContent }> {
    const [collection] = await visible(pool, user, id);
    if (collection) return { name: collection.name, clean: (content) => content };
    const [[published]] = await pool.execute<RowDataPacket[]>("SELECT name FROM collections WHERE id = ? AND is_public", [id]);
    if (!published) throw missing("collection");
    return { name: published.name, clean: (content) => withoutCredentials(content).request };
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
      const outlineOf = await outlines(collections.map((c) => c.id));
      return collections.map(({ ownerId: _ownerId, ...c }) => ({ ...c, ...outlineOf(c.id) }));
    },

    outline: async (id: number) => (await outlines([id]))(id),

    async create(user: User, { name, teamId }: z.infer<typeof newCollection>) {
      await requireTeamEditor(user, teamId);
      return { id: await transaction(pool, (db) => insertCollection(db, user, name, teamId)) };
    },

    /** All or nothing: a file that fails halfway leaves no partial collection. */
    async importFile(user: User, { teamId, file: text }: z.infer<typeof importedFile>) {
      await requireTeamEditor(user, teamId);
      const { source, collection: file } = parseImport(text);
      let folderCount = 0;
      let requestCount = 0;

      const id = await transaction(pool, async (db) => {
        const collectionId = await insertCollection(db, user, file.name, teamId, file.description, { importedFrom: source });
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
      await transaction(pool, async (db) => {
        await audit(db, user, { action: "collection.renamed", entityType: "collection", entityId: id, metadata: { to: name } });
        await db.execute("UPDATE collections SET name = ? WHERE id = ?", [name, id]);
      });
      await listener.changed(id);
    },

    async remove(user: User, id: number) {
      await access(pool, user, id, "admin");
      await transaction(pool, async (db) => {
        await audit(db, user, { action: "collection.deleted", entityType: "collection", entityId: id });
        await db.execute("DELETE FROM collections WHERE id = ?", [id]);
      });
      await listener.changed(id);
    },

    async addFolder(user: User, collectionId: number, { name, parentId }: z.infer<typeof newFolder>) {
      await access(pool, user, collectionId, "edit");
      let depth = 1;
      for (let parent = parentId; parent !== null; parent = await folderIn(pool, collectionId, parent)) depth++;
      if (depth > MAX_FOLDER_DEPTH) throw tooDeep();
      const id = await insertFolder(pool, collectionId, parentId, name);
      await listener.changed(collectionId);
      return { id };
    },

    async renameFolder(user: User, id: number, name: string) {
      const collection = await accessVia(pool, user, "folders", id, "edit");
      await pool.execute("UPDATE folders SET name = ? WHERE id = ?", [name, id]);
      await listener.changed(collection.id);
    },

    async moveFolder(user: User, id: number, parentId: number | null) {
      const collection = await accessVia(pool, user, "folders", id, "edit");
      await transaction(pool, async (db) => {
        // One move at a time, or two could each put a folder inside the other.
        await db.execute("SELECT id FROM collections WHERE id = ? FOR UPDATE", [collection.id]);
        let depth = 0;
        for (let parent = parentId; parent !== null; parent = await folderIn(db, collection.id, parent)) {
          if (parent === id) throw new ApiError(400, "inside_itself", "A folder cannot be moved into itself");
          depth++;
        }
        const [folders] = await db.execute<RowDataPacket[]>("SELECT id, parent_id FROM folders WHERE collection_id = ?", [collection.id]);
        const childrenOf = Map.groupBy(folders, (f) => f.parent_id as number | null);
        const height = (folderId: number): number => 1 + Math.max(0, ...(childrenOf.get(folderId) ?? []).map((f) => height(f.id)));
        if (depth + height(id) > MAX_FOLDER_DEPTH) throw tooDeep();
        await db.execute("UPDATE folders SET parent_id = ? WHERE id = ?", [parentId, id]);
      });
      await listener.changed(collection.id);
    },

    /** Also deletes the folders and requests inside. */
    async removeFolder(user: User, id: number) {
      const collection = await accessVia(pool, user, "folders", id, "edit");
      await removeFrom(user, collection.id, "folders", "folder", id);
    },

    getRequest,

    requireAdmin: (user: User, id: number) => access(pool, user, id, "admin"),

    /** The newest version of everything, for one of the export formats. */
    async exportFile<T>(user: User, id: number, toFile: (collection: Omit<ImportedFolder, "name"> & { name: string; description: string | null }) => T) {
      const { name, clean } = await requireCopyable(user, id);
      const [[[row]], [folders], [requests]] = await Promise.all([
        pool.execute<RowDataPacket[]>("SELECT description FROM collections WHERE id = ?", [id]),
        pool.execute<RowDataPacket[]>("SELECT id, parent_id, name FROM folders WHERE collection_id = ? ORDER BY order_index, name, id", [id]),
        pool.execute<RowDataPacket[]>(
          `SELECT d.folder_id, d.name, ${CONTENT_COLUMNS.map((c) => `v.${c}`).join(", ")}
             FROM api_definitions d JOIN api_versions v ON v.id = d.current_version_id
            WHERE d.collection_id = ? ORDER BY d.order_index, d.name, d.id`,
          [id],
        ),
      ]);
      const foldersIn = Map.groupBy(folders, (f) => f.parent_id as number | null);
      const requestsIn = Map.groupBy(requests, (r) => r.folder_id as number | null);
      const contents = (folderId: number | null): Omit<ImportedFolder, "name"> => ({
        folders: (foldersIn.get(folderId) ?? []).map((f) => ({ name: f.name, ...contents(f.id) })),
        requests: (requestsIn.get(folderId) ?? []).map((r) => ({ name: r.name, content: clean(fromColumns(r)) })),
      });
      await audit(pool, user, { action: "collection.exported", entityType: "collection", entityId: id });
      return toFile({ name, description: row?.description ?? null, ...contents(null) });
    },

    /** A copy of the newest version of everything. Later changes on either side stay there. */
    async fork(user: User, sourceId: number, { name, teamId }: z.infer<typeof newCollection>) {
      const source = await requireCopyable(user, sourceId);
      await requireTeamEditor(user, teamId);
      const id = await transaction(pool, async (db) => {
        const [[original]] = await db.execute<RowDataPacket[]>("SELECT description FROM collections WHERE id = ?", [sourceId]);
        if (!original) throw missing("collection");
        const copyId = await insertCollection(db, user, name, teamId, original.description, { forkedFrom: source.name });
        await audit(db, user, { action: "collection.forked", entityType: "collection", entityId: sourceId, metadata: { as: name } });
        await db.execute("UPDATE collections SET forked_from = ? WHERE id = ?", [sourceId, copyId]);

        const [folders] = await db.execute<RowDataPacket[]>("SELECT id, parent_id, name, order_index FROM folders WHERE collection_id = ?", [sourceId]);
        const childrenOf = Map.groupBy(folders, (f) => f.parent_id as number | null);
        const newFolderId = new Map<number, number>();
        const copyFolders = async (parentId: number | null) => {
          for (const f of childrenOf.get(parentId) ?? []) {
            const [created] = await db.execute<ResultSetHeader>("INSERT INTO folders (collection_id, parent_id, name, order_index) VALUES (?, ?, ?, ?)", [
              copyId,
              parentId === null ? null : newFolderId.get(parentId)!,
              f.name,
              f.order_index,
            ]);
            newFolderId.set(f.id, created.insertId);
            await copyFolders(f.id);
          }
        };
        await copyFolders(null);

        const [requests] = await db.execute<RowDataPacket[]>(
          `SELECT d.folder_id, d.name, d.order_index, v.version_number, ${CONTENT_COLUMNS.map((c) => `v.${c}`).join(", ")}
             FROM api_definitions d JOIN api_versions v ON v.id = d.current_version_id
            WHERE d.collection_id = ? ORDER BY d.id`,
          [sourceId],
        );
        for (const r of requests) {
          const requestId = await insertRequest(db, user, copyId, {
            name: r.name,
            folderId: r.folder_id === null ? null : newFolderId.get(r.folder_id)!,
            content: source.clean(fromColumns(r)),
            comment: `Forked from ${source.name}, version ${r.version_number}`,
          });
          if (r.order_index) await db.execute("UPDATE api_definitions SET order_index = ? WHERE id = ?", [r.order_index, requestId]);
        }
        return copyId;
      });
      return { id };
    },

    /** Fails for people who cannot open the request. */
    async liveAccess(user: User, requestId: number) {
      const { canEdit } = await accessVia(pool, user, "api_definitions", requestId, "read");
      const [[row]] = await pool.execute<RowDataPacket[]>(
        "SELECT v.version_number FROM api_definitions d JOIN api_versions v ON v.id = d.current_version_id WHERE d.id = ?",
        [requestId],
      );
      if (!row) throw missing("request");
      return { canEdit, version: row.version_number as number };
    },

    async requireReadable(user: User, requestId: number) {
      await accessVia(pool, user, "api_definitions", requestId, "read");
    },

    async addRequest(user: User, collectionId: number, input: z.infer<typeof newRequest>) {
      await access(pool, user, collectionId, "edit");
      if (input.folderId !== null) await folderIn(pool, collectionId, input.folderId);
      const id = await transaction(pool, (db) => insertRequest(db, user, collectionId, input));
      await listener.changed(collectionId);
      return getRequest(user, id);
    },

    /** Earlier versions are never changed, so two people saving at once lose nothing. */
    async addVersion(user: User, id: number, input: z.infer<typeof newVersion>) {
      await transaction(pool, async (db) => {
        await db.execute("SELECT id FROM api_definitions WHERE id = ? FOR UPDATE", [id]);
        const collection = await accessVia(db, user, "api_definitions", id, "edit");
        const [rows] = await db.execute<RowDataPacket[]>("SELECT MAX(version_number) AS latest FROM api_versions WHERE api_definition_id = ?", [id]);
        const versionId = await insertVersion(db, user, id, rows[0]!.latest + 1, input);
        if (input.isBreakingChange) await announceBreakingChange(db, collection.id, versionId);
      });
      const saved = await getRequest(user, id);
      await listener.saved(user, id, saved.version.number, saved.content);
      await listener.changed(saved.collectionId);
      return saved;
    },

    async renameRequest(user: User, id: number, name: string) {
      const collection = await accessVia(pool, user, "api_definitions", id, "edit");
      await pool.execute("UPDATE api_definitions SET name = ? WHERE id = ?", [name, id]);
      await listener.changed(collection.id);
    },

    async moveRequest(user: User, id: number, folderId: number | null) {
      const collection = await accessVia(pool, user, "api_definitions", id, "edit");
      if (folderId !== null) await folderIn(pool, collection.id, folderId);
      await pool.execute("UPDATE api_definitions SET folder_id = ? WHERE id = ?", [folderId, id]);
      await listener.changed(collection.id);
    },

    /** Also deletes every version. */
    async removeRequest(user: User, id: number) {
      const collection = await accessVia(pool, user, "api_definitions", id, "edit");
      await removeFrom(user, collection.id, "api_definitions", "request", id);
    },
  };
}
export type Collections = ReturnType<typeof createCollections>;
