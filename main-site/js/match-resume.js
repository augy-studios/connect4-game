// What a tab remembers about its online match, so a reload can reopen it as an
// ordinary party. No DOM and no storage here: multiplayer.js keeps the string
// in sessionStorage, and scripts/test-resume.mjs runs this under node.

import { isValidCode, normaliseCode } from "./net.js";

export const MATCH_KEY = "connect4.onlineMatch";
// A record untouched this long is stale. The live session refreshes `at`.
export const MATCH_TTL_MS = 15 * 60 * 1000;

export function makeMatchRecord({ role, code, size = 2, players = [], settings = {} }, now = Date.now()) {
  return JSON.stringify({ role, code: normaliseCode(code), size, players, settings, at: now });
}

// The record, or null when it is missing, damaged, for the wrong thing, or
// older than the TTL.
export function parseMatchRecord(raw, now = Date.now()) {
  let r;
  try {
    r = JSON.parse(raw ?? "null");
  } catch {
    return null;
  }
  if (!r || typeof r !== "object") return null;
  if (r.role !== "host" && r.role !== "guest") return null;
  if (typeof r.code !== "string" || !isValidCode(r.code)) return null;
  if (!Number.isFinite(r.at) || r.at > now + 60_000 || now - r.at > MATCH_TTL_MS) return null;
  return {
    role: r.role,
    code: normaliseCode(r.code),
    size: Number.isInteger(r.size) ? r.size : 2,
    players: Array.isArray(r.players) ? r.players.map(String).slice(0, 8) : [],
    settings: r.settings && typeof r.settings === "object" ? r.settings : {},
    at: r.at,
  };
}
