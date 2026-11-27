import type { FormEvent } from "react";
import { DEFAULT_REPORT_ACTION_BLOCK_MESSAGE } from "../../types/report-rules";
import { SettingsCard, SettingsToggle } from "./settings-ui";
import { SpinnerIcon } from "./shared";
import type { AdminDashboardViewProps } from "./types";

export function OperationalSettingsPanel(props: AdminDashboardViewProps) {
  const saving = props.adminActiveAction === "save-rules";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void props.onHandleSaveAdminRules();
  }

  return (
    <form onSubmit={handleSubmit}>
      <SettingsCard
        title="Ketentuan pengisian"
        description="Aturan ini berlaku untuk seluruh petugas yang mengisi laporan."
        footer={
          <button type="submit" disabled={props.adminSubmitting || props.loading} className="btn-primary">
            {saving && <SpinnerIcon />}
            {saving ? "Menyimpan…" : "Simpan perubahan"}
          </button>
        }
      >
        <SettingsToggle
          label="Izinkan semua tanggal laporan"
          description="Saat nonaktif, petugas hanya dapat mengisi laporan untuk hari berjalan."
          checked={props.adminRuleDraft.allowAnyReportDate}
          disabled={props.adminSubmitting}
          onChange={(checked) => props.onChangeAdminRule("allowAnyReportDate", checked)}
        />
        <SettingsToggle
          label="Batasi akses halaman & aksi laporan petugas"
          description="Jika aktif, petugas tidak dapat masuk ke halaman Laporan maupun melakukan aksi pengisian/edit/simpan laporan dan akan menerima dialog informasi."
          checked={props.adminRuleDraft.blockReportActions}
          disabled={props.adminSubmitting}
          onChange={(checked) => props.onChangeAdminRule("blockReportActions", checked)}
        />
        <div className="settings-field-stack">
          <label htmlFor="report-action-block-message">
            <span className="settings-label">Pesan informasi pembatasan untuk user</span>
            <span className="settings-hint block">
              Pesan yang ditampilkan pada dialog informasi ketika petugas mencoba mengakses halaman atau aksi laporan. Kosongkan untuk memakai pesan bawaan.
            </span>
          </label>
          <textarea
            id="report-action-block-message"
            rows={3}
            disabled={props.adminSubmitting}
            placeholder={DEFAULT_REPORT_ACTION_BLOCK_MESSAGE}
            value={props.adminRuleDraft.reportActionBlockMessage}
            onChange={(event) =>
              props.onChangeAdminRule("reportActionBlockMessage", event.target.value)
            }
            className="field-input settings-textarea"
          />
        </div>
        <div className="settings-field-row">
          <label htmlFor="max-activity-photos">
            <span className="settings-label">Batas foto per aktivitas</span>
            <span className="settings-hint block">Jumlah foto bukti yang dapat dilampirkan pada setiap aktivitas.</span>
          </label>
          <input
            id="max-activity-photos"
            type="number"
            min="1"
            step="1"
            required
            disabled={props.adminSubmitting}
            value={props.adminRuleDraft.maxPhotosPerActivity}
            onChange={(event) => props.onChangeAdminRule("maxPhotosPerActivity", Number(event.target.value))}
            className="field-input"
          />
        </div>
        <div className="settings-field-row">
          <label htmlFor="system-start-date">
            <span className="settings-label">Tanggal mulai operasional</span>
            <span className="settings-hint block">Tanggal awal perhitungan laporan dan statistik sistem.</span>
          </label>
          <input
            id="system-start-date"
            type="date"
            required
            disabled={props.adminSubmitting}
            value={props.adminRuleDraft.systemStartDate}
            onChange={(event) => props.onChangeAdminRule("systemStartDate", event.target.value)}
            className="field-input"
          />
        </div>
      </SettingsCard>
    </form>
  );
}
