// Live stats server for the studio website.
// No dependencies: needs Node 18+ (global fetch). Start with:  node server.js
// Polls the public Roblox APIs every few seconds, keeps history (peaks, 24h, 30d)
// and serves the website from /public plus a JSON API at /api/stats.

const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const DATA = path.join(ROOT, "data");
const CONFIG_FILE = path.join(PUBLIC, "config.json");
const PORT = Number(process.env.PORT) || 3000;

fs.mkdirSync(DATA, { recursive: true });

const readJSON = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
};
const writeJSON = (file, value) => {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
};

let config = readJSON(CONFIG_FILE, { studio: {}, games: [] });
const POLL_MS = Math.max(2, Number(config.pollSeconds) || 3) * 1000;
const HISTORY_STEP_MS = 10_000;            // one history point every 10 s
const HISTORY_KEEP_MS = 24 * 3600_000;     // keep 24 h of points
const HOSTS = ["roblox.com", "roproxy.com"]; // roproxy = public mirror, used if roblox.com fails

// ---------- persistent state ----------
const files = {
  universes: path.join(DATA, "universes.json"),
  history: path.join(DATA, "history.json"),
  daily: path.join(DATA, "daily.json"),
  peaks: path.join(DATA, "peaks.json"),
};
const universes = readJSON(files.universes, {});   // placeId -> universeId
let history = readJSON(files.history, []);         // [{t, p, v, g:{uid:playing}}]
const daily = readJSON(files.daily, {});           // "YYYY-MM-DD" -> {uid: visits at first sample of day}
const peaks = readJSON(files.peaks, { total: { value: 0, at: null }, games: {} });

const state = {
  games: [],           // merged live data
  thumbs: {},          // uid -> {icon, thumb}
  users: {},           // robloxId -> {username, displayName, avatar}
  updatedAt: null,
  lastError: null,
  source: null,
};

// ---------- Roblox API helpers ----------
async function rbx(sub, pathAndQuery) {
  let lastErr;
  for (const host of HOSTS) {
    try {
      const res = await fetch(`https://${sub}.${host}${pathAndQuery}`, {
        headers: { accept: "application/json", "user-agent": "studio-live-stats/1.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`${sub}.${host} -> HTTP ${res.status}`);
      state.source = host;
      return await res.json();
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

async function resolveUniverses() {
  let changed = false;
  for (const g of config.games) {
    const key = String(g.placeId);
    if (g.universeId) { universes[key] = g.universeId; continue; }
    if (universes[key]) continue;
    try {
      const r = await rbx("apis", `/universes/v1/places/${key}/universe`);
      if (r && r.universeId) { universes[key] = r.universeId; changed = true; }
    } catch (e) { console.warn("Could not resolve place", key, e.message); }
  }
  if (changed) writeJSON(files.universes, universes);
}

const uidList = () => config.games.map(g => universes[String(g.placeId)]).filter(Boolean);

async function fetchThumbs() {
  const ids = uidList().join(",");
  if (!ids) return;
  try {
    const [icons, thumbs] = await Promise.all([
      rbx("thumbnails", `/v1/games/icons?universeIds=${ids}&size=512x512&format=Png&isCircular=false`),
      rbx("thumbnails", `/v1/games/multiget/thumbnails?universeIds=${ids}&size=768x432&format=Png&countPerUniverse=5`),
    ]);
    for (const i of icons.data || []) (state.thumbs[i.targetId] ??= {}).icon = i.imageUrl;
    for (const t of thumbs.data || []) {
      const list = (t.thumbnails || []).filter(x => x.state === "Completed").map(x => x.imageUrl);
      (state.thumbs[t.universeId] ??= {}).thumbs = list;
    }
  } catch (e) { console.warn("Thumbnail fetch failed:", e.message); }
}

async function fetchTeam() {
  const ids = (config.team || []).map(m => m.robloxId).filter(Boolean);
  if (!ids.length) return;
  try {
    const heads = await rbx("thumbnails", `/v1/users/avatar-headshot?userIds=${ids.join(",")}&size=420x420&format=Png&isCircular=false`);
    for (const h of heads.data || []) (state.users[h.targetId] ??= {}).avatar = h.imageUrl;
    await Promise.all(ids.map(async id => {
      if (state.users[id]?.username) return;
      const u = await rbx("users", `/v1/users/${id}`);
      Object.assign((state.users[id] ??= {}), { username: u.name, displayName: u.displayName });
    }));
  } catch (e) { console.warn("Team fetch failed:", e.message); }
}

const today = () => new Date().toISOString().slice(0, 10);

async function poll() {
  const ids = uidList().join(",");
  if (!ids) return;
  try {
    const [games, votes] = await Promise.all([
      rbx("games", `/v1/games?universeIds=${ids}`),
      rbx("games", `/v1/games/votes?universeIds=${ids}`).catch(() => null),
    ]);
    // votes are optional: keep the last known ones if that call fails
    const voteMap = votes
      ? Object.fromEntries((votes.data || []).map(v => [v.id, v]))
      : Object.fromEntries(state.games.map(g => [g.universeId, { upVotes: g.upVotes, downVotes: g.downVotes }]));
    const byId = Object.fromEntries((games.data || []).map(g => [g.id, g]));
    const now = Date.now();

    state.games = config.games.map((cfg, index) => {
      const uid = universes[String(cfg.placeId)];
      const g = byId[uid];
      if (!g) return null;
      const v = voteMap[uid] || { upVotes: 0, downVotes: 0 };
      const totalVotes = v.upVotes + v.downVotes;

      // all-time peak per game
      const pk = (peaks.games[uid] ??= { value: 0, at: null });
      if (g.playing > pk.value) { pk.value = g.playing; pk.at = now; }
      // peak from Creator Hub (config "peakCCU") counts if it is higher than what we tracked
      const cfgPeak = Number(cfg.peakCCU) || 0;
      const peak = Math.max(pk.value, cfgPeak);

      return {
        order: index,
        universeId: uid,
        placeId: g.rootPlaceId,
        name: cfg.title || g.name,
        rawName: g.name,
        tagline: cfg.tagline || "",
        description: g.description || "",
        creator: g.creator?.name,
        playing: g.playing || 0,
        visits: g.visits || 0,
        favorites: g.favoritedCount || 0,
        upVotes: v.upVotes,
        downVotes: v.downVotes,
        likeRatio: totalVotes ? v.upVotes / totalVotes : null,
        maxPlayers: g.maxPlayers,
        genre: g.genre_l2 || g.genre_l1 || g.genre,
        created: g.created,
        updated: g.updated,
        url: `https://www.roblox.com${g.canonicalUrlPath || `/games/${g.rootPlaceId}`}`,
        mau: cfg.mau ?? null,
        peak,
        peakAt: peak === cfgPeak && cfgPeak > pk.value ? (cfg.peakDate ? Date.parse(cfg.peakDate) : null) : pk.at,
        peakFromCreatorHub: cfgPeak >= pk.value && cfgPeak > 0,
      };
    }).filter(Boolean);

    const totalPlaying = state.games.reduce((s, g) => s + g.playing, 0);
    const totalVisits = state.games.reduce((s, g) => s + g.visits, 0);
    if (totalPlaying > peaks.total.value) peaks.total = { value: totalPlaying, at: now };

    // history point every HISTORY_STEP_MS
    const last = history[history.length - 1];
    if (!last || now - last.t >= HISTORY_STEP_MS) {
      history.push({
        t: now, p: totalPlaying, v: totalVisits,
        g: Object.fromEntries(state.games.map(g => [g.universeId, [g.playing, g.visits]])),
      });
      const cutoff = now - HISTORY_KEEP_MS;
      while (history.length && history[0].t < cutoff) history.shift();
    }

    // daily snapshot (first sample of each day) for 30-day visits
    const d = today();
    if (!daily[d]) {
      daily[d] = Object.fromEntries(state.games.map(g => [g.universeId, g.visits]));
      const days = Object.keys(daily).sort();
      while (days.length > 45) delete daily[days.shift()];
      writeJSON(files.daily, daily);
    } else {
      for (const g of state.games) if (daily[d][g.universeId] == null) daily[d][g.universeId] = g.visits;
    }

    state.updatedAt = now;
    state.lastError = null;
  } catch (e) {
    state.lastError = e.message;
    console.warn("Poll failed:", e.message);
  }
}

// visits gained since `ms` ago, per game and total, from history
function visitsSince(ms) {
  if (!history.length) return { total: null, games: {}, coveredMs: 0 };
  const now = Date.now();
  const target = now - ms;
  let base = history[0];
  for (const h of history) { if (h.t <= target) base = h; else break; }
  const coveredMs = now - base.t;
  const games = {};
  for (const g of state.games) {
    const b = base.g?.[g.universeId];
    games[g.universeId] = b ? Math.max(0, g.visits - b[1]) : null;
  }
  const total = Object.values(games).reduce((s, x) => s + (x || 0), 0);
  return { total, games, coveredMs };
}

function visits30d() {
  const days = Object.keys(daily).sort();
  const cutoff = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const first = days.find(d => d >= cutoff);
  if (!first) return { total: null, games: {}, days: 0 };
  const base = daily[first];
  const games = {};
  for (const g of state.games) games[g.universeId] = base[g.universeId] != null ? Math.max(0, g.visits - base[g.universeId]) : null;
  const total = Object.values(games).reduce((s, x) => s + (x || 0), 0);
  return { total, games, days: Math.round((Date.now() - Date.parse(first)) / 86400_000) };
}

// downsample history to at most n points
function series(rangeMs, n) {
  const cutoff = Date.now() - rangeMs;
  const pts = history.filter(h => h.t >= cutoff);
  if (pts.length <= n) return pts.map(h => [h.t, h.p]);
  const step = pts.length / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const chunk = pts.slice(Math.floor(i * step), Math.floor((i + 1) * step));
    out.push([chunk[chunk.length - 1].t, Math.round(chunk.reduce((s, h) => s + h.p, 0) / chunk.length)]);
  }
  return out;
}

function statsPayload(range) {
  const games = state.games.map(g => ({
    ...g,
    icon: state.thumbs[g.universeId]?.icon || null,
    thumbs: state.thumbs[g.universeId]?.thumbs || [],
  }));
  const day = visitsSince(24 * 3600_000);
  const hour = visitsSince(3600_000);
  const month = visits30d();
  for (const g of games) {
    g.visits24h = day.games[g.universeId];
    g.visits1h = hour.games[g.universeId];
    g.visits30d = month.games[g.universeId];
  }
  const mauKnown = games.filter(g => typeof g.mau === "number");
  const rangeMs = { "1h": 3600_000, "6h": 6 * 3600_000, "24h": 24 * 3600_000 }[range] || 3600_000;
  return {
    studio: config.studio,
    team: (config.team || []).map(m => {
      const u = state.users[m.robloxId] || {};
      return {
        ...m,
        name: m.name || u.displayName || u.username,
        username: u.username || null,
        avatar: m.avatar || u.avatar || null,
        roblox: m.robloxId ? `https://www.roblox.com/users/${m.robloxId}/profile` : m.roblox || null,
      };
    }),
    serverTime: Date.now(),
    updatedAt: state.updatedAt,
    pollMs: POLL_MS,
    error: state.lastError,
    source: state.source,
    games,
    totals: {
      games: games.length,
      playing: games.reduce((s, g) => s + g.playing, 0),
      visits: games.reduce((s, g) => s + g.visits, 0),
      favorites: games.reduce((s, g) => s + g.favorites, 0),
      upVotes: games.reduce((s, g) => s + g.upVotes, 0),
      downVotes: games.reduce((s, g) => s + g.downVotes, 0),
      ...(() => {
        // all-time peak: the higher of the tracked studio-wide peak and the best single-game peak
        const best = games.reduce((b, g) => (g.peak > (b?.peak || 0) ? g : b), null);
        if (best && best.peak > peaks.total.value) return { peak: best.peak, peakAt: best.peakAt, peakGame: best.name };
        return { peak: peaks.total.value, peakAt: peaks.total.at, peakGame: null };
      })(),
      visits1h: hour.total, visits1hCoveredMs: hour.coveredMs,
      visits24h: day.total, visits24hCoveredMs: day.coveredMs,
      visits30d: month.total, visits30dDays: month.days,
      mau: mauKnown.length ? mauKnown.reduce((s, g) => s + g.mau, 0) : null,
    },
    series: series(rangeMs, 240),
    range: range in { "1h": 1, "6h": 1, "24h": 1 } ? range : "1h",
  };
}

// ---------- HTTP ----------
const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp",
  ".ico": "image/x-icon", ".woff2": "font/woff2",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/stats") {
    const body = JSON.stringify(statsPayload(url.searchParams.get("range") || "1h"));
    res.writeHead(200, {
      "content-type": MIME[".json"], "cache-control": "no-store",
      "access-control-allow-origin": "*",
    });
    return res.end(body);
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": /\.(html|js|css|json)$/.test(file) ? "no-store" : "public, max-age=3600" });
    res.end(buf);
  });
});

// reload config.json when it changes (add games without restarting)
fs.watchFile(CONFIG_FILE, { interval: 2000 }, async () => {
  const next = readJSON(CONFIG_FILE, null);
  if (!next) return console.warn("config.json has a syntax error, keeping the old one");
  config = next;
  await resolveUniverses();
  await Promise.all([fetchThumbs(), fetchTeam()]);
  await poll();
  console.log("config.json reloaded:", config.games.length, "games");
});

(async () => {
  await resolveUniverses();
  await Promise.all([fetchThumbs(), fetchTeam(), poll()]);
  setInterval(poll, POLL_MS);
  setInterval(fetchThumbs, 10 * 60_000);
  setInterval(fetchTeam, 30 * 60_000);
  setInterval(() => { writeJSON(files.history, history); writeJSON(files.peaks, peaks); writeJSON(files.daily, daily); }, 60_000);
  server.listen(PORT, () => console.log(`Studio site live on http://localhost:${PORT}  (${state.games.length} games, polling every ${POLL_MS / 1000}s)`));
})();

const shutdown = () => { try { writeJSON(files.history, history); writeJSON(files.peaks, peaks); writeJSON(files.daily, daily); } finally { process.exit(0); } };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
