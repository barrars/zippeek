import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Eye,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Lock,
  X,
} from 'lucide-react';
import { compressionMethodLabel, formatBytes, formatDate, formatExactBytes } from '../lib/format';
import type { ExtractionProgress, ZipEntry } from '../lib/types';
import { MAX_PREVIEW_BYTES } from '../lib/zipExtractor';
import { getFileExtension, isPreviewableFilename, type FlattenedTreeRow } from '../lib/zipTree';

export interface EntryExtractionState {
  status: 'extracting' | 'done' | 'error';
  progress?: ExtractionProgress;
  error?: string;
}

interface VirtualTreeListProps {
  rows: FlattenedTreeRow[];
  expandedPaths: Set<string>;
  forceExpandAll: boolean;
  extractions: Record<string, EntryExtractionState>;
  onToggleFolder: (path: string) => void;
  onExtract: (entry: ZipEntry) => void;
  onCancelExtract: (entryId: string) => void;
  onPreview: (entry: ZipEntry) => void;
}

const ROW_HEIGHT = 44;
const OVERSCAN = 12;

function FileTypeIcon({ filename }: { filename: string }) {
  const ext = getFileExtension(filename);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) {
    return <FileImage className="w-4 h-4 text-fuchsia-400 shrink-0" />;
  }
  if (['json', 'ts', 'tsx', 'js', 'py', 'xml', 'yml', 'yaml', 'html', 'css', 'sh'].includes(ext)) {
    return <FileCode2 className="w-4 h-4 text-sky-400 shrink-0" />;
  }
  if (['csv', 'tsv', 'xlsx'].includes(ext)) {
    return <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />;
  }
  if (['txt', 'md', 'log'].includes(ext)) {
    return <FileText className="w-4 h-4 text-slate-300 shrink-0" />;
  }
  if (['zip', 'gz', 'tar', '7z', 'rar'].includes(ext)) {
    return <FileArchive className="w-4 h-4 text-amber-400 shrink-0" />;
  }
  return <File className="w-4 h-4 text-slate-400 shrink-0" />;
}

export function VirtualTreeList({
  rows,
  expandedPaths,
  forceExpandAll,
  extractions,
  onToggleFolder,
  onExtract,
  onCancelExtract,
  onPreview,
}: VirtualTreeListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setViewportHeight(el.clientHeight || 600);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const totalHeight = rows.length * ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(rows.length, startIndex + visibleCount);
  const visibleRows = rows.slice(startIndex, endIndex);

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-slate-400 text-sm">
        No matching files or folders in this archive.
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      className="flex-1 overflow-y-auto overflow-x-auto relative"
    >
      <div style={{ height: `${totalHeight}px`, position: 'relative', minWidth: '820px' }}>
        <div
          style={{
            position: 'absolute',
            top: `${startIndex * ROW_HEIGHT}px`,
            left: 0,
            right: 0,
          }}
        >
          {visibleRows.map(({ node, depth, hasChildren }) => {
            const isExpanded = forceExpandAll || expandedPaths.has(node.path);
            const entry = node.entry;
            const extState = entry ? extractions[entry.id] : undefined;

            const canExtract =
              !node.isFolder &&
              entry !== undefined &&
              !entry.isEncrypted &&
              (entry.compressionMethod === 0 || entry.compressionMethod === 8);

            const canPreview =
              canExtract &&
              entry !== undefined &&
              isPreviewableFilename(node.name) &&
              entry.uncompressedSize <= BigInt(MAX_PREVIEW_BYTES);

            return (
              <div
                key={node.id}
                style={{ height: `${ROW_HEIGHT}px` }}
                className="grid grid-cols-[minmax(280px,1fr)_110px_110px_105px_165px_185px] items-center px-4 border-b border-slate-800/60 hover:bg-slate-900/75 transition-colors text-xs"
              >
                {/* Name & indentation */}
                <div
                  className="flex items-center gap-1.5 min-w-0 pr-3"
                  style={{ paddingLeft: `${depth * 20}px` }}
                >
                  {node.isFolder ? (
                    <button
                      type="button"
                      onClick={() => onToggleFolder(node.path)}
                      className="flex items-center gap-1.5 min-w-0 text-left group cursor-pointer"
                    >
                      {hasChildren ? (
                        isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-white shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-white shrink-0" />
                        )
                      ) : (
                        <span className="w-4 shrink-0" />
                      )}
                      {isExpanded ? (
                        <FolderOpen className="w-4 h-4 text-amber-400 shrink-0" />
                      ) : (
                        <Folder className="w-4 h-4 text-amber-400/90 shrink-0" />
                      )}
                      <span className="font-medium text-slate-100 truncate group-hover:text-cyan-300">
                        {node.name}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 shrink-0">
                        {node.fileCount}
                      </span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 min-w-0 pl-4">
                      <FileTypeIcon filename={node.name} />
                      <span className="text-slate-200 truncate" title={node.path}>
                        {node.name}
                      </span>
                      {entry?.isEncrypted && (
                        <span
                          title="Encrypted entry"
                          className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0"
                        >
                          <Lock className="w-2.5 h-2.5" />
                          Enc
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Uncompressed Size */}
                <div
                  className="font-mono text-slate-200 text-right pr-3"
                  title={formatExactBytes(node.totalUncompressedSize)}
                >
                  {formatBytes(node.totalUncompressedSize)}
                </div>

                {/* Compressed Size */}
                <div
                  className="font-mono text-slate-400 text-right pr-3"
                  title={formatExactBytes(node.totalCompressedSize)}
                >
                  {formatBytes(node.totalCompressedSize)}
                </div>

                {/* Compression Method */}
                <div className="pr-2">
                  {node.isFolder ? (
                    <span className="text-slate-600">—</span>
                  ) : entry ? (
                    <span
                      className={`inline-block text-[11px] px-2 py-0.5 rounded-full border ${
                        entry.isEncrypted
                          ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                          : entry.compressionMethod === 8
                            ? 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30'
                            : entry.compressionMethod === 0
                              ? 'bg-slate-800 text-slate-300 border-slate-700'
                              : 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                      }`}
                    >
                      {entry.isEncrypted
                        ? 'Encrypted'
                        : compressionMethodLabel(entry.compressionMethod)}
                    </span>
                  ) : null}
                </div>

                {/* Last Modified */}
                <div className="text-slate-400 truncate pr-2">
                  {node.isFolder ? '—' : formatDate(entry?.lastModified ?? null)}
                </div>

                {/* Actions / Extraction Progress */}
                <div className="flex items-center justify-end gap-1.5">
                  {!node.isFolder && entry && (
                    <>
                      {extState?.status === 'extracting' ? (
                        <div className="flex items-center gap-1.5 w-full justify-end">
                          <div className="flex-1 max-w-[110px]">
                            <div className="flex justify-between text-[10px] text-cyan-300 font-mono mb-0.5">
                              <span>{Math.round(extState.progress?.percent ?? 0)}%</span>
                              <span>
                                {formatBytes(extState.progress?.writtenDecompressed ?? 0n, 0)}
                              </span>
                            </div>
                            <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className="h-full bg-cyan-400 transition-all duration-150"
                                style={{ width: `${extState.progress?.percent ?? 0}%` }}
                              />
                            </div>
                          </div>
                          <button
                            onClick={() => onCancelExtract(entry.id)}
                            title="Cancel extraction"
                            className="p-1 rounded bg-slate-800 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          {extState?.status === 'done' && (
                            <span
                              title="Saved to disk"
                              className="inline-flex items-center gap-1 text-[11px] text-emerald-400 mr-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Saved
                            </span>
                          )}
                          {extState?.status === 'error' && (
                            <span
                              title={extState.error}
                              className="text-[11px] text-rose-400 truncate max-w-[72px]"
                            >
                              Failed
                            </span>
                          )}
                          {canPreview && (
                            <button
                              onClick={() => onPreview(entry)}
                              title="Quick Preview"
                              className="px-2 py-1 rounded-md bg-slate-800/90 hover:bg-slate-700 text-slate-200 border border-slate-700/80 flex items-center gap-1 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 text-cyan-400" />
                              <span>Peek</span>
                            </button>
                          )}
                          <button
                            disabled={!canExtract}
                            onClick={() => onExtract(entry)}
                            title={
                              entry.isEncrypted
                                ? 'Encrypted entries cannot be extracted'
                                : !canExtract
                                  ? `Unsupported compression method ${entry.compressionMethod}`
                                  : 'Extract file to disk via streaming HTTP Range'
                            }
                            className="px-2.5 py-1 rounded-md bg-cyan-500/15 hover:bg-cyan-500 hover:text-slate-950 text-cyan-300 border border-cyan-500/30 font-medium flex items-center gap-1 transition disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Extract</span>
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
