import { useState, useEffect, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import MediaCard from "../components/MediaCard";
import TrendingCarousel from "../components/TrendingCarousel";
import { PlayIcon, StarIcon } from "../components/Icons";
import { imgUrl } from "../utils/api";
import { useRatings, getRatingForItem } from "../utils/useRatings";
import { isRestricted } from "../utils/ageRating";
import { loadHomeViewMode } from "../utils/homeLayout";
import { loadHomeSections, getSectionType } from "../home/sections";

export default function HomePage({
  trending,
  trendingTV,
  loading,
  onSelect,
  progress,
  inProgress,
  offline,
  onRetry,
  watched,
  onMarkWatched,
  onMarkUnwatched,
  history,
  apiKey,
}) {
  const { t } = useTranslation();
  const hero = trending[0];

  // Section config (order, visibility, custom sections) is read once on mount
  const [sections] = useState(() => loadHomeSections());
  const [sectionItems, setSectionItems] = useState({}); // section.id -> items

  const [viewMode] = useState(() => loadHomeViewMode());

  // All items for batch ratings fetch
  const allItems = useMemo(
    () => [...inProgress, ...Object.values(sectionItems).flat()],
    [inProgress, sectionItems],
  );

  const { ratingsMap, ageLimitSetting } = useRatings(allItems);

  const getRating = useCallback(
    (item) => getRatingForItem(item, ratingsMap),
    [ratingsMap],
  );
  const itemRestricted = useCallback(
    (item) =>
      isRestricted(getRatingForItem(item, ratingsMap).minAge, ageLimitSetting),
    [ratingsMap, ageLimitSetting],
  );

  // Enrich ratingsMap with restricted flag for carousels
  const enrichedRatingsMap = useMemo(() => {
    const out = {};
    for (const [k, v] of Object.entries(ratingsMap)) {
      out[k] = { ...v, restricted: isRestricted(v.minAge, ageLimitSetting) };
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratingsMap, ageLimitSetting]);

  // Load every visible section through its section type's loader
  useEffect(() => {
    if (!apiKey || offline) return;
    let cancelled = false;
    const ctx = { apiKey, history, trending, trendingTV };
    for (const sec of sections) {
      if (sec.visible === false) continue;
      const type = getSectionType(sec.type);
      if (!type?.load) continue;
      type
        .load(ctx, sec.params || {})
        .then((items) => {
          if (!cancelled)
            setSectionItems((prev) => ({ ...prev, [sec.id]: items || [] }));
        })
        .catch((e) => console.warn(`Home section ${sec.id} failed`, e));
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, offline, history?.length, trending, trendingTV, sections]);

  const sectionTitle = (sec) => {
    if (sec.title) return sec.title;
    if (sec.presetKey) return t(`home.presets.${sec.presetKey}`);
    const type = getSectionType(sec.type);
    return type?.labelKey ? t(type.labelKey) : sec.id;
  };

  return (
    <div className="fade-in">
      {/* ── Offline ── */}
      {offline && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "60vh",
            gap: 16,
            color: "var(--text2)",
          }}
        >
          <div style={{ fontSize: 48 }}>📡</div>
          <div style={{ fontSize: 20, fontWeight: 600, color: "var(--text)" }}>
            {t("home.offline.title")}
          </div>
          <div style={{ fontSize: 14, color: "var(--text3)" }}>
            {t("home.offline.text")}
          </div>
          <button
            className="btn btn-primary"
            style={{ marginTop: 8 }}
            onClick={onRetry}
          >
            {t("home.offline.retry")}
          </button>
        </div>
      )}

      {!offline && loading && (
        <div className="loader">
          <div className="spinner" />
        </div>
      )}

      {/* ── Hero (always first) ── */}
      {!loading && hero && (
        <div className="hero">
          <div
            className="hero-bg"
            style={{
              backgroundImage: `url(${imgUrl(hero.backdrop_path, "original")})`,
            }}
          />
          <div className="hero-gradient" />
          <div className="hero-content">
            <div className="hero-type">{t("home.heroType")}</div>
            <div className="hero-title">{hero.title || hero.name}</div>
            <div className="hero-meta">
              <span className="hero-rating">
                <StarIcon /> {hero.vote_average?.toFixed(1)}
              </span>
              <span>{hero.release_date?.slice(0, 4)}</span>
            </div>
            <div className="hero-overview">{hero.overview}</div>
            <div className="hero-actions">
              <button
                className="btn btn-primary"
                onClick={() => onSelect(hero)}
              >
                <PlayIcon /> {t("home.watchNow")}
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => onSelect(hero)}
              >
                {t("home.moreInfo")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Sections in user-configured order ── */}
      {sections.map((sec) => {
        if (sec.visible === false) return null;
        const id = sec.id;

        if (getSectionType(sec.type)?.special === "continue") {
          if (inProgress.length === 0) return null;
          return (
            <div key={id} className="section">
              <div className="section-title">{sectionTitle(sec)}</div>
              <div className="cards-grid">
                {inProgress.map((item) => {
                  const pk =
                    item.media_type === "movie"
                      ? `movie_${item.id}`
                      : `tv_${item.id}_s${item.season}e${item.episode}`;
                  const r = getRating(item);
                  const restr = itemRestricted(item);
                  return (
                    <MediaCard
                      key={`${item.media_type}_${item.id}`}
                      item={item}
                      onClick={() => onSelect(item)}
                      progress={progress[pk] || 0}
                      watched={watched}
                      onMarkWatched={onMarkWatched}
                      onMarkUnwatched={onMarkUnwatched}
                      ageRating={r.cert}
                      restricted={restr}
                    />
                  );
                })}
              </div>
            </div>
          );
        }

        let items = sectionItems[id] || [];
        // Personalised rows never suggest titles above the age limit
        if (sec.type === "recommended")
          items = items.filter((item) => !itemRestricted(item));
        if (items.length === 0) return null;
        const title = sectionTitle(sec);

        if (viewMode === "list") {
          return (
            <div key={id} className="section">
              <div className="section-title">{title}</div>
              <div className="cards-grid">
                {items.map((item) => {
                  const type = item.media_type === "tv" ? "tv" : "movie";
                  const rd = enrichedRatingsMap[`${type}_${item.id}`] || {};
                  return (
                    <MediaCard
                      key={`${item.media_type}_${item.id}`}
                      item={item}
                      onClick={() => onSelect(item)}
                      progress={0}
                      watched={watched}
                      onMarkWatched={onMarkWatched}
                      onMarkUnwatched={onMarkUnwatched}
                      ageRating={rd.cert}
                      restricted={rd.restricted}
                    />
                  );
                })}
              </div>
            </div>
          );
        }
        return (
          <TrendingCarousel
            key={id}
            items={items}
            title={title}
            onSelect={onSelect}
            ratingsMap={enrichedRatingsMap}
          />
        );
      })}
    </div>
  );
}
