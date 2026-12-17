// HiAnime resolver: main-process scraping + local hls.js player page.
// Plugged into the built-in "hianime" entry of PLAYER_SOURCES (utils/api.js).

import i18n from "../i18n";

export async function resolveHiAnimeSource(ctx) {
  const res = await window.electron.resolveHiAnime({
    title: ctx.title,
    seasonNumber: ctx.type === "movie" ? 1 : ctx.displaySeason,
    episodeNumber: ctx.type === "movie" ? 1 : ctx.displayEpisode,
    ...(ctx.type === "movie" ? { isMovie: true } : {}),
    translationType: ctx.dubMode,
  });
  if (!res?.ok || !res.url) {
    return { ok: false, notFound: true, error: res?.error || null };
  }
  if (res.isDirectMp4 === undefined) {
    return { ok: true, playerUrl: res.url };
  }
  try {
    const r = await window.electron.setPlayerVideo({
      url: res.url,
      referer: res.referer || "https://hianime.at/",
      subtitle: res.subtitle || null,
      startTime: ctx.startTime || 0,
    });
    return { ok: true, playerUrl: r.playerUrl, downloadUrl: res.url };
  } catch {
    return {
      ok: false,
      error:
        ctx.type === "movie"
          ? i18n.t("movie.localPlayerFailed")
          : i18n.t("tv.errors.localPlayerFailed"),
    };
  }
}
