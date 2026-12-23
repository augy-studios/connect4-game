# main-site

What Vercel deploys, served at <https://connect4.uwuapps.org>. No build step:
the files are served as they are, and `api/` holds the serverless functions.

| Path | What it is |
| --- | --- |
| `index.html` | The only page. Its `<head>` is the template for any page added later. |
| `404.html`, `404.css` | The shared not-found page, left as it was. |
| `sw.js` | Service worker: the offline shell, and the update bar's waiting worker. |
| `manifest.json` | PWA manifest. |
| `css/theme.css` | The uwuapps theme, verbatim from `docs/uwuapps-theme.md`, time-based mode included. |
| `css/style.css` | Layout and the board. Disc, board and QR colours are tokens at the top. |
| `js/` | ES modules, below. |
| `api/` | The leaderboard API and the relay credentials, below. |
| `images/` | Manifest screenshots, at the sizes `manifest.json` gives. |

## Liquid glass

The header, the chat and the dialogs are liquid glass, to
`docs/liquid-glass-spec.md` at the repo root: they bend the page behind them
in Chromium, and are frosted with lit edges elsewhere. The game card is
content, so it stays plain. `js/glass-page.js`, `js/glass-blobs.js` and `css/liquid-glass.css` are
copied from the spec unchanged; `js/glass.js` says what is glass here.
Graphics Low in Settings brings back the plain frosted glass.

## js

Every file here is precached; `scripts/check-precache.mjs` fails if one is
not. `engine.js` is pure, with no DOM, and the API imports it too, so the
browser and the server always agree on a game.

| File | What it does |
| --- | --- |
| `engine.js` | The rules, seeds, the computer (alpha-beta search), checking a finished game, and scoring. |
| `ai-worker.js`, `computer.js` | The computer's Web Worker, and the page's side of it. |
| `board.js` | The board on screen: tap a column, or arrow keys and Enter, or the number keys 1 to 7. |
| `game.js` | The game screen: setup, play, undo, result, submit, saving. |
| `replay.js` | The instant replay. |
| `net.js` | Pairing over PeerJS, from `docs/STUN-p2p-spec.md`, with the TURN fallback of `docs/CFTURN-p2p-spec.md`. |
| `match-resume.js` | What a tab remembers of its online match so a reload can reopen it. |
| `matchmaking.js` | The online match search: polls `/api/match` until paired. |
| `chat-core.js`, `chat-relay.js`, `chat.js` | Live chat: the shared filter and rate limit, the host's relay decisions, and the panel. |
| `multiplayer.js` | Network games on top of `net.js`: hosting, joining, and the messages. |
| `qr.js` | QR encoder for the join link, from uwuPromptr, so it works offline. |
| `confetti.js` | Confetti for a win, in the theme's colours. Off under reduced motion. |
| `api.js`, `leaderboard.js`, `settings.js` | The API client, and the leaderboard and settings windows, after MRT Station Guesser's. |
| `theme.js`, `icons.js`, `ui.js`, `update-bar.js`, `app.js` | Theme, inline SVG icons, modal and storage helpers, the update bar, and boot. |

## The game

**Modes.** Against the computer; two people taking turns on this device; or
two devices on one network, one hosting with a six character code, a link or a
QR code, and the other joining. The player against the computer, and a network
game's host, is Red; the seed decides who moves first.

**Seeds.** Eight letters and numbers, such as `K7XQ2MPD`. A seed decides who
moves first and every choice the computer makes, so the same seed and the same
moves are always the same game. It shows during play and at the end, where it
can be copied; paste one into the new-game screen to play that game again.
**A pasted seed is practice and is never scored**: the computer is
deterministic, so a winning line against a known seed could be replayed for
full points every time.

**The computer.** Four levels, searching further ahead each time. Easy and
Medium sometimes play a random column; Hard and Expert never do, and pick
between equally good columns by the seed. It runs in a Web Worker and never
reads the clock or `Math.random`, which is what lets the API replay a game and
check every one of its moves.

| Level | Looks ahead | Random column | Score multiplier |
| --- | --- | --- | --- |
| Easy | 2 moves | 35% | ×1 |
| Medium | 4 | 10% | ×2 |
| Hard | 6 | never | ×3.5 |
| Expert | 10 | never | ×5 |
| Network game | | | ×2 |

**Moving.** Tap or click a column. A ghost disc shows where it will land (a
setting turns this off). The last move's disc is marked and its row lit, and a
win rings its four.

**Undo.** Unlimited, in every mode, including after the game has ended, until
it is on the leaderboard. Against the computer it takes back your move and its
reply. In a network game it asks the other player, who accepts or declines.
Each undo takes 10% off a win's score. It gives no time back.

**Replay.** When a game ends the winning line stays up for a moment, then the
game plays back on the board by itself (a setting turns this off), with play,
pause, a step back or forward, a jump to either end, a slider and the move
list. It plays at 0.5×, 1×, 2× or 4×, remembered in this browser.

**Sharing a replay.** Share replay, on any finished game, makes a link such
as `/?watch=3322114&seed=K7XQ2MPD&game=hard`, through the device's share
sheet where it has one and the clipboard otherwise, after chess-game's. The
link is the whole game: the seed, each column played as one digit, and the kind
of game (`easy` to `expert` against the computer, `local` or `network`).
Nothing is stored anywhere, and a link opens offline once the site has been
visited. Opening one plays the replay from the empty board without touching
the viewer's own saved game; Close replay goes back to it, and Play this seed
fills in the new-game screen, where it is practice like any pasted seed. A
shared replay shows no score, since a link can be edited and only the
leaderboard's scores are checked.

**Scoring.** Only wins score. The "Win now" figure during play is what a win
on the next move would be worth, and it falls as the game goes on.

| | Points |
| --- | --- |
| A win | 500 |
| Each of the winner's moves under 21 | 40 |
| Each of the winner's turns | up to 20, one fewer per second taken |
| The whole game | up to 300, one fewer per second taken |

The total is multiplied by the level (table above), then each undo takes 10%
off. The whole game's time is the server's, from the start ticket to the moment
the page reports the win (`/api/game/finish`), so watching the replay or typing
a name afterwards costs nothing.

## The leaderboard and anti-cheat

Wins against the computer and network wins count; games on one device do
not. Two boards: each name's best win, and every win under a name added up.
Whoever wins, host or guest, gets the name box on their own screen and can
type any name, with their saved name filled in.

A game counts only if it started online: starting asks `/api/game/start` for a
ticket, whose seed and start time come from the server. Games started offline,
and games on a pasted seed, play the same and say they are not scored.

On submit the API trusts nothing but the name and the per-turn times. It
replays every move from the seed and refuses an illegal one. It reads the
winner off the final position. It replays the computer at every one of its
moves and refuses any that differ. It computes the score itself. It refuses:

| Code | When |
| --- | --- |
| `not_computer` | a computer move is not the one this computer plays at this level and seed |
| `not_won` | the side submitted did not win |
| `too_fast` | one of the winner's turns, or in a network game any turn, took under 0.25 s |
| `clock` | the winner's turn times add up to more than the game took on the server's clock |

The database then refuses a submission that:

| Code | When |
| --- | --- |
| `not_yours` | a computer game, or a network game's Red side, sent from a browser other than the one that started it |
| `same_device` | a network game's Yellow side, sent from the host's own browser |
| `already_submitted` | the game is already on the board |
| `mismatch` | the moves differ from the ending the page reported |
| `too_fast` | the game took under half a second per own move, or under four seconds |
| `overlap` | the game was played at the same time as another on the board under the same name |

Undos are counted on the server as they happen, from browsers that are
online, and a submission is charged the higher of that count and its own.

None of this stops somebody using a Connect 4 solver in another tab, two people
agreeing to let one of them win a network game, or an undo made offline and
then hidden. It is meant to stop scripted and replayed games, not to prove who
played the moves.

## Network games

Per `docs/STUN-p2p-spec.md` and `docs/CFTURN-p2p-spec.md`. PeerJS loads from
cdnjs only when somebody hosts or joins, and is never cached. The host holds
the game and sends it in full 20 times a second; the guest sends moves and
undo requests. A guest that reloads or drops rejoins with the same code, and
leaving on purpose retires it. A join link is `/?join=CODE`.

**Direct first, relay second.** A guest first tries for 15 seconds with STUN
only, which works on the same wifi or a hotspot. If that cannot reach the
host, it fetches TURN credentials from `/api/turn` and tries once more, for
20 seconds, with Cloudflare's relay added. The screen says "Trying another
route." meanwhile, and never shows the failure in between. After 5 seconds of
a slow direct attempt the credentials are fetched ahead. A code that needed
the relay is remembered for the tab (sessionStorage), so a reconnect goes
straight to it. If the credentials cannot be had (403, 429, 503, offline),
the guest shows the same "could not reach" message as without the relay. A
wrong code or a broker error never touches the relay. The host is unchanged
and stays STUN only; a relayed guest shows "via relay" once connected.

The relay carries DTLS encrypted packets: Cloudflare sees both IP addresses
and how much passes, never the moves. Credentials live only in memory, never
in storage. No TURN URL is in the site's files; `scripts/check-turn.mjs`
fails if one appears.

To test the relay on purpose, open the console on the guest and run
`(await import("/js/multiplayer.js")).join("CODE", { forceRelay: true })`,
then check the selected pair in `chrome://webrtc-internals` or
`about:webrtc`: it should have a `relay` candidate.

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

## Offline and updates

Everything the page loads is precached, the computer's worker and the Jua
font included, so the site opens and plays with no connection. Only the
leaderboard and network games need the network. Nothing under `/api/` is
ever cached.

A new service worker installs and waits. The update bar offers Reload or Not
now, and nothing reloads until the reader asks. Bump `VERSION` in `sw.js` on
every change to anything in this directory.

## API

| Endpoint | Body | Returns |
| --- | --- | --- |
| `POST /api/game/start` | `client_key, mode, level?` | `game_id, seed, created_at` |
| `POST /api/game/undo` | `game_id, client_key, side` | `undos` |
| `POST /api/game/finish` | `game_id, client_key, moves` | `elapsed_ms` |
| `POST /api/game/submit` | `game_id, client_key, name, side, moves, turns, undos?` | `name, score, elapsed_ms, rank, best_score, total, games, total_rank` |
| `POST /api/leaderboard/name` | `name` | `name`, cleaned, or a `400` saying why not |
| `POST /api/turn` | `{}` | `iceServers, ttl`: Cloudflare TURN credentials for 4 hours |
| `GET /api/leaderboard` | `?board=best` or `?board=total` | `board, entries`, cached 30 s |

`mode` is `computer` or `network`; `level` is `easy`, `medium`, `hard` or
`expert`. `side` is `r` or `y`. `moves` is the columns played, 0 to 6, and
`turns` the milliseconds each move took, one per move. Errors are
`{ error, message? }` with a matching status. Start and finish are limited to
120 an address per 10 minutes, and submit to 60. Submit replays the whole
game, so `vercel.json` gives it up to 60 seconds, although an Expert game
takes around a second.

`/api/turn` answers only pages on this same site, plus any origin listed in
`TURN_ALLOWED_ORIGINS`, and `403` to anything else. It answers `503` when
switched off or not configured, and `502` when Cloudflare fails. It does not
need Supabase. Its rate limit, 30 an address per minute, is a Vercel Firewall
rule, set in the dashboard rather than in code: see the root README.

## Environment variables (Vercel)

Documented in `.env.example`. `.vercelignore` keeps every env file out of
deployments, since anything in this directory would otherwise be served.

| Variable | Used for |
| --- | --- |
| `SUPABASE_URL` | The shared uwuapps project. |
| `SUPABASE_SERVICE_KEY` | Service role key. Server side only, never sent to a browser. |
| `CF_TURN_KEY_ID` | Cloudflare TURN key ID. Without it, network games stay STUN only. |
| `CF_TURN_API_TOKEN` | That key's API token. Server side only, never sent to a browser. |
| `TURN_ALLOWED_ORIGINS` | Optional. Extra origins allowed to use `/api/turn`, comma separated. |
| `TURN_DISABLED` | Optional. Any value switches the relay off, after a redeploy. |
