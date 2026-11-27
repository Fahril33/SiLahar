import { useEffect, useMemo, useRef, useState, ReactNode } from "react";
import { motion } from "framer-motion";
import { useMediaQuery } from "../hooks/use-media-query";
import { formatWitaDateTime } from "../lib/time";
import { getHolidayInfo } from "../lib/holidays";
import { OFFLINE_EMERGENCY_MODE } from "../config/app-mode";
import { supabase } from "../lib/supabase";
import type { ReportRules } from "../types/report-rules";
import type { LocalReportDraftSummary } from "../types/local-draft";
import type { DraftReport, Report, ReporterDirectoryProfile } from "../types/report";
import type { TeamType } from "../types/team-type";
import { fetchTeamTypes, getHeaderLinesForTeam } from "../lib/report-template-service";
import { AnchoredInlineWarning } from "./anchored-inline-warning";
import { AutocompleteInput } from "./autocomplete-input";
import { DeviceNameHistory } from "./device-name-history";
import { FileUploadInput } from "./file-upload-input";
import {
  ReportPdfDocument,
  extractReportPreviewPhotos,
} from "./report-pdf-document";
import { ReportPhotoPopover } from "./report-photo-popover";
import {
  getTeamDisplayName,
  getTeamOptions,
  normalizeTeamCode,
  resolveReporterTeam,
} from "../lib/reporter-team-utils";
import { extractImageFilesFromClipboard } from "../lib/image-optimizer";
import pdfStyles from "../styles/report-pdf.css?inline";

const inputClassName = "field-input";
const textareaClassName = "field-textarea";
const eyebrowClassName =
  "text-[11px] font-semibold uppercase tracking-[0.24em] text-[var(--text-muted)]";

type PendingPreviewMap = Record<number, Array<{ name: string; url: string }>>;

type PreviewSettingsSection = "header" | "content";

type ReportPreviewSettings = {
  headerFontSize: number;
  headerMarginBottom: number;
  contentFontFamily: string;
  contentFontSize: number;
  contentLineHeight: number;
  contentPaddingTop: number;
  contentPaddingRight: number;
  contentPaddingBottom: number;
  contentPaddingLeft: number;
};

type PreviewSettingConfig = {
  key: PreviewNumericSettingKey;
  label: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  section: PreviewSettingsSection;
};

type PreviewNumericSettingKey = Exclude<
  keyof ReportPreviewSettings,
  "contentFontFamily"
>;

const defaultReportPreviewSettings: ReportPreviewSettings = {
  headerFontSize: 11,
  headerMarginBottom: 25,
  contentFontFamily: "Calibri, Arial, Helvetica, sans-serif",
  contentFontSize: 10,
  contentLineHeight: 1.35,
  contentPaddingTop: 20,
  contentPaddingRight: 18,
  contentPaddingBottom: 20,
  contentPaddingLeft: 20,
};

const previewFontFamilyOptions = [
  {
    label: "Calibri",
    value: "Calibri, Arial, Helvetica, sans-serif",
  },
  {
    label: "Times New Roman",
    value: "\"Times New Roman\", Times, serif",
  },
  {
    label: "Arial",
    value: "Arial, Helvetica, sans-serif",
  },
  {
    label: "Helvetica",
    value: "Helvetica, Arial, sans-serif",
  },
  {
    label: "sans-serif",
    value: "sans-serif",
  },
] as const;

const previewSettingConfigs: PreviewSettingConfig[] = [
  {
    key: "headerFontSize",
    label: "Font size",
    min: 10,
    max: 18,
    step: 0.5,
    unit: "pt",
    section: "header",
  },
  {
    key: "headerMarginBottom",
    label: "Margin bawah",
    min: 8,
    max: 48,
    step: 1,
    unit: "px",
    section: "header",
  },
  {
    key: "contentFontSize",
    label: "Font size",
    min: 9,
    max: 14,
    step: 0.5,
    unit: "pt",
    section: "content",
  },
  {
    key: "contentLineHeight",
    label: "Line height",
    min: 1.1,
    max: 1.8,
    step: 0.05,
    unit: "",
    section: "content",
  },
  {
    key: "contentPaddingTop",
    label: "Padding atas",
    min: 8,
    max: 35,
    step: 1,
    unit: "mm",
    section: "content",
  },
  {
    key: "contentPaddingRight",
    label: "Padding kanan",
    min: 8,
    max: 35,
    step: 1,
    unit: "mm",
    section: "content",
  },
  {
    key: "contentPaddingBottom",
    label: "Padding bawah",
    min: 8,
    max: 35,
    step: 1,
    unit: "mm",
    section: "content",
  },
  {
    key: "contentPaddingLeft",
    label: "Padding kiri",
    min: 8,
    max: 35,
    step: 1,
    unit: "mm",
    section: "content",
  },
];

const previewSectionMeta: Record<
  PreviewSettingsSection,
  { title: string; selector: string }
> = {
  header: {
    title: "Report Header",
    selector: ".pdf-report-header",
  },
  content: {
    title: "Report Content",
    selector: ".pdf-report-page",
  },
};

const printFormats = ["a4", "f4", "legal", "letter"] as const;

function clampPreviewSetting(
  key: PreviewNumericSettingKey,
  value: number,
): number {
  const config = previewSettingConfigs.find((item) => item.key === key);

  if (!config || Number.isNaN(value)) {
    return defaultReportPreviewSettings[key];
  }

  return Math.min(config.max, Math.max(config.min, value));
}

function havePreviewSettingsChanged(
  left: ReportPreviewSettings,
  right: ReportPreviewSettings,
) {
  return (Object.keys(defaultReportPreviewSettings) as Array<
    keyof ReportPreviewSettings
  >).some(
    (key) => left[key] !== right[key],
  );
}

function getPreviewSectionDefaults(section: PreviewSettingsSection) {
  const defaults = previewSettingConfigs
    .filter((config) => config.section === section)
    .reduce(
      (accumulator, config) => {
        accumulator[config.key] = defaultReportPreviewSettings[config.key];
        return accumulator;
      },
      {} as Partial<ReportPreviewSettings>,
    );

  if (section === "content") {
    defaults.contentFontFamily = defaultReportPreviewSettings.contentFontFamily;
  }

  return defaults;
}

type EntryViewProps = {
  draft: DraftReport;
  userSession?: ReporterDirectoryProfile | null;
  savedNames: string[];
  reporterNames: string[];
  searchName: string;
  setSearchName: (value: string) => void;
  searchDate: string;
  setSearchDate: (value: string) => void;
  searchResult: Report | null;
  searchResultLoaded: boolean;
  searchResultCanReload: boolean;
  searchResultNeedsReload: boolean;
  similarName: string | null;
  duplicateReport: Report | null;
  nameCheckLoading: boolean;
  nameExistsInDirectory: boolean | null;
  reportRules: ReportRules;
  canUseAnyReportDate: boolean;
  isAdmin?: boolean;
  activityTimeIssues: Array<{
    startAfterMorning: boolean;
    endBeforeStart: boolean;
    startsBeforePreviousEnd: boolean;
  }>;
  activityCompletionStates: boolean[];
  pendingPreviews: PendingPreviewMap;
  preview: Report;
  submitting: boolean;
  isEditLoading: boolean;
  excelExportingReportId: string | null;
  pdfExportingReportId: string | null;
  hasDraftContent: boolean;
  draftSavedAt: string | null;
  draftCacheStatus: "idle" | "saving" | "saved";
  localDraftCount: number;
  queuedLocalDraftCount: number;
  loadedLocalDraftSummary: LocalReportDraftSummary | null;
  showRenameOverwriteWarning: boolean;
  renameOverwriteWarningKey: string | null;
  paperFormat: "a4" | "f4" | "legal" | "letter";
  setPaperFormat: (format: "a4" | "f4" | "legal" | "letter") => void;
  onChange: <K extends keyof DraftReport>(
    key: K,
    value: DraftReport[K],
  ) => void;
  onChangeActivity: (
    index: number,
    key: "description" | "startTime" | "endTime",
    value: string,
  ) => void;
  onAddActivity: () => void;
  onRemoveActivity: (index: number) => void;
  onMoveActivity?: (index: number, direction: "up" | "down") => void;
  onSetActivityFiles: (
    activityNo: number,
    files: FileList | File[] | null,
  ) => Promise<void>;
  onClearActivityFiles: (activityNo: number) => void;
  onRestoreActivityFiles: (activityNo: number) => void;
  editableOriginalPhotos: Record<number, Array<{ id: string }>>;
  onHandleLoadEdit: (report: Report) => Promise<void>;

  onHandleExport: (report: Report) => Promise<void>;
  onHandlePrint: (report: Report) => Promise<void>;
  onHandleSaveAsPdf: (report: Report) => Promise<void>;
  onHandleUnsupportedMobilePrint: () => Promise<void>;
  onHandleResetDraft: () => Promise<void>;
  onSaveReport: () => Promise<void>;
  onSaveLocalDraft: (mode?: "update" | "new") => Promise<void>;
  onOpenSavedDrafts: () => void;
  onHandleRemoveSavedName: (name: string) => void;

  searchOpen: boolean;
  navbarPosition?: "top" | "left" | "right";
  navbarSlot?: ReactNode;
  isOnline: boolean;
  teamTypes?: TeamType[];
  reports?: Report[];
  reporterProfiles?: ReporterDirectoryProfile[];
  onOpenUserSettings?: () => void;
};

function SaveIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <polyline points="17 21 17 13 7 13 7 21" />
      <polyline points="7 3 7 8 15 8" />
    </svg>
  );
}

function PrintIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <polyline points="6 9 6 2 18 2 18 9" />
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
      <rect x="6" y="14" width="12" height="8" />
    </svg>
  );
}

function DownloadIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function FileDownIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M12 18v-6" />
      <path d="m9 15 3 3 3-3" />
    </svg>
  );
}

function SpinnerIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M21 12a9 9 0 1 1-6.219-8.56" />
    </svg>
  );
}

function CheckIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function RestoreIcon(props: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <rect width="20" height="5" x="2" y="3" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h2" />
      <path d="M20 8v11a2 2 0 0 1-2 2h-2" />
      <path d="m9 15 3-3 3 3" />
      <path d="M12 12v9" />
    </svg>
  );
}

function CheckCircleIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
      <polyline points="22 4 12 14.01 9 11.01" />
    </svg>
  );
}

function SmileIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" y1="9" x2="9.01" y2="9" />
      <line x1="15" y1="9" x2="15.01" y2="9" />
    </svg>
  );
}

function LockIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function CalendarIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
      <line x1="16" y1="2" x2="16" y2="6" />
      <line x1="8" y1="2" x2="8" y2="6" />
      <line x1="3" y1="10" x2="21" y2="10" />
    </svg>
  );
}

function XCircleIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="12" cy="12" r="10" />
      <line x1="15" y1="9" x2="9" y2="15" />
      <line x1="9" y1="9" x2="15" y2="15" />
    </svg>
  );
}

function TrashIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <line x1="10" y1="11" x2="10" y2="17" />
      <line x1="14" y1="11" x2="14" y2="17" />
    </svg>
  );
}

function PlusIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function ChevronDownIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function ChevronUpIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <polyline points="18 15 12 9 6 15" />
    </svg>
  );
}

function GearIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.43.3.93.47 1.46.47H21a2 2 0 1 1 0 4h-.14c-.53 0-1.03.17-1.46.53Z" />
    </svg>
  );
}

function getPaperPreview(paperFormat: "a4" | "f4" | "legal" | "letter") {
  return {
    width: paperFormat === "a4" || paperFormat === "f4" ? "210mm" : "216mm",
    minHeight:
      paperFormat === "f4"
        ? "330mm"
        : paperFormat === "legal"
          ? "356mm"
          : paperFormat === "letter"
            ? "279mm"
            : "297mm",
  };
}

export function EntryView(props: EntryViewProps) {
  const [localTeamTypes, setLocalTeamTypes] = useState<TeamType[]>([]);

  useEffect(() => {
    let alive = true;
    void fetchTeamTypes().then((types) => {
      if (alive) setLocalTeamTypes(types);
    });
    return () => {
      alive = false;
    };
  }, []);

  const activeTeamTypes =
    props.teamTypes && props.teamTypes.length > 0
      ? props.teamTypes
      : localTeamTypes;

  const [previewScale, setPreviewScale] = useState(1);
  const [isApproverExpanded, setIsApproverExpanded] = useState(false);
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [paperMenuOpen, setPaperMenuOpen] = useState(false);
  const [previewSettingsOpen, setPreviewSettingsOpen] = useState(false);
  const [renameOverwriteWarningDismissedKey, setRenameOverwriteWarningDismissedKey] =
    useState<string | null>(null);
  const [draftPreviewSettings, setDraftPreviewSettings] = useState(
    defaultReportPreviewSettings,
  );
  const [appliedPreviewSettings, setAppliedPreviewSettings] = useState(
    defaultReportPreviewSettings,
  );
  const saveMenuRef = useRef<HTMLDivElement | null>(null);
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);
  const paperMenuRef = useRef<HTMLDivElement | null>(null);
  const previewSettingsRef = useRef<HTMLDivElement | null>(null);

  const isMobileOrTablet = useMediaQuery("(max-width: 1023px)");
  const [bypassHolidayBlock, setBypassHolidayBlock] = useState(false);
  const [showEmergencyNotice, setShowEmergencyNotice] = useState(true);
  const [hoveredActivityNo, setHoveredActivityNo] = useState<number | null>(null);
  const [focusedActivityNo, setFocusedActivityNo] = useState<number | null>(null);
  const [photoPopoverIndex, setPhotoPopoverIndex] = useState<number | null>(null);

  const previewPhotos = useMemo(
    () => extractReportPreviewPhotos(props.preview),
    [props.preview],
  );

  useEffect(() => {
    if (isMobileOrTablet || previewPhotos.length === 0) {
      setPhotoPopoverIndex(null);
    }
  }, [isMobileOrTablet, previewPhotos.length]);

  const handlePreviewPhotoClick = (photoKey: string) => {
    if (isMobileOrTablet) return;
    const foundIdx = previewPhotos.findIndex((item) => item.key === photoKey);
    if (foundIdx >= 0) {
      setPhotoPopoverIndex(foundIdx);
    }
  };

  // Global paste handler: menangkap paste gambar saat hover di atas aktivitas atau saat sedang fokus di dalam field aktivitas
  useEffect(() => {
    const handleGlobalPaste = (e: globalThis.ClipboardEvent) => {
      const targetActivityNo = hoveredActivityNo ?? focusedActivityNo;
      if (targetActivityNo == null || props.isEditLoading) return;

      const imageFiles = extractImageFilesFromClipboard(e.clipboardData);
      if (imageFiles.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        void props.onSetActivityFiles(targetActivityNo, imageFiles);
      }
    };

    window.addEventListener("paste", handleGlobalPaste);
    return () => {
      window.removeEventListener("paste", handleGlobalPaste);
    };
  }, [hoveredActivityNo, focusedActivityNo, props.isEditLoading, props.onSetActivityFiles]);

  useEffect(() => {
    setBypassHolidayBlock(false);
  }, [props.draft.reportDate]);

  const teamOptions = useMemo(
    () => getTeamOptions(activeTeamTypes),
    [activeTeamTypes],
  );

  const teamResolution = useMemo(
    () =>
      resolveReporterTeam({
        reporterName: props.draft.nama,
        reports: props.reports ?? [],
        reporterProfiles: props.reporterProfiles,
        userSession: props.userSession,
        teamTypes: activeTeamTypes,
      }),
    [
      activeTeamTypes,
      props.draft.nama,
      props.reporterProfiles,
      props.reports,
      props.userSession,
    ],
  );

  const isTeamLockedByRegistration = Boolean(
    props.userSession &&
      !OFFLINE_EMERGENCY_MODE.disableLoginRequirement &&
      !props.isAdmin &&
      teamResolution.registeredTeam,
  );

  const normalizedDraftTeam = normalizeTeamCode(props.draft.tim, activeTeamTypes);
  const selectTeamOptions = useMemo(() => {
    if (
      normalizedDraftTeam &&
      !teamOptions.some((opt) => opt.code === normalizedDraftTeam)
    ) {
      return [
        ...teamOptions,
        { code: normalizedDraftTeam, name: normalizedDraftTeam },
      ];
    }
    return teamOptions;
  }, [normalizedDraftTeam, teamOptions]);

  const hasTeamMismatch = Boolean(
    teamResolution.expectedTeamForCheck &&
      normalizedDraftTeam &&
      normalizedDraftTeam !== teamResolution.expectedTeamForCheck,
  );

  function applyTeamSelection(nextTeamCode: string) {
    const normalizedNext =
      normalizeTeamCode(nextTeamCode, activeTeamTypes) ||
      nextTeamCode.trim().toUpperCase();
    props.onChange("tim", normalizedNext);
  }

  const holidayInfo = useMemo(
    () => getHolidayInfo(props.draft.reportDate),
    [props.draft.reportDate],
  );
  const isReportDateHoliday = holidayInfo.isHoliday;
  const isFormBlockedByHoliday = !props.canUseAnyReportDate && isReportDateHoliday && !bypassHolidayBlock;
  const paperPreview = useMemo(
    () => getPaperPreview(props.paperFormat),
    [props.paperFormat],
  );
  const hasPendingPreviewSettings = useMemo(
    () =>
      havePreviewSettingsChanged(draftPreviewSettings, appliedPreviewSettings),
    [appliedPreviewSettings, draftPreviewSettings],
  );
  const previewStyleTag = useMemo(
    () =>
      [
        pdfStyles,
        ".pdf-report-shell, .pdf-report-page { width: 100% !important; min-height: 100% !important; background: transparent !important; color: var(--text-primary) !important; }",
        `.pdf-report-header { font-size: ${appliedPreviewSettings.headerFontSize}pt !important; margin-bottom: ${appliedPreviewSettings.headerMarginBottom}px !important; }`,
        `.pdf-report-page { padding: ${appliedPreviewSettings.contentPaddingTop}mm ${appliedPreviewSettings.contentPaddingRight}mm ${appliedPreviewSettings.contentPaddingBottom}mm ${appliedPreviewSettings.contentPaddingLeft}mm !important; font-family: ${appliedPreviewSettings.contentFontFamily} !important; font-size: ${appliedPreviewSettings.contentFontSize}pt !important; line-height: ${appliedPreviewSettings.contentLineHeight} !important; }`,
        ".pdf-report-main-table th, .pdf-report-main-table td { border-color: color-mix(in srgb, var(--text-primary) 42%, transparent) !important; }",
        ".pdf-report-main-table th { background: color-mix(in srgb, var(--surface-muted) 72%, transparent); }",
        ':root[data-theme="dark"] .pdf-report-approval .approval-signature-img { filter: invert(0.92) contrast(1.08); mix-blend-mode: screen; }',
        !isMobileOrTablet
          ? [
              ".pdf-report-main-table .proof-image-trigger { position: relative; display: inline-block; max-width: 100%; cursor: zoom-in; }",
              ".pdf-report-main-table .proof-image { transition: filter 0.16s ease; }",
              ".pdf-report-main-table .proof-image-trigger:hover .proof-image { filter: brightness(0.84); }",
              ".pdf-report-main-table .proof-image-maximize-badge { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%) scale(0.85); display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 9999px; background: rgba(15, 23, 42, 0.72); color: #ffffff; opacity: 0; transition: opacity 0.16s ease, transform 0.16s ease; pointer-events: none; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3); backdrop-filter: blur(4px); }",
              ".pdf-report-main-table .proof-image-trigger:hover .proof-image-maximize-badge { opacity: 1; transform: translate(-50%, -50%) scale(1); }",
            ].join("\n")
          : "",
      ].join("\n"),
    [appliedPreviewSettings, isMobileOrTablet],
  );

  useEffect(() => {
    if (!saveMenuOpen && !paperMenuOpen && !previewSettingsOpen) {
      return;
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (saveMenuOpen && !saveMenuRef.current?.contains(target)) {
        setSaveMenuOpen(false);
      }
      if (paperMenuOpen && !paperMenuRef.current?.contains(target)) {
        setPaperMenuOpen(false);
      }
      if (
        previewSettingsOpen &&
        !previewSettingsRef.current?.contains(target)
      ) {
        setPreviewSettingsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setSaveMenuOpen(false);
        setPaperMenuOpen(false);
        setPreviewSettingsOpen(false);
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [paperMenuOpen, previewSettingsOpen, saveMenuOpen]);

  useEffect(() => {
    setRenameOverwriteWarningDismissedKey(null);
  }, [props.renameOverwriteWarningKey]);

  useEffect(() => {
    if (!props.showRenameOverwriteWarning) {
      setRenameOverwriteWarningDismissedKey(null);
    }
  }, [props.showRenameOverwriteWarning]);

  const renameOverwriteCurrentKey = useMemo(() => {
    if (!props.showRenameOverwriteWarning) return null;
    return `${props.renameOverwriteWarningKey ?? ""}:${props.draft.nama.trim()}`;
  }, [props.draft.nama, props.renameOverwriteWarningKey, props.showRenameOverwriteWarning]);

  const hClass =
    props.navbarPosition === "top" || !props.navbarPosition
      ? "lg:h-[calc(100vh-8rem)]"
      : "lg:h-[calc(100vh-2.2rem)]";
  const previewSections = ["header", "content"] as const;

  function handleDraftPreviewSettingChange(
    key: PreviewNumericSettingKey,
    value: number,
  ) {
    setDraftPreviewSettings((current) => ({
      ...current,
      [key]: clampPreviewSetting(key, value),
    }));
  }

  function handleResetPreviewSection(section: PreviewSettingsSection) {
    setDraftPreviewSettings((current) => ({
      ...current,
      ...getPreviewSectionDefaults(section),
    }));
  }

  return (
    <section
      className={`grid gap-4 ${hClass} lg:grid-cols-[minmax(320px,0.95fr)_minmax(360px,1.05fr)] xl:grid-cols-[minmax(360px,1fr)_minmax(720px,58vw)]`}
    >
      <div className="panel-glass flex min-h-0 flex-col overflow-hidden rounded-[32px]">
        {props.navbarPosition === "left" && props.navbarSlot}
        {props.searchOpen ? (
          <div className="border-b border-[var(--border-soft)] px-4 py-4 sm:px-5 bg-[var(--surface-base)]">
            <div className="surface-muted rounded-[24px] p-4">
              <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]">
                <AutocompleteInput
                  value={props.searchName}
                  onChange={props.setSearchName}
                  options={props.reporterNames}
                  placeholder="Cari nama pelapor yang sudah pernah mengisi"
                  className={inputClassName}
                  emptyMessage="Belum ada nama di database yang cocok."
                />
                <input
                  type="date"
                  value={props.searchDate}
                  onChange={(event) => props.setSearchDate(event.target.value)}
                  className={inputClassName}
                />
              </div>
              <div className="mt-3">
                {props.searchResult ? (
                  <div className="inline-note inline-note-info">
                    <div className="flex flex-wrap items-center gap-2">
                      <span>
                        {props.searchResultLoaded
                          ? `Laporan ${props.searchResult.nama} sudah aktif di form.`
                          : `Laporan ${props.searchResult.nama} ditemukan dan siap dibuka.`}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void props.onHandleLoadEdit(props.searchResult!)
                        }
                        disabled={
                          !props.searchResultCanReload || props.isEditLoading
                        }
                        className="btn-secondary px-3 py-2 text-sm disabled:opacity-60"
                      >
                        {props.isEditLoading ? (
                          <SpinnerIcon className="h-4 w-4 animate-spin" />
                        ) : props.searchResultLoaded ? (
                          "Sudah dimuat"
                        ) : props.searchResultNeedsReload ? (
                          "Muat ulang data asli"
                        ) : (
                          "Buka untuk edit"
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="inline-note inline-note-warning">
                    Belum ada laporan yang cocok untuk nama dan tanggal
                    tersebut.
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : null}

        <div id="entry-form-scroll-container" className="entry-scroll-area min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
          <div className="space-y-4 pb-8">
            {showEmergencyNotice && OFFLINE_EMERGENCY_MODE.disableLoginRequirement && (
              <div
                style={{
                  backgroundColor: "#fff2e2",
                  borderColor: "#fdba74",
                  color: "#000000",
                }}
                className="relative rounded-[16px] border p-3.5 sm:p-4 text-xs shadow-sm animate-fadeIn"
              >
                <button
                  type="button"
                  onClick={() => setShowEmergencyNotice(false)}
                  style={{ color: "#000000" }}
                  className="absolute top-2.5 right-2.5 rounded-lg p-1 text-black hover:bg-black/10 transition focus:outline-none"
                  aria-label="Tutup pemberitahuan"
                  title="Tutup info (akan muncul lagi saat reload)"
                >
                  <XIcon className="h-4 w-4" />
                </button>
                <div className="flex items-start gap-2.5 pr-6" style={{ color: "#000000" }}>
                  <span className="mt-1 h-2.5 w-2.5 rounded-full bg-orange-600 animate-pulse shrink-0" />
                  <div className="space-y-1.5 leading-relaxed text-black" style={{ color: "#000000" }}>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-black text-sm" style={{ color: "#000000" }}>
                        Mode Akses Bebas &amp; Draft Lokal Aktif
                      </span>
                      <span
                        style={{
                          backgroundColor: "#fed7aa",
                          borderColor: "#fb923c",
                          color: "#000000",
                        }}
                        className="rounded-full border px-2 py-0.5 text-[10px] font-bold text-black"
                      >
                        Database Offline
                      </span>
                    </div>
                    <p className="text-black font-medium" style={{ color: "#000000" }}>
                      Basis data saat ini sedang offline/maintenance. Login sementara dinonaktifkan dan tanggal laporan dapat dipilih secara bebas. Anda dapat mengisi form dan menyimpannya melalui <strong>Draft Lokal</strong>.
                    </p>
                    <div
                      style={{
                        borderTopColor: "#fdba74",
                        color: "#000000",
                      }}
                      className="pt-2 border-t text-[11.5px] text-black flex items-start gap-1.5"
                    >
                      <span className="text-sm leading-none shrink-0">⚠️</span>
                      <p className="text-black" style={{ color: "#000000" }}>
                        <strong className="font-bold text-black" style={{ color: "#000000" }}>
                          Penting untuk Konsistensi Identitas:
                        </strong>{" "}
                        Mohon isi penulisan nama secara <strong>konsisten</strong>, mulai dari penggunaan <strong>huruf kapital, ejaan, hingga tanda baca</strong> (titik, koma, singkatan, gelar). Hal ini penting agar seluruh riwayat dan rekapitulasi data Anda otomatis tersinkronisasi dengan seragam ketika database sudah pulih.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            <section className="surface-card rounded-[15px] p-4">
              {(!props.userSession || OFFLINE_EMERGENCY_MODE.disableLoginRequirement) && (
                <DeviceNameHistory
                  names={props.savedNames}
                  onPick={(name) => props.onChange("nama", name)}
                  onRemove={props.onHandleRemoveSavedName}
                />
              )}
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {props.similarName ? (
                  <div className="inline-note inline-note-warning md:col-span-2">
                    Ada nama yang mirip: {props.similarName}. Pastikan
                    penulisannya sudah benar.
                  </div>
                ) : null}
                {props.duplicateReport ? (
                  <div className="inline-note inline-note-warning md:col-span-2">
                    {props.userSession ? (
                      <span>
                        Sudah ada laporan untuk tanggal yang dipilih. Jika disimpan, data sebelumnya akan diperbarui. Atau -&gt;{" "}
                        <button
                          type="button"
                          onClick={() => void props.onHandleLoadEdit(props.duplicateReport!)}
                          className="warning-link focus:outline-none ml-1"
                        > 
                          Lanjutkan yang sudah ada
                        </button>
                      </span>
                    ) : (
                      <span>
                        Sudah ada laporan atas nama ini untuk tanggal yang dipilih.
                        Jika disimpan, data sebelumnya akan diperbarui.
                      </span>
                    )}
                  </div>
                ) : null}
                <div className="md:col-span-2">
                  {props.userSession && !OFFLINE_EMERGENCY_MODE.disableLoginRequirement && !props.isAdmin && (
                    <div className="mb-1.5 flex items-center justify-between text-xs text-[var(--text-muted)]">
                      <span className="font-medium">Nama Petugas</span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                        <LockIcon className="h-3 w-3" />
                        Terkunci sesuai akun login
                      </span>
                    </div>
                  )}
                  <AutocompleteInput
                    value={props.draft.nama}
                    onChange={(value) => props.onChange("nama", value)}
                    options={props.reporterNames}
                    placeholder="Nama Anda"
                    className={`${inputClassName} h-[52px]`}
                    disabled={Boolean(
                      props.userSession &&
                        !OFFLINE_EMERGENCY_MODE.disableLoginRequirement &&
                        !props.isAdmin,
                    )}
                    emptyMessage="Nama belum ada di database, tetapi laporan tetap bisa dilanjutkan."
                    endAdornment={
                      props.userSession &&
                      !OFFLINE_EMERGENCY_MODE.disableLoginRequirement &&
                      !props.isAdmin ? (
                        <div
                          tabIndex={0}
                          className="ui-tooltip-group focus:outline-none"
                        >
                          <LockIcon className="h-4 w-4 text-[var(--text-muted)]" />
                          <div className="ui-tooltip ui-tooltip-right">
                            Nama terkunci otomatis sesuai akun login ({props.userSession.fullName}).
                          </div>
                        </div>
                      ) : props.draft.nama.trim() &&
                        (props.nameCheckLoading ||
                          props.nameExistsInDirectory === true) ? (
                        <div
                          tabIndex={0}
                          className="ui-tooltip-group focus:outline-none"
                        >
                          {props.nameCheckLoading ? (
                            <SpinnerIcon className="h-5 w-5 animate-spin text-[var(--info)]" />
                          ) : (
                            <SmileIcon className="h-5 w-5 text-[var(--success)]" />
                          )}
                          <div className="ui-tooltip ui-tooltip-right">
                            {props.nameCheckLoading
                              ? "Mengecek apakah nama ini sudah pernah tercatat di sistem."
                              : "Nama ini sudah pernah tercatat di sistem."}
                          </div>
                        </div>
                      ) : null
                    }
                  />
                </div>


                <label className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium">Tanggal laporan</span>
                    {!props.reportRules.allowAnyReportDate ? (
                      <div
                        tabIndex={0}
                        className="ui-tooltip-group relative inline-flex items-center text-[var(--text-muted)] hover:text-[var(--info)] focus:outline-none cursor-pointer"
                      >
                        <InfoIcon className="h-4 w-4" />
                        <div className="ui-tooltip ui-tooltip-left min-w-[220px]">
                          {props.isAdmin ? (
                            <span>
                              <strong className="font-semibold">Mode Admin:</strong> Aturan pemilihan tanggal bebas saat ini dimatikan untuk pengguna umum. Anda dapat mengubah tanggal karena login sebagai admin.
                            </span>
                          ) : (
                            "Admin saat ini membatasi pengisian laporan hanya untuk hari berjalan."
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                  <input
                    type="date"
                    value={props.draft.reportDate}
                    disabled={!props.canUseAnyReportDate}
                    onChange={(event) =>
                      props.onChange("reportDate", event.target.value)
                    }
                    className={`${inputClassName} h-[52px] ${!props.canUseAnyReportDate ? "cursor-not-allowed opacity-75 bg-[var(--surface-muted)]" : ""}`}
                  />
                </label>
                <label className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium">Tim</span>
                    <div
                      tabIndex={0}
                      className="ui-tooltip-group relative inline-flex items-center text-[var(--text-muted)] hover:text-[var(--info)] focus:outline-none cursor-pointer"
                    >
                      <InfoIcon className="h-4 w-4" />
                      <div className="ui-tooltip ui-tooltip-left min-w-[220px]">
                        {isTeamLockedByRegistration ? (
                          <span>
                            Tim terkunci otomatis sesuai{" "}
                            {teamResolution.registrationSource === "profile"
                              ? "profil akun Anda"
                              : "riwayat laporan sebelumnya di database"}
                            . Ubah tim tetap melalui halaman{" "}
                            <strong className="font-semibold">Seting User</strong>.
                          </span>
                        ) : props.userSession && !props.isAdmin ? (
                          "Anda belum terdaftar di tim tetap. Pilih tim untuk laporan ini atau tetapkan di Seting User."
                        ) : (
                          "Pilih tim pelaksana yang bertanggung jawab atas laporan ini."
                        )}
                      </div>
                    </div>
                  </div>
                  <select
                    value={normalizedDraftTeam || props.draft.tim}
                    disabled={isTeamLockedByRegistration}
                    onChange={(event) => applyTeamSelection(event.target.value)}
                    className={`${inputClassName} h-[52px] ${isTeamLockedByRegistration ? "cursor-not-allowed opacity-75 bg-[var(--surface-muted)]" : ""}`}
                  >
                    {selectTeamOptions.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.name}
                      </option>
                    ))}
                  </select>
                </label>
                {hasTeamMismatch && teamResolution.expectedTeamForCheck ? (
                  <div className="team-mismatch-alert md:col-span-2">
                    <span>
                      <strong>Periksa tim laporan:</strong>{" "}
                      {props.draft.nama.trim() || "Petugas"}{" "}
                      {teamResolution.checkReason}, sedangkan draft ini disetel ke{" "}
                      <strong>
                        {getTeamDisplayName(props.draft.tim, activeTeamTypes)}
                      </strong>
                      .
                    </span>
                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          applyTeamSelection(teamResolution.expectedTeamForCheck!)
                        }
                        className="warning-link focus:outline-none"
                      >
                        Gunakan{" "}
                        {getTeamDisplayName(
                          teamResolution.expectedTeamForCheck,
                          activeTeamTypes,
                        )}
                      </button>
                      {props.onOpenUserSettings ? (
                        <button
                          type="button"
                          onClick={props.onOpenUserSettings}
                          className="warning-link focus:outline-none"
                        >
                          Seting User
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
              <div className="text-xs text-[var(--text-muted)] mt-1 flex-1">
                Hari / Tanggal dokumen: <span className="font-semibold">{props.draft.tanggal}</span>
              </div>
            </section>

            {isFormBlockedByHoliday ? (
              <section className="surface-card rounded-[20px] p-7 sm:p-8 text-center border border-[var(--border-soft)] flex flex-col items-center justify-center animate-fadeIn">
                <div className="h-12 w-12 rounded-2xl bg-orange-500/10 text-orange-600 dark:text-orange-400 flex items-center justify-center mb-3 shadow-sm">
                  <CalendarIcon className="h-6 w-6" />
                </div>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-orange-500/15 text-orange-600 dark:text-orange-400 mb-1.5">
                  {holidayInfo.name || (holidayInfo.isWeekend ? "Akhir Pekan" : "Hari Libur")}
                </span>
                <h3 className="text-sm font-bold text-[var(--text-primary)]">
                  Pengisian Laporan Libur
                </h3>
                <p className="text-xs text-[var(--text-muted)] max-w-sm mt-1 leading-relaxed">
                  Sistem pelaporan harian dinonaktifkan pada hari Sabtu, Minggu, dan Hari Libur Nasional. Rekapitulasi kinerja dihitung berdasarkan hari kerja efektif.
                </p>
                {props.canUseAnyReportDate ? (
                  <p className="text-[11px] text-[var(--text-muted)]/80 mt-3 pt-3 border-t border-[var(--border-soft)]">
                    Pilih tanggal kerja pada kolom <strong>Tanggal Laporan</strong> di atas jika ingin menginput laporan tanggal lain.
                  </p>
                ) : null}
                <div className="mt-3 pt-3 border-t border-[var(--border-soft)] w-full flex flex-col items-center">
                  <button
                    type="button"
                    onClick={() => setBypassHolidayBlock(true)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--primary)] hover:underline py-1.5 px-3 rounded-xl hover:bg-[var(--primary)]/10 transition cursor-pointer"
                  >
                    <span>Tetap buat</span>
                    <span className="text-[10px] text-[var(--text-muted)] font-normal">
                      (tidak terhitung dalam rekap statistik)
                    </span>
                    <span className="font-bold">&rarr;</span>
                  </button>
                </div>
              </section>
            ) : (
              <>
                {isReportDateHoliday ? (
                  <div className="holiday-info-banner flex items-start gap-2.5 rounded-[15px] p-3 animate-fadeIn">
                    <div className="banner-icon-container h-7 w-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5">
                      <InfoIcon className="h-4 w-4" />
                    </div>
                    <div className="text-xs">
                      <strong className="banner-title font-bold">Laporan Hari Libur ({holidayInfo.name || "Akhir Pekan"}):</strong>{" "}
                      <span className="banner-desc">
                        Laporan ini dibuat saat hari libur dan akan tersimpan di arsip histori, namun tidak dimasukkan ke dalam hitungan target hari kerja rekapitulasi statistik.
                      </span>
                    </div>
                  </div>
                ) : null}
                <section className="surface-card rounded-[15px] overflow-hidden">
                  <div className="p-4 pb-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 px-2">
                      <div>
                        <p className={eyebrowClassName}>Aktivitas Harian</p>
                      </div>
                    </div>
                    <div className="mt-4 space-y-3">
                      {props.draft.activities.map((activity, index) => (
                        <motion.article
                          layout
                          key={activity.id}
                          onMouseEnter={() => setHoveredActivityNo(activity.no)}
                          onMouseLeave={() =>
                            setHoveredActivityNo((curr) =>
                              curr === activity.no ? null : curr,
                            )
                          }
                          onFocusCapture={() => setFocusedActivityNo(activity.no)}
                          onBlurCapture={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                              setFocusedActivityNo((curr) =>
                                curr === activity.no ? null : curr,
                              );
                            }
                          }}
                          onPaste={(e) => {
                            const imageFiles = extractImageFilesFromClipboard(
                              e.clipboardData,
                            );
                            if (imageFiles.length > 0) {
                              e.preventDefault();
                              e.stopPropagation();
                              void props.onSetActivityFiles(
                                activity.no,
                                imageFiles,
                              );
                            }
                          }}
                          className={`relative surface-muted p-4 sm:p-5 rounded-[24px] ${props.activityCompletionStates[index] ? "border-2 border-green-400" : ""}`}
                        >
                          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                            <h4 className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                              <div
                                className={`flex h-6 w-6 items-center justify-center rounded-full text-xs text-white transition-colors ${
                                  props.activityCompletionStates[index]
                                    ? "bg-green-400"
                                    : "bg-[var(--primary)]"
                                }`}
                              >
                                {activity.no}
                              </div>
                              Aktivitas ke-{activity.no}
                              {props.activityCompletionStates[index] ? (
                                <span className="ml-2 text-xs font-semibold text-green-400">
                                  <CheckIcon className="h-4 w-4" />
                                </span>
                              ) : null}

                              {/* Reorder Up/Down buttons */}
                              {props.draft.activities.length > 1 && (
                                <div className="flex items-center gap-0.5 ml-1 bg-[var(--surface-app)] border border-[var(--border-soft)] rounded-lg p-0.5 shadow-xs">
                                  <button
                                    type="button"
                                    disabled={index === 0}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      props.onMoveActivity?.(index, "up");
                                    }}
                                    className="h-5 w-5 rounded-md hover:bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                                    title="Pindahkan ke atas"
                                  >
                                    <ChevronUpIcon className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={index === props.draft.activities.length - 1}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      props.onMoveActivity?.(index, "down");
                                    }}
                                    className="h-5 w-5 rounded-md hover:bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)] flex items-center justify-center transition disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                                    title="Pindahkan ke bawah"
                                  >
                                    <ChevronDownIcon className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </h4>
                            {props.draft.activities.length > 1 && (
                              <button
                                type="button"
                                onClick={() => props.onRemoveActivity(index)}
                                className="flex items-center gap-1.5 rounded-full bg-[var(--danger-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--danger)] transition hover:bg-[var(--danger)] hover:text-white"
                              >
                                <TrashIcon className="h-3.5 w-3.5" />
                                Hapus baris
                              </button>
                            )}
                          </div>

                      <div className="grid grid-cols-2 gap-3 min-w-0 sm:max-w-xs">
                        <label className="space-y-1.5 min-w-0">
                          <span className="text-xs font-medium text-[var(--text-muted)]">
                            Jam mulai
                          </span>
                          <input
                            type="time"
                            value={activity.startTime}
                            onChange={(event) =>
                              props.onChangeActivity(
                                index,
                                "startTime",
                                event.target.value,
                              )
                            }
                            className={`${inputClassName} py-2.5 text-sm min-w-0`}
                          />
                        </label>
                        <label className="space-y-1.5 min-w-0">
                          <span className="text-xs font-medium text-[var(--text-muted)]">
                            Jam selesai
                          </span>
                          <input
                            type="time"
                            value={activity.endTime}
                            onChange={(event) =>
                              props.onChangeActivity(
                                index,
                                "endTime",
                                event.target.value,
                              )
                            }
                            className={`${inputClassName} py-2.5 text-sm min-w-0`}
                          />
                        </label>
                      </div>

                      <label className="mt-4 block space-y-1.5">
                        <span className="text-xs font-medium text-[var(--text-muted)]">
                          Detail aktivitas
                        </span>
                        <textarea
                          rows={3}
                          value={activity.description}
                          onChange={(event) =>
                            props.onChangeActivity(
                              index,
                              "description",
                              event.target.value,
                            )
                          }
                          className={`${textareaClassName} break-words`}
                          placeholder="Tulis ringkasan pekerjaan atau kegiatan yang dilakukan"
                        />
                      </label>
                      <div className="mt-3 space-y-2">
                        {props.activityTimeIssues[index]?.startAfterMorning ? (
                          <div className="inline-note inline-note-warning">
                            Aktivitas pertama dimulai lewat dari pukul 09.00
                            WITA. Cek lagi apakah ada kegiatan pagi yang belum
                            tercatat.
                          </div>
                        ) : null}
                        {props.activityTimeIssues[index]?.endBeforeStart ? (
                          <div className="inline-note inline-note-warning">
                            Info: Jam selesai tercatat lebih awal dari jam mulai.
                          </div>
                        ) : null}
                        {props.activityTimeIssues[index]
                          ?.startsBeforePreviousEnd ? (
                          <div className="inline-note inline-note-warning">
                            Info: Jam mulai aktivitas ini mendahului jam selesai aktivitas sebelumnya.
                          </div>
                        ) : null}

                      </div>
                      <div className="mt-4">
                        <div className="flex items-stretch gap-2">
                          <div className="min-w-0 flex-1">
                            <FileUploadInput
                              label={`Foto bukti dokumentasi (Maks. ${props.reportRules.maxPhotosPerActivity} foto per aktivitas)`}
                              accept="image/*,.heic,.HEIC,.heif,.HEIF,image/heic,image/heif,image/png,image/jpeg,image/webp"
                              multiple={
                                Math.max(
                                  0,
                                  props.reportRules.maxPhotosPerActivity -
                                    activity.photos.length,
                                ) > 1
                              }
                              helperText="Belum ada foto bukti di aktivitas ini."
                              selectedFileName={
                                (props.pendingPreviews[activity.no]?.length ??
                                  0) > 0
                                  ? `${props.pendingPreviews[activity.no]?.length ?? 0} foto baru siap diunggah`
                                  : activity.photos.length > 0
                                    ? `${activity.photos.length} foto lama tetap terhubung`
                                    : undefined
                              }
                              disabled={props.isEditLoading}
                              inputKey={`${activity.no}-${activity.photos.length}-${props.pendingPreviews[activity.no]?.length ?? 0}`}
                              onChange={(files) =>
                                void props.onSetActivityFiles(
                                  activity.no,
                                  files,
                                )
                              }
                            />
                          </div>
                          <div className="flex w-12 shrink-0 flex-col gap-2 self-stretch sm:w-14">
                            <button
                              type="button"
                              onClick={() =>
                                props.onClearActivityFiles(activity.no)
                              }
                              disabled={
                                props.isEditLoading ||
                                (activity.photos.length === 0 &&
                                  (props.pendingPreviews[activity.no]?.length ??
                                    0) === 0)
                              }
                              className="flex flex-1 items-center justify-center rounded-[22px] border border-[var(--border-soft)] bg-[var(--surface-panel-strong)] text-[var(--text-muted)] transition hover:border-red-400 hover:bg-red-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-[var(--border-soft)] disabled:hover:bg-[var(--surface-panel-strong)] disabled:hover:text-[var(--text-muted)]"
                              aria-label={`Kosongkan foto aktivitas ke-${activity.no}`}
                            >
                              <TrashIcon className="h-4 w-4 sm:h-5 sm:w-5" />
                            </button>
                            {props.editableOriginalPhotos[activity.no]
                              ?.length ? (
                              <button
                                type="button"
                                onClick={() =>
                                  props.onRestoreActivityFiles(activity.no)
                                }
                                disabled={
                                  props.isEditLoading ||
                                  ((props.pendingPreviews[activity.no]
                                    ?.length ?? 0) === 0 &&
                                    activity.photos.length ===
                                      (props.editableOriginalPhotos[activity.no]
                                        ?.length ?? 0))
                                }
                                className="flex flex-1 items-center justify-center rounded-[22px] border border-[var(--border-soft)] bg-[var(--surface-panel-strong)] text-[var(--text-muted)] transition hover:border-emerald-400 hover:bg-emerald-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-[var(--border-soft)] disabled:hover:bg-[var(--surface-panel-strong)] disabled:hover:text-[var(--text-muted)]"
                                aria-label={`Pulihkan foto asli aktivitas ke-${activity.no}`}
                              >
                                <RestoreIcon className="h-4 w-4 sm:h-5 sm:w-5" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                        {(props.pendingPreviews[activity.no]?.length ?? 0) >
                          0 || activity.photos.length > 0 ? (
                          <div className="mt-4 flex flex-wrap gap-3">
                            {activity.photos
                              .slice(
                                0,
                                Math.max(
                                  1,
                                  props.reportRules.maxPhotosPerActivity,
                                ),
                              )
                              .map((photo) => {
                                let photoUrl = photo.publicUrl;
                                if (
                                  (!photoUrl ||
                                    photoUrl.trim() === "" ||
                                    photoUrl.includes("undefined")) &&
                                  photo.storagePath &&
                                  supabase
                                ) {
                                  const { data } = supabase.storage
                                    .from("daily-report-proofs")
                                    .getPublicUrl(photo.storagePath);
                                  photoUrl = data?.publicUrl || "";
                                }
                                return (
                                  <img
                                    key={photo.id || photo.storagePath || photoUrl}
                                    src={photoUrl}
                                    alt={photo.originalFileName || "Foto dokumentasi"}
                                    className="h-24 w-24 rounded-2xl object-cover border border-[var(--border-soft)]"
                                    onError={(e) => {
                                      if (photo.storagePath && supabase) {
                                        const { data } = supabase.storage
                                          .from("daily-report-proofs")
                                          .getPublicUrl(photo.storagePath);
                                        if (data?.publicUrl && e.currentTarget.src !== data.publicUrl) {
                                          e.currentTarget.src = data.publicUrl;
                                        }
                                      }
                                    }}
                                  />
                                );
                              })}
                            {(props.pendingPreviews[activity.no] ?? [])
                              .slice(
                                0,
                                Math.max(
                                  1,
                                  props.reportRules.maxPhotosPerActivity,
                                ),
                              )
                              .map((photo) => (
                                <img
                                  key={photo.url}
                                  src={photo.url}
                                  alt={photo.name}
                                  className="h-24 w-24 rounded-2xl object-cover ring-2 ring-[var(--primary)]/40"
                                />
                              ))}
                          </div>
                        ) : null}
                      </div>
                    </motion.article>
                  ))}
                </div>
              </div>
              <div className="border-t border-[var(--border-soft)]">
                <button
                  type="button"
                  onClick={props.onAddActivity}
                  disabled={props.isEditLoading}
                  className="flex w-full items-center justify-center gap-2 bg-[var(--surface-accent)]/10 px-4 py-4 text-sm font-semibold text-[var(--text-primary)] transition hover:bg-[var(--surface-accent)]/20 active:bg-[var(--surface-accent)]/30 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <PlusIcon className="h-4 w-4" />
                  Tambah baris aktivitas
                </button>
              </div>
            </section>

            <section className="surface-card rounded-[15px] overflow-hidden">
              <button
                type="button"
                onClick={() => setIsApproverExpanded(!isApproverExpanded)}
                className="flex w-full items-center justify-between p-4 text-left transition-colors hover:bg-[var(--surface-accent)]/10"
              >
                <div className="space-y-1">
                  <p className={eyebrowClassName}>Persetujuan</p>
                  <h3 className="text-lg font-semibold">
                    Data pejabat penandatangan
                  </h3>
                </div>
                <ChevronDownIcon
                  className={`h-5 w-5 text-[var(--text-muted)] transition-transform duration-300 ${
                    isApproverExpanded ? "rotate-180" : ""
                  }`}
                />
              </button>

              <div
                className={`grid transition-all duration-300 ease-in-out ${
                  isApproverExpanded
                    ? "grid-rows-[1fr] opacity-100"
                    : "grid-rows-[0fr] opacity-0"
                }`}
              >
                <div className="overflow-hidden">
                  <div className="p-4 pt-0">
                    <p className="mb-4 text-sm text-[var(--text-muted)]">
                      Lengkapi nama, jabatan, dan NIP agar area persetujuan
                      tetap rapi saat dicetak.
                    </p>
                    <div className="grid gap-3 xl:grid-cols-1">
                      <div className="surface-muted rounded-[24px] p-4">
                        <div className="mb-4 flex items-center gap-3">
                          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--info-soft)] text-sm font-bold text-[var(--info)]">
                            KT
                          </div>
                          <div>
                            <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                              Pihak 1
                            </p>
                            <h4 className="text-lg font-bold">
                              Koordinator Tim
                            </h4>
                          </div>
                        </div>
                        <div className="grid gap-4">
                          <label className="space-y-2">
                            <span className="text-sm font-medium">
                              Label / Jabatan Koordinator
                            </span>
                            <input
                              value={props.draft.approverCoordinatorLabel || ""}
                              onChange={(event) =>
                                props.onChange(
                                  "approverCoordinatorLabel",
                                  event.target.value,
                                )
                              }
                              placeholder="e.g. KOORDINATOR TRC-PB"
                              className={inputClassName}
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-sm font-medium">
                              Nama pejabat
                            </span>
                            <input
                              value={props.draft.approverCoordinator}
                              onChange={(event) =>
                                props.onChange(
                                  "approverCoordinator",
                                  event.target.value,
                                )
                              }
                              placeholder="Nama koordinator tim"
                              className={inputClassName}
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-sm font-medium">NIP</span>
                            <input
                              value={props.draft.approverCoordinatorNip}
                              onChange={(event) =>
                                props.onChange(
                                  "approverCoordinatorNip",
                                  event.target.value,
                                )
                              }
                              placeholder="Nomor induk pegawai"
                              className={inputClassName}
                            />
                          </label>
                        </div>
                      </div>
                      <div className="surface-muted rounded-[24px] p-4">
                        <div className="mb-4 flex items-center gap-3">
                          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--warning-soft)] text-sm font-bold text-[var(--warning)]">
                            KB
                          </div>
                          <div>
                            <p className="text-sm font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">
                              Pihak 2
                            </p>
                            <h4 className="text-lg font-bold">Kepala Bidang</h4>
                          </div>
                        </div>
                        <div className="grid gap-4">
                          <label className="space-y-2">
                            <span className="text-sm font-medium">
                              Nama pejabat
                            </span>
                            <input
                              value={props.draft.approverDivisionHead}
                              onChange={(event) =>
                                props.onChange(
                                  "approverDivisionHead",
                                  event.target.value,
                                )
                              }
                              placeholder="Nama kepala bidang"
                              className={inputClassName}
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-sm font-medium">Jabatan</span>
                            <input
                              value={props.draft.approverDivisionHeadTitle}
                              onChange={(event) =>
                                props.onChange(
                                  "approverDivisionHeadTitle",
                                  event.target.value.toUpperCase(),
                                )
                              }
                              placeholder="Jabatan atau pangkat"
                              className={inputClassName}
                            />
                          </label>
                          <label className="space-y-2">
                            <span className="text-sm font-medium">NIP</span>
                            <input
                              value={props.draft.approverDivisionHeadNip}
                              onChange={(event) =>
                                props.onChange(
                                  "approverDivisionHeadNip",
                                  event.target.value,
                                )
                              }
                              placeholder="Nomor induk pegawai"
                              className={inputClassName}
                            />
                          </label>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          </>
        )}
          </div>
        </div>

        <div className="sticky-fade mt-auto border-t border-[var(--border-soft)] px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="ui-tooltip-group">
              {props.hasDraftContent ? (
                props.draftCacheStatus === "saving" ? (
                  <SpinnerIcon className="h-5 w-5 animate-spin text-[var(--info)]" />
                ) : (
                  <CheckCircleIcon className="h-5 w-5 text-[var(--success)]" />
                )
              ) : (
                <XCircleIcon className="h-5 w-5 text-[var(--danger)] opacity-60" />
              )}
              <div className="ui-tooltip ui-tooltip-left">
                {props.hasDraftContent
                  ? props.draftSavedAt
                    ? `Draft tersimpan lokal - ${formatWitaDateTime(props.draftSavedAt)}`
                    : "Menyiapkan draft..."
                  : "Belum ada form yang disi yang dapat difaucet."}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void props.onHandleResetDraft()}
              disabled={!props.hasDraftContent || props.isEditLoading}
              className="btn-ghost ml-auto text-sm disabled:opacity-50"
            >
              Reset Form
            </button>
            {props.localDraftCount > 0 ? (
              <button
                type="button"
                onClick={props.onOpenSavedDrafts}
                className="btn-secondary text-sm"
              >
                Lihat draft ({props.localDraftCount})
              </button>
            ) : null}
            {props.queuedLocalDraftCount > 0 ? (
              <div className="rounded-full border border-[var(--info-soft)] bg-[var(--info-soft)] px-3 py-2 text-xs font-semibold text-[var(--info)]">
                {props.queuedLocalDraftCount} upload background aktif
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <aside
        className={`panel-glass min-h-0 overflow-hidden rounded-[32px] lg:sticky lg:top-0 ${hClass}`}
      >
        <div className="relative flex h-full min-h-0 flex-col bg-[var(--preview-surface)]">
          <div className="absolute top-0 left-0 right-0 z-20 border-b border-[var(--border-soft)] bg-[var(--surface-panel)]/80 backdrop-blur-xl flex flex-col pointer-events-none">
            {props.navbarPosition === "right" && (
              <div className="pointer-events-auto">{props.navbarSlot}</div>
            )}
            <div className="pointer-events-auto flex flex-row items-center justify-between gap-2 px-3 py-3 sm:px-4 2xl:gap-3 2xl:px-5 2xl:py-4">
              <div className="min-w-0 shrink">
                <p
                  className={`preview-title-pill ${eyebrowClassName} hidden truncate rounded-[10px] px-2 py-1 text-xs font-semibold text-[var(--text-primary)] sm:block sm:text-sm lg:hidden xl:block 2xl:text-lg`}
                >
                  Preview Dokumen
                </p>
              </div>
              <div className="min-w-0 overflow-visible">
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 sm:flex-nowrap sm:gap-2">
                  <div
                    ref={previewSettingsRef}
                    className={`${isMobileOrTablet ? "hidden" : "relative"}`}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewSettingsOpen((open) => !open)}
                      className={`btn-secondary px-2.5 py-2 text-xs sm:px-3 sm:text-sm 2xl:py-2.5 ${
                        previewSettingsOpen ? "bg-[var(--surface-muted)]" : ""
                      }`}
                      aria-label="Buka pengaturan preview dokumen"
                      title="Pengaturan preview"
                    >
                      <GearIcon className="h-4 w-4" />
                    </button>
                    {previewSettingsOpen ? (
                      <div
                        className="pointer-events-auto absolute right-auto top-[calc(100%+10px)] z-30 flex min-h-0 flex-col overflow-hidden rounded-[22px] border border-[var(--border-soft)] shadow-2xl backdrop-blur-sm mt-2"
                        style={{
                          width: "min(96vw, 300px)",
                          maxWidth: "calc(100vw - 24px)",
                          maxHeight: "min(72vh, calc(100vh - 120px))",
                          background:
                            "color-mix(in srgb, var(--surface-panel-strong) 98%, black 2%)",
                        }}
                      >
                        <div className="shrink-0 flex items-start justify-between gap-3 px-4 py-4">
                          <div>
                            <p className="text-sm font-semibold text-[var(--text-primary)]">
                              Custom Settings
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setDraftPreviewSettings(
                                defaultReportPreviewSettings,
                              )
                            }
                            className="text-xs font-semibold text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                          >
                            Reset all
                          </button>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
                          <div className="space-y-4">
                            {previewSections.map((section) => (
                              <section
                                key={section}
                                className="rounded-[18px] border border-[var(--border-soft)] bg-[var(--surface-base)] p-3"
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div>
                                    <p className="text-sm font-semibold text-[var(--text-primary)]">
                                      {previewSectionMeta[section].title}
                                    </p>
                                    <p className="text-[11px] text-[var(--text-muted)]">
                                      {previewSectionMeta[section].selector}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleResetPreviewSection(section)
                                    }
                                    className="text-xs font-semibold text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                                  >
                                    Reset
                                  </button>
                                </div>
                                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                  {section === "content" ? (
                                    <label className="space-y-2 sm:col-span-2">
                                      <span className="text-xs font-medium text-[var(--text-muted)]">
                                        Font family
                                      </span>
                                      <select
                                        value={
                                          draftPreviewSettings.contentFontFamily
                                        }
                                        onChange={(event) =>
                                          setDraftPreviewSettings((current) => ({
                                            ...current,
                                            contentFontFamily:
                                              event.target.value,
                                          }))
                                        }
                                        className={`${inputClassName} w-full px-3 py-2 text-sm`}
                                      >
                                        {previewFontFamilyOptions.map(
                                          (fontFamily) => (
                                            <option
                                              key={fontFamily.label}
                                              value={fontFamily.value}
                                            >
                                              {fontFamily.label}
                                            </option>
                                          ),
                                        )}
                                      </select>
                                    </label>
                                  ) : null}
                                  {previewSettingConfigs
                                    .filter(
                                      (config) => config.section === section,
                                    )
                                    .map((config) => (
                                      <label
                                        key={config.key}
                                        className="space-y-2"
                                      >
                                        <span className="text-xs font-medium text-[var(--text-muted)]">
                                          {config.label}
                                        </span>
                                        <div className="flex items-center gap-2">
                                          <input
                                            type="number"
                                            min={config.min}
                                            max={config.max}
                                            step={config.step}
                                            value={draftPreviewSettings[config.key]}
                                            onChange={(event) => {
                                              const nextValue =
                                                event.target.valueAsNumber;
                                              if (Number.isNaN(nextValue)) {
                                                return;
                                              }
                                              handleDraftPreviewSettingChange(
                                                config.key,
                                                nextValue,
                                              );
                                            }}
                                            className={`${inputClassName} min-w-0 px-3 py-2 text-sm`}
                                          />
                                          {config.unit ? (
                                            <span className="w-8 shrink-0 text-xs font-semibold uppercase text-[var(--text-muted)]">
                                              {config.unit}
                                            </span>
                                          ) : null}
                                        </div>
                                        <p className="text-[11px] text-[var(--text-muted)]">
                                          Min {config.min}
                                          {config.unit} - max {config.max}
                                          {config.unit}
                                        </p>
                                      </label>
                                    ))}
                                </div>
                              </section>
                            ))}
                          </div>
                        </div>
                        <div
                          className="shrink-0 sticky bottom-0 flex items-center justify-between gap-3 border-t border-[var(--border-soft)] px-4 py-3"
                          style={{
                            background:
                              "color-mix(in srgb, var(--surface-panel-strong) 99%, black 1%)",
                          }}
                        >
                          <p className="text-xs text-[var(--text-muted)]">
                            {hasPendingPreviewSettings
                              ? "Ada perubahan yang belum diterapkan."
                              : "Preview sudah sesuai."}
                          </p>
                          <button
                            type="button"
                            onClick={() =>
                              setAppliedPreviewSettings(draftPreviewSettings)
                            }
                            disabled={!hasPendingPreviewSettings}
                            className="btn-primary px-4 py-2 text-sm disabled:opacity-60"
                          >
                            Apply
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                  <div className="mr-1 flex items-center rounded-full border border-[var(--border-soft)] bg-[var(--field-bg)] px-1 py-1">
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewScale((s) =>
                          Math.max(0.4, Number((s - 0.1).toFixed(1))),
                        )
                      }
                      className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-muted)] 2xl:h-7 2xl:w-7"
                      title="Perkecil"
                    >
                      -
                    </button>
                    <span className="w-10 text-center text-[10px] font-medium text-[var(--text-primary)] sm:w-12 sm:text-xs">
                      {Math.round(previewScale * 100)}%
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewScale((s) =>
                          Math.min(1.5, Number((s + 0.1).toFixed(1))),
                        )
                      }
                      className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-muted)] 2xl:h-7 2xl:w-7"
                      title="Perbesar"
                    >
                      +
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 sm:gap-2">
                    <div
                      ref={paperMenuRef}
                      className="relative hidden items-stretch lg:flex"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setPaperMenuOpen(false);
                          if (isMobileOrTablet) {
                            void props.onHandleUnsupportedMobilePrint();
                            return;
                          }
                          void props.onHandlePrint(props.preview);
                        }}
                        className={`btn-secondary px-3 py-2 text-xs sm:px-4 sm:text-sm 2xl:py-2.5 ${
                          isMobileOrTablet ? "" : "rounded-r-none"
                        } ${
                          props.isEditLoading || isMobileOrTablet
                            ? "cursor-not-allowed opacity-60"
                            : ""
                        }`}
                        aria-label={`Print ${props.paperFormat.toUpperCase()} untuk preview laporan`}
                        aria-disabled={props.isEditLoading || isMobileOrTablet}
                      >
                        <PrintIcon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                        <span className="hidden sm:inline">
                          {props.paperFormat.toUpperCase()}
                        </span>
                      </button>
                      {!isMobileOrTablet ? (
                        <button
                          type="button"
                          onClick={() =>
                            setPaperMenuOpen((open) => !open)
                          }
                          className="btn-secondary ml-[2px] rounded-l-none px-2 py-2 text-xs sm:px-3 sm:text-sm 2xl:py-2.5"
                          aria-label={`Pilih ukuran kertas, saat ini ${props.paperFormat.toUpperCase()}`}
                        >
                          <ChevronDownIcon className="h-4 w-4" />
                        </button>
                      ) : null}
                      {!isMobileOrTablet && paperMenuOpen ? (
                        <div
                          className="pointer-events-auto absolute right-0 top-[calc(100%+8px)] z-30 min-w-[156px] rounded-[18px] border border-[var(--border-soft)] p-2 shadow-2xl backdrop-blur-sm"
                          style={{
                            background:
                              "color-mix(in srgb, var(--surface-panel-strong) 97%, black 3%)",
                          }}
                        >
                          {printFormats.map((format) => (
                            <button
                              key={format}
                              type="button"
                              onClick={() => {
                                props.setPaperFormat(format);
                                setPaperMenuOpen(false);
                              }}
                              className="flex w-full items-center justify-between rounded-[14px] px-3 py-2 text-left text-sm uppercase text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)]"
                            >
                              <span>{format}</span>
                              {props.paperFormat === format ? (
                                <CheckIcon className="h-4 w-4 text-[var(--success)]" />
                              ) : format === "a4" ? (
                                <span className="text-xs text-[var(--text-muted)]">
                                  default
                                </span>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  <div ref={saveMenuRef} className="relative flex items-stretch">
                    <AnchoredInlineWarning
                      open={
                        props.showRenameOverwriteWarning &&
                        renameOverwriteWarningDismissedKey !==
                          renameOverwriteCurrentKey
                      }
                      anchorRef={saveButtonRef}
                      placement="left"
                      gap={12}
                      maxWidth={340}
                      instanceKey={props.renameOverwriteWarningKey}
                      onClose={() =>
                        setRenameOverwriteWarningDismissedKey(
                          renameOverwriteCurrentKey,
                        )
                      }
                      summary="Mengganti nama akan menimpa laporan ini."
                      details="Anda akan memperbarui laporan yang sudah ada ini, bukan menjadikannya format untuk laporan baru. Sangat disarankan untuk membuat draft tersendiri guna memudahkan Anda dalam menyusun laporan baru tanpa menghapus data lama. Mohon pastikan kembali bahwa tujuan Anda adalah memang untuk memperbarui laporan terkait."
                    />
                    <button
                      ref={saveButtonRef}
                      type="button"
                      onClick={() => {
                        setSaveMenuOpen(false);
                        if (OFFLINE_EMERGENCY_MODE.disableLoginRequirement) {
                          void props.onSaveLocalDraft(
                            props.loadedLocalDraftSummary ? "update" : undefined,
                          );
                        } else {
                          void props.onSaveReport();
                        }
                      }}
                      disabled={props.submitting || props.isEditLoading || isFormBlockedByHoliday}
                      title={isFormBlockedByHoliday ? `Pengisian dinonaktifkan pada hari libur (${holidayInfo.name || "Akhir Pekan"})` : undefined}
                      className={`btn-primary rounded-r-none px-3 py-2 text-xs sm:px-4 sm:text-sm 2xl:py-2.5 ${isFormBlockedByHoliday ? "opacity-60 cursor-not-allowed" : ""}`}
                    >
                      {props.submitting ? (
                        <span className="inline-flex items-center gap-1.5">
                          <SpinnerIcon className="h-3.5 w-3.5 animate-spin sm:h-4 sm:w-4" />
                          <span className="whitespace-nowrap inline">Menyimpan...</span>
                        </span>
                      ) : (
                        <>
                          <SaveIcon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                          <span className="whitespace-nowrap inline">
                            {OFFLINE_EMERGENCY_MODE.disableLoginRequirement
                              ? (props.loadedLocalDraftSummary ? "Perbarui draft" : "Simpan sebagai draft baru")
                              : (props.duplicateReport ? "Perbarui laporan" : "Simpan laporan")}
                          </span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSaveMenuOpen((open) => !open)}
                      disabled={props.submitting || props.isEditLoading || isFormBlockedByHoliday}
                      className={`btn-primary ml-[2px] rounded-l-none px-2 py-2 text-xs sm:px-3 sm:text-sm 2xl:py-2.5 ${isFormBlockedByHoliday ? "opacity-60 cursor-not-allowed" : ""}`}
                      aria-label="Opsi simpan"
                    >
                      <ChevronDownIcon
                        className={`h-4 w-4 transition-transform ${saveMenuOpen ? "rotate-180" : ""}`}
                      />
                    </button>
                    {saveMenuOpen ? (
                      <div
                        className="pointer-events-auto absolute right-0 top-[calc(100%+8px)] z-30 min-w-[260px] rounded-[18px] border border-[var(--border-soft)] p-1.5 shadow-2xl backdrop-blur-sm"
                        style={{
                          background:
                            "color-mix(in srgb, var(--surface-panel-strong) 97%, black 3%)",
                        }}
                      >
                        {/* Database Upload Option */}
                        {OFFLINE_EMERGENCY_MODE.disableLoginRequirement ? (
                          <button
                            type="button"
                            disabled={true}
                            title="Fungsi pengiriman ke database sedang dinonaktifkan sementara karena database offline."
                            className="flex w-full items-center justify-between rounded-[14px] px-3 py-2 text-left text-sm text-[var(--text-muted)] opacity-50 cursor-not-allowed"
                          >
                            <span className="flex items-center gap-2">
                              <UploadCloudIcon className="h-4 w-4 text-[var(--text-muted)]" />
                              <span>Kirim ke Database</span>
                            </span>
                            <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                              Offline
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setSaveMenuOpen(false);
                              void props.onSaveReport();
                            }}
                            disabled={props.submitting || props.isEditLoading || isFormBlockedByHoliday}
                            className="flex w-full items-center justify-between rounded-[14px] px-3 py-2 text-left text-sm text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)]"
                          >
                            <span className="flex items-center gap-2">
                              <UploadCloudIcon className="h-4 w-4 text-[var(--primary)]" />
                              <span>{props.duplicateReport ? "Perbarui laporan" : "Kirim ke Database"}</span>
                            </span>
                            <span className="text-[10px] font-semibold text-[var(--success)]">
                              Database
                            </span>
                          </button>
                        )}

                        <div className="my-1.5 border-t border-[var(--border-soft)]/60" />

                        {/* Draft Options */}
                        {props.loadedLocalDraftSummary ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSaveMenuOpen(false);
                              void props.onSaveLocalDraft("update");
                            }}
                            className="flex w-full items-center justify-between rounded-[14px] px-3 py-2 text-left text-sm text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)]"
                          >
                            <span>Perbarui draft</span>
                            <span className="text-xs text-[var(--text-muted)]">
                              aktif
                            </span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            setSaveMenuOpen(false);
                            void props.onSaveLocalDraft(
                              props.loadedLocalDraftSummary ? "new" : undefined,
                            );
                          }}
                          className="flex w-full items-center justify-between rounded-[14px] px-3 py-2 text-left text-sm text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)]"
                        >
                          <span>
                            {props.loadedLocalDraftSummary
                              ? "Simpan sbg draft baru"
                              : "Simpan sebagai draft baru"}
                          </span>
                          <span className="text-xs text-[var(--text-muted)]">
                            {props.localDraftCount} draft
                          </span>
                        </button>

                        <div className="my-1.5 border-t border-[var(--border-soft)]/60" />

                        {/* Download PDF Option */}
                        <button
                          type="button"
                          onClick={() => {
                            setSaveMenuOpen(false);
                            void props.onHandleSaveAsPdf(props.preview);
                          }}
                          disabled={
                            props.pdfExportingReportId === props.preview.id ||
                            props.isEditLoading
                          }
                          className="flex w-full items-center justify-between rounded-[14px] px-3 py-2 text-left text-sm text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)] disabled:opacity-60"
                        >
                          <span className="flex items-center gap-2">
                            <FileDownIcon className="h-4 w-4 text-[var(--danger)]" />
                            <span>Download PDF</span>
                          </span>
                          {props.pdfExportingReportId === props.preview.id ? (
                            <SpinnerIcon className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <span className="text-xs text-[var(--text-muted)] uppercase">
                              {props.paperFormat}
                            </span>
                          )}
                        </button>

                        {/* Download Excel Option */}
                        <button
                          type="button"
                          onClick={() => {
                            setSaveMenuOpen(false);
                            void props.onHandleExport(props.preview);
                          }}
                          disabled={
                            props.excelExportingReportId === props.preview.id ||
                            props.isEditLoading
                          }
                          className="flex w-full items-center justify-between rounded-[14px] px-3 py-2 text-left text-sm text-[var(--text-primary)] transition hover:bg-[var(--surface-muted)] disabled:opacity-60"
                        >
                          <span className="flex items-center gap-2">
                            <DownloadIcon className="h-4 w-4 text-[var(--success)]" />
                            <span>Download Excel</span>
                          </span>
                          {props.excelExportingReportId === props.preview.id ? (
                            <SpinnerIcon className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <span className="text-xs text-[var(--text-muted)]">
                              .xlsx
                            </span>
                          )}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
                </div>
              </div>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-5 pt-[8.5rem] md:pt-[5.5rem]">
            <div
              className="mx-auto w-fit transition-transform duration-200 origin-top"
              style={{ transform: `scale(${previewScale})` }}
            >
              <div
                className="mx-auto isolate overflow-hidden rounded-[28px] border border-[var(--border-strong)] transition-colors duration-200"
                style={{
                  width: paperPreview.width,
                  minHeight: paperPreview.minHeight,
                  backgroundColor: "var(--surface-elevated)",
                  boxShadow: "var(--shadow-card)",
                }}
              >
                <style
                  dangerouslySetInnerHTML={{
                    __html: previewStyleTag,
                  }}
                />
                <ReportPdfDocument
                  report={props.preview}
                  headerLines={getHeaderLinesForTeam(props.preview.tim, activeTeamTypes)}
                  onPhotoClick={!isMobileOrTablet ? handlePreviewPhotoClick : undefined}
                />
              </div>
              <p className="mt-4 text-center text-sm font-medium text-[var(--text-muted)]">
                Terakhir diperbarui:{" "}
                {formatWitaDateTime(props.preview.updatedAt)}
              </p>
            </div>
          </div>
        </div>
      </aside>

      {!isMobileOrTablet && photoPopoverIndex !== null && previewPhotos.length > 0 ? (
        <ReportPhotoPopover
          photos={previewPhotos}
          activeIndex={photoPopoverIndex}
          onChangeIndex={setPhotoPopoverIndex}
          onClose={() => setPhotoPopoverIndex(null)}
        />
      ) : null}
    </section>
  );
}
function InfoIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  );
}

function XIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <path d="M18 6L6 18" />
      <path d="M6 6l12 12" />
    </svg>
  );
}

function UploadCloudIcon(props: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={props.className || "h-4 w-4"}
    >
      <path d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" />
      <path d="M12 12v9" />
      <path d="m16 16-4-4-4 4" />
    </svg>
  );
}
