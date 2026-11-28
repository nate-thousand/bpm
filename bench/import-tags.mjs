// Builds bench/local/manifest.json from audio files that already carry a BPM
// tag (ID3 TBPM, or "bpm"/"tmpo" in other containers).
//
//   node bench/import-tags.mjs ~/Music ~/Downloads/music
//
// Tags are labels someone else made, so the manifest records the source.
// Drum & bass and jungle tags under 100 are taken as half time (87 means 174)
// and both readings are accepted. Edit the manifest by hand to correct or add
// labels; `"source": "nate"` marks a label checked by ear.

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AUDIO = new Set([".mp3", ".m4a", ".wav", ".aif", ".aiff", ".flac"]);
const HALF_TIME_GENRES = /drum|bass|jungle|breakbeat|dnb/i;
const manifestPath = fileURLToPath(new URL("./local/manifest.json", import.meta.url));

function walk(dir, found = [], depth = 0) {
  if (depth > 8) return found;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const path = join(dir, name);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walk(path, found, depth + 1);
    else if (AUDIO.has(extname(name).toLowerCase())) found.push(path);
  }
  return found;
}

function probe(path) {
  const result = spawnSync("ffprobe", [
    "-v", "quiet", "-show_entries", "format=duration:format_tags", "-of", "json", path,
  ]);
  if (result.status !== 0) return null;
  const format = JSON.parse(String(result.stdout)).format ?? {};
  const tags = Object.fromEntries(
    Object.entries(format.tags ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return { duration: Number(format.duration ?? 0), tags };
}

const dirs = process.argv.slice(2);
if (!dirs.length) {
  console.error("Usage: node bench/import-tags.mjs <folder> [folder...]");
  process.exit(1);
}

const existing = existsSync(manifestPath)
  ? JSON.parse(readFileSync(manifestPath, "utf8"))
  : [];
const byPath = new Map(existing.map((entry) => [entry.path, entry]));

let scanned = 0;
for (const dir of dirs) {
  for (const path of walk(dir)) {
    scanned += 1;
    if (byPath.has(path)) continue;
    const info = probe(path);
    const raw = info?.tags.tbpm ?? info?.tags.bpm ?? info?.tags.tmpo;
    const tag = Number.parseFloat(raw);
    if (!info || !Number.isFinite(tag) || tag < 40 || tag > 250) continue;
    if (info.duration < 60) continue;
    const genre = info.tags.genre ?? "";
    const halfTime = HALF_TIME_GENRES.test(genre) && tag < 100;
    byPath.set(path, {
      id: basename(path, extname(path)).slice(0, 60),
      path,
      artist: info.tags.artist ?? "",
      title: info.tags.title ?? "",
      genre: genre || "Untagged",
      duration: Math.round(info.duration),
      truth: halfTime ? tag * 2 : tag,
      accept: halfTime ? [tag * 2, tag] : [tag],
      source: "tag",
    });
  }
}

const manifest = [...byPath.values()];
mkdirSync(fileURLToPath(new URL("./local/", import.meta.url)), { recursive: true });
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Scanned ${scanned} files. Manifest has ${manifest.length} labeled tracks.`);
