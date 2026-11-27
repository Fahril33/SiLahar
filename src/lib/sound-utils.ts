
import animeWow from "../assets/sounds/success/anime-wow-sound-effect.mp3";
import kidsCheering from "../assets/sounds/success/kids-cheering-sound-effect-no-copyright-free-to-use.mp3";

import errorMp3 from "../assets/sounds/fail/error_CDOxCYm.mp3";
import faaah from "../assets/sounds/fail/faaah.mp3";
import movie1 from "../assets/sounds/fail/movie_1.mp3";
import spongebobFail from "../assets/sounds/fail/spongebob-fail.mp3";
import vineBoom from "../assets/sounds/fail/vine-boom.mp3";
import type {
  NotificationSettings,
  NotificationSoundConfig,
} from "../types/notification-settings";

export const SUCCESS_SOUNDS: Record<string, string> = {
  "anime-wow-sound-effect.mp3": animeWow,
  "kids-cheering-sound-effect-no-copyright-free-to-use.mp3": kidsCheering,
};

export const FAIL_SOUNDS: Record<string, string> = {
  "error_CDOxCYm.mp3": errorMp3,
  "faaah.mp3": faaah,
  "movie_1.mp3": movie1,
  "spongebob-fail.mp3": spongebobFail,
  "vine-boom.mp3": vineBoom,
};

const GLOBAL_RULES_STORAGE_KEY = "silahar:notification-settings";

let runtimeNotificationSettings: NotificationSettings | null = null;

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  showAdminSoundSettings: true,
  disableSoundResponsesForAllUsers: false,
  success: {
    mode: "random",
    specificFile: null,
  },
  fail: {
    mode: "random",
    specificFile: null,
  },
};

export function loadNotificationSettings(): NotificationSettings {
  if (runtimeNotificationSettings) {
    return runtimeNotificationSettings;
  }

  if (typeof window === "undefined") return DEFAULT_NOTIFICATION_SETTINGS;
  const stored = window.localStorage.getItem(GLOBAL_RULES_STORAGE_KEY);
  if (!stored) return DEFAULT_NOTIFICATION_SETTINGS;
  try {
    const parsedRaw = JSON.parse(stored) as Partial<NotificationSettings>;
    const parsed = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      ...parsedRaw,
      success: {
        ...DEFAULT_NOTIFICATION_SETTINGS.success,
        ...(parsedRaw.success ?? {}),
      },
      fail: {
        ...DEFAULT_NOTIFICATION_SETTINGS.fail,
        ...(parsedRaw.fail ?? {}),
      },
    };
    runtimeNotificationSettings = parsed;
    return parsed;
  } catch {
    return DEFAULT_NOTIFICATION_SETTINGS;
  }
}

export function saveNotificationSettings(settings: NotificationSettings) {
  runtimeNotificationSettings = settings;
  if (typeof window === "undefined") return;
  window.localStorage.setItem(
    GLOBAL_RULES_STORAGE_KEY,
    JSON.stringify(settings),
  );
}

export function setRuntimeNotificationSettings(settings: NotificationSettings) {
  runtimeNotificationSettings = settings;
}

const audioCache = new Map<string, HTMLAudioElement>();

export function preloadSounds() {
  if (typeof window === "undefined") return;

  const allSounds = { ...SUCCESS_SOUNDS, ...FAIL_SOUNDS };
  Object.values(allSounds).forEach((url) => {
    if (!audioCache.has(url)) {
      const audio = new Audio(url);
      audio.preload = "auto";
      audio.load();
      audioCache.set(url, audio);
    }
  });
}

const USER_SOUND_STORAGE_KEY = "silahar:user-sound-enabled";
const USER_SESSION_STORAGE_KEY = "silahar:user-session";

function resolveActiveUserId(userId?: string | null): string | null {
  if (userId && userId.trim()) return userId.trim();
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(USER_SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { id?: string } | null;
    return parsed?.id && parsed.id.trim() ? parsed.id.trim() : null;
  } catch {
    return null;
  }
}

export function getUserSoundPreference(userId?: string | null): boolean | null {
  if (typeof window === "undefined") return null;
  const resolvedUserId = resolveActiveUserId(userId);
  if (resolvedUserId) {
    const perUserStored = window.localStorage.getItem(
      `${USER_SOUND_STORAGE_KEY}:${resolvedUserId}`,
    );
    if (perUserStored === "true") return true;
    if (perUserStored === "false") return false;
  }

  const legacyStored = window.localStorage.getItem(USER_SOUND_STORAGE_KEY);
  if (legacyStored === "true") return true;
  if (legacyStored === "false") return false;

  return null;
}

export function hasUserSoundOverride(userId?: string | null): boolean {
  return getUserSoundPreference(userId) !== null;
}

export function isUserSoundEnabled(userId?: string | null): boolean {
  const preference = getUserSoundPreference(userId);
  if (preference !== null) {
    return preference;
  }
  return !loadNotificationSettings().disableSoundResponsesForAllUsers;
}

export function setUserSoundEnabled(enabled: boolean, userId?: string | null): void {
  if (typeof window === "undefined") return;
  const resolvedUserId = resolveActiveUserId(userId);
  if (resolvedUserId) {
    window.localStorage.setItem(
      `${USER_SOUND_STORAGE_KEY}:${resolvedUserId}`,
      enabled ? "true" : "false",
    );
    window.localStorage.removeItem(USER_SOUND_STORAGE_KEY);
  } else {
    window.localStorage.setItem(USER_SOUND_STORAGE_KEY, enabled ? "true" : "false");
  }
}

export function playSound(
  type: "success" | "fail",
  settingsOverride?: Partial<NotificationSettings>,
  forcePlay?: boolean,
) {
  const baseSettings = loadNotificationSettings();
  const notificationSettings = {
    ...baseSettings,
    ...settingsOverride,
    success: {
      ...baseSettings.success,
      ...(settingsOverride?.success ?? {}),
    },
    fail: {
      ...baseSettings.fail,
      ...(settingsOverride?.fail ?? {}),
    },
  };

  if (!forcePlay) {
    const userPreference = getUserSoundPreference();
    if (userPreference === false) {
      return;
    }
    if (userPreference === null && notificationSettings.disableSoundResponsesForAllUsers) {
      return;
    }
  }

  const config = notificationSettings[type] as NotificationSoundConfig;
  const list = type === "success" ? SUCCESS_SOUNDS : FAIL_SOUNDS;
  const filenames = Object.keys(list);

  let targetUrl: string | undefined;

  if (config.mode === "specific" && config.specificFile && list[config.specificFile]) {
    targetUrl = list[config.specificFile];
  } else {
    const randomIndex = Math.floor(Math.random() * filenames.length);
    const randomKey = filenames[randomIndex];
    targetUrl = list[randomKey];
  }

  if (targetUrl) {
    let audio = audioCache.get(targetUrl);
    
    if (!audio) {
      audio = new Audio(targetUrl);
      audioCache.set(targetUrl, audio);
    }

    // Reset current time to allow overlapping or rapid fire play
    audio.currentTime = 0;
    audio.play().catch((err) => console.warn("Gagal memutar suara:", err));
  }
}
