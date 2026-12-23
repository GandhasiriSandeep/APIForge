import type { Pool, PoolConnection } from "mysql2/promise";
import type { User } from "../users/users.js";

type Entry = { action: string; entityType: keyof typeof ENTITIES; entityId: number; metadata?: Record<string, unknown> };

/** Where the team and the name of each kind of entity are. */
const ENTITIES = {
  team: "SELECT id AS team_id, name FROM teams WHERE id = ?",
  collection: "SELECT team_id, name FROM collections WHERE id = ?",
  environment: "SELECT team_id, name FROM environments WHERE id = ?",
};

/**
 * Also keeps the name and team that the entity has right now, so record a
 * deletion or a new name before making it. Never put a secret value in `metadata`.
 */
export async function audit(db: Pool | PoolConnection, actor: User, { action, entityType, entityId, metadata = {} }: Entry) {
  await db.execute(
    `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, metadata, team_id, entity_name)
     SELECT ?, ?, ?, ?, ?, e.team_id, e.name FROM (SELECT 1) one LEFT JOIN (${ENTITIES[entityType]}) e ON TRUE`,
    [actor.id, action, entityType, entityId, JSON.stringify(metadata), entityId],
  );
}
