import type { SupabaseClient } from "@supabase/supabase-js";
import type { Report, ReportActivity, ReportActivityPhoto } from "../types/report";
import type { TeamType } from "../types/team-type";
import { supabase, legacySupabase, legacySupabaseUrl, supabaseUrl, getClientForUrl } from "./supabase";
import { loadCachedTeamTypes } from "./storage";
import { resolveAccountForDate } from "./database-routing-service";
import {
  JAN_MAR_PUSDALOPS_COORDINATOR,
  isJanToMarPeriod,
  isPusdalopsTeam,
  getRegisteredCoordinatorForTeam,
} from "./report-template-defaults";

type PhotoRow = {
  id: string;
  activity_id: string;
  storage_path: string;
  public_url: string;
  original_file_name: string;
  sort_order: number;
  created_at: string;
};

type ActivityRow = {
  id: string;
  activity_order: number;
  activity_description: string;
  start_time_text: string;
  end_time_text: string;
  daily_report_activity_photos?: PhotoRow[];
};

type ReportRow = {
  id: string;
  template_id: string | null;
  tim?: string;
  reporter_name: string;
  display_date_text: string;
  report_date: string;
  template_approver_coordinator_id: string | null;
  approver_coordinator_name: string | null;
  approver_coordinator_nip: string | null;
  approver_coordinator_signature_url?: string | null;
  template_approver_division_head_id: string | null;
  approver_division_head_name: string | null;
  approver_division_head_title: string | null;
  approver_division_head_nip: string | null;
  approver_division_head_signature_url?: string | null;
  created_at: string;
  updated_at: string;
  created_by_role: "admin" | "anonymous";
  created_by_label: string;
  updated_by_role: "admin" | "anonymous";
  updated_by_label: string;
  daily_report_activities?: ActivityRow[];
  report_template_notes?: { note_order: number; note_text: string }[];
  approver_coordinator_role?: any;
  approver_division_head_role?: any;
};

function mapPhoto(row: PhotoRow, client?: SupabaseClient | null, reportDate?: string): ReportActivityPhoto {
  let publicUrl = row.public_url;
  const targetAccount = resolveAccountForDate(reportDate);
  const isFromLegacyClient = Boolean(legacySupabase && client === legacySupabase);

  // Jangan alihkan ke storage DB baru jika foto berasal langsung dari database legacy
  if (isFromLegacyClient) {
    if ((!publicUrl || publicUrl.trim() === "" || publicUrl.includes("undefined")) && row.storage_path) {
      const { data } = legacySupabase!.storage.from("daily-report-proofs").getPublicUrl(row.storage_path);
      publicUrl = data?.publicUrl || "";
    }
  } else if ((targetAccount === "primary" || client === supabase) && row.storage_path && supabaseUrl) {
    // Jika periode dialihkan ke DB Baru atau client aktif adalah DB baru, arahkan langsung ke storage baru
    publicUrl = `${supabaseUrl}/storage/v1/object/public/daily-report-proofs/${row.storage_path}`;
  } else {
    const activeClient = client || (publicUrl ? getClientForUrl(publicUrl) : null) || supabase;
    if ((!publicUrl || publicUrl.trim() === "" || publicUrl.includes("undefined")) && row.storage_path && activeClient) {
      const { data } = activeClient.storage.from("daily-report-proofs").getPublicUrl(row.storage_path);
      publicUrl = data?.publicUrl || "";
    }
  }

  return {
    id: row.id,
    activityId: row.activity_id,
    storagePath: row.storage_path,
    publicUrl: publicUrl || "",
    originalFileName: row.original_file_name,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  };
}

function mapActivity(row: ActivityRow, client?: SupabaseClient | null, reportDate?: string): ReportActivity {
  return {
    id: row.id,
    no: row.activity_order,
    description: row.activity_description,
    startTime: row.start_time_text,
    endTime: row.end_time_text,
    photos: (row.daily_report_activity_photos ?? [])
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((photo) => mapPhoto(photo, client, reportDate)),
  };
}

export function mapReportRow(row: ReportRow, client?: SupabaseClient | null): Report {
  const isPusdalops = isPusdalopsTeam(row.tim);
  const isJanMar = isJanToMarPeriod(row.report_date);
  const useJanMarPusdalops = isPusdalops && isJanMar;

  // Resolusi akun database berdasarkan client sumber aktual; routing periode hanya sebagai fallback jika client tidak diketahui
  const targetAccount = resolveAccountForDate(row.report_date);
  const targetLegacyUrl = legacySupabaseUrl;
  const isLegacy = Boolean(
    (legacySupabase && client === legacySupabase) ||
      ((!client || client !== supabase) &&
        (targetAccount === "legacy" ||
          (targetLegacyUrl &&
            row.daily_report_activities?.some((a) =>
              a.daily_report_activity_photos?.some((p) =>
                Boolean(p.public_url && p.public_url.includes(targetLegacyUrl)),
              ),
            )))),
  );

  const cachedTeamTypes = loadCachedTeamTypes<TeamType[]>();
  const registeredCoord = getRegisteredCoordinatorForTeam(
    row.tim,
    cachedTeamTypes,
    null,
    row.report_date,
  );

  const effectiveCoordinatorName =
    registeredCoord.coordinatorName ||
    (useJanMarPusdalops
      ? JAN_MAR_PUSDALOPS_COORDINATOR.officialName
      : (row.approver_coordinator_name ?? ""));
  const effectiveCoordinatorNip =
    registeredCoord.coordinatorNip ||
    (useJanMarPusdalops
      ? JAN_MAR_PUSDALOPS_COORDINATOR.officialNip
      : (row.approver_coordinator_nip ?? ""));
  const effectiveCoordinatorLabel =
    registeredCoord.coordinatorLabel ||
    (useJanMarPusdalops
      ? JAN_MAR_PUSDALOPS_COORDINATOR.scopeLabel
      : ((Array.isArray(row.approver_coordinator_role)
          ? row.approver_coordinator_role[0]?.scope_label
          : row.approver_coordinator_role?.scope_label) ?? (row.tim === "TRC" ? "KOORDINATOR TIM" : "KOORDINATOR PUSDALOPS")));
  const effectiveCoordinatorSignatureUrl =
    registeredCoord.signatureUrl ||
    ((Array.isArray(row.approver_coordinator_role)
      ? row.approver_coordinator_role[0]?.signature_url
      : row.approver_coordinator_role?.signature_url) ?? row.approver_coordinator_signature_url ?? "");

  return {
    id: row.id,
    source: "db",
    databaseAccount: isLegacy ? "legacy" : "primary",
    templateId: row.template_id,
    tim: row.tim ?? "PUSDALOPS",
    nama: row.reporter_name,
    tanggal: row.display_date_text.toUpperCase(),
    reportDate: row.report_date,
    activities: (row.daily_report_activities ?? [])
      .sort((a, b) => a.activity_order - b.activity_order)
      .map((act) => mapActivity(act, client, row.report_date)),
    approverCoordinatorTemplateId:
      registeredCoord.templateId ||
      (useJanMarPusdalops
        ? JAN_MAR_PUSDALOPS_COORDINATOR.id
        : row.template_approver_coordinator_id),
    approverCoordinator: effectiveCoordinatorName,
    approverCoordinatorNip: effectiveCoordinatorNip,
    approverCoordinatorLabel: effectiveCoordinatorLabel,
    approverCoordinatorSignatureUrl: effectiveCoordinatorSignatureUrl,
    approverDivisionHeadTemplateId: row.template_approver_division_head_id,
    approverDivisionHead: row.approver_division_head_name ?? "",
    approverDivisionHeadTitle: row.approver_division_head_title ?? "",
    approverDivisionHeadNip: row.approver_division_head_nip ?? "",
    approverDivisionHeadSignatureUrl: (Array.isArray(row.approver_division_head_role)
      ? row.approver_division_head_role[0]?.signature_url
      : row.approver_division_head_role?.signature_url) ?? row.approver_division_head_signature_url ?? "",
    notes: (row.report_template_notes ?? []).sort((a, b) => a.note_order - b.note_order).map((note) => note.note_text),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdByRole: row.created_by_role,
    createdByLabel: row.created_by_label,
    updatedByRole: row.updated_by_role,
    updatedByLabel: row.updated_by_label,
  };
}
