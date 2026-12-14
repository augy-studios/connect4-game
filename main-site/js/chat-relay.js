// The host's side of live chat, with no DOM and no network so a node test can
// run it. The host is the only place text is cleaned and rate limited: a
// guest's own copy of the filter is a courtesy, never trusted.

import { cleanChat, makeRateLimit } from "./chat-core.js";

// Sender id of the host's own messages.
export const HOST_ID = "host";

export function createChatRelay({ rate } = {}) {
  const limit = makeRateLimit(rate);
  // Peer ids removed by the host for the rest of this session.
  const banned = new Set();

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
    ban(id) {
      banned.add(id);
      limit.forget(id);
    },
    isBanned: (id) => banned.has(id),
    banned,
    forget: (id) => limit.forget(id),
  };
}
