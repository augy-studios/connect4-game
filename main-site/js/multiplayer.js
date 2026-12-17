// Network games: one device hosts and the other joins with a six character
// code, over net.js. The host is authoritative, per STUN-p2p-spec.md: the
// guest sends what it wants to do, the host applies it and sends the whole
// game back, 20 times a second and on every change. The guest shows nothing as
// done until a snapshot says so. The host is Red and the guest Yellow; the
// seed decides who starts.
//
// Messages, beyond the spec's hello, state, bye and full:
//
//   { type: "hello", v, pid }         guest to host; pid is its hidden player id,
//                                     used only to keep a removed guest out
//   { type: "move", col, ply }        guest to host, one move
//   { type: "takeback", ply }         guest to host, asking to undo
//   { type: "takeback-cancel" }       guest to host, withdrawing that
//   { type: "takeback-answer", yes }  guest to host, on the host's request
//   { type: "ping" }                  guest to host, the guest's heartbeat
//   { type: "chat", text }            guest to host, a chat message
//   { type: "chat", from, name, text } host to guest, a cleaned message, from
//                                     the seat (RED or YELLOW)
//   { type: "chatSlow" }              host to the sender, over the rate limit
//   { type: "kicked" }                host to a guest it removed
//   { type: "full" }                  host to a newcomer when the seat is held
//   { type: "bye" }                   host to guests when it leaves on purpose
//   { type: "host-reload" }           host to guests when its page unloads; the
//                                     guests keep trying the same code
//
// `ply` is the number of moves the guest saw when it acted. A message about
// a game that has moved on since is ignored, and the next snapshot heals it.
//
// Joining follows CFTURN-p2p-spec.md: a direct, STUN only attempt first, and
// if that reports unreachable, one more attempt through the Cloudflare relay.
// The guest stays "connecting" across the switch. A relay that cannot be had
// (switched off, rate limited, offline) ends in the same unreachable message
// as the STUN only build.

import {
  Host,
  Guest,
  generateCode,
  isValidCode,
  normaliseCode,
  getRelayIceServers,
  isRelayed,
  CODE_LENGTH,
  PROTOCOL_VERSION,
  RELAY_TIMEOUT_MS,
} from "./net.js";
import * as game from "./game.js";
import { RED, YELLOW, CELLS, COLS, isValidSeed, positionFrom, firstMover } from "./engine.js";
import { qrToSvg } from "./qr.js";
import { copyText, hydrateIcons, store } from "./ui.js";
import { MatchSearch, formatWait } from "./matchmaking.js";
import { clientKey } from "./api.js";
import { MATCH_KEY, makeMatchRecord, parseMatchRecord } from "./match-resume.js";
import { getSettings } from "./settings.js";
import { cleanChat, CHAT_MAX } from "./chat-core.js";
import { createChatRelay, HOST_ID } from "./chat-relay.js";
import { validPlayerId } from "./player-id.js";
import { initChat, setSession, addMessage, showSlow, clearChat } from "./chat.js";

const HOST_CODE_KEY = "connect4.hostCode";
// sessionStorage: hidden ids of removed players, so a host reload that reopens
// the same code keeps them out. Cleared when the host leaves on purpose.
const BANNED_PIDS_KEY = "connect4.bannedPids";
const LAST_CODE_KEY = "connect4.lastCode";
// sessionStorage: who holds the guest seat on this code, so a host reload
// does not hand it to a third device. { code, pid, at }
const SEAT_KEY = "connect4.seat";
const SEAT_TTL_MS = 15 * 60 * 1000;
// sessionStorage: the code that last needed the relay, so a reconnect in this
// tab goes straight to it instead of failing the direct path for 15 seconds.
const RELAY_KEY = "connect4.relayCode";
// Relay credentials are fetched ahead while a slow direct attempt runs.
const PREFETCH_AFTER_MS = 5000;
const SNAPSHOT_MS = 50;
// Silence checks and the guest's bar need nothing like the snapshot rate.
const TICK_MS = 250;
const PING_MS = 1000;
const HOST_SILENCE_MS = 8000;
// Time, not missed snapshots: at 20 a second a few missed ones is an
// ordinary wifi stall, and a background host tab only ticks once a second.
const GUEST_STALE_MS = 2000;
// No snapshot this long: the host is gone, so hang up and rejoin the code.
const HOST_GONE_MS = 8000;
const REJOIN_DELAYS_MS = [1500, 3000, 5000];
const REJOIN_GIVE_UP_MS = 120000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TICKETS = ["ok", "pending", "offline", "server", "practice"];
const DAY_MS = 86_400_000;
// Online matches: how long a host waits for the matched player, and how long
// a guest keeps retrying a host that has not reached the broker yet.
const MATCH_HOST_WAIT_MS = 30000;
const MATCH_JOIN_RETRY_MS = 2000;
const MATCH_JOIN_GIVE_UP_MS = 20000;
// Connect 4 is strictly two players.
const MATCH_SIZE = 2;

const $ = (id) => document.getElementById(id);

let role = null; // "host" | "guest" | null
let host = null;
let guest = null;
let code = "";
// host: the next game. seed is a pasted one, or null for the server to pick.
let plan = null;
let netGame = 0;
let startingGame = false;
let retriedTaken = false;
let lastHeard = 0;
let lastState = 0;
let reconnects = 0;
let connectedAt = 0;
// guest: set while rejoining a host that went away mid-game.
let rejoin = null; // { since, tries, timer }
let wakeLock = null;
// guest: which attempt is running, and the relay bookkeeping around it.
let mode = "direct"; // "direct" | "relay"
let attemptId = 0;
let fetchingRelay = false;
let viaRelay = false;
let prefetch = null;
let prefetchTimer = null;
// Online match: the search under way, and the match this session came from
// ({ role, code, since }), which stays set until the session is left.
let search = null;
let online = null;
let hostWaitTimer = null;
let joinRetryTimer = null;
// Live chat: the host's clean, rate limit and kick list. Peer to peer only.
const chatRelay = createChatRelay();
// Hidden id each connected guest said in its hello, by peer id. Host only.
const guestPids = new Map();
// What the Try again button does: join the code again, or search again.
let retryAction = "join";

/* ---- the adapter game.js calls ---- */

const adapter = {
  connected() {
    if (role === "host") return Boolean(host && host.links.size > 0);
    if (role === "guest") return guest?.status === "connected" && Date.now() - lastState < GUEST_STALE_MS * 3;
    return false;
  },
  changed() {
    if (role === "host") broadcast();
    renderBar();
  },
  host(next) {
    startHosting(next);
  },
  sendMove(col) {
    guest?.send({ type: "move", col, ply: game.current()?.moves.length ?? 0 });
  },
  requestTakeback() {
    const g = game.current();
    if (!g) return;
    if (role === "host") {
      game.setTakeback({ by: RED });
      broadcast();
    } else {
      guest?.send({ type: "takeback", ply: g.moves.length });
    }
  },
  answerTakeback(yes) {
    const g = game.current();
    const pending = g?.takeback;
    if (!pending) return;
    const mine = pending.by === game.state().mySide;
    if (role === "host") {
      if (!mine && yes) game.takeBack(game.undoPlies(pending.by), pending.by);
      else game.setTakeback(null);
      broadcast();
    } else {
      guest?.send(mine ? { type: "takeback-cancel" } : { type: "takeback-answer", yes: Boolean(yes) });
    }
  },
  leave() {
    if (role === "host") {
      forgetBans();
      stopHosting();
    }
    else leaveGuest();
  },
  nextGame() {
    if (role !== "host" || !plan) return;
    // A fresh seed for every game after the first, picked by the server.
    plan.seed = null;
    startNetworkGame();
  },
};

/* ---- hosting ---- */

function readStored(key) {
  const value = store.get(key);
  return isValidCode(value) ? normaliseCode(value) : null;
}

function joinLink(c) {
  return `${location.origin}/?join=${c}`;
}

// `match` is set for an online match: the host then uses exactly the code the
// match gave, and leaves the stored personal host code alone. With
// `match.resume` it is a reload reopening that match: the same code, but an
// ordinary party from here on (no match timer, started by hand).
async function startHosting(next, match = null) {
  closeAll();
  cancelSearch();
  endOnline();
  clearChat();
  clearRejoin();
  if (!match) forgetMatch();
  chatRelay.restorePids(session.get(BANNED_PIDS_KEY));
  role = "host";
  plan = { ...next };
  netGame = 0;
  retryAction = "join";
  if (match) {
    if (!match.resume) online = { role: "host", code: match.code, since: Date.now() };
    code = match.code;
  } else {
    code = readStored(HOST_CODE_KEY) ?? generateCode();
    store.set(HOST_CODE_KEY, code);
  }
  $("matchView").classList.toggle("hidden", !match);
  $("netTitle").textContent = online ? "Online match" : "Network game";
  if (match?.resume) {
    const what = match.plain ? "game" : "online match";
    $("matchPlayers").textContent = `Reopened your ${what}. Players can rejoin with code ${code}.`;
  }
  $("matchOptions").textContent = match?.resume ? "You start the game when the other player is back." : "";

  game.showPanel("net");
  $("hostView").classList.remove("hidden");
  $("hostCode").textContent = code;
  $("hostQr").innerHTML = qrToSvg(joinLink(code));
  $("copyLinkLabel").textContent = "Copy link";
  $("newCodeBtn").classList.toggle("hidden", Boolean(match) && !match.plain);
  setRetry(false);
  setNetStatus(navigator.onLine === false ? "Network games need a connection to pair." : "Setting up the code.");
  if (online) {
    // A match is two devices that were just paired: the code stays off the
    // screen, and the wait is short.
    $("hostView").classList.add("hidden");
    setNetStatus("Waiting for the other player to connect.");
    hostWaitTimer = setTimeout(() => {
      if (host !== mine || host.links.size > 0) return;
      stopHosting();
      setNetStatus("Nobody joined the match.", true);
      setRetry(true, "search");
    }, MATCH_HOST_WAIT_MS);
  }

  const seat = savedSeat(code);
  const mine = new Host({ maxGuests: 1, seatPid: seat, holdSeat: Boolean(seat) });
  // The removed stay removed across the new codes this session hosts under.
  mine.banned = chatRelay.banned;
  mine.isBanned = (id, pid) => chatRelay.isBanned(id, pid);
  mine.addEventListener("seat", () => host === mine && mine.holdSeat && saveSeat(mine));
  host = mine;
  mine.addEventListener("status", ({ detail }) => {
    if (host !== mine) return;
    if (detail.taken && match?.resume) {
      // The broker may not have let go of the code from before the reload.
      if (Date.now() - match.since < MATCH_JOIN_GIVE_UP_MS) {
        setNetStatus("Reopening your match.");
        clearTimeout(joinRetryTimer);
        joinRetryTimer = setTimeout(() => {
          if (host === mine && role === "host") startHosting(plan, match);
        }, MATCH_JOIN_RETRY_MS);
        return;
      }
      if (match.plain) {
        // Could not get the old code back: carry on under a new one.
        store.remove(HOST_CODE_KEY);
        startHosting(plan);
        return;
      }
      stopHosting();
      setNetStatus("Could not reopen your online match.", true);
      setRetry(true, "search");
      return;
    }
    if (detail.taken && online) {
      clearTimeout(hostWaitTimer);
      stopHosting();
      setNetStatus("Could not set up the match.", true);
      setRetry(true, "search");
      return;
    }
    if (detail.taken && !retriedTaken) {
      // Another tab holds it, or the broker has not let go of it yet.
      retriedTaken = true;
      restartWithFreshCode();
      return;
    }
    if (detail.status === "waiting") retriedTaken = false;
    onHostStatus(detail);
  });
  mine.addEventListener("message", ({ detail }) => {
    if (host === mine) onHostMessage(detail.message, detail.from);
  });
  mine.addEventListener("leave", () => {
    if (host === mine) {
      game.refresh();
      renderBar();
    }
  });

  try {
    await mine.start(code);
  } catch {
    if (host !== mine) return;
    host = null;
    setNetStatus("Could not load pairing. Check your connection.", true);
  }
}

function onHostStatus({ status, message }) {
  if (status === "error") {
    // With a game under way the board stays; the bar says what happened.
    if (game.current()?.mode === "network") renderBar(message);
    else setNetStatus(message, true);
    return;
  }
  if (status === "waiting" && !game.current()) setNetStatus("Waiting for the other device to join.");
  if (status === "connected") {
    clearTimeout(hostWaitTimer);
    acquireWakeLock();
  }
  renderBar();
  game.refresh();
}

function restartWithFreshCode() {
  store.remove(HOST_CODE_KEY);
  startHosting(plan);
}

function savedSeat(c) {
  try {
    const r = JSON.parse(session.get(SEAT_KEY) ?? "null");
    if (r && r.code === c && typeof r.pid === "string" && Date.now() - r.at < SEAT_TTL_MS) return validPlayerId(r.pid);
  } catch {
    // Damaged: no seat held.
  }
  session.remove(SEAT_KEY);
  return null;
}

function saveSeat(h) {
  if (h.seatPid) session.set(SEAT_KEY, JSON.stringify({ code, pid: h.seatPid, at: Date.now() }));
}

function stopHosting() {
  session.remove(SEAT_KEY);
  clearTimeout(hostWaitTimer);
  host?.close();
  host = null;
  guestPids.clear();
  role = null;
  online = null;
  clearChat();
  forgetMatch();
  releaseWakeLock();
}

// The game starts once the guest has said hello, so the game time and the
// server's start from when both are there.
async function startNetworkGame() {
  if (startingGame) return;
  startingGame = true;
  try {
    const g = await game.launch({ mode: "network", role: "host", seed: plan.seed });
    if (g) g.netGame = ++netGame;
    // From the first game on, the seat belongs to this guest, link or not.
    if (host && !host.holdSeat) {
      host.holdSeat = true;
      saveSeat(host);
    }
  } finally {
    startingGame = false;
  }
  broadcast();
  renderBar();
}

function broadcast() {
  const g = game.current();
  if (role !== "host" || !host || !g || g.mode !== "network" || !g.netGame) return;
  host.send(game.snapshot());
}

function onHostMessage(message, from) {
  lastHeard = Date.now();
  const g = game.current();
  const live = g && g.mode === "network" && !game.isOver();
  const ply = Number.isInteger(message.ply) ? message.ply : -1;

  switch (message.type) {
    case "hello": {
      const pid = validPlayerId(message.pid);
      if (chatRelay.isBanned(from, pid)) {
        // Refused before it takes a seat: told, closed, and its peer id banned too.
        host.kick(from);
        return;
      }
      if (message.v !== PROTOCOL_VERSION) {
        host.send({ type: "old", v: PROTOCOL_VERSION }, from);
        return;
      }
      if (pid) guestPids.set(from, pid);
      if (!g || g.mode !== "network") startNetworkGame();
      else if (g.netGame) host.send(game.snapshot(), from);
      renderBar();
      return;
    }
    case "move":
      if (!live || !Number.isInteger(message.col) || message.col < 0 || message.col >= COLS) break;
      if (ply !== g.moves.length || game.state().pos.toMove !== YELLOW) break;
      if (g.takeback) game.setTakeback(null);
      game.playMove(message.col, { from: "network" });
      return;
    case "takeback":
      if (g && !g.takeback && !g.submitted && ply === g.moves.length && game.undoPlies(YELLOW) > 0) game.setTakeback({ by: YELLOW });
      break;
    case "takeback-cancel":
      if (g?.takeback?.by === YELLOW) game.setTakeback(null);
      break;
    case "takeback-answer":
      if (g?.takeback?.by === RED) {
        if (message.yes === true) game.takeBack(game.undoPlies(RED), RED);
        else game.setTakeback(null);
      }
      break;
    case "bye":
      // Leaving on purpose: this code is spent, and the game with it.
      opponentGone("Your opponent left.");
      return;
    case "chat":
      relayChat(from, YELLOW, message.text);
      return;
    default:
      // ping, and anything this build does not know: ignored, never thrown on.
      return;
  }
  broadcast();
}

// The other player is gone, by leaving or by being removed.
function opponentGone(text) {
  if (online) {
    // An online match is over when the other player leaves.
    stopHosting();
    game.endGame();
    game.showPanel("net");
    $("hostView").classList.add("hidden");
    $("matchView").classList.add("hidden");
    $("newCodeBtn").classList.add("hidden");
    setNetStatus(text);
    setRetry(true, "search");
    return;
  }
  store.remove(HOST_CODE_KEY);
  game.endGame();
  startHosting({ ...plan, seed: null });
  setNetStatus(`${text} Share the new code to play again.`);
}

/* ---- live chat ---- */

const sideName = (side) => (side === RED ? "Red" : "Yellow");

// The host's one path for every message, its own included: clean, rate limit,
// then show and send to the guest. Names come from the seat, never the message.
function relayChat(id, side, raw) {
  if (role !== "host" || !host) return;
  const result = chatRelay.receive(id, raw);
  if (result.action === "slow") {
    if (id === HOST_ID) showSlow();
    else host.send({ type: "chatSlow" }, id);
    return;
  }
  if (result.action !== "relay") return;
  const line = { from: side, name: sideName(side), text: result.text };
  host.send({ type: "chat", ...line });
  addMessage(line);
}

function sendChat(text) {
  if (role === "host") relayChat(HOST_ID, RED, text);
  else if (role === "guest") {
    // Cleaned here for the guest's own sake; the host cleans again.
    const clean = cleanChat(text);
    if (clean !== null) guest?.send({ type: "chat", text: clean });
  }
}

// The host left on purpose or asked for a brand-new code: nobody stays removed.
function forgetBans() {
  chatRelay.clearPids();
  session.remove(BANNED_PIDS_KEY);
}

function kickGuest() {
  if (role !== "host" || !host) return;
  for (const id of [...host.links.keys()]) {
    chatRelay.ban(id, guestPids.get(id));
    host.kick(id);
  }
  session.set(BANNED_PIDS_KEY, chatRelay.savePids());
  opponentGone("You removed your opponent.");
}

function syncChat() {
  const connected = role === "host" ? Boolean(host && host.links.size > 0) : role === "guest" && guest?.status === "connected";
  const mySide = role === "host" ? RED : YELLOW;
  const theirs = mySide === RED ? YELLOW : RED;
  setSession({
    connected,
    self: mySide,
    other: connected ? { side: theirs, name: sideName(theirs) } : null,
    canKick: role === "host",
  });
}

/* ---- joining ---- */

const session = {
  get(key) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      // Not remembered: the next reconnect tries direct first.
    }
  },
  remove(key) {
    try {
      sessionStorage.removeItem(key);
    } catch {
      // Nothing to forget.
    }
  },
};

// `forceRelay` skips the direct attempt, for testing from the console.
export async function join(input, { forceRelay = false, fromMatch = false } = {}) {
  const c = normaliseCode(input);
  if (!isValidCode(c)) {
    setNetStatus(`A code is ${CODE_LENGTH} characters.`, true);
    const field = $("joinInput");
    field.classList.remove("shake");
    void field.offsetWidth;
    field.classList.add("shake");
    field.focus();
    return;
  }
  if (!fromMatch) {
    // Joining by hand leaves any search or online match behind.
    cancelSearch();
    endOnline();
    if (savedMatch()?.code !== c) forgetMatch();
  }
  if (role !== "guest" || code !== c) {
    reconnects = 0;
    clearChat();
  }
  closeAll();
  role = "guest";
  code = c;
  lastState = 0;
  retryAction = "join";

  if (!game.current() || game.current().mode !== "network") {
    game.showPanel("net");
    $("hostView").classList.add("hidden");
    $("newCodeBtn").classList.add("hidden");
    $("matchView").classList.toggle("hidden", !online);
    $("netTitle").textContent = online ? "Online match" : "Network game";
  }
  setRetry(false);
  setNetStatus(navigator.onLine === false ? "Network games need a connection to pair." : `Connecting to ${c}.`);

  // Skip the direct attempt if this code needed the relay last time.
  const relayFirst = forceRelay || session.get(RELAY_KEY) === c;
  await attempt(relayFirst ? "relay" : "direct");
}

async function attempt(next) {
  const id = ++attemptId;
  mode = next;
  viaRelay = false;
  clearTimeout(prefetchTimer);
  const old = guest;
  guest = null;
  old?.close();

  let iceServers; // undefined: STUN only
  if (mode === "relay") {
    fetchingRelay = true;
    if (game.current()?.mode !== "network") setNetStatus("Trying another route.");
    renderBar();
    const pending = prefetch;
    prefetch = null;
    iceServers = await (pending || getRelayIceServers());
    fetchingRelay = false;
    if (id !== attemptId || role !== "guest") return; // left, or superseded
    if (!iceServers) {
      // Relay unavailable: reported exactly as the STUN only build does.
      onGuestStatus({ status: "unreachable", relay: true });
      return;
    }
  }

  const mine = new Guest();
  guest = mine;
  mine.addEventListener("status", ({ detail }) => {
    if (guest === mine) onGuestStatus({ ...detail, relay: mode === "relay" });
  });
  mine.addEventListener("message", ({ detail }) => {
    if (guest === mine) onGuestMessage(detail.message);
  });

  try {
    await mine.connect(code, undefined, {
      iceServers,
      timeoutMs: mode === "relay" ? RELAY_TIMEOUT_MS : undefined,
    });
    store.set(LAST_CODE_KEY, code);
  } catch {
    if (guest !== mine) return;
    guest = null;
    setNetStatus("Could not load pairing. Check your connection.", true);
    setRetry(true, online ? "search" : "join");
  }
}

const UNREACHABLE =
  "Could not reach the other device. Try joining the same wifi, or turn on a hotspot on one and join it from the other. Check the code is still the one on screen.";

function onGuestStatus({ status, message, relay, type }) {
  const inGame = game.current()?.mode === "network";

  // An online match's host may not have reached the broker yet: ask again
  // every couple of seconds for a while before calling it an error.
  if (status === "error" && type === "peer-unavailable" && online?.role === "guest" && !inGame) {
    if (Date.now() - online.since < MATCH_JOIN_GIVE_UP_MS) {
      const mine = guest;
      setNetStatus("Waiting for the host to be ready.");
      clearTimeout(joinRetryTimer);
      joinRetryTimer = setTimeout(() => {
        if (role === "guest" && online && guest === mine) join(code, { fromMatch: true });
      }, MATCH_JOIN_RETRY_MS);
      return;
    }
    const resumed = online.resumed;
    setNetStatus("Could not reach the host of the match.", true);
    if (resumed) {
      // A reopened match is an ordinary party now: try the same code again.
      online = null;
      forgetMatch();
      setRetry(true, "join");
    } else {
      setRetry(true, "search");
    }
    return;
  }

  // Rejoining a host that went away: an unavailable code just means it has
  // not registered again yet, so every failure is another try, not an error.
  if (rejoin && (status === "error" || status === "dropped" || (status === "unreachable" && mode === "relay"))) {
    scheduleRejoin();
    renderBar();
    return;
  }

  if (status === "connecting" && mode === "direct") {
    // Warm the relay credentials while a slow direct attempt is still running.
    clearTimeout(prefetchTimer);
    const mine = guest;
    prefetchTimer = setTimeout(() => {
      if (mode === "direct" && guest === mine && mine?.status === "connecting") prefetch = getRelayIceServers();
    }, PREFETCH_AFTER_MS);
  } else if (status !== "connecting") {
    clearTimeout(prefetchTimer);
  }

  // The direct path failed: one retry through the relay, never more. The
  // user sees "connecting" throughout, never this unreachable.
  if (status === "unreachable" && mode === "direct") {
    attempt("relay");
    return;
  }

  if (status === "connecting" && relay && !inGame) {
    setNetStatus("Trying another route.");
  } else if (status === "connected") {
    reconnects = 0;
    connectedAt = Date.now();
    clearRejoin();
    // A reopened match goes on as an ordinary guest from here.
    if (online?.resumed) online = null;
    if (relay) session.set(RELAY_KEY, code);
    else session.remove(RELAY_KEY);
    prefetch = null;
    acquireWakeLock();
    if (!inGame) setNetStatus("Connected. Waiting for the host's game.");
    // A relay attempt keeps the STUN entries, so a direct pair can still win.
    const mine = guest;
    if (relay) {
      isRelayed(mine?.link).then((yes) => {
        if (guest !== mine || mine.status !== "connected") return;
        viaRelay = yes;
        if (!game.current() || game.current().mode !== "network") {
          setNetStatus(yes ? "Connected via relay. Waiting for the host's game." : "Connected. Waiting for the host's game.");
        }
        renderBar();
      });
    }
  } else if (status === "dropped") {
    if (inGame) {
      startRejoin();
    } else if (reconnects < 3) {
      // Probably coming back: try again quietly a few times.
      reconnects++;
      setTimeout(() => role === "guest" && guest?.status === "dropped" && join(code, { fromMatch: Boolean(online) }), 1500);
    } else if (!inGame) {
      setNetStatus("The connection dropped.", true);
      setRetry(true, online ? "search" : "join");
    }
  } else if (status === "unreachable" || status === "error") {
    const text = status === "unreachable" ? UNREACHABLE : message;
    if (inGame) {
      renderBar(text);
    } else {
      setNetStatus(text, true);
      setRetry(true, online ? "search" : "join");
    }
  }
  renderBar();
  game.refresh();
}

const count = (n) => Number.isInteger(n) && n >= 0 && n < 100000;

function validSnapshot(s) {
  return (
    s.type === "state" &&
    Number.isInteger(s.game) &&
    isValidSeed(s.seed) &&
    Array.isArray(s.moves) &&
    s.moves.length <= CELLS &&
    s.moves.every((c) => Number.isInteger(c) && c >= 0 && c < COLS) &&
    // Only a legal game: the guest replays it exactly as the host does.
    positionFrom(firstMover(s.seed), s.moves) !== null &&
    Array.isArray(s.turns) &&
    s.turns.length === s.moves.length &&
    s.turns.every((t) => Number.isInteger(t) && t >= 0 && t <= DAY_MS) &&
    s.undos !== null &&
    typeof s.undos === "object" &&
    count(s.undos.r) &&
    count(s.undos.y) &&
    (s.takeback === null || (typeof s.takeback === "object" && (s.takeback.by === RED || s.takeback.by === YELLOW))) &&
    (s.gameId === null || (typeof s.gameId === "string" && UUID.test(s.gameId))) &&
    TICKETS.includes(s.ticket) &&
    Number.isFinite(s.elapsed) &&
    s.elapsed >= 0 &&
    s.elapsed <= DAY_MS &&
    Number.isFinite(s.turnMs) &&
    s.turnMs >= 0 &&
    s.turnMs <= DAY_MS
  );
}

function onGuestMessage(message) {
  switch (message.type) {
    case "state":
      if (!validSnapshot(message)) return;
      lastState = Date.now();
      // Rebuilt field by field, so nothing unexpected rides along.
      game.loadSnapshot({
        game: message.game,
        seed: message.seed,
        gameId: message.gameId,
        ticket: message.ticket,
        moves: message.moves.slice(),
        turns: message.turns.slice(),
        undos: { r: message.undos.r, y: message.undos.y },
        takeback: message.takeback && { by: message.takeback.by },
        elapsed: message.elapsed,
        turnMs: message.turnMs,
      });
      renderBar();
      return;
    case "full":
      // Someone else holds the seat: stop trying, never fight for it.
      endGuestSession("This game is full.", "join");
      return;
    case "bye":
      endGuestSession("Host left the game.", online ? "search" : "join");
      return;
    case "host-reload":
      startRejoin();
      return;
    case "chat":
      if ((message.from === RED || message.from === YELLOW) && typeof message.text === "string") {
        const name = typeof message.name === "string" ? message.name.slice(0, 24) : sideName(message.from);
        addMessage({ from: message.from, name, text: message.text.slice(0, CHAT_MAX) });
      }
      return;
    case "chatSlow":
      showSlow();
      return;
    case "kicked":
      // The host's word is final: no rejoin on reload either.
      leaveGuest();
      game.endGame();
      game.showPanel("net");
      $("hostView").classList.add("hidden");
      $("matchView").classList.add("hidden");
      $("newCodeBtn").classList.add("hidden");
      setNetStatus("The host removed you from the game.", true);
      setRetry(false);
      return;
    case "old":
      setNetStatus("The host's device is on a different version. Reload both and try again.", true);
      return;
    default:
      return;
  }
}

// The guest's session is over for a reason it was told: back to the menu.
function endGuestSession(text, action) {
  const inGame = game.current()?.mode === "network";
  leaveGuest();
  if (inGame) game.endGame();
  game.showPanel("net");
  $("hostView").classList.add("hidden");
  $("matchView").classList.add("hidden");
  $("newCodeBtn").classList.add("hidden");
  setNetStatus(text, true);
  setRetry(true, action);
}

// The host went away mid-game: hang up and keep asking for the same code.
function startRejoin() {
  if (role !== "guest" || rejoin || game.current()?.mode !== "network") return;
  rejoin = { since: Date.now(), tries: 0, timer: null };
  guest?.close();
  scheduleRejoin();
  renderBar();
}

function scheduleRejoin() {
  if (!rejoin) return;
  if (Date.now() - rejoin.since > REJOIN_GIVE_UP_MS) {
    clearRejoin();
    closeAll();
    game.endGame();
    game.showPanel("net");
    $("hostView").classList.add("hidden");
    $("matchView").classList.add("hidden");
    $("newCodeBtn").classList.add("hidden");
    setNetStatus("Host disconnected. Could not reconnect.", true);
    setRetry(true, "join");
    return;
  }
  const delay = REJOIN_DELAYS_MS[Math.min(rejoin.tries++, REJOIN_DELAYS_MS.length - 1)];
  clearTimeout(rejoin.timer);
  rejoin.timer = setTimeout(() => {
    if (rejoin && role === "guest") join(code, { fromMatch: Boolean(online) });
  }, delay);
}

function clearRejoin() {
  clearTimeout(rejoin?.timer);
  rejoin = null;
}

function leaveGuest() {
  clearRejoin();
  clearTimeout(joinRetryTimer);
  online = null;
  attemptId++;
  clearTimeout(prefetchTimer);
  prefetch = null;
  fetchingRelay = false;
  guest?.leave();
  guest = null;
  role = null;
  store.remove(LAST_CODE_KEY);
  session.remove(RELAY_KEY);
  clearChat();
  forgetMatch();
  releaseWakeLock();
}

/* ---- online matches ---- */

function endOnline() {
  online = null;
  clearTimeout(joinRetryTimer);
}

function cancelSearch() {
  search?.cancel();
  search = null;
}

// The Try again button: its label, and whether it shows.
function setRetry(show, action = "join") {
  retryAction = action;
  $("netRetryLabel").textContent = action === "search" ? "Search again" : "Try again";
  $("netRetryBtn").classList.toggle("hidden", !show);
}

// What this player would host with, shown to the players matched with them.
function matchSettings() {
  return { you: "Host plays Red", scoring: "Scored game" };
}

function describeSettings(settings) {
  const parts = Object.values(settings ?? {}).map(String).filter(Boolean);
  return parts.length ? `Host's game: ${parts.join(", ")}.` : "";
}

function startSearch() {
  closeAll();
  cancelSearch();
  if (role === "host") stopHosting();
  else if (role === "guest") leaveGuest();
  endOnline();
  clearChat();
  forgetMatch();
  if (game.current()?.mode === "network") game.endGame();

  game.showPanel("net");
  $("hostView").classList.add("hidden");
  $("matchView").classList.add("hidden");
  $("newCodeBtn").classList.add("hidden");
  $("netTitle").textContent = "Online match";
  setRetry(false);
  if (navigator.onLine === false) {
    setNetStatus("Online matches need a connection.", true);
    setRetry(true, "search");
    return;
  }

  const mine = new MatchSearch({
    clientKey: clientKey(),
    size: MATCH_SIZE,
    code: generateCode(),
    name: getSettings().name ?? "",
    settings: matchSettings(),
  });
  search = mine;
  setNetStatus("Searching for players\u2026 0:00");
  mine.addEventListener("status", ({ detail }) => {
    if (search !== mine) return;
    const others = detail.searching;
    setNetStatus(
      `Searching for players\u2026 ${formatWait(detail.waitedMs)}` +
        (others > 0 ? ` (${others} other${others === 1 ? "" : "s"} searching)` : "")
    );
  });
  mine.addEventListener("error", ({ detail }) => {
    if (search !== mine) return;
    search = null;
    setNetStatus(detail.message, true);
    setRetry(true, "search");
  });
  mine.addEventListener("matched", ({ detail }) => {
    if (search !== mine) return;
    search = null;
    onMatched(detail);
  });
  mine.start();
}

function onMatched(detail) {
  session.set(
    MATCH_KEY,
    makeMatchRecord({ role: detail.role, code: detail.code, size: MATCH_SIZE, players: detail.players.map((p) => p.name.trim() || "Player"), settings: detail.settings })
  );
  const names = detail.players.map((p) => p.name.trim() || "Player");
  $("netTitle").textContent = "Match found";
  $("matchPlayers").textContent = names.length ? `Match found: ${names.join(" vs ")}.` : "Match found.";
  $("matchOptions").textContent = describeSettings(detail.settings);
  if (detail.role === "host") {
    startHosting({ seed: null }, { code: detail.code });
  } else {
    closeAll();
    online = { role: "guest", code: detail.code, since: Date.now() };
    join(detail.code, { fromMatch: true });
  }
  // startHosting and join reset the title; a match keeps its own.
  $("matchView").classList.remove("hidden");
  $("netTitle").textContent = "Match found";
}

/* ---- reopening an online match after a reload ---- */

let touchedAt = 0;

function savedMatch() {
  const record = parseMatchRecord(session.get(MATCH_KEY));
  if (!record) session.remove(MATCH_KEY);
  return record;
}

function forgetMatch() {
  session.remove(MATCH_KEY);
}

// The record only goes stale when the tab has been idle: a live session
// keeps it fresh, so a long game can still be reopened.
function touchMatch() {
  if (!role || Date.now() - touchedAt < 30000) return;
  touchedAt = Date.now();
  const record = savedMatch();
  if (record) session.set(MATCH_KEY, makeMatchRecord(record));
}

// So a reload hosts this code again, as an ordinary party.
function keepPartyForReload() {
  const m = savedMatch() ?? { players: [], settings: {} };
  session.set(MATCH_KEY, makeMatchRecord({ ...m, role: "host", code, size: MATCH_SIZE }));
}

// Never searches again: a host reopens the same code, a guest rejoins it.
function resumeMatch(record) {
  touchedAt = Date.now();
  session.set(MATCH_KEY, makeMatchRecord(record));
  if (record.role === "host") {
    startHosting({ seed: null }, { code: record.code, resume: true, plain: record.players.length === 0, since: Date.now() });
  } else {
    online = { role: "guest", code: record.code, since: Date.now(), resumed: true };
    join(record.code, { fromMatch: true });
    $("matchPlayers").textContent = "Reopened your online match.";
    $("matchOptions").textContent = "";
    $("matchView").classList.remove("hidden");
  }
}

/* ---- both ---- */

function closeAll() {
  clearTimeout(hostWaitTimer);
  clearTimeout(joinRetryTimer);
  // A relay fetch still in flight belongs to the attempt being closed.
  attemptId++;
  clearTimeout(prefetchTimer);
  fetchingRelay = false;
  host?.close();
  host = null;
  guest?.close();
  guest = null;
}

function setNetStatus(text, error = false) {
  const el = $("netStatus");
  el.textContent = text;
  el.classList.toggle("error", error);
}

// The line under the board in a network game.
function renderBar(problem) {
  syncChat();
  const g = game.current();
  const bar = $("netBar");
  if (!g || g.mode !== "network") {
    bar.classList.add("hidden");
    return;
  }
  let tone = "busy";
  let text;
  if (role === "host") {
    if (host?.links.size) {
      tone = "ok";
      text = "Connected. You are Red.";
    } else {
      tone = "warn";
      text = `Opponent disconnected. They can rejoin with ${code}.`;
    }
  } else if (role === "guest") {
    const fresh = Date.now() - lastState < GUEST_STALE_MS;
    if (rejoin) {
      tone = "warn";
      text = "Host disconnected. Reconnecting.";
    } else if (guest?.status === "connected" && fresh) {
      tone = "ok";
      text = viaRelay ? "Connected to the host via relay. You are Yellow." : "Connected to the host. You are Yellow.";
    } else if (guest?.status === "connected") {
      tone = "warn";
      text = "The connection looks stale.";
    } else if (fetchingRelay || (guest?.status === "connecting" && mode === "relay")) {
      text = "Reconnecting. Trying another route.";
    } else if (guest?.status === "connecting" || guest?.status === "dropped") {
      text = "Reconnecting.";
    } else {
      tone = "error";
      text = "Disconnected.";
    }
  } else {
    tone = "error";
    text = "Not connected.";
  }
  if (problem) {
    tone = "error";
    text = problem;
  }
  bar.dataset.tone = tone;
  $("netBarText").textContent = online && !problem ? `Online match. ${text}` : text;
  bar.classList.remove("hidden");
}

async function acquireWakeLock() {
  try {
    if (!wakeLock && "wakeLock" in navigator && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => {
        wakeLock = null;
      });
    }
  } catch {
    // Refused or unsupported: the screen may sleep, nothing else changes.
  }
}

function releaseWakeLock() {
  wakeLock?.release().catch(() => {});
  wakeLock = null;
}

function tick() {
  if (role === "host" && host) {
    // A guest silent this long has probably gone; its seat reopens.
    if (host.links.size && Date.now() - lastHeard > HOST_SILENCE_MS) {
      host.dropAll();
      game.refresh();
    }
  }
  if (role === "guest") {
    // A link can look open with nobody on the other end.
    const since = lastState || connectedAt;
    if (!rejoin && guest?.status === "connected" && since && Date.now() - since > HOST_GONE_MS) startRejoin();
    renderBar();
  }
  touchMatch();
}

export function initMultiplayer({ joinCode } = {}) {
  game.setNet(adapter);
  initChat({ send: sendChat, kick: kickGuest });

  $("joinForm").addEventListener("submit", (e) => {
    e.preventDefault();
    join($("joinInput").value);
  });
  $("joinInput").addEventListener("input", (e) => {
    const c = normaliseCode(e.target.value);
    if (c !== e.target.value) e.target.value = c;
  });
  $("copyLinkBtn").addEventListener("click", async () => {
    $("copyLinkLabel").textContent = (await copyText(joinLink(code))) ? "Copied" : "Copy failed";
  });
  $("newCodeBtn").addEventListener("click", () => {
    if (role === "host") {
      forgetBans();
      restartWithFreshCode();
    }
  });
  $("netRetryBtn").addEventListener("click", () => {
    if (retryAction === "search") startSearch();
    else if (role === "guest" || code) join(code, { fromMatch: Boolean(online) });
  });
  $("netCancelBtn").addEventListener("click", () => {
    cancelSearch();
    if (role === "host") {
      forgetBans();
      stopHosting();
    } else leaveGuest();
    online = null;
    game.endGame();
  });
  $("findMatchBtn").addEventListener("click", () => startSearch());

  // The steady beat, which doubles as the host's heartbeat.
  setInterval(() => role === "host" && broadcast(), SNAPSHOT_MS);
  setInterval(tick, TICK_MS);
  setInterval(() => role === "guest" && guest?.send({ type: "ping" }), PING_MS);

  // The page is going: guests keep the code and rejoin when it reopens.
  window.addEventListener("pagehide", () => {
    if (role !== "host" || !host) return;
    if (game.current()?.mode === "network" || host.links.size) keepPartyForReload();
    host.send({ type: "host-reload" });
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (role && adapter.connected()) acquireWakeLock();
    // Back from the background with a channel that died meanwhile.
    if (role === "guest" && guest?.status === "dropped") join(code);
  });

  // A reload during an online match: reopen it. A join link, or a shared
  // replay in the address, is what the person asked for instead.
  const record = savedMatch();
  if (record) {
    if (normaliseCode(joinCode)) forgetMatch();
    else if (!new URLSearchParams(location.search).has("watch")) resumeMatch(record);
  }

  // From a join link, or from last time.
  const initial = normaliseCode(joinCode) || readStored(LAST_CODE_KEY) || "";
  if (initial) $("joinInput").value = initial;
  hydrateIcons($("net"));
}
