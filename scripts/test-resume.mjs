#!/usr/bin/env node
// What a tab remembers about its online match (main-site/js/match-resume.js):
// a fresh record reads back, and a stale, damaged or foreign one does not.
//
// Run: node scripts/test-resume.mjs

import { makeMatchRecord, parseMatchRecord, MATCH_TTL_MS, MATCH_KEY } from "../main-site/js/match-resume.js";

let failed = 0;
const check = (name, ok) => {
  if (!ok) {
    failed++;
    console.error(`  FAIL ${name}`);
  }
};

const now = 1_000_000_000_000;
const info = { role: "host", code: "bcdfgh", size: 2, players: ["A", "B"], settings: { you: "Host plays Red" } };

const fresh = parseMatchRecord(makeMatchRecord(info, now), now + 60_000);
check("fresh record reads back", fresh?.role === "host" && fresh.code === "BCDFGH" && fresh.size === 2);
check("players and settings kept", fresh?.players.join() === "A,B" && fresh.settings.you === "Host plays Red");
check("guest role kept", parseMatchRecord(makeMatchRecord({ ...info, role: "guest" }, now), now)?.role === "guest");
check("just inside 15 minutes", parseMatchRecord(makeMatchRecord(info, now), now + MATCH_TTL_MS) !== null);
check("older than 15 minutes is dropped", parseMatchRecord(makeMatchRecord(info, now), now + MATCH_TTL_MS + 1) === null);
check("time from the future is dropped", parseMatchRecord(makeMatchRecord(info, now + 3_600_000), now) === null);
check("missing is null", parseMatchRecord(null, now) === null);
check("not json is null", parseMatchRecord("{nope", now) === null);
check("bad role is null", parseMatchRecord(JSON.stringify({ role: "spectator", code: "BCDFGH", at: now }), now) === null);
check("bad code is null", parseMatchRecord(JSON.stringify({ role: "host", code: "ABC", at: now }), now) === null);
check("no time is null", parseMatchRecord(JSON.stringify({ role: "host", code: "BCDFGH" }), now) === null);
check("odd fields are cleaned", parseMatchRecord(JSON.stringify({ role: "host", code: "BCDFGH", at: now, size: "x", players: "no", settings: 5 }), now)?.size === 2);
check("party record (no players) reads back", parseMatchRecord(makeMatchRecord({ role: "host", code: "bcdfgh" }, now), now)?.players.length === 0);
check("key is connect4's", MATCH_KEY === "connect4.onlineMatch");

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("test-resume: all checks passed");
