import type { ExcelReportTemplate } from "../types/excel-template";
import { supabase, getSettingsSupabaseClients } from "./supabase";
import { logSafeError } from "./logger";
import { recordAuditEvent } from "./audit-log-service";
import { getWitaToday } from "./time";

const EXCEL_TEMPLATE_BUCKET = "report-excel-templates";
const EXCEL_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const DEFAULT_LOCAL_EXCEL_TEMPLATE: ExcelReportTemplate = {
  id: "local-default-excel-template",
  templateName: "Template Bawaan Sistem (Lokal)",
  cacheVersion: "v1-local",
  storagePath: "",
  publicUrl: "/template-laporan-harian.xlsx",
  isActive: true,
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
};

type ExcelReportTemplateRow = {
  id: string;
  template_name: string;
  cache_version: string;
  storage_path: string;
  public_url: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

function sanitizeTemplateFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-");
}

function mapExcelTemplateRow(
  row: ExcelReportTemplateRow,
): ExcelReportTemplate {
  return {
    id: row.id,
    templateName: row.template_name,
    cacheVersion: row.cache_version,
    storagePath: row.storage_path,
    publicUrl: row.public_url,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function buildAutoExcelTemplateName(
  cacheVersion: string,
  templateDate = getWitaToday(),
) {
  return `Template-format-excel_${templateDate}_${cacheVersion.trim() || "v1"}`;
}

export function resolveNextExcelTemplateVersion(
  templates: Array<{ cacheVersion: string }>,
) {
  const maxVersionNumber = templates.reduce((maxValue, template) => {
    const versionMatch = template.cacheVersion.trim().match(/^v(\d+)$/i);
    const versionNumber = versionMatch ? Number(versionMatch[1]) : 0;
    return Math.max(maxValue, Number.isFinite(versionNumber) ? versionNumber : 0);
  }, 0);

  return `v${maxVersionNumber + 1}`;
}

export async function fetchExcelReportTemplates() {
  const clients = getSettingsSupabaseClients();
  if (clients.length === 0) {
    return [];
  }

  for (const client of clients) {
    try {
      const { data, error } = await client
        .from("excel_report_templates")
        .select(
          "id, template_name, cache_version, storage_path, public_url, is_active, created_at, updated_at",
        )
        .order("is_active", { ascending: false })
        .order("updated_at", { ascending: false });

      if (!error && data && data.length > 0) {
        return (data ?? []).map((row) =>
          mapExcelTemplateRow(row as ExcelReportTemplateRow),
        );
      }
    } catch {
      // try next client
    }
  }

  return [];
}

export async function uploadExcelReportTemplate(
  file: File,
  templateName: string,
  cacheVersion: string,
) {
  if (!supabase) {
    throw new Error("Supabase client belum terkonfigurasi.");
  }

  const normalizedName = templateName.trim();
  const normalizedVersion = cacheVersion.trim() || "v1";

  if (!normalizedName) {
    throw new Error("Nama template Excel wajib diisi.");
  }

  if (!file.name.toLowerCase().endsWith(".xlsx")) {
    throw new Error("Template Excel wajib berformat .xlsx.");
  }

  const storagePath = `${normalizedVersion}/${Date.now()}-${sanitizeTemplateFileName(file.name)}`;

  const { error: uploadError } = await supabase.storage
    .from(EXCEL_TEMPLATE_BUCKET)
    .upload(storagePath, file, {
      cacheControl: "3600",
      upsert: false,
      contentType: file.type || EXCEL_MIME_TYPE,
    });

  if (uploadError) {
    throw uploadError;
  }

  const { data: publicUrlData } = supabase.storage
    .from(EXCEL_TEMPLATE_BUCKET)
    .getPublicUrl(storagePath);

  const { error: insertError } = await supabase
    .from("excel_report_templates")
    .insert({
      template_name: normalizedName,
      cache_version: normalizedVersion,
      storage_path: storagePath,
      public_url: publicUrlData.publicUrl,
      is_active: false,
    });

  if (insertError) {
    await supabase.storage.from(EXCEL_TEMPLATE_BUCKET).remove([storagePath]);
    throw insertError;
  }

  await recordAuditEvent({
    category: "settings",
    event: "settings.excel_template.upload",
    title: "Template Excel diunggah",
    actionType: "create",
    targetLabel: normalizedName,
    after: {
      templateName: normalizedName,
      cacheVersion: normalizedVersion,
    },
    summary: `Template Excel baru "${normalizedName}" (versi ${normalizedVersion}) diunggah`,
  });
}

export async function activateExcelReportTemplate(templateId: string) {
  if (!supabase) {
    throw new Error("Supabase client belum terkonfigurasi.");
  }

  const { error } = await supabase.rpc("set_active_excel_report_template", {
    template_id_input: templateId,
  });

  if (error) {
    throw error;
  }

  await recordAuditEvent({
    category: "settings",
    event: "settings.excel_template.activate",
    title: "Template Excel diaktifkan",
    actionType: "update",
    targetLabel: templateId,
    after: { activeTemplateId: templateId },
    summary: `Mengaktifkan template Excel (${templateId}) sebagai template utama`,
  });
}

export async function updateExcelReportTemplateMetadata(
  templateId: string,
  templateName: string,
  cacheVersion: string,
) {
  if (!supabase) {
    throw new Error("Supabase client belum terkonfigurasi.");
  }

  const normalizedName = templateName.trim();
  const normalizedVersion = cacheVersion.trim() || "v1";

  if (!normalizedName) {
    throw new Error("Nama template Excel wajib diisi.");
  }

  const { error } = await supabase
    .from("excel_report_templates")
    .update({
      template_name: normalizedName,
      cache_version: normalizedVersion,
    })
    .eq("id", templateId);

  if (error) {
    throw error;
  }

  await recordAuditEvent({
    category: "settings",
    event: "settings.excel_template.rename",
    title: "Metadata template Excel diubah",
    actionType: "update",
    targetLabel: normalizedName,
    after: {
      templateId,
      templateName: normalizedName,
      cacheVersion: normalizedVersion,
    },
    summary: `Template Excel (${templateId.slice(0, 8)}) diubah menjadi "${normalizedName}" (${normalizedVersion})`,
  });
}

export async function deleteExcelReportTemplate(template: ExcelReportTemplate) {
  if (!supabase) {
    throw new Error("Supabase client belum terkonfigurasi.");
  }

  if (template.isActive) {
    throw new Error("Template Excel aktif tidak bisa dihapus sebelum diganti.");
  }

  const { error: deleteError } = await supabase
    .from("excel_report_templates")
    .delete()
    .eq("id", template.id);

  if (deleteError) {
    throw deleteError;
  }

  const { error: removeStorageError } = await supabase.storage
    .from(EXCEL_TEMPLATE_BUCKET)
    .remove([template.storagePath]);

  if (removeStorageError) {
    logSafeError(removeStorageError, "Library/DeleteExcelStorage");
  }

  await recordAuditEvent({
    category: "settings",
    event: "settings.excel_template.delete",
    title: "Template Excel dihapus",
    actionType: "delete",
    targetLabel: template.templateName,
    summary: `Template Excel "${template.templateName}" dihapus dari sistem`,
    details: { templateId: template.id, storagePath: template.storagePath },
  });
}
