/**
 * Offline support for BPM Reader.
 *
 * Page and color.js: from the network when there is one, so an update shows up
 * at once.
 * The saved copy is used only offline.
 * Build files have a hash in their name, so a saved copy is always right.
 * The microphone model and its runtime are about 21 MB. They are saved the
 * first time someone uses the microphone, not on install. Their names have no
 * hash: change VERSION when either file changes.
 */
const VERSION = "v1";
const CACHE = `bpm-reader-${VERSION}`;
const KEEP = /^\/(_next\/static|models|ort|icons)\/|^\/favicon\.svg$/;

async function savePage() {
  const cache = await caches.open(CACHE);
  const page = await fetch("/", { cache: "no-store" });
  if (!page.ok) throw new Error(`The page answered ${page.status}`);
  const html = await page.clone().text();
  const files = new Set(["/favicon.svg", "/color.js", "/icons/icon-192.png"]);
  for (const [path] of html.matchAll(/\/_next\/static\/[^"'\\\s<>)]+/g)) {
    files.add(path.replaceAll("&amp;", "&"));
  }
  // The fonts are named only inside the style sheets.
  await Promise.all(
    [...files].filter((f) => f.split("?")[0].endsWith(".css")).map(async (sheet) => {
      const css = await (await fetch(sheet)).text();
      for (const [, url] of css.matchAll(/url\(["']?([^"')]+\.woff2[^"')]*)/g)) {
        const font = new URL(url, new URL(sheet, location.origin));
        files.add(font.pathname + font.search);
      }
    }),
  );
  await cache.addAll([...files]);
  await cache.put("/", page);
}

self.addEventListener("install", (event) => {
  event.waitUntil(savePage().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith("bpm-reader-") && n !== CACHE)
            .map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

/**
 * The two microphone workers share one file and get their settings after the
 * # in the address. A saved file remembers the address it was first loaded
 * from, so the second worker would start with the first one's settings.
 * A fresh Response remembers nothing, and each worker keeps its own address.
 */
function forget(saved, request) {
  return request.destination === "worker"
    ? new Response(saved.body, { headers: saved.headers })
    : saved;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;

  const page = request.mode === "navigate" && url.pathname === "/";
  if (page || url.pathname === "/color.js") {
    event.respondWith(
      fetch(request)
        .then((fresh) => {
          if (fresh.ok && !fresh.redirected) {
            const copy = fresh.clone();
            event.waitUntil(
              caches.open(CACHE).then((c) => c.put(url.pathname, copy)),
            );
          }
          return fresh;
        })
        .catch(
          async () => (await caches.match(url.pathname)) ?? Response.error(),
        ),
    );
    return;
  }

  if (KEEP.test(url.pathname)) {
    event.respondWith(
      caches.match(request).then(
        (saved) =>
          (saved && forget(saved, request)) ??
          fetch(request).then((file) => {
            if (file.status === 200) {
              const copy = file.clone();
              event.waitUntil(
                caches.open(CACHE).then((c) => c.put(request, copy)),
              );
            }
            return file;
          }),
      ),
    );
  }
});
