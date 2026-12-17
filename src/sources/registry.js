// ── Pluggable player-source registry ──────────────────────────────────────────
//
// Every playable source comes from a *provider*. A provider is any object with
//   { id: string, getSources(): Source[] }
// and is added with registerSourceProvider(). Built-in embed sources, HiAnime
// and user-configured media servers (Jellyfin / Emby / Plex / local folders)
// are all just providers, so new kinds of sources plug in without touching the
// Movie / TV pages.
//
// Source contract (all fields except id/label optional):
//   id, label, tag, note
//   Embed sources (rendered as a URL in the player webview):
//     movieUrl(id), tvUrl(id, season, ep), animeUrl(anilistId, ep, "sub"|"dub"),
//     params, colorParam, colorWithHash, langParam, idType ("tmdb"|"imdb"|"kinopoisk"),
//     movieOnly, cleanUserAgent, progressViaFrames, skipResetGuard,
//     supportsAnime, supportsProgress
//   Resolver sources (async: true):
//     resolve(ctx) -> Promise<{ ok, playerUrl?, downloadUrl?, notFound?, error? }>
//       ctx = { type, tmdbId, title, originalTitle, year, season, episode,
//               displaySeason, displayEpisode, dubMode, startTime, isAnime }
//     failover:    on notFound, fall back to the next embed source automatically
//     dubToggle:   show the sub/dub toggle for this source
//     loader:      "hianime" shows the HiAnime step loader, otherwise a spinner
//     animeCapable: may be used for anime titles

import { storage } from "../utils/storage";

const _providers = [];
let _cache = null;
const _listeners = new Set();

const DISABLED_KEY = "disabledSources";

export function registerSourceProvider(provider) {
  if (!provider?.id || typeof provider.getSources !== "function") {
    throw new Error("Invalid source provider");
  }
  const idx = _providers.findIndex((p) => p.id === provider.id);
  if (idx >= 0) _providers[idx] = provider;
  else _providers.push(provider);
  invalidateSources();
}

/** Call after anything a provider's getSources() depends on has changed. */
export function invalidateSources() {
  _cache = null;
  for (const fn of _listeners) {
    try {
      fn();
    } catch {}
  }
}

export function onSourcesChanged(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

function allSources() {
  if (_cache) return _cache;
  const seen = new Set();
  const out = [];
  for (const p of _providers) {
    let list = [];
    try {
      list = p.getSources() || [];
    } catch (e) {
      console.warn(`[sources] provider ${p.id} failed`, e);
    }
    for (const s of list) {
      if (!s?.id || seen.has(s.id)) continue;
      seen.add(s.id);
      out.push({ ...s, provider: p.id });
    }
  }
  _cache = out;
  return out;
}

export function getDisabledSourceIds() {
  const v = storage.get(DISABLED_KEY);
  return Array.isArray(v) ? v : [];
}

export function setSourceEnabled(id, enabled) {
  const set = new Set(getDisabledSourceIds());
  if (enabled) set.delete(id);
  else set.add(id);
  storage.set(DISABLED_KEY, [...set]);
  invalidateSources();
}

export function isSourceEnabled(id) {
  return !getDisabledSourceIds().includes(id);
}

/** Sources shown in the player's source picker (enabled only). */
export function getPlayerSources({ includeDisabled = false } = {}) {
  const list = allSources();
  if (includeDisabled) return list;
  const disabled = new Set(getDisabledSourceIds());
  return list.filter((s) => !disabled.has(s.id));
}

/** Look up any registered source (including disabled ones). */
export function getSource(id) {
  return allSources().find((s) => s.id === id) || null;
}

/**
 * Pick a usable source id: `preferred` if it exists and is enabled, otherwise
 * `fallback`, otherwise the first enabled source.
 */
export function pickSourceId(preferred, fallback) {
  const enabled = getPlayerSources();
  if (preferred && enabled.some((s) => s.id === preferred)) return preferred;
  if (fallback && enabled.some((s) => s.id === fallback)) return fallback;
  return enabled[0]?.id ?? fallback ?? preferred ?? null;
}

/** Run a resolver source. Always resolves (never rejects). */
export async function resolveSource(id, ctx) {
  const src = getSource(id);
  if (!src?.resolve) {
    return { ok: false, error: `Source ${id} cannot be resolved` };
  }
  try {
    return (await src.resolve(ctx)) || { ok: false };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}
