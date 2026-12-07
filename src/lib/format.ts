const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

export function formatBytes(bytes: bigint | number | null | undefined, decimals = 1): string {
  if (bytes === null || bytes === undefined) return 'Unknown';
  const big = typeof bytes === 'bigint' ? bytes : BigInt(Math.max(0, Math.floor(bytes)));
  if (big === 0n) return '0 B';

  const k = 1024n;
  let unitIdx = 0;
  let value = Number(big);

  // Scale down in BigInt steps first to keep precision for huge TB/PB archives
  let scaled = big;
  while (scaled >= k * k && unitIdx < UNITS.length - 2) {
    scaled /= k;
    unitIdx++;
  }
  if (scaled >= k && unitIdx < UNITS.length - 1) {
    value = Number(scaled) / 1024;
    unitIdx++;
  } else {
    value = Number(scaled);
  }

  if (unitIdx === 0) {
    return `${big.toString()} B`;
  }
  return `${value.toFixed(decimals).replace(/\.0+$/, '')} ${UNITS[unitIdx]}`;
}

export function formatExactBytes(bytes: bigint | number): string {
  const big = typeof bytes === 'bigint' ? bytes : BigInt(Math.max(0, Math.floor(bytes)));
  return `${big.toLocaleString('en-US')} bytes`;
}

export function formatDate(date: Date | null): string {
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function extractFilenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    // Check common cloud download query parameters first
    const rscd = parsed.searchParams.get('response-content-disposition') ?? parsed.searchParams.get('rscd');
    if (rscd) {
      const match = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(rscd);
      if (match?.[1]) {
        return decodeURIComponent(match[1].replace(/"/g, '').trim());
      }
    }
    const seg = parsed.pathname.split('/').filter(Boolean).pop();
    if (seg) {
      const decoded = decodeURIComponent(seg);
      if (decoded.length > 0 && decoded !== 'download.aspx') {
        return decoded;
      }
    }
    return `${parsed.hostname}-archive.zip`;
  } catch {
    return 'remote-archive.zip';
  }
}

export function getHostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return 'remote host';
  }
}

export function compressionMethodLabel(method: number): string {
  switch (method) {
    case 0:
      return 'Stored';
    case 8:
      return 'Deflate';
    case 9:
      return 'Deflate64';
    case 12:
      return 'BZIP2';
    case 14:
      return 'LZMA';
    case 93:
      return 'Zstd';
    case 99:
      return 'AES Encrypted';
    default:
      return `Method ${method}`;
  }
}
