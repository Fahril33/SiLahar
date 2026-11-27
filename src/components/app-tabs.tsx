import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  type CSSProperties,
} from "react";
import type { View } from "../hooks/use-report-dashboard";

function ReportTabIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 2h8l4 4v16H4V2h4z" />
      <path d="M16 2v4h4" />
      <path d="M8 12h8M8 16h8M8 8h4" />
    </svg>
  );
}

function HistoryTabIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 8v5l3 2" />
      <path d="M3.05 11A9 9 0 1 1 4.5 16.5" />
      <path d="M3 16.5V11h5.5" />
    </svg>
  );
}

function RekapTabIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="18" y1="20" x2="18" y2="10" />
      <line x1="12" y1="20" x2="12" y2="4" />
      <line x1="6" y1="20" x2="6" y2="14" />
    </svg>
  );
}

function AdminTabIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2l7 4v6c0 5-3 8-7 10-4-2-7-5-7-10V6l7-4z" />
      <path d="M9.5 12l1.8 1.8L15 10" />
    </svg>
  );
}

const STATIC_TABS: Array<{ key: View; label: string; icon: JSX.Element }> = [
  { key: "entry", label: "Laporan", icon: <ReportTabIcon /> },
  { key: "history", label: "Histori", icon: <HistoryTabIcon /> },
  { key: "rekap", label: "Rekap", icon: <RekapTabIcon /> },
];

type SliderMetrics = {
  width: number;
  x: number;
};

export function AppTabs({
  view,
  onChange,
  userSession,
  reportAccessLocked = false,
}: {
  view: View;
  onChange: (view: View) => void;
  userSession?: any;
  reportAccessLocked?: boolean;
}) {
  const navRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [sliderMetrics, setSliderMetrics] = useState<SliderMetrics>({
    width: 0,
    x: 0,
  });

  const TABS = useMemo(() => [
    ...STATIC_TABS,
    { key: "admin" as const, label: userSession ? "Profil" : "Admin", icon: <AdminTabIcon /> },
  ], [userSession]);

  const activeIndex = Math.max(
    0,
    TABS.findIndex((tab) => tab.key === view),
  );
  const isTabActive = (tabKey: View) => view === tabKey;

  useLayoutEffect(() => {
    const navElement = navRef.current;
    const activeTabElement = tabRefs.current[view];

    if (!navElement || !activeTabElement) {
      return;
    }

    const navRect = navElement.getBoundingClientRect();
    const tabRect = activeTabElement.getBoundingClientRect();

    setSliderMetrics({
      width: tabRect.width,
      x: tabRect.left - navRect.left,
    });
  }, [view]);

  useEffect(() => {
    const navElement = navRef.current;
    if (!navElement) {
      return;
    }

    const syncSliderMetrics = () => {
      const activeTabElement = tabRefs.current[view];
      if (!navElement || !activeTabElement) {
        return;
      }

      const navRect = navElement.getBoundingClientRect();
      const tabRect = activeTabElement.getBoundingClientRect();

      setSliderMetrics({
        width: tabRect.width,
        x: tabRect.left - navRect.left,
      });
    };

    const resizeObserver = new ResizeObserver(syncSliderMetrics);
    resizeObserver.observe(navElement);
    Object.values(tabRefs.current).forEach((tabElement) => {
      if (tabElement) resizeObserver.observe(tabElement);
    });

    window.addEventListener("resize", syncSliderMetrics);
    syncSliderMetrics();

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", syncSliderMetrics);
    };
  }, [view]);

  return (
    <nav
      ref={navRef}
      className="app-tabs-nav"
      style={
        {
          "--active-tab-index": activeIndex,
          "--active-tab-width": `${sliderMetrics.width}px`,
          "--active-tab-x": `${sliderMetrics.x}px`,
        } as CSSProperties
      }
    >
      <span className="app-tabs-slider" aria-hidden="true" />
      {TABS.map((tab) => {
        const isLockedEntry = tab.key === "entry" && reportAccessLocked;
        return (
          <button
            key={tab.key}
            ref={(element) => {
              tabRefs.current[tab.key] = element;
            }}
            type="button"
            onClick={() => onChange(tab.key)}
            aria-label={isLockedEntry ? `${tab.label} (Dibatasi)` : tab.label}
            title={isLockedEntry ? "Akses laporan sedang dibatasi oleh Admin" : undefined}
            className={`app-tabs-button ${
              isTabActive(tab.key)
                ? "app-tabs-button-active"
                : "app-tabs-button-idle"
            } ${isLockedEntry ? "opacity-65" : ""}`}
          >
            <span className="app-tabs-icon lg:hidden" aria-hidden="true">
              {tab.icon}
            </span>
            <span
              className={`app-tabs-label ${
                isTabActive(tab.key) ? "inline" : "hidden lg:inline"
              }`}
            >
              {tab.label}
              {isLockedEntry ? " 🔒" : ""}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
