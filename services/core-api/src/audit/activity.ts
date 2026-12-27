import type { Pool, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { ApiError } from "../errors.js";
import type { Teams } from "../teams/teams.js";
import type { User } from "../users/users.js";

const PAGE_SIZE = 50;

/** Secrets are used with nearly every request, which would bury the changes. */
export const activityPage = z.object({ before: z.coerce.number().int().optional(), show: z.enum(["changes", "secrets"]).default("changes") });
type Page = z.infer<typeof activityPage>;

/** Reading the audit log. */
export function createActivity(pool: Pool, teams: Teams) {
  async function read(teamId: number | null, { before, show }: Page) {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT a.id, a.action, a.actor_id, a.entity_name, a.metadata, UNIX_TIMESTAMP(a.created_at) AS created_sec, COALESCE(u.display_name, u.email) AS actor
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.action ${show === "secrets" ? "=" : "<>"} 'secret.used'
          ${teamId === null ? "" : "AND a.team_id = ?"} ${before === undefined ? "" : "AND a.id < ?"}
        ORDER BY a.id DESC LIMIT ${PAGE_SIZE + 1}`,
      [teamId, before].filter((v) => typeof v === "number"),
    );
    const entries = rows.slice(0, PAGE_SIZE);
    const [people, teamNames] = await Promise.all([
      namesOf("SELECT id, COALESCE(display_name, email) AS name FROM users WHERE id IN (?)", entries.map((e) => e.metadata?.userId)),
      namesOf("SELECT id, name FROM teams WHERE id IN (?)", entries.map((e) => e.metadata?.teamId)),
    ]);

    return {
      entries: entries.map((e) => {
        const { userId, teamId: otherTeam, channelId: _channelId, ...details } = e.metadata ?? {};
        if (userId) details.person = people.get(userId) ?? null;
        if (userId && userId === e.actor_id) details.self = true;
        if (otherTeam) details.team = teamNames.get(otherTeam) ?? null;
        return { id: e.id as number, at: new Date(Number(e.created_sec) * 1000), action: e.action as string, actor: e.actor as string | null, subject: e.entity_name as string | null, details };
      }),
      nextBefore: rows.length > PAGE_SIZE ? (entries.at(-1)!.id as number) : null,
    };
  }

  async function namesOf(sql: string, ids: unknown[]) {
    const known = [...new Set(ids.filter((id) => typeof id === "number"))];
    if (known.length === 0) return new Map<number, string>();
    const [rows] = await pool.query<RowDataPacket[]>(sql, [known]);
    return new Map(rows.map((r) => [r.id as number, r.name as string]));
  }

  return {
    async ofTeam(user: User, teamId: number, page: Page) {
      await teams.requireManager(user, teamId);
      return read(teamId, page);
    },

    async ofEveryone(user: User, page: Page) {
      if (!user.isPlatformAdmin) throw new ApiError(403, "forbidden", "Only platform administrators can see all activity");
      return read(null, page);
    },
  };
}
export type Activity = ReturnType<typeof createActivity>;
