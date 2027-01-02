// Keeps the offline entry screen on this PC and opens it when the server cannot
// be reached. Registered only after someone turns offline mode on. It stores
// that one screen and its files: no other page and no data goes through here.
const CACHE = "offline-screen";
const MANUAL = "/__manual-offline";
const DOWN = new Set([502, 503, 504]);

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const filesIn = (text) => [...new Set(text.match(/static\/[\w\-./~[\]()%]+?\.(?:js|css|woff2)/g) ?? [])].map((f) => `/_next/${f}`);

/** Files first, page last, so a half-finished download never replaces a working copy. */
async function prepare() {
  const page = await fetch("/offline", { cache: "no-store" });
  if (!page.ok || page.redirected) throw new Error("The offline screen could not be downloaded.");
  const cache = await caches.open(CACHE);
  const wanted = new Set(filesIn(await page.clone().text()));
  for (const url of wanted) {
    let res = await cache.match(url);
    if (!res) {
      res = await fetch(url);
      if (!res.ok) throw new Error("The offline screen could not be downloaded.");
      await cache.put(url, res.clone());
    }
    if (url.endsWith(".css")) {
      const css = await res.clone().text();
      for (const m of css.matchAll(/url\(["']?([^"')]+\.woff2)["']?\)/g)) wanted.add(new URL(m[1], new URL(url, self.location.origin)).pathname);
    }
  }
  for (const icon of ["/sk-logo.png", "/icon-192.png"]) {
    const res = await fetch(icon).catch(() => null);
    if (res?.ok) await cache.put(icon, res);
  }
  await cache.put("/offline", page);
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/_next/static/") && !wanted.has(path)) await cache.delete(req);
  }
}

let running = null;
self.addEventListener("message", (e) => {
  const reply = (body) => e.ports[0]?.postMessage(body);
  if (e.data?.type === "prepare") {
    running ??= prepare().finally(() => { running = null; });
    e.waitUntil(running.then(() => reply({ ok: true }), (err) => reply({ ok: false, error: String(err?.message ?? err) })));
  }
  if (e.data?.type === "manual") {
    e.waitUntil(
      caches.open(CACHE)
        .then((c) => (e.data.on ? c.put(MANUAL, new Response("1")) : c.delete(MANUAL)))
        .then(() => reply({ ok: true }), () => reply({ ok: false })),
    );
  }
});

const toOffline = () => Response.redirect("/offline", 302);

async function openPage(request, path) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match("/offline");
  if (path === "/offline") return saved ?? fetch(request);
  if (saved && (await cache.match(MANUAL))) return toOffline();
  try {
    const res = await fetch(request);
    return saved && DOWN.has(res.status) ? toOffline() : res;
  } catch (err) {
    if (saved) return toOffline();
    throw err;
  }
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  if (e.request.mode === "navigate") e.respondWith(openPage(e.request, url.pathname));
  else if (url.pathname.startsWith("/_next/static/") || url.pathname === "/sk-logo.png") {
    e.respondWith(caches.open(CACHE).then((c) => c.match(url.pathname)).then((hit) => hit ?? fetch(e.request)));
  }
});
