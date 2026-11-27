import type { SupabaseClient } from "@supabase/supabase-js";
import { legacySupabase, supabase } from "./supabase";

export type AuditLogActionType = "create" | "update" | "delete" | "export";
export type AuditLogDatabaseSource = "primary" | "legacy";
export type AuditLogCategory = "report" | "user" | "settings" | "privilege";
export type AuditActorKind = "admin" | "user" | "anonymous";

export type AuditActorHint = {
  role: AuditActorKind;
  label: string;
  adminId?: string | null;
  userName?: string | null;
};

export type AuditFieldChange = {
  field: string;
  label: string;
  before: string;
  after: string;
};

export type AuditLogEntry = {
  uid: string;
  id: number;
  database: AuditLogDatabaseSource;
  category: AuditLogCategory;
  event: string;
  eventTitle: string;
  targetDbLabel: string;
  targetLabel: string;
  reportId: string | null;
  actionType: AuditLogActionType;
  actorRole: "admin" | "anonymous";
  actorKind: AuditActorKind;
  actorLabel: string;
  actorAdminId: string | null;
  createdAt: string;
  reporterName: string;
  reportDate: string;
  tim: string;
  changes: AuditFieldChange[];
  summaryText: string;
  snapshot: Record<string, unknown>;
};

export type AuditLogFetchResult = {
  entries: AuditLogEntry[];
  primaryStatus: { connected: boolean; count: number; error?: string };
  legacyStatus: { connected: boolean; count: number; error?: string };
};

export type AuditEventInput = {
  category: AuditLogCategory;
  event: string;
  title: string;
  actionType: AuditLogActionType;
  reportId?: string | null;
  targetDb?: AuditLogDatabaseSource | "both" | "local";
  targetLabel?: string;
  summary: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  details?: Record<string, unknown>;
  reportMeta?: {
    id?: string | null;
    reporterName?: string | null;
    reportDate?: string | null;
    tim?: string | null;
  };
  actor?: Partial<AuditActorHint>;
};

const TRACKED_DIFF_FIELDS: Array<{ key: string; label: string }> = [
  { key: "reporter_name", label: "Nama pelapor" },
  { key: "report_date", label: "Tanggal laporan" },
  { key: "tim", label: "Tim" },
  { key: "approver_coordinator_name", label: "Koordinator" },
  { key: "approver_coordinator_nip", label: "NIP koordinator" },
  { key: "approver_division_head_name", label: "Kepala bidang" },
  { key: "approver_division_head_nip", label: "NIP kepala bidang" },
  { key: "updated_by_label", label: "Diperbarui oleh" },
];

const GENERIC_ANON_LABELS = new Set(["", "pengguna", "pengguna umum", "sistem", "anonim"]);

let currentActorHint: AuditActorHint = {
  role: "anonymous",
  label: "Pengguna umum",
  adminId: null,
  userName: null,
};

export function setAuditActorHint(hint: AuditActorHint) {
  currentActorHint = {
    role: hint.role,
    label: (hint.label || "").trim() || (hint.role === "admin" ? "Admin" : "Pengguna umum"),
    adminId: hint.adminId ?? null,
    userName: hint.userName ?? null,
  };
}

export function getAuditActorHint(): AuditActorHint {
  return currentActorHint;
}

export async function getEffectiveReportActor(fallbackReporterName?: string): Promise<{
  dbRole: "admin" | "anonymous";
  label: string;
  adminId: string | null;
}> {
  if (currentActorHint.role === "admin") {
    return {
      dbRole: "admin",
      label: currentActorHint.label || "Admin",
      adminId: currentActorHint.adminId ?? null,
    };
  }

  if (currentActorHint.role === "user") {
    return {
      dbRole: "anonymous",
      label: currentActorHint.userName || currentActorHint.label || fallbackReporterName || "Petugas",
      adminId: null,
    };
  }

  if (supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      const sessionUser = data?.session?.user;
      if (sessionUser?.id) {
        return {
          dbRole: "admin",
          label: sessionUser.email || currentActorHint.label || "Admin",
          adminId: sessionUser.id,
        };
      }
    } catch {
      // ignore session lookup failure
    }
  }

  const cleanedFallback = (fallbackReporterName || "").trim();
  return {
    dbRole: "anonymous",
    label: cleanedFallback || currentActorHint.label || "Pengguna umum",
    adminId: null,
  };
}

function formatCompactValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Ya" : "Tidak";
  if (Array.isArray(value)) {
    if (value.length === 0) return "— (0 item)";
    return value.every((item) => typeof item === "string" || typeof item === "number")
      ? value.join(" | ")
      : `${value.length} item`;
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function extractObjectDiffs(
  beforeObj: Record<string, unknown> | undefined,
  afterObj: Record<string, unknown> | undefined,
): AuditFieldChange[] {
  if (!beforeObj && !afterObj) return [];
  const before = beforeObj ?? {};
  const after = afterObj ?? {};
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]));
  const changes: AuditFieldChange[] = [];

  for (const key of keys) {
    const beforeStr = formatCompactValue(before[key]);
    const afterStr = formatCompactValue(after[key]);
    if (beforeStr !== afterStr) {
      changes.push({
        field: key,
        label: key,
        before: beforeStr,
        after: afterStr,
      });
    }
  }

  return changes;
}

function extractReportMeta(snapshot: Record<string, any>, fallbackReportId: string | null) {
  const createdOrPayload = snapshot?.report || snapshot;
  const newRep = snapshot?.new_payload?.report || snapshot?.new_payload;
  const oldRep = snapshot?.old_report;
  const deletedRep = snapshot?.deleted_report;

  const source = newRep || createdOrPayload || oldRep || deletedRep || {};
  return {
    reporterName: String(
      source.reporter_name ||
        oldRep?.reporter_name ||
        deletedRep?.reporter_name ||
        snapshot?.target_label ||
        "—",
    ),
    reportDate: String(
      source.report_date ||
        oldRep?.report_date ||
        deletedRep?.report_date ||
        "—",
    ),
    tim: String(source.tim || oldRep?.tim || deletedRep?.tim || ""),
    reportId: fallbackReportId || snapshot?.deleted_report_id || source?.id || null,
  };
}

function formatTargetDbLabel(targetDb: unknown, fallbackDb: AuditLogDatabaseSource): string {
  if (targetDb === "legacy") return "Database lama";
  if (targetDb === "both") return "DB utama & lama";
  if (targetDb === "local") return "Perangkat lokal";
  if (targetDb === "primary") return "Database utama";
  return fallbackDb === "legacy" ? "Database lama" : "Database utama";
}

function extractFieldChanges(
  actionType: AuditLogActionType,
  snapshot: Record<string, any>,
): { changes: AuditFieldChange[]; summaryText: string } {
  if (snapshot?.audit_v === 2) {
    const beforeObj =
      snapshot.old_values && typeof snapshot.old_values === "object"
        ? (snapshot.old_values as Record<string, unknown>)
        : undefined;
    const afterObj =
      snapshot.new_values && typeof snapshot.new_values === "object"
        ? (snapshot.new_values as Record<string, unknown>)
        : undefined;
    const changes = extractObjectDiffs(beforeObj, afterObj);
    const summaryText =
      typeof snapshot.summary === "string" && snapshot.summary.trim()
        ? snapshot.summary.trim()
        : typeof snapshot.title === "string"
          ? snapshot.title
          : "Aktivitas sistem";
    return { changes, summaryText };
  }

  if (actionType === "update" && snapshot?.old_report) {
    const oldRep = snapshot.old_report as Record<string, any>;
    const newRep = (snapshot.new_payload?.report || snapshot.new_payload || {}) as Record<string, any>;
    const changes: AuditFieldChange[] = [];

    for (const item of TRACKED_DIFF_FIELDS) {
      const before = formatCompactValue(oldRep[item.key]);
      const after = formatCompactValue(newRep[item.key]);
      if (before !== after) {
        changes.push({
          field: item.key,
          label: item.label,
          before,
          after,
        });
      }
    }

    const oldActs = Array.isArray(snapshot.old_activities) ? snapshot.old_activities.length : null;
    const newActs = Array.isArray(snapshot.new_payload?.activities)
      ? snapshot.new_payload.activities.length
      : null;
    if (oldActs !== null && newActs !== null && oldActs !== newActs) {
      changes.push({
        field: "activities_count",
        label: "Jumlah aktivitas",
        before: String(oldActs),
        after: String(newActs),
      });
    }

    if (changes.length > 0) {
      return {
        changes,
        summaryText: changes.map((c) => `${c.label}: ${c.before} -> ${c.after}`).join(" · "),
      };
    }

    return {
      changes,
      summaryText: "Isi aktivitas atau lampiran diperbarui",
    };
  }

  if (actionType === "create") {
    const actsCount = Array.isArray(snapshot?.activities) ? snapshot.activities.length : null;
    return {
      changes: [],
      summaryText: actsCount !== null ? `Laporan dibuat (${actsCount} aktivitas)` : "Laporan baru dibuat",
    };
  }

  if (actionType === "delete") {
    const deletedId = snapshot?.deleted_report_id
      ? String(snapshot.deleted_report_id).slice(0, 8)
      : null;
    return {
      changes: [],
      summaryText: deletedId ? `Laporan dihapus (${deletedId})` : "Laporan dihapus",
    };
  }

  return {
    changes: [],
    summaryText: "Laporan diekspor",
  };
}

function resolveTriggerEventMeta(
  actionType: AuditLogActionType,
  snapshot: Record<string, any>,
  actorRole: "admin" | "anonymous",
  actorLabel: string,
  database: AuditLogDatabaseSource,
  meta: ReturnType<typeof extractReportMeta>,
): {
  category: AuditLogCategory;
  event: string;
  eventTitle: string;
  actorKind: AuditActorKind;
  targetDbLabel: string;
  targetLabel: string;
} {
  if (snapshot?.audit_v === 2) {
    const rawCat = snapshot.category;
    const category: AuditLogCategory =
      rawCat === "report" || rawCat === "user" || rawCat === "settings" || rawCat === "privilege"
        ? rawCat
        : "privilege";
    const rawKind = snapshot.actor_kind;
    const actorKind: AuditActorKind =
      rawKind === "admin" || rawKind === "user" || rawKind === "anonymous"
        ? rawKind
        : actorRole === "admin"
          ? "admin"
          : "anonymous";

    return {
      category,
      event: String(snapshot.event || `${category}.${actionType}`),
      eventTitle: String(snapshot.title || "Aktivitas sistem"),
      actorKind,
      targetDbLabel: formatTargetDbLabel(snapshot.target_db, database),
      targetLabel: String(snapshot.target_label || meta.reporterName || "—"),
    };
  }

  const normalizedLabel = actorLabel.trim().toLowerCase();
  const actorKind: AuditActorKind =
    actorRole === "admin"
      ? "admin"
      : !GENERIC_ANON_LABELS.has(normalizedLabel)
        ? "user"
        : "anonymous";

  const titleByAction: Record<AuditLogActionType, string> = {
    create: "Laporan dibuat",
    update: "Laporan diperbarui",
    delete: "Laporan dihapus (trigger DB)",
    export: "Laporan diekspor",
  };

  return {
    category: actionType === "delete" ? "privilege" : "report",
    event: `report.${actionType}`,
    eventTitle: titleByAction[actionType],
    actorKind,
    targetDbLabel: database === "legacy" ? "Database lama" : "Database utama",
    targetLabel: meta.reporterName !== "—" ? meta.reporterName : "Laporan harian",
  };
}

export async function recordAuditEvent(input: AuditEventInput): Promise<void> {
  if (!supabase) {
    return;
  }

  try {
    let resolvedKind: AuditActorKind = input.actor?.role ?? currentActorHint.role;
    let actorLabel =
      (input.actor?.label || "").trim() ||
      currentActorHint.label ||
      (resolvedKind === "admin" ? "Admin" : "Pengguna umum");
    let actorAdminId: string | null =
      input.actor?.adminId !== undefined
        ? (input.actor.adminId ?? null)
        : (currentActorHint.adminId ?? null);

    if (!input.actor?.role && resolvedKind !== "admin") {
      try {
        const { data } = await supabase.auth.getSession();
        const sessionUser = data?.session?.user;
        if (sessionUser?.id && resolvedKind !== "user") {
          resolvedKind = "admin";
          actorAdminId = sessionUser.id;
          actorLabel = sessionUser.email || actorLabel || "Admin";
        }
      } catch {
        // ignore lookup failure
      }
    }

    const dbActorRole: "admin" | "anonymous" =
      resolvedKind === "admin" ? "admin" : "anonymous";
    if (dbActorRole !== "admin") {
      actorAdminId = null;
    }

    const dbReportId =
      input.actionType !== "delete" &&
      input.targetDb !== "legacy" &&
      input.targetDb !== "local"
        ? (input.reportId ?? null)
        : null;

    const snapshot: Record<string, unknown> = {
      audit_v: 2,
      category: input.category,
      event: input.event,
      title: input.title,
      actor_kind: resolvedKind,
      actor_label: actorLabel,
      target_label: input.targetLabel || input.reportMeta?.reporterName || undefined,
      target_db: input.targetDb || "primary",
      summary: input.summary,
    };

    if (input.reportMeta) {
      snapshot.report = {
        id: input.reportMeta.id ?? null,
        reporter_name: input.reportMeta.reporterName ?? null,
        report_date: input.reportMeta.reportDate ?? null,
        tim: input.reportMeta.tim ?? null,
      };
    }
    if (input.before && Object.keys(input.before).length > 0) {
      snapshot.old_values = input.before;
    }
    if (input.after && Object.keys(input.after).length > 0) {
      snapshot.new_values = input.after;
    }
    if (input.details && Object.keys(input.details).length > 0) {
      snapshot.details = input.details;
    }

    const auditTable = supabase.from("daily_report_audit_logs");
    if (!auditTable || typeof auditTable.insert !== "function") {
      return;
    }

    const { error } = await auditTable.insert({
      report_id: dbReportId,
      action_type: input.actionType,
      actor_role: dbActorRole,
      actor_label: actorLabel,
      actor_admin_id: actorAdminId,
      snapshot,
    });

    if (error && actorAdminId) {
      // Retry with null actor_admin_id if admin_profiles FK check failed
      await auditTable.insert({
        report_id: dbReportId,
        action_type: input.actionType,
        actor_role: dbActorRole,
        actor_label: actorLabel,
        actor_admin_id: null,
        snapshot,
      });
    }
  } catch (err) {
    console.warn("Audit log write skipped:", err instanceof Error ? err.message : String(err));
  }
}

async function fetchFromClient(
  client: SupabaseClient | null,
  database: AuditLogDatabaseSource,
  limit: number,
  actionType?: AuditLogActionType | "all",
  startDate?: string,
  endDate?: string,
): Promise<{
  entries: AuditLogEntry[];
  connected: boolean;
  error?: string;
}> {
  if (!client) {
    return { entries: [], connected: false, error: "Klien database belum terkonfigurasi." };
  }

  try {
    let query = client
      .from("daily_report_audit_logs")
      .select("id, report_id, action_type, actor_role, actor_label, actor_admin_id, snapshot, created_at")
      .order("created_at", { ascending: false })
      .limit(limit);

    if (actionType && actionType !== "all") {
      query = query.eq("action_type", actionType);
    }
    if (startDate) {
      query = query.gte("created_at", `${startDate}T00:00:00.000+08:00`);
    }
    if (endDate) {
      query = query.lte("created_at", `${endDate}T23:59:59.999+08:00`);
    }

    const { data, error } = await query;
    if (error) {
      return {
        entries: [],
        connected: false,
        error: error.message,
      };
    }

    const entries: AuditLogEntry[] = (data || []).map((row: any) => {
      const snapshot =
        row.snapshot && typeof row.snapshot === "object"
          ? (row.snapshot as Record<string, any>)
          : {};
      const meta = extractReportMeta(snapshot, row.report_id || null);
      const action = (row.action_type || "update") as AuditLogActionType;
      const actorRole: "admin" | "anonymous" =
        row.actor_role === "admin" ? "admin" : "anonymous";
      const actorLabel = String(
        row.actor_label || (actorRole === "admin" ? "Admin" : "Pengguna umum"),
      );
      const eventMeta = resolveTriggerEventMeta(
        action,
        snapshot,
        actorRole,
        actorLabel,
        database,
        meta,
      );
      const { changes, summaryText } = extractFieldChanges(action, snapshot);

      return {
        uid: `${database}-${row.id}`,
        id: Number(row.id),
        database,
        category: eventMeta.category,
        event: eventMeta.event,
        eventTitle: eventMeta.eventTitle,
        targetDbLabel: eventMeta.targetDbLabel,
        targetLabel: eventMeta.targetLabel,
        reportId: meta.reportId,
        actionType: action,
        actorRole,
        actorKind: eventMeta.actorKind,
        actorLabel,
        actorAdminId: row.actor_admin_id || null,
        createdAt: row.created_at,
        reporterName: meta.reporterName,
        reportDate: meta.reportDate,
        tim: meta.tim,
        changes,
        summaryText,
        snapshot,
      };
    });

    return { entries, connected: true };
  } catch (err: any) {
    return {
      entries: [],
      connected: false,
      error: err?.message || "Gagal memuat audit log.",
    };
  }
}

export async function fetchAuditLogs(options?: {
  limitPerDb?: number;
  databaseFilter?: "all" | AuditLogDatabaseSource;
  actionFilter?: AuditLogActionType | "all";
  startDate?: string;
  endDate?: string;
}): Promise<AuditLogFetchResult> {
  const limit = options?.limitPerDb ?? 200;
  const dbFilter = options?.databaseFilter ?? "all";

  const [primaryRes, legacyRes] = await Promise.all([
    dbFilter === "legacy"
      ? Promise.resolve({
          entries: [] as AuditLogEntry[],
          connected: Boolean(supabase),
          error: undefined as string | undefined,
        })
      : fetchFromClient(
          supabase,
          "primary",
          limit,
          options?.actionFilter,
          options?.startDate,
          options?.endDate,
        ),
    dbFilter === "primary"
      ? Promise.resolve({
          entries: [] as AuditLogEntry[],
          connected: Boolean(legacySupabase),
          error: undefined as string | undefined,
        })
      : fetchFromClient(
          legacySupabase,
          "legacy",
          limit,
          options?.actionFilter,
          options?.startDate,
          options?.endDate,
        ),
  ]);

  const entries = [...primaryRes.entries, ...legacyRes.entries].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );

  return {
    entries,
    primaryStatus: {
      connected: primaryRes.connected,
      count: primaryRes.entries.length,
      error: primaryRes.error,
    },
    legacyStatus: {
      connected: legacyRes.connected,
      count: legacyRes.entries.length,
      error: legacyRes.error,
    },
  };
}
