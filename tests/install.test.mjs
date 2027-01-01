import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { installWay, isApplePhone, isSafari } from "../app/install-state.ts";
import { IPHONES, launchImages } from "../app/launch-images.ts";
import manifest from "../app/manifest.ts";

const file = (path) => new URL(`../public${path}`, import.meta.url);
/** Size and color type of a PNG, from its first bytes. */
function png(path) {
  const data = readFileSync(file(path));
  return { size: `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`, color: data[25] };
}
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

test("offers an install only where it can work", () => {
  const now = { installed: false, dismissed: false, canPrompt: false, applePhone: false };
  assert.equal(installWay(now), "none");
  assert.equal(installWay({ ...now, canPrompt: true }), "prompt");
  assert.equal(installWay({ ...now, applePhone: true }), "steps");
  for (const stop of ["installed", "dismissed"]) {
    assert.equal(installWay({ ...now, canPrompt: true, applePhone: true, [stop]: true }), "none");
  }
});

test("knows iPhones, iPads and Safari", () => {
  const safari = { userAgent: `${IPHONE}Version/26.0 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5 };
  const chrome = { userAgent: `${IPHONE}CriOS/140.0 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5 };
  const inApp = { userAgent: `${IPHONE}Mobile/15E148 Instagram 400.0`, maxTouchPoints: 5 };
  assert.ok([safari, chrome, inApp].every(isApplePhone));
  assert.deepEqual([safari, chrome, inApp].map(isSafari), [true, false, false]);
  assert.equal(isApplePhone({ userAgent: MAC, maxTouchPoints: 5 }), true);
  assert.equal(isApplePhone({ userAgent: MAC, maxTouchPoints: 0 }), false);
});

test("the manifest and its icons are complete", () => {
  const app = manifest();
  assert.equal(app.display, "standalone");
  for (const key of ["name", "short_name", "description", "start_url", "theme_color", "background_color"]) {
    assert.ok(app[key], key);
  }
  for (const icon of app.icons) {
    const { size, color } = png(icon.src);
    assert.equal(size, icon.sizes);
    assert.notEqual(color, 6, `${icon.src} can be transparent`);
  }
  assert.ok(app.icons.some((icon) => icon.purpose === "maskable"));
  assert.equal(png("/icons/apple-touch-icon.png").size, "180x180");
});

test("every iPhone launch image has the exact size of its screen", () => {
  assert.equal(launchImages.length, IPHONES.length);
  IPHONES.forEach(([width, height, scale], i) => {
    const { size, color } = png(launchImages[i].url);
    assert.equal(size, `${width * scale}x${height * scale}`);
    assert.equal(color, 0);
  });
});

test("the files saved for the microphone exist", () => {
  const worker = readFileSync(file("/sw.js"), "utf8");
  const files = [...worker.matchAll(/"(\/(?:ort|models)\/[^"]+)"/g)].map(([, path]) => path);
  assert.equal(files.length, 3);
  for (const path of files) assert.ok(existsSync(file(path)), path);
});
