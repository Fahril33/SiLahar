import { useEffect } from "react";
import { createPortal } from "react-dom";
import { supabase } from "../lib/supabase";
import type { PreviewPhotoItem } from "./report-pdf-document";

export interface ReportPhotoPopoverProps {
  photos: PreviewPhotoItem[];
  activeIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
}

/**
 * Floating cardless photo lightbox/popover for desktop report preview.
 * Clicking outside the image, navigation arrows, or thumbnails closes it.
 */
export function ReportPhotoPopover({
  photos,
  activeIndex,
  onChangeIndex,
  onClose,
}: ReportPhotoPopoverProps) {
  const total = photos.length;
  const safeIndex = total > 0 ? Math.max(0, Math.min(activeIndex, total - 1)) : -1;
  const activePhoto = safeIndex >= 0 ? photos[safeIndex] : null;
  const canNavigate = total > 1;

  useEffect(() => {
    if (!activePhoto) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft" && total > 1) {
        event.preventDefault();
        onChangeIndex((safeIndex - 1 + total) % total);
      } else if (event.key === "ArrowRight" && total > 1) {
        event.preventDefault();
        onChangeIndex((safeIndex + 1) % total);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [activePhoto, onChangeIndex, onClose, safeIndex, total]);

  if (!activePhoto || typeof document === "undefined") {
    return null;
  }

  const handlePrev = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canNavigate) return;
    onChangeIndex((safeIndex - 1 + total) % total);
  };

  const handleNext = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canNavigate) return;
    onChangeIndex((safeIndex + 1) % total);
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Perbesar foto dokumentasi"
      onClick={onClose}
      className="fixed inset-0 z-[9999] flex flex-col items-center justify-between bg-black/80 backdrop-blur-sm px-6 py-5 select-none animate-fadeIn"
    >
      {/* Counter tipis di bagian atas (tanpa card) */}
      <div className="flex w-full items-center justify-center pt-1 pointer-events-none">
        <span className="text-xs font-medium tracking-wide text-white/80 drop-shadow">
          {safeIndex + 1} / {total} • Aktivitas #{activePhoto.activityNo} ({activePhoto.timeLabel})
        </span>
      </div>

      {/* Area tengah: Gambar utama di tengah & tombol geser kiri/kanan pada posisi tetap */}
      <div className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        <button
          type="button"
          onClick={handlePrev}
          disabled={!canNavigate}
          aria-label="Foto sebelumnya"
          title="Sebelumnya (Panah Kiri)"
          className={`absolute left-0 top-1/2 -translate-y-1/2 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/45 text-white backdrop-blur-md transition ${
            canNavigate
              ? "cursor-pointer hover:bg-white/25 hover:scale-105 active:scale-95"
              : "cursor-not-allowed opacity-30"
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-5 w-5"
          >
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>

        <img
          key={activePhoto.key}
          src={activePhoto.url}
          alt={activePhoto.alt}
          onClick={(e) => e.stopPropagation()}
          referrerPolicy="no-referrer"
          onError={(e) => {
            if (activePhoto.fallbackStoragePath && supabase) {
              const { data } = supabase.storage
                .from("daily-report-proofs")
                .getPublicUrl(activePhoto.fallbackStoragePath);
              if (data?.publicUrl && e.currentTarget.src !== data.publicUrl) {
                e.currentTarget.src = data.publicUrl;
              }
            }
          }}
          className="max-h-[72vh] max-w-[calc(100vw-11rem)] rounded-lg object-contain shadow-[0_20px_60px_rgba(0,0,0,0.65)]"
        />

        <button
          type="button"
          onClick={handleNext}
          disabled={!canNavigate}
          aria-label="Foto berikutnya"
          title="Berikutnya (Panah Kanan)"
          className={`absolute right-0 top-1/2 -translate-y-1/2 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/45 text-white backdrop-blur-md transition ${
            canNavigate
              ? "cursor-pointer hover:bg-white/25 hover:scale-105 active:scale-95"
              : "cursor-not-allowed opacity-30"
          }`}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-5 w-5"
          >
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      </div>

      {/* Daftar thumbnail kecil di bagian bawah (tanpa card) */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-fit max-w-[90vw] items-center justify-start sm:justify-center gap-2.5 overflow-x-auto px-2 py-2"
      >
        {photos.map((item, idx) => {
          const isActive = idx === safeIndex;
          return (
            <button
              key={item.key}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChangeIndex(idx);
              }}
              aria-label={`Pilih gambar ${idx + 1}: ${item.alt}`}
              className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-lg transition-all duration-150 cursor-pointer ${
                isActive
                  ? "ring-2 ring-white scale-110 opacity-100 shadow-lg"
                  : "opacity-50 hover:opacity-85 hover:scale-105"
              }`}
            >
              <img
                src={item.url}
                alt={item.alt}
                referrerPolicy="no-referrer"
                onError={(e) => {
                  if (item.fallbackStoragePath && supabase) {
                    const { data } = supabase.storage
                      .from("daily-report-proofs")
                      .getPublicUrl(item.fallbackStoragePath);
                    if (data?.publicUrl && e.currentTarget.src !== data.publicUrl) {
                      e.currentTarget.src = data.publicUrl;
                    }
                  }
                }}
                className="h-full w-full object-cover"
              />
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
