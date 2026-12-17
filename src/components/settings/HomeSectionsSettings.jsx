import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Toggle from "../Toggle";
import { loadHomeViewMode, saveHomeViewMode } from "../../utils/homeLayout";
import {
  loadHomeSections,
  saveHomeSections,
  getSectionType,
  newSection,
  SECTION_PRESETS,
} from "../../home/sections";
import { loadMediaServers } from "../../sources/mediaServers";

const hint = { fontSize: 13, color: "var(--text3)", lineHeight: 1.6 };
const label = {
  fontSize: 13,
  fontWeight: 600,
  color: "var(--text2)",
  marginBottom: 8,
  textTransform: "uppercase",
  letterSpacing: "0.05em",
};
const smallBtn = { padding: "4px 10px", fontSize: 12 };

const LANGS = ["", "en", "zh", "ko", "ja", "es", "fr", "de", "it", "hi", "th", "pt", "ru", "tr"];
const SORTS = ["popularity.desc", "vote_average.desc", "primary_release_date.desc", "first_air_date.desc", "revenue.desc"];
// Common TMDB genre ids (movie + tv)
const GENRES = {
  movie: { 28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime", 99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History", 27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance", 878: "Science Fiction", 53: "Thriller", 10752: "War", 37: "Western" },
  tv: { 10759: "Action & Adventure", 16: "Animation", 35: "Comedy", 80: "Crime", 99: "Documentary", 18: "Drama", 10751: "Family", 10762: "Kids", 9648: "Mystery", 10763: "News", 10764: "Reality", 10765: "Sci-Fi & Fantasy", 10766: "Soap", 10767: "Talk", 10768: "War & Politics", 37: "Western" },
};

function AddSectionPanel({ onAdd }) {
  const { t } = useTranslation();
  const servers = loadMediaServers();
  const [kind, setKind] = useState("preset");
  const [title, setTitle] = useState("");
  const [d, setD] = useState({ mediaType: "tv", with_genres: "", with_original_language: "", with_origin_country: "", sort_by: "popularity.desc" });
  const [listId, setListId] = useState("");
  const [serverId, setServerId] = useState(servers[0]?.id || "");

  const select = (value, onChange, options) => (
    <select
      className="apikey-input"
      style={{ maxWidth: 260, marginBottom: 0 }}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );

  const kinds = [
    ["preset", t("settings.homeSections.kindPreset")],
    ["tmdbDiscover", t("home.sectionTypes.tmdbDiscover")],
    ["tmdbList", t("home.sectionTypes.tmdbList")],
    ["mediaServerRecent", t("home.sectionTypes.mediaServerRecent")],
  ];

  return (
    <div
      style={{
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        padding: 14,
        display: "flex",
        flexDirection: "column",
        gap: 12,
        maxWidth: 520,
      }}
    >
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {kinds.map(([k, l]) => (
          <button
            key={k}
            className={kind === k ? "btn btn-primary" : "btn btn-ghost"}
            style={smallBtn}
            onClick={() => setKind(k)}
          >
            {l}
          </button>
        ))}
      </div>

      {kind === "preset" && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {SECTION_PRESETS.map((p) => (
            <button
              key={p.key}
              className="btn btn-ghost"
              style={smallBtn}
              onClick={() => onAdd({ ...newSection(p.type, p.params), presetKey: p.key })}
            >
              + {t(`home.presets.${p.key}`)}
            </button>
          ))}
        </div>
      )}

      {kind !== "preset" && (
        <input
          className="apikey-input"
          style={{ maxWidth: 340, marginBottom: 0 }}
          placeholder={t("settings.homeSections.titlePlaceholder")}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}

      {kind === "tmdbDiscover" && (
        <>
          {select(d.mediaType, (v) => setD({ ...d, mediaType: v, with_genres: "" }), [
            ["tv", t("settings.homeSections.tv")],
            ["movie", t("settings.homeSections.movie")],
          ])}
          {select(d.with_genres, (v) => setD({ ...d, with_genres: v }), [
            ["", t("settings.homeSections.anyGenre")],
            ...Object.entries(GENRES[d.mediaType]),
          ])}
          {select(d.with_original_language, (v) => setD({ ...d, with_original_language: v }), LANGS.map((l) => [l, l ? l : t("settings.homeSections.anyLanguage")]))}
          <input
            className="apikey-input"
            style={{ maxWidth: 260, marginBottom: 0 }}
            placeholder={t("settings.homeSections.countryPlaceholder")}
            value={d.with_origin_country}
            onChange={(e) => setD({ ...d, with_origin_country: e.target.value.toUpperCase().slice(0, 2) })}
          />
          {select(d.sort_by, (v) => setD({ ...d, sort_by: v }), SORTS.map((s) => [s, s]))}
        </>
      )}

      {kind === "tmdbList" && (
        <input
          className="apikey-input"
          style={{ maxWidth: 260, marginBottom: 0 }}
          placeholder={t("settings.homeSections.listIdPlaceholder")}
          value={listId}
          onChange={(e) => setListId(e.target.value.replace(/\D/g, ""))}
        />
      )}

      {kind === "mediaServerRecent" &&
        (servers.length === 0 ? (
          <div style={hint}>{t("settings.homeSections.noServers")}</div>
        ) : (
          select(serverId, setServerId, servers.map((s) => [s.id, s.name]))
        ))}

      {kind !== "preset" && (
        <div>
          <button
            className="btn btn-primary"
            style={smallBtn}
            disabled={
              (kind === "tmdbList" && !listId) ||
              (kind === "mediaServerRecent" && !serverId)
            }
            onClick={() => {
              if (kind === "tmdbDiscover") onAdd(newSection(kind, { ...d }, title.trim()));
              if (kind === "tmdbList") onAdd(newSection(kind, { listId }, title.trim()));
              if (kind === "mediaServerRecent") {
                const name = servers.find((s) => s.id === serverId)?.name || "";
                onAdd(
                  newSection(
                    kind,
                    { serverId },
                    title.trim() || t("settings.homeSections.recentOn", { name }),
                  ),
                );
              }
              setTitle("");
            }}
          >
            {t("settings.homeSections.add")}
          </button>
        </div>
      )}
    </div>
  );
}

export default function HomeSectionsSettings() {
  const { t } = useTranslation();
  const [sections, setSections] = useState(() => loadHomeSections());
  const [viewMode, setViewMode] = useState(() => loadHomeViewMode());
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(null); // section id
  const [saved, setSaved] = useState(false);
  const dragItem = useRef(null);
  const dragOver = useRef(null);

  const update = (id, patch) =>
    setSections((list) => list.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  const nameOf = (sec) => {
    if (sec.title) return sec.title;
    if (sec.presetKey) return t(`home.presets.${sec.presetKey}`);
    const type = getSectionType(sec.type);
    return type?.labelKey ? t(type.labelKey) : sec.id;
  };

  const handleDragEnd = () => {
    if (dragItem.current == null || dragOver.current == null) return;
    const next = [...sections];
    const [moved] = next.splice(dragItem.current, 1);
    next.splice(dragOver.current, 0, moved);
    dragItem.current = dragOver.current = null;
    setSections(next);
  };

  const handleSave = () => {
    saveHomeSections(sections);
    saveHomeViewMode(viewMode);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div style={{ marginBottom: 40 }}>
      <div className="settings-section-title">{t("settings.homeLayout.title")}</div>
      <div style={{ ...hint, marginBottom: 16 }}>{t("settings.homeSections.description")}</div>

      <div style={{ marginBottom: 20 }}>
        <div style={label}>{t("settings.homeLayout.rowStyle")}</div>
        <div style={{ display: "flex", gap: 10 }}>
          {[
            { value: "carousel", label: t("settings.homeLayout.carousel"), desc: t("settings.homeLayout.carouselDesc") },
            { value: "list", label: t("settings.homeLayout.grid"), desc: t("settings.homeLayout.gridDesc") },
          ].map(({ value, label: l, desc }) => (
            <button
              key={value}
              onClick={() => setViewMode(value)}
              style={{
                flex: 1,
                maxWidth: 220,
                padding: "10px 14px",
                borderRadius: 8,
                border: `2px solid ${viewMode === value ? "var(--red)" : "var(--border)"}`,
                background:
                  viewMode === value
                    ? "color-mix(in srgb, var(--red) 12%, var(--surface))"
                    : "var(--surface)",
                color: viewMode === value ? "var(--text)" : "var(--text2)",
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <div style={{ fontWeight: 600, fontSize: 14 }}>{l}</div>
              <div style={{ fontSize: 12, color: "var(--text3)", marginTop: 2 }}>{desc}</div>
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 520 }}>
        {sections.map((sec, idx) => {
          const type = getSectionType(sec.type);
          const visible = sec.visible !== false;
          return (
            <div
              key={sec.id}
              draggable
              onDragStart={() => (dragItem.current = idx)}
              onDragEnter={() => (dragOver.current = idx)}
              onDragEnd={handleDragEnd}
              onDragOver={(e) => e.preventDefault()}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "10px 14px",
                cursor: "grab",
                opacity: visible ? 1 : 0.45,
                userSelect: "none",
              }}
            >
              <span style={{ color: "var(--text3)", fontSize: 16 }}>⠿</span>
              {renaming === sec.id ? (
                <input
                  className="apikey-input"
                  style={{ flex: 1, marginBottom: 0, padding: "4px 8px" }}
                  autoFocus
                  defaultValue={nameOf(sec)}
                  onBlur={(e) => {
                    update(sec.id, { title: e.target.value.trim() });
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
              <span style={{ flex: 1, fontSize: 14, fontWeight: 500 }}>
                {nameOf(sec)}
                {!type?.builtin && (
                  <span style={{ marginLeft: 8, fontSize: 11, color: "var(--text3)" }}>
                    {t(type.labelKey)}
                  </span>
                )}
              </span>
              )}
              {!type?.builtin && (
                <>
                  <button
                    className="btn btn-ghost"
                    style={smallBtn}
                    title={t("settings.homeSections.rename")}
                    onClick={() => setRenaming(sec.id)}
                  >
                    ✎
                  </button>
                  <button
                    className="btn btn-ghost"
                    style={smallBtn}
                    title={t("settings.homeSections.remove")}
                    onClick={() => setSections((l) => l.filter((s) => s.id !== sec.id))}
                  >
                    ✕
                  </button>
                </>
              )}
              <Toggle
                value={visible}
                onChange={() => update(sec.id, { visible: !visible })}
                title={visible ? t("settings.homeLayout.hideRow") : t("settings.homeLayout.showRow")}
              />
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 12 }}>
        {adding ? (
          <AddSectionPanel
            onAdd={(sec) => {
              setSections((l) => [...l, sec]);
              setAdding(false);
            }}
          />
        ) : (
          <button className="btn btn-ghost" onClick={() => setAdding(true)}>
            + {t("settings.homeSections.addSection")}
          </button>
        )}
      </div>

      <div style={{ marginTop: 16, display: "flex", alignItems: "center", gap: 12 }}>
        <button className="btn btn-primary" onClick={handleSave}>
          {t("settings.homeLayout.save")}
        </button>
        {saved && (
          <span style={{ fontSize: 13, color: "#48c774" }}>
            {t("settings.common.savedCheck")}
          </span>
        )}
      </div>
    </div>
  );
}
