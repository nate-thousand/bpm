import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the BPM product", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Tap Sabbath<\/title>/);
  // The name is in pieces, so one theme can stack them.
  const [, name] = html.match(/<h1[^>]*>(.*?)<\/h1>/) ?? [];
  assert.equal(name?.replace(/<[^>]+>/g, ""), "Tap Sabbath");
  assert.doesNotMatch(html, /signal.?9|tap bpm/i);
  assert.match(html, /Tap tempo input/i);
  assert.match(html, /aria-live="polite"/i);
  assert.match(html, /TAP THE BEAT/);
  assert.doesNotMatch(html, /Your site is taking shape|Building your site|codex-preview/i);
});

test("keeps interaction and accessibility behavior in the product source", async () => {
  const [page, layout, css] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/design-system/components.css", import.meta.url), "utf8"),
  ]);

  assert.match(page, /Tap tempo input/);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /event\.code === "Space"/);
  assert.match(layout, /Tap Sabbath/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(page, /data-node-id/);
});
