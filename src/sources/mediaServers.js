// ── Media servers as player sources ──────────────────────────────────────────
// User-configured Jellyfin / Emby / Plex servers and local (NAS) folders.
// Non-secret config lives in localStorage ("mediaServers"); access tokens are
// kept in the OS-encrypted secure store under "mediaServerToken_<id>" and are
// only ever read by the main process.

import { storage, secureStorage } from "../utils/storage";
import { registerSourceProvider, invalidateSources } from "./registry";

export const MEDIA_SERVER_TYPES = [
  { id: "jellyfin", label: "Jellyfin", needsUrl: true, needsToken: true },
  { id: "emby", label: "Emby", needsUrl: true, needsToken: true },
  { id: "plex", label: "Plex", needsUrl: true, needsToken: true },
  { id: "local", label: "Local / NAS folder", needsPaths: true },
];

export const PLAYBACK_MODES = ["auto", "direct", "transcode"];

const KEY = "mediaServers";
export const mediaServerTokenKey = (id) => `mediaServerToken_${id}`;
export const mediaSourceId = (serverId) => `ms_${serverId}`;

export function loadMediaServers() {
  const v = storage.get(KEY);
  return Array.isArray(v) ? v : [];
}

function persist(list) {
  storage.set(KEY, list);
  invalidateSources();
}

export function getMediaServer(id) {
  return loadMediaServers().find((s) => s.id === id) || null;
}

function sanitize(cfg) {
  return {
    id: cfg.id,
    type: MEDIA_SERVER_TYPES.some((t) => t.id === cfg.type)
      ? cfg.type
      : "jellyfin",
    name: String(cfg.name || "").trim().slice(0, 60) || "Media Server",
    url: String(cfg.url || "").trim().replace(/\/+$/, ""),
    userId: String(cfg.userId || "").trim(),
    playback: PLAYBACK_MODES.includes(cfg.playback) ? cfg.playback : "auto",
    paths: Array.isArray(cfg.paths)
      ? cfg.paths.map((p) => String(p).trim()).filter(Boolean)
      : [],
  };
}

/** Create or update a server. `token` undefined = keep the stored token. */
export async function saveMediaServer(cfg, token) {
  const clean = sanitize({
    ...cfg,
    id: cfg.id || crypto.randomUUID().slice(0, 8),
  });
  const list = loadMediaServers();
  const idx = list.findIndex((s) => s.id === clean.id);
  if (idx >= 0) list[idx] = clean;
  else list.push(clean);
  if (token !== undefined) {
    await secureStorage.set(mediaServerTokenKey(clean.id), token || "");
  }
  persist(list);
  return clean;
}

export async function removeMediaServer(id) {
  persist(loadMediaServers().filter((s) => s.id !== id));
  await secureStorage.set(mediaServerTokenKey(id), "");
}

export async function hasMediaServerToken(id) {
  return !!(await secureStorage.get(mediaServerTokenKey(id)));
}

// Titles in every language TMDB knows, so "寄生虫" still finds "Parasite (2019).mkv"
async function alternativeTitles(ctx) {
  if (!ctx.apiKey || !ctx.tmdbId) return [];
  try {
    // dynamic import: utils/api imports this module (registry wiring)
    const { tmdbFetch } = await import("../utils/api");
    const type = ctx.type === "movie" ? "movie" : "tv";
    const data = await tmdbFetch(`/${type}/${ctx.tmdbId}/translations`, ctx.apiKey);
    const titles = (data?.translations || [])
      .map((tr) => tr?.data?.title || tr?.data?.name)
      .filter(Boolean);
    return [...new Set(titles)].slice(0, 40);
  } catch {
    return [];
  }
}

const typeLabel = (type) =>
  MEDIA_SERVER_TYPES.find((t) => t.id === type)?.label ?? type;

registerSourceProvider({
  id: "mediaServers",
  getSources: () =>
    loadMediaServers().map((cfg) => ({
      id: mediaSourceId(cfg.id),
      label: cfg.name,
      tag: null,
      note: typeLabel(cfg.type),
      async: true,
      supportsProgress: true,
      animeCapable: true,
      loader: "generic",
      failover: false,
      dubToggle: false,
      mediaServerId: cfg.id,
      resolve: async ({ apiKey, ...ctx }) => {
        if (!window.electron?.mediaServerResolve) {
          return { ok: false, error: "Media servers require the desktop app" };
        }
        const altTitles = await alternativeTitles({ ...ctx, apiKey });
        return window.electron.mediaServerResolve({ server: cfg, ...ctx, altTitles });
      },
    })),
});
