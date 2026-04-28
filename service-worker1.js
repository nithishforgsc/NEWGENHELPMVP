const CACHE_NAME = "ngh-mvp-v2";
const ASSETS = [
    "./index1.html",
    "./style1.css",
    "./script1.js",
    "./firebase1.js",
    "./manifest1.json",
    "https://fonts.googleapis.com/css2?family=Montserrat:wght@400;700;900&display=swap",
    "https://unpkg.com/maplibre-gl@3.6.2/dist/maplibre-gl.js",
    "https://unpkg.com/maplibre-gl@3.6.2/dist/maplibre-gl.css",
    "https://unpkg.com/deck.gl@8.9.0/dist.min.js"
];

self.addEventListener("install", (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then(c => c.addAll(ASSETS).catch(() => {}))
    );
    self.skipWaiting();
});

self.addEventListener("activate", (e) => {
    e.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
        )
    );
    self.clients.claim();
});

self.addEventListener("fetch", (e) => {
    if (e.request.method !== "GET") return;
    e.respondWith(
        fetch(e.request).catch(() => caches.match(e.request))
    );
});
