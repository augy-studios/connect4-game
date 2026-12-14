#!/usr/bin/env node
// Live chat: the shared filter and rate limit (main-site/js/chat-core.js) and
// the host's relay decisions (main-site/js/chat-relay.js). No DOM, no network.
//
// Run: node scripts/test-chat.mjs

import { cleanChat, makeRateLimit, CHAT_MAX, QUICK_CHAT } from "../main-site/js/chat-core.js";
import { createChatRelay, HOST_ID } from "../main-site/js/chat-relay.js";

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

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-chat: all checks passed");
