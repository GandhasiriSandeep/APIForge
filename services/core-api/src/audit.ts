import type { Pool, PoolConnection } from "mysql2/promise";
import type { User } from "./users/users.js";

type Entry = { action: string; entityType: string; entityId: number; metadata: Record<string, unknown> };

/** Never put a secret value in `metadata`. */
export async function audit(db: Pool | PoolConnection, actor: User, { action, entityType, entityId, metadata }: Entry) {
  await db.execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, metadata) VALUES (?, ?, ?, ?, ?)", [
    actor.id,
    action,
    entityType,
    entityId,
    JSON.stringify(metadata),
  ]);
}
