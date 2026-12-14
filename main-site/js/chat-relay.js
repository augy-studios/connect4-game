// The host's side of live chat, with no DOM and no network so a node test can
// run it. The host is the only place text is cleaned and rate limited: a
// guest's own copy of the filter is a courtesy, never trusted.

import { cleanChat, makeRateLimit } from "./chat-core.js";
import { validPlayerId } from "./player-id.js";

// Sender id of the host's own messages.
export const HOST_ID = "host";

// Hidden player ids kept for a reload of the host, at most this many.
export const BANNED_PIDS_CAP = 50;

// The saved list (a JSON array in sessionStorage) as a clean array of ids.
export function parseBannedPids(raw) {
  let list;
  try {
    list = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.map(validPlayerId).filter(Boolean).slice(-BANNED_PIDS_CAP);
}

export function createChatRelay({ rate } = {}) {
  const limit = makeRateLimit(rate);
  // Peer ids removed by the host for the rest of this session.
  const banned = new Set();
  // Hidden player ids removed by the host: they survive a reload of the guest,
  // which a peer id does not. Never shown, relayed or sent anywhere.
  const bannedPids = new Set();

  return {
    // What to do with one message from `id`:
    //   { action: "drop" }            not text, or nothing left after cleaning
    //   { action: "slow" }            over the rate limit: tell only the sender
    //   { action: "relay", text }     the cleaned text, to show and send on
    receive(id, raw, now = Date.now()) {
      if (typeof raw !== "string") return { action: "drop" };
      const text = cleanChat(raw);
      if (text === null) return { action: "drop" };
      if (!limit.allow(id, now)) return { action: "slow" };
      return { action: "relay", text };
    },
    // `pid` is the guest's hidden id from its hello, if it sent a valid one.
    ban(id, pid) {
      banned.add(id);
      limit.forget(id);
      const clean = validPlayerId(pid);
      if (!clean) return;
      bannedPids.delete(clean);
      bannedPids.add(clean);
      while (bannedPids.size > BANNED_PIDS_CAP) bannedPids.delete(bannedPids.values().next().value);
    },
    isBanned: (id, pid) => banned.has(id) || bannedPids.has(validPlayerId(pid)),
    banned,
    bannedPids,
    // Restore saved ids (a host reload that re-hosts the same code).
    restorePids(raw) {
      for (const pid of parseBannedPids(raw)) bannedPids.add(pid);
    },
    savePids: () => JSON.stringify([...bannedPids]),
    clearPids: () => bannedPids.clear(),
    forget: (id) => limit.forget(id),
  };
}
