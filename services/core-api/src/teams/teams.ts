import type { Pool, RowDataPacket } from "mysql2/promise";
import type { User } from "../users/users.js";

/** The teams a person belongs to, with their role in each. */
export async function listTeams(pool: Pool, user: User) {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT t.id, t.name, m.role FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? ORDER BY t.name",
    [user.id],
  );
  return rows;
}
