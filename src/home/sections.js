// ── Home page sections: pluggable, user-configurable rows ────────────────────
//
// A *section type* knows how to load a list of TMDB items:
//   { id, labelKey, builtin?, special?, load(ctx, params) -> Promise<item[]> }
// ctx = { apiKey, history, trending, trendingTV }
// A *section* is one configured row on the home page:
//   { id, type, title?, visible, params? }
// Built-in sections use id === type. Custom sections (TMDB Discover, TMDB
// lists, "recently added" on a media server) can be added any number of times.
// New section types only need registerSectionType(); HomePage and the
// Settings editor pick them up automatically.

import { storage } from "../utils/storage";
import { tmdbFetch } from "../utils/api";
import { getMediaServer } from "../sources/mediaServers";

const KEY = "homeSections";
const _types = new Map();

export function registerSectionType(type) {
  _types.set(type.id, type);
}

export const getSectionType = (id) => _types.get(id) || null;
export const getSectionTypes = () => [..._types.values()];

const withType = (type) => (items) =>
  (items || []).map((i) => ({ ...i, media_type: i.media_type || type }));

function interleave(...arrays) {
  const out = [];
  const max = Math.max(0, ...arrays.map((a) => a.length));
  for (let i = 0; i < max; i++) for (const a of arrays) if (a[i]) out.push(a[i]);
  return out;
}

// Most recent unique history items within the last 30 days
function recentHistory(history, count = 5) {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const seen = new Set();
  const out = [];
  for (const h of [...(history || [])]
    .filter((x) => x.watchedAt && x.watchedAt > cutoff)
    .sort((a, b) => b.watchedAt - a.watchedAt)) {
    const k = `${h.media_type || "movie"}_${h.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(h);
    if (out.length >= count) break;
  }
  return out;
}

// ── Built-in section types ───────────────────────────────────────────────────

registerSectionType({
  id: "continue",
  labelKey: "home.rows.continue",
  builtin: true,
  special: "continue", // rendered by HomePage from in-progress data
});

registerSectionType({
  id: "recommended",
  labelKey: "home.rows.recommended",
  builtin: true,
  async load({ apiKey, history }) {
    const sources = recentHistory(history, 5);
    if (!sources.length) return [];
    const watched = new Set(
      (history || []).map((h) => `${h.media_type || "movie"}_${h.id}`),
    );
    const lists = await Promise.all(
      sources.map(async (src) => {
        const type = src.media_type === "tv" ? "tv" : "movie";
        try {
          const rec = await tmdbFetch(`/${type}/${src.id}/recommendations`, apiKey);
          if (rec.results?.length) return withType(type)(rec.results);
          const sim = await tmdbFetch(`/${type}/${src.id}/similar`, apiKey);
          return withType(type)(sim.results);
        } catch {
          return [];
        }
      }),
    );
    const seen = new Set();
    return interleave(...lists)
      .filter((i) => {
        const k = `${i.media_type}_${i.id}`;
        if (seen.has(k) || watched.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 20);
  },
});

registerSectionType({
  id: "trendingMovies",
  labelKey: "home.rows.trendingMovies",
  builtin: true,
  load: async ({ trending }) => withType("movie")((trending || []).slice(0, 10)),
});

registerSectionType({
  id: "trendingTV",
  labelKey: "home.rows.trendingTV",
  builtin: true,
  load: async ({ trendingTV }) => withType("tv")((trendingTV || []).slice(0, 10)),
});

registerSectionType({
  id: "topRated",
  labelKey: "home.rows.topRated",
  builtin: true,
  async load({ apiKey }) {
    const [m, tv] = await Promise.all([
      tmdbFetch("/movie/top_rated?page=1", apiKey),
      tmdbFetch("/tv/top_rated?page=1", apiKey),
    ]);
    return interleave(
      withType("movie")((m.results || []).slice(0, 8)),
      withType("tv")((tv.results || []).slice(0, 8)),
    );
  },
});

// ── Custom section types ─────────────────────────────────────────────────────

// Whitelisted TMDB /discover parameters a custom section may set
export const DISCOVER_PARAMS = [
  "with_genres",
  "without_genres",
  "with_original_language",
  "with_origin_country",
  "with_keywords",
  "sort_by",
  "vote_count.gte",
  "primary_release_date.gte",
  "first_air_date.gte",
  "watch_region",
  "with_watch_providers",
];

export function buildDiscoverPath(params = {}) {
  const type = params.mediaType === "tv" ? "tv" : "movie";
  const qs = new URLSearchParams();
  for (const k of DISCOVER_PARAMS) {
    const v = params[k];
    if (v !== undefined && v !== null && String(v).trim() !== "")
      qs.set(k, String(v).trim());
  }
  if (!qs.has("sort_by")) qs.set("sort_by", "popularity.desc");
  qs.set("page", "1");
  return `/discover/${type}?${qs}`;
}

registerSectionType({
  id: "tmdbDiscover",
  labelKey: "home.sectionTypes.tmdbDiscover",
  async load({ apiKey }, params = {}) {
    const type = params.mediaType === "tv" ? "tv" : "movie";
    const data = await tmdbFetch(buildDiscoverPath(params), apiKey);
    return withType(type)(data.results).slice(0, 20);
  },
});

registerSectionType({
  id: "tmdbList",
  labelKey: "home.sectionTypes.tmdbList",
  async load({ apiKey }, params = {}) {
    const id = String(params.listId || "").trim();
    if (!/^\d+$/.test(id)) return [];
    const data = await tmdbFetch(`/list/${id}`, apiKey);
    return (data.items || [])
      .filter((i) => i.media_type === "movie" || i.media_type === "tv")
      .slice(0, 30);
  },
});

registerSectionType({
  id: "mediaServerRecent",
  labelKey: "home.sectionTypes.mediaServerRecent",
  async load({ apiKey }, params = {}) {
    const server = getMediaServer(params.serverId);
    if (!server || !window.electron?.mediaServerRecent) return [];
    const res = await window.electron.mediaServerRecent({ server, limit: 20 });
    if (!res?.ok) return [];
    const items = await Promise.all(
      (res.items || []).map(async (it) => {
        const type = it.type === "tv" ? "tv" : "movie";
        try {
          if (it.tmdbId) {
            return { ...(await tmdbFetch(`/${type}/${it.tmdbId}`, apiKey)), media_type: type };
          }
          if (!it.title) return null;
          const yearParam = it.year
            ? `&${type === "tv" ? "first_air_date_year" : "year"}=${it.year}`
            : "";
          const found = await tmdbFetch(
            `/search/${type}?query=${encodeURIComponent(it.title)}${yearParam}`,
            apiKey,
          );
          const hit = found.results?.[0];
          return hit ? { ...hit, media_type: type } : null;
        } catch {
          return null;
        }
      }),
    );
    const seen = new Set();
    return items.filter((i) => {
      if (!i) return false;
      const k = `${i.media_type}_${i.id}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  },
});

// ── Ready-made custom sections ───────────────────────────────────────────────
// TMDB genre ids: 16 Animation, 99 Documentary, 10764 Reality, 10767 Talk
export const SECTION_PRESETS = [
  { key: "kdrama", type: "tmdbDiscover", params: { mediaType: "tv", with_original_language: "ko", without_genres: "16,10764,10767" } },
  { key: "cdrama", type: "tmdbDiscover", params: { mediaType: "tv", with_original_language: "zh", without_genres: "16,10764,10767" } },
  { key: "jdrama", type: "tmdbDiscover", params: { mediaType: "tv", with_original_language: "ja", without_genres: "16,10764,10767" } },
  { key: "anime", type: "tmdbDiscover", params: { mediaType: "tv", with_genres: "16", with_original_language: "ja" } },
  { key: "variety", type: "tmdbDiscover", params: { mediaType: "tv", with_genres: "10764" } },
  { key: "talk", type: "tmdbDiscover", params: { mediaType: "tv", with_genres: "10767" } },
  { key: "documentaries", type: "tmdbDiscover", params: { mediaType: "movie", with_genres: "99", "vote_count.gte": "50" } },
  { key: "chineseMovies", type: "tmdbDiscover", params: { mediaType: "movie", with_original_language: "zh", "vote_count.gte": "50" } },
];

// ── Persistence ──────────────────────────────────────────────────────────────

const BUILTIN_ORDER = ["continue", "recommended", "trendingMovies", "trendingTV", "topRated"];

function legacySections() {
  // Migrate the old fixed-row layout (homeRowOrder / homeRowVisible)
  const order = storage.get("homeRowOrder");
  const visible = storage.get("homeRowVisible") || {};
  const ids = Array.isArray(order)
    ? [
        ...order.filter((id) => BUILTIN_ORDER.includes(id)),
        ...BUILTIN_ORDER.filter((id) => !order.includes(id)),
      ]
    : BUILTIN_ORDER;
  return ids.map((id) => ({ id, type: id, visible: visible[id] !== false }));
}

export function loadHomeSections() {
  const saved = storage.get(KEY);
  const list = Array.isArray(saved) ? saved : legacySections();
  const out = list.filter((s) => s && s.id && _types.has(s.type));
  // Built-ins can be hidden but never lost
  for (const id of BUILTIN_ORDER) {
    if (!out.some((s) => s.id === id)) out.push({ id, type: id, visible: true });
  }
  return out;
}

export function saveHomeSections(sections) {
  storage.set(KEY, sections);
  // Keep the legacy keys in sync for older builds / backups
  const builtins = sections.filter((s) => getSectionType(s.type)?.builtin);
  storage.set("homeRowOrder", builtins.map((s) => s.id));
  storage.set(
    "homeRowVisible",
    Object.fromEntries(builtins.map((s) => [s.id, s.visible !== false])),
  );
}

export function newSection(type, params = {}, title = "") {
  return {
    id: `${type}_${Math.random().toString(36).slice(2, 9)}`,
    type,
    title,
    visible: true,
    params,
  };
}
