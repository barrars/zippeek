import { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, FileText, Image as ImageIcon, Loader2, X } from 'lucide-react';
import { formatBytes } from '../lib/format';
import type { RangeClient } from '../lib/rangeFetch';
import type { ZipEntry } from '../lib/types';
import { extractEntryToBytes } from '../lib/zipExtractor';
import { getFileExtension, getPreviewKind } from '../lib/zipTree';

interface PreviewModalProps {
  entry: ZipEntry;
  client: RangeClient;
  totalArchiveSize: bigint;
  onClose: () => void;
  onDownload: (entry: ZipEntry) => void;
}

function parseCsvRows(text: string, maxRows = 200): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
      if (rows.length >= maxRows) break;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length >= maxRows) break;
    } else {
      cell += ch;
    }
  }

  if ((cell.length > 0 || row.length > 0) && rows.length < maxRows) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function mimeForImageExt(ext: string): string {
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'gif':
      return 'image/gif';
    case 'webp':
      return 'image/webp';
    case 'svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

export function PreviewModal({
  entry,
  client,
  totalArchiveSize,
  onClose,
  onDownload,
}: PreviewModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [prettyMode, setPrettyMode] = useState(true);
  const [copied, setCopied] = useState(false);

  const kind = getPreviewKind(entry.name);
  const ext = getFileExtension(entry.name);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setBytes(null);

    void extractEntryToBytes(client, entry, totalArchiveSize, { signal: controller.signal })
      .then((data) => {
        setBytes(data);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load preview');
        setLoading(false);
      });

    return () => controller.abort();
  }, [client, entry, totalArchiveSize]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const textContent = useMemo(() => {
    if (!bytes || kind !== 'text') return '';
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }, [bytes, kind]);

  const formattedJson = useMemo(() => {
    if (ext !== 'json' || !textContent) return null;
    try {
      return JSON.stringify(JSON.parse(textContent), null, 2);
    } catch {
      return null;
    }
  }, [ext, textContent]);

  const csvRows = useMemo(() => {
    if (ext !== 'csv' || !textContent) return null;
    return parseCsvRows(textContent, 200);
  }, [ext, textContent]);

  const imageUrl = useMemo(() => {
    if (!bytes || kind !== 'image') return null;
    const blob = new Blob([bytes as BlobPart], { type: mimeForImageExt(ext) });
    return URL.createObjectURL(blob);
  }, [bytes, kind, ext]);

  useEffect(() => {
    return () => {
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [imageUrl]);

  const displayText = ext === 'json' && prettyMode && formattedJson ? formattedJson : textContent;

  const handleCopy = async () => {
    if (!displayText) return;
    await navigator.clipboard.writeText(displayText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[86vh] flex flex-col rounded-2xl bg-slate-900 border border-slate-700/80 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-900/95">
          <div className="flex items-center gap-2.5 min-w-0">
            {kind === 'image' ? (
              <ImageIcon className="w-4 h-4 text-cyan-400 shrink-0" />
            ) : (
              <FileText className="w-4 h-4 text-cyan-400 shrink-0" />
            )}
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">{entry.filename}</div>
              <div className="text-xs text-slate-400">
                {formatBytes(entry.uncompressedSize)} uncompressed · {formatBytes(entry.compressedSize)} fetched
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(ext === 'json' || ext === 'csv') && !loading && !error && (
              <button
                onClick={() => setPrettyMode((v) => !v)}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
              >
                {prettyMode ? 'Raw View' : ext === 'json' ? 'Pretty JSON' : 'Table View'}
              </button>
            )}
            {kind === 'text' && !loading && !error && (
              <button
                onClick={handleCopy}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            )}
            <button
              onClick={() => onDownload(entry)}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Extract</span>
            </button>
            <button
              onClick={onClose}
              aria-label="Close preview"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-auto p-5 bg-slate-950/70">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3 text-slate-400">
              <Loader2 className="w-7 h-7 animate-spin text-cyan-400" />
              <span className="text-sm">Streaming &amp; decompressing preview via HTTP Range…</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">
              {error}
            </div>
          ) : kind === 'image' && imageUrl ? (
            <div className="flex items-center justify-center min-h-[260px]">
              <img
                src={imageUrl}
                alt={entry.name}
                className="max-w-full max-h-[68vh] object-contain rounded-lg border border-slate-800 bg-[repeating-conic-gradient(#1e293b_0%_25%,#0f172a_0%_50%)] bg-[length:20px_20px]"
              />
            </div>
          ) : ext === 'csv' && prettyMode && csvRows && csvRows.length > 0 ? (
            <div className="overflow-auto rounded-xl border border-slate-800">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-900 sticky top-0">
                  <tr>
                    {csvRows[0].map((header, idx) => (
                      <th
                        key={idx}
                        className="px-3 py-2 font-semibold text-slate-200 border-b border-slate-800 whitespace-nowrap"
                      >
                        {header || `Col ${idx + 1}`}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {csvRows.slice(1).map((r, rIdx) => (
                    <tr key={rIdx} className="hover:bg-slate-900/60">
                      {r.map((cell, cIdx) => (
                        <td key={cIdx} className="px-3 py-1.5 text-slate-300 font-mono whitespace-nowrap">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {csvRows.length >= 200 && (
                <div className="px-3 py-2 text-[11px] text-slate-400 bg-slate-900/80 border-t border-slate-800">
                  Showing first 200 rows. Switch to Raw View or Extract for full CSV.
                </div>
              )}
            </div>
          ) : (
            <pre className="text-xs font-mono text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
              {displayText || '(Empty file)'}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
