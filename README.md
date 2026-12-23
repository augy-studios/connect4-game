# Connect 4 Game

Connect 4 against a computer from Easy to Expert, on one device between two
people, or between two devices, best on the same network. Every game has a seed that
can be copied and played again, unlimited undo, an instant replay at the end,
and a leaderboard for wins.

Live at <https://connect4.uwuapps.org>. A PWA: once opened, it plays offline.

## What runs where

| Part | Runs on |
| --- | --- |
| `main-site/`, the PWA and its leaderboard API (`main-site/api/`) | Vercel, root directory `main-site` |
| Database, `connect4_*` tables | The shared uwuapps Supabase project |
| Network games | Browser to browser over WebRTC. PeerJS's public broker introduces the two devices. When they cannot reach each other directly, the guest retries through Cloudflare's TURN relay, with short-lived credentials from `main-site/api/turn.js` |
| Relay credentials | Cloudflare Realtime TURN, key `CF_TURN_KEY_ID` |

There is nothing on the VPS.

**Privacy.** PeerJS's broker sees both devices' IP addresses while it pairs
them. When the relay is used, Cloudflare also sees both IP addresses and how
much traffic passes, never the moves: the data channel is DTLS encrypted end
to end.

## Layout

```text
README.md
docs/            the specs this is built to
migrations/      SQL to run in the Supabase SQL editor, in number order
scripts/         pre-deploy checks and the engine tests
main-site/       the site Vercel deploys, including api/
```

`docs/` holds the specs this is built to: `uwuapps-theme.md`,
`uwuapps-retrofit-time-mode.md`, `update-bar-spec.md`, `STUN-p2p-spec.md` and
`CFTURN-p2p-spec.md`, the relay fallback on top of the STUN one, and
`liquid-glass-spec.md`, how the liquid glass works. `main-site/README.md` covers the app
itself: the modes, scoring, anti-cheat, network games and the API.

## First setup

1. Run every file in `migrations/`, in number order, in the Supabase SQL
   editor of the shared uwuapps project. Each is safe to run again. Never
   edit one that has been run; a change is a new numbered file.
2. On the Vercel project (root directory `main-site`), set the variables in
   `main-site/.env.example`: `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`, and
   for the relay `CF_TURN_KEY_ID` and `CF_TURN_API_TOKEN` (a key made under
   **Realtime > TURN Server** in the Cloudflare dashboard; best as team-level
   shared variables linked to each project).
3. Add the relay's rate limit: in the Vercel project, **Firewall > Configure >
   New rule**. If Request Path equals `/api/turn`, then Rate Limit, keyed by
   IP, 30 requests per 60 seconds, action Deny (429). This is the relay's cost
   guard.
4. Add the domain `connect4.uwuapps.org` to the Vercel project.
5. Deploy.

Without the Supabase variables the site still works in full; the API answers
`not_configured` and every game says it is not scored. Without the Cloudflare
ones, `/api/turn` answers 503 and network games stay STUN only, exactly as
before the relay.

## Online matches

"Find a match" (Network, in the setup panel) pairs a player with a stranger who
is searching too, then plays over the usual STUN and relay pairing. Connect 4
is two players, so there is no size picker.

- `js/matchmaking.js` polls `POST /api/match` about every two seconds.
  `api/match.js` calls the shared queue in the database
  (`migrations/002_uwugames_matchmaking.sql`, one table for every uwugames
  app, safe to run again).
- Skill first: the player's percentile (0 to 1) of their best win among every
  name's best on the leaderboard, worked out on the server by
  `connect4_match_skill` (`migrations/003_connect4_match_skill.sql`, applied
  by hand) from games this browser started. Only computer wins and a network
  game's Red side link to a browser; a Yellow win does not. No history is
  unrated, counted as 0.5. The window starts at plus or minus 0.1 and widens
  until, after 30 seconds, anyone matches.
- The longest waiting player hosts, with their options. A host nobody joins
  within 30 seconds stops and offers "Search again"; a guest retries an
  unready host for about 20 seconds. The game is the normal network game and
  is scored as usual.
- Vercel Firewall rule, set by hand in the dashboard: path `/api/match`, keyed
  by IP, 120 requests per 60 seconds, Deny.
- A reload does not end an online match. The tab remembers it
  (`sessionStorage`, `connect4.onlineMatch`: role, code, size, players,
  settings, and a time it refreshes while the session is live) and drops it when
  the player leaves, cancels or ends the party, or it is 15 minutes stale. After
  a reload the host reopens the same code as an ordinary party, never touching
  the stored personal host code, and starts the game by hand; the guest rejoins
  the same code, retrying every 2 seconds for up to 20 seconds while the host
  reloads too. It never searches again, and a game in progress restarts from
  the lobby. Logic in `js/match-resume.js`, tested by `scripts/test-resume.mjs`.

## Live chat

In every network game and online match, in the lobby and during play, a
speech bubble button opens a small chat panel.

- Peer to peer only, over the game's own connection, relayed by the host.
  Nothing is sent to or stored on any server, and it is gone when the game
  ends.
- Free text up to 140 characters, plus one-tap quick reactions. The host runs
  every message (its own included) through the GFTV word filter
  (`js/chat-core.js`, the same lists as links.gftv.asia), strips links, and
  relays the cleaned text; a guest's own copy of the filter is only a courtesy.
- Rate limit, enforced by the host: 3 messages per 5 seconds per player, then
  "Slow down a little."
- Mute the other player (this device, this session) from the panel. Chat can be
  turned off in Settings or from the panel: no chat button, nothing sent,
  incoming chat dropped (a host still relays for the other player).
- The host can remove the other player ("Remove" in the panel, with a
  confirm). The guest sees "The host removed you from the game.", and its peer
  id is refused for the rest of the session. The host's code is replaced, as
  when a guest leaves.
- Kicks also use a hidden random per-browser id, so a reload does not get
  round them. The id is not the leaderboard key and never leaves the game
  connection.
- `js/chat-relay.js` holds the host's decisions with no DOM, tested by
  `scripts/test-chat.mjs`. An older build ignores chat messages it does not
  know, so `PROTOCOL_VERSION` was unchanged then; the hidden id raised it to 2.

## The relay: cost and emergency stop

Cloudflare bills relayed data sent to clients: the first 1,000 GB a month is
free, then $0.05 per GB. Only games whose direct path failed use it, at about
80 MB per relayed guest-hour. Watch usage under **Realtime** in the
Cloudflare dashboard. To switch the relay off, fastest first:

1. Delete or regenerate the TURN key in the Cloudflare dashboard. Immediate.
   To turn it back on, make a new key, update `CF_TURN_KEY_ID` and
   `CF_TURN_API_TOKEN` in Vercel, and redeploy.
2. Set `TURN_DISABLED` to any value in Vercel and redeploy. Keeps the key.
   Remove it and redeploy to turn the relay back on.

Either way games fall back to STUN only. Credentials already handed out keep
working until their 4 hour TTL ends, unless the key is deleted.

## Before every deploy

1. Bump `VERSION` in `main-site/sw.js`. Without it, returning visitors keep
   the previous build and never see the update bar.
2. Run the checks, from the repo root, with Node 20 or later and nothing to
   install:

```text
node scripts/check-sw.mjs          # the worker only activates when asked
node scripts/check-precache.mjs    # everything the app loads works offline
node scripts/check-theme.mjs       # pre-paint script matches js/theme.js
node scripts/check-turn.mjs        # no TURN URL or credential in the site
node scripts/test-engine.mjs       # rules, seeds, the computer, scoring
node scripts/test-verify.mjs       # the API's game check, without a database
node scripts/test-match.mjs        # /api/match input checks, without a database
node scripts/test-resume.mjs       # reopening an online match after a reload
node scripts/test-chat.mjs         # chat filter, rate limit, host relay and kick list
```

**If you change `main-site/js/engine.js`,** games played on the old build stop
verifying: the API replays every game with the code it has now, and a changed
computer or score makes an open tab's game fail the check. Deploy such changes
when a few refused submissions from open tabs are acceptable.
