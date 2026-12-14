#!/usr/bin/env node
// Live chat: the shared filter and rate limit (main-site/js/chat-core.js) and
// the host's relay decisions (main-site/js/chat-relay.js). No DOM, no network.
//
// Run: node scripts/test-chat.mjs

import { cleanChat, makeRateLimit, CHAT_MAX, QUICK_CHAT } from "../main-site/js/chat-core.js";
import { createChatRelay, HOST_ID, parseBannedPids, BANNED_PIDS_CAP } from "../main-site/js/chat-relay.js";

let failed = 0;
const check = (name, ok) => {
  if (!ok) {
    failed++;
    console.error(`  FAIL ${name}`);
  }
};

// cleanChat
check("plain text kept", cleanChat("hello there") === "hello there");
check("non-string dropped", cleanChat(42) === null && cleanChat(null) === null && cleanChat({}) === null);
check("blank dropped", cleanChat("   \n\t ") === null);
check("whitespace collapsed", cleanChat("  lots   of\nspace  ") === "lots of space");
check("zero width removed", cleanChat("​hi") === "hi");
check("bad word masked", !/fuck/i.test(cleanChat("fuuuuck you")));
check("leet masked", !/shit/i.test(cleanChat("sh1t happens")));
check("harmless words kept", cleanChat("classic assessment cockpit grape") === "classic assessment cockpit grape");
check("link replaced", cleanChat("see https://x.y/z now") === "see [link] now");
check("capped at 140", [...cleanChat("x".repeat(500))].length === CHAT_MAX);
check("quick chats survive", QUICK_CHAT.every((q) => cleanChat(q) === q));

// rate limit: 3 in 5 s
const limit = makeRateLimit();
check("3 allowed then refused", [0, 1, 2, 3].map((i) => limit.allow("a", 1000 + i)).join() === "true,true,true,false");
check("other sender unaffected", limit.allow("b", 1004));
check("allowed again after the window", limit.allow("a", 7000));

// relay
const relay = createChatRelay();
check("relay cleans", relay.receive("g1", "  hi  ", 0).text === "hi");
check("relay drops non-text", relay.receive("g1", { x: 1 }, 1).action === "drop");
check("relay drops empty", relay.receive("g1", "  ", 2).action === "drop");
relay.receive("g1", "two", 3);
relay.receive("g1", "three", 3);
check("relay slows the fourth", relay.receive("g1", "four", 4).action === "slow");
check("host has its own budget", relay.receive(HOST_ID, "hey", 4).action === "relay");
check("masked text is relayed", !/fuck/i.test(relay.receive("g2", "fuck", 5).text));

// kick refusal
check("not banned at first", !relay.isBanned("g1"));
relay.ban("g1");
check("banned after kick", relay.isBanned("g1") && relay.banned.has("g1"));
check("others not banned", !relay.isBanned("g2"));

// hidden player id
let loads = 0;
const PID = "11111111-2222-4333-8444-555555555555";
const PID2 = "99999999-2222-4333-8444-555555555555";
const { validPlayerId } = await freshPlayerId({});
{
  const store = {};
  const a = await freshPlayerId(store);
  const first = a.getPlayerId();
  check("player id is valid", validPlayerId(first) === first);
  check("player id stable across calls", a.getPlayerId() === first);
  check("player id stored under its own key", store["uwugames.playerId"] === first && Object.keys(store).length === 1);
  const b = await freshPlayerId(store);
  check("player id stable across reloads", b.getPlayerId() === first);
  const junk = { "uwugames.playerId": "no spaces allowed!" };
  const c = await freshPlayerId(junk);
  const fresh = c.getPlayerId();
  check("junk stored id replaced", validPlayerId(fresh) === fresh && fresh !== "no spaces allowed!" && junk["uwugames.playerId"] === fresh);
}
check("valid id accepted", validPlayerId(PID) === PID);
check("non-strings rejected", [null, undefined, 5, {}, [], true].every((v) => validPlayerId(v) === null));
check("too short rejected", validPlayerId("abc1234") === null);
check("too long rejected", validPlayerId("a".repeat(65)) === null && validPlayerId("a".repeat(64)) === "a".repeat(64));
check("bad chars rejected", ["a".repeat(7) + " ", "ab cd1234", "abcd1234!", "abcd_1234", "abcd1234\n"].every((v) => validPlayerId(v) === null));

// A banned pid is refused even from a new peer id, and bans survive a host reload.
{
  const hostA = createChatRelay();
  hostA.ban("peer-old", PID);
  check("old peer id still refused", hostA.isBanned("peer-old", null));
  check("new peer id, same pid refused", hostA.isBanned("peer-new", PID));
  check("other pid and peer allowed", !hostA.isBanned("peer-new", PID2));
  check("junk pid does not match", !hostA.isBanned("peer-new", "x"));
  hostA.ban("peer-x", "not valid!");
  check("invalid pid never stored", hostA.bannedPids.size === 1);
  const saved = hostA.savePids();
  check("saved list is a JSON array of ids", JSON.stringify(JSON.parse(saved)) === JSON.stringify([PID]));
  const hostB = createChatRelay(); // the reload: a new relay, the same code
  check("a fresh relay knows nothing", !hostB.isBanned("peer-new", PID));
  hostB.restorePids(saved);
  check("ban survives a reload", hostB.isBanned("peer-new2", PID));
  hostB.restorePids("not json");
  hostB.restorePids('{"a":1}');
  hostB.restorePids('["bad id", 5, "' + PID2 + '"]');
  check("damaged saves ignored, good ids kept", hostB.bannedPids.size === 2 && hostB.isBanned("z", PID2));
  hostB.clearPids();
  check("cleared when the host leaves", !hostB.isBanned("peer-new", PID));
  check("parseBannedPids tolerates null", parseBannedPids(null).length === 0);
  const big = createChatRelay();
  for (let i = 0; i < BANNED_PIDS_CAP + 5; i++) big.ban("p" + i, "abcdefgh-" + String(i).padStart(4, "0"));
  check("pid bans capped", big.bannedPids.size === BANNED_PIDS_CAP && big.isBanned("q", "abcdefgh-" + String(BANNED_PIDS_CAP + 4).padStart(4, "0")) && !big.isBanned("q", "abcdefgh-0000"));
}

// A fresh copy of player-id.js on top of a stubbed localStorage, as after a page load.
async function freshPlayerId(store) {
  globalThis.localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
  };
  return import(`../main-site/js/player-id.js?load=${loads++}`);
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-chat: all checks passed");
