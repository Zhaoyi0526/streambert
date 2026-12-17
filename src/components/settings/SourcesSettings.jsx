import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Toggle from "../Toggle";
import {
  MEDIA_SERVER_TYPES,
  PLAYBACK_MODES,
  loadMediaServers,
  saveMediaServer,
  removeMediaServer,
  hasMediaServerToken,
} from "../../sources/mediaServers";
import {
  getPlayerSources,
  getDisabledSourceIds,
  setSourceEnabled,
  onSourcesChanged,
} from "../../sources/registry";

const hint = { fontSize: 13, color: "var(--text3)", lineHeight: 1.6 };
const label = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--text2)",
  textTransform: "uppercase",
  letterSpacing: "0.05em",
  marginBottom: 6,
};
const card = {
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  padding: "12px 14px",
};

function Segmented({ value, options, onChange }) {
  return (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          style={{
            padding: "7px 12px",
            borderRadius: 8,
            fontSize: 13,
            cursor: "pointer",
            border: `1px solid ${value === o.value ? "var(--red)" : "var(--border)"}`,
            background:
              value === o.value
                ? "color-mix(in srgb, var(--red) 12%, var(--surface))"
                : "var(--surface)",
            color: value === o.value ? "var(--text)" : "var(--text2)",
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function useSourcesVersion() {
  const [v, setV] = useState(0);
  useEffect(() => onSourcesChanged(() => setV((x) => x + 1)), []);
  return v;
}

// ── Player sources: enable / disable ─────────────────────────────────────────
export function PlayerSourcesSection() {
  const { t } = useTranslation();
  useSourcesVersion();
  const all = getPlayerSources({ includeDisabled: true });
  const disabled = new Set(getDisabledSourceIds());
  const enabledCount = all.filter((s) => !disabled.has(s.id)).length;

  return (
    <div style={{ marginBottom: 40 }}>
      <div className="settings-section-title">{t("settings.sources.title")}</div>
      <div style={{ ...hint, marginBottom: 16 }}>
        {t("settings.sources.description")}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 520 }}>
        {all.map((src) => {
          const on = !disabled.has(src.id);
          return (
            <div
              key={src.id}
              style={{
                ...card,
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "10px 14px",
                opacity: on ? 1 : 0.5,
              }}
            >
              <span style={{ flex: 1, fontSize: 14, fontWeight: 500 }}>
                {src.label}
                {src.note && (
                  <span style={{ marginLeft: 8, fontSize: 12, color: "var(--text3)" }}>
                    {src.note}
                  </span>
                )}
                {src.tag && (
                  <span style={{ marginLeft: 8, fontSize: 11, color: "var(--red)" }}>
                    {src.tag}
                  </span>
                )}
              </span>
              <span style={{ fontSize: 11, color: "var(--text3)" }}>
                {src.provider === "mediaServers"
                  ? t("settings.sources.kindLibrary")
                  : t("settings.sources.kindBuiltin")}
              </span>
              <Toggle
                value={on}
                onChange={(v) => {
                  // Keep at least one source enabled
                  if (!v && enabledCount <= 1) return;
                  setSourceEnabled(src.id, v);
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Media servers ────────────────────────────────────────────────────────────
const EMPTY = {
  id: null,
  type: "jellyfin",
  name: "",
  url: "",
  userId: "",
  playback: "auto",
  paths: [],
};

function ServerForm({ initial, onDone, onCancel }) {
  const { t } = useTranslation();
  const [cfg, setCfg] = useState(initial);
  const [token, setToken] = useState("");
  const [hasToken, setHasToken] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [pathInput, setPathInput] = useState("");
  const [error, setError] = useState(null);
  const typeInfo = MEDIA_SERVER_TYPES.find((x) => x.id === cfg.type);

  useEffect(() => {
    if (initial.id) hasMediaServerToken(initial.id).then(setHasToken);
  }, [initial.id]);

  const set = (patch) => setCfg((c) => ({ ...c, ...patch }));

  const addPath = (p) => {
    const v = String(p || "").trim();
    if (v && !cfg.paths.includes(v)) set({ paths: [...cfg.paths, v] });
    setPathInput("");
  };

  const browse = async () => {
    const res = await window.electron?.pickFolder?.();
    const p = typeof res === "string" ? res : res?.path || res?.filePaths?.[0];
    if (p) addPath(p);
  };

  const submit = async () => {
    setError(null);
    if (typeInfo.needsUrl && !/^https?:\/\/.+/i.test(cfg.url.trim())) {
      return setError(t("settings.mediaServers.errUrl"));
    }
    if (typeInfo.needsToken && !token.trim() && !hasToken) {
      return setError(t("settings.mediaServers.errToken"));
    }
    if (typeInfo.needsPaths && cfg.paths.length === 0) {
      return setError(t("settings.mediaServers.errPaths"));
    }
    const saved = await saveMediaServer(
      { ...cfg, name: cfg.name || typeInfo.label },
      token.trim() ? token.trim() : undefined,
    );
    onDone(saved);
  };

  return (
    <div style={{ ...card, display: "flex", flexDirection: "column", gap: 14, maxWidth: 560 }}>
      <div>
        <div style={label}>{t("settings.mediaServers.type")}</div>
        <Segmented
          value={cfg.type}
          options={MEDIA_SERVER_TYPES.map((x) => ({
            value: x.id,
            label: x.id === "local" ? t("settings.mediaServers.localLabel") : x.label,
          }))}
          onChange={(type) => set({ type })}
        />
        <div style={{ ...hint, marginTop: 8 }}>
          {t(`settings.mediaServers.help.${cfg.type}`)}
        </div>
      </div>

      <div>
        <div style={label}>{t("settings.mediaServers.name")}</div>
        <input
          className="apikey-input"
          style={{ maxWidth: 340, marginBottom: 0 }}
          placeholder={typeInfo.label}
          value={cfg.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      </div>

      {typeInfo.needsUrl && (
        <div>
          <div style={label}>{t("settings.mediaServers.url")}</div>
          <input
            className="apikey-input"
            style={{ maxWidth: 420, marginBottom: 0 }}
            placeholder={cfg.type === "plex" ? "http://192.168.1.10:32400" : "http://192.168.1.10:8096"}
            value={cfg.url}
            onChange={(e) => set({ url: e.target.value })}
          />
        </div>
      )}

      {typeInfo.needsToken && (
        <div>
          <div style={label}>
            {cfg.type === "plex"
              ? t("settings.mediaServers.plexToken")
              : t("settings.mediaServers.apiKey")}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              className="apikey-input"
              style={{ flex: 1, maxWidth: 340, marginBottom: 0 }}
              type={showToken ? "text" : "password"}
              placeholder={hasToken ? t("settings.mediaServers.tokenUnchanged") : ""}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button
              className="btn btn-ghost"
              style={{ padding: "6px 12px", fontSize: 12 }}
              onClick={() => setShowToken((v) => !v)}
            >
              {showToken ? t("settings.subtitles.hide") : t("settings.subtitles.show")}
            </button>
          </div>
        </div>
      )}

      {(cfg.type === "jellyfin" || cfg.type === "emby") && (
        <div>
          <div style={label}>{t("settings.mediaServers.userId")}</div>
          <input
            className="apikey-input"
            style={{ maxWidth: 340, marginBottom: 0 }}
            placeholder={t("settings.mediaServers.userIdPlaceholder")}
            value={cfg.userId}
            onChange={(e) => set({ userId: e.target.value })}
          />
        </div>
      )}

      {typeInfo.needsPaths && (
        <div>
          <div style={label}>{t("settings.mediaServers.folders")}</div>
          {cfg.paths.map((p) => (
            <div key={p} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6 }}>
              <code style={{ flex: 1, fontSize: 12, color: "var(--text2)", wordBreak: "break-all" }}>
                {p}
              </code>
              <button
                className="btn btn-ghost"
                style={{ padding: "4px 10px", fontSize: 12 }}
                onClick={() => set({ paths: cfg.paths.filter((x) => x !== p) })}
              >
                ✕
              </button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              className="apikey-input"
              style={{ flex: 1, maxWidth: 340, marginBottom: 0 }}
              placeholder="/Volumes/NAS/Movies"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addPath(pathInput)}
            />
            <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={() => addPath(pathInput)}>
              {t("settings.mediaServers.addFolder")}
            </button>
            {window.electron?.pickFolder && (
              <button className="btn btn-ghost" style={{ fontSize: 12 }} onClick={browse}>
                {t("settings.downloads.browse")}
              </button>
            )}
          </div>
        </div>
      )}

      {cfg.type !== "local" && (
        <div>
          <div style={label}>{t("settings.mediaServers.playback")}</div>
          <Segmented
            value={cfg.playback}
            options={PLAYBACK_MODES.map((m) => ({
              value: m,
              label: t(`settings.mediaServers.playbackModes.${m}`),
            }))}
            onChange={(playback) => set({ playback })}
          />
          <div style={{ ...hint, marginTop: 6 }}>
            {t("settings.mediaServers.playbackHint")}
          </div>
        </div>
      )}

      {error && <div style={{ fontSize: 13, color: "var(--red)" }}>{error}</div>}
      <div style={{ display: "flex", gap: 10 }}>
        <button className="btn btn-primary" onClick={submit}>
          {t("settings.common.save")}
        </button>
        <button className="btn btn-ghost" onClick={onCancel}>
          {t("settings.mediaServers.cancel")}
        </button>
      </div>
    </div>
  );
}

export function MediaServersSection() {
  const { t } = useTranslation();
  useSourcesVersion();
  const servers = loadMediaServers();
  const [editing, setEditing] = useState(null);
  const [status, setStatus] = useState({}); // id -> { busy, ok, text }

  const test = async (server) => {
    if (!window.electron?.mediaServerTest) return;
    setStatus((s) => ({ ...s, [server.id]: { busy: true } }));
    const res = await window.electron.mediaServerTest({ server });
    setStatus((s) => ({
      ...s,
      [server.id]: { ok: res.ok, text: res.ok ? res.info : res.error },
    }));
  };

  const remove = async (server) => {
    if (!window.confirm(t("settings.mediaServers.confirmRemove", { name: server.name })))
      return;
    await removeMediaServer(server.id);
  };

  return (
    <div style={{ marginBottom: 40 }}>
      <div className="settings-section-title">{t("settings.mediaServers.title")}</div>
      <div style={{ ...hint, marginBottom: 16 }}>{t("settings.mediaServers.description")}</div>

      <div style={{ display: "flex", flexDirection: "column", gap: 10, maxWidth: 560 }}>
        {servers.map((server) =>
          editing?.id === server.id ? (
            <ServerForm
              key={server.id}
              initial={{ ...EMPTY, ...server }}
              onCancel={() => setEditing(null)}
              onDone={(saved) => {
                setEditing(null);
                test(saved);
              }}
            />
          ) : (
            <div key={server.id} style={card}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ flex: 1, fontSize: 14, fontWeight: 600 }}>
                  {server.name}
                  <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 400, color: "var(--text3)" }}>
                    {MEDIA_SERVER_TYPES.find((x) => x.id === server.type)?.label}
                  </span>
                </span>
                <button className="btn btn-ghost" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => test(server)}>
                  {t("settings.mediaServers.test")}
                </button>
                {server.type === "local" && (
                  <button
                    className="btn btn-ghost"
                    style={{ padding: "4px 10px", fontSize: 12 }}
                    onClick={async () => {
                      await window.electron?.mediaServerRescan?.({ server });
                      test(server);
                    }}
                  >
                    {t("settings.mediaServers.rescan")}
                  </button>
                )}
                <button className="btn btn-ghost" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => setEditing(server)}>
                  {t("settings.mediaServers.edit")}
                </button>
                <button className="btn btn-ghost" style={{ padding: "4px 10px", fontSize: 12 }} onClick={() => remove(server)}>
                  {t("settings.mediaServers.remove")}
                </button>
              </div>
              <div style={{ fontSize: 12, color: "var(--text3)", marginTop: 4, wordBreak: "break-all" }}>
                {server.type === "local" ? server.paths.join(" · ") : server.url}
              </div>
              {status[server.id] && (
                <div
                  style={{
                    fontSize: 12,
                    marginTop: 6,
                    color: status[server.id].busy
                      ? "var(--text3)"
                      : status[server.id].ok
                        ? "#48c774"
                        : "var(--red)",
                  }}
                >
                  {status[server.id].busy
                    ? t("settings.mediaServers.testing")
                    : `${status[server.id].ok ? "✓" : "✕"} ${status[server.id].text}`}
                </div>
              )}
            </div>
          ),
        )}

        {editing && !editing.id ? (
          <ServerForm
            initial={EMPTY}
            onCancel={() => setEditing(null)}
            onDone={(saved) => {
              setEditing(null);
              test(saved);
            }}
          />
        ) : (
          <div>
            <button className="btn btn-primary" onClick={() => setEditing({ ...EMPTY })}>
              + {t("settings.mediaServers.add")}
            </button>
          </div>
        )}
      </div>
      {servers.length > 0 && (
        <div style={{ ...hint, marginTop: 12 }}>
          {t("settings.mediaServers.pickerHint", {
            names: servers.map((s) => s.name).join(", "),
          })}
        </div>
      )}
    </div>
  );
}

