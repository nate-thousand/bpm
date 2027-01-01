/**
 * Offline support for Tap Sabbath.
 *
 * The page comes from the network, so an update shows up at once. If the
 * network takes longer than SLOW_MS, or there is none, the saved page opens.
 * A new page is saved only after every file it needs is saved, so the saved
 * copy always works as a whole.
 * Build files have a hash in their name, so a saved copy is always right.
 * The microphone model and its runtime are about 21 MB. They are saved on
 * first use, or soon after the installed app opens. Their names have no hash:
 * change MIC_CACHE when either file changes.
 */
const CACHE = "bpm-reader-v2";
const MIC_CACHE = "bpm-reader-mic-v1";
const SLOW_MS = 1500;
const MIC_FILES = [
  "/ort/ort-wasm-simd-threaded.mjs",
  "/ort/ort-wasm-simd-threaded.wasm",
  "/models/beat-this-small.onnx",
];
const MIC = /^\/(models|ort)\//;
const KEEP = /^\/(_next\/static|models|ort|icons)\/|^\/favicon\.svg$/;

/** Saves a file if it is not saved yet, and gives it back. */
async function save(cache, path) {
  const saved = await cache.match(path, { ignoreSearch: true });
  if (saved) return saved;
  const file = await fetch(path);
  if (file.status !== 200) throw new Error(`${path} answered ${file.status}`);
  await cache.put(path, file.clone());
  return file;
}

/** The build files a page, script or style sheet names. */
function named(text, from) {
  const found = [];
  // Scripts name theirs without the first part: "static/chunks/a.js".
  for (const [, path] of text.matchAll(/["'(/]((?:_next\/)?static\/[\w./~-]+\.(?:js|css))/g)) {
    found.push(`/${path.startsWith("_next/") ? "" : "_next/"}${path}`);
  }
  if (from.endsWith(".css")) {
    for (const [, url] of text.matchAll(/url\(["']?([^"')]+\.woff2)/g)) {
      found.push(new URL(url, new URL(from, location.origin)).pathname);
    }
  }
  return found;
}

/** Saves a page with everything it needs. True if it replaced another one. */
async function savePage(page) {
  const cache = await caches.open(CACHE);
  const html = await page.clone().text();
  const before = await (await cache.match("/"))?.text();
  if (before === html) return false;

  const files = new Set();
  const gather = (paths) =>
    Promise.all(
      paths.map(async (path) => {
        if (files.has(path)) return;
        files.add(path);
        const file = await save(cache, path);
        // The workers are named only inside the scripts, the fonts only
        // inside the style sheets.
        if (/\.(js|css)$/.test(path)) await gather(named(await file.text(), path));
      }),
    );
  await gather(["/favicon.svg", "/color.js", "/icons/icon-192.png", ...named(html, "/")]);
  await cache.put("/", page);

  // Another open window may still be on the version before.
  const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (open.length <= 1) {
    for (const old of await cache.keys()) {
      const { pathname } = new URL(old.url);
      if (pathname.startsWith("/_next/") && !files.has(pathname)) await cache.delete(old);
    }
  }
  return before !== undefined;
}

async function freshPage() {
  const page = await fetch("/", { cache: "no-store" });
  if (!page.ok || page.redirected) throw new Error(`The page answered ${page.status}`);
  return page;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    freshPage()
      .then(savePage)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((n) => n.startsWith("bpm-reader-") && n !== CACHE && n !== MIC_CACHE)
            .map((n) => caches.delete(n)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  // The app came back after a while: is there a newer version?
  if (event.data === "check") {
    event.waitUntil(
      freshPage()
        .then(savePage)
        .then((updated) => updated && event.source?.postMessage("updated"))
        .catch(() => undefined),
    );
  }
  // The app is installed, so the microphone has to work offline too.
  if (event.data === "keep-mic") {
    event.waitUntil(
      caches
        .open(MIC_CACHE)
        .then(async (cache) => {
          for (const file of MIC_FILES) await save(cache, file);
        })
        .catch(() => undefined),
    );
  }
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

function openPage(event) {
  const network = fetch(event.request).then((fresh) => {
    if (!fresh.ok) throw new Error(`The page answered ${fresh.status}`);
    if (!fresh.redirected) {
      event.waitUntil(savePage(fresh.clone()).catch(() => undefined));
    }
    return fresh;
  });
  event.waitUntil(network.catch(() => undefined));
  const slow = new Promise((resolve) => setTimeout(resolve, SLOW_MS));
  return Promise.race([network.catch(() => undefined), slow]).then(
    async (fresh) => fresh ?? (await caches.match("/")) ?? network,
  );
}

/** The saved copy now, and a newer one for the next time. */
async function colorScript(event) {
  const cache = await caches.open(CACHE);
  const network = fetch(event.request).then(async (fresh) => {
    if (fresh.ok) await cache.put("/color.js", fresh.clone());
    return fresh;
  });
  event.waitUntil(network.catch(() => undefined));
  return (await cache.match("/color.js")) ?? network;
}

async function keptFile(event, pathname) {
  const saved = await caches.match(event.request, { ignoreSearch: true });
  if (saved) return forget(saved, event.request);
  const file = await fetch(event.request);
  if (file.status === 200) {
    const copy = file.clone();
    event.waitUntil(
      caches
        .open(MIC.test(pathname) ? MIC_CACHE : CACHE)
        .then((cache) => cache.put(pathname, copy)),
    );
  }
  return file;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;

  if (request.mode === "navigate" && url.pathname === "/") {
    event.respondWith(openPage(event));
  } else if (url.pathname === "/color.js") {
    event.respondWith(colorScript(event));
  } else if (KEEP.test(url.pathname)) {
    event.respondWith(keptFile(event, url.pathname));
  }
});
