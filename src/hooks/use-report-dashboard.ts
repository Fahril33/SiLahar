import { useEffect, useMemo, useRef, useState } from "react";
import {
  askAcknowledge,
  askConfirmation,
  askDraftUploadConfirmation,
  askSlowSaveFallback,
  askTeamMismatchConfirmation,
  closeSlowSaveFallback,
  openProgressToast,
  resolveSaveErrorContext,
  showError,
  showInfo,
  showSuccess,
} from "../lib/alerts";
import { notifyBackgroundTask } from "../lib/background-task-notifier";
import {
  type ReportRules,
  initialReportRules,
  resolveReportActionBlockMessage,
} from "../types/report-rules";
import { OFFLINE_EMERGENCY_MODE } from "../config/app-mode";
import { getNextWorkDay } from "../lib/holidays";
import { supabase, legacySupabase, getClientForUrl } from "../lib/supabase";
import { recordAuditEvent, setAuditActorHint } from "../lib/audit-log-service";
import { warmUpExcelTemplateCache } from "../lib/excel/cacheManager";
import { generateDailyReportExcel } from "../lib/excel/excelGenerator";
import {
  generateDeviceBackupExcel,
  generateDeviceBackupJson,
  getAllCombinedReports,
  bulkUploadDeviceBackupReportsToDatabase,
  type BulkUploadItemProgress,
  type BulkUploadProgressState,
  type BulkUploadResult,
} from "../lib/browser-cache-recovery";
import {
  DEFAULT_LOCAL_EXCEL_TEMPLATE,
  activateExcelReportTemplate,
  buildAutoExcelTemplateName,
  deleteExcelReportTemplate,
  fetchExcelReportTemplates,
  resolveNextExcelTemplateVersion,
  updateExcelReportTemplateMetadata,
  uploadExcelReportTemplate,
} from "../lib/excel-template-service";
import {
  exportReportAsPdf,
  printReportDocument,
  printMultipleReportsDocument,
} from "../lib/exporters";
import { getSimilarName } from "../lib/name-utils";
import {
  deduplicateReporterNames,
  formatReporterNameForDatabase,
  includesReporterName,
  isAdminName,
  isSameReporterName,
  normalizeReporterName,
  resolveCanonicalName,
} from "../lib/reporter-name";
import {
  createLocalDraftTitle,
  deleteLocalReportDraft,
  listLocalReportDrafts,
  loadLocalReportDraft,
  saveLocalReportDraft,
  touchLocalReportDraft,
  updateLocalReportDraftStatus,
} from "../lib/local-report-drafts";
import {
  createApproverDraftFromTemplate,
  fetchActiveReportTemplateConfig,
  fetchTeamTypes,
  saveCustomHeaderLines,
  saveTemplateApproverDefaults,
} from "../lib/report-template-service";
import { DEFAULT_HEADER_LINES, type TeamType } from "../types/team-type";
import {
  getTemplateApproverByRole,
  getRegisteredCoordinatorForTeam,
} from "../lib/report-template-defaults";
import {
  fetchDatabasePeriodRouting,
  resolveAccountForDate,
} from "../lib/database-routing-service";
import {
  applyTemplateDefaultsToDraft,
  createEmptyDraft,
  createPreviewReport,
  normalizeDraft,
  revokePreviews,
  timeToMinutes,
  type PendingPhotoMap,
  type PendingPreviewMap,
} from "../lib/report-draft";
import {
  checkReporterNameExists,
  deleteReportFromDatabase,
  deleteReporterDirectoryTrace,
  fetchNotificationSettings,
  fetchReportRules,
  fetchReporterDirectoryProfiles,
  fetchReports,
  getActiveAdminSession,
  saveNotificationSettingsToDatabase,
  saveReportRulesToDatabase,
  saveReportToDatabase,
  signInAdminAccount,
  signOutAdminAccount,
  subscribeAdminSession,
  authenticateReporter,
  registerReporter,
  updateReporterProfile,
  updateReporterTeam,
} from "../lib/report-service";
import {
  buildCoordinatorPatchForTeam,
  getTeamDisplayName,
  normalizeTeamCode,
  resolveReporterTeam,
  setLocalUserTeamOverride,
} from "../lib/reporter-team-utils";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  setRuntimeNotificationSettings,
  saveNotificationSettings as persistNotificationSettings,
} from "../lib/sound-utils";
import { logSafeError } from "../lib/logger";
import {
  clearDraft,
  loadCachedReporterNames,
  loadCachedReports,
  loadCachedReportTemplateConfig,
  loadCachedTeamTypes,
  loadDeviceSubmittedNames,
  loadDraft,
  pushDeviceSubmittedName,
  removeDeviceSubmittedName,
  saveDraft as persistDraft,
  saveCachedReporterNames,
  saveCachedReports,
  saveDeviceSubmittedNames,
} from "../lib/storage";
import { getWitaToday, isWitaFriday } from "../lib/time";
import { optimizeReportImages } from "../lib/image-optimizer";
import type { AdminSessionState } from "../types/admin";
import type { NotificationSettings } from "../types/notification-settings";
import type {
  ExcelReportTemplate,
  ExcelTemplateUploadDraft,
} from "../types/excel-template";
import type {
  ReportTemplateApproverDraft,
  ReportTemplateApproverRole,
  ReportTemplateConfig,
} from "../types/report-template";
import type {
  DraftReport,
  Report,
  ReportActivityPhoto,
  ReporterDirectoryProfile,
  DocumentPresentationMode,
} from "../types/report";
import type {
  LocalDraftFileMap,
  LocalReportDraftRecord,
  LocalReportDraftSummary,
} from "../types/local-draft";

export type View = "entry" | "history" | "rekap" | "admin";
export type DraftCacheStatus = "idle" | "saving" | "saved";
export type AdminActiveAction =
  | null
  | "login"
  | "logout"
  | "save-rules"
  | "save-template-approvers"
  | "activate-excel-template"
  | "rename-excel-template"
  | "delete-excel-template"
  | "rename-reporter"
  | "delete-reporter"
  | "save-notification-settings";
const ACTIVE_TEMPLATE_VERSION_KEY = "silahar:active-template-version";
const SLOW_SAVE_PROMPT_DELAY_MS = 9000;

function buildTemplateVersionId(template: ReportTemplateConfig | null) {
  if (!template) return null;
  return `${template.id}-${template.updatedAt.replace(/[^0-9]/g, "")}`;
}

function createDefaultApproverDraftMap(template: ReportTemplateConfig | null) {
  return {
    coordinator_team_trc: createApproverDraftFromTemplate(template, "coordinator_team_trc"),
    coordinator_team_pusdalops: createApproverDraftFromTemplate(template, "coordinator_team_pusdalops"),
    division_head: createApproverDraftFromTemplate(template, "division_head"),
  } satisfies Record<ReportTemplateApproverRole, ReportTemplateApproverDraft>;
}

function clonePendingPhotoMap(pendingPhotos: PendingPhotoMap): LocalDraftFileMap {
  return Object.fromEntries(
    Object.entries(pendingPhotos).map(([activityNo, files]) => [
      Number(activityNo),
      [...files],
    ]),
  );
}

function revokePreviewMap(previews: PendingPreviewMap) {
  revokePreviews(previews);
}

function buildPendingPreviewMap(
  pendingPhotos: PendingPhotoMap | LocalDraftFileMap,
): PendingPreviewMap {
  return Object.fromEntries(
    Object.entries(pendingPhotos)
      .filter(([, files]) => files.length > 0)
      .map(([activityNo, files]) => [
        Number(activityNo),
        files.map((file) => ({
          name: file.name,
          url: URL.createObjectURL(file),
        })),
      ]),
  );
}

function normalizeLoadedPhotoForDraft(
  photo: ReportActivityPhoto,
  report: Report,
): ReportActivityPhoto {
  let url = photo.publicUrl;
  const targetAccount = resolveAccountForDate(report.reportDate);
  if (
    report.databaseAccount !== "legacy" &&
    targetAccount === "primary" &&
    photo.storagePath &&
    supabase
  ) {
    const { data } = supabase.storage
      .from("daily-report-proofs")
      .getPublicUrl(photo.storagePath);
    url = data?.publicUrl || url;
  } else if (
    (!url || url.trim() === "" || url.includes("undefined")) &&
    photo.storagePath
  ) {
    const client =
      (photo.publicUrl ? getClientForUrl(photo.publicUrl) : null) ||
      (report.databaseAccount === "legacy" ? legacySupabase : supabase) ||
      supabase;
    const { data } =
      client?.storage.from("daily-report-proofs").getPublicUrl(photo.storagePath) ||
      {};
    url = data?.publicUrl || "";
  }
  return { ...photo, publicUrl: url };
}

function mapOriginalActivityPhotos(report: Report) {
  return Object.fromEntries(
    report.activities.map((activity) => [
      activity.no,
      (activity.photos ?? []).map((photo) =>
        normalizeLoadedPhotoForDraft(photo, report),
      ),
    ]),
  ) as Record<number, ReportActivityPhoto[]>;
}

function hasMeaningfulDraft(draft: DraftReport) {
  return Boolean(
    draft.activities.some(
      (activity) =>
        activity.description.trim() ||
        activity.photos.length > 0 ||
        activity.startTime !== "09:00" ||
        activity.endTime !== "09:00",
    ),
  );
}

function createDraftSnapshot(draft: DraftReport, pendingPhotos: PendingPhotoMap) {
  return JSON.stringify({
    templateId: draft.templateId,
    nama: draft.nama,
    tanggal: draft.tanggal,
    reportDate: draft.reportDate,
    approverCoordinatorTemplateId: draft.approverCoordinatorTemplateId,
    approverCoordinator: draft.approverCoordinator,
    approverCoordinatorNip: draft.approverCoordinatorNip,
    approverDivisionHeadTemplateId: draft.approverDivisionHeadTemplateId,
    approverDivisionHead: draft.approverDivisionHead,
    approverDivisionHeadTitle: draft.approverDivisionHeadTitle,
    approverDivisionHeadNip: draft.approverDivisionHeadNip,
    notes: draft.notes,
    activities: draft.activities.map((activity) => ({
      no: activity.no,
      description: activity.description,
      startTime: activity.startTime,
      endTime: activity.endTime,
      photos: activity.photos.map((photo) => ({
        id: photo.id,
        storagePath: photo.storagePath,
        publicUrl: photo.publicUrl,
      })),
      pendingPhotos: (pendingPhotos[activity.no] ?? []).map((file) => file.name),
    })),
  });
}

function isActivityComplete(
  activity: DraftReport["activities"][number],
  pendingPhotos: PendingPhotoMap,
) {
  const hasPhoto =
    activity.photos.length > 0 || (pendingPhotos[activity.no]?.length ?? 0) > 0;

  return Boolean(
    activity.description.trim() &&
      activity.startTime &&
      activity.endTime &&
      hasPhoto,
  );
}

function getActivityTimeIssuesForDraft(draft: DraftReport) {
  return draft.activities.map((act, i) => {
    const s = timeToMinutes(act.startTime);
    const e = timeToMinutes(act.endTime);
    const pE = i > 0 ? timeToMinutes(draft.activities[i - 1].endTime) : null;
    return {
      startAfterMorning: i === 0 && s > timeToMinutes("09:00"),
      endBeforeStart: e < s,
      startsBeforePreviousEnd: pE !== null && s < pE,
    };
  });
}

function validateDraftBeforeDatabaseSave(
  draft: DraftReport,
  pendingPhotos: PendingPhotoMap,
  canUseAnyReportDate: boolean,
) {
  if (!draft.nama.trim()) {
    return "Nama petugas wajib diisi.";
  }

  if (!canUseAnyReportDate && draft.reportDate !== getWitaToday()) {
    return "Hanya laporan hari berjalan yang diizinkan.";
  }

  const completionStates = draft.activities.map((activity) =>
    isActivityComplete(activity, pendingPhotos),
  );
  const fatalIndex = completionStates.findIndex((done) => !done);
  if (fatalIndex !== -1) {
    return `Lengkapi Aktivitas ke-${draft.activities[fatalIndex].no}.`;
  }

  return null;
}

export function useReportDashboard() {
  const [view, setViewRaw] = useState<View>(() => {
    if (typeof window !== "undefined") {
      const stored = window.localStorage.getItem("silahar:active-view");
      if (stored === "entry" || stored === "history" || stored === "rekap" || stored === "admin") {
        return stored as View;
      }
    }
    return "entry";
  });
  const [paperFormat, setPaperFormat] = useState<"a4" | "f4" | "legal" | "letter">("a4");
  const [activeReportTemplateConfig, setActiveReportTemplateConfig] =
    useState<ReportTemplateConfig | null>(() => loadCachedReportTemplateConfig<ReportTemplateConfig>());
  const [teamTypes, setTeamTypes] = useState<TeamType[]>(
    () => loadCachedTeamTypes<TeamType[]>() || [],
  );
  const teamTypesRef = useRef<TeamType[]>(teamTypes);
  const userTouchedTeamRef = useRef(false);
  useEffect(() => {
    teamTypesRef.current = teamTypes;
  }, [teamTypes]);
  const [draft, setDraft] = useState<DraftReport>(() =>
    normalizeDraft(loadDraft(createEmptyDraft(loadCachedReportTemplateConfig<ReportTemplateConfig>()))),
  );
  const [reports, setReports] = useState<Report[]>(() => {
    const cached = loadCachedReports();
    return cached.map((r) => ({
      ...r,
      source: r.source || "local",
    }));
  });
  const [reporterProfiles, setReporterProfiles] = useState<ReporterDirectoryProfile[]>([]);
  const [notificationSettings, setNotificationSettings] =
    useState<NotificationSettings>(DEFAULT_NOTIFICATION_SETTINGS);
  const [excelTemplates, setExcelTemplates] = useState<ExcelReportTemplate[]>([]);
  const [excelTemplateDraft, setExcelTemplateDraft] =
    useState<ExcelTemplateUploadDraft>({
      templateName: buildAutoExcelTemplateName("v1", getWitaToday()),
      templateDate: getWitaToday(),
      cacheVersion: "v1",
    });
  const [selectedExcelTemplateFile, setSelectedExcelTemplateFile] =
    useState<File | null>(null);
  const [adminExcelTemplateDrafts, setAdminExcelTemplateDrafts] = useState<
    Record<string, ExcelTemplateUploadDraft>
  >({});
  const [excelTemplateUploading, setExcelTemplateUploading] = useState(false);
  const [excelExportingReportId, setExcelExportingReportId] = useState<string | null>(null);
  const [pdfExportingReportId, setPdfExportingReportId] = useState<string | null>(null);
  const [pdfExportingDraftId, setPdfExportingDraftId] = useState<string | null>(null);
  const [bulkExporting, setBulkExporting] = useState(false);
  const [deviceBackupExporting, setDeviceBackupExporting] = useState(false);
  const [deviceBackupBulkUploading, setDeviceBackupBulkUploading] = useState(false);
  const [editLoadingReportId, setEditLoadingReportId] = useState<string | null>(null);
  const [reporterNames, setReporterNames] = useState<string[]>(() => loadCachedReporterNames());
  const [deviceSubmittedNames, setDeviceSubmittedNames] = useState<string[]>(() => loadDeviceSubmittedNames());
  const [historyName, setHistoryName] = useState("");
  const [historyDate, setHistoryDate] = useState(() => getWitaToday());
  const [searchName, setSearchName] = useState("");
  const [searchDate, setSearchDate] = useState(() => getWitaToday());
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhotoMap>({});
  const [pendingPreviews, setPendingPreviews] = useState<PendingPreviewMap>({});
  const [editableOriginalPhotos, setEditableOriginalPhotos] = useState<
    Record<number, ReportActivityPhoto[]>
  >({});
  const [nameCheckLoading, setNameCheckLoading] = useState(false);
  const [nameExistsInDirectory, setNameExistsInDirectory] = useState<boolean | null>(null);
  const [reportRules, setReportRules] = useState<ReportRules>(initialReportRules);
  const [rulesLoaded, setRulesLoaded] = useState(false);
  const [userSession, setUserSession] = useState<ReporterDirectoryProfile | null>(() => {
    if (typeof window !== "undefined") {
      const stored = window.localStorage.getItem("silahar:user-session");
      if (stored) {
        try {
          return JSON.parse(stored);
        } catch (e) {
          logSafeError(e, "Dashboard/UserSessionLoadInit");
        }
      }
    }
    return null;
  });
  const userSessionRef = useRef<ReporterDirectoryProfile | null>(userSession);
  useEffect(() => {
    userSessionRef.current = userSession;
  }, [userSession]);
  const [userAuthLoading, setUserAuthLoading] = useState(false);
  const [userSubmitting, setUserSubmitting] = useState(false);
  const [adminSession, setAdminSession] = useState<AdminSessionState | null>(null);
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminAuthLoading, setAdminAuthLoading] = useState(() => {
    if (typeof window !== "undefined") {
      return window.localStorage.getItem("silahar:admin-session-active") === "true";
    }
    return true;
  });
  const [adminSubmitting, setAdminSubmitting] = useState(false);
  const [adminActiveAction, setAdminActiveAction] = useState<AdminActiveAction>(null);
  const [adminRuleDraft, setAdminRuleDraft] = useState<ReportRules>(initialReportRules);
  const [adminHeaderLinesDraft, setAdminHeaderLinesDraft] = useState<string[]>(() =>
    activeReportTemplateConfig?.headerLines && activeReportTemplateConfig.headerLines.length > 0
      ? activeReportTemplateConfig.headerLines
      : DEFAULT_HEADER_LINES,
  );
  const [adminTemplateApproverDrafts, setAdminTemplateApproverDrafts] =
    useState<Record<ReportTemplateApproverRole, ReportTemplateApproverDraft>>(
      () => createDefaultApproverDraftMap(null),
    );
  const [adminReporterDraftNames, setAdminReporterDraftNames] = useState<
    Record<string, string>
  >({});
  const [loadedSearchReportId, setLoadedSearchReportId] = useState<string | null>(null);
  const [loadedSearchSnapshot, setLoadedSearchSnapshot] = useState<string | null>(null);
  const [adminActiveItemId, setAdminActiveItemId] = useState<string | null>(null);
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [draftCacheStatus, setDraftCacheStatus] = useState<DraftCacheStatus>("idle");
  const [searchOpen, setSearchOpen] = useState(false);
  const [savedLocalDrafts, setSavedLocalDrafts] = useState<LocalReportDraftSummary[]>([]);
  const [localDraftsLoading, setLocalDraftsLoading] = useState(true);
  const [showDraftsModal, setShowDraftsModal] = useState(false);
  const [activeLocalDraftId, setActiveLocalDraftId] = useState<string | null>(null);
  const [loadedLocalDraftId, setLoadedLocalDraftId] = useState<string | null>(null);

  const lastDashboardLoadTimeRef = useRef<number>(Date.now());
  const templateVersionRef = useRef<string | null>(null);
  const templatePreviousConfigRef = useRef<ReportTemplateConfig | null>(null);
  const templateInitializedRef = useRef(false);
  const templateRefreshPromptOpenRef = useRef(false);
  const reportsRef = useRef(reports);
  const reporterNamesRef = useRef(reporterNames);
  const reportRulesRef = useRef(reportRules);
  const rulesLoadedRef = useRef(rulesLoaded);
  const adminSessionRef = useRef(adminSession);
  const adminAuthLoadingRef = useRef(adminAuthLoading);
  const blockedEntryNoticeShownRef = useRef(false);
  const activeBackgroundUploadRef = useRef<string | null>(null);

  useEffect(() => { reportsRef.current = reports; }, [reports]);
  useEffect(() => { reporterNamesRef.current = reporterNames; }, [reporterNames]);
  useEffect(() => { reportRulesRef.current = reportRules; }, [reportRules]);
  useEffect(() => { rulesLoadedRef.current = rulesLoaded; }, [rulesLoaded]);
  useEffect(() => { adminSessionRef.current = adminSession; }, [adminSession]);
  useEffect(() => { adminAuthLoadingRef.current = adminAuthLoading; }, [adminAuthLoading]);

  const isReportActionsBlocked =
    rulesLoaded && !adminAuthLoading && !adminSession && reportRules.blockReportActions;

  function checkReportActionsBlocked(): boolean {
    return (
      rulesLoadedRef.current &&
      !adminAuthLoadingRef.current &&
      !adminSessionRef.current &&
      reportRulesRef.current.blockReportActions
    );
  }

  async function notifyReportActionsBlocked(): Promise<void> {
    await askAcknowledge(
      "Akses Laporan Dibatasi",
      resolveReportActionBlockMessage(reportRulesRef.current),
      "Mengerti",
    );
  }

  function navigateToView(nextView: View) {
    if (nextView === "entry" && checkReportActionsBlocked()) {
      setViewRaw((current) => (current === "entry" ? "history" : current));
      void notifyReportActionsBlocked();
      return;
    }
    setViewRaw(nextView);
  }

  useEffect(() => {
    const canSeeMainShell =
      OFFLINE_EMERGENCY_MODE.disableLoginRequirement || Boolean(userSession);
    if (!isReportActionsBlocked) {
      blockedEntryNoticeShownRef.current = false;
      return;
    }
    if (canSeeMainShell && view === "entry") {
      setViewRaw("history");
      if (!blockedEntryNoticeShownRef.current) {
        blockedEntryNoticeShownRef.current = true;
        void notifyReportActionsBlocked();
      }
    }
  }, [isReportActionsBlocked, userSession, view]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("silahar:active-view", view);
    }
  }, [view]);

  function handleRemoveSavedName(name: string) {
    const updated = removeDeviceSubmittedName(name);
    setDeviceSubmittedNames(updated);
  }

  useEffect(() => {
    setDraftCacheStatus("saving");
    persistDraft(draft);
    const t1 = window.setTimeout(() => {
      setDraftSavedAt(new Date().toISOString());
      setDraftCacheStatus("saved");
    }, 500);
    const t2 = window.setTimeout(() => {
      setDraftCacheStatus("idle");
    }, 2000);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [draft]);

  // Initial load on application mount
  useEffect(() => {
    void loadDashboardData();
    void refreshLocalDrafts();
  }, []);

  useEffect(() => {
    const activeTemplate = excelTemplates.find((t) => t.isActive) ?? null;
    void warmUpExcelTemplateCache(activeTemplate).catch((err) => logSafeError(err, "Dashboard/Cache"));
  }, [excelTemplates]);

  useEffect(() => {
    let alive = true;
    void getActiveAdminSession().then((session) => {
      if (!alive) return;
      adminSessionRef.current = session;
      setAdminSession(session);
      if (typeof window !== "undefined") {
        if (session) {
          window.localStorage.setItem("silahar:admin-session-active", "true");
        } else {
          window.localStorage.removeItem("silahar:admin-session-active");
        }
      }
    }).catch(err => {
      logSafeError(err, "Dashboard/AdminAuth");
      if (alive) {
        adminSessionRef.current = null;
        setAdminSession(null);
        if (typeof window !== "undefined") {
          window.localStorage.removeItem("silahar:admin-session-active");
        }
      }
      adminAuthLoadingRef.current = false;
      setAdminAuthLoading(false);
    }).finally(() => {
      adminAuthLoadingRef.current = false;
      if (alive) setAdminAuthLoading(false);
    });

    const unsubscribe = subscribeAdminSession((session) => {
      const wasAdmin = Boolean(adminSessionRef.current);
      adminSessionRef.current = session;
      setAdminSession(session);
      setAdminAuthLoading(false);
      if (typeof window !== "undefined") {
        if (session) {
          window.localStorage.setItem("silahar:admin-session-active", "true");
        } else {
          window.localStorage.removeItem("silahar:admin-session-active");
        }
      }
      if (wasAdmin && !session) {
        void loadDashboardData({ includeAllDatabases: false });
      }
    });
    return () => { alive = false; unsubscribe(); };
  }, []);
  useEffect(() => {
    if (typeof window !== "undefined") {
      const stored = window.localStorage.getItem("silahar:user-session");
      if (stored) {
        try {
          const parsed = JSON.parse(stored);
          if (parsed && parsed.fullName && !isAdminName(parsed.fullName)) {
            setUserSession(parsed);
            setDraft((current) => normalizeDraft({ ...current, nama: parsed.fullName }));
          } else {
            setUserSession(null);
            window.localStorage.removeItem("silahar:user-session");
          }
        } catch (e) {
          logSafeError(e, "Dashboard/UserSessionLoad");
        }
      }
    }
    setUserAuthLoading(false);
  }, []);

  useEffect(() => {
    if (adminSession) {
      setAuditActorHint({
        role: "admin",
        label: adminSession.profile?.fullName || adminSession.user?.email || "Admin",
        adminId: adminSession.user?.id || null,
        userName: userSession?.fullName || null,
      });
      return;
    }
    if (userSession) {
      setAuditActorHint({
        role: "user",
        label: userSession.fullName,
        adminId: null,
        userName: userSession.fullName,
      });
      return;
    }
    setAuditActorHint({
      role: "anonymous",
      label: "Pengguna umum",
      adminId: null,
      userName: null,
    });
  }, [adminSession, userSession]);

  useEffect(() => {
    if (userSession) {
      setDraft((current) => normalizeDraft({ ...current, nama: userSession.fullName }));
    }
  }, [userSession]);
  useEffect(() => {
    const currentToday = getWitaToday();
    if (OFFLINE_EMERGENCY_MODE.forceAllowAnyReportDate || adminSession || reportRules.allowAnyReportDate || draft.reportDate === currentToday) return;
    setDraft((current) => normalizeDraft({ ...current, reportDate: currentToday }));
  }, [adminSession, draft.reportDate, reportRules.allowAnyReportDate]);

  useEffect(() => {
    const nextId = buildTemplateVersionId(activeReportTemplateConfig);
    if (!nextId) return;
    if (!templateInitializedRef.current) {
      templateInitializedRef.current = true;
      templateVersionRef.current = nextId;
      templatePreviousConfigRef.current = activeReportTemplateConfig;
      if (typeof window !== "undefined") window.sessionStorage.setItem(ACTIVE_TEMPLATE_VERSION_KEY, nextId);
      return;
    }
    if (nextId === templateVersionRef.current) {
      templatePreviousConfigRef.current = activeReportTemplateConfig;
      return;
    }
    const previous = templatePreviousConfigRef.current;
    templateVersionRef.current = nextId;
    templatePreviousConfigRef.current = activeReportTemplateConfig;
    if (typeof window !== "undefined") window.sessionStorage.setItem(ACTIVE_TEMPLATE_VERSION_KEY, nextId);

    if (view === "entry") {
      if (templateRefreshPromptOpenRef.current) return;
      templateRefreshPromptOpenRef.current = true;
      void askAcknowledge("Template form diperbarui", "Admin baru saja mengubah data template. Klik OK untuk menyegarkan draft.", "OK")
        .then(() => setDraft(c => applyTemplateDefaultsToDraft(c, previous, activeReportTemplateConfig)))
        .finally(() => { templateRefreshPromptOpenRef.current = false; });
      return;
    }
    setDraft(c => applyTemplateDefaultsToDraft(c, previous, activeReportTemplateConfig));
  }, [activeReportTemplateConfig, view]);

  const pendingPreviewsRef = useRef(pendingPreviews);
  useEffect(() => {
    pendingPreviewsRef.current = pendingPreviews;
  }, [pendingPreviews]);

  // Keep pendingPreviews in sync with pendingPhotos and prevent lost previews when switching tabs/views
  useEffect(() => {
    setPendingPreviews((currentPreviews) => {
      let needsUpdate = false;
      const nextPreviews: PendingPreviewMap = { ...currentPreviews };

      for (const [activityNoStr, files] of Object.entries(pendingPhotos)) {
        const activityNo = Number(activityNoStr);
        const existingList = currentPreviews[activityNo] ?? [];

        const isInvalid =
          existingList.length !== files.length ||
          existingList.some((p) => !p.url);

        if (isInvalid) {
          needsUpdate = true;
          existingList.forEach((p) => {
            if (p.url) URL.revokeObjectURL(p.url);
          });
          nextPreviews[activityNo] = files.map((file) => ({
            name: file.name,
            url: URL.createObjectURL(file),
          }));
        }
      }

      return needsUpdate ? nextPreviews : currentPreviews;
    });
  }, [pendingPhotos]);

  // Revoke object URLs only when the dashboard component unmounts on application teardown
  useEffect(() => {
    return () => {
      revokePreviews(pendingPreviewsRef.current);
    };
  }, []);

  useEffect(() => {
    if (!draft.nama.trim()) {
      setNameExistsInDirectory(null);
      setNameCheckLoading(false);
      return;
    }
    setNameCheckLoading(true);
    const t = window.setTimeout(() => {
      void checkReporterNameExists(draft.nama)
        .then(exists => setNameExistsInDirectory(exists))
        .catch(err => { logSafeError(err, "Dashboard/NameCheck"); setNameExistsInDirectory(null); })
        .finally(() => setNameCheckLoading(false));
    }, 350);
    return () => window.clearTimeout(t);
  }, [draft.nama]);

  useEffect(() => {
    if (activeBackgroundUploadRef.current) {
      return;
    }

    const nextDraft = savedLocalDrafts.find((item) => item.uploadStatus === "queued");
    if (!nextDraft) {
      return;
    }

    void processQueuedLocalDraftUpload(nextDraft.id);
  }, [savedLocalDrafts]);

  async function refreshLocalDrafts() {
    setLocalDraftsLoading(true);
    try {
      let nextDrafts = await listLocalReportDrafts();
      const interruptedDrafts = nextDrafts.filter(
        (draft) =>
          draft.uploadStatus === "uploading" &&
          activeBackgroundUploadRef.current !== draft.id,
      );

      if (interruptedDrafts.length > 0) {
        await Promise.all(
          interruptedDrafts.map((draft) =>
            updateLocalReportDraftStatus(draft.id, {
              uploadStatus: "queued",
              uploadError:
                draft.uploadError ??
                "Upload sebelumnya terputus dan dijadwalkan ulang.",
            }),
          ),
        );
        nextDrafts = await listLocalReportDrafts();
      }

      setSavedLocalDrafts(nextDrafts);
    } catch (err) {
      logSafeError(err, "Dashboard/LocalDrafts");
    } finally {
      setLocalDraftsLoading(false);
    }
  }

  async function loadDashboardData(options?: { includeAllDatabases?: boolean }) {
    lastDashboardLoadTimeRef.current = Date.now();
    setLoading(true);
    try {
      let includeAllDatabases = options?.includeAllDatabases;
      if (includeAllDatabases === undefined) {
        if (adminSessionRef.current) {
          includeAllDatabases = true;
        } else {
          const activeAdmin = await getActiveAdminSession().catch(() => null);
          includeAllDatabases = Boolean(activeAdmin);
        }
      }
      const [dbR, dbRP, dbRules, dbET, dbATC, dbNS, dbTT] = await Promise.all([
        fetchReports({ includeAllDatabases }), fetchReporterDirectoryProfiles(), fetchReportRules(),
        fetchExcelReportTemplates(), fetchActiveReportTemplateConfig(), fetchNotificationSettings(),
        fetchTeamTypes(), fetchDatabasePeriodRouting().catch(() => null),
      ]);
      setTeamTypes(dbTT);
      teamTypesRef.current = dbTT;
      const dbRPFiltered = dbRP.filter(r => r.isActive && !isAdminName(r.fullName));
      const dbRN = dbRPFiltered.map(r => r.fullName);
      
      const dbReportsWithSource: Report[] = dbR.map(r => ({ ...r, source: "db" as const }));
      const dbReportIds = new Set(dbReportsWithSource.map(r => r.id));

      const existingCached = loadCachedReports();
      // Only keep reports that were genuinely local (never synced to DB)
      // Do NOT re-add former DB reports that were deleted server-side
      const localOnlyReports: Report[] = existingCached
        .filter(r => r.source === "local" && !dbReportIds.has(r.id))
        .map(r => ({ ...r, source: "local" as const }));

      const mergedReports = [...dbReportsWithSource, ...localOnlyReports];

      let currentUserSession = userSession;
      if (currentUserSession && isAdminName(currentUserSession.fullName)) {
        currentUserSession = null;
        setUserSession(null);
        if (typeof window !== "undefined") {
          window.localStorage.removeItem("silahar:user-session");
        }
      }

      if (!currentUserSession && typeof window !== "undefined") {
        const stored = window.localStorage.getItem("silahar:user-session");
        if (stored) {
          try {
            const parsed = JSON.parse(stored);
            if (parsed && parsed.fullName && !isAdminName(parsed.fullName)) {
              currentUserSession = parsed;
            } else {
              window.localStorage.removeItem("silahar:user-session");
            }
          } catch {}
        }
      }

      const mergedProfiles = dbRPFiltered.filter(p => !isAdminName(p.fullName));
      if (currentUserSession && !isAdminName(currentUserSession.fullName)) {
        const matchingDbProfile = mergedProfiles.find(p => isSameReporterName(p.fullName, currentUserSession!.fullName));
        if (matchingDbProfile) {
          // If profile exists in new DB, seamlessly sync profile details while preserving session without requiring re-login
          const syncedSession: ReporterDirectoryProfile = {
            ...currentUserSession,
            id: matchingDbProfile.primaryId || matchingDbProfile.id,
            primaryId: matchingDbProfile.primaryId ?? currentUserSession.primaryId,
            legacyId: matchingDbProfile.legacyId ?? currentUserSession.legacyId,
            fullName: matchingDbProfile.fullName,
            unitName: matchingDbProfile.unitName ?? currentUserSession.unitName,
            isActive: matchingDbProfile.isActive,
            totalReports: matchingDbProfile.totalReports,
            firstReportedAt: matchingDbProfile.firstReportedAt,
            lastReportedAt: matchingDbProfile.lastReportedAt,
          };
          currentUserSession = syncedSession;
          setUserSession(syncedSession);
          if (typeof window !== "undefined") {
            window.localStorage.setItem("silahar:user-session", JSON.stringify(syncedSession));
          }
        } else if (!mergedProfiles.some(p => isSameReporterName(p.fullName, currentUserSession!.fullName))) {
          mergedProfiles.push(currentUserSession);
        }
      }

      const cachedNames = loadCachedReporterNames();
      const reportNames = mergedReports.map(r => r.nama).filter(n => n && !isAdminName(n));
      const deviceNames = loadDeviceSubmittedNames();
      const activeUserNames = (currentUserSession?.fullName && !isAdminName(currentUserSession.fullName))
        ? [currentUserSession.fullName]
        : [];

      // Server is the source of truth. Cached/device names are only used as an
      // offline fallback when the server returned nothing, otherwise deleted
      // accounts would be resurrected forever from localStorage.
      const serverHasData = dbRP.length > 0 || dbR.length > 0;
      const allReporterNames = deduplicateReporterNames(
        serverHasData
          ? [...dbRN, ...reportNames, ...activeUserNames]
          : [...dbRN, ...cachedNames, ...reportNames, ...deviceNames, ...activeUserNames],
      );

      if (serverHasData && typeof window !== "undefined") {
        // Prune stale device-submitted names that no longer exist on the server
        const validNorms = new Set(allReporterNames.map((n) => normalizeReporterName(n)));
        const prunedDeviceNames = deviceNames.filter((n) => validNorms.has(normalizeReporterName(n)));
        if (prunedDeviceNames.length !== deviceNames.length) {
          saveDeviceSubmittedNames(prunedDeviceNames);
          setDeviceSubmittedNames(prunedDeviceNames);
        }
      }

      setReports(mergedReports);
      setReporterProfiles(mergedProfiles);
      const activeUserSession = userSessionRef.current;
      if (activeUserSession) {
        const matchedSessionProfile = mergedProfiles.find((p) =>
          isSameReporterName(p.fullName, activeUserSession.fullName),
        );
        if (
          matchedSessionProfile &&
          matchedSessionProfile.unitName &&
          matchedSessionProfile.unitName !== activeUserSession.unitName
        ) {
          setUserSession((latest) => {
            if (!latest) return latest;
            const synced = {
              ...latest,
              unitName: matchedSessionProfile.unitName,
            };
            userSessionRef.current = synced;
            if (typeof window !== "undefined") {
              window.localStorage.setItem(
                "silahar:user-session",
                JSON.stringify(synced),
              );
            }
            return synced;
          });
        }
      }
      setActiveReportTemplateConfig(dbATC);
      if (dbATC.headerLines && dbATC.headerLines.length > 0) {
        setAdminHeaderLinesDraft(dbATC.headerLines);
      }
      setNotificationSettings(dbNS);
      setRuntimeNotificationSettings(dbNS);
      persistNotificationSettings(dbNS);
      setExcelTemplates(dbET);
      setReporterNames(allReporterNames);
      const effectiveRules: ReportRules = {
        ...dbRules,
        systemStartDate: (dbRules.systemStartDate || "").trim(),
      };
      reportRulesRef.current = effectiveRules;
      rulesLoadedRef.current = true;
      setReportRules(effectiveRules);
      setRulesLoaded(true);
      setAdminRuleDraft(effectiveRules);
      setAdminTemplateApproverDrafts(createDefaultApproverDraftMap(dbATC));
      setAdminReporterDraftNames(c => Object.fromEntries(mergedProfiles.map(r => [r.id, c[r.id] ?? r.fullName])));
      setAdminExcelTemplateDrafts(c => Object.fromEntries(dbET.map(t => [t.id, c[t.id] ?? {
        templateName: t.templateName,
        templateDate: t.createdAt.slice(0, 10),
        cacheVersion: t.cacheVersion
      }])));
      const nextVersion = resolveNextExcelTemplateVersion(dbET);
      setExcelTemplateDraft(c => ({
        ...c,
        cacheVersion: nextVersion,
        templateName: c.templateName.trim() === "" || c.templateName === buildAutoExcelTemplateName(c.cacheVersion, c.templateDate)
          ? buildAutoExcelTemplateName(nextVersion, c.templateDate)
          : c.templateName
      }));
      saveCachedReports(mergedReports);
      saveCachedReporterNames(allReporterNames);
      const latestSessionForDraft = userSessionRef.current;
      const resolvedEmptyTeam = latestSessionForDraft
        ? resolveReporterTeam({
            reporterName: latestSessionForDraft.fullName,
            reports: mergedReports,
            reporterProfiles: mergedProfiles,
            userSession: latestSessionForDraft,
            teamTypes: dbTT,
          }).registeredTeam
        : null;
      setDraft((c) => {
        const isBlankUntouched =
          !hasMeaningfulDraft(c) &&
          !loadedSearchReportId &&
          !loadedLocalDraftId &&
          !userTouchedTeamRef.current;

        const base =
          isBlankUntouched && latestSessionForDraft
            ? {
                ...createEmptyDraft(
                  dbATC,
                  c.reportDate,
                  resolvedEmptyTeam ?? c.tim,
                ),
                nama: latestSessionForDraft.fullName,
              }
            : hasMeaningfulDraft(c) || c.nama.trim()
              ? c
              : latestSessionForDraft
                ? {
                    ...createEmptyDraft(dbATC, undefined, resolvedEmptyTeam),
                    nama: latestSessionForDraft.fullName,
                  }
                : createEmptyDraft(dbATC);

        const timCode = (base.tim || "PUSDALOPS").toLowerCase();
        const currentCoord = getTemplateApproverByRole(
          dbATC,
          `coordinator_team_${timCode}` as "coordinator_team_trc" | "coordinator_team_pusdalops",
          base.reportDate,
        );
        const currentDivHead = getTemplateApproverByRole(dbATC, "division_head");

        return normalizeDraft({
          ...base,
          approverCoordinatorSignatureUrl:
            base.approverCoordinatorSignatureUrl || currentCoord?.signatureUrl || "",
          approverDivisionHeadSignatureUrl:
            base.approverDivisionHeadSignatureUrl || currentDivHead?.signatureUrl || "",
        });
      });
    } catch (err) {
      logSafeError(err, "Dashboard/LoadData");
      if (reportsRef.current.length === 0 && reporterNamesRef.current.length === 0) {
        const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
        await showError(
          isOffline ? "Koneksi Terputus" : "Gagal Memuat Data Server",
          isOffline
            ? "Perangkat Anda sedang offline. Sistem menggunakan data lokal."
            : "Tidak dapat menyinkronkan data dari server database saat ini. Menampilkan data lokal.",
        );
      }
    } finally { setLoading(false); }
  }

  const currentDraftSnapshot = useMemo(() => createDraftSnapshot(draft, pendingPhotos), [draft, pendingPhotos]);
  const hasDraftContent = useMemo(() => hasMeaningfulDraft(draft), [draft]);
  const similarName = useMemo(() => getSimilarName(draft.nama, reporterNames), [draft.nama, reporterNames]);
  const duplicateReport = useMemo(
    () =>
      reports.find(
        (report) =>
          report.reportDate === draft.reportDate &&
          isSameReporterName(report.nama, draft.nama) &&
          (!loadedSearchReportId || report.id !== loadedSearchReportId),
      ) ?? null,
    [draft.nama, draft.reportDate, loadedSearchReportId, reports],
  );
  const preview = useMemo(() => createPreviewReport(draft, pendingPreviews), [draft, pendingPreviews]);
  const historyResults = useMemo(() => reports.filter(r => (!historyName || includesReporterName(r.nama, historyName)) && (!historyDate || r.reportDate === historyDate)), [historyDate, historyName, reports]);
  const historyLocalDrafts = useMemo(
    () =>
      savedLocalDrafts.filter(
        (item) =>
          !historyName ||
          includesReporterName(item.reporterName, historyName) ||
          includesReporterName(item.title, historyName),
      ),
    [historyName, savedLocalDrafts],
  );
  const searchResult = useMemo(() => reports.find(r => r.reportDate === searchDate && isSameReporterName(r.nama, searchName)) ?? null, [reports, searchDate, searchName]);
  const searchResultLoaded = useMemo(() => Boolean(searchResult && loadedSearchReportId === searchResult.id && loadedSearchSnapshot === currentDraftSnapshot), [currentDraftSnapshot, loadedSearchReportId, loadedSearchSnapshot, searchResult]);
  const searchResultCanReload = useMemo(() => Boolean(searchResult && (loadedSearchReportId !== searchResult.id || loadedSearchSnapshot !== currentDraftSnapshot)), [currentDraftSnapshot, loadedSearchReportId, loadedSearchSnapshot, searchResult]);
  const searchResultNeedsReload = useMemo(() => Boolean(searchResult && loadedSearchReportId === searchResult.id && loadedSearchSnapshot !== currentDraftSnapshot), [currentDraftSnapshot, loadedSearchReportId, loadedSearchSnapshot, searchResult]);
  const statusRows = useMemo(
    () =>
      reporterNames
        .map((name) => ({
          name,
          done: reports.some(
            (r) => r.reportDate === historyDate && isSameReporterName(r.nama, name),
          ),
          report:
            reports.find(
              (r) => r.reportDate === historyDate && isSameReporterName(r.nama, name),
            ) ?? null,
        }))
        .sort((a, b) => {
          if (a.done !== b.done) {
            return a.done ? -1 : 1;
          }
          if (a.done && a.report && b.report) {
            const timeA = new Date(a.report.updatedAt).getTime();
            const timeB = new Date(b.report.updatedAt).getTime();
            if (timeA !== timeB) return timeB - timeA;
          }
          return a.name.localeCompare(b.name);
        }),
    [historyDate, reporterNames, reports],
  );

  const activityTimeIssues = useMemo(() => getActivityTimeIssuesForDraft(draft), [draft]);

  const activityCompletionStates = useMemo(() => draft.activities.map((act) => isActivityComplete(act, pendingPhotos)), [draft.activities, pendingPhotos]);
  const activeExcelTemplate = useMemo(() => excelTemplates.find(t => t.isActive) ?? DEFAULT_LOCAL_EXCEL_TEMPLATE, [excelTemplates]);
  const localDraftCount = savedLocalDrafts.length;
  const queuedLocalDraftCount = savedLocalDrafts.filter(item => item.uploadStatus === "queued" || item.uploadStatus === "uploading").length;
  const loadedLocalDraftSummary = useMemo(
    () => savedLocalDrafts.find((item) => item.id === loadedLocalDraftId) ?? null,
    [loadedLocalDraftId, savedLocalDrafts],
  );

  const loadedSourceOriginalName = useMemo(() => {
    if (loadedSearchReportId) {
      const source = reports.find((report) => report.id === loadedSearchReportId);
      if (source) return source.nama;
    }
    if (loadedSearchSnapshot) {
      try {
        const parsed = JSON.parse(loadedSearchSnapshot) as { nama?: unknown };
        return typeof parsed?.nama === "string" ? parsed.nama : null;
      } catch {
        return null;
      }
    }
    return null;
  }, [loadedSearchReportId, loadedSearchSnapshot, reports]);

  const renameOverwriteWarningKey = useMemo(() => {
    if (!loadedSearchReportId) return null;
    return `${loadedSearchReportId}:${loadedSourceOriginalName ?? ""}`;
  }, [loadedSearchReportId, loadedSourceOriginalName]);

  const showRenameOverwriteWarning = useMemo(() => {
    if (!loadedSearchReportId) return false;
    if (!loadedSourceOriginalName) return false;
    const nextName = draft.nama.trim();
    const originalName = loadedSourceOriginalName.trim();
    return nextName !== originalName;
  }, [draft.nama, loadedSearchReportId, loadedSourceOriginalName]);

  function change<K extends keyof DraftReport>(key: K, value: DraftReport[K]) {
    if (
      key === "reportDate" &&
      !adminSession &&
      !OFFLINE_EMERGENCY_MODE.forceAllowAnyReportDate &&
      (!rulesLoaded || !reportRules.allowAnyReportDate)
    ) {
      setDraft(c => normalizeDraft({ ...c, reportDate: getWitaToday() }));
      return;
    }

    if (
      key === "nama" &&
      userSession &&
      !OFFLINE_EMERGENCY_MODE.disableLoginRequirement &&
      !adminSession
    ) {
      return;
    }
    
    if (key === "tim") {
      userTouchedTeamRef.current = true;
    }

    setDraft(c => {
      const updated = { ...c, [key]: value };
      if (key === "tim" || key === "reportDate") {
        const registered = getRegisteredCoordinatorForTeam(
          updated.tim,
          teamTypesRef.current.length > 0 ? teamTypesRef.current : loadCachedTeamTypes<TeamType[]>(),
          activeReportTemplateConfig,
          updated.reportDate,
        );
        if (registered.coordinatorName) {
          updated.approverCoordinatorTemplateId = registered.templateId || null;
          updated.approverCoordinator = registered.coordinatorName;
          updated.approverCoordinatorNip = registered.coordinatorNip;
          updated.approverCoordinatorSignatureUrl = registered.signatureUrl || "";
          updated.approverCoordinatorLabel = registered.coordinatorLabel;
        }
      }
      return normalizeDraft(updated);
    });
  }

  function changeActivity(index: number, key: "description" | "startTime" | "endTime", value: string) {
    setDraft(c => normalizeDraft({ ...c, activities: c.activities.map((a, i) => i === index ? { ...a, [key]: value } : a) }));
  }

  function addActivity() {
    setDraft(c => normalizeDraft({
      ...c,
      activities: [...c.activities, {
        no: c.activities.length + 1,
        description: "",
        startTime: c.activities[c.activities.length - 1]?.endTime ?? "09:00",
        endTime: c.activities[c.activities.length - 1]?.endTime ?? "09:00",
        photos: [],
      }]
    }));
  }

  function removeActivity(index: number) {
    setDraft(c => normalizeDraft({ ...c, activities: c.activities.filter((_, i) => i !== index).map((a, i) => ({ ...a, no: i + 1 })) }));
    setPendingPhotos(c => {
      const entries = Object.entries(c).filter(([k]) => Number(k) !== index + 1).map(([k, f]) => [Number(k) > index + 1 ? Number(k) - 1 : Number(k), f] as const);
      return Object.fromEntries(entries);
    });
    setPendingPreviews(c => {
      (c[index + 1] ?? []).forEach(p => URL.revokeObjectURL(p.url));
      const entries = Object.entries(c).filter(([k]) => Number(k) !== index + 1).map(([k, p]) => [Number(k) > index + 1 ? Number(k) - 1 : Number(k), p] as const);
      return Object.fromEntries(entries);
    });
  }

  function moveActivity(index: number, direction: "up" | "down") {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= draft.activities.length) return;

    setDraft((c) => {
      const list = [...c.activities];

      const activeTime = {
        startTime: list[index].startTime,
        endTime: list[index].endTime,
      };
      const targetTime = {
        startTime: list[targetIndex].startTime,
        endTime: list[targetIndex].endTime,
      };

      const temp = list[index];
      list[index] = list[targetIndex];
      list[targetIndex] = temp;

      list[index] = {
        ...list[index],
        startTime: activeTime.startTime,
        endTime: activeTime.endTime,
      };
      list[targetIndex] = {
        ...list[targetIndex],
        startTime: targetTime.startTime,
        endTime: targetTime.endTime,
      };

      const updatedList = list.map((item, idx) => ({
        ...item,
        no: idx + 1,
      }));

      return normalizeDraft({
        ...c,
        activities: updatedList,
      });
    });

    const activeNo = index + 1;
    const targetNo = targetIndex + 1;

    setPendingPhotos((c) => {
      const next = { ...c };
      const activeVal = next[activeNo];
      const targetVal = next[targetNo];

      if (activeVal !== undefined) {
        next[targetNo] = activeVal;
      } else {
        delete next[targetNo];
      }

      if (targetVal !== undefined) {
        next[activeNo] = targetVal;
      } else {
        delete next[activeNo];
      }

      return next;
    });

    setPendingPreviews((c) => {
      const next = { ...c };
      const activeVal = next[activeNo];
      const targetVal = next[targetNo];

      if (activeVal !== undefined) {
        next[targetNo] = activeVal;
      } else {
        delete next[targetNo];
      }

      if (targetVal !== undefined) {
        next[activeNo] = targetVal;
      } else {
        delete next[activeNo];
      }

      return next;
    });

    setEditableOriginalPhotos((c) => {
      const next = { ...c };
      const activeVal = next[activeNo];
      const targetVal = next[targetNo];

      if (activeVal !== undefined) {
        next[targetNo] = activeVal;
      } else {
        delete next[targetNo];
      }

      if (targetVal !== undefined) {
        next[activeNo] = targetVal;
      } else {
        delete next[activeNo];
      }

      return next;
    });
  }

  function clearActivityFiles(activityNo: number) {
    setDraft(c => normalizeDraft({ ...c, activities: c.activities.map(a => a.no === activityNo ? { ...a, photos: [] } : a) }));
    setPendingPhotos(c => { const n = { ...c }; delete n[activityNo]; return n; });
    setPendingPreviews(c => { (c[activityNo] ?? []).forEach(p => URL.revokeObjectURL(p.url)); const n = { ...c }; delete n[activityNo]; return n; });
  }

  function restoreActivityFiles(activityNo: number) {
    const orig = editableOriginalPhotos[activityNo] ?? [];
    if (orig.length === 0) return;
    setDraft(c => normalizeDraft({ ...c, activities: c.activities.map(a => a.no === activityNo ? { ...a, photos: orig } : a) }));
    setPendingPhotos(c => { const n = { ...c }; delete n[activityNo]; return n; });
    setPendingPreviews(c => { (c[activityNo] ?? []).forEach(p => URL.revokeObjectURL(p.url)); const n = { ...c }; delete n[activityNo]; return n; });
  }

  async function setActivityFiles(
    activityNo: number,
    files: FileList | File[] | null,
  ) {
    const sel = files ? Array.from(files) : [];
    const target = draft.activities.find(a => a.no === activityNo);
    const existing = target?.photos ?? [];
    const max = reportRules.maxPhotosPerActivity;
    const slots = Math.max(0, max - existing.length);
    const replace = existing.length > 0 && sel.length > slots;
    const allowed = replace ? max : slots;
    const limited = sel.slice(0, allowed);

    if (sel.length > allowed) {
      void showInfo("Batas foto aktivitas", replace ? `Foto lama otomatis diganti agar aktivitas ini tetap hanya menyimpan ${max} foto.` : `Sistem hanya mengambil file sesuai sisa kapasitas (${slots}).`);
    }
    if (limited.length === 0) return;
    const next = await optimizeReportImages(limited);
    if (replace) setDraft(c => normalizeDraft({ ...c, activities: c.activities.map(a => a.no === activityNo ? { ...a, photos: [] } : a) }));
    setPendingPhotos(c => ({ ...c, [activityNo]: next }));
    setPendingPreviews(c => {
      (c[activityNo] ?? []).forEach(p => URL.revokeObjectURL(p.url));
      return { ...c, [activityNo]: next.map(f => ({ name: f.name, url: URL.createObjectURL(f) })) };
    });
  }

  function resolveSaveTargetReport(sourceReportId: string | null, targetDraft: DraftReport) {
    if (sourceReportId) {
      const exact = reportsRef.current.find((report) => report.id === sourceReportId);
      if (exact) {
        return exact;
      }
    }

    return (
      reportsRef.current.find(
        (report) =>
          report.reportDate === targetDraft.reportDate &&
          isSameReporterName(report.nama, targetDraft.nama),
      ) ?? null
    );
  }

  function findConflictingDatabaseReportForDraft(
    targetDraft: DraftReport,
    sourceReportId: string | null,
  ) {
    const matchedReport = reportsRef.current.find(
      (report) =>
        report.reportDate === targetDraft.reportDate &&
        isSameReporterName(report.nama, targetDraft.nama) &&
        (!sourceReportId || report.id !== sourceReportId),
    );

    if (!matchedReport) {
      return null;
    }

    return {
      report: matchedReport,
      isDirectSource: false,
    };
  }

  async function persistCurrentAsLocalDraft(options?: {
    draftId?: string | null;
    queueUpload?: boolean;
    showToast?: boolean;
    forceNew?: boolean;
  }) {
    const normalizedPendingPhotos = clonePendingPhotoMap(pendingPhotos);
    const createdAt = new Date().toISOString();
    const targetDraftId =
      options?.forceNew ? null : options?.draftId ?? loadedLocalDraftId;
    const saved = await saveLocalReportDraft({
      id: targetDraftId ?? undefined,
      title: createLocalDraftTitle(draft.nama, draft.reportDate, createdAt),
      createdAt,
      draft,
      pendingPhotos: normalizedPendingPhotos,
      editableOriginalPhotos,
      sourceReportId: loadedSearchReportId,
      sourceDraftSnapshot: loadedSearchSnapshot,
    });

    if (options?.queueUpload) {
      await updateLocalReportDraftStatus(saved.id, {
        uploadStatus: "queued",
        uploadError: null,
        uploadedReportId: null,
      });
    }

    await refreshLocalDrafts();

    if (options?.showToast !== false) {
      await showSuccess(
        options?.queueUpload
          ? "Draft lokal masuk antrean"
          : targetDraftId
            ? "Draft lokal diperbarui"
            : "Draft lokal tersimpan",
        options?.queueUpload
          ? "Draft akan dicoba di-upload ke database saat antreannya berjalan."
          : targetDraftId
            ? "Perubahan terbaru sudah menggantikan isi draft lokal yang sedang ditinjau."
            : "Progress aman tersimpan di perangkat ini dan bisa dibuka lagi dari Histori.",
      );
    }

    resetDraftState();
    return saved.id;
  }

  async function applyLocalDraftToForm(localDraft: LocalReportDraftRecord) {
    revokePreviewMap(pendingPreviews);
    const nextPendingPhotos = clonePendingPhotoMap(localDraft.pendingPhotos);
    const nextPreviews = buildPendingPreviewMap(nextPendingPhotos);

    setPendingPhotos(nextPendingPhotos);
    setPendingPreviews(nextPreviews);
    setEditableOriginalPhotos(localDraft.editableOriginalPhotos);
    setDraft(normalizeDraft(localDraft.draft));
    setLoadedSearchReportId(localDraft.sourceReportId);
    setLoadedSearchSnapshot(localDraft.sourceDraftSnapshot);
    setLoadedLocalDraftId(localDraft.id);
    setViewRaw("entry");
    await touchLocalReportDraft(localDraft.id);
    await refreshLocalDrafts();
  }

  async function handleLoadLocalDraft(draftId: string) {
    if (checkReportActionsBlocked()) {
      await notifyReportActionsBlocked();
      return;
    }
    const localDraft = await loadLocalReportDraft(draftId);
    if (!localDraft) {
      await showError("Draft tidak ditemukan", "Draft lokal ini sudah tidak tersedia.");
      await refreshLocalDrafts();
      return;
    }

    const hasUnsavedCurrentState =
      hasDraftContent || Object.keys(pendingPhotos).length > 0 || draft.nama.trim();
    if (hasUnsavedCurrentState) {
      const confirmed = await askConfirmation(
        "Buka draft lokal?",
        "Isian form saat ini akan diganti dengan draft lokal yang dipilih.",
        "Buka draft",
      );
      if (!confirmed) {
        return;
      }
    }

    setActiveLocalDraftId(draftId);
    try {
      await applyLocalDraftToForm(localDraft);
    } finally {
      setActiveLocalDraftId(null);
    }
  }

  async function handleDeleteLocalDraft(draftId: string) {
    const confirmed = await askConfirmation(
      "Hapus draft lokal?",
      "Draft ini akan dihapus dari perangkat ini dan tidak bisa dikembalikan.",
      "Hapus draft",
    );

    if (!confirmed) {
      return;
    }

    await deleteLocalReportDraft(draftId);
    if (loadedLocalDraftId === draftId) {
      setLoadedLocalDraftId(null);
    }
    await refreshLocalDrafts();
    await showSuccess("Draft dihapus", "Draft lokal sudah dibersihkan dari perangkat ini.");
  }

  async function handleQueueLocalDraftUpload(draftId: string) {
    if (checkReportActionsBlocked()) {
      await notifyReportActionsBlocked();
      return;
    }
    const localDraft = await loadLocalReportDraft(draftId);
    if (!localDraft) {
      await showError("Draft tidak ditemukan", "Draft lokal ini sudah tidak tersedia.");
      await refreshLocalDrafts();
      return;
    }

    const validationError = validateDraftBeforeDatabaseSave(
      localDraft.draft,
      localDraft.pendingPhotos,
      Boolean(adminSessionRef.current) || reportRulesRef.current.allowAnyReportDate,
    );
    if (validationError) {
      await updateLocalReportDraftStatus(draftId, {
        uploadStatus: "failed",
        uploadError: validationError,
        lastUploadFinishedAt: new Date().toISOString(),
      });
      await refreshLocalDrafts();
      await showError("Draft belum siap di-upload", validationError);
      return;
    }

    const sourceReport = resolveSaveTargetReport(
      localDraft.sourceReportId,
      localDraft.draft,
    );
    const conflictingDatabaseReport = findConflictingDatabaseReportForDraft(
      localDraft.draft,
      localDraft.sourceReportId,
    );
    if (sourceReport && conflictingDatabaseReport) {
      const overwrite = await askConfirmation(
        "Timpa laporan yang sudah ada?",
        `Sudah ada laporan ${conflictingDatabaseReport.report.nama} pada ${conflictingDatabaseReport.report.tanggal}. Data lama akan dihapus dan diganti dengan data baru.`,
        "Timpa & Simpan",
      );
      if (!overwrite) {
        await showInfo("Upload dibatalkan", "Draft lokal tetap aman.");
        return;
      }
      try {
        await deleteReportFromDatabase(conflictingDatabaseReport.report);
        const currentCached = loadCachedReports();
        saveCachedReports(currentCached.filter(r => r.id !== conflictingDatabaseReport.report.id));
      } catch (err) {
        logSafeError(err, "Dashboard/OverwriteConflictDraft");
        await updateLocalReportDraftStatus(draftId, {
          uploadStatus: "failed",
          uploadError: "Gagal menghapus laporan lama untuk menimpa.",
          lastUploadFinishedAt: new Date().toISOString(),
        });
        await refreshLocalDrafts();
        await showError("Gagal menghapus laporan lama", "Tidak bisa menimpa. Coba lagi nanti.");
        return;
      }
    }

    const confirmation = await askDraftUploadConfirmation({
      title: sourceReport
        ? "Pindahkan laporan database?"
        : conflictingDatabaseReport
          ? "Laporan serupa sudah ada di database"
          : "Upload draft ke database?",
      text: sourceReport
        ? `Draft ini terhubung ke laporan ${sourceReport.nama}. Jika tanggal berubah, laporan yang sama akan dipindahkan ke tanggal baru tanpa membuat duplikat.`
        : conflictingDatabaseReport
          ? `Sudah ada laporan ${conflictingDatabaseReport.report.nama} pada ${conflictingDatabaseReport.report.tanggal}. Upload draft ini akan mengganti laporan yang ada, bukan membuat data baru.`
        : "Draft lokal ini akan di-upload ke database sebagai laporan aktif.",
      confirmText: "Lanjut upload",
    });

    if (!confirmation.confirmed) {
      await showInfo(
        "Upload dibatalkan",
        "Draft lokal tetap aman dan bisa ditinjau lagi sebelum di-upload.",
      );
      return;
    }

    await updateLocalReportDraftStatus(draftId, {
      uploadStatus: "queued",
      uploadError: sourceReport
        ? "Siap memperbarui laporan sumber di database."
        : conflictingDatabaseReport
          ? "Siap mengganti laporan yang sudah ada di database."
        : null,
      uploadedReportId: null,
      deleteAfterUpload: confirmation.deleteAfterUpload,
    });
    await refreshLocalDrafts();
    await showInfo(
      "Draft masuk antrean",
      confirmation.deleteAfterUpload
        ? "Upload akan berjalan di background dan draft lokal akan dihapus otomatis setelah sukses."
        : "Upload akan berjalan di background. Anda bisa pindah ke halaman lain.",
    );
  }

  async function processQueuedLocalDraftUpload(draftId: string) {
    activeBackgroundUploadRef.current = draftId;
    try {
      await updateLocalReportDraftStatus(draftId, {
        uploadStatus: "uploading",
        uploadError: null,
        lastUploadStartedAt: new Date().toISOString(),
        lastUploadFinishedAt: null,
      });
      await refreshLocalDrafts();

      const localDraft = await loadLocalReportDraft(draftId);
      if (!localDraft) {
        throw new Error("Draft lokal sudah tidak tersedia.");
      }

      if (checkReportActionsBlocked()) {
        throw new Error(resolveReportActionBlockMessage(reportRulesRef.current));
      }

      const validationError = validateDraftBeforeDatabaseSave(
        localDraft.draft,
        localDraft.pendingPhotos,
        Boolean(adminSessionRef.current) || reportRulesRef.current.allowAnyReportDate,
      );
      if (validationError) {
        throw new Error(validationError);
      }

      const sourceReport = resolveSaveTargetReport(
        localDraft.sourceReportId,
        localDraft.draft,
      );
      const conflictingDatabaseReport = findConflictingDatabaseReportForDraft(
        localDraft.draft,
        localDraft.sourceReportId,
      );
      if (sourceReport && conflictingDatabaseReport) {
        // Auto-overwrite: user already confirmed during the interactive upload step
        await deleteReportFromDatabase(conflictingDatabaseReport.report);
        const currentCached = loadCachedReports();
        saveCachedReports(currentCached.filter(r => r.id !== conflictingDatabaseReport.report.id));
      }

      const savedReport = await saveReportToDatabase(
        localDraft.draft,
        localDraft.pendingPhotos,
        resolveSaveTargetReport(localDraft.sourceReportId, localDraft.draft),
        reportRulesRef.current,
      );

      await updateLocalReportDraftStatus(draftId, {
        uploadStatus: "uploaded",
        uploadError: null,
        uploadedReportId: savedReport?.id ?? null,
        lastUploadFinishedAt: new Date().toISOString(),
      });
      await loadDashboardData();
      if (localDraft.deleteAfterUpload) {
        await deleteLocalReportDraft(draftId);
        if (loadedLocalDraftId === draftId) {
          setLoadedLocalDraftId(null);
        }
      }
      await refreshLocalDrafts();
      setDeviceSubmittedNames(pushDeviceSubmittedName(localDraft.draft.nama));
      notifyBackgroundTask(
        "Upload draft selesai",
        sourceReport
          ? `${localDraft.draft.nama || "Draft lokal"} berhasil memindahkan laporan yang sama ke tanggal baru di database.`
          : `${localDraft.draft.nama || "Draft lokal"} berhasil tersimpan ke database.`,
      );
      await showSuccess(
        "Upload draft selesai",
        localDraft.deleteAfterUpload
          ? "Upload selesai dan draft lokalnya sudah dihapus otomatis."
          : sourceReport
            ? `${localDraft.draft.nama || "Draft lokal"} berhasil memindahkan laporan yang sama ke tanggal baru di database.`
            : `${localDraft.draft.nama || "Draft lokal"} berhasil tersimpan ke database.`,
      );
    } catch (err) {
      logSafeError(err, "Dashboard/BackgroundDraftUpload");
      const message =
        typeof err === "object" &&
        err !== null &&
        "message" in err &&
        typeof err.message === "string"
          ? err.message
          : "Draft belum berhasil di-upload.";
      await updateLocalReportDraftStatus(draftId, {
        uploadStatus: "failed",
        uploadError: message,
        lastUploadFinishedAt: new Date().toISOString(),
      });
      await refreshLocalDrafts();
      notifyBackgroundTask("Upload draft gagal", message);
      await showError("Upload draft gagal", message);
    } finally {
      activeBackgroundUploadRef.current = null;
    }
  }

  function openSavedDraftHistory() {
    setShowDraftsModal(true);
  }

  function scrollFormToTop() {
    if (typeof window === "undefined") return;
    try {
      window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
      document.documentElement?.scrollTo?.({ top: 0, left: 0, behavior: "smooth" });
      document.body?.scrollTo?.({ top: 0, left: 0, behavior: "smooth" });
      const entryContainer = document.getElementById("entry-form-scroll-container");
      if (entryContainer) {
        entryContainer.scrollTo({ top: 0, left: 0, behavior: "smooth" });
      }
      document.querySelectorAll(".entry-scroll-area, .overflow-y-auto").forEach((el) => {
        el.scrollTo?.({ top: 0, left: 0, behavior: "smooth" });
      });
    } catch {}
  }

  function resetDraftState(customDate?: string) {
    revokePreviewMap(pendingPreviews);
    setPendingPhotos({});
    setPendingPreviews({});
    setEditableOriginalPhotos({});
    setLoadedSearchReportId(null);
    setLoadedSearchSnapshot(null);
    setLoadedLocalDraftId(null);
    userTouchedTeamRef.current = false;
    clearDraft();
    const resolvedTeam = userSession
      ? resolveReporterTeam({
          reporterName: userSession.fullName,
          reports: reportsRef.current,
          reporterProfiles,
          userSession,
          teamTypes:
            teamTypesRef.current.length > 0
              ? teamTypesRef.current
              : loadCachedTeamTypes<TeamType[]>(),
        }).registeredTeam
      : null;
    const emptyDraft = createEmptyDraft(
      activeReportTemplateConfig,
      customDate,
      resolvedTeam,
    );
    if (userSession) {
      emptyDraft.nama = userSession.fullName;
    }
    setDraft(normalizeDraft(emptyDraft));
    setDraftSavedAt(null);
    setDraftCacheStatus("idle");
  }

  function loadReportIntoDraft(report: Report) {
    const registeredCoord = getRegisteredCoordinatorForTeam(
      report.tim,
      teamTypesRef.current.length > 0 ? teamTypesRef.current : loadCachedTeamTypes<TeamType[]>(),
      activeReportTemplateConfig,
      report.reportDate || report.tanggal,
    );

    const d = normalizeDraft({
      templateId: report.templateId,
      tim: report.tim,
      nama: report.nama,
      tanggal: report.tanggal,
      reportDate: report.reportDate,
      databaseAccount: report.databaseAccount,
      activities: report.activities.map(a => ({
        id: a.id,
        no: a.no,
        description: a.description,
        startTime: a.startTime,
        endTime: a.endTime,
        photos: (a.photos ?? []).map((photo) =>
          normalizeLoadedPhotoForDraft(photo, report),
        ),
      })),
      approverCoordinatorTemplateId: registeredCoord.templateId || report.approverCoordinatorTemplateId,
      approverCoordinator: registeredCoord.coordinatorName || report.approverCoordinator,
      approverCoordinatorNip: registeredCoord.coordinatorNip || report.approverCoordinatorNip,
      approverCoordinatorLabel: registeredCoord.coordinatorLabel || report.approverCoordinatorLabel,
      approverCoordinatorSignatureUrl: registeredCoord.signatureUrl || report.approverCoordinatorSignatureUrl || "",
      approverDivisionHeadTemplateId: report.approverDivisionHeadTemplateId,
      approverDivisionHead: report.approverDivisionHead,
      approverDivisionHeadTitle: report.approverDivisionHeadTitle,
      approverDivisionHeadNip: report.approverDivisionHeadNip,
      approverDivisionHeadSignatureUrl: report.approverDivisionHeadSignatureUrl || "",
      notes: report.notes,
    });
    revokePreviewMap(pendingPreviews);
    setPendingPhotos({});
    setPendingPreviews({});
    setEditableOriginalPhotos(mapOriginalActivityPhotos(report));
    setDraft(d);
    setLoadedSearchReportId(report.id);
    setLoadedSearchSnapshot(createDraftSnapshot(d, {}));
    setLoadedLocalDraftId(null);
  }

  async function handleLoadEdit(report: Report) {
    if (checkReportActionsBlocked()) {
      await notifyReportActionsBlocked();
      return;
    }
    if (
      !adminSession &&
      !OFFLINE_EMERGENCY_MODE.forceAllowAnyReportDate &&
      !reportRules.allowAnyReportDate &&
      report.reportDate !== getWitaToday()
    ) {
      await showError("Edit belum diizinkan", "Hanya laporan hari berjalan yang bisa diedit publik.");
      return;
    }
    const reloading = loadedSearchReportId === report.id && loadedSearchSnapshot !== currentDraftSnapshot;
    const confirmed = await askConfirmation(reloading ? "Muat ulang data asli?" : "Buka mode edit?", reloading ? "Perubahan yang belum disimpan akan diganti data asli." : `Data ${report.nama} akan dimuat ke form.`, reloading ? "Muat ulang" : "Lanjut edit");
    if (!confirmed) return;
    setEditLoadingReportId(report.id);
    try { loadReportIntoDraft(report); setViewRaw("entry"); } finally { setEditLoadingReportId(null); }
  }

  async function handleResetDraft() {
    if (await askConfirmation("Reset draft?", "Semua isian akan dibersihkan.", "Reset draft")) resetDraftState();
  }

  async function handleExport(report: Report) {
    if (!activeExcelTemplate) { await showError("Template Excel belum tersedia", "Admin perlu menyiapkan template Excel."); return; }
    setExcelExportingReportId(report.id);
    const toast = openProgressToast("Menyiapkan export Excel", [{ id: "prepare", label: "Menyiapkan" }, { id: "mapping", label: "Memetakan" }, { id: "images", label: "Memproses" }, { id: "build", label: "Menyusun" }, { id: "download", label: "Unduh" }]);
    try {
      await generateDailyReportExcel({ report, template: activeExcelTemplate, pendingPhotos: report.id === "preview" ? pendingPhotos : undefined, onStage: (s, d) => toast.update(s, d) });
      void recordAuditEvent({
        category: "report",
        event: "report.export.excel",
        title: "Export laporan Excel",
        actionType: "export",
        reportId: report.id === "preview" ? null : report.id,
        targetDb: report.databaseAccount === "legacy" ? "legacy" : report.id === "preview" ? "local" : "primary",
        targetLabel: `${report.nama} (${report.reportDate})`,
        reportMeta: {
          id: report.id === "preview" ? null : report.id,
          reporterName: report.nama,
          reportDate: report.reportDate,
          tim: report.tim,
        },
        summary: `Laporan ${report.nama} tanggal ${report.reportDate} diekspor ke Excel`,
      });
      toast.close();
    } catch (err) { logSafeError(err, "Dashboard/Export"); await showError("Export Excel gagal", "Terjadi masalah saat membuat file Excel."); }
    finally { setExcelExportingReportId(null); }
  }

  async function handleBulkExport(reportsToExport: Report[]) {
    if (reportsToExport.length === 0) return;
    if (!activeExcelTemplate) { await showError("Template Excel belum tersedia", "Admin perlu menyiapkan template Excel."); return; }
    
    const confirmed = await askConfirmation(
      "Export banyak laporan?",
      `Sistem akan mengunduh ${reportsToExport.length} file Excel satu per satu. Pastikan browser mengizinkan multiple downloads.`,
      "Mulai Export"
    );
    if (!confirmed) return;

    setBulkExporting(true);
    const toast = openProgressToast("Export banyak laporan", [{ id: "bulk", label: "Memproses" }]);

    try {
      for (let i = 0; i < reportsToExport.length; i++) {
        const report = reportsToExport[i];
        toast.update("bulk", `Mengunduh (${i + 1}/${reportsToExport.length}): ${report.nama}`);
        
        await generateDailyReportExcel({ 
          report, 
          template: activeExcelTemplate,
        });

        if (i < reportsToExport.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 800));
        }
      }
      toast.close();
      const totalActivitiesCount = reportsToExport.reduce((s, r) => s + (r.activities?.length || 0), 0);
      const uniqueUsers = deduplicateReporterNames(reportsToExport.map((r) => r.nama));
      void recordAuditEvent({
        category: "privilege",
        event: "report.bulk_export.excel",
        title: "Export massal laporan Excel",
        actionType: "export",
        targetLabel: `${reportsToExport.length} laporan (${uniqueUsers.length} petugas)`,
        summary: `Export massal ${reportsToExport.length} laporan (${totalActivitiesCount} aktivitas, ${uniqueUsers.length} petugas) ke Excel selesai`,
        details: {
          reportsCount: reportsToExport.length,
          totalActivitiesCount,
          usersCount: uniqueUsers.length,
          userNamesSample: uniqueUsers.slice(0, 15),
          exportedReportsSample: reportsToExport.slice(0, 15).map((r) => `${r.reportDate} - ${r.nama}`),
        },
      });
      await showSuccess("Export selesai", `${reportsToExport.length} laporan berhasil diproses.`);
    } catch (err) {
      logSafeError(err, "Dashboard/BulkExport");
      await showError("Export gagal", "Terjadi masalah saat export massal.");
    } finally {
      setBulkExporting(false);
    }
  }

  async function handleDownloadDeviceBackupExcel(targetReports?: Report[]) {
    setDeviceBackupExporting(true);
    const toast = openProgressToast("Unduh Cadangan Perangkat", [
      { id: "backup", label: "Menyusun Excel Cadangan" },
    ]);

    try {
      const backupReports =
        targetReports && targetReports.length > 0
          ? targetReports
          : await getAllCombinedReports(reports);

      if (backupReports.length === 0) {
        toast.close();
        await showError(
          "Tidak ada cadangan",
          "Tidak ditemukan data cadangan perangkat lokal atau draft di browser ini.",
        );
        return;
      }

      await generateDeviceBackupExcel({
        reports: backupReports,
        onProgress: (_stage, msg) => {
          if (msg) toast.update("backup", msg);
        },
      });

      toast.close();
      const uniqueUsersList = deduplicateReporterNames(backupReports.map((r) => r.nama));
      const uniqueUsers = uniqueUsersList.length;
      const totalActivitiesCount = backupReports.reduce((s, r) => s + (r.activities?.length || 0), 0);
      void recordAuditEvent({
        category: "privilege",
        event: "backup.export.excel",
        title: "Unduh cadangan perangkat Excel",
        actionType: "export",
        targetDb: "local",
        targetLabel: `${backupReports.length} laporan (${uniqueUsers} petugas)`,
        summary: `Unduh cadangan perangkat Excel: ${backupReports.length} laporan (${totalActivitiesCount} aktivitas, ${uniqueUsers} petugas)`,
        details: {
          reportsCount: backupReports.length,
          totalActivitiesCount,
          usersCount: uniqueUsers,
          userNamesSample: uniqueUsersList.slice(0, 15),
          exportedReportsSample: backupReports.slice(0, 15).map((r) => `${r.reportDate} - ${r.nama}`),
        },
      });
      await showSuccess(
        "Unduhan selesai",
        `Cadangan perangkat (${backupReports.length} laporan untuk ${uniqueUsers} petugas) berhasil diunduh dalam file Excel.`,
      );
    } catch (err) {
      logSafeError(err, "Dashboard/DeviceBackupExport");
      toast.close();
      await showError(
        "Gagal mengunduh cadangan",
        err instanceof Error
          ? err.message
          : "Terjadi masalah saat membuat file Excel cadangan.",
      );
    } finally {
      setDeviceBackupExporting(false);
    }
  }

  async function handleDownloadDeviceBackupJson(
    targetReports?: Report[],
    userFilter?: string,
  ) {
    setDeviceBackupExporting(true);
    const toast = openProgressToast("Unduh Cadangan JSON", [
      { id: "backup-json", label: "Menyusun File JSON" },
    ]);

    try {
      const backupReports =
        targetReports && targetReports.length > 0
          ? targetReports
          : await getAllCombinedReports(reports);

      if (backupReports.length === 0) {
        toast.close();
        await showError(
          "Tidak ada cadangan",
          "Tidak ditemukan data cadangan perangkat lokal atau draft di browser ini.",
        );
        return;
      }

      await generateDeviceBackupJson({
        reports: backupReports,
        userFilter,
        onProgress: (_stage, msg) => {
          if (msg) toast.update("backup-json", msg);
        },
      });

      toast.close();
      const uniqueUsersList = deduplicateReporterNames(backupReports.map((r) => r.nama));
      const uniqueUsers = uniqueUsersList.length;
      const totalActivitiesCount = backupReports.reduce((s, r) => s + (r.activities?.length || 0), 0);
      void recordAuditEvent({
        category: "privilege",
        event: "backup.export.json",
        title: "Unduh cadangan perangkat JSON",
        actionType: "export",
        targetDb: "local",
        targetLabel: `${backupReports.length} laporan (${uniqueUsers} petugas)`,
        summary: `Unduh cadangan perangkat JSON: ${backupReports.length} laporan (${totalActivitiesCount} aktivitas, ${uniqueUsers} petugas)`,
        details: {
          reportsCount: backupReports.length,
          totalActivitiesCount,
          usersCount: uniqueUsers,
          userFilter: userFilter || null,
          userNamesSample: uniqueUsersList.slice(0, 15),
          exportedReportsSample: backupReports.slice(0, 15).map((r) => `${r.reportDate} - ${r.nama}`),
        },
      });
      await showSuccess(
        "Unduhan berhasil",
        `Cadangan JSON (${backupReports.length} laporan untuk ${uniqueUsers} petugas) berhasil diunduh.`,
      );
    } catch (err) {
      logSafeError(err, "Dashboard/DeviceBackupJsonExport");
      toast.close();
      await showError(
        "Gagal mengunduh cadangan JSON",
        err instanceof Error
          ? err.message
          : "Terjadi masalah saat membuat file JSON cadangan.",
      );
    } finally {
      setDeviceBackupExporting(false);
    }
  }

  async function handleBulkUploadDeviceBackup(
    backupReports: Report[],
    selectedActivitiesByReportId: Record<string, number[]>,
    conflictResolutions?: Record<string, "overwrite" | "skip">,
    onItemProgress?: (progress: BulkUploadItemProgress) => void,
    onProgressStateChange?: (state: BulkUploadProgressState) => void,
  ): Promise<BulkUploadResult> {
    setDeviceBackupBulkUploading(true);
    const toast = openProgressToast("Upload Cadangan ke Database", [
      { id: "upload", label: "Mengunggah Data Cadangan" },
    ]);

    try {
      const result = await bulkUploadDeviceBackupReportsToDatabase({
        reports: backupReports,
        selectedActivitiesByReportId,
        conflictResolutions,
        onProgress: (progress) => {
          toast.update(
            "upload",
            `${progress.stage} [${progress.current}/${progress.total}] ${progress.reportName || ""} (${progress.reportDate || ""})`,
          );
          onItemProgress?.(progress);
        },
        onProgressStateChange,
      });

      toast.close();

      const writtenReportsCount =
        (result.newReportsCount ?? 0) + (result.updatedReportsCount ?? 0);
      const effectiveWritten =
        writtenReportsCount > 0 || result.skippedReportsCount !== undefined
          ? writtenReportsCount
          : result.uploadedReportsCount;

      await recordAuditEvent({
        category: "privilege",
        event: "backup.upload.database",
        title: "Upload cadangan ke database",
        actionType: "create",
        targetDb: "primary",
        targetLabel: `${effectiveWritten} laporan tertulis (${result.uploadedActivitiesCount} aktivitas)`,
        summary: `Upload cadangan: ${effectiveWritten} laporan tertulis (${result.newReportsCount ?? 0} baru, ${result.updatedReportsCount ?? 0} ditimpa, ${result.skippedReportsCount ?? 0} dilewati), ${result.uploadedActivitiesCount} aktivitas, ${result.uploadedPhotosCount ?? 0} foto${result.errors.length > 0 ? `, ${result.errors.length} gagal` : ""}`,
        details: {
          writtenReportsCount: effectiveWritten,
          newReportsCreated: result.newReportsCount ?? 0,
          existingReportsUpdated: result.updatedReportsCount ?? 0,
          skippedConflictCount: result.skippedReportsCount ?? 0,
          uploadedActivitiesCount: result.uploadedActivitiesCount,
          uploadedPhotosCount: result.uploadedPhotosCount ?? 0,
          failedCount: result.errors.length,
          writtenReportsSample: result.writtenReportsSample || [],
          skippedReportsSample: result.skippedReportsSample || [],
          errorsSample: result.errors.slice(0, 10),
        },
      });

      if (result.uploadedReportsCount > 0) {
        await loadDashboardData();
        await showSuccess(
          "Upload Cadangan Berhasil",
          `Berhasil mengunggah ${result.uploadedReportsCount} laporan (${result.uploadedActivitiesCount} aktivitas) ke database Supabase. Seluruh data lokal & cache perangkat Anda tetap aman tanpa dihapus.`,
        );
      } else if (result.errors.length > 0) {
        await showError(
          "Upload Belum Berhasil",
          result.errors.join("\n"),
        );
      }

      return result;
    } catch (err: any) {
      logSafeError(err, "Dashboard/BulkUploadDeviceBackup");
      toast.close();
      await showError(
        "Gagal Mengunggah Cadangan",
        err?.message || "Terjadi kesalahan saat mengunggah data cadangan ke database.",
      );
      return {
        success: false,
        uploadedReportsCount: 0,
        uploadedActivitiesCount: 0,
        errors: [err?.message || "Kesalahan tak terduga"],
      };
    } finally {
      setDeviceBackupBulkUploading(false);
    }
  }

  async function handlePrint(
    report: Report,
    format?: "a4" | "f4" | "legal" | "letter",
  ) {
    try {
      await printReportDocument(
        report,
        format ?? paperFormat,
        report.id === "preview" ? pendingPhotos : undefined,
      );
      void recordAuditEvent({
        category: "report",
        event: "report.print",
        title: "Cetak dokumen laporan",
        actionType: "export",
        reportId: report.id === "preview" ? null : report.id,
        targetDb: report.databaseAccount === "legacy" ? "legacy" : report.id === "preview" ? "local" : "primary",
        targetLabel: `${report.nama} (${report.reportDate})`,
        reportMeta: {
          id: report.id === "preview" ? null : report.id,
          reporterName: report.nama,
          reportDate: report.reportDate,
          tim: report.tim,
        },
        summary: `Dokumen laporan ${report.nama} tanggal ${report.reportDate} dicetak (${format ?? paperFormat})`,
      });
    } catch (err) {
      logSafeError(err, "Dashboard/Print");
      await showError("Print gagal", "Dokumen belum berhasil dibuka.");
    }
  }

  async function handlePrintAll(
    reports: Report[],
    format?: "a4" | "f4" | "legal" | "letter",
    onProgress?: (step: string, pct: number) => void,
    presentationMode: DocumentPresentationMode = "daily",
    includeDivisionHeadOnLastWeek: boolean = true,
  ) {
    if (!reports || reports.length === 0) {
      await showInfo("Tidak Ada Laporan", "Tidak ada laporan aktif untuk dicetak.");
      return;
    }
    try {
      await printMultipleReportsDocument(
        reports,
        format ?? paperFormat,
        onProgress,
        presentationMode,
        includeDivisionHeadOnLastWeek,
      );
      void recordAuditEvent({
        category: "privilege",
        event: "report.print.batch",
        title: "Cetak massal dokumen laporan",
        actionType: "export",
        targetLabel: `${reports.length} laporan`,
        summary: `Cetak massal ${reports.length} laporan (${presentationMode}, ${format ?? paperFormat})`,
        details: { count: reports.length, presentationMode, format: format ?? paperFormat },
      });
    } catch (err) {
      logSafeError(err, "Dashboard/PrintAll");
      await showError("Print Gagal", "Dokumen belum berhasil diproses untuk dicetak.");
    }
  }

  async function handleSaveAsPdf(report: Report) {
    setPdfExportingReportId(report.id);
    const toast = openProgressToast("Export Dokumen PDF", [
      { id: "images", label: "Optimasi" },
      { id: "render", label: "Render" },
      { id: "download", label: "Unduh" },
    ]);
    try {
      await exportReportAsPdf(
        report,
        paperFormat,
        report.id === "preview" ? pendingPhotos : undefined,
        (stageId, detail) => toast.update(stageId, detail),
      );
      void recordAuditEvent({
        category: "report",
        event: "report.export.pdf",
        title: "Export laporan PDF",
        actionType: "export",
        reportId: report.id === "preview" ? null : report.id,
        targetDb: report.databaseAccount === "legacy" ? "legacy" : report.id === "preview" ? "local" : "primary",
        targetLabel: `${report.nama} (${report.reportDate})`,
        reportMeta: {
          id: report.id === "preview" ? null : report.id,
          reporterName: report.nama,
          reportDate: report.reportDate,
          tim: report.tim,
        },
        summary: `Laporan ${report.nama} tanggal ${report.reportDate} diekspor ke PDF (${paperFormat})`,
      });
      toast.close();
    } catch (err) {
      logSafeError(err, "Dashboard/SaveAsPdf");
      await showError("Save PDF gagal", "Terjadi masalah saat membuat file PDF.");
    } finally {
      setPdfExportingReportId(null);
    }
  }

  async function handleExportLocalDraftPdf(draftId: string) {
    setPdfExportingDraftId(draftId);
    const toast = openProgressToast("Export Dokumen PDF", [
      { id: "images", label: "Optimasi" },
      { id: "render", label: "Render" },
      { id: "download", label: "Unduh" },
    ]);
    let pendingPreviewsToRevoke: PendingPreviewMap | null = null;
    try {
      const localDraft = await loadLocalReportDraft(draftId);
      if (!localDraft) {
        toast.close();
        await showError("Draft tidak ditemukan", "Draft lokal ini sudah tidak tersedia.");
        return;
      }

      const pendingPreviews: PendingPreviewMap = Object.fromEntries(
        Object.entries(localDraft.pendingPhotos).map(([no, files]) => [
          Number(no),
          files.map((file) => ({
            name: file.name,
            url: URL.createObjectURL(file),
          })),
        ]),
      );
      pendingPreviewsToRevoke = pendingPreviews;

      const previewReport = createPreviewReport(localDraft.draft, pendingPreviews);

      await exportReportAsPdf(
        previewReport,
        paperFormat,
        localDraft.pendingPhotos,
        (stageId, detail) => toast.update(stageId, detail),
      );
      void recordAuditEvent({
        category: "report",
        event: "report.export.draft_pdf",
        title: "Export draft lokal ke PDF",
        actionType: "export",
        targetDb: "local",
        targetLabel: `${localDraft.draft.nama || "Draft"} (${localDraft.draft.reportDate})`,
        summary: `Draft lokal milik ${localDraft.draft.nama || "Petugas"} tanggal ${localDraft.draft.reportDate} diekspor ke PDF (${paperFormat})`,
      });
      toast.close();
    } catch (err) {
      logSafeError(err, "Dashboard/ExportLocalDraftPdf");
      toast.close();
      await showError("Download PDF gagal", "Terjadi masalah saat membuat file PDF dari draft.");
    } finally {
      if (pendingPreviewsToRevoke) {
        revokePreviews(pendingPreviewsToRevoke);
      }
      setPdfExportingDraftId(null);
    }
  }

  async function handleUnsupportedMobilePrint() {
    await askAcknowledge(
      "Print belum didukung",
      "Saat ini print tidak didukung pada perangkat mobile.",
      "OK",
    );
  }

  async function saveReport() {
    if (checkReportActionsBlocked()) {
      await notifyReportActionsBlocked();
      return;
    }
    const validationError = validateDraftBeforeDatabaseSave(
      draft,
      pendingPhotos,
      Boolean(adminSession) || reportRules.allowAnyReportDate,
    );
    if (validationError) {
      await showError(
        validationError.startsWith("Lengkapi Aktivitas")
          ? "Data belum lengkap"
          : validationError.includes("jam")
            ? "Jam belum valid"
            : validationError.includes("hari berjalan")
              ? "Tanggal belum diizinkan"
              : "Nama belum diisi",
        validationError,
      );
      return;
    }

    const sourceReport = resolveSaveTargetReport(loadedSearchReportId, draft);
    const conflictingDatabaseReport = findConflictingDatabaseReportForDraft(
      draft,
      loadedSearchReportId,
    );
    if (sourceReport && conflictingDatabaseReport) {
      const overwrite = await askConfirmation(
        "Timpa laporan yang sudah ada?",
        `Sudah ada laporan ${conflictingDatabaseReport.report.nama} pada ${conflictingDatabaseReport.report.tanggal}. Data lama akan dihapus dan diganti dengan data baru.`,
        "Timpa & Simpan",
      );
      if (!overwrite) return;
      // Delete the conflicting report before saving
      try {
        await deleteReportFromDatabase(conflictingDatabaseReport.report);
        const currentCached = loadCachedReports();
        saveCachedReports(currentCached.filter(r => r.id !== conflictingDatabaseReport.report.id));
      } catch (err) {
        logSafeError(err, "Dashboard/OverwriteConflict");
        await showError("Gagal menghapus laporan lama", "Tidak bisa menimpa. Coba lagi nanti.");
        return;
      }
    }

    const activeTeamList =
      teamTypesRef.current.length > 0
        ? teamTypesRef.current
        : loadCachedTeamTypes<TeamType[]>();
    const teamCheck = resolveReporterTeam({
      reporterName: draft.nama,
      reports: reportsRef.current,
      reporterProfiles,
      userSession,
      teamTypes: activeTeamList,
    });
    const currentNormalizedTeam = normalizeTeamCode(draft.tim, activeTeamList);
    let draftToSave = draft;
    let confirmApproved = false;

    if (
      teamCheck.expectedTeamForCheck &&
      currentNormalizedTeam !== teamCheck.expectedTeamForCheck
    ) {
      const mismatchChoice = await askTeamMismatchConfirmation({
        reporterName: draft.nama.trim(),
        currentTeamLabel: getTeamDisplayName(draft.tim, activeTeamList),
        expectedTeamLabel: getTeamDisplayName(
          teamCheck.expectedTeamForCheck,
          activeTeamList,
        ),
        reason: teamCheck.checkReason,
      });

      if (mismatchChoice === "cancel") {
        return;
      }

      if (mismatchChoice === "use-expected") {
        const patch = buildCoordinatorPatchForTeam(
          teamCheck.expectedTeamForCheck,
          activeTeamList,
          activeReportTemplateConfig,
          draft.reportDate,
        );
        draftToSave = normalizeDraft({ ...draft, ...patch });
        setDraft(draftToSave);
      }

      confirmApproved = true;
    }

    if (
      confirmApproved ||
      (await askConfirmation(
        duplicateReport ? "Perbarui laporan?" : "Simpan laporan?",
        duplicateReport
          ? "Laporan sudah ada dan akan diperbarui."
          : "Laporan akan disimpan ke database.",
        duplicateReport ? "Perbarui" : "Simpan",
      ))
    ) {
      setSubmitting(true);
      const toast = openProgressToast("Menyimpan laporan", [{ id: "prepare", label: "Menyiapkan" }, { id: "activities", label: "Menyimpan" }, { id: "photos", label: "Memproses" }, { id: "finalize", label: "Finalisasi" }]);
      let slowPromptResolved = false;
      const slowSaveTimer = window.setTimeout(() => {
        if (slowPromptResolved) {
          return;
        }
        slowPromptResolved = true;
        void askSlowSaveFallback().then(async (choice) => {
          if (choice === "save-local") {
            await persistCurrentAsLocalDraft({ showToast: true });
          } else {
            // Pengguna memilih tetap menunggu: pastikan spin loading progress toast tetap tampil
            toast.resume();
          }
        });
      }, SLOW_SAVE_PROMPT_DELAY_MS);
      try {
        const submittedDate = draftToSave.reportDate;
        await saveReportToDatabase(
          draftToSave,
          pendingPhotos,
          sourceReport ?? duplicateReport,
          reportRules,
          (s, d) => toast.update(s, d),
        );
        window.clearTimeout(slowSaveTimer);
        slowPromptResolved = true;
        closeSlowSaveFallback();
        toast.close();
        await loadDashboardData();
        setDeviceSubmittedNames(pushDeviceSubmittedName(draftToSave.nama));

        const canPickAnyDate =
          OFFLINE_EMERGENCY_MODE.forceAllowAnyReportDate ||
          Boolean(adminSession) ||
          (rulesLoaded && reportRules.allowAnyReportDate);

        const nextDate = canPickAnyDate
          ? getNextWorkDay(submittedDate)
          : getWitaToday();

        resetDraftState(nextDate);
        scrollFormToTop();

        await showSuccess(
          "Laporan tersimpan",
          isWitaFriday(submittedDate)
            ? "Terima kasih, sampai jumpa hari senin."
            : "Terima kasih, sampai jumpa besok.",
        );
      } catch (err) {
        window.clearTimeout(slowSaveTimer);
        slowPromptResolved = true;
        closeSlowSaveFallback();
        logSafeError(err, "Dashboard/SaveReport");
        toast.close();
        const errContext = resolveSaveErrorContext(err);
        const saveLocal = await askConfirmation(
          errContext.title,
          errContext.text,
          errContext.confirmText,
          {
            icon: errContext.icon,
            html: errContext.html,
          },
        );
        if (saveLocal) {
          await persistCurrentAsLocalDraft({ showToast: true });
        } else {
          await showError(
            "Laporan Belum Tersimpan",
            errContext.explanation || "Laporan belum terkirim ke server pusat. Data ketikan Anda masih tetap ada di form.",
          );
        }
      } finally {
        window.clearTimeout(slowSaveTimer);
        setSubmitting(false);
      }
    }
  }

  async function handleDeleteReport(report: Report) {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    if (await askConfirmation("Hapus laporan?", `Laporan ${report.nama} akan dihapus permanen.`, "Hapus laporan")) {
      setSubmitting(true);
      try {
        if (report.source !== "local") {
          await deleteReportFromDatabase(report);
        }
        const currentCached = loadCachedReports();
        saveCachedReports(currentCached.filter(r => r.id !== report.id));
        if (loadedSearchReportId === report.id) resetDraftState();
        await loadDashboardData();
        await showSuccess("Laporan dihapus", "Data sudah dihapus.");
      } catch (err) { logSafeError(err, "Dashboard/DeleteReport"); await showError("Hapus gagal", "Laporan belum berhasil dihapus."); }
      finally { setSubmitting(false); }
    }
  }

  async function handleAdminDirectDeleteReport(report: Report) {
    if (!adminSession) {
      await showError("Akses admin diperlukan", "Silakan login admin.");
      return;
    }
    setSubmitting(true);
    try {
      if (report.source !== "local") {
        await deleteReportFromDatabase(report);
      }
      const currentCached = loadCachedReports();
      saveCachedReports(currentCached.filter(r => r.id !== report.id));
      if (loadedSearchReportId === report.id) resetDraftState();
      await loadDashboardData();
      await showSuccess("Laporan dihapus", `Laporan ${report.nama} (${report.reportDate}) berhasil dihapus.`);
    } catch (err) {
      logSafeError(err, "Dashboard/DeleteReport");
      await showError("Hapus gagal", "Laporan belum berhasil dihapus.");
      throw err;
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRenameReporterProfile(reporter: ReporterDirectoryProfile, nextPassword?: string) {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    const nextName = formatReporterNameForDatabase(adminReporterDraftNames[reporter.id] ?? reporter.fullName);
    if (!nextName) { await showError("Nama belum valid", "Nama tidak boleh kosong."); return; }
    
    const nextPass = nextPassword || reporter.password || "123123123";
    const nameChanged = nextName !== reporter.fullName;
    const passChanged = nextPassword !== undefined && nextPassword !== reporter.password;

    if (!nameChanged && !passChanged) { await showInfo("Tidak ada perubahan", "Nama dan password belum berubah."); return; }

    if (await askConfirmation("Ubah data pengguna?", `Profil ${reporter.fullName} akan diperbarui.`, "Simpan perubahan")) {
      setAdminSubmitting(true);
      setAdminActiveAction("rename-reporter");
      setAdminActiveItemId(reporter.id);
      try {
        await updateReporterProfile(reporter.id, nextName, nextPass, {
          primaryId: reporter.primaryId,
          legacyId: reporter.legacyId,
          oldName: reporter.fullName,
        });
        if (nameChanged) {
          if (isSameReporterName(draft.nama, reporter.fullName)) {
            setDraft((current) => normalizeDraft({ ...current, nama: nextName }));
          }
        }
        await loadDashboardData();
        await showSuccess("Profil disimpan", "Data pengguna sudah diperbarui.");
      } catch (err) { console.error(err); await showError("Rename gagal", "Gagal mengubah profil."); }
      finally { setAdminSubmitting(false); setAdminActiveAction(null); setAdminActiveItemId(null); }
    }
  }

  async function handleDeleteReporterTrace(
    reporter: ReporterDirectoryProfile,
    adminPasswordInput?: string,
  ) {
    if (!adminSession) {
      await showError("Akses admin diperlukan", "Silakan login admin.");
      return;
    }

    // If no password was provided directly, ask for confirmation
    if (
      !adminPasswordInput &&
      !(await askConfirmation(
        "Hapus jejak pengguna?",
        `Data ${reporter.fullName} akan dihapus permanen.`,
        "Hapus permanen",
      ))
    ) {
      return;
    }

    setAdminSubmitting(true);
    setAdminActiveAction("delete-reporter");
    setAdminActiveItemId(reporter.id);
    try {
      // Authenticate both database clients if password was provided to ensure RLS permissions
      if (adminPasswordInput && adminSession.user?.email) {
        const email = adminSession.user.email;
        if (supabase) {
          const { error: priAuthErr } = await supabase.auth.signInWithPassword({
            email,
            password: adminPasswordInput,
          });
          if (priAuthErr) {
            throw new Error(`Password administrator salah: ${priAuthErr.message}`);
          }
        }
        if (legacySupabase) {
          await legacySupabase.auth
            .signInWithPassword({
              email,
              password: adminPasswordInput,
            })
            .catch((err) => {
              logSafeError(err, "Dashboard/DeleteReporterTraceLegacyAuth");
            });
        }
      }

      await deleteReporterDirectoryTrace(reporter.id, reporter.fullName, {
        primaryId: reporter.primaryId,
        legacyId: reporter.legacyId,
      });

      if (isSameReporterName(draft.nama, reporter.fullName)) resetDraftState();
      await loadDashboardData();
      await showSuccess(
        "Jejak Berhasil Dihapus",
        `Seluruh data, laporan, dan akun ${reporter.fullName} telah dihapus permanen.`,
      );
    } catch (err: any) {
      console.error(err);
      await showError("Hapus Gagal", err.message || "Gagal menghapus jejak.");
      throw err;
    } finally {
      setAdminSubmitting(false);
      setAdminActiveAction(null);
      setAdminActiveItemId(null);
    }
  }

  async function handleAdminLogin() {
    if (!adminEmail.trim() || !adminPassword) { await showError("Data tidak lengkap", "Email and password wajib diisi."); return; }
    setAdminSubmitting(true);
    setAdminActiveAction("login");
    try {
      const sess = await signInAdminAccount(adminEmail, adminPassword);
      adminSessionRef.current = sess;
      setAdminSession(sess);
      if (typeof window !== "undefined") {
        window.localStorage.setItem("silahar:admin-session-active", "true");
      }
      setAdminEmail(""); 
      setAdminPassword("");
      await loadDashboardData({ includeAllDatabases: true });
      await showSuccess("Login berhasil", `Selamat datang, ${sess.profile.fullName}.`);
    } catch (err) { logSafeError(err, "Dashboard/AdminLogin"); await showError("Login gagal", "Periksa email and password."); }
    finally { setAdminSubmitting(false); setAdminActiveAction(null); }
  }

  async function handleAdminLogout() {
    if (!(await askConfirmation("Keluar Sesi Admin?", "Apakah Anda yakin ingin keluar dari sesi administrator?", "Ya, Keluar"))) {
      return;
    }
    setAdminSubmitting(true);
    setAdminActiveAction("logout");
    try {
      adminSessionRef.current = null;
      await signOutAdminAccount();
      setAdminSession(null);
      if (typeof window !== "undefined") {
        window.localStorage.removeItem("silahar:admin-session-active");
      }
      await loadDashboardData({ includeAllDatabases: false });
      await showSuccess("Logout berhasil", "Sesi ditutup.");
    }
    catch (err) { logSafeError(err, "Dashboard/AdminLogout"); await showError("Logout gagal", "Sesi belum ditutup."); }
    finally { setAdminSubmitting(false); setAdminActiveAction(null); }
  }

  async function handleUserLogin(name: string, pass: string) {
    if (!name.trim() || !pass) {
      await showError("Data tidak lengkap", "Nama dan password wajib diisi.");
      return;
    }

    // Use canonical name to prevent case mismatch
    const canonicalName = resolveCanonicalName(name, reporterNamesRef.current);

    // Guard: If there is an active session for a DIFFERENT user, ask for confirmation before switching
    if (userSession && !isSameReporterName(userSession.fullName, canonicalName)) {
      const confirmSwitch = await askConfirmation(
        "Ganti Sesi Pengguna?",
        `Saat ini sedang ada sesi aktif milik "${userSession.fullName}". Melanjutkan akan menggantikan sesi tersebut. Data draft yang belum disimpan bisa hilang.`,
        "Ya, Ganti Sesi",
      );
      if (!confirmSwitch) return;
    }

    setUserSubmitting(true);
    try {
      let profile: ReporterDirectoryProfile | null = null;
      try {
        profile = await authenticateReporter(canonicalName, pass);
      } catch (authErr) {
        logSafeError(authErr, "Dashboard/AuthReporter");
      }

      // Jika autentikasi DB belum berhasil (misal: password di DB berbeda atau DB baru),
      // periksa apakah user aktif di perangkat memiliki nama yang sama.
      // Jika namanya sama, pertahankan sesi login tanpa mengeluarkan user.
      if (!profile) {
        const storedSession = typeof window !== "undefined" ? window.localStorage.getItem("silahar:user-session") : null;
        let parsedSession: ReporterDirectoryProfile | null = null;
        if (storedSession) {
          try {
            parsedSession = JSON.parse(storedSession);
          } catch {}
        }

        const activeSession = userSession || parsedSession;
        if (activeSession && isSameReporterName(activeSession.fullName, canonicalName)) {
          setUserSession(activeSession);
          setDraft((current) => normalizeDraft({ ...current, nama: activeSession.fullName }));
          if (checkReportActionsBlocked()) {
            setViewRaw("history");
            blockedEntryNoticeShownRef.current = true;
            await notifyReportActionsBlocked();
          } else {
            setViewRaw("entry");
            await showSuccess("Sesi Aktif", `Sesi Anda tetap aktif sebagai ${activeSession.fullName}.`);
          }
          return;
        }

        throw new Error("Nama petugas atau password salah.");
      }

      setUserSession(profile);
      if (typeof window !== "undefined") {
        window.localStorage.setItem("silahar:user-session", JSON.stringify(profile));
        window.localStorage.setItem("silahar:last-login-username", profile.fullName);
      }
      const resolvedOnLogin = resolveReporterTeam({
        reporterName: profile.fullName,
        reports: reportsRef.current,
        reporterProfiles,
        userSession: profile,
        teamTypes:
          teamTypesRef.current.length > 0
            ? teamTypesRef.current
            : loadCachedTeamTypes<TeamType[]>(),
      }).registeredTeam;
      setDraft((current) => {
        if (
          resolvedOnLogin &&
          !hasMeaningfulDraft(current) &&
          !loadedSearchReportId &&
          !loadedLocalDraftId
        ) {
          const patch = buildCoordinatorPatchForTeam(
            resolvedOnLogin,
            teamTypesRef.current.length > 0
              ? teamTypesRef.current
              : loadCachedTeamTypes<TeamType[]>(),
            activeReportTemplateConfig,
            current.reportDate,
          );
          return normalizeDraft({ ...current, nama: profile.fullName, ...patch });
        }
        return normalizeDraft({ ...current, nama: profile.fullName });
      });
      if (checkReportActionsBlocked()) {
        setViewRaw("history");
        blockedEntryNoticeShownRef.current = true;
        await notifyReportActionsBlocked();
      } else {
        setViewRaw("entry");
        await showSuccess("Login Berhasil", `Selamat datang, ${profile.fullName}!`);
      }
    } catch (err: any) {
      await showError("Login Gagal", err.message || "Terjadi kesalahan.");
    } finally {
      setUserSubmitting(false);
    }
  }

  async function handleUserRegister(name: string, pass: string) {
    if (!name.trim() || !pass) {
      await showError("Data tidak lengkap", "Nama dan password wajib diisi.");
      return;
    }

    // Guard: reject if name already exists (case-insensitive)
    const existingName = resolveCanonicalName(name, reporterNamesRef.current);
    if (reporterNamesRef.current.some(n => isSameReporterName(n, name))) {
      await showError(
        "Nama Sudah Terdaftar",
        `Nama "${existingName}" sudah terdaftar di sistem. Silakan gunakan tab 'Masuk Petugas'.`
      );
      return;
    }

    setUserSubmitting(true);
    try {
      const profile = await registerReporter(name, pass);
      setUserSession(profile);
      if (typeof window !== "undefined") {
        window.localStorage.setItem("silahar:user-session", JSON.stringify(profile));
        window.localStorage.setItem("silahar:last-login-username", profile.fullName);
      }
      setDraft((current) => normalizeDraft({ ...current, nama: profile.fullName }));
      if (checkReportActionsBlocked()) {
        setViewRaw("history");
        blockedEntryNoticeShownRef.current = true;
        await notifyReportActionsBlocked();
      } else {
        setViewRaw("entry");
        await showSuccess("Pendaftaran Berhasil", `Akun baru ${profile.fullName} telah terdaftar dan login otomatis.`);
      }
    } catch (err: any) {
      await showError("Pendaftaran Gagal", err.message || "Terjadi kesalahan.");
    } finally {
      setUserSubmitting(false);
    }
  }

  async function handleUserLogout() {
    if (!(await askConfirmation("Keluar Sesi?", "Apakah Anda yakin ingin keluar dari sesi petugas?", "Ya, Keluar"))) {
      return;
    }
    const previousUser = userSession;
    setUserSession(null);
    if (typeof window !== "undefined") {
      window.localStorage.removeItem("silahar:user-session");
    }
    setDraft((current) => normalizeDraft({ ...current, nama: "" }));
    setViewRaw(checkReportActionsBlocked() ? "history" : "entry");
    if (previousUser?.fullName) {
      void recordAuditEvent({
        category: "user",
        event: "user.logout",
        title: "Petugas logout",
        actionType: "update",
        targetLabel: previousUser.fullName,
        summary: `Petugas ${previousUser.fullName} keluar dari sesi`,
        actor: {
          role: "user",
          label: previousUser.fullName,
          userName: previousUser.fullName,
        },
      });
    }
    await showSuccess("Logout Berhasil", "Sesi Anda telah ditutup.");
  }

  async function handleUserUpdateProfile(
    nextName: string,
    nextPass: string,
    nextTeam?: string | null,
  ) {
    if (!userSession) return;
    if (!nextName.trim() || !nextPass) {
      await showError("Data tidak lengkap", "Nama dan password tidak boleh kosong.");
      return;
    }
    setUserSubmitting(true);
    try {
      const matchingProfile = reporterProfiles.find((p) =>
        isSameReporterName(p.fullName, userSession.fullName),
      );
      const resolvedPrimaryId =
        userSession.primaryId || matchingProfile?.primaryId || null;
      const shouldUpdateIdentity =
        nextName.trim() !== userSession.fullName.trim() ||
        nextPass !== userSession.password;

      if (shouldUpdateIdentity) {
        await updateReporterProfile(userSession.id, nextName, nextPass, {
          primaryId: resolvedPrimaryId,
          oldName: userSession.fullName,
        });
      }

      const activeTeamList =
        teamTypesRef.current.length > 0
          ? teamTypesRef.current
          : loadCachedTeamTypes<TeamType[]>();
      const normalizedTeam =
        nextTeam !== undefined
          ? normalizeTeamCode(nextTeam, activeTeamList) || null
          : userSession.unitName ?? null;

      if (nextTeam !== undefined) {
        setLocalUserTeamOverride(userSession.id, normalizedTeam);
        await updateReporterTeam(userSession.id, normalizedTeam, {
          primaryId: resolvedPrimaryId,
          fullName: nextName,
        });
      }

      const updatedProfile: ReporterDirectoryProfile = {
        ...userSession,
        id: resolvedPrimaryId || userSession.id,
        primaryId: resolvedPrimaryId ?? userSession.primaryId,
        fullName: nextName,
        password: nextPass,
        unitName: normalizedTeam,
      };
      userSessionRef.current = updatedProfile;
      setUserSession(updatedProfile);
      if (typeof window !== "undefined") {
        window.localStorage.setItem("silahar:user-session", JSON.stringify(updatedProfile));
      }
      setDraft((current) => {
        if (
          normalizedTeam &&
          !hasMeaningfulDraft(current) &&
          !loadedSearchReportId &&
          !loadedLocalDraftId
        ) {
          const patch = buildCoordinatorPatchForTeam(
            normalizedTeam,
            activeTeamList,
            activeReportTemplateConfig,
            current.reportDate,
          );
          return normalizeDraft({ ...current, nama: nextName, ...patch });
        }
        return normalizeDraft({ ...current, nama: nextName });
      });
      await loadDashboardData();
      await showSuccess("Profil Diperbarui", "Profil akun, password, dan tim Anda berhasil disimpan.");
    } catch (err: any) {
      await showError("Gagal Memperbarui Profil", err.message || "Terjadi kesalahan.");
    } finally {
      setUserSubmitting(false);
    }
  }

  function changeAdminRule<K extends keyof ReportRules>(key: K, value: ReportRules[K]) {
    setAdminRuleDraft(c => ({ ...c, [key]: value }));
  }

  function changeAdminReporterDraftName(reporterId: string, value: string) {
    setAdminReporterDraftNames(c => ({ ...c, [reporterId]: value }));
  }

  async function handleSaveAdminRules() {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    setAdminSubmitting(true);
    setAdminActiveAction("save-rules");
    try {
      const saved = await saveReportRulesToDatabase(adminRuleDraft);
      setReportRules(saved);
      setAdminRuleDraft(saved);
      await showSuccess("Rules tersimpan", "Pengaturan diperbarui.");
    } catch (err) { logSafeError(err, "Dashboard/SaveRules"); await showError("Simpan rules gagal", "Gagal menyimpan rules."); }
    finally { setAdminSubmitting(false); setAdminActiveAction(null); }
  }

  function changeExcelTemplateDraft<K extends keyof ExcelTemplateUploadDraft>(key: K, value: ExcelTemplateUploadDraft[K]) {
    setExcelTemplateDraft(c => {
      const n = { ...c, [key]: value };
      if (key === "cacheVersion" || key === "templateDate") {
        const auto = buildAutoExcelTemplateName(c.cacheVersion, c.templateDate);
        if (c.templateName.trim() === "" || c.templateName === auto) {
          n.templateName = buildAutoExcelTemplateName(key === "cacheVersion" ? String(value) : c.cacheVersion, key === "templateDate" ? String(value) : c.templateDate);
        }
      }
      return n;
    });
  }

  function clearExcelTemplateDraftName() { setExcelTemplateDraft(c => ({ ...c, templateName: "" })); }
  function selectExcelTemplateFile(f: File | null) { setSelectedExcelTemplateFile(f); }

  function changeAdminExcelTemplateDraft<K extends keyof ExcelTemplateUploadDraft>(id: string, key: K, value: ExcelTemplateUploadDraft[K]) {
    setAdminExcelTemplateDrafts(c => {
      const d = c[id];
      if (!d) return c;
      return { ...c, [id]: { ...d, [key]: value }};
    });
  }

  async function handleUploadExcelTemplate() {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    if (!selectedExcelTemplateFile) { await showError("File belum dipilih", "Pilih file .xlsx."); return; }
    setExcelTemplateUploading(true);
    try {
      await uploadExcelReportTemplate(selectedExcelTemplateFile, excelTemplateDraft.templateName || buildAutoExcelTemplateName(excelTemplateDraft.cacheVersion, excelTemplateDraft.templateDate), excelTemplateDraft.cacheVersion);
      setExcelTemplateDraft(c => ({ ...c, templateName: buildAutoExcelTemplateName(c.cacheVersion, c.templateDate) }));
      setSelectedExcelTemplateFile(null);
      await loadDashboardData();
      await showSuccess("Template tersimpan", "Berhasil diupload.");
    } catch (err) { logSafeError(err, "Dashboard/UploadExcel"); await showError("Upload gagal", "Gagal mengupload template."); }
    finally { setExcelTemplateUploading(false); }
  }

  async function handleActivateExcelTemplate(id: string) {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    setAdminSubmitting(true);
    setAdminActiveAction("activate-excel-template");
    setAdminActiveItemId(id);
    try { await activateExcelReportTemplate(id); await loadDashboardData(); await showSuccess("Template aktif", "Berhasil diaktifkan."); }
    catch (err) { logSafeError(err, "Dashboard/ActivateExcel"); await showError("Aktivasi gagal", "Gagal mengaktifkan template."); }
    finally { setAdminSubmitting(false); setAdminActiveAction(null); setAdminActiveItemId(null); }
  }

  async function handleRenameExcelTemplate(template: ExcelReportTemplate) {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    const d = adminExcelTemplateDrafts[template.id] ?? { templateName: template.templateName, templateDate: template.createdAt.slice(0, 10), cacheVersion: template.cacheVersion };
    const name = d.templateName.trim();
    const ver = d.cacheVersion.trim() || "v1";
    if (name === template.templateName && ver === template.cacheVersion) { await showInfo("Tidak ada perubahan", "Metadata belum berubah."); return; }
    setAdminSubmitting(true);
    setAdminActiveAction("rename-excel-template");
    setAdminActiveItemId(template.id);
    try { await updateExcelReportTemplateMetadata(template.id, name, ver); await loadDashboardData(); await showSuccess("Template diperbarui", "Berhasil disimpan."); }
    catch (err) { logSafeError(err, "Dashboard/RenameExcel"); await showError("Simpan gagal", "Gagal menyimpan metadata."); }
    finally { setAdminSubmitting(false); setAdminActiveAction(null); setAdminActiveItemId(null); }
  }

  async function handleDeleteExcelTemplate(template: ExcelReportTemplate) {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    if (await askConfirmation("Hapus template?", `Template ${template.templateName} akan dihapus permanently.`, "Hapus template")) {
      setAdminSubmitting(true);
      setAdminActiveAction("delete-excel-template");
      setAdminActiveItemId(template.id);
      try { await deleteExcelReportTemplate(template); await loadDashboardData(); await showSuccess("Template dihapus", "Berhasil dihapus."); }
      catch (err) { logSafeError(err, "Dashboard/DeleteExcel"); await showError("Hapus gagal", "Gagal menghapus template."); }
      finally { setAdminSubmitting(false); setAdminActiveAction(null); setAdminActiveItemId(null); }
    }
  }

  function changeAdminTemplateApproverDraft<K extends keyof ReportTemplateApproverDraft>(role: ReportTemplateApproverRole, key: K, value: ReportTemplateApproverDraft[K]) {
    setAdminTemplateApproverDrafts(c => ({ ...c, [role]: { ...c[role], [key]: (typeof value === "string" && key !== "signatureUrl") ? value.toUpperCase() : value }}));
  }

  async function handleSaveTemplateApproverDefaults(
    overrideDrafts?: Record<ReportTemplateApproverRole, ReportTemplateApproverDraft>,
  ) {
    if (!adminSession || !activeReportTemplateConfig) { await showError("Error", "Missing session or config."); return; }
    setAdminSubmitting(true);
    setAdminActiveAction("save-template-approvers");
    try {
      const draftsToSave = overrideDrafts ?? adminTemplateApproverDrafts;
      const next = await saveTemplateApproverDefaults(activeReportTemplateConfig.id, draftsToSave);
      setActiveReportTemplateConfig(next);
      setAdminTemplateApproverDrafts(createDefaultApproverDraftMap(next));
      setDraft(c => (hasMeaningfulDraft(c) || c.nama.trim()) ? {
        ...c,
        approverCoordinatorSignatureUrl:
          c.approverCoordinatorSignatureUrl ||
          getTemplateApproverByRole(
            next,
            `coordinator_team_${(c.tim || "PUSDALOPS").toLowerCase()}` as any,
          )?.signatureUrl ||
          "",
        approverDivisionHeadSignatureUrl:
          getTemplateApproverByRole(next, "division_head")?.signatureUrl ||
          c.approverDivisionHeadSignatureUrl ||
          "",
      } : createEmptyDraft(next));
      await loadDashboardData();
      await showSuccess("Pejabat diperbarui", "Berhasil disimpan.");
    } catch (err) { logSafeError(err, "Dashboard/SaveApprovers"); await showError("Simpan gagal", "Gagal menyimpan pejabat."); }
    finally { setAdminSubmitting(false); setAdminActiveAction(null); }
  }

  async function handleSaveHeaderLines(headerLines: string[]) {
    if (!adminSession || !activeReportTemplateConfig) {
      await showError("Akses Admin", "Sesi admin atau template aktif tidak ditemukan.");
      return;
    }
    setAdminSubmitting(true);
    setAdminActiveAction("save-header-lines" as any);
    try {
      const next = await saveCustomHeaderLines(
        activeReportTemplateConfig.id,
        headerLines,
      );
      setActiveReportTemplateConfig(next);
      if (next.headerLines && next.headerLines.length > 0) {
        setAdminHeaderLinesDraft(next.headerLines);
      }
      await loadDashboardData();
      await showSuccess(
        "Kop Laporan Diperbarui",
        "Header/Kop dokumen laporan berhasil disimpan ke database.",
      );
    } catch (err: any) {
      logSafeError(err, "Dashboard/SaveHeaderLines");
      await showError("Simpan Gagal", err.message || "Gagal menyimpan Kop laporan.");
    } finally {
      setAdminSubmitting(false);
      setAdminActiveAction(null);
    }
  }

  function changeNotificationSettings<K extends keyof NotificationSettings>(key: K, value: NotificationSettings[K]) {
    setNotificationSettings(c => ({ ...c, [key]: value }));
  }

  async function handleSaveNotificationSettings() {
    if (!adminSession) { await showError("Akses admin diperlukan", "Silakan login admin."); return; }
    setAdminSubmitting(true);
    setAdminActiveAction("save-notification-settings");
    try {
      const next = await saveNotificationSettingsToDatabase(notificationSettings);
      setNotificationSettings(next);
      setRuntimeNotificationSettings(next);
      persistNotificationSettings(next);
      await showSuccess("Notifikasi diperbarui", "Berhasil disimpan.");
    } catch (err) { logSafeError(err, "Dashboard/SaveNotification"); await showError("Simpan gagal", "Gagal menyimpan notifikasi."); }
    finally { setAdminSubmitting(false); setAdminActiveAction(null); }
  }

  async function handleReloadDashboardData() { await loadDashboardData(); }

  return {
    view, setView: navigateToView, isReportActionsBlocked, notifyReportActionsBlocked,
    paperFormat, setPaperFormat, draft, reports, reporterProfiles, teamTypes,
    activeReportTemplateConfig, notificationSettings, excelTemplates, activeExcelTemplate,
    excelTemplateDraft, selectedExcelTemplateFileName: selectedExcelTemplateFile?.name ?? "",
    adminExcelTemplateDrafts, excelTemplateUploading, excelExportingReportId, pdfExportingReportId, pdfExportingDraftId, bulkExporting, deviceBackupExporting, deviceBackupBulkUploading, editLoadingReportId,
    savedNames: deviceSubmittedNames, reporterNames, historyName, setHistoryName,
    historyDate, setHistoryDate, searchName, setSearchName, searchDate, setSearchDate,
    loading, submitting, pendingPreviews, similarName, nameCheckLoading, nameExistsInDirectory,
    reportRules, userSession, userAuthLoading, userSubmitting, adminSession, adminEmail, setAdminEmail, adminPassword, setAdminPassword,
    adminAuthLoading, adminSubmitting, adminActiveAction, adminActiveItemId, adminRuleDraft,
    adminHeaderLinesDraft, setAdminHeaderLinesDraft, handleSaveHeaderLines,
    adminTemplateApproverDrafts, adminReporterDraftNames,
    canUseAnyReportDate:
      OFFLINE_EMERGENCY_MODE.forceAllowAnyReportDate ||
      Boolean(adminSession) ||
      (rulesLoaded && reportRules.allowAnyReportDate),
    canManageReports: Boolean(adminSession),
    duplicateReport, activityTimeIssues, activityCompletionStates, preview, historyResults,
    historyLocalDrafts, searchResult, searchResultLoaded, searchResultCanReload, searchResultNeedsReload, statusRows,
    hasDraftContent, draftSavedAt, draftCacheStatus, searchOpen, setSearchOpen,
    savedLocalDrafts, localDraftsLoading, showDraftsModal, setShowDraftsModal,
    localDraftCount, queuedLocalDraftCount, activeLocalDraftId, loadedLocalDraftId, loadedLocalDraftSummary,
    showRenameOverwriteWarning, renameOverwriteWarningKey,
    change, changeActivity, addActivity, removeActivity, moveActivity, setActivityFiles, clearActivityFiles,
    restoreActivityFiles, editableOriginalPhotos, handleDeleteReport, handleAdminDirectDeleteReport, handleLoadEdit,
    handleResetDraft, handleReloadDashboardData, handleExport, handleBulkExport, handleDownloadDeviceBackupExcel, handleDownloadDeviceBackupJson, handleBulkUploadDeviceBackup, handlePrint, handlePrintAll, handleSaveAsPdf, handleExportLocalDraftPdf, handleUnsupportedMobilePrint, saveReport,
    persistCurrentAsLocalDraft, handleLoadLocalDraft, handleDeleteLocalDraft,
    handleQueueLocalDraftUpload, openSavedDraftHistory,
    handleRemoveSavedName, changeAdminRule, changeNotificationSettings,
    changeAdminTemplateApproverDraft, changeExcelTemplateDraft, clearExcelTemplateDraftName,
    selectExcelTemplateFile, changeAdminExcelTemplateDraft, changeAdminReporterDraftName,
    handleAdminLogin, handleAdminLogout, handleUserLogin, handleUserRegister, handleUserLogout, handleUserUpdateProfile,
    handleDeleteReporterTrace, handleUploadExcelTemplate,
    handleActivateExcelTemplate, handleRenameExcelTemplate, handleDeleteExcelTemplate,
    handleRenameReporterProfile, handleSaveAdminRules, handleSaveTemplateApproverDefaults,
    handleSaveNotificationSettings, isEditLoading: editLoadingReportId !== null,
  };
}
