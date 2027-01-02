/* Studio site: live Roblox stats.
   Data comes from the bundled server (/api/stats). If the site is hosted as plain
   static files, it falls back to fetching Roblox data in the browser via roproxy. */
(() => {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const fmt = n => (n == null || isNaN(n) ? "—" : Math.round(n).toLocaleString("en-US"));
  const compact = n => {
    if (n == null || isNaN(n)) return "—";
    const a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e10 ? 1 : 2).replace(/\.?0+$/, "") + "B";
    if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.?0+$/, "") + "M";
    if (a >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return fmt(n);
  };
  const ago = ms => {
    if (ms == null) return "—";
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s}s ago`;
    const m = Math.round(s / 60); if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60); if (h < 48) return `${h}h ago`;
    return `${Math.round(h / 24)}d ago`;
  };
  const dur = ms => {
    const m = Math.floor(ms / 60000);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60); return `${h}h ${m % 60}m`;
  };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------------- reveal on scroll ---------------- */
  const revealObs = new IntersectionObserver(entries => {
    entries.forEach(en => { if (en.isIntersecting) { en.target.classList.add("in"); revealObs.unobserve(en.target); } });
  }, { threshold: 0.12 });
  $$(".reveal").forEach((el, i) => { el.style.transitionDelay = `${Math.min(i, 6) * 70}ms`; revealObs.observe(el); });

  /* ---------------- odometer ---------------- */
  class Odo {
    constructor(el) { this.el = el; this.str = ""; }
    set(text) {
      text = String(text);
      if (text === this.str) return;
      const prev = this.str;
      const sameShape = prev.length === text.length && [...prev].every((c, i) => /\d/.test(c) === /\d/.test(text[i]));
      if (!sameShape) this.build(text, prev);
      const cells = this.el.children;
      [...text].forEach((c, i) => {
        if (/\d/.test(c)) cells[i].firstChild.style.transform = `translateY(${-c * 1.1}em)`;
        else cells[i].textContent = c;
      });
      this.str = text;
    }
    build(text, prev) {
      this.el.innerHTML = "";
      const offset = prev.length - text.length;
      [...text].forEach((c, i) => {
        if (/\d/.test(c)) {
          const d = document.createElement("span"); d.className = "d";
          const reel = document.createElement("span"); reel.className = "reel";
          reel.innerHTML = "0123456789".split("").map(x => `<span>${x}</span>`).join("");
          const old = prev[i + offset];
          reel.style.transition = "none";
          reel.style.transform = `translateY(${-(/\d/.test(old || "") ? old : 0) * 1.1}em)`;
          d.appendChild(reel); this.el.appendChild(d);
          requestAnimationFrame(() => requestAnimationFrame(() => { reel.style.transition = ""; }));
        } else {
          const s = document.createElement("span"); s.className = "s"; s.textContent = c; this.el.appendChild(s);
        }
      });
      // force style flush so the first transform applies before the transition
      void this.el.offsetWidth;
      [...this.el.querySelectorAll(".reel")].forEach(r => { r.style.transition = ""; });
    }
  }
  const odos = {};
  $$("[data-odo]").forEach(el => (odos[el.dataset.odo] ??= []).push(new Odo(el)));
  const setOdo = (key, text) => (odos[key] || []).forEach(o => o.set(text));
  const setText = (sel, text) => $$(sel).forEach(el => { if (el.textContent !== text) el.textContent = text; });

  /* ---------------- data sources ---------------- */
  const RANGE_MS = { "1h": 3600e3, "6h": 6 * 3600e3, "24h": 24 * 3600e3 };
  let range = "1h";

  async function getServer() {
    const r = await fetch(`api/stats?range=${range}`, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const ct = r.headers.get("content-type") || "";
    if (!ct.includes("json")) throw new Error("not json");
    return r.json();
  }

  const SHARED_PEAKS_URL = "https://raw.githubusercontent.com/lutinstudios/lutinstudios.github.io/data/peaks.json";
  const SHARED_PEAKS_API = "https://api.github.com/repos/lutinstudios/lutinstudios.github.io/contents/peaks.json?ref=data";
  // Browser-only fallback (static hosting): same payload shape as the server.
  const Local = {
    config: null, uids: {}, thumbs: {}, history: [], peaks: { total: { value: 0, at: null }, games: {} },
    lastGames: [], updatedAt: null, error: null, lastThumbs: 0, shared: null, lastShared: 0,
    // all-time peaks measured 24/7 by the GitHub Action (scripts/track-peaks.mjs), same for every visitor
    async loadShared(live) {
      // normal: raw file (CDN, up to 5 min old, fine for peaks/likes)
      // live fallback: GitHub API copy (fresh, 60 requests/hour per visitor, so at most every 75 s)
      const key = live ? "lastSharedLive" : "lastShared";
      if (Date.now() - (this[key] || 0) < (live ? 75e3 : 60e3)) return;
      this[key] = Date.now();
      try {
        const r = live
          ? await fetch(SHARED_PEAKS_API, { headers: { Accept: "application/vnd.github.raw" }, cache: "no-store" })
          : await fetch(SHARED_PEAKS_URL, { cache: "no-store" });
        if (!r.ok) return;
        const j = await r.json();
        if (!this.shared || Date.parse(j.updatedAt || 0) >= Date.parse(this.shared.updatedAt || 0)) this.shared = j;
      } catch {}
    },
    // Some networks / ad blockers block one proxy: try several, remember the one that works.
    proxies: [
      (sub, p) => `https://${sub}.roproxy.com${p}`,
      (sub, p) => `https://${sub}.rotunnel.com${p}`,
      (sub, p) => `https://api.allorigins.win/raw?url=${encodeURIComponent(`https://${sub}.roblox.com${p}`)}`,
    ],
    proxyIdx: 0,
    async rbx(sub, p) {
      let last;
      for (let k = 0; k < this.proxies.length; k++) {
        const i = (this.proxyIdx + k) % this.proxies.length;
        const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), i === 2 ? 12000 : 6000);
        try {
          const r = await fetch(this.proxies[i](sub, p), { signal: ctl.signal });
          if (r.status === 403 || r.status === 404) throw Object.assign(new Error(`${sub} HTTP ${r.status}`), { final: true });
          if (!r.ok) throw new Error(`${sub} HTTP ${r.status}`);
          const j = await r.json();
          this.proxyIdx = i;
          return j;
        } catch (e) { last = e; if (e.final) throw e; }
        finally { clearTimeout(timer); }
      }
      throw last || new Error(`${sub} unreachable`);
    },
    async init() {
      this.config = await (await fetch("config.json", { cache: "no-store" })).json();
      try {
        this.uids = JSON.parse(localStorage.getItem("uids") || "{}");
        this.peaks = JSON.parse(localStorage.getItem("peaks") || "null") || this.peaks;
        this.history = JSON.parse(localStorage.getItem("history") || "[]");
      } catch {}
      await Promise.all(this.config.games.map(async g => {
        const k = String(g.placeId);
        if (g.universeId) this.uids[k] = g.universeId;
        if (this.uids[k]) return;
        try { this.uids[k] = (await this.rbx("apis", `/universes/v1/places/${k}/universe`)).universeId; } catch {}
      }));
      try { localStorage.setItem("uids", JSON.stringify(this.uids)); } catch {}
      this.users = {};
      const ids = (this.config.team || []).map(m => m.robloxId).filter(Boolean);
      if (ids.length) {
        try {
          const heads = await this.rbx("thumbnails", `/v1/users/avatar-headshot?userIds=${ids.join(",")}&size=420x420&format=Png&isCircular=false`);
          for (const h of heads.data || []) (this.users[h.targetId] ??= {}).avatar = h.imageUrl;
        } catch {}
        await Promise.all(ids.map(async id => {
          try { const u = await this.rbx("users", `/v1/users/${id}`); Object.assign((this.users[id] ??= {}), { username: u.name }); } catch {}
        }));
      }
    },
    ids() { return this.config.games.map(g => this.uids[String(g.placeId)]).filter(Boolean); },
    async poll() {
      // browser mode: ask the proxy at most every 5 s, every visitor has their own limit
      if (this.lastGames.length && Date.now() - (this.updatedAt || 0) < 5000) return;
      const ids = this.ids().join(",");
      if (Date.now() - this.lastThumbs > 600e3) {
        this.lastThumbs = Date.now();
        Promise.all([
          this.rbx("thumbnails", `/v1/games/icons?universeIds=${ids}&size=512x512&format=Png&isCircular=false`),
          this.rbx("thumbnails", `/v1/games/multiget/thumbnails?universeIds=${ids}&size=768x432&format=Png&countPerUniverse=5`),
        ]).then(([icons, th]) => {
          for (const i of icons.data || []) (this.thumbs[i.targetId] ??= {}).icon = i.imageUrl;
          for (const t of th.data || []) (this.thumbs[t.universeId] ??= {}).thumbs = (t.thumbnails || []).filter(x => x.state === "Completed").map(x => x.imageUrl);
        }).catch(() => { this.lastThumbs = 0; });
      }
      await this.loadShared();
      let games;
      try { games = await this.rbx("games", `/v1/games?universeIds=${ids}`); }
      catch (e) {
        // every proxy blocked for this visitor: use the snapshot the GitHub Action publishes (same data, ~1 min old)
        await this.loadShared(true);
        if (!this.shared?.live?.games?.length) throw e;
        games = { data: this.shared.live.games };
        for (const [uid, t] of Object.entries(this.shared.live.thumbs || {})) this.thumbs[uid] ??= t;
      }
      let votes = { data: [] };
      if (!this.noVotes) try { votes = await this.rbx("games", `/v1/games/votes?universeIds=${ids}`); } catch { this.noVotes = true; }
      const vm = Object.fromEntries(votes.data.map(v => [v.id, v]));
      const by = Object.fromEntries(games.data.map(g => [g.id, g]));
      const now = Date.now();
      const old = Object.fromEntries(this.lastGames.map(g => [g.universeId, g]));
      this.lastGames = this.config.games.map((cfg, order) => {
        const uid = this.uids[String(cfg.placeId)], g = by[uid];
        if (!g) return null;
        const v = vm[uid] || this.shared?.votes?.[uid] || old[uid] || cfg.votesFallback || { upVotes: 0, downVotes: 0 };
        const tv = v.upVotes + v.downVotes;
        const pk = (this.peaks.games[uid] ??= { value: 0, at: null });
        if (g.playing > pk.value) { pk.value = g.playing; pk.at = now; }
        // best of: Creator Hub record (config), shared 24/7 measurement, this browser's own measurement
        const cands = [{ value: pk.value, at: pk.at }];
        const sh = this.shared?.games?.[uid];
        if (sh && typeof sh.value === "number") cands.push({ value: sh.value, at: sh.at ? Date.parse(sh.at) : null, shared: true });
        if (typeof cfg.peakCCU === "number") cands.push({ value: cfg.peakCCU, at: cfg.peakDate ? Date.parse(cfg.peakDate) : null, hub: true });
        const top = cands.reduce((b, c) => (c.value > b.value || (c.value === b.value && (c.hub || c.shared)) ? c : b));
        const hub = !!(top.hub || top.shared);
        const peak = Math.max(top.value, g.playing), peakAt = top.value >= g.playing ? top.at : now;
        return {
          order, universeId: uid, placeId: g.rootPlaceId, name: cfg.title || g.name, tagline: cfg.tagline || "",
          playing: g.playing, visits: g.visits, favorites: g.favoritedCount, upVotes: v.upVotes, downVotes: v.downVotes,
          likeRatio: tv ? v.upVotes / tv : null, maxPlayers: g.maxPlayers, genre: g.genre_l2 || g.genre_l1,
          created: g.created, updated: g.updated, url: `https://www.roblox.com${g.canonicalUrlPath || "/games/" + g.rootPlaceId}`,
          mau: cfg.mau ?? null, peak, peakAt, peakFromCreatorHub: hub,
        };
      }).filter(Boolean);
      const tp = this.lastGames.reduce((s, g) => s + g.playing, 0);
      const tvis = this.lastGames.reduce((s, g) => s + g.visits, 0);
      if (tp > this.peaks.total.value) this.peaks.total = { value: tp, at: now };
      const st = this.shared?.total;
      if (st && st.value > this.peaks.total.value) this.peaks.total = { value: st.value, at: st.at ? Date.parse(st.at) : null };
      const last = this.history[this.history.length - 1];
      if (!last || now - last.t >= 10e3) {
        this.history.push({ t: now, p: tp, v: tvis, g: Object.fromEntries(this.lastGames.map(g => [g.universeId, g.visits])) });
        while (this.history.length && this.history[0].t < now - 24 * 3600e3) this.history.shift();
        try {
          localStorage.setItem("history", JSON.stringify(this.history.slice(-2160)));
          localStorage.setItem("peaks", JSON.stringify(this.peaks));
        } catch {}
      }
      this.updatedAt = now;
    },
    since(ms) {
      const h = this.history; if (!h.length) return { total: null, games: {}, coveredMs: 0 };
      const target = Date.now() - ms; let base = h[0];
      for (const x of h) { if (x.t <= target) base = x; else break; }
      const games = {};
      for (const g of this.lastGames) games[g.universeId] = base.g?.[g.universeId] != null ? Math.max(0, g.visits - base.g[g.universeId]) : null;
      return { total: Object.values(games).reduce((s, x) => s + (x || 0), 0), games, coveredMs: Date.now() - base.t };
    },
    async payload() {
      if (!this.config) await this.init();
      await this.poll();
      const day = this.since(24 * 3600e3), hour = this.since(3600e3);
      const games = this.lastGames.map(g => ({
        ...g, icon: this.thumbs[g.universeId]?.icon || null, thumbs: this.thumbs[g.universeId]?.thumbs || [],
        visits24h: day.games[g.universeId], visits1h: hour.games[g.universeId],
      }));
      const mk = games.filter(g => typeof g.mau === "number");
      const best = games.reduce((b, g) => (g.peak > (b?.peak || 0) ? g : b), null);
      const useBest = best && best.peak > this.peaks.total.value;
      const cutoff = Date.now() - RANGE_MS[range];
      return {
        studio: this.config.studio,
        team: (this.config.team || []).map(m => ({ ...m, username: this.users[m.robloxId]?.username || null,
          avatar: m.avatar || this.users[m.robloxId]?.avatar || null,
          roblox: m.robloxId ? `https://www.roblox.com/users/${m.robloxId}/profile` : m.roblox || null })),
        serverTime: Date.now(), updatedAt: this.updatedAt,
        pollMs: 5000, source: "roproxy.com (browser)", games,
        totals: {
          games: games.length, playing: games.reduce((s, g) => s + g.playing, 0), visits: games.reduce((s, g) => s + g.visits, 0),
          favorites: games.reduce((s, g) => s + g.favorites, 0), upVotes: games.reduce((s, g) => s + g.upVotes, 0),
          downVotes: games.reduce((s, g) => s + g.downVotes, 0), peak: useBest ? best.peak : this.peaks.total.value, peakAt: useBest ? best.peakAt : this.peaks.total.at,
          peakGame: useBest ? best.name : null,
          visits1h: hour.total, visits1hCoveredMs: hour.coveredMs, visits24h: day.total, visits24hCoveredMs: day.coveredMs,
          mau: mk.length ? mk.reduce((s, g) => s + g.mau, 0) : null,
        },
        series: this.history.filter(h => h.t >= cutoff).map(h => [h.t, h.p]),
      };
    },
  };

  let mode = "server", serverFails = 0, localTicks = 0;
  async function load() {
    // in browser-only mode, check every ~20 s whether the server is back
    if (mode === "local" && ++localTicks % 10 === 0) {
      try { const d = await getServer(); mode = "server"; serverFails = 0; return d; } catch {}
    }
    if (mode === "server") {
      try { const d = await getServer(); serverFails = 0; return d; }
      catch (e) { if (/HTTP 404|not json/.test(e.message) || ++serverFails >= 2) mode = "local"; else throw e; }
    }
    return Local.payload();
  }

  /* ---------------- rendering ---------------- */
  let data = null, prevTotals = null, staticDone = false, sortKey = "playing";
  const cards = new Map();

  function renderStatic(d) {
    const s = d.studio || {};
    const name = s.name || "Studio", suffix = s.suffix || "";
    setText("[data-studio-name]", name.toUpperCase());
    setText("[data-studio-suffix]", suffix.toUpperCase());
    setText("[data-studio-full]", `${name} ${suffix}`.trim());
    if (s.tagline) setText("[data-studio-tagline]", s.tagline);
    document.title = `${name} ${suffix} — Roblox games, live`.replace(/\s+—/, " —");
    setText("[data-year]", String(new Date().getFullYear()));
    $$("[data-group]").forEach(a => { if (s.robloxGroup) { a.href = s.robloxGroup; a.target = "_blank"; a.rel = "noopener"; a.hidden = false; } });
    $$("[data-email]").forEach(a => { if (s.email) { a.href = "mailto:" + s.email; a.hidden = false; } });
    staticDone = true;
  }

  const X_ICON = `<svg viewBox="0 0 24 24" class="ico"><path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/></svg>`;
  const RBX_ICON = `<svg viewBox="0 0 24 24" class="ico"><path fill="currentColor" fill-rule="evenodd" d="M5.4 1.6 1.6 18.6 18.6 22.4 22.4 5.4zM10.2 9l4.8 1.1-1.1 4.8-4.8-1.1z"/></svg>`;
  const handle = url => { try { return "@" + new URL(url).pathname.split("/").filter(Boolean)[0]; } catch { return ""; } };
  let teamKey = "";
  function renderTeam(d) {
    const team = d.team || [];
    const key = JSON.stringify(team);
    if (key === teamKey) return;
    teamKey = key;
    $("#team").hidden = !team.length;
    $("#teamGrid").innerHTML = team.map(m => `
      <article class="member reveal in">
        <div class="member-glow" aria-hidden="true"></div>
        <div class="member-avatar">
          <span class="member-crown" aria-hidden="true"><svg viewBox="0 0 64 48"><path d="M32 1l7 9-7 9-7-9z"/><path d="M4 20l15 11 13-12 13 12 15-11-7 24c-14-5-28-5-42 0z"/></svg></span>
          ${m.avatar ? `<img src="${esc(m.avatar)}" alt="${esc(m.name)}">` : `<img alt="">`}
        </div>
        <div class="member-info">
          <div class="member-role">${esc(m.role || "Owner")}</div>
          <h3 class="member-name">${esc(m.name)}</h3>
          ${m.username ? `<div class="member-user">@${esc(m.username)} on Roblox</div>` : ""}
          <div class="member-links">
            ${m.roblox ? `<a class="btn btn-small btn-ghost" href="${esc(m.roblox)}" target="_blank" rel="noopener">${RBX_ICON} Roblox profile</a>` : ""}
            ${m.x ? `<a class="btn btn-small btn-ghost" href="${esc(m.x)}" target="_blank" rel="noopener">${X_ICON} ${esc(handle(m.x))}</a>` : ""}
          </div>
        </div>
      </article>`).join("");
    $("#contactLinks").innerHTML = team.filter(m => m.x).map((m, i) => `
      <a class="btn ${i === 0 ? "btn-primary" : "btn-primary"} btn-x" href="${esc(m.x)}" target="_blank" rel="noopener">
        ${m.avatar ? `<img src="${esc(m.avatar)}" alt="">` : ""}${X_ICON} DM ${esc(m.name)} <span class="arrow">→</span>
      </a>`).join("");
  }

  function flashStat(el, up) {
    const card = el.closest(".stat"); if (!card) return;
    card.classList.remove("flash-up", "flash-down"); void card.offsetWidth;
    card.classList.add(up ? "flash-up" : "flash-down");
  }

  function pointAgo(series, ms) {
    if (!series?.length) return null;
    const target = Date.now() - ms; let best = null;
    for (const p of series) { if (p[0] <= target) best = p; else break; }
    return best;
  }

  function renderTotals(d) {
    const t = d.totals;
    setOdo("playing", fmt(t.playing));
    setOdo("visits", fmt(t.visits));
    setOdo("favorites", fmt(t.favorites));
    const votes = t.upVotes + t.downVotes;
    setOdo("liked", votes ? String(Math.round((t.upVotes / votes) * 100)) : "0");
    setOdo("peak", fmt(Math.max(t.peak || 0, t.playing)));
    setText('[data-odo-text="peak"]', fmt(Math.max(t.peak || 0, t.playing)));
    setText('[data-odo-text="playing"]', fmt(t.playing));
    setText('[data-odo-text="upVotes"]', fmt(t.upVotes));
    setText("[data-total-playing-compact]", compact(t.playing));
    setText("[data-total-games]", String(t.games));
    setText("[data-peak-at]", t.peakGame ? `all-time · ${t.peakGame}` : t.peakAt ? `all-time · set ${ago(Date.now() - t.peakAt)}` : "all-time");

    // period card: MAU if configured, else visits 24h (tracked)
    if (typeof t.mau === "number") {
      setText("[data-mau-label]", "Monthly active users");
      setOdo("period", fmt(t.mau));
      setText("[data-period-foot]", "from Creator Analytics");
    } else {
      setText("[data-mau-label]", "Visits · last 24h");
      setOdo("period", fmt(t.visits24h || 0));
      const cov = t.visits24hCoveredMs || 0;
      setText("[data-period-foot]", cov >= 23.5 * 3600e3 ? "last 24 hours" : cov > 60e3 ? `tracked for ${dur(cov)}` : "tracking started");
    }
    // visit rate
    const hc = t.visits1hCoveredMs || 0;
    setText("[data-visits-rate]", hc > 60e3 && t.visits1h != null
      ? `+${fmt(t.visits1h)} in the last ${hc >= 59 * 60e3 ? "hour" : dur(hc)}`
      : "tracking live…");

    // delta vs ~5 minutes ago
    const p5 = pointAgo(d.series, 5 * 60e3) || (d.series?.length ? d.series[0] : null);
    const deltaEl = $("[data-playing-delta]");
    if (p5) {
      const diff = t.playing - p5[1];
      const mins = Math.max(1, Math.round((Date.now() - p5[0]) / 60e3));
      deltaEl.className = "delta " + (diff > 0 ? "up" : diff < 0 ? "down" : "");
      deltaEl.textContent = `${diff > 0 ? "▲" : diff < 0 ? "▼" : "•"} ${fmt(Math.abs(diff))} vs ${mins} min ago`;
    }

    if (prevTotals) {
      if (t.playing !== prevTotals.playing) $$('[data-odo="playing"]').forEach(el => flashStat(el, t.playing > prevTotals.playing));
      if (t.visits !== prevTotals.visits) $$('[data-odo="visits"]').forEach(el => flashStat(el, true));
      if (t.favorites !== prevTotals.favorites) $$('[data-odo="favorites"]').forEach(el => flashStat(el, t.favorites > prevTotals.favorites));
    }
    prevTotals = { ...t };

    renderSpark(d.series);
  }

  function renderSpark(series) {
    const el = $("[data-spark]"); if (!el) return;
    const pts = (series || []).slice(-60);
    if (pts.length < 2) { el.innerHTML = ""; return; }
    const w = 200, h = 30;
    const vals = pts.map(p => p[1]);
    const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
    const xy = pts.map((p, i) => [(i / (pts.length - 1)) * w, h - 3 - ((p[1] - min) / span) * (h - 6)]);
    const line = xy.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <defs><linearGradient id="sg" x1="0" x2="1"><stop offset="0" stop-color="#a855f7"/><stop offset="1" stop-color="#f472b6"/></linearGradient>
      <linearGradient id="sf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a855f7" stop-opacity=".35"/><stop offset="1" stop-color="#a855f7" stop-opacity="0"/></linearGradient></defs>
      <path d="${line} L${w} ${h} L0 ${h} Z" fill="url(#sf)"/>
      <path d="${line}" fill="none" stroke="url(#sg)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    </svg>`;
  }

  function renderShare(d) {
    const total = d.totals.playing || 0;
    const sorted = [...d.games].sort((a, b) => b.playing - a.playing || b.visits - a.visits);
    const list = $("#shareList");
    const existing = new Map($$(".share-item", list).map(li => [li.dataset.uid, li]));
    sorted.forEach(g => {
      let li = existing.get(String(g.universeId));
      if (!li) {
        li = document.createElement("li"); li.className = "share-item"; li.dataset.uid = g.universeId;
        li.innerHTML = `<img alt="" loading="lazy"><div style="min-width:0"><div class="share-name"></div><div class="share-bar"><i></i></div></div><div class="share-num"><b></b><small></small></div>`;
        li.style.cursor = "pointer";
        li.addEventListener("click", () => window.open(li.dataset.url, "_blank", "noopener"));
      }
      li.dataset.url = g.url;
      const img = $("img", li); if (g.icon && img.src !== g.icon) img.src = g.icon;
      $(".share-name", li).textContent = g.name;
      $(".share-bar i", li).style.width = (total ? (g.playing / total) * 100 : 0).toFixed(1) + "%";
      $(".share-num b", li).textContent = fmt(g.playing);
      $(".share-num small", li).textContent = total ? Math.round((g.playing / total) * 100) + "%" : "0%";
      list.appendChild(li);
    });
  }

  const PLAY_ICON = `<svg viewBox="0 0 24 24"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z"/></svg>`;
  const LAUNCH_ICON = `<svg viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`;

  function cardEl(g) {
    const el = document.createElement("article");
    el.className = "game reveal";
    el.dataset.uid = g.universeId;
    el.innerHTML = `
      <div class="game-media">
        <div class="clip"><img class="thumb" alt=""></div>
        <div class="game-badges"><span class="badge live"><i class="dot"></i><b class="live-num" data-k="playing">0</b>&nbsp;playing</span><span class="badge rank" data-k="rank"></span></div>
        <div class="game-icon"><img alt="" loading="lazy"></div>
      </div>
      <div class="game-body">
        <h3 class="game-title"></h3>
        <p class="game-tag"></p>
        <div class="game-meta" data-k="meta"></div>
        <div class="game-stats">
          <div class="gs"><span>Visits</span><b data-k="visits">—</b></div>
          <div class="gs"><span>Favorites</span><b data-k="favorites">—</b></div>
          <div class="gs"><span>Liked</span><b data-k="liked">—</b></div>
        </div>
        <div class="game-actions">
          <a class="play-btn" target="_blank" rel="noopener">${PLAY_ICON} Play on Roblox</a>
          <a class="launch-btn" title="Launch directly in the Roblox app" aria-label="Launch in Roblox app">${LAUNCH_ICON}</a>
        </div>
      </div>`;
    el.addEventListener("click", e => {
      if (e.target.closest("a")) return;
      window.open(el.dataset.url, "_blank", "noopener");
    });
    $(".launch-btn", el).addEventListener("click", e => e.stopPropagation());
    revealObs.observe(el);
    // slowly rotate through the game's thumbnails
    el._thumbIdx = 0;
    return el;
  }

  function setNum(el, text) {
    if (el.textContent === text) return;
    const had = el.textContent !== "" && el.textContent !== "—" && el.textContent !== "0";
    el.textContent = text;
    if (had) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
  }

  function renderGames(d) {
    const grid = $("#gameGrid");
    $$(".game-skel", grid).forEach(s => s.remove());
    const byPlaying = [...d.games].sort((a, b) => b.playing - a.playing);
    const rankOf = new Map(byPlaying.map((g, i) => [g.universeId, i + 1]));
    const now = Date.now();

    const sorted = [...d.games].sort((a, b) =>
      sortKey === "visits" ? b.visits - a.visits :
      sortKey === "created" ? Date.parse(b.created) - Date.parse(a.created) :
      b.playing - a.playing || b.visits - a.visits);

    sorted.forEach(g => {
      let el = cards.get(g.universeId);
      if (!el) { el = cardEl(g); cards.set(g.universeId, el); }
      el.dataset.url = g.url;
      el._thumbs = g.thumbs || [];
      const thumb = $("img.thumb", el);
      const want = el._thumbs[el._thumbIdx % Math.max(1, el._thumbs.length)] || g.icon;
      if (want && !thumb.getAttribute("src")) thumb.src = want;
      const icon = $(".game-icon img", el); if (g.icon && icon.src !== g.icon) icon.src = g.icon;
      $(".game-title", el).textContent = g.name;
      $(".game-tag", el).textContent = g.tagline || "";
      setNum($('[data-k="playing"]', el), fmt(g.playing));
      setNum($('[data-k="visits"]', el), compact(g.visits));
      setNum($('[data-k="favorites"]', el), compact(g.favorites));
      $('[data-k="liked"]', el).textContent = g.likeRatio == null ? "—" : Math.round(g.likeRatio * 100) + "%";

      const rank = rankOf.get(g.universeId);
      const rb = $('[data-k="rank"]', el);
      const isNew = g.created && now - Date.parse(g.created) < 45 * 86400e3;
      rb.className = "badge rank" + (rank === 1 && g.playing > 0 ? " top" : isNew ? " new" : "");
      rb.textContent = rank === 1 && g.playing > 0 ? "🔥 #1 right now" : isNew ? "NEW" : `#${rank}`;

      const chips = [];
      if (g.genre) chips.push(g.genre);
      if (g.maxPlayers) chips.push(`${g.maxPlayers} / server`);
      if (g.visits24h) chips.push(`+${compact(g.visits24h)} visits 24h`);
      chips.push(`all-time peak ${Math.max(g.peak || 0, g.playing || 0).toLocaleString("en-US")} CCU`);
      const metaHtml = chips.map(c => `<span class="chip">${esc(c)}</span>`).join("");
      const meta = $('[data-k="meta"]', el); if (meta.innerHTML !== metaHtml) meta.innerHTML = metaHtml;

      $(".play-btn", el).href = g.url;
      $(".launch-btn", el).href = `roblox://experiences/start?placeId=${g.placeId}`;
      grid.appendChild(el);
    });
  }

  // rotate thumbnails on cards every 6s (with crossfade)
  setInterval(() => {
    cards.forEach(el => {
      const list = el._thumbs || [];
      if (list.length < 2 || document.hidden) return;
      el._thumbIdx = (el._thumbIdx + 1) % list.length;
      const clip = $(".clip", el);
      const next = new Image();
      next.className = "thumb"; next.alt = ""; next.style.opacity = 0;
      next.onload = () => {
        clip.appendChild(next);
        requestAnimationFrame(() => requestAnimationFrame(() => { next.style.opacity = 1; }));
        setTimeout(() => { [...clip.querySelectorAll("img.thumb")].slice(0, -1).forEach(x => x.remove()); }, 900);
      };
      next.src = list[el._thumbIdx];
    });
  }, 6000);

  let marqueeBuilt = false;
  function renderMarquee(d) {
    if (marqueeBuilt) return;
    const items = d.games.flatMap(g => (g.thumbs?.length ? g.thumbs.slice(0, 3) : g.icon ? [g.icon] : []).map(src => ({ src, g })));
    if (!items.length) return;
    marqueeBuilt = true;
    const cols = $$(".mq-col");
    cols.forEach((col, ci) => {
      let list = items.filter((_, i) => i % cols.length === ci);
      if (!list.length) list = items;
      while (list.length < 5) list = list.concat(list);
      const html = list.map(({ src, g }) =>
        `<div class="mq-card"><img src="${esc(src)}" alt="" decoding="async"><span class="mq-live" data-mq-uid="${g.universeId}"><i class="dot"></i><b>${fmt(g.playing)}</b> playing</span></div>`).join("");
      col.innerHTML = html + html; // doubled for a seamless loop
    });
  }
  function updateMarquee(d) {
    const map = Object.fromEntries(d.games.map(g => [g.universeId, g.playing]));
    $$("[data-mq-uid]").forEach(el => { const b = el.querySelector("b"); const v = fmt(map[el.dataset.mqUid]); if (b.textContent !== v) b.textContent = v; el.hidden = !map[el.dataset.mqUid]; });
  }

  /* ---------------- chart ---------------- */
  const chart = { canvas: $("#chart"), tip: $("#chartTip"), empty: $("#chartEmpty"), pts: [], hover: null };
  function drawChart() {
    const c = chart.canvas, ctx = c.getContext("2d");
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = c.clientWidth, H = c.clientHeight;
    if (c.width !== W * dpr || c.height !== H * dpr) { c.width = W * dpr; c.height = H * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const pts = chart.pts;
    chart.empty.style.display = pts.length < 2 ? "grid" : "none";
    if (pts.length < 2) return;

    const padL = 44, padR = 10, padT = 14, padB = 26;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
    const vals = pts.map(p => p[1]);
    let max = Math.max(...vals), min = Math.min(...vals);
    const raw = Math.max(4, (max - min) * 1.3) / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = Math.max(1, [1, 2, 5, 10].map(m => m * mag).find(x => x >= raw));
    min = Math.max(0, Math.floor((min - step * 0.5) / step) * step);
    max = min + step * 4;
    while (max < Math.max(...vals) + step * 0.3) max += step;
    const X = t => padL + ((t - t0) / Math.max(1, t1 - t0)) * (W - padL - padR);
    const Y = v => padT + (1 - (v - min) / Math.max(1, max - min)) * (H - padT - padB);

    // grid + labels
    ctx.font = "500 11px 'JetBrains Mono', monospace";
    ctx.fillStyle = "rgba(160,160,190,.7)"; ctx.strokeStyle = "rgba(255,255,255,.06)"; ctx.lineWidth = 1;
    for (let v = min; v <= max + 1e-9; v += step) {
      const y = Y(v);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.textAlign = "right"; ctx.fillText(compact(Math.round(v)), padL - 8, y + 4);
    }
    ctx.textAlign = "center";
    const ticks = 5;
    for (let i = 0; i <= ticks; i++) {
      const t = t0 + ((t1 - t0) * i) / ticks;
      const label = new Date(t).toLocaleTimeString([], t1 - t0 < 15 * 60e3 ? { hour: "2-digit", minute: "2-digit", second: "2-digit" } : { hour: "2-digit", minute: "2-digit" });
      ctx.fillText(label, Math.min(W - padR - 18, Math.max(padL + 18, X(t))), H - 6);
    }

    // area + line
    const path = new Path2D();
    pts.forEach((p, i) => { const x = X(p[0]), y = Y(p[1]); i ? path.lineTo(x, y) : path.moveTo(x, y); });
    const area = new Path2D(path); area.lineTo(X(t1), H - padB); area.lineTo(X(t0), H - padB); area.closePath();
    const fill = ctx.createLinearGradient(0, padT, 0, H - padB);
    fill.addColorStop(0, "rgba(168,85,247,.38)"); fill.addColorStop(1, "rgba(168,85,247,0)");
    ctx.fillStyle = fill; ctx.fill(area);
    const stroke = ctx.createLinearGradient(padL, 0, W - padR, 0);
    stroke.addColorStop(0, "#a855f7"); stroke.addColorStop(1, "#f472b6");
    ctx.strokeStyle = stroke; ctx.lineWidth = 2.4; ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(168,85,247,.6)"; ctx.shadowBlur = 14; ctx.stroke(path); ctx.shadowBlur = 0;

    // live end point
    const lx = X(t1), ly = Y(pts[pts.length - 1][1]);
    const pulse = (Math.sin(performance.now() / 300) + 1) / 2;
    ctx.fillStyle = `rgba(244,114,182,${0.15 + pulse * 0.2})`; ctx.beginPath(); ctx.arc(lx, ly, 8 + pulse * 5, 0, 7); ctx.fill();
    ctx.fillStyle = "#f472b6"; ctx.beginPath(); ctx.arc(lx, ly, 4, 0, 7); ctx.fill();

    // hover
    if (chart.hover != null) {
      let best = pts[0];
      for (const p of pts) if (Math.abs(X(p[0]) - chart.hover) < Math.abs(X(best[0]) - chart.hover)) best = p;
      const hx = X(best[0]), hy = Y(best[1]);
      ctx.strokeStyle = "rgba(255,255,255,.18)"; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, H - padB); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(hx, hy, 4.5, 0, 7); ctx.fill();
      chart.tip.style.opacity = 1; chart.tip.style.left = hx + "px"; chart.tip.style.top = hy + "px";
      chart.tip.innerHTML = `<b>${fmt(best[1])}</b> playing<br><span class="muted">${new Date(best[0]).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>`;
    } else chart.tip.style.opacity = 0;
  }
  chart.canvas.addEventListener("mousemove", e => { chart.hover = e.offsetX; });
  chart.canvas.addEventListener("mouseleave", () => { chart.hover = null; });
  (function loop() { if (!document.hidden) drawChart(); requestAnimationFrame(loop); })();

  $$("[data-range]").forEach(b => b.addEventListener("click", () => {
    $$("[data-range]").forEach(x => x.classList.toggle("active", x === b));
    range = b.dataset.range; tick(true);
  }));
  $$("[data-sort]").forEach(b => b.addEventListener("click", () => {
    $$("[data-sort]").forEach(x => x.classList.toggle("active", x === b));
    sortKey = b.dataset.sort; if (data) renderGames(data);
  }));

  /* ---------------- main loop ---------------- */
  let busy = false;
  async function tick(force) {
    if (busy && !force) return;
    busy = true;
    try {
      const d = await load();
      data = d;
      document.body.classList.remove("offline");
      if (!staticDone) renderStatic(d);
      renderTeam(d);
      renderTotals(d);
      renderShare(d);
      renderGames(d);
      renderMarquee(d);
      updateMarquee(d);
      chart.pts = (d.series || []).slice();
      if (d.updatedAt) {
        const lastPt = chart.pts[chart.pts.length - 1];
        if (!lastPt || d.updatedAt > lastPt[0]) chart.pts.push([d.updatedAt, d.totals.playing]);
      }
      setText("[data-source]", d.source ? `via ${d.source}` : "");
    } catch (e) {
      document.body.classList.add("offline");
      console.warn("Live update failed:", e);
    } finally { busy = false; }
  }
  tick();
  setInterval(() => { if (!document.hidden) tick(); }, 2000);
  // "updated Xs ago" ticker, every second
  setInterval(() => {
    if (!data) return;
    const age = data.updatedAt ? Date.now() - data.updatedAt - ((data.serverTime || Date.now()) - Date.now()) : null;
    setText("[data-updated]", data.updatedAt ? `UPDATED ${ago(Math.max(0, age)).toUpperCase()}` : "CONNECTING…");
  }, 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(true); });

  /* ---------------- galaxy background (WebGL) ---------------- */
  (function galaxy() {
    const canvas = $("#galaxy");
    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!gl) return; // CSS gradient stays as fallback
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

    const vs = `attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }`;
    const fs = `
      precision highp float;
      uniform vec2 res; uniform float t; uniform vec2 mouse; uniform float scroll;

      float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float noise(vec2 p){
        vec2 i = floor(p), f = fract(p);
        float a = hash(i), b = hash(i + vec2(1,0)), c = hash(i + vec2(0,1)), d = hash(i + vec2(1,1));
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }
      float fbm(vec2 p){
        float v = 0.0, a = 0.5;
        mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
        for (int i = 0; i < 6; i++) { v += a * noise(p); p = r * p * 2.02 + 17.3; a *= 0.5; }
        return v;
      }
      mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

      // star layer: coloured, twinkling, the brightest get a soft cross glare
      vec3 stars(vec2 uv, float scale, float density, float bright){
        vec2 g = uv * scale;
        vec2 id = floor(g), f = fract(g) - 0.5;
        float h = hash(id);
        if (h > density) return vec3(0.0);
        vec2 o = vec2(hash(id + 3.1), hash(id + 7.7)) - 0.5;
        vec2 d = f - o * 0.75;
        float r = length(d);
        float mag = pow(hash(id + 1.7), 6.0);
        float tw = 0.6 + 0.4 * sin(t * (1.0 + 3.0 * hash(id + 9.1)) + h * 60.0);
        float core = smoothstep(0.05 + mag * 0.07, 0.0, r);
        float glow = exp(-r * 18.0) * mag * 0.8;
        float cross = mag * (exp(-abs(d.x) * 90.0) * exp(-abs(d.y) * 9.0) + exp(-abs(d.y) * 90.0) * exp(-abs(d.x) * 9.0)) * 0.6;
        float k = hash(id + 5.5);
        vec3 c = k < 0.33 ? vec3(0.75, 0.82, 1.0) : k < 0.66 ? vec3(1.0, 0.85, 0.95) : vec3(1.0, 0.95, 0.85);
        return c * (core + glow + cross) * tw * bright;
      }

      void main(){
        vec2 uv = (gl_FragCoord.xy - 0.5 * res) / res.y;
        vec2 par = mouse * 0.05;
        float sc = scroll * 0.00010;

        // deep space
        vec3 col = mix(vec3(0.010, 0.006, 0.025), vec3(0.025, 0.010, 0.055), smoothstep(-0.6, 0.6, uv.y));

        // ---- milky way band (diagonal), slowly flowing ----
        vec2 bu = rot(-0.42) * (uv + par * 0.35 + vec2(0.0, sc));
        float band = exp(-pow(bu.y * 2.6 + 0.12 * sin(bu.x * 1.7 + t * 0.03), 2.0));
        float dust = fbm(bu * 3.0 + vec2(t * 0.012, 0.0));
        float lanes = smoothstep(0.42, 0.75, fbm(bu * 5.5 - vec2(t * 0.008, 3.0)));
        vec3 bandCol = mix(vec3(0.35, 0.14, 0.75), vec3(0.95, 0.35, 0.70), smoothstep(0.35, 0.8, dust));
        bandCol = mix(bandCol, vec3(1.0, 0.85, 0.95), smoothstep(0.62, 0.9, dust) * 0.5);
        col += bandCol * band * (0.25 + 0.75 * dust) * (1.0 - lanes * 0.75) * 0.75;

        // ---- colourful nebula clouds (domain warped, drifting) ----
        vec2 q = uv * 1.25 + par * 0.6;
        vec2 w = vec2(fbm(q + vec2(t * 0.015, -t * 0.01)), fbm(q + vec2(5.2, 1.3) - t * 0.012));
        float n = fbm(q + 2.4 * w);
        float n2 = fbm(q * 1.7 - 1.8 * w + 7.0);
        vec3 neb = mix(vec3(0.20, 0.05, 0.45), vec3(0.55, 0.20, 1.00), smoothstep(0.45, 0.85, n));
        neb = mix(neb, vec3(1.00, 0.22, 0.55), smoothstep(0.55, 0.95, n2) * 0.8);
        neb = mix(neb, vec3(0.25, 0.40, 1.00), smoothstep(0.62, 0.95, w.x) * 0.45);
        col += neb * smoothstep(0.42, 1.0, n) * 0.55;

        // ---- spiral galaxy, slowly rotating ----
        vec2 gc = vec2(0.52, 0.22) + par * 0.8 + vec2(0.0, sc * 1.4);
        vec2 gp = uv - gc;
        gp = rot(0.5) * gp; gp.y *= 2.1;            // tilt it
        float r = length(gp);
        float a = atan(gp.y, gp.x);
        float spin = t * 0.035;
        float arms = 0.5 + 0.5 * cos(2.0 * (a - spin) - log(r + 0.02) * 5.5);
        arms = pow(arms, 2.5);
        float gn = fbm(vec2(a * 2.0 + spin * 2.0, r * 10.0 - spin * 3.0));
        float disc = exp(-r * 4.2);
        vec3 armCol = mix(vec3(0.55, 0.25, 1.0), vec3(1.0, 0.40, 0.75), smoothstep(0.1, 0.5, r));
        col += armCol * arms * disc * (0.5 + gn) * 0.9;
        col += vec3(1.0, 0.78, 0.95) * exp(-r * 22.0) * 1.3;   // bright core
        col += vec3(0.75, 0.40, 1.0) * exp(-r * 7.0) * 0.35;  // halo
        // star clusters along the arms
        col += stars(gp * 0.9, 90.0, 0.25 * arms * disc * 6.0, 1.2);

        // ---- star field (3 parallax layers) ----
        col += stars(uv + par * 0.25 + vec2(t * 0.0015, sc * 0.6), 18.0, 0.10, 1.4);
        col += stars(uv + par * 0.55 + vec2(t * 0.003, sc), 36.0, 0.16, 0.9);
        col += stars(uv + par * 1.00 + vec2(t * 0.005, sc * 1.6), 80.0, 0.22 + band * 0.5, 0.55);

        // ---- shooting stars ----
        for (int i = 0; i < 2; i++) {
          float fi = float(i);
          float period = 7.0 + fi * 4.0;
          float seg = floor((t + fi * 3.3) / period);
          float lt = fract((t + fi * 3.3) / period) * period;   // seconds into this period
          vec2 start = vec2(hash(vec2(seg, fi)) * 1.6 - 0.6, 0.35 + hash(vec2(fi, seg)) * 0.2);
          vec2 dir = normalize(vec2(-1.0, -0.45));
          float life = 1.1;
          if (lt < life) {
            vec2 head = start + dir * lt * 0.9;
            vec2 pv = uv - head;
            float along = dot(pv, -dir);
            float perp = abs(dot(pv, vec2(-dir.y, dir.x)));
            float tail = smoothstep(0.35, 0.0, along) * step(0.0, along);
            float fade = sin(3.14159 * lt / life);
            col += vec3(1.0, 0.85, 1.0) * tail * exp(-perp * 900.0) * fade * 1.6;
            col += vec3(1.0, 0.9, 1.0) * exp(-length(pv) * 140.0) * fade;
          }
        }

        // ---- soft wavy light ribbons near the bottom ----
        float y1 = -0.36 + 0.06 * sin(uv.x * 2.0 + t * 0.3) + 0.03 * sin(uv.x * 4.7 - t * 0.4);
        float y2 = -0.42 + 0.07 * sin(uv.x * 1.6 - t * 0.25 + 1.0) + 0.03 * sin(uv.x * 3.9 + t * 0.35);
        col += vec3(0.70, 0.35, 1.0) * 0.0011 / (abs(uv.y - y1) + 0.0008) * 0.35;
        col += vec3(1.0, 0.30, 0.62) * 0.0009 / (abs(uv.y - y2) + 0.0008) * 0.30;

        // vignette, keep the left side calmer for the hero text
        col *= 1.0 - 0.30 * dot(uv * 0.8, uv * 0.8);
        col *= mix(0.72, 1.0, smoothstep(-0.9, 0.1, uv.x));
        col = 1.0 - exp(-col * 1.5);
        gl_FragColor = vec4(col, 1.0);
      }`;

    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(s)); return null; } return s; };
    const v = sh(gl.VERTEX_SHADER, vs), f = sh(gl.FRAGMENT_SHADER, fs);
    if (!v || !f) return;
    const prog = gl.createProgram(); gl.attachShader(prog, v); gl.attachShader(prog, f); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = n => gl.getUniformLocation(prog, n);
    const uRes = U("res"), uT = U("t"), uMouse = U("mouse"), uScroll = U("scroll");

    // render below native resolution: soft nebula doesn't need full pixels, keeps it smooth on laptops/phones
    const resize = () => {
      const scale = Math.min(1, (devicePixelRatio || 1)) * (innerWidth > 1600 ? 0.8 : 0.95);
      canvas.width = Math.round(innerWidth * scale); canvas.height = Math.round(innerHeight * scale);
      gl.viewport(0, 0, canvas.width, canvas.height);
    };
    resize(); addEventListener("resize", resize);
    let mx = 0, my = 0, tx = 0, ty = 0;
    addEventListener("mousemove", e => { tx = e.clientX / innerWidth - 0.5; ty = 0.5 - e.clientY / innerHeight; });
    const t0 = performance.now();
    (function frame(now) {
      if (!document.hidden) {
        mx += (tx - mx) * 0.04; my += (ty - my) * 0.04;
        gl.uniform2f(uRes, canvas.width, canvas.height);
        gl.uniform1f(uT, still ? 20 : (now - t0) / 1000);
        gl.uniform2f(uMouse, mx, my);
        gl.uniform1f(uScroll, scrollY * (canvas.height / innerHeight));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      if (!still) requestAnimationFrame(frame);
    })(t0);
  })();

  /* ---------------- particles ---------------- */
  (function particles() {
    const c = $("#particles"); const ctx = c.getContext("2d");
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let W, H, ps = [], mouse = { x: -1e4, y: -1e4 };
    const resize = () => {
      const dpr = Math.min(2, devicePixelRatio || 1);
      W = innerWidth; H = innerHeight; c.width = W * dpr; c.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.round(Math.min(60, (W * H) / 26000));
      ps = Array.from({ length: n }, () => ({
        x: Math.random() * W, y: Math.random() * H,
        vx: (Math.random() - 0.5) * 0.5, vy: -(Math.random() * 0.45 + 0.08),
        r: Math.random() * 1.8 + 0.4, hue: Math.random() < 0.5 ? "168,85,247" : "244,114,182",
        tw: Math.random() * Math.PI * 2,
      }));
    };
    resize(); addEventListener("resize", resize);
    const layers = $$(".bg .layer");
    let px = 0, py = 0;
    const applyParallax = () => layers.forEach(l => {
      const d = +l.dataset.depth || 20;
      l.style.transform = `translate3d(${px * d}px, ${py * d - scrollY * d / 400}px, 0)`;
    });
    addEventListener("mousemove", e => {
      mouse.x = e.clientX; mouse.y = e.clientY;
      px = e.clientX / innerWidth - 0.5; py = e.clientY / innerHeight - 0.5; applyParallax();
    });
    addEventListener("scroll", applyParallax, { passive: true });
    (function frame() {
      if (!document.hidden) {
        ctx.clearRect(0, 0, W, H);
        for (const p of ps) {
          const dx = p.x - mouse.x, dy = p.y - mouse.y, dd = dx * dx + dy * dy;
          if (dd < 14000) { p.vx += dx / dd * 0.6; p.vy += dy / dd * 0.6; }
          p.vx *= 0.995; p.vy = p.vy * 0.995 - 0.002; if (p.vy < -0.6) p.vy = -0.6;
          p.tw += 0.04;
          p.x += p.vx; p.y += p.vy;
          if (p.x < -10) p.x = W + 10; if (p.x > W + 10) p.x = -10;
          if (p.y < -10) p.y = H + 10; if (p.y > H + 10) p.y = -10;
          ctx.fillStyle = `rgba(${p.hue},${0.35 + 0.5 * (Math.sin(p.tw) + 1) / 2})`; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
        }
      }
      requestAnimationFrame(frame);
    })();
  })();
})();
