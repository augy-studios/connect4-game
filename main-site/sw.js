// Service worker for Connect 4 Game.
//
// BUMP VERSION ON EVERY CHANGE TO THIS SITE. Not only when this file
// changes: any edit under main-site/ is a new build, and the browser only
// sees an update when this file differs byte for byte.
//
// What happens to each request:
//
//   navigation              the shell this worker owns, network if absent
//   /api/                   not intercepted: the leaderboard and the relay
//                           credentials (/api/turn, a POST) need the network
//   same origin assets      cache first
//   Google Fonts            cache first, in a cache that outlives versions
//   other cross origin      not intercepted (analytics, ads, and PeerJS and
//                           its broker, which STUN-p2p-spec.md says to leave
//                           to the network)
//   anything but GET        not intercepted
//
// Rules that are easy to break here:
//
// 1. skipWaiting and clients.claim happen only when a person presses Reload
//    on the update bar, which posts 'skip-waiting'. Neither appears in
//    install or activate. scripts/check-sw.mjs fails if that stops being true.
//
// 2. Navigations are answered from this worker's own shell, not the network.
//    The shell's modules are cache first, so a network page would pair a new
//    index.html with the previous build's JavaScript. New versions arrive
//    through the update bar, all at once.
//
// 3. Precache entries are fetched one at a time with cache: 'reload'. addAll
//    fails the whole install on one bad path, and without 'reload' a bumped
//    worker can fill its new cache from the HTTP cache's old files.
//
// 4. Nothing under /api/ is ever cached. A cached leaderboard or start
//    ticket is a wrong answer, not a stale one, and cached TURN credentials
//    (CFTURN-p2p-spec.md) are a spending token that expires.
//
// 5. The computer's Web Worker (js/ai-worker.js) and the engine it runs are
//    precached like any other module, so the computer plays offline.

const VERSION = "connect4-v12";

const SHELL = `connect4-shell-${VERSION}`;

// Not versioned: a font file does not change with the app.
const FONTS = "connect4-fonts-v1";

// Everything else is deleted on activate, including the old template's
// "connect4-v1" cache.
const KEEP = new Set([SHELL, FONTS]);

const FONT_CSS = "https://fonts.googleapis.com/css2?family=Jua&display=swap";

// Addresses the browser asks for. "/index.html" is absent because cleanUrls
// redirects it to "/", and a redirected response cannot answer a
// navigation. 404.html is absent: offline, an unknown path gets the shell.
// XCF-main.png is absent: it is the og:image, which only crawlers fetch.
const PRECACHE = [
  "/",

  "/css/theme.css",
  "/css/style.css",
  "/css/liquid-glass.css",

  "/js/app.js",
  "/js/ai-worker.js",
  "/js/api.js",
  "/js/board.js",
  "/js/chat-core.js",
  "/js/chat-relay.js",
  "/js/chat.js",
  "/js/computer.js",
  "/js/confetti.js",
  "/js/engine.js",
  "/js/game.js",
  "/js/glass.js",
  "/js/glass-blobs.js",
  "/js/glass-page.js",
  "/js/icons.js",
  "/js/leaderboard.js",
  "/js/match-resume.js",
  "/js/matchmaking.js",
  "/js/multiplayer.js",
  "/js/net.js",
  "/js/player-id.js",
  "/js/qr.js",
  "/js/replay.js",
  "/js/settings.js",
  "/js/theme.js",
  "/js/ui.js",
  "/js/update-bar.js",

  "/manifest.json",
  "/favicon.ico",
  "/XCF-192.png",
  "/XCF-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(Promise.all([fillShell(), warmFonts()]));
  // No skipWaiting. The new worker waits until somebody accepts the update.
});

async function fillShell() {
  const cache = await caches.open(SHELL);
  const failed = [];

  await Promise.all(
    PRECACHE.map(async (path) => {
      try {
        const response = await fetch(new Request(path, { cache: "reload" }));
        if (!response.ok) throw new Error(`${response.status}`);
        if (response.redirected) throw new Error("redirected");
        await cache.put(path, response);
      } catch (cause) {
        failed.push(`${path} (${cause?.message ?? cause})`);
      }
    })
  );

  if (failed.length) {
    console.warn(
      `[connect4] ${failed.length} of ${PRECACHE.length} precache entries failed. ` +
        `Offline is degraded, not off:\n  ${failed.join("\n  ")}`
    );
  }
}

// The Jua stylesheet and its Latin file, so a first visit followed straight
// by going offline still gets the right font. Best effort: a failure here
// costs the font, never the install.
async function warmFonts() {
  try {
    const cache = await caches.open(FONTS);
    if (await cache.match(FONT_CSS)) return;

    const css = await fetch(FONT_CSS, { mode: "cors" });
    if (!css.ok) return;
    const text = await css.clone().text();
    await cache.put(FONT_CSS, css);

    const latin = text.match(/\/\* latin \*\/[^}]*?url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/);
    if (latin) {
      const file = await fetch(latin[1], { mode: "cors" });
      if (file.ok) await cache.put(latin[1], file);
    }
  } catch {
    // Offline during install, or fonts blocked. The fallback font is fine.
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => !KEEP.has(key)).map((key) => caches.delete(key)));
    })()
  );
  // No clients.claim, for the same reason there is no skipWaiting above.
});

self.addEventListener("message", (event) => {
  const data = event.data;
  const type = typeof data === "string" ? data : data?.type;

  if (type === "version") {
    event.source?.postMessage({ type: "version", version: VERSION });
    return;
  }

  // The only way either of these is ever called. js/update-bar.js posts it
  // when the reader presses Reload, and reloads on controllerchange.
  if (type === "skip-waiting") {
    event.waitUntil(self.skipWaiting().then(() => self.clients.claim()));
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (request.headers.has("range")) return;

  const url = new URL(request.url);

  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    event.respondWith(font(request));
    return;
  }

  // Analytics, ads and PeerJS go straight to the network, and simply fail
  // offline.
  if (url.origin !== self.location.origin) return;

  // The leaderboard API: network only, and the page says so offline.
  if (url.pathname.startsWith("/api/")) return;

  event.respondWith(request.mode === "navigate" ? navigation(request, url) : staticAsset(request, url));
});

async function navigation(request, url) {
  const shell = await caches.open(SHELL);

  // Join and replay links are the game page with a query; they get the
  // shell too, which is what lets a shared replay open offline.
  const own = await shell.match(url.pathname);
  if (own) return own;

  try {
    return await fetch(request);
  } catch {
    // Offline and not a page this worker holds: the game is the only page.
    return (await shell.match("/")) ?? lastResortPage();
  }
}

// Offline with nothing cached, which happens when an install was interrupted
// or the device reclaimed the storage. Never a 503 for a navigation: an
// installed app given one fails to open at all. Built from a string, since
// the case it exists for is the cache being empty.
function lastResortPage() {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Connect 4 Game</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:#e4f7e4; color:#121815; font-family:"Jua","Segoe UI",sans-serif; padding:24px; }
  main { max-width:22rem; text-align:center; }
  h1 { font-size:1.25rem; margin:0 0 .5rem; color:#1f6b3d; font-weight:normal; }
  p { font-size:.95rem; line-height:1.5; margin:0 0 1.25rem; }
  button { font:inherit; padding:.7rem 1.4rem; border:1px solid rgba(255,255,255,.65);
           border-radius:999px; background:#ccffcc; color:#121815; cursor:pointer; }
</style>
</head>
<body>
  <main>
    <h1>Connect 4 Game is not ready yet</h1>
    <p>It could not be opened offline, because it has not finished downloading.
       Connect to the internet once and it will work without a connection after that.</p>
    <button type="button" onclick="location.reload()">Try again</button>
  </main>
</body>
</html>`,
    { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

async function staticAsset(request, url) {
  const shell = await caches.open(SHELL);

  const cached = await shell.match(url.pathname);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (isCacheable(response)) await shell.put(url.pathname, response.clone());
    return response;
  } catch {
    return new Response("Offline", { status: 503 });
  }
}

async function font(request) {
  const cache = await caches.open(FONTS);

  const cached = await cache.match(request.url);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    // The stylesheet comes back opaque when the page asks for it without
    // CORS, and says `private`, which isCacheable would refuse. It is the
    // same public file for everyone on this browser, so it is kept anyway.
    if (response.ok || response.type === "opaque") await cache.put(request.url, response.clone());
    return response;
  } catch {
    return new Response("", { status: 503 });
  }
}

// Whether a same origin response may be stored. Every shell write after
// install goes through here.
function isCacheable(response) {
  if (!response || response.status !== 200) return false;
  if (response.type !== "basic" && response.type !== "default") return false;
  if (response.redirected) return false;

  const control = (response.headers.get("Cache-Control") ?? "").toLowerCase();
  if (control.includes("no-store") || control.includes("private")) return false;

  return true;
}
