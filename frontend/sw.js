const SW_VERSION = "__SW_BUILD_HASH__";
const CACHE_NAME = `envision-fast-${SW_VERSION}`;
const CACHE_PREFIX = "envision-fast-";

const PAGE_PATHS = new Set([
  "/",
  "/home",
  "/signup",
  "/student",
  "/volunteer",
  "/admin",
  "/reset",
]);

const CACHEABLE_API_PATHS = new Set([
  "/api/auth/colleges",
  "/api/v1/auth/colleges",
]);

const PRECACHE_URLS = [
  "/",
  "/home",
  "/signup",
  "/student",
  "/volunteer",
  "/admin",
  "/reset",
  "/favicon.ico",
  "/static/css/app.min.css",
  "/static/css/intro.css",
  "/static/css/student-gz06.css",
  "/static/js/api.js",
  "/static/js/nav.js",
  "/static/js/challenge.js",
  "/static/js/login.js",
  "/static/js/signup.js",
  "/static/js/home.js",
  "/static/js/student.js",
  "/static/js/student-gz06.js",
  "/static/js/volunteer.js",
  "/static/js/admin.js",
  "/static/js/reset.js",
  "/static/js/qr.js",
  "/static/js/intro.js",
  "/static/js/fx/boot.js",
  "/static/js/fx/interactions.js",
  "/static/js/fx/loader.js",
  "/static/vendor/jsqr.min.js",
];

function isCacheableRequest(request, url) {
  if (request.method !== "GET") return false;
  if (url.origin !== self.location.origin) return false;
  const accept = (request.headers.get("accept") || "").toLowerCase();
  if (accept.includes("text/event-stream")) return false;
  const path = url.pathname;
  if (path === "/sw.js") return false;
  if (path.startsWith("/api/")) {
    return CACHEABLE_API_PATHS.has(path);
  }
  return (
    path.startsWith("/static/") ||
    path === "/favicon.ico" ||
    PAGE_PATHS.has(path)
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.allSettled(
        PRECACHE_URLS.map(async (url) => {
          try {
            const resp = await fetch(url, { cache: "no-cache" });
            if (resp && resp.ok) {
              await cache.put(url, resp);
            }
          } catch {
            // Keep install resilient if a single asset fails transiently.
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (!isCacheableRequest(request, url)) {
    return;
  }

  // Normalize HTML page & public catalog keys without query noise.
  const cacheKey = url.pathname + (url.pathname.startsWith("/static/") ? url.search : "");

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(cacheKey);

      const networkFetch = fetch(request)
        .then((resp) => {
          if (resp && resp.ok && resp.status === 200) {
            const clone = resp.clone();
            event.waitUntil(cache.put(cacheKey, clone).catch(() => {}));
          }
          return resp;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }

      const fresh = await networkFetch;
      if (fresh) {
        return fresh;
      }
      return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
    })()
  );
});
