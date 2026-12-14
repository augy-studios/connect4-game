// A player's skill for online matches: 0 to 1, 1 the best, or null when this
// browser has no ranked history here. Worked out from the leaderboard rows of
// games this client_key started, never from anything the browser sends. See
// connect4_match_skill in migrations/003_connect4_match_skill.sql.

import { rpc } from "./supabase.js";

export async function skillFor(clientKey) {
  try {
    const value = await rpc("connect4_match_skill", { p_client_key: clientKey });
    const n = typeof value === "number" ? value : Number(value);
    // null stays null: Number(null) would be 0, the worst player.
    if (value === null || value === undefined || !Number.isFinite(n)) return null;
    return Math.min(1, Math.max(0, n));
  } catch {
    // Not applied yet, or the database is slow: search unrated.
    return null;
  }
}
