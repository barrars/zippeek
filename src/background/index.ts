import { extractFilenameFromUrl } from '../lib/format';
import {
  DEFAULT_SETTINGS,
  getSettings,
  saveCapturedArchive,
  saveSettings,
  SETTINGS_KEY,
} from '../lib/storage';
import type { CapturedArchive, ExtensionSettings } from '../lib/types';

const CONTEXT_MENU_ID = 'zippeek-peek-link';
const ZIP_MIME_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/x-zip',
  'multipart/x-zip',
]);

let cachedSettings: ExtensionSettings = { ...DEFAULT_SETTINGS };
let settingsLoaded = false;

async function ensureSettings(): Promise<ExtensionSettings> {
  if (!settingsLoaded) {
    cachedSettings = await getSettings();
    settingsLoaded = true;
    await updateActionBadge(cachedSettings);
  }
  return cachedSettings;
}

async function updateActionBadge(settings: ExtensionSettings): Promise<void> {
  try {
    if (settings.interceptNext) {
      await chrome.action.setBadgeText({ text: 'NEXT' });
      await chrome.action.setBadgeBackgroundColor({ color: '#0891b2' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    // Ignore badge errors in headless/test environments
  }
}

function registerContextMenu(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Peek inside ZIP',
      contexts: ['link'],
    });
  });
}

function isHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isZipDownload(item: chrome.downloads.DownloadItem): boolean {
  const filename = item.filename || '';
  if (/\.zip$/i.test(filename)) return true;

  if (item.mime && ZIP_MIME_TYPES.has(item.mime.toLowerCase())) {
    return true;
  }

  const candidateUrl = item.finalUrl || item.url;
  try {
    const parsed = new URL(candidateUrl);
    if (/\.zip$/i.test(parsed.pathname)) return true;
  } catch {
    // ignore malformed URL
  }
  return false;
}

function shouldInterceptDownload(
  item: chrome.downloads.DownloadItem,
  settings: ExtensionSettings,
): { intercept: boolean; consumeNextFlag: boolean } {
  // Never intercept downloads triggered by ZipPeek itself (e.g. "Download normally" or Blob fallback)
  if (item.byExtensionId && item.byExtensionId === chrome.runtime.id) {
    return { intercept: false, consumeNextFlag: false };
  }

  const resolvedUrl = item.finalUrl || item.url;
  if (!isHttpUrl(resolvedUrl)) {
    return { intercept: false, consumeNextFlag: false };
  }

  if (!isZipDownload(item)) {
    return { intercept: false, consumeNextFlag: false };
  }

  if (settings.interceptNext) {
    return { intercept: true, consumeNextFlag: true };
  }

  if (!settings.autoIntercept) {
    return { intercept: false, consumeNextFlag: false };
  }

  if (settings.sizeThresholdBytes <= 0) {
    return { intercept: true, consumeNextFlag: false };
  }

  const knownSize =
    typeof item.fileSize === 'number' && item.fileSize >= 0
      ? item.fileSize
      : typeof item.totalBytes === 'number' && item.totalBytes > 0
        ? item.totalBytes
        : null;

  if (knownSize === null) {
    return { intercept: settings.interceptUnknownSize, consumeNextFlag: false };
  }

  return {
    intercept: knownSize >= settings.sizeThresholdBytes,
    consumeNextFlag: false,
  };
}

async function openViewerWithCapture(capture: CapturedArchive): Promise<void> {
  await saveCapturedArchive(capture);
  const viewerUrl = chrome.runtime.getURL(
    `src/viewer/index.html?id=${encodeURIComponent(capture.id)}`,
  );
  await chrome.tabs.create({ url: viewerUrl });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenu();
  void ensureSettings();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
  void ensureSettings();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes[SETTINGS_KEY]) {
    cachedSettings = {
      ...DEFAULT_SETTINGS,
      ...(changes[SETTINGS_KEY].newValue as Partial<ExtensionSettings>),
    };
    settingsLoaded = true;
    void updateActionBadge(cachedSettings);
  }
});

chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
  const handleAsync = async () => {
    try {
      const settings = await ensureSettings();
      const { intercept, consumeNextFlag } = shouldInterceptDownload(downloadItem, settings);

      if (!intercept) {
        suggest();
        return;
      }

      if (consumeNextFlag) {
        cachedSettings = await saveSettings({ interceptNext: false });
        await updateActionBadge(cachedSettings);
      }

      const resolvedUrl = downloadItem.finalUrl || downloadItem.url;
      const fileSize =
        typeof downloadItem.fileSize === 'number' && downloadItem.fileSize >= 0
          ? downloadItem.fileSize
          : typeof downloadItem.totalBytes === 'number' && downloadItem.totalBytes > 0
            ? downloadItem.totalBytes
            : null;

      const rawName = downloadItem.filename || extractFilenameFromUrl(resolvedUrl);
      const basename = rawName.split(/[/\\]/).pop() || rawName;

      // Cancel and clean up native download before opening ZipPeek viewer
      try {
        await chrome.downloads.cancel(downloadItem.id);
      } catch {
        // Ignore if download already completed or cancelled
      }
      try {
        await chrome.downloads.erase({ id: downloadItem.id });
      } catch {
        // Ignore erase errors
      }
      try {
        suggest();
      } catch {
        // Ignore if already cancelled
      }

      const capture: CapturedArchive = {
        id: crypto.randomUUID(),
        url: resolvedUrl,
        filename: basename,
        fileSize,
        referrer: downloadItem.referrer || undefined,
        mime: downloadItem.mime || undefined,
        capturedAt: Date.now(),
        source: 'download',
      };

      await openViewerWithCapture(capture);
    } catch (err) {
      console.error('[ZipPeek] Error in onDeterminingFilename:', err);
      try {
        suggest();
      } catch {
        // ignore
      }
    }
  };

  void handleAsync();
  return true;
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !info.linkUrl) return;
  if (!isHttpUrl(info.linkUrl)) return;

  const capture: CapturedArchive = {
    id: crypto.randomUUID(),
    url: info.linkUrl,
    filename: extractFilenameFromUrl(info.linkUrl),
    fileSize: null,
    referrer: info.pageUrl || undefined,
    capturedAt: Date.now(),
    source: 'contextMenu',
  };

  void openViewerWithCapture(capture);
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'OPEN_VIEWER_URL' && typeof message.url === 'string') {
    const url = message.url.trim();
    if (!isHttpUrl(url)) {
      sendResponse({ ok: false, error: 'Please enter a valid http:// or https:// URL.' });
      return false;
    }

    const capture: CapturedArchive = {
      id: crypto.randomUUID(),
      url,
      filename:
        typeof message.filename === 'string' && message.filename.trim()
          ? message.filename.trim()
          : extractFilenameFromUrl(url),
      fileSize: null,
      capturedAt: Date.now(),
      source: 'manual',
    };

    void openViewerWithCapture(capture)
      .then(() => sendResponse({ ok: true, id: capture.id }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'DOWNLOAD_NORMALLY' && typeof message.url === 'string') {
    void chrome.downloads
      .download({
        url: message.url,
        filename: typeof message.filename === 'string' ? message.filename : undefined,
      })
      .then((downloadId) => sendResponse({ ok: true, downloadId }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});

// Initialize settings immediately when service worker spins up
void ensureSettings();
