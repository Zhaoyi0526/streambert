// ── Media library helpers (pure, no Electron) ────────────────────────────────
// Filename parsing + TMDB/title matching shared by the media-server resolvers.

const path = require("path");

const VIDEO_EXTS = new Set([
  ".mp4",
  ".m4v",
  ".mkv",
  ".webm",
  ".mov",
  ".avi",
  ".ts",
  ".m2ts",
  ".wmv",
  ".flv",
]);

const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/mp4",
  ".webm": "video/webm",
  // Chromium's demuxer handles Matroska (WebM is a subset); H.264/AAC MKVs play
  ".mkv": "video/webm",
};

const BROWSER_CONTAINERS = new Set(["mp4", "m4v", "mov", "webm"]);
const BROWSER_VIDEO = new Set(["h264", "avc", "avc1", "vp8", "vp9", "av1"]);
const BROWSER_AUDIO = new Set(["aac", "mp3", "opus", "vorbis", "flac"]);

/** Whether Chromium can play the file without the server transcoding it. */
function canDirectPlay({ container, videoCodec, audioCodec }) {
  const containers = String(container || "")
    .toLowerCase()
    .split(",")
    .map((c) => c.trim());
  if (!containers.some((c) => BROWSER_CONTAINERS.has(c))) return false;
  if (videoCodec && !BROWSER_VIDEO.has(String(videoCodec).toLowerCase()))
    return false;
  if (audioCodec && !BROWSER_AUDIO.has(String(audioCodec).toLowerCase()))
    return false;
  return true;
}

/** Lowercase, accent-free, letters/digits only (keeps CJK etc.). */
function normalizeTitle(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const TMDB_TAG_RE = /[[{(]\s*tmdb(?:id)?\s*[-=:]\s*(\d+)\s*[\]})]/i;
const EPISODE_RE = /(?:^|[^a-z0-9])s(\d{1,2})[ ._-]?e(\d{1,3})(?:[ ._-]?e(\d{1,3}))?/i;
const EPISODE_X_RE = /(?:^|[^0-9])(\d{1,2})x(\d{2,3})(?:[^0-9]|$)/i;
const YEAR_RE = /(?:^|[ ._([\-])((?:19|20)\d{2})(?=$|[ ._)\]\-])/;
const SEASON_DIR_RE = /^(season|staffel|saison|temporada|stagione|s)[ ._-]*\d{1,2}$|^specials?$|^第.+季$/i;
const JUNK_RE =
  /\b(2160p|1080p|720p|480p|4k|uhd|hdr|dv|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|hdtv|dvdrip|x264|x265|h264|h265|hevc|aac|ac3|dts|remux|proper|repack|10bit)\b.*$/i;

function cleanTitle(raw) {
  return String(raw || "")
    .replace(TMDB_TAG_RE, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[._]+/g, " ")
    .replace(JUNK_RE, " ")
    .replace(/[\s\-–(]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parse a video file path (relative to a library root) into
 * { kind: "movie"|"episode", title, year, season, episode, episodeEnd, tmdbId }.
 */
function parseMediaPath(relPath) {
  const parts = relPath.split(/[\\/]+/).filter(Boolean);
  const file = parts[parts.length - 1] || "";
  const base = file.replace(/\.[^.]+$/, "");
  const dirs = parts.slice(0, -1);

  let tmdbId = null;
  for (const seg of [base, ...dirs.slice().reverse()]) {
    const m = seg.match(TMDB_TAG_RE);
    if (m) {
      tmdbId = Number(m[1]);
      break;
    }
  }

  // Nearest directory that is not a "Season 1" style folder = show/movie dir
  const titleDir = dirs
    .slice()
    .reverse()
    .find((d) => !SEASON_DIR_RE.test(d.trim()));

  const ep = base.match(EPISODE_RE) || base.match(EPISODE_X_RE);
  if (ep) {
    const season = Number(ep[1]);
    const episode = Number(ep[2]);
    const episodeEnd = ep[3] ? Number(ep[3]) : null;
    let title = cleanTitle(base.slice(0, ep.index));
    let year = null;
    const ym = title.match(YEAR_RE);
    if (ym) {
      year = Number(ym[1]);
      title = cleanTitle(title.slice(0, ym.index));
    }
    if (!title && titleDir) {
      const dm = titleDir.match(YEAR_RE);
      if (dm) year = year || Number(dm[1]);
      title = cleanTitle(dm ? titleDir.slice(0, dm.index) : titleDir);
    }
    return {
      kind: "episode",
      title,
      year,
      season,
      episode,
      episodeEnd: episodeEnd && episodeEnd > episode ? episodeEnd : null,
      tmdbId,
    };
  }

  let source = base;
  let ym = base.match(YEAR_RE);
  // File name without a year/tag ("movie.mkv") inside a "Title (Year)" or
  // "[tmdbid-…]" folder -> the folder carries the real title
  if (
    !ym &&
    titleDir &&
    (YEAR_RE.test(titleDir) || TMDB_TAG_RE.test(titleDir) || cleanTitle(base).length < 3)
  ) {
    source = titleDir;
    ym = titleDir.match(YEAR_RE);
  }
  return {
    kind: "movie",
    title: cleanTitle(ym ? source.slice(0, ym.index) : source),
    year: ym ? Number(ym[1]) : null,
    season: null,
    episode: null,
    episodeEnd: null,
    tmdbId,
  };
}

function titlesMatch(candidate, wanted) {
  const c = normalizeTitle(candidate);
  if (!c) return false;
  return wanted.some((w) => w && normalizeTitle(w) === c);
}

function yearOk(a, b) {
  if (!a || !b) return true;
  return Math.abs(Number(a) - Number(b)) <= 1;
}

/**
 * Pick the best entry for a TMDB title out of a list of
 * { tmdbId, imdbId, title, originalTitle, year, ... } entries.
 */
function matchEntry(
  entries,
  { tmdbId, imdbId, title, originalTitle, altTitles = [], year },
) {
  const id = Number(tmdbId);
  const byId = entries.find((e) => e.tmdbId && Number(e.tmdbId) === id);
  if (byId) return byId;
  if (imdbId) {
    const byImdb = entries.find((e) => e.imdbId && e.imdbId === imdbId);
    if (byImdb) return byImdb;
  }
  const wanted = [title, originalTitle, ...altTitles].filter(Boolean);
  const candidates = entries.filter(
    (e) =>
      !e.tmdbId &&
      (titlesMatch(e.title, wanted) || titlesMatch(e.originalTitle, wanted)),
  );
  return (
    candidates.find((e) => e.year && year && Number(e.year) === Number(year)) ||
    candidates.find((e) => yearOk(e.year, year)) ||
    null
  );
}

function episodeMatches(ep, season, episode) {
  if (Number(ep.season) !== Number(season)) return false;
  const e = Number(episode);
  if (Number(ep.episode) === e) return true;
  return !!(ep.episodeEnd && ep.episode <= e && e <= ep.episodeEnd);
}

function isVideoFile(name) {
  return VIDEO_EXTS.has(path.extname(name).toLowerCase());
}

function mimeFor(file) {
  return MIME_BY_EXT[path.extname(file).toLowerCase()] || "video/mp4";
}

module.exports = {
  canDirectPlay,
  normalizeTitle,
  parseMediaPath,
  matchEntry,
  episodeMatches,
  isVideoFile,
  mimeFor,
};
