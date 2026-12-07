export type ZipPeekErrorCode =
  | 'CORS_OR_NETWORK_ERROR'
  | 'RANGE_NOT_SUPPORTED'
  | 'HTTP_ERROR'
  | 'NOT_A_ZIP'
  | 'INVALID_ARCHIVE'
  | 'ENCRYPTED_ARCHIVE'
  | 'UNSUPPORTED_COMPRESSION'
  | 'ABORTED';

export class ZipPeekError extends Error {
  readonly code: ZipPeekErrorCode;
  readonly statusCode?: number;
  readonly userTitle: string;
  readonly userGuidance: string;

  constructor(
    code: ZipPeekErrorCode,
    message: string,
    options?: {
      statusCode?: number;
      userTitle?: string;
      userGuidance?: string;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = 'ZipPeekError';
    this.code = code;
    this.statusCode = options?.statusCode;
    this.userTitle = options?.userTitle ?? defaultTitleForCode(code);
    this.userGuidance = options?.userGuidance ?? defaultGuidanceForCode(code);
  }
}

function defaultTitleForCode(code: ZipPeekErrorCode): string {
  switch (code) {
    case 'CORS_OR_NETWORK_ERROR':
      return 'Network or CORS Request Blocked';
    case 'RANGE_NOT_SUPPORTED':
      return 'Server Does Not Support HTTP Range Requests';
    case 'HTTP_ERROR':
      return 'Remote Server Returned an Error';
    case 'NOT_A_ZIP':
      return 'Not a Valid ZIP Archive';
    case 'INVALID_ARCHIVE':
      return 'Corrupt or Truncated ZIP Metadata';
    case 'ENCRYPTED_ARCHIVE':
      return 'Encrypted Archive Entry';
    case 'UNSUPPORTED_COMPRESSION':
      return 'Unsupported Compression Method';
    case 'ABORTED':
      return 'Operation Cancelled';
  }
}

function defaultGuidanceForCode(code: ZipPeekErrorCode): string {
  switch (code) {
    case 'CORS_OR_NETWORK_ERROR':
      return 'The remote host blocked the request or closed the connection. Ensure you are signed into the cloud provider in this browser or check if the temporary link expired.';
    case 'RANGE_NOT_SUPPORTED':
      return 'This server returned the full stream (HTTP 200) instead of partial byte ranges (HTTP 206). ZipPeek aborted the transfer so your browser did not download the whole file.';
    case 'HTTP_ERROR':
      return 'Presigned URLs (S3, OneDrive, SharePoint, Google Drive) often expire quickly or restrict HTTP methods. Re-initiate the download to capture a fresh link.';
    case 'NOT_A_ZIP':
      return 'No End of Central Directory (EOCD) signature was found in the final 64 KB. The URL may point to an HTML login page or a different archive format.';
    case 'INVALID_ARCHIVE':
      return 'The ZIP Central Directory headers could not be parsed cleanly. The archive may be multi-disk, incomplete, or malformed.';
    case 'ENCRYPTED_ARCHIVE':
      return 'This entry is encrypted (ZipCrypto or AES). Password-protected decryption is not supported in streaming mode.';
    case 'UNSUPPORTED_COMPRESSION':
      return 'Only Stored (method 0) and Deflate (method 8) entries are supported natively in the browser.';
    case 'ABORTED':
      return 'The transfer was cancelled.';
  }
}

export interface ZipEntry {
  id: string;
  filename: string;
  name: string;
  compressedSize: bigint;
  uncompressedSize: bigint;
  compressionMethod: number;
  localHeaderOffset: bigint;
  isDirectory: boolean;
  isEncrypted: boolean;
  lastModified: Date | null;
  crc32: number;
}

export interface ZipArchiveInfo {
  totalSize: bigint;
  isZip64: boolean;
  totalEntriesReported: bigint;
  centralDirectoryOffset: bigint;
  centralDirectorySize: bigint;
  entries: ZipEntry[];
  bytesTransferred: bigint;
  requestsCount: number;
  comment: string;
}

export interface ExtensionSettings {
  autoIntercept: boolean;
  sizeThresholdBytes: number;
  interceptUnknownSize: boolean;
  interceptNext: boolean;
}

export interface CapturedArchive {
  id: string;
  url: string;
  filename: string;
  fileSize: number | null;
  referrer?: string;
  mime?: string;
  capturedAt: number;
  source: 'download' | 'contextMenu' | 'manual';
}

export interface RecentArchive {
  id: string;
  url: string;
  filename: string;
  totalSize?: string;
  fileCount?: number;
  inspectedAt: number;
}

export interface ExtractionProgress {
  loadedCompressed: bigint;
  totalCompressed: bigint;
  writtenDecompressed: bigint;
  totalUncompressed: bigint;
  percent: number;
}
