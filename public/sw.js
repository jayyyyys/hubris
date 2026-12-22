/* Notepad service worker: caches the app shell so the app opens offline.
   It never touches cross-origin requests (Supabase) or /api, and never caches POSTs. */
const VERSION = "v1";
const SHELL_CACHE = `notepad-shell-${VERSION}`;
const ASSET_CACHE = `notepad-assets-${VERSION}`;
const EXTRA_SHELL = ["/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      const assets = await caches.open(ASSET_CACHE);
      const res = await fetch("/", { cache: "reload" });
      if (!res.ok) throw new Error("shell fetch failed");
      await shell.put("/", res.clone());
      // The page that registered us loaded before we controlled it, so its scripts and styles
      // were not cached. Read them out of the shell HTML and cache them now.
      const html = await res.text();
      const urls = new Set();
      for (const m of html.matchAll(/\/_next\/static\/[^"'\\\s)<>]+/g)) urls.add(m[0]);
      await Promise.all(
        [...urls].map(async (u) => {
          try {
            const r = await fetch(u);
            if (r.ok) await assets.put(u, r);
          } catch (_) { /* cached on first use instead */ }
        }),
      );
      await Promise.all(EXTRA_SHELL.map((u) => shell.add(u).catch(() => undefined)));
    })(),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([SHELL_CACHE, ASSET_CACHE]);
      for (const key of await caches.keys()) {
        if (key.startsWith("notepad-") && !keep.has(key)) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

async function navigate(request) {
  const shell = await caches.open(SHELL_CACHE);
  try {
    const res = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000)),
    ]);
    if (res.ok && new URL(request.url).pathname === "/") await shell.put("/", res.clone());
    return res;
  } catch (_) {
    const cached = await shell.match("/");
    return cached || new Response("Offline and not yet installed. Open the app once while online.", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone());
  return res;
}

async function networkFirst(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put(request, res.clone());
    return res;
  } catch (e) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") return event.respondWith(navigate(request));
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    return event.respondWith(cacheFirst(request));
  }
  if (url.pathname === "/manifest.webmanifest") return event.respondWith(networkFirst(request));
});
