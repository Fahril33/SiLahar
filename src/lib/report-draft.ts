import { defaultDraft } from "../data/mock";
import {
  getTemplateApproverByRole,
  getRegisteredCoordinatorForTeam,
} from "./report-template-defaults";
import { loadCachedTeamTypes } from "./storage";
import { getWitaDisplayDateUppercase, getWitaToday, nowIso } from "./time";
import type { ReportTemplateConfig } from "../types/report-template";
import type { DraftReport, Report } from "../types/report";
import type { TeamType } from "../types/team-type";

export type PendingPhotoMap = Record<number, File[]>;
export type PendingPreviewMap = Record<number, Array<{ name: string; url: string }>>;

// removed static today constants

export function normalizeTimeValue(value: string, fallback: string) {
  const normalized = value.replace(".", ":").trim();
  const match = normalized.match(/^(\d{1,2}):(\d{2})$/);

  if (!match) {
    return fallback;
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);

  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return fallback;
  }

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function timeToMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function normalizeReportDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : getWitaToday();
}

export function normalizeDraft(draft: DraftReport): DraftReport {
  const reportDate = normalizeReportDate(draft.reportDate || getWitaToday());

  return {
    ...draft,
    tim: draft.tim ?? "PUSDALOPS",
    templateId: draft.templateId ?? defaultDraft.templateId,
    nama: draft.nama ?? "",
    tanggal: getWitaDisplayDateUppercase(reportDate),
    reportDate,
    approverCoordinatorTemplateId:
      draft.approverCoordinatorTemplateId ??
      defaultDraft.approverCoordinatorTemplateId,
    approverCoordinator:
      draft.approverCoordinator ?? defaultDraft.approverCoordinator,
    approverCoordinatorNip:
      draft.approverCoordinatorNip ?? defaultDraft.approverCoordinatorNip,
    approverDivisionHeadTemplateId:
      draft.approverDivisionHeadTemplateId ??
      defaultDraft.approverDivisionHeadTemplateId,
    approverDivisionHead:
      draft.approverDivisionHead ?? defaultDraft.approverDivisionHead,
    approverDivisionHeadTitle:
      draft.approverDivisionHeadTitle ??
      defaultDraft.approverDivisionHeadTitle,
    approverDivisionHeadNip:
      draft.approverDivisionHeadNip ?? defaultDraft.approverDivisionHeadNip,
    notes: draft.notes ?? defaultDraft.notes,
    activities: draft.activities.map((activity, index) => ({
      id: activity.id || `act-${Math.random().toString(36).substring(2, 9)}`,
      no: activity.no || index + 1,
      description: activity.description,
      startTime: normalizeTimeValue(activity.startTime, "09:00"),
      endTime: normalizeTimeValue(activity.endTime, "12:00"),
      photos: activity.photos ?? [],
    })),
  };
}

export function createEmptyDraft(
  templateConfig?: ReportTemplateConfig | null,
  initialReportDate?: string,
  initialTim?: string | null,
) {
  const defaultTim = (initialTim || "").trim().toUpperCase() || "PUSDALOPS";
  const targetDate = initialReportDate || getWitaToday();
  const cachedTeamTypes = loadCachedTeamTypes<TeamType[]>();
  const registeredCoord = getRegisteredCoordinatorForTeam(
    defaultTim,
    cachedTeamTypes,
    templateConfig,
    targetDate,
  );
  const divisionHead = getTemplateApproverByRole(
    templateConfig,
    "division_head",
  );

  return normalizeDraft({
    ...defaultDraft,
    tim: defaultTim,
    templateId: templateConfig?.id ?? defaultDraft.templateId,
    reportDate: targetDate,
    tanggal: getWitaDisplayDateUppercase(targetDate),
    notes: templateConfig?.notes ?? defaultDraft.notes,
    approverCoordinatorTemplateId:
      registeredCoord.templateId ?? defaultDraft.approverCoordinatorTemplateId,
    approverCoordinator:
      registeredCoord.coordinatorName || defaultDraft.approverCoordinator,
    approverCoordinatorNip:
      registeredCoord.coordinatorNip || defaultDraft.approverCoordinatorNip,
    approverCoordinatorLabel:
      registeredCoord.coordinatorLabel || defaultDraft.approverCoordinatorLabel,
    approverCoordinatorSignatureUrl:
      registeredCoord.signatureUrl || defaultDraft.approverCoordinatorSignatureUrl,
    approverDivisionHeadTemplateId:
      divisionHead?.id ?? defaultDraft.approverDivisionHeadTemplateId,
    approverDivisionHead:
      divisionHead?.officialName ?? defaultDraft.approverDivisionHead,
    approverDivisionHeadTitle:
      divisionHead?.officialTitle ?? defaultDraft.approverDivisionHeadTitle,
    approverDivisionHeadNip:
      divisionHead?.officialNip ?? defaultDraft.approverDivisionHeadNip,
    approverDivisionHeadSignatureUrl:
      divisionHead?.signatureUrl ?? defaultDraft.approverDivisionHeadSignatureUrl,
  });
}

export function applyTemplateDefaultsToDraft(
  draft: DraftReport,
  previousTemplate: ReportTemplateConfig | null,
  nextTemplate: ReportTemplateConfig | null,
) {
  const cachedTeamTypes = loadCachedTeamTypes<TeamType[]>();
  const registeredCoord = getRegisteredCoordinatorForTeam(
    draft.tim || "PUSDALOPS",
    cachedTeamTypes,
    nextTemplate,
    draft.reportDate,
  );
  const previousCoordinator = getTemplateApproverByRole(
    previousTemplate,
    `coordinator_team_${(draft.tim || "PUSDALOPS").toLowerCase()}` as "coordinator_team_trc" | "coordinator_team_pusdalops",
  );
  const previousDivisionHead = getTemplateApproverByRole(
    previousTemplate,
    "division_head",
  );
  const nextCoordinator = getTemplateApproverByRole(
    nextTemplate,
    `coordinator_team_${(draft.tim || "PUSDALOPS").toLowerCase()}` as "coordinator_team_trc" | "coordinator_team_pusdalops",
  );
  const nextDivisionHead = getTemplateApproverByRole(
    nextTemplate,
    "division_head",
  );

  function shouldReplace(currentValue: string, previousValue: string) {
    return !currentValue.trim() || currentValue === previousValue;
  }

  const effectiveCoordinatorName =
    registeredCoord.coordinatorName ||
    (shouldReplace(draft.approverCoordinator, previousCoordinator?.officialName ?? "")
      ? (nextCoordinator?.officialName ?? draft.approverCoordinator)
      : draft.approverCoordinator);

  const effectiveCoordinatorNip =
    registeredCoord.coordinatorNip ||
    (shouldReplace(draft.approverCoordinatorNip, previousCoordinator?.officialNip ?? "")
      ? (nextCoordinator?.officialNip ?? draft.approverCoordinatorNip)
      : draft.approverCoordinatorNip);

  const effectiveCoordinatorLabel =
    registeredCoord.coordinatorLabel || draft.approverCoordinatorLabel;

  const effectiveCoordinatorSig =
    registeredCoord.signatureUrl ||
    (nextCoordinator?.signatureUrl ?? draft.approverCoordinatorSignatureUrl);

  const effectiveCoordinatorTemplateId =
    registeredCoord.templateId ||
    (shouldReplace(draft.approverCoordinator, previousCoordinator?.officialName ?? "")
      ? (nextCoordinator?.id ?? draft.approverCoordinatorTemplateId)
      : draft.approverCoordinatorTemplateId);

  return normalizeDraft({
    ...draft,
    templateId:
      !draft.templateId ||
      (previousTemplate && draft.templateId === previousTemplate.id)
        ? (nextTemplate?.id ?? draft.templateId)
        : draft.templateId,
    approverCoordinatorTemplateId: effectiveCoordinatorTemplateId,
    approverCoordinator: effectiveCoordinatorName,
    approverCoordinatorNip: effectiveCoordinatorNip,
    approverCoordinatorLabel: effectiveCoordinatorLabel,
    approverCoordinatorSignatureUrl: effectiveCoordinatorSig,
    approverDivisionHeadTemplateId: shouldReplace(
      draft.approverDivisionHead,
      previousDivisionHead?.officialName ?? "",
    )
      ? (nextDivisionHead?.id ?? draft.approverDivisionHeadTemplateId)
      : draft.approverDivisionHeadTemplateId,
    approverDivisionHead: shouldReplace(
      draft.approverDivisionHead,
      previousDivisionHead?.officialName ?? "",
    )
      ? (nextDivisionHead?.officialName ?? draft.approverDivisionHead)
      : draft.approverDivisionHead,
    approverDivisionHeadSignatureUrl:
      nextDivisionHead?.signatureUrl ?? draft.approverDivisionHeadSignatureUrl,
    approverDivisionHeadTitle: shouldReplace(
      draft.approverDivisionHeadTitle,
      previousDivisionHead?.officialTitle ?? "",
    )
      ? (nextDivisionHead?.officialTitle ?? draft.approverDivisionHeadTitle)
      : draft.approverDivisionHeadTitle,
    approverDivisionHeadNip: shouldReplace(
      draft.approverDivisionHeadNip,
      previousDivisionHead?.officialNip ?? "",
    )
      ? (nextDivisionHead?.officialNip ?? draft.approverDivisionHeadNip)
      : draft.approverDivisionHeadNip,
    notes:
      JSON.stringify(draft.notes) === JSON.stringify(previousTemplate?.notes ?? [])
        ? (nextTemplate?.notes ?? draft.notes)
        : draft.notes,
  });
}

export function createPreviewReport(draft: DraftReport, pendingPreviews: PendingPreviewMap): Report {
  const timestamp = nowIso();

  return {
    id: "preview",
    ...draft,
    activities: draft.activities.map((activity) => ({
      ...activity,
      photos: [
        ...activity.photos,
        ...(pendingPreviews[activity.no] ?? []).map((photo, index) => ({
          id: `preview-${activity.id || activity.no}-${index}-${photo.url}`,
          activityId: `preview-${activity.id || activity.no}`,
          storagePath: "",
          publicUrl: photo.url,
          originalFileName: photo.name,
          sortOrder: activity.photos.length + index + 1,
          createdAt: timestamp,
        })),
      ],
    })),
    createdAt: timestamp,
    updatedAt: timestamp,
    createdByRole: "anonymous",
    createdByLabel: "Pengguna umum",
    updatedByRole: "anonymous",
    updatedByLabel: "Pengguna umum",
  };
}

export function revokePreviews(previews: PendingPreviewMap) {
  Object.values(previews)
    .flat()
    .forEach((photo) => URL.revokeObjectURL(photo.url));
}
