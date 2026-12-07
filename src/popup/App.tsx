import { useEffect, useState } from 'react';
import {
  Archive,
  ArrowUpRight,
  Clock,
  Crosshair,
  Eye,
  FolderArchive,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { formatRelativeTime, getHostLabel } from '../lib/format';
import {
  clearRecentArchives,
  DEFAULT_SETTINGS,
  getRecentArchives,
  getSettings,
  saveSettings,
  SIZE_THRESHOLD_OPTIONS,
} from '../lib/storage';
import type { ExtensionSettings, RecentArchive } from '../lib/types';

export function PopupApp() {
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [recent, setRecent] = useState<RecentArchive[]>([]);
  const [urlInput, setUrlInput] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void Promise.all([getSettings(), getRecentArchives()]).then(([loadedSettings, loadedRecent]) => {
      setSettings(loadedSettings);
      setRecent(loadedRecent);
      setLoading(false);
    });
  }, []);

  const updateSetting = async (partial: Partial<ExtensionSettings>) => {
    const next = await saveSettings(partial);
    setSettings(next);
  };

  const openUrlInViewer = async (targetUrl: string, filename?: string) => {
    setUrlError(null);
    const trimmed = targetUrl.trim();
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setUrlError('URL must start with http:// or https://');
        return;
      }
    } catch {
      setUrlError('Please enter a valid remote ZIP URL.');
      return;
    }

    const res = await chrome.runtime.sendMessage({
      type: 'OPEN_VIEWER_URL',
      url: trimmed,
      filename,
    });
    if (res && res.ok) {
      window.close();
    } else {
      setUrlError(res?.error || 'Failed to open viewer tab.');
    }
  };

  const handleOpenEmptyViewer = async () => {
    const url = chrome.runtime.getURL('src/viewer/index.html');
    await chrome.tabs.create({ url });
    window.close();
  };

  const handleClearRecent = async () => {
    await clearRecentArchives();
    setRecent([]);
  };

  return (
    <div className="flex flex-col bg-slate-950 text-slate-100 p-4 gap-3.5 select-none">
      {/* Header */}
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center shadow-lg shadow-cyan-500/20">
            <FolderArchive className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <h1 className="text-base font-bold tracking-tight text-white">ZipPeek</h1>
              <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                ZIP64
              </span>
            </div>
            <p className="text-xs text-slate-400">Inspect remote ZIPs via HTTP Range</p>
          </div>
        </div>
        <button
          onClick={handleOpenEmptyViewer}
          className="text-xs text-slate-300 hover:text-white px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 transition flex items-center gap-1 cursor-pointer"
          title="Open ZipPeek Viewer"
        >
          <span>Viewer</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </button>
      </header>

      {/* Auto-intercept settings card */}
      <section className="rounded-xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm font-medium text-slate-100">
              Auto-intercept large ZIP downloads
            </div>
            <div className="text-xs text-slate-400">
              Pause massive downloads &amp; inspect tree instead
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoIntercept}
            disabled={loading}
            onClick={() => updateSetting({ autoIntercept: !settings.autoIntercept })}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
              settings.autoIntercept ? 'bg-cyan-500' : 'bg-slate-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                settings.autoIntercept ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
          <label htmlFor="threshold" className="text-xs text-slate-300">
            Size threshold
          </label>
          <select
            id="threshold"
            disabled={!settings.autoIntercept || loading}
            value={settings.sizeThresholdBytes}
            onChange={(e) => updateSetting({ sizeThresholdBytes: Number(e.target.value) })}
            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-100 focus:outline-none focus:border-cyan-500 disabled:opacity-50"
          >
            {SIZE_THRESHOLD_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {settings.autoIntercept && settings.sizeThresholdBytes > 0 && (
          <label className="flex items-center justify-between gap-2 text-xs text-slate-400 cursor-pointer">
            <span>Intercept when server omits file size</span>
            <input
              type="checkbox"
              checked={settings.interceptUnknownSize}
              onChange={(e) => updateSetting({ interceptUnknownSize: e.target.checked })}
              className="accent-cyan-500 rounded cursor-pointer"
            />
          </label>
        )}

        {/* One-shot intercept next */}
        <button
          type="button"
          disabled={loading}
          onClick={() => updateSetting({ interceptNext: !settings.interceptNext })}
          className={`w-full py-2 px-3 rounded-lg text-xs font-medium border transition flex items-center justify-center gap-2 cursor-pointer ${
            settings.interceptNext
              ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200 shadow-sm shadow-cyan-500/10'
              : 'bg-slate-950/70 border-slate-700/80 text-slate-300 hover:bg-slate-800 hover:text-white'
          }`}
        >
          <Crosshair className={`w-3.5 h-3.5 ${settings.interceptNext ? 'animate-pulse text-cyan-300' : ''}`} />
          <span>
            {settings.interceptNext
              ? 'Armed: Next .zip download will be intercepted'
              : 'Intercept next ZIP download'}
          </span>
        </button>
      </section>

      {/* Paste Direct ZIP URL */}
      <section className="rounded-xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Inspect Direct URL
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void openUrlInViewer(urlInput);
          }}
          className="flex gap-2"
        >
          <input
            type="url"
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value);
              if (urlError) setUrlError(null);
            }}
            placeholder="https://example.com/archive.zip"
            className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            disabled={!urlInput.trim()}
            className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>Peek</span>
          </button>
        </form>
        {urlError && <p className="text-[11px] text-rose-400">{urlError}</p>}
      </section>

      {/* Recent Archives */}
      <section className="rounded-xl bg-slate-900/80 border border-slate-800 p-3.5 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
            <Clock className="w-3.5 h-3.5" />
            <span>Recent Archives</span>
          </div>
          {recent.length > 0 && (
            <button
              onClick={handleClearRecent}
              className="text-[11px] text-slate-400 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {recent.length === 0 ? (
          <div className="text-xs text-slate-500 py-3 text-center">
            No inspected archives yet. Right-click any ZIP link or start a download.
          </div>
        ) : (
          <ul className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
            {recent.map((item) => (
              <li key={item.id}>
                <button
                  onClick={() => openUrlInViewer(item.url, item.filename)}
                  className="w-full text-left px-2.5 py-2 rounded-lg bg-slate-950/70 hover:bg-slate-800/90 border border-slate-800/80 transition flex items-center justify-between gap-2 group cursor-pointer"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <Archive className="w-4 h-4 text-cyan-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-100 truncate group-hover:text-cyan-300">
                        {item.filename}
                      </div>
                      <div className="text-[11px] text-slate-400 truncate">
                        {getHostLabel(item.url)}
                        {item.totalSize ? ` · ${item.totalSize}` : ''}
                        {item.fileCount !== undefined ? ` · ${item.fileCount} files` : ''}
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] text-slate-500 shrink-0">
                    {formatRelativeTime(item.inspectedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="flex items-center justify-center gap-1.5 text-[11px] text-slate-500 pt-0.5">
        <ShieldCheck className="w-3.5 h-3.5 text-emerald-500/80" />
        <span>100% local parsing &amp; streaming decompression</span>
      </footer>
    </div>
  );
}
