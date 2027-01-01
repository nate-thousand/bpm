// Makes public/launch: what an iPhone shows while the installed app opens.
// It asks the running app where the record is at each screen size and draws the
// same record there, so the picture turns into the app without a jump.
//
//   npx next build && npx next start -p 3013
//   node scripts/launch-images.mjs http://localhost:3013
//
// Run it again when the first screen changes. Needs Google Chrome.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { IPHONES } from "../app/launch-images.ts";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9377;
const OUT = new URL("../public/launch/", import.meta.url);
const app = process.argv[2] ?? "http://localhost:3013";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A grey PNG without transparency. `shade` gives 0 to 1 for each pixel. */
function png(width, height, shade) {
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      rows[y * (width + 1) + 1 + x] = Math.round(255 * shade(x + 0.5, y + 0.5));
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bits; the color type stays 0, grey
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const profile = mkdtempSync(join(tmpdir(), "launch-"));
const chrome = spawn(
  CHROME,
  ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"],
  { stdio: "ignore" },
);
try {
  let target;
  for (let i = 0; i < 60 && !target; i += 1) {
    await sleep(250);
    target = await fetch(`http://127.0.0.1:${PORT}/json`)
      .then((r) => r.json())
      .then((all) => all.find((t) => t.type === "page"))
      .catch(() => undefined);
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((open) => (socket.onopen = open));
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message.result);
  };
  const send = (method, params = {}) =>
    new Promise((answer) => {
      waiting.set((id += 1), answer);
      socket.send(JSON.stringify({ id, method, params }));
    });

  await send("Page.navigate", { url: app });
  await sleep(2500);
  mkdirSync(OUT, { recursive: true });
  for (const [width, height, scale, status] of IPHONES) {
    // The app starts below the status bar. Phones without a home button keep
    // 34 points free at the bottom.
    await send("Emulation.setDeviceMetricsOverride", {
      width, height: height - status, deviceScaleFactor: 1, mobile: true,
    });
    const home = status > 20 ? "34px" : "";
    await send("Runtime.evaluate", {
      expression: `document.querySelector(".tap-stage").style.paddingBottom = "${home}"`,
    });
    await sleep(400);
    const { result } = await send("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => { const b = document.querySelector(".record").getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2, size: b.width }; })()`,
    });
    const { x, y, size } = result.value;
    const [cx, cy, d] = [x * scale, (y + status) * scale, size * scale];
    const inside = (r, radius) => Math.min(1, Math.max(0, radius - r + 0.5));
    // The sizes of .record and .spindle on the first screen, in globals.css.
    const image = png(width * scale, height * scale, (px, py) => {
      const r = Math.hypot(px - cx, py - cy);
      return inside(r, d * 0.5) - inside(r, d * 0.18) + inside(r, d * 0.1);
    });
    writeFileSync(new URL(`${width}x${height}@${scale}.png`, OUT), image);
    console.log(`${width}x${height}@${scale}`, `${Math.round(image.length / 1024)} KB`);
  }
  socket.close();
} finally {
  chrome.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
