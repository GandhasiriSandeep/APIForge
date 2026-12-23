import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import type { Logger } from "pino";
import { transaction } from "../db/transaction.js";
import type { SecretBox } from "../environments/secret-box.js";
import { targetContext } from "./channels.js";
import { DeliveryError, type Messenger } from "./messenger.js";

/** Waits after the first, second... failure. After the last one the message is given up. */
const RETRY_MINUTES = [1, 5, 30, 120];
const BATCH = 10;

/**
 * Adds a message for every team that uses the collection: the one it belongs to
 * and those it is shared with. Call it in the transaction that saves the version.
 */
export async function announceBreakingChange(db: PoolConnection, collectionId: number, versionId: number) {
  await db.execute(
    `INSERT INTO notification_deliveries (channel_id, api_version_id)
     SELECT id, ? FROM notification_channels
      WHERE is_enabled AND (team_id = (SELECT team_id FROM collections WHERE id = ?)
         OR team_id IN (SELECT team_id FROM collection_permissions WHERE collection_id = ? AND team_id IS NOT NULL))`,
    [versionId, collectionId, collectionId],
  );
}

type Deps = { pool: Pool; secrets: SecretBox; messenger: Messenger; appUrl: string; logger: Logger };

/** Returns a function that sends everything that is due and says how many messages it tried. Safe to run in several pods. */
export function createDispatcher({ pool, secrets, messenger, appUrl, logger }: Deps) {
  /** Takes messages for this process. If it dies, they are due again after a few minutes. */
  function claim(): Promise<number[]> {
    return transaction(pool, async (db) => {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT id FROM notification_deliveries WHERE status = 'pending' AND next_attempt_at <= NOW()
          ORDER BY next_attempt_at, id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`,
      );
      const ids = rows.map((r) => r.id as number);
      if (ids.length) await db.query("UPDATE notification_deliveries SET attempts = attempts + 1, next_attempt_at = NOW() + INTERVAL 5 MINUTE WHERE id IN (?)", [ids]);
      return ids;
    });
  }

  async function deliver(id: number) {
    const [[row]] = await pool.execute<RowDataPacket[]>(
      `SELECT d.attempts, c.type, c.target, c.team_id, r.id AS request_id, r.name AS request_name, col.name AS collection_name,
              v.version_number, v.change_comment, COALESCE(u.display_name, u.email) AS author
         FROM notification_deliveries d
         JOIN notification_channels c ON c.id = d.channel_id
         JOIN api_versions v ON v.id = d.api_version_id
         JOIN api_definitions r ON r.id = v.api_definition_id
         JOIN collections col ON col.id = r.collection_id
         JOIN users u ON u.id = v.created_by
        WHERE d.id = ?`,
      [id],
    );
    if (!row) return; // The channel or the request was deleted in the meantime.

    try {
      await messenger.send(row.type, secrets.open(row.target, targetContext(row.team_id)), {
        subject: `Breaking change in ${row.request_name}`,
        text: `${row.author} saved version ${row.version_number} in ${row.collection_name}:\n${row.change_comment}`,
        link: `${appUrl}/collections/requests/${row.request_id}/versions`,
      });
    } catch (err) {
      const known = err instanceof DeliveryError ? err : undefined;
      if (!known) logger.error({ err, deliveryId: id }, "Notification failed unexpectedly");
      const wait = known?.isFinal ? undefined : RETRY_MINUTES[row.attempts - 1];
      await pool.execute("UPDATE notification_deliveries SET status = ?, last_error = ?, next_attempt_at = NOW() + INTERVAL ? MINUTE WHERE id = ?", [
        wait === undefined ? "failed" : "pending",
        (known?.message ?? "Something went wrong").slice(0, 500),
        wait ?? 0,
        id,
      ]);
      return;
    }
    await pool.execute("UPDATE notification_deliveries SET status = 'sent', last_error = NULL WHERE id = ?", [id]);
  }

  return async () => {
    let tried = 0;
    for (;;) {
      const ids = await claim();
      await Promise.all(ids.map(deliver));
      tried += ids.length;
      if (ids.length < BATCH) return tried;
    }
  };
}

/** Finished messages are kept for 30 days, to show how the last one went. */
export async function deleteOldDeliveries(pool: Pool) {
  await pool.query("DELETE FROM notification_deliveries WHERE status <> 'pending' AND created_at < NOW() - INTERVAL 30 DAY LIMIT 10000");
}
