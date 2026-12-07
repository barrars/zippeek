import { RangeClient } from './rangeFetch';
import { SIG_LOCAL_FILE_HEADER } from './zipRangeParser';
import { ZipPeekError, type ExtractionProgress, type ZipEntry } from './types';

export const MAX_PREVIEW_BYTES = 5 * 1024 * 1024; // 5 MB

export function parseLocalFileHeaderDataOffset(
  headerBytes: Uint8Array,
  localHeaderOffset: bigint,
): bigint {
  if (headerBytes.byteLength < 30) {
    throw new ZipPeekError('INVALID_ARCHIVE', 'Local File Header is shorter than 30 bytes');
  }
  const view = new DataView(headerBytes.buffer, headerBytes.byteOffset, headerBytes.byteLength);
  const sig = view.getUint32(0, true);
  if (sig !== SIG_LOCAL_FILE_HEADER) {
    throw new ZipPeekError(
      'INVALID_ARCHIVE',
      `Invalid Local File Header signature 0x${sig.toString(16)} at offset ${localHeaderOffset}`,
    );
  }
  const fileNameLen = view.getUint16(26, true);
  const extraFieldLen = view.getUint16(28, true);
  return localHeaderOffset + 30n + BigInt(fileNameLen) + BigInt(extraFieldLen);
}

function assertExtractable(entry: ZipEntry): void {
  if (entry.isDirectory) {
    throw new ZipPeekError('INVALID_ARCHIVE', 'Cannot extract a directory entry');
  }
  if (entry.isEncrypted) {
    throw new ZipPeekError(
      'ENCRYPTED_ARCHIVE',
      `Entry "${entry.filename}" is encrypted`,
    );
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new ZipPeekError(
      'UNSUPPORTED_COMPRESSION',
      `Compression method ${entry.compressionMethod} is not supported (only Stored=0 and Deflate=8)`,
    );
  }
}

function createDecompressedStream(
  client: RangeClient,
  entry: ZipEntry,
  rawStream: ReadableStream<Uint8Array>,
  onProgress?: (progress: ExtractionProgress) => void,
): ReadableStream<Uint8Array> {
  let loadedCompressed = 0n;
  let writtenDecompressed = 0n;

  const compressedCounter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const len = BigInt(chunk.byteLength);
      loadedCompressed += len;
      client.addStreamBytes(len);
      if (entry.compressionMethod === 0) {
        writtenDecompressed = loadedCompressed;
        emitProgress(entry, loadedCompressed, writtenDecompressed, onProgress);
      }
      controller.enqueue(chunk);
    },
  });

  const countedCompressed = rawStream.pipeThrough(compressedCounter);

  if (entry.compressionMethod === 0) {
    return countedCompressed;
  }

  // Native browser streaming Deflate decompression (deflate-raw)
  const decompressor = new DecompressionStream('deflate-raw');
  const decompressedCounter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      writtenDecompressed += BigInt(chunk.byteLength);
      emitProgress(entry, loadedCompressed, writtenDecompressed, onProgress);
      controller.enqueue(chunk);
    },
  });

  return countedCompressed
    .pipeThrough(decompressor as unknown as TransformStream<Uint8Array, Uint8Array>)
    .pipeThrough(decompressedCounter);
}

function emitProgress(
  entry: ZipEntry,
  loadedCompressed: bigint,
  writtenDecompressed: bigint,
  onProgress?: (progress: ExtractionProgress) => void,
): void {
  if (!onProgress) return;
  let percent = 100;
  if (entry.compressedSize > 0n) {
    const ratio = Number((loadedCompressed * 1000n) / entry.compressedSize) / 10;
    percent = Math.min(100, Math.max(0, ratio));
  }
  onProgress({
    loadedCompressed,
    totalCompressed: entry.compressedSize,
    writtenDecompressed,
    totalUncompressed: entry.uncompressedSize,
    percent,
  });
}

async function getEntryDecompressedStream(
  client: RangeClient,
  entry: ZipEntry,
  totalArchiveSize: bigint,
  options?: {
    signal?: AbortSignal;
    onProgress?: (progress: ExtractionProgress) => void;
  },
): Promise<ReadableStream<Uint8Array>> {
  assertExtractable(entry);

  if (entry.compressedSize === 0n && entry.uncompressedSize === 0n) {
    options?.onProgress?.({
      loadedCompressed: 0n,
      totalCompressed: 0n,
      writtenDecompressed: 0n,
      totalUncompressed: 0n,
      percent: 100,
    });
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
  }

  // Step 1: Fetch the 30-byte Local File Header to determine exact payload start
  const lfhBytes = await client.fetchRangeBytes(
    entry.localHeaderOffset,
    entry.localHeaderOffset + 29n,
    { signal: options?.signal, totalArchiveSize },
  );
  const dataStart = parseLocalFileHeaderDataOffset(lfhBytes, entry.localHeaderOffset);

  if (entry.compressedSize === 0n) {
    options?.onProgress?.({
      loadedCompressed: 0n,
      totalCompressed: 0n,
      writtenDecompressed: 0n,
      totalUncompressed: entry.uncompressedSize,
      percent: 100,
    });
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
  }

  // Step 2: Stream the exact compressed byte range
  const dataEnd = dataStart + entry.compressedSize - 1n;
  const response = await client.fetchRangeStream(dataStart, dataEnd, {
    signal: options?.signal,
    totalArchiveSize,
  });

  if (!response.body) {
    throw new ZipPeekError('CORS_OR_NETWORK_ERROR', 'Response did not contain a readable stream body');
  }

  return createDecompressedStream(client, entry, response.body, options?.onProgress);
}

export async function extractEntryToDisk(
  client: RangeClient,
  entry: ZipEntry,
  totalArchiveSize: bigint,
  options?: {
    signal?: AbortSignal;
    onProgress?: (progress: ExtractionProgress) => void;
  },
): Promise<{ savedVia: 'fs-access' | 'blob-fallback' }> {
  assertExtractable(entry);
  const suggestedName = entry.name || 'extracted-file';

  // Acquire the File System Access API handle synchronously within the user gesture
  // BEFORE awaiting remote HTTP Range requests!
  let fileHandle: FileSystemFileHandle | null = null;
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    try {
      fileHandle = await window.showSaveFilePicker({ suggestedName });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ZipPeekError('ABORTED', 'Save dialog cancelled by user', { cause: err });
      }
      // Fall back to Blob download if showSaveFilePicker fails for non-abort reasons
      fileHandle = null;
    }
  }

  const stream = await getEntryDecompressedStream(client, entry, totalArchiveSize, options);

  if (fileHandle) {
    const writable = await fileHandle.createWritable();
    try {
      await stream.pipeTo(writable, { signal: options?.signal });
    } catch (err) {
      await writable.abort().catch(() => {});
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ZipPeekError('ABORTED', 'Extraction cancelled', { cause: err });
      }
      if (err instanceof ZipPeekError) throw err;
      throw new ZipPeekError('INVALID_ARCHIVE', 'Decompression or disk write failed', { cause: err });
    }
    emitProgress(entry, entry.compressedSize, entry.uncompressedSize, options?.onProgress);
    return { savedVia: 'fs-access' };
  }

  // Blob fallback for environments where File System Access API is unavailable
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  try {
    while (true) {
      if (options?.signal?.aborted) {
        await reader.cancel();
        throw new ZipPeekError('ABORTED', 'Extraction cancelled');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value) chunks.push(value);
    }
  } catch (err) {
    if (err instanceof ZipPeekError) throw err;
    throw new ZipPeekError('INVALID_ARCHIVE', 'Decompression failed', { cause: err });
  }

  const blob = new Blob(chunks as BlobPart[]);
  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = suggestedName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  }

  emitProgress(entry, entry.compressedSize, entry.uncompressedSize, options?.onProgress);
  return { savedVia: 'blob-fallback' };
}

export async function extractEntryToBytes(
  client: RangeClient,
  entry: ZipEntry,
  totalArchiveSize: bigint,
  options?: {
    maxBytes?: number;
    signal?: AbortSignal;
    onProgress?: (progress: ExtractionProgress) => void;
  },
): Promise<Uint8Array> {
  assertExtractable(entry);
  const limit = options?.maxBytes ?? MAX_PREVIEW_BYTES;
  if (entry.uncompressedSize > BigInt(limit)) {
    throw new ZipPeekError(
      'INVALID_ARCHIVE',
      `Preview limit exceeded (${entry.uncompressedSize} > ${limit} bytes)`,
    );
  }

  const stream = await getEntryDecompressedStream(client, entry, totalArchiveSize, options);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    if (options?.signal?.aborted) {
      await reader.cancel();
      throw new ZipPeekError('ABORTED', 'Preview aborted');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new ZipPeekError('INVALID_ARCHIVE', `Decompressed preview exceeded ${limit} bytes`);
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return out;
}
