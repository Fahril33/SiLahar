/**
 * Centralized logging utility to reduce console noise during disconnection,
 * protect sensitive information like database URLs, and capture a bounded
 * runtime log buffer for admin diagnostics.
 */

const DB_URL_REGEX = /https:\/\/[^/]+\.(supabase|co|digitaloceanspaces|com)/g;
const CLEAN_LABEL = "[DATABASE]";
const MAX_SYSTEM_LOGS = 200;
const STORAGE_KEY = "silahar:system-runtime-logs";

export type SystemLogLevel = "error" | "warn" | "info";

export type SystemLogEntry = {
  id: string;
  timestamp: string;
  level: SystemLogLevel;
  context: string;
  message: string;
};

type Listener = () => void;
const listeners = new Set<Listener>();

function sanitizeText(value: unknown): string {
  return String(value ?? "").replace(DB_URL_REGEX, CLEAN_LABEL);
}

function loadInitialBuffer(): SystemLogEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SYSTEM_LOGS) : [];
  } catch {
    return [];
  }
}

let runtimeLogs: SystemLogEntry[] = loadInitialBuffer();

function notifyListeners() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  });
}

function persistAndNotify() {
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(runtimeLogs));
    } catch {
      // ignore storage quota error
    }
  }
  if (typeof queueMicrotask === "function") {
    queueMicrotask(notifyListeners);
  } else {
    setTimeout(notifyListeners, 0);
  }
}

export function recordSystemLog(
  level: SystemLogLevel,
  context: string,
  message: string,
) {
  const entry: SystemLogEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    level,
    context: sanitizeText(context || "App"),
    message: sanitizeText(message),
  };
  runtimeLogs = [entry, ...runtimeLogs].slice(0, MAX_SYSTEM_LOGS);
  persistAndNotify();
}

export function getSystemLogs(): SystemLogEntry[] {
  return runtimeLogs;
}

export function clearSystemLogs(): void {
  runtimeLogs = [];
  persistAndNotify();
}

export function subscribeSystemLogs(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Filter and sanitize error messages before logging to the console.
 * Specifically avoids "loud" logging during known offline states.
 */
export function logSafeError(error: any, context?: string) {
  const rawMessage = error?.message || String(error);
  const message = rawMessage.toLowerCase();
  const isNetworkIssue =
    message.includes("failed to fetch") ||
    message.includes("network error") ||
    message.includes("pgrst301") ||
    message.includes("load failed");

  if (typeof window !== "undefined" && !window.navigator.onLine) {
    recordSystemLog("warn", context || "Offline", rawMessage);
    return;
  }

  if (isNetworkIssue) {
    const msg = `Koneksi database terganggu. ${CLEAN_LABEL}`;
    recordSystemLog("warn", context || "Network", msg);
    console.warn(`[${context || "App"}] ${msg}`);
    return;
  }

  const sanitizedMessage = sanitizeText(rawMessage);
  recordSystemLog("error", context || "App", sanitizedMessage);

  if (context) {
    console.error(`[${context}]`, sanitizedMessage);
  } else {
    console.error(sanitizedMessage);
  }
}

/**
 * For secondary warnings that don't need to be loud during DC.
 */
export function logSafeWarn(message: string, error?: any) {
  const sanitized = sanitizeText(message);
  const errorDetail = error ? sanitizeText(error?.message || String(error)) : "";
  recordSystemLog("warn", "Warning", errorDetail ? `${sanitized} ${errorDetail}` : sanitized);

  if (typeof window !== "undefined" && !window.navigator.onLine) return;

  if (errorDetail) {
    console.warn(sanitized, errorDetail);
  } else {
    console.warn(sanitized);
  }
}
