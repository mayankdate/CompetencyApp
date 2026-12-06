/*
  service-worker.js — makes the app work offline. MUST stay at the root.

    install  — download and cache every app file.
    activate — delete caches from older versions.
    fetch    — serve app files from the cache; everything else (e.g. the
               upload to the database) goes straight to the network.

  APP_VERSION_TAG must equal APP_VERSION in js/config.js. Bump both
  whenever ANY file in FILES_TO_CACHE changes, or phones keep old files.
  All files are local (no CDN), so offline setup cannot fail because an
  outside website is down.
*/
const APP_VERSION_TAG = "v0.07";
const CACHE_NAME = "competency-app-" + APP_VERSION_TAG;

const FILES_TO_CACHE = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/style.css",
  "./js/vendor/localforage.min.js",
  "./js/config.js",
  "./js/storage.js",
  "./js/sync.js",
  "./js/app.js",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // cache: "reload" bypasses the browser's HTTP cache so we never
      // store a stale copy of a file under a new version.
      .then((cache) => cache.addAll(FILES_TO_CACHE.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("competency-app-") && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;                       // uploads: network only
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;        // other sites: network only

  // Page loads (including ?rid=... links) always get the cached app page.
  if (req.mode === "navigate") {
    event.respondWith(
      caches.match("./index.html").then((cached) => cached || fetch(req))
    );
    return;
  }
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => cached || fetch(req))
  );
});
