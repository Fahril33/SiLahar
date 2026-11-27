import { isSameReporterName } from "./reporter-name";
import { getRegisteredCoordinatorForTeam } from "./report-template-defaults";
import type { DraftReport, Report, ReporterDirectoryProfile } from "../types/report";
import type { ReportTemplateConfig } from "../types/report-template";
import type { TeamType } from "../types/team-type";

export interface TeamOptionItem {
  code: string;
  name: string;
}

const DEFAULT_TEAM_OPTIONS: TeamOptionItem[] = [
  { code: "PUSDALOPS", name: "PUSDALOPS" },
  { code: "TRC", name: "TRC" },
];

const USER_TEAM_OVERRIDE_PREFIX = "silahar:user-team-override:";

export function getTeamOptions(teamTypes?: TeamType[] | null): TeamOptionItem[] {
  if (!teamTypes || teamTypes.length === 0) {
    return DEFAULT_TEAM_OPTIONS;
  }

  return teamTypes.map((team) => ({
    code: (team.code || team.name).trim().toUpperCase(),
    name: team.name,
  }));
}

export function normalizeTeamCode(
  tim?: string | null,
  teamTypes?: TeamType[] | null,
): string {
  const clean = (tim || "").trim();
  if (!clean) return "";
  const upper = clean.toUpperCase();

  if (teamTypes && teamTypes.length > 0) {
    const matched = teamTypes.find((team) => {
      const code = (team.code || "").trim().toUpperCase();
      const name = (team.name || "").trim().toUpperCase();
      return code === upper || name === upper;
    });
    if (matched) {
      return (matched.code || matched.name).trim().toUpperCase();
    }
  }

  if (upper.includes("PUSDALOPS")) return "PUSDALOPS";
  if (upper === "TRC" || upper.includes("TIM REAKSI CEPAT")) return "TRC";
  return upper;
}

export function getTeamDisplayName(
  tim?: string | null,
  teamTypes?: TeamType[] | null,
): string {
  const normalized = normalizeTeamCode(tim, teamTypes);
  if (!normalized) return "-";
  const matched = getTeamOptions(teamTypes).find((opt) => opt.code === normalized);
  return matched ? matched.name : normalized;
}

export function buildCoordinatorPatchForTeam(
  tim: string,
  teamTypes?: TeamType[] | null,
  templateConfig?: ReportTemplateConfig | null,
  reportDate?: string | null,
): Pick<
  DraftReport,
  | "tim"
  | "approverCoordinator"
  | "approverCoordinatorNip"
  | "approverCoordinatorLabel"
  | "approverCoordinatorSignatureUrl"
  | "approverCoordinatorTemplateId"
> {
  const normalizedTim = normalizeTeamCode(tim, teamTypes) || tim.trim().toUpperCase() || "PUSDALOPS";
  const coord = getRegisteredCoordinatorForTeam(
    normalizedTim,
    teamTypes,
    templateConfig,
    reportDate,
  );

  return {
    tim: normalizedTim,
    approverCoordinatorTemplateId: coord.templateId ?? null,
    approverCoordinator: coord.coordinatorName || "",
    approverCoordinatorNip: coord.coordinatorNip || "",
    approverCoordinatorLabel:
      coord.coordinatorLabel || `KOORDINATOR ${normalizedTim}`,
    approverCoordinatorSignatureUrl: coord.signatureUrl || "",
  };
}

export function getLocalUserTeamOverride(userId?: string | null): string | null {
  if (typeof window === "undefined" || !userId || !userId.trim()) return null;
  const val = window.localStorage.getItem(`${USER_TEAM_OVERRIDE_PREFIX}${userId.trim()}`);
  return val && val.trim() ? val.trim().toUpperCase() : null;
}

export function setLocalUserTeamOverride(
  userId?: string | null,
  team?: string | null,
): void {
  if (typeof window === "undefined" || !userId || !userId.trim()) return;
  const key = `${USER_TEAM_OVERRIDE_PREFIX}${userId.trim()}`;
  const clean = (team || "").trim().toUpperCase();
  if (clean) {
    window.localStorage.setItem(key, clean);
  } else {
    window.localStorage.removeItem(key);
  }
}

export type TeamRegistrationSource = "profile" | "history" | "unregistered";

export interface ReporterTeamResolution {
  /** Authoritative registered team (profile unit_name OR strong consistent history >= 2 reports >= 75%). */
  registeredTeam: string | null;
  registrationSource: TeamRegistrationSource;
  /** Expected team used for pre-submit / inline mismatch check (includes 1-report history too). */
  expectedTeamForCheck: string | null;
  checkSource: "profile" | "history" | null;
  checkReason: string;
  totalDbReports: number;
  dominantTeam: string | null;
  dominantCount: number;
  countsByTeam: Record<string, number>;
}

/**
 * Resolves a reporter's registered or habitual team from DB profile (`unit_name`) and previous DB reports.
 * Never mutates drafts automatically; purely analytical so UI & pre-submit checks can guard safely.
 */
export function resolveReporterTeam(params: {
  reporterName?: string | null;
  reports: Report[];
  reporterProfiles?: ReporterDirectoryProfile[];
  userSession?: ReporterDirectoryProfile | null;
  teamTypes?: TeamType[] | null;
}): ReporterTeamResolution {
  const cleanName = (params.reporterName || "").trim();
  const teamTypes = params.teamTypes;

  // 1. Check explicit profile unit_name (userSession or reporterProfiles)
  const sessionMatches = Boolean(
    cleanName &&
      params.userSession &&
      isSameReporterName(params.userSession.fullName, cleanName),
  );
  const matchingProfile = cleanName
    ? params.reporterProfiles?.find((p) => isSameReporterName(p.fullName, cleanName)) ?? null
    : null;

  const profileId =
    (sessionMatches ? params.userSession?.id : null) ??
    matchingProfile?.id ??
    null;

  // Prefer explicit DB unit_name; fall back to local explicit user override only if DB unit_name is not populated
  const rawExplicitTeam =
    (matchingProfile?.unitName && matchingProfile.unitName.trim()) ||
    (sessionMatches && params.userSession?.unitName && params.userSession.unitName.trim()) ||
    getLocalUserTeamOverride(profileId) ||
    "";

  const explicitTeam = rawExplicitTeam
    ? normalizeTeamCode(rawExplicitTeam, teamTypes)
    : null;

  // 2. Analyze persisted DB report history for this reporter
  const countsByTeam: Record<string, number> = {};
  let totalDbReports = 0;

  if (cleanName) {
    for (const report of params.reports) {
      if (report.source === "local") continue;
      if (!isSameReporterName(report.nama, cleanName)) continue;
      const code = normalizeTeamCode(report.tim, teamTypes);
      if (!code) continue;
      countsByTeam[code] = (countsByTeam[code] || 0) + 1;
      totalDbReports += 1;
    }
  }

  let dominantTeam: string | null = null;
  let dominantCount = 0;
  let hasTie = false;

  for (const [code, count] of Object.entries(countsByTeam)) {
    if (count > dominantCount) {
      dominantTeam = code;
      dominantCount = count;
      hasTie = false;
    } else if (count === dominantCount) {
      hasTie = true;
    }
  }

  if (hasTie && totalDbReports > 0) {
    // Ambiguous 50/50 split in DB history without explicit profile unit_name
    dominantTeam = null;
  }

  const dominantRatio = totalDbReports > 0 ? dominantCount / totalDbReports : 0;

  // Clear history qualifies for locking input in EntryView when user has >= 2 consistent DB reports (>= 75%)
  const hasStrongHistoryTeam = Boolean(
    dominantTeam && totalDbReports >= 2 && dominantCount >= 2 && dominantRatio >= 0.75,
  );

  // Even a single unambiguous DB report or >= 60% majority is helpful for pre-submit warning check
  const hasCheckableHistoryTeam = Boolean(
    dominantTeam && totalDbReports >= 1 && dominantRatio >= 0.6,
  );

  const registeredTeam = explicitTeam || (hasStrongHistoryTeam ? dominantTeam : null);
  const registrationSource: TeamRegistrationSource = explicitTeam
    ? "profile"
    : hasStrongHistoryTeam
      ? "history"
      : "unregistered";

  const expectedTeamForCheck =
    explicitTeam || (hasCheckableHistoryTeam ? dominantTeam : null);

  const checkSource: "profile" | "history" | null = explicitTeam
    ? "profile"
    : hasCheckableHistoryTeam
      ? "history"
      : null;

  let checkReason = "";
  if (checkSource === "profile" && explicitTeam) {
    const teamDisplay = getTeamDisplayName(explicitTeam, teamTypes);
    checkReason =
      totalDbReports > 0 && dominantTeam === explicitTeam
        ? `terdaftar pada profil akun sebagai tim ${teamDisplay} (${dominantCount} dari ${totalDbReports} laporan DB sebelumnya)`
        : `terdaftar pada profil akun sebagai tim ${teamDisplay}`;
  } else if (checkSource === "history" && dominantTeam) {
    const teamDisplay = getTeamDisplayName(dominantTeam, teamTypes);
    checkReason = `riwayat ${dominantCount} dari ${totalDbReports} laporan sebelumnya di database menggunakan tim ${teamDisplay}`;
  }

  return {
    registeredTeam,
    registrationSource,
    expectedTeamForCheck,
    checkSource,
    checkReason,
    totalDbReports,
    dominantTeam,
    dominantCount,
    countsByTeam,
  };
}
