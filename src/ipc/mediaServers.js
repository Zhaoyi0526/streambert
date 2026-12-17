// ── IPC: Media servers (Jellyfin / Emby / Plex / local NAS folders) ──────────
//
// Resolves a TMDB movie/episode to a playable stream on one of the user's own
// media servers and plays it in a token-protected local player page
// (127.0.0.1, hls.js for HLS). Remote streams go through a small proxy that
// only forwards to the origin of the server currently being played, which
// sidesteps CORS and keeps auth headers out of the page. Local files are
// served with Range support, but only files found by scanning a configured
// library folder.

const { ipcMain } = require("electron");
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { secureStoreGet } = require("./storage");
const {
  canDirectPlay,
  parseMediaPath,
  matchEntry,
  episodeMatches,
  isVideoFile,
  mimeFor,
} = require("./mediaLibrary");

const CLIENT_ID = "streambert-desktop";
const INDEX_TTL = 10 * 60 * 1000;
const REQUEST_TIMEOUT = 15000;

// ── Input validation ─────────────────────────────────────────────────────────

const TYPES = new Set(["jellyfin", "emby", "plex", "local"]);

function validateServer(raw) {
  const s = raw || {};
  if (!TYPES.has(s.type)) throw new Error("Unknown media server type");
  if (typeof s.id !== "string" || !/^[\w-]{1,40}$/.test(s.id))
    throw new Error("Invalid media server id");
  const out = {
    id: s.id,
    type: s.type,
    name: String(s.name || "").slice(0, 60),
    playback: ["auto", "direct", "transcode"].includes(s.playback)
      ? s.playback
      : "auto",
    userId: /^[\w-]{0,64}$/.test(s.userId || "") ? s.userId || "" : "",
    url: "",
    paths: [],
  };
  if (s.type === "local") {
    const paths = Array.isArray(s.paths) ? s.paths : [];
    out.paths = paths
      .filter((p) => typeof p === "string" && path.isAbsolute(p))
      .map((p) => path.resolve(p));
    if (!out.paths.length) throw new Error("No library folder configured");
  } else {
    let u;
    try {
      u = new URL(String(s.url || ""));
    } catch {
      throw new Error("Invalid server URL");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:")
      throw new Error("Server URL must start with http:// or https://");
    out.url = u.href.replace(/\/+$/, "");
  }
  return out;
}

const asInt = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 1e7 ? Math.floor(n) : null;
};

function validateQuery(a = {}) {
  return {
    type: a.type === "tv" ? "tv" : "movie",
    tmdbId: asInt(a.tmdbId),
    imdbId: /^tt\d+$/.test(a.imdbId || "") ? a.imdbId : null,
    title: String(a.title || "").slice(0, 300),
    originalTitle: String(a.originalTitle || "").slice(0, 300),
    year: asInt(a.year),
    season: asInt(a.season),
    episode: asInt(a.episode),
    startTime: asInt(a.startTime) || 0,
    altTitles: Array.isArray(a.altTitles)
      ? a.altTitles
          .filter((x) => typeof x === "string")
          .slice(0, 50)
          .map((x) => x.slice(0, 300))
      : [],
  };
}

const tokenFor = (server) =>
  secureStoreGet(`mediaServerToken_${server.id}`) || "";

// ── HTTP helpers ─────────────────────────────────────────────────────────────

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  });
  if (res.status === 401 || res.status === 403)
    throw new Error("Unauthorized - check the access token / API key");
  if (!res.ok) throw new Error(`Server responded ${res.status}`);
  return res.json();
}

const notFound = (msg) => ({ ok: false, notFound: true, error: msg });

// ── Jellyfin / Emby ──────────────────────────────────────────────────────────

const embyBase = (server) =>
  server.type === "emby" && !/\/emby$/i.test(server.url)
    ? `${server.url}/emby`
    : server.url;

function embyHeaders(token) {
  return {
    "X-Emby-Token": token,
    "X-Emby-Authorization": `MediaBrowser Client="Streambert", Device="Desktop", DeviceId="${CLIENT_ID}", Version="1.0.0", Token="${token}"`,
  };
}

const _embyUser = new Map(); // server.id -> userId

async function embyUserId(server, token) {
  if (server.userId) return server.userId;
  if (_embyUser.has(server.id)) return _embyUser.get(server.id);
  const base = embyBase(server);
  const h = embyHeaders(token);
  let uid = null;
  // User access token -> /Users/Me ; API key -> pick an (admin) user
  try {
    uid = (await getJson(`${base}/Users/Me`, h))?.Id || null;
  } catch {}
  if (!uid) {
    const users = await getJson(`${base}/Users`, h);
    const list = Array.isArray(users) ? users : [];
    uid = (list.find((u) => u?.Policy?.IsAdministrator) || list[0])?.Id || null;
  }
  if (!uid) throw new Error("No user found on the server");
  _embyUser.set(server.id, uid);
  return uid;
}

function providerId(ids, key) {
  if (!ids) return null;
  const k = Object.keys(ids).find((x) => x.toLowerCase() === key);
  return k ? ids[k] : null;
}

async function embyIndex(server, token) {
  const base = embyBase(server);
  const uid = await embyUserId(server, token);
  const data = await getJson(
    `${base}/Users/${uid}/Items?Recursive=true&IncludeItemTypes=Movie,Series` +
      `&Fields=ProviderIds,ProductionYear,OriginalTitle&EnableImages=false&EnableUserData=false`,
    embyHeaders(token),
  );
  return (data?.Items || []).map((it) => ({
    key: it.Id,
    kind: it.Type === "Series" ? "tv" : "movie",
    tmdbId: Number(providerId(it.ProviderIds, "tmdb")) || null,
    imdbId: providerId(it.ProviderIds, "imdb"),
    title: it.Name,
    originalTitle: it.OriginalTitle,
    year: it.ProductionYear,
  }));
}

function embyStreamInfo(ms) {
  const streams = ms?.MediaStreams || [];
  const video = streams.find((s) => s.Type === "Video");
  const audio =
    streams.find((s) => s.Type === "Audio" && s.IsDefault) ||
    streams.find((s) => s.Type === "Audio");
  return {
    container: ms?.Container,
    videoCodec: video?.Codec,
    audioCodec: audio?.Codec,
  };
}

async function embyResolve(server, token, q) {
  const base = embyBase(server);
  const h = embyHeaders(token);
  const uid = await embyUserId(server, token);
  const entry = await findInIndex(server, token, q);
  if (!entry) return null;

  let item;
  if (q.type === "movie") {
    item = await getJson(`${base}/Users/${uid}/Items/${entry.key}`, h);
  } else {
    const eps = await getJson(
      `${base}/Shows/${entry.key}/Episodes?UserId=${uid}&Fields=MediaSources`,
      h,
    );
    item = (eps?.Items || []).find((e) =>
      episodeMatches(
        {
          season: e.ParentIndexNumber,
          episode: e.IndexNumber,
          episodeEnd: e.IndexNumberEnd,
        },
        q.season,
        q.episode,
      ),
    );
    if (!item) return null;
    if (!item.MediaSources)
      item = await getJson(`${base}/Users/${uid}/Items/${item.Id}`, h);
  }
  const ms = item?.MediaSources?.[0];
  if (!ms) return null;

  const direct =
    server.playback === "direct" ||
    (server.playback === "auto" && canDirectPlay(embyStreamInfo(ms)));
  const common = `MediaSourceId=${encodeURIComponent(ms.Id)}&api_key=${encodeURIComponent(token)}`;
  const url = direct
    ? `${base}/Videos/${item.Id}/stream?static=true&${common}`
    : `${base}/Videos/${item.Id}/master.m3u8?${common}` +
      `&DeviceId=${CLIENT_ID}&PlaySessionId=${crypto.randomUUID()}` +
      `&VideoCodec=h264&AudioCodec=aac,mp3&TranscodingMaxAudioChannels=2` +
      `&SegmentContainer=ts&MinSegments=1&BreakOnNonKeyFrames=True` +
      `&VideoBitrate=40000000&AudioBitrate=320000`;
  return { url, hls: !direct, headers: h };
}

async function embyRecent(server, token, limit) {
  const base = embyBase(server);
  const uid = await embyUserId(server, token);
  const latest = await getJson(
    `${base}/Users/${uid}/Items/Latest?Limit=${limit}&Fields=ProviderIds,ProductionYear&GroupItems=true&IncludeItemTypes=Movie,Episode,Series`,
    embyHeaders(token),
  );
  const index = await getIndex(server, token);
  const out = [];
  for (const it of Array.isArray(latest) ? latest : []) {
    const key = it.Type === "Episode" || it.Type === "Season" ? it.SeriesId : it.Id;
    const e = index.find((x) => x.key === key);
    if (e) out.push(toRecent(e));
  }
  return out;
}

async function embyTest(server, token) {
  const info = await getJson(`${embyBase(server)}/System/Info`, embyHeaders(token));
  await embyUserId(server, token);
  return `${info?.ServerName || server.type} ${info?.Version || ""}`.trim();
}

// ── Plex ─────────────────────────────────────────────────────────────────────

function plexHeaders(token) {
  return {
    "X-Plex-Token": token,
    "X-Plex-Client-Identifier": CLIENT_ID,
    "X-Plex-Product": "Streambert",
    "X-Plex-Platform": "Chrome",
  };
}

function plexGuid(guids, scheme) {
  const g = (guids || []).find((x) => String(x.id).startsWith(`${scheme}://`));
  return g ? String(g.id).slice(scheme.length + 3) : null;
}

async function plexIndex(server, token) {
  const h = plexHeaders(token);
  const sections = await getJson(`${server.url}/library/sections`, h);
  const dirs = (sections?.MediaContainer?.Directory || []).filter(
    (d) => d.type === "movie" || d.type === "show",
  );
  const out = [];
  for (const d of dirs) {
    const data = await getJson(
      `${server.url}/library/sections/${d.key}/all?includeGuids=1`,
      h,
    );
    for (const it of data?.MediaContainer?.Metadata || []) {
      out.push({
        key: String(it.ratingKey),
        kind: d.type === "show" ? "tv" : "movie",
        tmdbId: Number(plexGuid(it.Guid, "tmdb")) || null,
        imdbId: plexGuid(it.Guid, "imdb"),
        title: it.title,
        originalTitle: it.originalTitle,
        year: it.year,
      });
    }
  }
  return out;
}

async function plexResolve(server, token, q) {
  const h = plexHeaders(token);
  const entry = await findInIndex(server, token, q);
  if (!entry) return null;

  let meta;
  if (q.type === "movie") {
    const data = await getJson(`${server.url}/library/metadata/${entry.key}`, h);
    meta = data?.MediaContainer?.Metadata?.[0];
  } else {
    const data = await getJson(
      `${server.url}/library/metadata/${entry.key}/allLeaves`,
      h,
    );
    meta = (data?.MediaContainer?.Metadata || []).find((e) =>
      episodeMatches({ season: e.parentIndex, episode: e.index }, q.season, q.episode),
    );
  }
  const media = meta?.Media?.[0];
  const part = media?.Part?.[0];
  if (!part?.key) return null;

  const direct =
    server.playback === "direct" ||
    (server.playback === "auto" &&
      canDirectPlay({
        container: media.container,
        videoCodec: media.videoCodec,
        audioCodec: media.audioCodec,
      }));
  if (direct) {
    return {
      url: `${server.url}${part.key}?X-Plex-Token=${encodeURIComponent(token)}`,
      hls: false,
      headers: h,
    };
  }
  const session = crypto.randomUUID();
  const params = new URLSearchParams({
    hasMDE: "1",
    path: `/library/metadata/${meta.ratingKey}`,
    mediaIndex: "0",
    partIndex: "0",
    protocol: "hls",
    fastSeek: "1",
    directPlay: "0",
    directStream: "1",
    directStreamAudio: "1",
    videoQuality: "100",
    maxVideoBitrate: "40000",
    subtitles: "burn",
    location: "lan",
    session,
    "X-Plex-Session-Identifier": session,
    "X-Plex-Client-Identifier": CLIENT_ID,
    "X-Plex-Product": "Streambert",
    "X-Plex-Platform": "Chrome",
    "X-Plex-Token": token,
  });
  return {
    url: `${server.url}/video/:/transcode/universal/start.m3u8?${params}`,
    hls: true,
    headers: h,
  };
}

async function plexRecent(server, token, limit) {
  const data = await getJson(
    `${server.url}/library/recentlyAdded?X-Plex-Container-Start=0&X-Plex-Container-Size=${limit * 2}`,
    plexHeaders(token),
  );
  const index = await getIndex(server, token);
  const out = [];
  for (const it of data?.MediaContainer?.Metadata || []) {
    const key = String(
      it.type === "episode"
        ? it.grandparentRatingKey
        : it.type === "season"
          ? it.parentRatingKey
          : it.ratingKey,
    );
    const e = index.find((x) => x.key === key);
    if (e) out.push(toRecent(e));
  }
  return out;
}

async function plexTest(server, token) {
  const data = await getJson(`${server.url}/`, plexHeaders(token));
  const mc = data?.MediaContainer || {};
  return `${mc.friendlyName || "Plex"} ${mc.version || ""}`.trim();
}

// ── Local / NAS folders ──────────────────────────────────────────────────────

const SKIP_DIRS = new Set(["@eadir", "#recycle", "$recycle.bin", ".trash", "lost+found"]);
const MAX_FILES = 100000;
const MAX_DEPTH = 10;

async function scanFolder(root) {
  const files = [];
  async function walk(dir, depth) {
    if (depth > MAX_DEPTH || files.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name.toLowerCase())) await walk(full, depth + 1);
      } else if (ent.isFile() && isVideoFile(ent.name)) {
        const rel = path.relative(root, full);
        let mtime = 0;
        try {
          mtime = (await fs.promises.stat(full)).mtimeMs;
        } catch {}
        files.push({ path: full, mtime, ...parseMediaPath(rel) });
        if (files.length >= MAX_FILES) return;
      }
    }
  }
  await walk(root, 0);
  return files;
}

async function localIndex(server) {
  const all = [];
  for (const root of server.paths) {
    if (!fs.existsSync(root)) continue;
    all.push(...(await scanFolder(root)));
  }
  return all;
}

async function localResolve(server, q) {
  const files = await getIndex(server, "");
  const wantKind = q.type === "movie" ? "movie" : "episode";
  // Group by title so a show is matched once, then pick the episode
  const groups = new Map();
  for (const f of files) {
    if (f.kind !== wantKind) continue;
    const k = f.tmdbId ? `id:${f.tmdbId}` : `t:${f.title.toLowerCase()}|${f.year || ""}`;
    if (!groups.has(k))
      groups.set(k, { key: k, tmdbId: f.tmdbId, title: f.title, year: f.year, files: [] });
    groups.get(k).files.push(f);
  }
  const entry = matchEntry([...groups.values()], q);
  if (!entry) return null;
  const file =
    q.type === "movie"
      ? entry.files.sort((a, b) => b.mtime - a.mtime)[0]
      : entry.files.find((f) => episodeMatches(f, q.season, q.episode));
  if (!file) return null;
  return { file: file.path };
}

async function localRecent(server, limit) {
  const files = await getIndex(server, "");
  const seen = new Set();
  const out = [];
  for (const f of [...files].sort((a, b) => b.mtime - a.mtime)) {
    const type = f.kind === "episode" ? "tv" : "movie";
    const k = `${type}:${f.tmdbId || f.title.toLowerCase()}`;
    if (seen.has(k) || !f.title) continue;
    seen.add(k);
    out.push({ type, tmdbId: f.tmdbId, title: f.title, year: f.year });
    if (out.length >= limit) break;
  }
  return out;
}

// ── Library index cache ──────────────────────────────────────────────────────

const _indexCache = new Map(); // cacheKey -> { ts, data, pending }

const indexKey = (server) =>
  `${server.id}|${server.type}|${server.url}|${server.paths.join("|")}`;

async function getIndex(server, token, { force = false } = {}) {
  const key = indexKey(server);
  const hit = _indexCache.get(key);
  if (!force && hit?.data && Date.now() - hit.ts < INDEX_TTL) return hit.data;
  if (hit?.pending) return hit.pending;
  const load =
    server.type === "plex"
      ? plexIndex(server, token)
      : server.type === "local"
        ? localIndex(server)
        : embyIndex(server, token);
  const pending = load
    .then((data) => {
      _indexCache.set(key, { ts: Date.now(), data });
      return data;
    })
    .catch((e) => {
      _indexCache.delete(key);
      throw e;
    });
  _indexCache.set(key, { ...(hit || {}), pending });
  return pending;
}

async function findInIndex(server, token, q) {
  const kind = q.type === "movie" ? "movie" : "tv";
  let index = await getIndex(server, token);
  let entry = matchEntry(index.filter((e) => e.kind === kind), q);
  // Title added since the last scan? Refresh once if the cache is not brand new
  const hit = _indexCache.get(indexKey(server));
  if (!entry && hit?.ts && Date.now() - hit.ts > 30000) {
    index = await getIndex(server, token, { force: true });
    entry = matchEntry(index.filter((e) => e.kind === kind), q);
  }
  return entry;
}

const toRecent = (e) => ({
  type: e.kind === "tv" ? "tv" : "movie",
  tmdbId: e.tmdbId,
  title: e.title,
  year: e.year,
});

// ── Local player server ──────────────────────────────────────────────────────

let _server = null;
const _token = crypto.randomBytes(24).toString("hex");
let _current = null; // { src, hls, startTime }
const _allowedOrigins = new Map(); // origin -> headers for the proxy
const _files = new Map(); // fileId -> absolute path (only resolved files)

const proxied = (u) => `/proxy?url=${encodeURIComponent(u)}&t=${_token}`;

function jsonForScript(v) {
  return JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(new RegExp("[\\u2028\\u2029]", "g"), "");
}

function playerHtml(nonce) {
  const cur = _current || {};
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:100%;height:100%;background:#000;overflow:hidden;font-family:sans-serif}video{width:100%;height:100%;object-fit:contain;display:block}#e{display:none;position:absolute;inset:0;align-items:center;justify-content:center;text-align:center;padding:24px;color:#ccc;font-size:14px;line-height:1.6;background:#000}</style>
</head><body>
<video id="v" controls playsinline autoplay></video>
<div id="e"></div>
${cur.hls ? `<script nonce="${nonce}" src="/hls.js?t=${_token}"></script>` : ""}
<script nonce="${nonce}">
  const video=document.getElementById('v');
  const src=${jsonForScript(cur.src || "")};
  const isHls=${cur.hls ? "true" : "false"};
  const startTime=${Number(cur.startTime) || 0};
  const fail=(m)=>{const e=document.getElementById('e');e.textContent=m;e.style.display='flex';};
  video.addEventListener('error',()=>fail("This file can't be played in-app (unsupported container/codec). Set the server's playback mode to 'Transcode' in Settings, or open it in an external player."));
  if(isHls&&window.Hls&&Hls.isSupported()){
    const hls=new Hls({autoStartLoad:false});
    hls.loadSource(src);hls.attachMedia(video);
    hls.on(Hls.Events.MANIFEST_PARSED,()=>{hls.startLoad(startTime>0?startTime:-1);video.play().catch(()=>{});});
    hls.on(Hls.Events.ERROR,(_,d)=>{if(d.fatal)fail('Stream error: '+(d.details||d.type));});
  }else{
    video.src=src;
    if(startTime>0)video.addEventListener('loadedmetadata',()=>{video.currentTime=startTime;},{once:true});
  }
</script>
</body></html>`;
}

function rewritePlaylist(text, playlistUrl) {
  const abs = (u) => new URL(u, playlistUrl).href;
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#"))
        return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${proxied(abs(u))}"`);
      return proxied(abs(t));
    })
    .join("\n");
}

function proxyRequest(target, req, res, hops = 0) {
  let u;
  try {
    u = new URL(target);
  } catch {
    res.writeHead(400);
    return res.end();
  }
  const headers = _allowedOrigins.get(u.origin);
  if (!headers || (u.protocol !== "http:" && u.protocol !== "https:")) {
    res.writeHead(403);
    return res.end();
  }
  const lib = u.protocol === "https:" ? https : http;
  const h = { ...headers, Accept: "*/*", "Accept-Encoding": "identity" };
  if (req.headers.range) h.Range = req.headers.range;
  const preq = lib.request(u, { method: "GET", headers: h }, (pres) => {
    const status = pres.statusCode || 502;
    if (status >= 300 && status < 400 && pres.headers.location && hops < 5) {
      pres.resume();
      return proxyRequest(new URL(pres.headers.location, u).href, req, res, hops + 1);
    }
    const ct = String(pres.headers["content-type"] || "");
    if (/mpegurl/i.test(ct) || /\.m3u8$/i.test(u.pathname)) {
      const chunks = [];
      pres.on("data", (c) => chunks.push(c));
      pres.on("end", () => {
        const body = rewritePlaylist(Buffer.concat(chunks).toString("utf8"), u.href);
        res.writeHead(status, {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": "no-store",
        });
        res.end(body);
      });
      return;
    }
    const out = {};
    for (const k of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      if (pres.headers[k]) out[k] = pres.headers[k];
    }
    res.writeHead(status, out);
    pres.pipe(res);
  });
  preq.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  preq.setTimeout(30000, () => preq.destroy());
  res.on("close", () => preq.destroy());
  preq.end();
}

function serveFile(filePath, req, res) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404);
    return res.end();
  }
  const size = stat.size;
  const type = mimeFor(filePath);
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (m) {
    let start = m[1] === "" ? size - Number(m[2]) : Number(m[1]);
    let end = m[1] !== "" && m[2] !== "" ? Number(m[2]) : size - 1;
    if (!(start >= 0) || start >= size || end < start) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    end = Math.min(end, size - 1);
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
    });
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": size,
    "Accept-Ranges": "bytes",
  });
  fs.createReadStream(filePath).pipe(res);
}

let _hlsJs = null;

function getServer() {
  if (_server) return Promise.resolve(_server);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const port = server.address()?.port;
      if (req.method !== "GET" || req.headers.host !== `127.0.0.1:${port}`) {
        res.writeHead(403);
        return res.end();
      }
      const url = new URL(req.url, "http://127.0.0.1");
      const given = Buffer.from(url.searchParams.get("t") || "");
      const want = Buffer.from(_token);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        res.writeHead(403);
        return res.end();
      }
      if (url.pathname === "/player") {
        const nonce = crypto.randomBytes(16).toString("base64");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            `default-src 'none'; script-src 'self' 'nonce-${nonce}'; ` +
            "style-src 'unsafe-inline'; media-src 'self' blob:; " +
            "connect-src 'self'; worker-src blob:",
        });
        return res.end(playerHtml(nonce));
      }
      if (url.pathname === "/hls.js") {
        try {
          _hlsJs = _hlsJs || fs.readFileSync(require.resolve("hls.js/dist/hls.min.js"));
        } catch {
          res.writeHead(500);
          return res.end("hls.js missing");
        }
        res.writeHead(200, {
          "Content-Type": "application/javascript",
          "Cache-Control": "private, max-age=86400",
        });
        return res.end(_hlsJs);
      }
      if (url.pathname === "/proxy") {
        return proxyRequest(url.searchParams.get("url") || "", req, res);
      }
      if (url.pathname === "/file") {
        const file = _files.get(url.searchParams.get("id") || "");
        if (!file) {
          res.writeHead(404);
          return res.end();
        }
        return serveFile(file, req, res);
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1", () => {
      _server = server;
      resolve(server);
    });
    server.on("error", reject);
  });
}

async function startPlayback(stream, startTime) {
  const server = await getServer();
  let src;
  if (stream.file) {
    const id = crypto.createHash("sha256").update(stream.file).digest("hex").slice(0, 24);
    if (_files.size > 500) _files.clear();
    _files.set(id, stream.file);
    src = `/file?id=${id}&t=${_token}`;
  } else {
    _allowedOrigins.set(new URL(stream.url).origin, stream.headers || {});
    src = proxied(stream.url);
  }
  _current = { src, hls: !!stream.hls, startTime };
  return `http://127.0.0.1:${server.address().port}/player?t=${_token}&v=${Date.now()}`;
}

// ── IPC registration ─────────────────────────────────────────────────────────

const errMsg = (e) =>
  e?.name === "TimeoutError" || e?.name === "AbortError"
    ? "Server did not respond (timeout)"
    : e?.cause?.code === "ECONNREFUSED"
      ? "Connection refused - is the server running and the URL correct?"
      : e?.message || String(e);

function register() {
  ipcMain.handle("media-server-resolve", async (_, args = {}) => {
    try {
      const server = validateServer(args.server);
      const q = validateQuery(args);
      if (!q.tmdbId) return { ok: false, error: "Missing TMDB id" };
      if (q.type === "tv" && (q.season == null || q.episode == null))
        return { ok: false, error: "Missing season/episode" };
      const token = tokenFor(server);
      if (server.type !== "local" && !token)
        return { ok: false, error: "No access token configured for this server" };

      const stream =
        server.type === "plex"
          ? await plexResolve(server, token, q)
          : server.type === "local"
            ? await localResolve(server, q)
            : await embyResolve(server, token, q);
      if (!stream) {
        return notFound(
          q.type === "movie"
            ? `"${q.title}" is not in this library`
            : `S${q.season}E${q.episode} of "${q.title}" is not in this library`,
        );
      }
      return { ok: true, playerUrl: await startPlayback(stream, q.startTime) };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  });

  ipcMain.handle("media-server-test", async (_, args = {}) => {
    try {
      const server = validateServer(args.server);
      const token = tokenFor(server);
      if (server.type === "local") {
        const missing = server.paths.filter((p) => !fs.existsSync(p));
        if (missing.length) return { ok: false, error: `Folder not found: ${missing[0]}` };
        const files = await getIndex(server, "", { force: true });
        return { ok: true, info: `${files.length} video files` };
      }
      if (!token) return { ok: false, error: "No access token configured" };
      _embyUser.delete(server.id);
      const info =
        server.type === "plex" ? await plexTest(server, token) : await embyTest(server, token);
      const index = await getIndex(server, token, { force: true });
      return { ok: true, info: `${info} · ${index.length} titles` };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  });

  ipcMain.handle("media-server-recent", async (_, args = {}) => {
    try {
      const server = validateServer(args.server);
      const limit = Math.min(Math.max(asInt(args.limit) || 20, 1), 50);
      const token = tokenFor(server);
      const items =
        server.type === "plex"
          ? await plexRecent(server, token, limit)
          : server.type === "local"
            ? await localRecent(server, limit)
            : await embyRecent(server, token, limit);
      return { ok: true, items: items.slice(0, limit) };
    } catch (e) {
      return { ok: false, error: errMsg(e), items: [] };
    }
  });

  ipcMain.handle("media-server-rescan", async (_, args = {}) => {
    try {
      const server = validateServer(args.server);
      await getIndex(server, tokenFor(server), { force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    }
  });
}

module.exports = { register };
