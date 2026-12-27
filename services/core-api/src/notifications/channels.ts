import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { audit } from "../audit/audit.js";
import { transaction } from "../db/transaction.js";
import type { SecretBox } from "../environments/secret-box.js";
import { ApiError } from "../errors.js";
import type { Teams } from "../teams/teams.js";
import type { User } from "../users/users.js";
import { DeliveryError, type ChannelType, type Messenger } from "./messenger.js";

export const newChannel = z.object({ type: z.enum(["email", "slack"]), target: z.string().trim().max(2000) });
export const channelState = z.object({ isEnabled: z.boolean() });

/** Ties an encrypted target to its team. */
export const targetContext = (teamId: number) => `notification-channels:${teamId}`;

type Deps = { pool: Pool; teams: Teams; secrets: SecretBox; messenger: Messenger };
type Channel = { id: number; type: ChannelType; target: string; isEnabled: boolean };

/** Where a team hears about breaking changes. Only its owners and admins see and change this. */
export function createChannels({ pool, teams, secrets, messenger }: Deps) {
  async function read(db: Pool | PoolConnection, teamId: number): Promise<Channel[]> {
    const [rows] = await db.execute<RowDataPacket[]>("SELECT id, type, target, is_enabled FROM notification_channels WHERE team_id = ? ORDER BY id", [teamId]);
    return rows.map((r) => ({ id: r.id, type: r.type, target: secrets.open(r.target, targetContext(teamId)), isEnabled: Boolean(r.is_enabled) }));
  }

  async function find(teamId: number, id: number) {
    const channel = (await read(pool, teamId)).find((c) => c.id === id);
    if (!channel) throw new ApiError(404, "not_found", "That channel does not exist");
    return channel;
  }

  return {
    async list(user: User, teamId: number) {
      await teams.requireManager(user, teamId);
      const channels = await read(pool, teamId);
      const [latest] = await pool.execute<RowDataPacket[]>(
        `SELECT channel_id, status, last_error, UNIX_TIMESTAMP(updated_at) AS updated_sec FROM notification_deliveries
          WHERE id IN (SELECT MAX(d.id) FROM notification_deliveries d JOIN notification_channels c ON c.id = d.channel_id
                        WHERE c.team_id = ? GROUP BY d.channel_id)`,
        [teamId],
      );
      return {
        emailAvailable: messenger.canEmail,
        channels: channels.map(({ id, type, target, isEnabled }) => {
          const last = latest.find((d) => d.channel_id === id);
          const lastDelivery = last ? { status: last.status, error: last.last_error, at: new Date(last.updated_sec * 1000) } : null;
          return { id, type, label: labelOf(type, target), isEnabled, lastDelivery };
        }),
      };
    },

    async add(user: User, teamId: number, { type, target }: z.infer<typeof newChannel>) {
      await teams.requireManager(user, teamId);
      if (type === "email" && !messenger.canEmail) throw new ApiError(400, "no_mail_server", "Email is not set up on this server");
      if (!messenger.isValidTarget(type, target)) {
        const message = type === "email" ? "Enter an email address" : "Enter a Slack webhook. It starts with https://hooks.slack.com/services/";
        throw new ApiError(400, "invalid_request", message);
      }
      return transaction(pool, async (db) => {
        // Encrypting the same target twice gives different text, so the database cannot spot a repeat.
        await db.execute("SELECT id FROM teams WHERE id = ? FOR UPDATE", [teamId]);
        const comparable = (text: string) => (type === "email" ? text.toLowerCase() : text);
        const isRepeat = (await read(db, teamId)).some((c) => c.type === type && comparable(c.target) === comparable(target));
        if (isRepeat) throw new ApiError(409, "already_exists", "This team already has that channel");
        const [result] = await db.execute<ResultSetHeader>("INSERT INTO notification_channels (team_id, type, target, created_by) VALUES (?, ?, ?, ?)", [
          teamId,
          type,
          secrets.seal(target, targetContext(teamId)),
          user.id,
        ]);
        await audit(db, user, { action: "channel.added", entityType: "team", entityId: teamId, metadata: { channelId: result.insertId, type } });
        return { id: result.insertId };
      });
    },

    async setEnabled(user: User, teamId: number, id: number, isEnabled: boolean) {
      await teams.requireManager(user, teamId);
      await find(teamId, id);
      await transaction(pool, async (db) => {
        await db.execute("UPDATE notification_channels SET is_enabled = ? WHERE id = ?", [isEnabled, id]);
        // Old news should not arrive all at once when it is switched on again.
        if (!isEnabled) await db.execute("DELETE FROM notification_deliveries WHERE channel_id = ? AND status = 'pending'", [id]);
      });
    },

    async remove(user: User, teamId: number, id: number) {
      await teams.requireManager(user, teamId);
      const { type } = await find(teamId, id);
      await transaction(pool, async (db) => {
        await db.execute("DELETE FROM notification_channels WHERE id = ?", [id]);
        await audit(db, user, { action: "channel.removed", entityType: "team", entityId: teamId, metadata: { channelId: id, type } });
      });
    },

    /** Sends a message right away, so that the person sees whether it works. */
    async test(user: User, teamId: number, id: number) {
      await teams.requireManager(user, teamId);
      const { type, target } = await find(teamId, id);
      const { name } = await teams.get(user, teamId);
      try {
        await messenger.send(type, target, { subject: "APIForge test message", text: `Breaking changes that concern ${name} will be announced here.` });
      } catch (err) {
        if (err instanceof DeliveryError) throw new ApiError(502, "delivery_failed", err.message, { cause: err });
        throw err;
      }
    },
  };
}
export type Channels = ReturnType<typeof createChannels>;

/** Anyone with a webhook can post to it, so only its end is shown. */
const labelOf = (type: ChannelType, target: string) => (type === "email" ? target : `Slack webhook ending in ${target.slice(-4)}`);
