'use strict';

var CACHE = 'pepbros-v52';
var ASSETS = [
    '/peptide-tracker/',
    '/peptide-tracker/index.html',
    '/peptide-tracker/styles.css',
    '/peptide-tracker/data.js',
    '/peptide-tracker/db.js',
    '/peptide-tracker/app.js',
    '/peptide-tracker/redesign.js',
    '/peptide-tracker/redesign.css',
    '/peptide-tracker/art/vial.jpg',
    '/peptide-tracker/auth.js',
    '/peptide-tracker/sync.js',
    '/peptide-tracker/manifest.json',
    '/peptide-tracker/icon.png',
    '/peptide-tracker/icon.svg',
    '/peptide-tracker/logo.png',
    '/peptide-tracker/silhouette-front.png',
    '/peptide-tracker/silhouette-back.png'
];

// Pre-cache on install and take over immediately
self.addEventListener('install', function(e) {
    self.skipWaiting();
    e.waitUntil(caches.open(CACHE).then(function(c) { return c.addAll(ASSETS); }));
});

// Delete old caches and claim all clients on activate
self.addEventListener('activate', function(e) {
    e.waitUntil(
        caches.keys()
            .then(function(keys) {
                return Promise.all(keys.filter(function(k) { return k !== CACHE; }).map(function(k) { return caches.delete(k); }));
            })
            .then(function() { return self.clients.claim(); })
    );
});

// Network-first: always try to fetch fresh, fall back to cache when offline.
// Only same-origin OK responses are cached (Supabase/CDN responses and errors
// must never become offline fallbacks). Cache lookups ignore the ?v= cache-
// buster so the unversioned precache can satisfy versioned asset requests.
self.addEventListener('fetch', function(e) {
    if (e.request.method !== 'GET') return;
    var sameOrigin = e.request.url.indexOf(self.location.origin) === 0;
    e.respondWith(
        fetch(e.request)
            .then(function(response) {
                if (sameOrigin && response.ok) {
                    var clone = response.clone();
                    caches.open(CACHE).then(function(c) { c.put(e.request, clone); });
                }
                return response;
            })
            .catch(function() { return caches.match(e.request, { ignoreSearch: true }); })
    );
});
