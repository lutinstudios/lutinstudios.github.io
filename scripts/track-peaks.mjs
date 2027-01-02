// Measures the live player count of every game in public/config.json and keeps the
// highest value ever seen in peaks.json. Runs in GitHub Actions around the clock;
// the website reads the file from the "data" branch, so every visitor sees the same peak.
// Usage: node scripts/track-peaks.mjs <path/to/peaks.json>   (env DURATION_MIN, INTERVAL_S, PUSH=1)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const file = process.argv[2] || "peaks.json";
const durationMs = Number(process.env.DURATION_MIN || 0) * 60e3;
const intervalMs = Number(process.env.INTERVAL_S || 20) * 1e3;
const push = process.env.PUSH === "1";
const cfg = JSON.parse(fs.readFileSync(new URL("../public/config.json", import.meta.url), "utf8"));

const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
const peaks = Object.assign({ updatedAt: null, total: { value: 0, at: null }, games: {} }, read());

async function getJSON(p, sub = "games") {
  for (const host of [`${sub}.roblox.com`, `${sub}.roproxy.com`]) {
    try {
      const r = await fetch(`https://${host}${p}`, { headers: { accept: "application/json" } });
      if (r.ok) return await r.json();
    } catch {}
  }
  throw new Error("Roblox API unreachable");
}

async function universeIds() {
  const ids = [];
  for (const g of cfg.games) {
    if (g.universeId) { ids.push(g.universeId); continue; }
    try {
      const r = await fetch(`https://apis.roblox.com/universes/v1/places/${g.placeId}/universe`);
      const j = await r.json(); if (j.universeId) ids.push(j.universeId);
    } catch {}
  }
  return ids;
}

let dirty = false, lastPush = 0, lastVotes = 0, lastThumbs = 0;
async function thumbs(ids) {
  if (Date.now() - lastThumbs < 600e3) return;
  lastThumbs = Date.now();
  try {
    const q = ids.join(",");
    const [icons, th] = await Promise.all([
      getJSON(`/v1/games/icons?universeIds=${q}&size=512x512&format=Png&isCircular=false`, "thumbnails"),
      getJSON(`/v1/games/multiget/thumbnails?universeIds=${q}&size=768x432&format=Png&countPerUniverse=5`, "thumbnails"),
    ]);
    const t = {};
    for (const i of icons.data || []) (t[i.targetId] ??= {}).icon = i.imageUrl;
    for (const x of th.data || []) (t[x.universeId] ??= {}).thumbs = (x.thumbnails || []).filter(y => y.state === "Completed").map(y => y.imageUrl);
    peaks.live.thumbs = t;
  } catch (e) { console.error("thumbs:", e.message); }
}
// likes/dislikes: the browser cannot read them (proxy returns 403), so the site takes them from this file
async function votes(ids) {
  if (Date.now() - lastVotes < 300e3) return;
  lastVotes = Date.now();
  try {
    const { data = [] } = await getJSON(`/v1/games/votes?universeIds=${ids.join(",")}`);
    peaks.votes ??= {};
    for (const v of data) {
      const o = peaks.votes[v.id];
      if (!o || o.upVotes !== v.upVotes || o.downVotes !== v.downVotes) { peaks.votes[v.id] = { upVotes: v.upVotes, downVotes: v.downVotes }; dirty = true; }
    }
  } catch (e) { console.error("votes:", e.message); }
}
async function measure(ids) {
  const { data = [] } = await getJSON(`/v1/games?universeIds=${ids.join(",")}`);
  const now = new Date().toISOString();
  // live snapshot for visitors whose network blocks every Roblox proxy
  peaks.live = { at: now, games: data.map(g => ({ id: g.id, rootPlaceId: g.rootPlaceId, name: g.name, playing: g.playing, visits: g.visits,
    favoritedCount: g.favoritedCount, maxPlayers: g.maxPlayers, genre_l1: g.genre_l1, genre_l2: g.genre_l2, created: g.created,
    updated: g.updated, canonicalUrlPath: g.canonicalUrlPath })), thumbs: peaks.live?.thumbs || {} };
  await thumbs(ids);
  dirty = true;
  let total = 0;
  for (const g of data) {
    total += g.playing || 0;
    const pk = peaks.games[g.id] ??= { value: 0, at: null, name: g.name };
    pk.name = g.name;
    if ((g.playing || 0) > pk.value) { pk.value = g.playing; pk.at = now; dirty = true; console.log(`${g.name}: new peak ${g.playing}`); }
  }
  if (total > peaks.total.value) { peaks.total = { value: total, at: now }; dirty = true; console.log(`total: new peak ${total}`); }
  return total;
}

function save(force = false) {
  if (!dirty) return;
  peaks.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(peaks, null, 2) + "\n");
  if (!push || (!force && Date.now() - lastPush < 60e3)) return;
  const cwd = path.dirname(path.resolve(file));
  const git = (...a) => execFileSync("git", a, { cwd, stdio: "inherit" });
  try {
    git("add", path.basename(file));
    git("-c", "user.name=lutin-peaks-bot", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
      "commit", "-q", "--amend", "-m", "Live data, all-time peaks and likes");
    git("push", "-q", "-f", "origin", "HEAD:data");
    lastPush = Date.now(); dirty = false;
  } catch (e) { console.error("push failed:", e.message); }
}

const ids = await universeIds();
const end = Date.now() + durationMs;
do {
  await votes(ids);
  try { const t = await measure(ids); console.log(new Date().toISOString(), "playing", t); }
  catch (e) { console.error(e.message); }
  save();
  if (Date.now() + intervalMs >= end) break;
  await new Promise(r => setTimeout(r, intervalMs));
} while (true);
save(true);
