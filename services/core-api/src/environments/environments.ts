import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { isDuplicateKey } from "../db/errors.js";
import { ApiError } from "../errors.js";
import { teamRole } from "../teams/teams.js";
import { audit } from "../audit/audit.js";
import { transaction } from "../db/transaction.js";
import type { Variable } from "../runs/resolve.js";
import type { User } from "../users/users.js";
import type { SecretBox } from "./secret-box.js";

type Scope = "personal" | "team" | "global";
type Environment = {
  id: number;
  name: string;
  scope: Scope;
  teamId: number | null;
  teamName: string | null;
  canEdit: boolean;
  /** `value` is null for a secret: secrets are written, never read back. */
  variables: { id: number; key: string; value: string | null; isSecret: boolean }[];
};

const name = z.string().trim().min(1).max(255);

export const newEnvironment = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("personal"), name }),
  z.object({ scope: z.literal("team"), name, teamId: z.number().int() }),
  z.object({ scope: z.literal("global"), name }),
]);

export const environmentContent = z.object({
  name,
  variables: z
    .array(
      z.object({
        id: z.number().int().optional(),
        key: z.string().max(255).regex(/^[\w.-]+$/, "Use only letters, digits, _, . and - in a variable name"),
        /** Left out to keep the stored value of a secret, found by `id`. */
        value: z.string().max(10_000).optional(),
        isSecret: z.boolean(),
      }),
    )
    .max(500)
    .refine((list) => new Set(list.map((v) => v.key)).size === list.length, "Each variable name can be used once"),
});

const secretContext = (environmentId: number) => `environment:${environmentId}`;
const cannotEdit = () => new ApiError(403, "forbidden", "You can use this environment but not change it");
const notFound = () => new ApiError(404, "not_found", "That environment does not exist or is not shared with you");

export function createEnvironments(pool: Pool, secrets: SecretBox) {
  /** The one place that decides who sees which environment. */
  async function visible(db: Pool | PoolConnection, user: User, id?: number): Promise<Omit<Environment, "variables">[]> {
    const [rows] = await db.execute<RowDataPacket[]>(
      `SELECT e.id, e.name, e.scope, e.team_id, t.name AS team_name, m.role
         FROM environments e
         LEFT JOIN teams t ON t.id = e.team_id
         LEFT JOIN team_members m ON m.team_id = e.team_id AND m.user_id = ?
        WHERE (e.scope = 'global' OR e.user_id = ? OR m.user_id IS NOT NULL)
          ${id === undefined ? "" : "AND e.id = ?"}
        ORDER BY e.name, e.id`,
      id === undefined ? [user.id, user.id] : [user.id, user.id, id],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      scope: r.scope,
      teamId: r.team_id,
      teamName: r.team_name,
      canEdit: r.scope === "global" ? user.isPlatformAdmin : r.scope === "personal" || r.role !== "viewer",
    }));
  }

  async function editable(db: Pool | PoolConnection, user: User, id: number) {
    const [environment] = await visible(db, user, id);
    if (!environment) throw notFound();
    if (!environment.canEdit) throw cannotEdit();
  }

  async function storedVariables(db: Pool | PoolConnection, environmentIds: number[]) {
    if (environmentIds.length === 0) return [];
    const [rows] = await db.query<RowDataPacket[]>(
      "SELECT id, environment_id, var_key, var_value, is_secret FROM environment_variables WHERE environment_id IN (?) ORDER BY id",
      [environmentIds],
    );
    return rows.map((r) => ({
      id: r.id as number,
      environmentId: r.environment_id as number,
      key: r.var_key as string,
      stored: (r.var_value ?? "") as string,
      isSecret: Boolean(r.is_secret),
    }));
  }

  async function withVariables(environments: Omit<Environment, "variables">[]): Promise<Environment[]> {
    const variables = await storedVariables(pool, environments.map((e) => e.id));
    return environments.map((e) => ({
      ...e,
      variables: variables
        .filter((v) => v.environmentId === e.id)
        .map(({ id, key, stored, isSecret }) => ({ id, key, value: isSecret ? null : stored, isSecret })),
    }));
  }

  async function get(user: User, id: number): Promise<Environment> {
    const [environment] = await withVariables(await visible(pool, user, id));
    if (!environment) throw notFound();
    return environment;
  }

  async function insert(db: PoolConnection, user: User, scope: Environment["scope"], teamId: number | null, name: string) {
    const [result] = await db.execute<ResultSetHeader>("INSERT INTO environments (scope, team_id, user_id, name) VALUES (?, ?, ?, ?)", [
      scope,
      teamId,
      scope === "personal" ? user.id : null,
      name,
    ]);
    await audit(db, user, { action: "environment.created", entityType: "environment", entityId: result.insertId });
    return result.insertId;
  }

  /** Records which variables a save changes, without their values. */
  async function auditChange(db: PoolConnection, user: User, id: number, next: z.infer<typeof environmentContent>, before: { key: string; stored: string; isSecret: boolean }[]) {
    const [[current]] = await db.execute<RowDataPacket[]>("SELECT name FROM environments WHERE id = ?", [id]);
    const previous = new Map(before.map((v) => [v.key, v]));
    const keys = new Set(next.variables.map((v) => v.key));
    // A secret arrives without a value unless someone typed a new one.
    const isChanged = (v: (typeof next.variables)[number], old: { stored: string; isSecret: boolean }) =>
      v.isSecret !== old.isSecret || (v.value !== undefined && (v.isSecret || v.value !== old.stored));
    const renamedTo = current?.name === next.name ? undefined : next.name;
    const added = next.variables.filter((v) => !previous.has(v.key)).map((v) => v.key);
    const changed = next.variables.filter((v) => previous.has(v.key) && isChanged(v, previous.get(v.key)!)).map((v) => v.key);
    const removed = before.filter((v) => !keys.has(v.key)).map((v) => v.key);
    if (renamedTo === undefined && added.length + changed.length + removed.length === 0) return;
    await audit(db, user, { action: "environment.changed", entityType: "environment", entityId: id, metadata: { renamedTo, added, changed, removed } });
  }

  return {
    list: async (user: User) => withVariables(await visible(pool, user)),

    async create(user: User, input: z.infer<typeof newEnvironment>): Promise<Environment> {
      if (input.scope === "global" && !user.isPlatformAdmin) {
        throw new ApiError(403, "forbidden", "Only platform administrators can create the global environment");
      }
      if (input.scope === "team") {
        const role = await teamRole(pool, user, input.teamId);
        if (!role) throw new ApiError(404, "not_found", "You are not a member of that team");
        if (role === "viewer") throw new ApiError(403, "forbidden", "Viewers cannot add environments to a team");
      }
      try {
        const teamId = input.scope === "team" ? input.teamId : null;
        const id = await transaction(pool, (db) => insert(db, user, input.scope, teamId, input.name));
        return await get(user, id);
      } catch (err) {
        if (isDuplicateKey(err)) throw new ApiError(409, "already_exists", "There is already a global environment", { cause: err });
        throw err;
      }
    },

    /** Adds an environment with variables, as part of a larger change. The caller has checked that `user` may. */
    async insertFilled(
      db: PoolConnection,
      user: User,
      { name, teamId, variables }: { name: string; teamId: number | null; variables: { key: string; value: string; isSecret: boolean }[] },
    ) {
      const id = await insert(db, user, teamId === null ? "personal" : "team", teamId, name);
      const rows = variables.map((v) => [id, v.key, toStored(v, undefined, id), v.isSecret]);
      await db.query("INSERT INTO environment_variables (environment_id, var_key, var_value, is_secret) VALUES ?", [rows]);
    },

    /** Replaces the name and all variables. The last save wins. */
    async save(user: User, id: number, content: z.infer<typeof environmentContent>): Promise<Environment> {
      await transaction(pool, async (connection) => {
        await connection.execute("SELECT id FROM environments WHERE id = ? FOR UPDATE", [id]);
        await editable(connection, user, id);

        const before = new Map((await storedVariables(connection, [id])).map((v) => [v.id, v]));
        const rows = content.variables.map((v) => {
          const previous = v.id === undefined ? undefined : before.get(v.id);
          return [previous?.id ?? null, id, v.key, toStored(v, previous, id), v.isSecret];
        });

        await auditChange(connection, user, id, content, [...before.values()]);

        // Delete and insert again, so that two names can be swapped in one save.
        await connection.execute("DELETE FROM environment_variables WHERE environment_id = ?", [id]);
        if (rows.length) {
          await connection.query("INSERT INTO environment_variables (id, environment_id, var_key, var_value, is_secret) VALUES ?", [rows]);
        }
        await connection.execute("UPDATE environments SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", [content.name, id]);
      });
      return get(user, id);
    },

    async remove(user: User, id: number) {
      await editable(pool, user, id);
      await transaction(pool, async (db) => {
        await audit(db, user, { action: "environment.deleted", entityType: "environment", entityId: id });
        await db.execute("DELETE FROM environments WHERE id = ?", [id]);
      });
    },

    /**
     * The variables for one request, secrets included. The personal environment
     * wins over the team one, and that wins over the global one.
     */
    async variablesFor(user: User, chosenIds: { personalId: number | null; teamId: number | null }): Promise<{ variables: Map<string, Variable>; active: ActiveEnvironment[] }> {
      const environments = await visible(pool, user);
      const order = [environments.find((e) => e.scope === "global")];
      for (const [scope, id] of [["team", chosenIds.teamId], ["personal", chosenIds.personalId]] as const) {
        if (id === null) continue;
        const chosen = environments.find((e) => e.id === id && e.scope === scope);
        if (!chosen) throw notFound();
        order.push(chosen);
      }

      const active = order.filter((e) => e !== undefined);
      const ids = active.map((e) => e.id);
      const stored = await storedVariables(pool, ids);
      const variables = new Map<string, Variable>();
      for (const id of ids) {
        for (const v of stored.filter((s) => s.environmentId === id)) {
          const value = v.isSecret ? secrets.open(v.stored, secretContext(id)) : v.stored;
          variables.set(v.key, { key: v.key, value, isSecret: v.isSecret, environmentId: id });
        }
      }
      return { variables, active: active.map(({ scope, name }) => ({ scope, name })) };
    },
  };

  function toStored(
    variable: { key: string; value?: string; isSecret: boolean },
    previous: { stored: string; isSecret: boolean } | undefined,
    environmentId: number,
  ) {
    if (variable.value !== undefined) {
      return variable.isSecret ? secrets.seal(variable.value, secretContext(environmentId)) : variable.value;
    }
    if (variable.isSecret && previous?.isSecret) return previous.stored;
    throw new ApiError(400, "invalid_request", `Enter a value for "${variable.key}"`);
  }
}
export type ActiveEnvironment = { scope: "personal" | "team" | "global"; name: string };
export type Environments = ReturnType<typeof createEnvironments>;
