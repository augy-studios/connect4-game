#!/usr/bin/env node
// POST /api/match's input checks and the skill lookup, main-site/api/match.js,
// with the database replaced by a stub fetch. No database, no network.
//
// Run: node scripts/test-match.mjs

process.env.SUPABASE_URL = "https://stub.invalid";
process.env.SUPABASE_SERVICE_KEY = "stub";

const calls = [];
let skillReply = { ok: true, body: "0.75" };
globalThis.fetch = async (url, init) => {
  const name = String(url).split("/rpc/")[1];
  const args = JSON.parse(init.body);
  calls.push({ name, args });
  if (name === "connect4_match_skill") {
    if (!skillReply.ok) return new Response("nope", { status: 404 });
    return new Response(skillReply.body, { status: 200 });
  }
  return new Response(JSON.stringify({ status: "waiting", ticket: "t", size: 2, waited_ms: 0, searching: 0 }), { status: 200 });
};

const { default: handler } = await import("../main-site/api/match.js");

let failed = 0;
const check = (name, ok) => {
  if (!ok) {
    failed++;
    console.error(`  FAIL ${name}`);
  }
};

async function post(body) {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; this.headersSent = true; return this; } };
  await handler({ method: "POST", body, headers: {}, socket: {} }, res);
  return res;
}

const KEY = "k".repeat(24);
const good = { action: "poll", client_key: KEY, size: 2, code: "abcd23", name: "  Sam <b> ", settings: { a: "x", b: 3, c: { d: 1 }, "bad key": 1 } };

let r = await post(good);
check("good poll is 200", r.code === 200);
const poll = calls.filter((c) => c.name === "uwugames_match_poll").at(-1)?.args;
check("app is connect4", poll?.p_app === "connect4");
check("code upper-cased", poll?.p_code === "ABCD23");
check("name cleaned", poll?.p_name === "Sam b");
check("settings cleaned", JSON.stringify(poll?.p_settings) === '{"a":"x","b":3}');
check("skill from rpc", poll?.p_skill === 0.75);

calls.length = 0;
r = await post({ ...good, ticket: "123e4567-e89b-12d3-a456-426614174000" });
check("no skill lookup with a ticket", !calls.some((c) => c.name === "connect4_match_skill"));

skillReply = { ok: false };
calls.length = 0;
r = await post(good);
check("skill failure still polls", r.code === 200 && calls.at(-1).args.p_skill === null);
skillReply = { ok: true, body: "null" };
calls.length = 0;
await post(good);
check("null skill stays null", calls.at(-1).args.p_skill === null);

for (const [name, body, code] of [
  ["size 3 refused", { ...good, size: 3 }, "bad_size"],
  ["size 1 refused", { ...good, size: 1 }, "bad_size"],
  ["bad code", { ...good, code: "a!" }, "bad_code"],
  ["bad ticket", { ...good, ticket: "nope" }, "bad_ticket"],
  ["bad key", { ...good, client_key: "short" }, "bad_client_key"],
  ["bad action", { ...good, action: "x" }, "bad_action"],
]) {
  r = await post(body);
  check(name, r.code === 400 && r.body.error === code);
}

calls.length = 0;
r = await post({ action: "cancel", client_key: KEY, ticket: "123e4567-e89b-12d3-a456-426614174000" });
check("cancel", r.body?.status === "cancelled" && calls.at(-1).name === "uwugames_match_cancel");

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log("match: ok");
