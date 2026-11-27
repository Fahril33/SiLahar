import type { Report } from "../types/report";
import type { TeamType } from "../types/team-type";
import { supabase } from "../lib/supabase";
import { getCachedSignatureDataUrl, loadCachedTeamTypes } from "../lib/storage";
import {
  JAN_MAR_PUSDALOPS_COORDINATOR,
  isJanToMarPeriod,
  isPusdalopsTeam,
  getRegisteredCoordinatorForTeam,
} from "../lib/report-template-defaults";

export interface PreviewPhotoItem {
  key: string;
  url: string;
  fallbackStoragePath?: string;
  alt: string;
  activityNo: number;
  activityDescription: string;
  timeLabel: string;
}

/**
 * Resolves a report photo's displayable URL, falling back to public Supabase storage URL.
 */
export function resolveReportPhotoUrl(photo: {
  publicUrl?: string;
  storagePath?: string;
}): string {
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
  return photoUrl || "";
}

/**
 * Extracts flattened photo metadata from a report in exact document display order.
 */
export function extractReportPreviewPhotos(report: Report): PreviewPhotoItem[] {
  const items: PreviewPhotoItem[] = [];
  report.activities.forEach((activity) => {
    activity.photos.forEach((photo, photoIdx) => {
      const url = resolveReportPhotoUrl(photo);
      if (!url) return;
      items.push({
        key: `${activity.id || activity.no}_${photo.id || photo.storagePath || photoIdx}`,
        url,
        fallbackStoragePath: photo.storagePath,
        alt: photo.originalFileName || `Bukti aktivitas ${activity.no}`,
        activityNo: activity.no,
        activityDescription: activity.description?.trim() || "-",
        timeLabel: `${activity.startTime} - ${activity.endTime} WITA`,
      });
    });
  });
  return items;
}

export function ReportPdfDocument(props: {
  report: Report;
  headerLines?: string[];
  onPhotoClick?: (photoKey: string) => void;
}) {
  const { report, onPhotoClick } = props;
  const isPusdalops = isPusdalopsTeam(report.tim);
  const isJanMar = isJanToMarPeriod(report.reportDate || report.tanggal);
  const useJanMarPusdalops = isPusdalops && isJanMar;

  const registeredCoord = getRegisteredCoordinatorForTeam(
    report.tim,
    loadCachedTeamTypes<TeamType[]>(),
    null,
    report.reportDate || report.tanggal,
  );

  const coordinatorName =
    registeredCoord.coordinatorName ||
    (useJanMarPusdalops
      ? JAN_MAR_PUSDALOPS_COORDINATOR.officialName
      : (report.approverCoordinator || "-"));
  const coordinatorNip =
    registeredCoord.coordinatorNip ||
    (useJanMarPusdalops
      ? JAN_MAR_PUSDALOPS_COORDINATOR.officialNip
      : (report.approverCoordinatorNip || "-"));
  const coordinatorLabel =
    registeredCoord.coordinatorLabel ||
    (useJanMarPusdalops
      ? JAN_MAR_PUSDALOPS_COORDINATOR.scopeLabel
      : (report.approverCoordinatorLabel || "KOORDINATOR TIM"));

  const coordinatorSignatureUrl =
    registeredCoord.signatureUrl ||
    report.approverCoordinatorSignatureUrl;
  const coordinatorSignature =
    getCachedSignatureDataUrl(coordinatorSignatureUrl) ||
    coordinatorSignatureUrl;
  const divisionHeadSignature =
    getCachedSignatureDataUrl(report.approverDivisionHeadSignatureUrl) ||
    report.approverDivisionHeadSignatureUrl;

  const activeHeaders =
    props.headerLines && props.headerLines.length > 0
      ? props.headerLines
      : report.headerLines && report.headerLines.length > 0
      ? report.headerLines
      : [
          "LAPORAN HARIAN KINERJA TIM REAKSI CEPAT",
          "BADAN PENANGGULANGAN BENCANA DAERAH PROVINSI SULAWESI TENGAH",
          "TAHUN ANGGARAN 2026",
        ];

  return (
    <article className="pdf-report-page">
      <header className="pdf-report-header">
        {activeHeaders.map((line, idx) => (
          <p key={idx}>{line}</p>
        ))}
      </header>

      <section className="pdf-report-identity">
        <table>
          <tbody>
            <tr>
              <td>NAMA</td>
              <td>:</td>
              <td>{report.nama || "-"}</td>
            </tr>
            <tr>
              <td>HARI/TANGGAL</td>
              <td>:</td>
              <td>{report.tanggal || "-"}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="pdf-report-main-table">
        <table>
          <thead>
            <tr>
              <th className="col-no">NO</th>
              <th className="col-detail">DETAIL AKTIVITAS YANG DILAKSANAKAN</th>
              <th className="col-time">WAKTU PELAKSANAAN</th>
              <th className="col-proof">BUKTI DOKUMENTASI</th>
            </tr>
          </thead>
          <tbody>
            {report.activities.length === 0 ? (
              <tr>
                <td colSpan={4} className="empty-table-cell" style={{ textAlign: "center", padding: "14px" }}>
                  Tidak ada data aktivitas.
                </td>
              </tr>
            ) : (
              report.activities.map((activity) => (
              <tr key={activity.id || activity.no}>
                <td className="no-cell">{activity.no}</td>
                <td className="detail-cell">{activity.description?.trim() || "-"}</td>
                <td className="time-cell">
                  {activity.startTime} - {activity.endTime} WITA
                </td>
                <td className="proof-cell">
                  {activity.photos.length > 0 ? (
                    <div className="proof-images-container">
                      {activity.photos.map((photo, photoIdx) => {
                        const photoUrl = resolveReportPhotoUrl(photo);
                        const photoKey = `${activity.id || activity.no}_${photo.id || photo.storagePath || photoIdx}`;
                        const isInteractive = Boolean(onPhotoClick && photoUrl);
                        const imgElement = (
                          <img
                            key={photo.id || photo.storagePath || photoUrl || photoIdx}
                            src={photoUrl}
                            alt={photo.originalFileName || "Bukti aktivitas"}
                            className="proof-image"
                            loading="eager"
                            decoding="sync"
                            {...{ fetchpriority: "high" }}
                            referrerPolicy="no-referrer"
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

                        if (!isInteractive) {
                          return imgElement;
                        }

                        return (
                          <div
                            key={photo.id || photo.storagePath || photoUrl || photoIdx}
                            className="proof-image-trigger"
                            title="Klik untuk perbesar foto"
                            onClick={(e) => {
                              e.stopPropagation();
                              onPhotoClick?.(photoKey);
                            }}
                          >
                            {imgElement}
                            <span className="proof-image-maximize-badge" aria-hidden="true">
                              <svg
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                width="15"
                                height="15"
                              >
                                <polyline points="15 3 21 3 21 9" />
                                <polyline points="9 21 3 21 3 15" />
                                <line x1="21" y1="3" x2="14" y2="10" />
                                <line x1="3" y1="21" x2="10" y2="14" />
                              </svg>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <span>-</span>
                  )}
                </td>
              </tr>
            )))}
          </tbody>
        </table>
      </section>

      <section className="pdf-report-approval">
        <p className="approval-title">PERSETUJUAN</p>
        <div className="approval-grid">
          <section className="approval-column">
            <p className="approval-role">{coordinatorLabel}</p>
            <div className="signature-space">
              {coordinatorSignature ? (
                <img
                  src={coordinatorSignature}
                  alt={`TTD ${coordinatorName}`}
                  className="approval-signature-img"
                  loading="eager"
                />
              ) : null}
            </div>
            <p className="approval-name">{coordinatorName}</p>
            <p className="approval-meta">
              NIP: {coordinatorNip}
            </p>
          </section>

          <section className="approval-column">
            <p className="approval-role">
              KEPALA BIDANG KEDARURATAN &amp; LOGISTIK
            </p>
            <div className="signature-space">
              {divisionHeadSignature ? (
                <img
                  src={divisionHeadSignature}
                  alt={`TTD ${report.approverDivisionHead}`}
                  className="approval-signature-img"
                  loading="eager"
                />
              ) : null}
            </div>
            <p className="approval-name">
              {report.approverDivisionHead || "-"}
            </p>
            <p className="approval-meta">
              Pangkat: {report.approverDivisionHeadTitle || "-"}
            </p>
            <p className="approval-meta">
              NIP: {report.approverDivisionHeadNip || "-"}
            </p>
          </section>
        </div>
      </section>

      <section className="pdf-report-notes">
        <p className="notes-title">CAT.</p>
        <ol>
          {report.notes.map((note, index) => (
            <li key={`${note}-${index}`}>{note}</li>
          ))}
        </ol>
      </section>
    </article>
  );
}
