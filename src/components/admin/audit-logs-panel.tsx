import { Fragment, useEffect, useMemo, useState } from "react";
import {
  fetchAuditLogs,
  type AuditActorKind,
  type AuditLogActionType,
  type AuditLogCategory,
  type AuditLogDatabaseSource,
  type AuditLogEntry,
  type AuditLogFetchResult,
} from "../../lib/audit-log-service";
import {
  clearSystemLogs,
  getSystemLogs,
  subscribeSystemLogs,
  type SystemLogEntry,
  type SystemLogLevel,
} from "../../lib/logger";
import { showSuccess } from "../../lib/alerts";
import type { AdminSessionState } from "../../types/admin";
import { SpinnerIcon } from "./shared";

type LogViewMode = "audit" | "runtime";

const ACTION_LABELS: Record<AuditLogActionType, string> = {
  create: "Buat",
  update: "Ubah",
  delete: "Hapus",
  export: "Ekspor",
};

const ACTION_TAG_CLASS: Record<AuditLogActionType, string> = {
  create: "log-tag-create",
  update: "log-tag-update",
  delete: "log-tag-delete",
  export: "log-tag-export",
};

const CATEGORY_LABELS: Record<AuditLogCategory, string> = {
  report: "Laporan",
  user: "Pengguna",
  settings: "Pengaturan",
  privilege: "Hak khusus",
};

const CATEGORY_TAG_CLASS: Record<AuditLogCategory, string> = {
  report: "log-tag-neutral",
  user: "log-tag-cat-user",
  settings: "log-tag-cat-settings",
  privilege: "log-tag-cat-privilege",
};

const ACTOR_KIND_LABELS: Record<AuditActorKind, string> = {
  admin: "Admin",
  user: "Petugas",
  anonymous: "Umum / Sistem",
};

function formatWitaTimestampSeconds(iso: string): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Makassar",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(d);
  } catch {
    return iso;
  }
}

function formatDetailValue(val: unknown): string {
  if (val === null || val === undefined || val === "") return "—";
  if (typeof val === "boolean") return val ? "Ya" : "Tidak";
  if (Array.isArray(val)) {
    if (val.length === 0) return "— (0 item)";
    return val
      .map((item) =>
        typeof item === "object" && item !== null ? JSON.stringify(item) : String(item),
      )
      .join("\n");
  }
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

export function AuditLogsPanel(props: { adminSession?: AdminSessionState | null }) {
  const [mode, setMode] = useState<LogViewMode>("audit");

  // Database Audit Log states
  const [loading, setLoading] = useState(false);
  const [limitPerDb, setLimitPerDb] = useState(200);
  const [categoryFilter, setCategoryFilter] = useState<AuditLogCategory | "all">("all");
  const [actorFilter, setActorFilter] = useState<AuditActorKind | "all">("all");
  const [dbFilter, setDbFilter] = useState<"all" | AuditLogDatabaseSource>("all");
  const [actionFilter, setActionFilter] = useState<AuditLogActionType | "all">("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [auditResult, setAuditResult] = useState<AuditLogFetchResult | null>(null);
  const [expandedUid, setExpandedUid] = useState<string | null>(null);
  const [showRawJsonUid, setShowRawJsonUid] = useState<string | null>(null);

  // Runtime Client Log states
  const [runtimeLogs, setRuntimeLogs] = useState<SystemLogEntry[]>(() => getSystemLogs());
  const [runtimeLevelFilter, setRuntimeLevelFilter] = useState<"all" | SystemLogLevel>("all");
  const [runtimeSearchQuery, setRuntimeSearchQuery] = useState("");

  async function loadAuditLogs(customLimit = limitPerDb) {
    setLoading(true);
    try {
      const res = await fetchAuditLogs({
        limitPerDb: customLimit,
        databaseFilter: dbFilter,
        actionFilter,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });
      setAuditResult(res);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!props.adminSession) return;
    void loadAuditLogs(limitPerDb);
  }, [props.adminSession, dbFilter, actionFilter, startDate, endDate, limitPerDb]);

  useEffect(() => {
    setRuntimeLogs(getSystemLogs());
    return subscribeSystemLogs(() => {
      setRuntimeLogs(getSystemLogs());
    });
  }, []);

  const filteredAuditEntries = useMemo(() => {
    const entries = auditResult?.entries || [];
    const q = searchQuery.trim().toLowerCase();

    return entries.filter((entry) => {
      if (categoryFilter !== "all" && entry.category !== categoryFilter) {
        return false;
      }
      if (actorFilter !== "all" && entry.actorKind !== actorFilter) {
        return false;
      }
      if (!q) return true;
      return (
        entry.eventTitle.toLowerCase().includes(q) ||
        entry.targetLabel.toLowerCase().includes(q) ||
        entry.reporterName.toLowerCase().includes(q) ||
        entry.actorLabel.toLowerCase().includes(q) ||
        entry.summaryText.toLowerCase().includes(q) ||
        entry.reportDate.toLowerCase().includes(q) ||
        entry.tim.toLowerCase().includes(q) ||
        entry.event.toLowerCase().includes(q) ||
        (entry.reportId || "").toLowerCase().includes(q)
      );
    });
  }, [auditResult?.entries, categoryFilter, actorFilter, searchQuery]);

  const filteredRuntimeLogs = useMemo(() => {
    return runtimeLogs.filter((entry) => {
      if (runtimeLevelFilter !== "all" && entry.level !== runtimeLevelFilter) {
        return false;
      }
      if (runtimeSearchQuery.trim()) {
        const q = runtimeSearchQuery.trim().toLowerCase();
        return (
          entry.context.toLowerCase().includes(q) ||
          entry.message.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [runtimeLogs, runtimeLevelFilter, runtimeSearchQuery]);

  const hasAuditFilter = Boolean(
    categoryFilter !== "all" ||
      actorFilter !== "all" ||
      dbFilter !== "all" ||
      actionFilter !== "all" ||
      startDate ||
      endDate ||
      searchQuery.trim(),
  );

  function resetAuditFilters() {
    setCategoryFilter("all");
    setActorFilter("all");
    setDbFilter("all");
    setActionFilter("all");
    setStartDate("");
    setEndDate("");
    setSearchQuery("");
  }

  function exportLogsJson(filename: string, payload: unknown) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      await showSuccess("Disalin", "ID berhasil disalin ke clipboard.");
    } catch {
      // ignore clipboard errors
    }
  }

  const canLoadMore =
    (auditResult?.primaryStatus.count || 0) >= limitPerDb ||
    (auditResult?.legacyStatus.count || 0) >= limitPerDb;

  return (
    <div className="log-monitor">
      {/* Header Bar */}
      <div className="log-header-bar">
        <div className="log-segmented" role="tablist" aria-label="Sumber log">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "audit"}
            onClick={() => setMode("audit")}
          >
            Audit aktivitas sistem
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "runtime"}
            onClick={() => setMode("runtime")}
          >
            Log diagnostik klien ({runtimeLogs.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {mode === "audit" ? (
            <>
              <button
                type="button"
                className="btn-secondary"
                disabled={loading || filteredAuditEntries.length === 0}
                onClick={() =>
                  exportLogsJson(
                    `silahar-audit-logs-${new Date().toISOString().slice(0, 10)}.json`,
                    filteredAuditEntries,
                  )
                }
              >
                Ekspor JSON
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={loading || !props.adminSession}
                onClick={() => void loadAuditLogs(limitPerDb)}
              >
                {loading && <SpinnerIcon />}
                {loading ? "Memuat…" : "Segarkan"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-secondary"
                disabled={filteredRuntimeLogs.length === 0}
                onClick={() =>
                  exportLogsJson(
                    `silahar-runtime-logs-${new Date().toISOString().slice(0, 10)}.json`,
                    filteredRuntimeLogs,
                  )
                }
              >
                Ekspor JSON
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={runtimeLogs.length === 0}
                onClick={clearSystemLogs}
              >
                Bersihkan log
              </button>
            </>
          )}
        </div>
      </div>

      {/* Mode 1: Database Audit Logs */}
      {mode === "audit" && (
        <>
          <div className="log-status-strip">
            <span>
              Menampilkan <strong>{filteredAuditEntries.length}</strong> entri
            </span>
            <span>
              DB Utama:{" "}
              <strong>
                {auditResult
                  ? auditResult.primaryStatus.error
                    ? `Gagal (${auditResult.primaryStatus.error})`
                    : `${auditResult.primaryStatus.count} dimuat`
                  : "—"}
              </strong>
            </span>
            <span>
              DB Lama:{" "}
              <strong>
                {auditResult
                  ? auditResult.legacyStatus.error
                    ? `Tidak tersedia (${auditResult.legacyStatus.error})`
                    : `${auditResult.legacyStatus.count} dimuat`
                  : "—"}
              </strong>
            </span>
          </div>

          <section className="settings-card">
            <div className="log-filter-grid">
              <div className="log-filter-field log-filter-search">
                <label htmlFor="audit-search">
                  Cari aktivitas, nama, pengaturan, ringkasan, atau ID
                </label>
                <input
                  id="audit-search"
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Contoh: Bambang, hapus laporan, aturan, migrasi..."
                  className="field-input"
                />
              </div>

              <div className="log-filter-field">
                <label htmlFor="audit-category-filter">Kategori aktivitas</label>
                <select
                  id="audit-category-filter"
                  value={categoryFilter}
                  onChange={(e) =>
                    setCategoryFilter(e.target.value as AuditLogCategory | "all")
                  }
                  className="field-input"
                >
                  <option value="all">Semua kategori</option>
                  <option value="report">Laporan</option>
                  <option value="user">Pengguna / Akun</option>
                  <option value="settings">Pengaturan</option>
                  <option value="privilege">Hak khusus &amp; data</option>
                </select>
              </div>

              <div className="log-filter-field">
                <label htmlFor="audit-actor-filter">Pelaku</label>
                <select
                  id="audit-actor-filter"
                  value={actorFilter}
                  onChange={(e) =>
                    setActorFilter(e.target.value as AuditActorKind | "all")
                  }
                  className="field-input"
                >
                  <option value="all">Semua pelaku</option>
                  <option value="admin">Admin</option>
                  <option value="user">Petugas</option>
                  <option value="anonymous">Umum / Sistem</option>
                </select>
              </div>

              <div className="log-filter-field">
                <label htmlFor="audit-db-filter">Sumber log DB</label>
                <select
                  id="audit-db-filter"
                  value={dbFilter}
                  onChange={(e) =>
                    setDbFilter(e.target.value as "all" | AuditLogDatabaseSource)
                  }
                  className="field-input"
                >
                  <option value="all">Semua database</option>
                  <option value="primary">DB Utama</option>
                  <option value="legacy">DB Lama</option>
                </select>
              </div>

              <div className="log-filter-field">
                <label htmlFor="audit-action-filter">Jenis operasi</label>
                <select
                  id="audit-action-filter"
                  value={actionFilter}
                  onChange={(e) =>
                    setActionFilter(e.target.value as AuditLogActionType | "all")
                  }
                  className="field-input"
                >
                  <option value="all">Semua operasi</option>
                  <option value="create">Buat</option>
                  <option value="update">Ubah / Sesi</option>
                  <option value="delete">Hapus</option>
                  <option value="export">Ekspor / Cetak</option>
                </select>
              </div>

              <div className="log-filter-field">
                <label htmlFor="audit-start-date">Dari tanggal</label>
                <input
                  id="audit-start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="field-input"
                />
              </div>

              <div className="log-filter-field">
                <label htmlFor="audit-end-date">Sampai tanggal</label>
                <input
                  id="audit-end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="field-input"
                />
              </div>
            </div>

            {hasAuditFilter && (
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  padding: "8px 20px",
                  borderBottom: "1px solid var(--border-soft)",
                  background: "var(--surface-muted)",
                }}
              >
                <button type="button" className="btn-ghost" onClick={resetAuditFilters}>
                  Reset filter
                </button>
              </div>
            )}

            <div className="log-table-wrap">
              <table className="log-table">
                <thead>
                  <tr>
                    <th>Waktu (WITA)</th>
                    <th>Kategori &amp; Operasi</th>
                    <th>Aktivitas &amp; Objek</th>
                    <th>Ringkasan</th>
                    <th>Pelaku</th>
                    <th style={{ textAlign: "right" }}>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && filteredAuditEntries.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        style={{
                          textAlign: "center",
                          padding: "36px 16px",
                          color: "var(--text-muted)",
                        }}
                      >
                        Memuat catatan audit database…
                      </td>
                    </tr>
                  ) : filteredAuditEntries.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        style={{
                          textAlign: "center",
                          padding: "36px 16px",
                          color: "var(--text-muted)",
                        }}
                      >
                        Tidak ada log audit yang sesuai dengan filter saat ini.
                      </td>
                    </tr>
                  ) : (
                    filteredAuditEntries.map((entry: AuditLogEntry) => {
                      const isExpanded = expandedUid === entry.uid;
                      const showRaw = showRawJsonUid === entry.uid;
                      const detailsObj =
                        entry.snapshot?.details && typeof entry.snapshot.details === "object"
                          ? (entry.snapshot.details as Record<string, unknown>)
                          : null;

                      return (
                        <Fragment key={entry.uid}>
                          <tr className="log-row-main">
                            <td className="log-mono" style={{ whiteSpace: "nowrap" }}>
                              {formatWitaTimestampSeconds(entry.createdAt)}
                            </td>
                            <td>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className={`log-tag ${CATEGORY_TAG_CLASS[entry.category]}`}>
                                  {CATEGORY_LABELS[entry.category]}
                                </span>
                                <span className={`log-tag ${ACTION_TAG_CLASS[entry.actionType]}`}>
                                  {ACTION_LABELS[entry.actionType]}
                                </span>
                              </div>
                            </td>
                            <td>
                              <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                                {entry.eventTitle}
                              </div>
                              <div
                                className="log-mono"
                                style={{ color: "var(--text-muted)", marginTop: 2 }}
                              >
                                {entry.targetLabel !== "—" ? entry.targetLabel : entry.reporterName}
                                {entry.reportDate && entry.reportDate !== "—"
                                  ? ` · ${entry.reportDate}`
                                  : ""}
                                {entry.tim ? ` · ${entry.tim}` : ""}
                              </div>
                            </td>
                            <td style={{ maxWidth: 340, color: "var(--text-primary)" }}>
                              <div>{entry.summaryText}</div>
                              <div
                                style={{
                                  fontSize: 11,
                                  color: "var(--text-muted)",
                                  marginTop: 3,
                                }}
                              >
                                Target: {entry.targetDbLabel}
                              </div>
                            </td>
                            <td>
                              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>
                                {entry.actorLabel}
                              </div>
                              <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                                {ACTOR_KIND_LABELS[entry.actorKind]}
                              </div>
                            </td>
                            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                              <button
                                type="button"
                                className="btn-secondary"
                                style={{ minHeight: 30, padding: "4px 10px", fontSize: 11.5 }}
                                onClick={() => setExpandedUid(isExpanded ? null : entry.uid)}
                              >
                                {isExpanded ? "Tutup" : "Detail"}
                              </button>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr key={`${entry.uid}-detail`}>
                              <td colSpan={6} className="log-detail-cell">
                                <div className="log-detail-box">
                                  <div className="log-detail-meta">
                                    <span>
                                      Log ID: <code className="log-mono">{entry.id}</code>
                                    </span>
                                    <span>
                                      Event: <code className="log-mono">{entry.event || "—"}</code>
                                    </span>
                                    <span>
                                      Sumber Log:{" "}
                                      <strong>
                                        {entry.database === "primary" ? "DB Utama" : "DB Lama"}
                                      </strong>
                                    </span>
                                    <span>
                                      Target Operasi: <strong>{entry.targetDbLabel}</strong>
                                    </span>
                                    {entry.reportId && (
                                      <span>
                                        Report ID:{" "}
                                        <code className="log-mono">{entry.reportId}</code>
                                        <button
                                          type="button"
                                          className="btn-ghost"
                                          style={{
                                            marginLeft: 6,
                                            minHeight: 24,
                                            padding: "2px 6px",
                                            fontSize: 11,
                                          }}
                                          onClick={() => void copyToClipboard(entry.reportId!)}
                                        >
                                          Salin
                                        </button>
                                      </span>
                                    )}
                                  </div>

                                  {entry.changes.length > 0 && (
                                    <table className="log-diff-table">
                                      <thead>
                                        <tr>
                                          <th>Bidang / Pengaturan</th>
                                          <th>Sebelum</th>
                                          <th>Sesudah</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {entry.changes.map((c) => (
                                          <tr key={c.field}>
                                            <td style={{ fontWeight: 600 }}>{c.label}</td>
                                            <td
                                              className="log-mono"
                                              style={{ color: "var(--text-muted)" }}
                                            >
                                              {c.before}
                                            </td>
                                            <td className="log-mono" style={{ fontWeight: 600 }}>
                                              {c.after}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  )}

                                  {detailsObj && Object.keys(detailsObj).length > 0 && (
                                    <table className="log-diff-table">
                                      <thead>
                                        <tr>
                                          <th>Atribut Tambahan</th>
                                          <th>Nilai</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {Object.entries(detailsObj).map(([key, val]) => (
                                          <tr key={key}>
                                            <td style={{ fontWeight: 600 }}>{key}</td>
                                            <td className="log-mono" style={{ whiteSpace: "pre-line" }}>
                                              {formatDetailValue(val)}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  )}

                                  <div>
                                    <button
                                      type="button"
                                      className="btn-secondary"
                                      style={{ minHeight: 28, padding: "4px 10px", fontSize: 11 }}
                                      onClick={() => setShowRawJsonUid(showRaw ? null : entry.uid)}
                                    >
                                      {showRaw ? "Sembunyikan Snapshot JSON" : "Lihat Snapshot JSON"}
                                    </button>
                                  </div>

                                  {showRaw && (
                                    <pre className="log-json-pre">
                                      {JSON.stringify(entry.snapshot, null, 2)}
                                    </pre>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {canLoadMore && (
              <div className="settings-card-footer">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={loading}
                  onClick={() => setLimitPerDb((prev) => prev + 200)}
                >
                  Muat lebih banyak (+200)
                </button>
              </div>
            )}
          </section>
        </>
      )}

      {/* Mode 2: Client System Runtime Logs */}
      {mode === "runtime" && (
        <section className="settings-card">
          <div
            className="log-filter-grid"
            style={{ gridTemplateColumns: "minmax(220px, 1fr) minmax(160px, 220px)" }}
          >
            <div className="log-filter-field">
              <label htmlFor="runtime-search">Cari konteks atau pesan error</label>
              <input
                id="runtime-search"
                type="text"
                value={runtimeSearchQuery}
                onChange={(e) => setRuntimeSearchQuery(e.target.value)}
                placeholder="Cari pesan runtime sesi ini..."
                className="field-input"
              />
            </div>
            <div className="log-filter-field">
              <label htmlFor="runtime-level">Level log</label>
              <select
                id="runtime-level"
                value={runtimeLevelFilter}
                onChange={(e) =>
                  setRuntimeLevelFilter(e.target.value as "all" | SystemLogLevel)
                }
                className="field-input"
              >
                <option value="all">Semua level</option>
                <option value="error">Error</option>
                <option value="warn">Peringatan</option>
                <option value="info">Info</option>
              </select>
            </div>
          </div>

          <div className="log-table-wrap">
            <table className="log-table">
              <thead>
                <tr>
                  <th>Waktu (WITA)</th>
                  <th>Level</th>
                  <th>Konteks</th>
                  <th>Pesan</th>
                </tr>
              </thead>
              <tbody>
                {filteredRuntimeLogs.length === 0 ? (
                  <tr>
                    <td
                      colSpan={4}
                      style={{
                        textAlign: "center",
                        padding: "36px 16px",
                        color: "var(--text-muted)",
                      }}
                    >
                      Belum ada catatan error atau peringatan pada sesi browser ini.
                    </td>
                  </tr>
                ) : (
                  filteredRuntimeLogs.map((item) => (
                    <tr key={item.id} className="log-row-main">
                      <td className="log-mono" style={{ whiteSpace: "nowrap" }}>
                        {formatWitaTimestampSeconds(item.timestamp)}
                      </td>
                      <td>
                        <span
                          className={`log-tag ${
                            item.level === "error"
                              ? "log-tag-error"
                              : item.level === "warn"
                                ? "log-tag-warn"
                                : "log-tag-neutral"
                          }`}
                        >
                          {item.level.toUpperCase()}
                        </span>
                      </td>
                      <td className="log-mono">{item.context}</td>
                      <td>{item.message}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
