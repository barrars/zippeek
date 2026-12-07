import type { CapturedArchive, ExtensionSettings, RecentArchive } from './types';

export const SETTINGS_KEY = 'zippeek_settings';
export const RECENT_ARCHIVES_KEY = 'zippeek_recent_archives';
export const SESSION_CAPTURE_PREFIX = 'zippeek_capture_';
export const MAX_RECENT_ARCHIVES = 15;

export const DEFAULT_SETTINGS: ExtensionSettings = {
  autoIntercept: true,
  sizeThresholdBytes: 100 * 1024 * 1024, // 100 MB
  interceptUnknownSize: true,
  interceptNext: false,
};

export const SIZE_THRESHOLD_OPTIONS = [
  { label: 'All ZIPs', value: 0 },
  { label: '> 50 MB', value: 50 * 1024 * 1024 },
  { label: '> 100 MB', value: 100 * 1024 * 1024 },
  { label: '> 500 MB', value: 500 * 1024 * 1024 },
  { label: '> 1 GB', value: 1024 * 1024 * 1024 },
] as const;

export async function getSettings(): Promise<ExtensionSettings> {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  const stored = result[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
  };
}

export async function saveSettings(partial: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await getSettings();
  const next: ExtensionSettings = { ...current, ...partial };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

export async function saveCapturedArchive(capture: CapturedArchive): Promise<void> {
  const key = `${SESSION_CAPTURE_PREFIX}${capture.id}`;
  if (chrome.storage.session) {
    await chrome.storage.session.set({ [key]: capture });
  } else {
    await chrome.storage.local.set({ [key]: capture });
  }
}

export async function getCapturedArchive(id: string): Promise<CapturedArchive | null> {
  const key = `${SESSION_CAPTURE_PREFIX}${id}`;
  if (chrome.storage.session) {
    const res = await chrome.storage.session.get(key);
    if (res[key]) return res[key] as CapturedArchive;
  }
  const fallback = await chrome.storage.local.get(key);
  return (fallback[key] as CapturedArchive | undefined) ?? null;
}

export async function getRecentArchives(): Promise<RecentArchive[]> {
  const res = await chrome.storage.local.get(RECENT_ARCHIVES_KEY);
  const list = res[RECENT_ARCHIVES_KEY];
  return Array.isArray(list) ? (list as RecentArchive[]) : [];
}

export async function addRecentArchive(item: RecentArchive): Promise<RecentArchive[]> {
  const existing = await getRecentArchives();
  const filtered = existing.filter((entry) => entry.url !== item.url);
  const updated = [item, ...filtered].slice(0, MAX_RECENT_ARCHIVES);
  await chrome.storage.local.set({ [RECENT_ARCHIVES_KEY]: updated });
  return updated;
}

export async function clearRecentArchives(): Promise<void> {
  await chrome.storage.local.remove(RECENT_ARCHIVES_KEY);
}
