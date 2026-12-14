// The chat panel: a speech bubble button, an unread badge and a small panel.
// Only DOM here. What is sent, relayed, cleaned and rate limited is in
// multiplayer.js and chat-relay.js. Messages are drawn with textContent only.

import { CHAT_MAX, CHAT_KEEP, QUICK_CHAT, chatEnabled, setChatEnabled } from "./chat-core.js";

const $ = (id) => document.getElementById(id);
const NEAR_LIMIT = CHAT_MAX - 30;

let hooks = { send() {}, kick() {} };
let open = false;
let connected = false;
let self = null; // side of this device's player
let other = null; // { side, name } of the other player, once there is one
let canKick = false;
let unread = 0;
let slowTimer = null;
let lastSession = "";
const muted = new Set(); // sides, this session on this device only

export function initChat(next) {
  hooks = next;

  $("chatBtn").addEventListener("click", () => setOpen(!open));
  $("chatClose").addEventListener("click", () => setOpen(false));
  $("chatOff").addEventListener("click", () => setEnabled(false));
  $("chatSwitch").addEventListener("click", () => setEnabled(!chatEnabled()));

  const input = $("chatInput");
  input.maxLength = CHAT_MAX;
  // Typing here must never reach the game's shortcuts.
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") setOpen(false);
  });
  input.addEventListener("input", updateCounter);
  $("chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    send(input.value);
    input.value = "";
    updateCounter();
  });

  const quick = $("chatQuick");
  for (const text of QUICK_CHAT) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chat-chip";
    b.textContent = text;
    b.addEventListener("click", () => send(text));
    quick.append(b);
  }

  $("chatPeople").addEventListener("click", (e) => {
    if (!other) return;
    if (e.target.closest("[data-chat-mute]")) {
      if (muted.has(other.side)) muted.delete(other.side);
      else muted.add(other.side);
      renderPeople();
    } else if (e.target.closest("[data-chat-kick]")) {
      if (window.confirm(`Remove ${other.name}?`)) hooks.kick();
    }
  });

  renderSwitch();
  updateCounter();
}

function send(text) {
  if (!chatEnabled() || !connected) return;
  hooks.send(text);
}

function setEnabled(on) {
  setChatEnabled(on);
  if (!on) setOpen(false);
  renderSwitch();
  render();
}

function renderSwitch() {
  const on = chatEnabled();
  const el = $("chatSwitch");
  el.setAttribute("aria-checked", String(on));
  el.querySelector(".switch-state").textContent = on ? "On" : "Off";
}

function setOpen(next) {
  open = next && chatEnabled() && connected;
  $("chatPanel").classList.toggle("hidden", !open);
  $("chatBtn").setAttribute("aria-expanded", String(open));
  if (open) {
    unread = 0;
    renderBadge();
    scrollDown(true);
    $("chatInput").focus();
  } else if (document.activeElement && $("chatPanel").contains(document.activeElement)) {
    $("chatBtn").focus();
  }
}

function render() {
  const show = connected && chatEnabled();
  $("chat").classList.toggle("hidden", !show);
  if (!show && open) setOpen(false);
  renderPeople();
}

function renderBadge() {
  const badge = $("chatBadge");
  badge.textContent = unread > 9 ? "9+" : String(unread);
  badge.classList.toggle("hidden", unread === 0);
  $("chatBtn").setAttribute("aria-label", unread ? `Chat, ${unread} unread` : "Chat");
}

function renderPeople() {
  const box = $("chatPeople");
  box.replaceChildren();
  if (!other) return;
  const name = document.createElement("span");
  name.className = "chat-person";
  name.textContent = other.name;
  box.append(name);

  const mute = document.createElement("button");
  mute.type = "button";
  mute.className = "chat-link";
  mute.dataset.chatMute = "";
  mute.textContent = muted.has(other.side) ? "Unmute" : "Mute";
  mute.setAttribute("aria-label", `${mute.textContent} ${other.name}`);
  box.append(mute);

  if (canKick) {
    const kick = document.createElement("button");
    kick.type = "button";
    kick.className = "chat-link chat-kick";
    kick.dataset.chatKick = "";
    kick.textContent = "Remove";
    kick.setAttribute("aria-label", `Remove ${other.name} from the game`);
    box.append(kick);
  }
}

// Called by multiplayer.js whenever the connection or the players change.
export function setSession(next) {
  const key = JSON.stringify([Boolean(next.connected), next.self ?? null, next.other ?? null, Boolean(next.canKick)]);
  if (key === lastSession) return;
  lastSession = key;
  connected = Boolean(next.connected);
  self = next.self ?? null;
  other = next.other ?? null;
  canKick = Boolean(next.canKick && other);
  render();
}

function scrollDown(force) {
  const log = $("chatLog");
  const nearEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  if (force || nearEnd) log.scrollTop = log.scrollHeight;
}

function addLine(li) {
  const log = $("chatLog");
  const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(li);
  while (log.children.length > CHAT_KEEP) log.firstChild.remove();
  if (stick) log.scrollTop = log.scrollHeight;
}

// { from: side, name, text }, already cleaned by the host.
export function addMessage({ from, name, text }) {
  if (!chatEnabled()) return;
  const mine = from === self;
  if (!mine && muted.has(from)) return;
  const li = document.createElement("li");
  li.className = mine ? "chat-line mine" : "chat-line";
  const who = document.createElement("span");
  who.className = "chat-name";
  who.textContent = `${mine ? "You" : name}: `;
  const body = document.createElement("span");
  body.textContent = text;
  li.append(who, body);
  addLine(li);
  if (!mine && !open) {
    unread++;
    renderBadge();
  }
}

export function addSystem(text) {
  if (!chatEnabled()) return;
  const li = document.createElement("li");
  li.className = "chat-line system";
  li.textContent = text;
  addLine(li);
}

export function showSlow() {
  const note = $("chatNote");
  note.textContent = "Slow down a little.";
  clearTimeout(slowTimer);
  slowTimer = setTimeout(() => (note.textContent = ""), 3000);
}

// The session ended: nothing is kept.
export function clearChat() {
  $("chatLog").replaceChildren();
  $("chatNote").textContent = "";
  unread = 0;
  muted.clear();
  other = null;
  connected = false;
  canKick = false;
  lastSession = "";
  renderBadge();
  render();
}

function updateCounter() {
  const left = CHAT_MAX - [...$("chatInput").value].length;
  const el = $("chatCount");
  el.textContent = left <= CHAT_MAX - NEAR_LIMIT ? String(left) : "";
}
