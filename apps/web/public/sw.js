/* ============================================================================
   Nodus — Versioned Service Worker (Phase 3 Offline-First Shell)
   Security rules:
     - NEVER caches /api/v1/* responses, Supabase Auth tokens, or private JSON.
     - Safely waits before activating updates (SKIP_WAITING message required)
       so unsynchronized IndexedDB outbox records are never disrupted mid-sync.
     - Background Sync (`sync` event) is strictly progressive enhancement:
       notifies open clients to flush the IndexedDB outbox where supported.
   ============================================================================ */

const CACHE_VERSION = "nodus-v3.0.0";
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const ASSET_CACHE = `${CACHE_VERSION}-assets`;
const SYNC_TAG = "nodus-outbox-sync";

const PRECACHE_URLS = [
  "/",
  "/home",
  "/chats",
  "/contacts",
  "/notifications",
  "/settings",
  "/profile",
  "/offline",
  "/manifest.webmanifest",
  "/icon.svg",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      // Best-effort precache so a single slow/dynamic route doesn't abort install
      await Promise.allSettled(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => undefined)
        )
      );
    })
  );
  // Intentionally do NOT call self.skipWaiting() automatically so active tabs
  // finishing an offline sync can decide when it is safe to activate the update.
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("nodus-") && !key.startsWith(CACHE_VERSION))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

function isPrivateOrApiRequest(url) {
  if (url.pathname.startsWith("/api/")) return true;
  if (url.pathname.startsWith("/socket.io")) return true;
  if (url.pathname.startsWith("/auth/")) return true;
  if (url.hostname.includes("supabase")) return true;
  if (url.port === "4000") return true;
  return false;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (isPrivateOrApiRequest(url)) return;

  // Navigation requests: network-first with cached shell / offline fallback
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(request);
          if (networkRes.ok && url.origin === self.location.origin) {
            const cache = await caches.open(SHELL_CACHE);
            cache.put(request, networkRes.clone()).catch(() => undefined);
          }
          return networkRes;
        } catch {
          const exact = await caches.match(request, { ignoreSearch: true });
          if (exact) return exact;
          const offlinePage = await caches.match("/offline");
          if (offlinePage) return offlinePage;
          return new Response(
            "<!doctype html><html><body style='background:#050814;color:#f1f5ff;font-family:system-ui;padding:2rem;text-align:center'><h1>You are offline</h1><p>Open Nodus from your installed home screen after visiting once online.</p></body></html>",
            { headers: { "Content-Type": "text/html; charset=utf-8" }, status: 503 }
          );
        }
      })()
    );
    return;
  }

  // Same-origin Next.js static bundles & icons: stale-while-revalidate
  if (
    url.origin === self.location.origin &&
    (url.pathname.startsWith("/_next/static/") ||
      url.pathname.endsWith(".svg") ||
      url.pathname.endsWith(".png") ||
      url.pathname.endsWith(".webp") ||
      url.pathname.endsWith(".woff2") ||
      url.pathname === "/manifest.webmanifest")
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(ASSET_CACHE);
        const cached = await cache.match(request);
        const fetchPromise = fetch(request)
          .then((res) => {
            if (res.ok) {
              cache.put(request, res.clone()).catch(() => undefined);
            }
            return res;
          })
          .catch(() => cached);
        return cached || (await fetchPromise) || Response.error();
      })()
    );
  }
});

// Progressive Background Sync (Chromium only; Safari/Firefox use foreground fallback)
self.addEventListener("sync", (event) => {
  if (event.tag === SYNC_TAG) {
    event.waitUntil(
      (async () => {
        const allClients = await self.clients.matchAll({
          includeUncontrolled: true,
          type: "window",
        });
        for (const client of allClients) {
          client.postMessage({ type: "NODUS_BACKGROUND_SYNC" });
        }
      })()
    );
  }
});
