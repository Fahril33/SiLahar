import { OFFLINE_EMERGENCY_MODE } from "../config/app-mode";

export const DEFAULT_REPORT_ACTION_BLOCK_MESSAGE =
  "Akses halaman dan aksi pengisian laporan sedang dibatasi sementara oleh Admin.";

export type ReportRules = {
  allowAnyReportDate: boolean;
  maxPhotosPerActivity: number;
  systemStartDate: string;
  blockReportActions: boolean;
  reportActionBlockMessage: string;
};

export const initialReportRules: ReportRules = {
  allowAnyReportDate: OFFLINE_EMERGENCY_MODE.forceAllowAnyReportDate,
  maxPhotosPerActivity: 1,
  systemStartDate: "",
  blockReportActions: false,
  reportActionBlockMessage: "",
};

export function resolveReportActionBlockMessage(rules?: Partial<ReportRules> | null): string {
  const customMessage = rules?.reportActionBlockMessage?.trim();
  return customMessage || DEFAULT_REPORT_ACTION_BLOCK_MESSAGE;
}
