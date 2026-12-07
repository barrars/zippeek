import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  Eye,
  FolderArchive,
  Globe,
  HardDrive,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Wifi,
  X,
} from 'lucide-react';
import {
  extractFilenameFromUrl,
  formatBytes,
  formatExactBytes,
  getHostLabel,
} from '../lib/format';
import type { RangeClient } from '../lib/rangeFetch';
import { addRecentArchive, getCapturedArchive } from '../lib/storage';
import { ZipPeekError, type ZipArchiveInfo, type ZipEntry } from '../lib/types';
import { extractEntryToDisk } from '../lib/zipExtractor';
import { inspectRemoteZip } from '../lib/zipRangeParser';
import {
  buildZipTree,
  collectAllFolderPaths,
  filterTree,
  flattenVisibleTree,
  sortTree,
  type SortDirection,
  type SortField,
} from '../lib/zipTree';
import { PreviewModal } from './PreviewModal';
import { VirtualTreeList, type EntryExtractionState } from './VirtualTreeList';

export function ViewerApp() {
  const [targetUrl, setTargetUrl] = useState<string>('');
  const [archiveName, setArchiveName] = useState<string>('remote-archive.zip');
  const [urlBarValue, setUrlBarValue] = useState<string>('');
  const [showUrlBar, setShowUrlBar] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<ZipPeekError | Error | null>(null);
  const [archiveInfo, setArchiveInfo] = useState<ZipArchiveInfo | null>(null);
  const clientRef = useRef<RangeClient | null>(null);
  const inspectAbortRef = useRef<AbortController | null>(null);

  const [bytesTransferred, setBytesTransferred] = useState<bigint>(0n);
  const [requestsCount, setRequestsCount] = useState<number>(0);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [previewableOnly, setPreviewableOnly] = useState<boolean>(false);
  const [sortField, setSortField] = useState<SortField>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());

  const [extractions, setExtractions] = useState<Record<string, EntryExtractionState>>({});
  const extractionAbortsRef = useRef<Map<string, AbortController>>(new Map());
  const [previewEntry, setPreviewEntry] = useState<ZipEntry | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);

  const loadArchive = useCallback(async (url: string, preferredFilename?: string) => {
    inspectAbortRef.current?.abort();
    const controller = new AbortController();
    inspectAbortRef.current = controller;

    const cleanName = preferredFilename || extractFilenameFromUrl(url);
    setTargetUrl(url);
    setUrlBarValue(url);
    setArchiveName(cleanName);
    setLoading(true);
    setError(null);
    setArchiveInfo(null);
    setBytesTransferred(0n);
    setRequestsCount(0);
    setExtractions({});
    setPreviewEntry(null);

    try {
      const { info, client } = await inspectRemoteZip(url, {
        signal: controller.signal,
        onStatsUpdate: (bytes, reqs) => {
          setBytesTransferred(bytes);
          setRequestsCount(reqs);
        },
      });

      if (controller.signal.aborted) return;
      clientRef.current = client;
      setArchiveInfo(info);
      setBytesTransferred(client.bytesTransferred);
      setRequestsCount(client.requestsCount);

      // Expand top-level folders by default for immediate visibility
      const topFolders = new Set<string>();
      for (const entry of info.entries) {
        const firstSeg = entry.filename.split('/')[0];
        if (firstSeg && entry.filename.includes('/')) {
          topFolders.add(firstSeg);
        }
      }
      if (topFolders.size <= 15) {
        setExpandedPaths(topFolders);
      } else {
        setExpandedPaths(new Set());
      }

      const fileCount = info.entries.filter((e) => !e.isDirectory).length;
      await addRecentArchive({
        id: crypto.randomUUID(),
        url,
        filename: cleanName,
        totalSize: formatBytes(info.totalSize),
        fileCount,
        inspectedAt: Date.now(),
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id');
    const directUrl = params.get('url');

    if (id) {
      void getCapturedArchive(id).then((capture) => {
        if (capture) {
          void loadArchive(capture.url, capture.filename);
        } else {
          setShowUrlBar(true);
          setError(
            new ZipPeekError(
              'INVALID_ARCHIVE',
              'Captured download session expired or was not found.',
              {
                userTitle: 'Captured Session Not Found',
                userGuidance:
                  'Session data is cleared when the browser restarts. Paste a fresh ZIP URL below to inspect it.',
              },
            ),
          );
        }
      });
    } else if (directUrl) {
      void loadArchive(directUrl);
    } else {
      setShowUrlBar(true);
    }

    return () => {
      inspectAbortRef.current?.abort();
    };
  }, [loadArchive]);

  const rawTree = useMemo(() => {
    if (!archiveInfo) return null;
    return buildZipTree(archiveInfo.entries);
  }, [archiveInfo]);

  const processedTree = useMemo(() => {
    if (!rawTree) return null;
    const filtered = filterTree(rawTree, searchQuery, previewableOnly);
    if (!filtered) return null;
    return sortTree(filtered, sortField, sortDir);
  }, [rawTree, searchQuery, previewableOnly, sortField, sortDir]);

  const forceExpandAll = searchQuery.trim().length > 0 || previewableOnly;

  const visibleRows = useMemo(() => {
    if (!processedTree) return [];
    return flattenVisibleTree(processedTree, expandedPaths, forceExpandAll);
  }, [processedTree, expandedPaths, forceExpandAll]);

  const stats = useMemo(() => {
    if (!archiveInfo) return { files: 0, folders: 0, uncompressedTotal: 0n };
    let files = 0;
    let uncompressedTotal = 0n;
    const folders = new Set<string>();
    for (const e of archiveInfo.entries) {
      if (e.isDirectory) {
        folders.add(e.filename.replace(/\/+$/, ''));
      } else {
        files++;
        uncompressedTotal += e.uncompressedSize;
        const parts = e.filename.split('/');
        for (let i = 1; i < parts.length; i++) {
          folders.add(parts.slice(0, i).join('/'));
        }
      }
    }
    return { files, folders: folders.size, uncompressedTotal };
  }, [archiveInfo]);

  const handleToggleFolder = (path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const handleExpandAll = () => {
    if (!processedTree) return;
    setExpandedPaths(new Set(collectAllFolderPaths(processedTree)));
  };

  const handleCollapseAll = () => {
    setExpandedPaths(new Set());
  };

  const handleSortHeader = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'size' ? 'desc' : 'asc');
    }
  };

  const handleExtract = async (entry: ZipEntry) => {
    const client = clientRef.current;
    if (!client || !archiveInfo) return;

    const controller = new AbortController();
    extractionAbortsRef.current.set(entry.id, controller);

    setExtractions((prev) => ({
      ...prev,
      [entry.id]: {
        status: 'extracting',
        progress: {
          loadedCompressed: 0n,
          totalCompressed: entry.compressedSize,
          writtenDecompressed: 0n,
          totalUncompressed: entry.uncompressedSize,
          percent: 0,
        },
      },
    }));

    try {
      await extractEntryToDisk(client, entry, archiveInfo.totalSize, {
        signal: controller.signal,
        onProgress: (progress) => {
          setExtractions((prev) => ({
            ...prev,
            [entry.id]: { status: 'extracting', progress },
          }));
        },
      });

      setExtractions((prev) => ({
        ...prev,
        [entry.id]: { status: 'done' },
      }));
    } catch (err) {
      if (err instanceof ZipPeekError && err.code === 'ABORTED') {
        setExtractions((prev) => {
          const copy = { ...prev };
          delete copy[entry.id];
          return copy;
        });
      } else {
        setExtractions((prev) => ({
          ...prev,
          [entry.id]: {
            status: 'error',
            error: err instanceof Error ? err.message : 'Extraction failed',
          },
        }));
      }
    } finally {
      extractionAbortsRef.current.delete(entry.id);
    }
  };

  const handleCancelExtract = (entryId: string) => {
    extractionAbortsRef.current.get(entryId)?.abort();
  };

  const handleDownloadNormally = async () => {
    if (!targetUrl) return;
    await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_NORMALLY',
      url: targetUrl,
      filename: archiveName,
    });
  };

  const handleCopyUrl = async () => {
    if (!targetUrl) return;
    await navigator.clipboard.writeText(targetUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 1500);
  };

  const handleUrlSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlBarValue.trim();
    if (!trimmed) return;
    setShowUrlBar(false);
    void loadArchive(trimmed);
  };

  return (
    <div className="h-screen flex flex-col bg-slate-950 text-slate-100">
      {/* Top Header */}
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur px-6 py-3.5 space-y-3 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center shadow-lg shadow-cyan-500/20 shrink-0">
              <FolderArchive className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg font-bold text-white truncate max-w-xl" title={archiveName}>
                  {targetUrl ? archiveName : 'ZipPeek Archive Viewer'}
                </h1>
                {archiveInfo?.isZip64 && (
                  <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                    ZIP64
                  </span>
                )}
                {targetUrl && (
                  <span className="inline-flex items-center gap-1 text-xs text-slate-400 bg-slate-800/80 px-2 py-0.5 rounded-md border border-slate-700/70">
                    <Globe className="w-3 h-3" />
                    {getHostLabel(targetUrl)}
                  </span>
                )}
              </div>
              {targetUrl && (
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-xs text-slate-500 truncate max-w-2xl font-mono">
                    {targetUrl}
                  </span>
                  <button
                    onClick={handleCopyUrl}
                    className="text-slate-400 hover:text-cyan-300 cursor-pointer shrink-0"
                    title="Copy source URL"
                  >
                    {copiedUrl ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setShowUrlBar((v) => !v)}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
            >
              {showUrlBar ? 'Hide URL Bar' : 'Open URL'}
            </button>
            {targetUrl && (
              <>
                <button
                  onClick={() => void loadArchive(targetUrl, archiveName)}
                  disabled={loading}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>Reload</span>
                </button>
                <button
                  onClick={handleDownloadNormally}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Full ZIP</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Inline URL Input */}
        {showUrlBar && (
          <form onSubmit={handleUrlSubmit} className="flex gap-2 pt-1">
            <input
              type="url"
              value={urlBarValue}
              onChange={(e) => setUrlBarValue(e.target.value)}
              placeholder="Paste a remote ZIP / ZIP64 URL (OneDrive, SharePoint, Google Drive, S3 presigned, direct HTTP)..."
              className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
            />
            <button
              type="submit"
              disabled={!urlBarValue.trim()}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 text-white text-sm font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
            >
              <Eye className="w-4 h-4" />
              <span>Peek Archive</span>
            </button>
          </form>
        )}

        {/* Telemetry Summary Bar */}
        {archiveInfo && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 font-medium">
              <Wifi className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                Loaded <strong>{formatBytes(archiveInfo.totalSize)}</strong> archive using{' '}
                <strong>{formatBytes(bytesTransferred)}</strong>
                <span className="text-emerald-300/75 ml-1">
                  ({requestsCount} {requestsCount === 1 ? 'request' : 'requests'})
                </span>
              </span>
            </div>

            <div
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800 text-xs text-slate-300"
              title={formatExactBytes(archiveInfo.totalSize)}
            >
              <HardDrive className="w-3.5 h-3.5 text-cyan-400" />
              <span>
                Archive: <strong className="text-white">{formatBytes(archiveInfo.totalSize)}</strong>
                <span className="text-slate-500 mx-1.5">·</span>
                Uncompressed:{' '}
                <strong className="text-white">{formatBytes(stats.uncompressedTotal)}</strong>
              </span>
            </div>

            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-950/70 border border-slate-800 text-xs text-slate-300">
              <span>
                <strong className="text-white">{stats.files.toLocaleString()}</strong> files
                <span className="text-slate-500 mx-1.5">·</span>
                <strong className="text-white">{stats.folders.toLocaleString()}</strong> folders
              </span>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      {loading ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4 p-8">
          <Loader2 className="w-10 h-10 animate-spin text-cyan-400" />
          <div className="text-center space-y-1">
            <p className="text-base font-medium text-white">
              Probing archive &amp; fetching Central Directory…
            </p>
            <p className="text-xs text-slate-400 font-mono">
              Transferred {formatBytes(bytesTransferred)} across {requestsCount} HTTP Range requests
            </p>
          </div>
        </div>
      ) : error ? (
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-xl w-full rounded-2xl bg-slate-900 border border-rose-500/35 p-6 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-rose-500/15 text-rose-400 shrink-0">
                {error instanceof ZipPeekError && error.code === 'RANGE_NOT_SUPPORTED' ? (
                  <ShieldAlert className="w-6 h-6" />
                ) : (
                  <AlertTriangle className="w-6 h-6" />
                )}
              </div>
              <div className="space-y-1">
                <h2 className="text-base font-bold text-white">
                  {error instanceof ZipPeekError ? error.userTitle : 'Failed to Inspect Archive'}
                </h2>
                <p className="text-sm text-slate-300 leading-relaxed">
                  {error instanceof ZipPeekError
                    ? error.userGuidance
                    : 'An unexpected error occurred while reading the remote archive.'}
                </p>
                <p className="text-xs font-mono text-rose-300/90 bg-slate-950 rounded-lg px-3 py-2 border border-slate-800 mt-2 break-all">
                  {error.message}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-800">
              {targetUrl && (
                <>
                  <button
                    onClick={handleDownloadNormally}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Full Archive Normally</span>
                  </button>
                  <button
                    onClick={() => void loadArchive(targetUrl, archiveName)}
                    className="px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      ) : !archiveInfo ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="max-w-lg space-y-4">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center">
              <FolderArchive className="w-7 h-7 text-cyan-400" />
            </div>
            <h2 className="text-xl font-bold text-white">Inspect Any Remote ZIP or ZIP64 Archive</h2>
            <p className="text-sm text-slate-400 leading-relaxed">
              Paste a direct <code className="text-cyan-300">.zip</code> URL in the bar above,
              right-click any ZIP link and select <strong>Peek inside ZIP</strong>, or let ZipPeek
              auto-intercept large downloads. Only the Central Directory is fetched.
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* Filter & Tree Controls Toolbar */}
          <div className="px-6 py-2.5 border-b border-slate-800/80 bg-slate-900/40 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 flex-1 min-w-[240px] max-w-md">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter files or paths…"
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-9 pr-8 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                onClick={() => setPreviewableOnly((v) => !v)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition flex items-center gap-1.5 shrink-0 cursor-pointer ${
                  previewableOnly
                    ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Previewable</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleExpandAll}
                className="px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white bg-slate-900 hover:bg-slate-800 border border-slate-800 flex items-center gap-1 cursor-pointer"
              >
                <ChevronsUpDown className="w-3.5 h-3.5" />
                <span>Expand All</span>
              </button>
              <button
                onClick={handleCollapseAll}
                className="px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white bg-slate-900 hover:bg-slate-800 border border-slate-800 flex items-center gap-1 cursor-pointer"
              >
                <ChevronsDownUp className="w-3.5 h-3.5" />
                <span>Collapse All</span>
              </button>
            </div>
          </div>

          {/* Column Headers */}
          <div className="overflow-x-auto shrink-0 border-b border-slate-800 bg-slate-900/90">
            <div className="grid grid-cols-[minmax(280px,1fr)_110px_110px_105px_165px_185px] min-w-[820px] items-center px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <button
                onClick={() => handleSortHeader('name')}
                className="flex items-center gap-1 text-left hover:text-white cursor-pointer"
              >
                <span>Name</span>
                <ArrowDownUp className={`w-3 h-3 ${sortField === 'name' ? 'text-cyan-400' : 'opacity-40'}`} />
              </button>
              <button
                onClick={() => handleSortHeader('size')}
                className="flex items-center justify-end gap-1 pr-3 hover:text-white cursor-pointer"
              >
                <span>Size</span>
                <ArrowDownUp className={`w-3 h-3 ${sortField === 'size' ? 'text-cyan-400' : 'opacity-40'}`} />
              </button>
              <div className="text-right pr-3">Packed</div>
              <div>Method</div>
              <button
                onClick={() => handleSortHeader('date')}
                className="flex items-center gap-1 text-left hover:text-white cursor-pointer"
              >
                <span>Modified</span>
                <ArrowDownUp className={`w-3 h-3 ${sortField === 'date' ? 'text-cyan-400' : 'opacity-40'}`} />
              </button>
              <div className="text-right">Actions</div>
            </div>
          </div>

          {/* Virtualized Tree Rows */}
          <VirtualTreeList
            rows={visibleRows}
            expandedPaths={expandedPaths}
            forceExpandAll={forceExpandAll}
            extractions={extractions}
            onToggleFolder={handleToggleFolder}
            onExtract={(entry) => void handleExtract(entry)}
            onCancelExtract={handleCancelExtract}
            onPreview={(entry) => setPreviewEntry(entry)}
          />
        </>
      )}

      {/* Quick Preview Modal */}
      {previewEntry && clientRef.current && archiveInfo && (
        <PreviewModal
          entry={previewEntry}
          client={clientRef.current}
          totalArchiveSize={archiveInfo.totalSize}
          onClose={() => setPreviewEntry(null)}
          onDownload={(entry) => void handleExtract(entry)}
        />
      )}
    </div>
  );
}
