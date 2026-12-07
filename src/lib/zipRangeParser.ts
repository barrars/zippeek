import { RangeClient, type RangeClientOptions } from './rangeFetch';
import { ZipPeekError, type ZipArchiveInfo, type ZipEntry } from './types';

// ZIP Signatures (little-endian uint32)
export const SIG_LOCAL_FILE_HEADER = 0x04034b50;
export const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
export const SIG_EOCD = 0x06054b50;
export const SIG_ZIP64_EOCD = 0x06064b50;
export const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50;

export const MAX_EOCD_TAIL_BYTES = 65557n; // 22-byte EOCD + 65,535-byte max comment
export const ZIP64_LOCATOR_SIZE = 20;
export const ZIP64_EOCD_MIN_SIZE = 56;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const utf8StrictDecoder = new TextDecoder('utf-8', { fatal: true });

export interface ParsedEocd {
  eocdOffsetInBuffer: number;
  diskNumber: number;
  cdDiskNumber: number;
  entriesOnDisk: number;
  totalEntries: number;
  cdSize: number;
  cdOffset: number;
  comment: string;
}

export interface ParsedZip64Locator {
  diskNumber: number;
  zip64EocdOffset: bigint;
  totalDisks: number;
}

export interface ParsedZip64Eocd {
  totalEntries: bigint;
  cdSize: bigint;
  cdOffset: bigint;
}

export function decodeDosDateTime(dosTime: number, dosDate: number): Date | null {
  if (dosDate === 0 && dosTime === 0) return null;
  const second = (dosTime & 0x1f) * 2;
  const minute = (dosTime >> 5) & 0x3f;
  const hour = (dosTime >> 11) & 0x1f;

  const day = dosDate & 0x1f;
  const month = (dosDate >> 5) & 0x0f;
  const year = ((dosDate >> 9) & 0x7f) + 1980;

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return new Date(year, month - 1, day, hour, minute, second);
}

export function locateEocdInBuffer(tail: Uint8Array): ParsedEocd {
  if (tail.byteLength < 22) {
    throw new ZipPeekError('NOT_A_ZIP', 'Archive is smaller than minimum 22-byte ZIP EOCD record');
  }

  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let fallbackOffset = -1;

  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) !== SIG_EOCD) continue;

    const commentLen = view.getUint16(i + 20, true);
    if (i + 22 + commentLen === tail.byteLength) {
      const commentBytes = tail.subarray(i + 22, i + 22 + commentLen);
      return {
        eocdOffsetInBuffer: i,
        diskNumber: view.getUint16(i + 4, true),
        cdDiskNumber: view.getUint16(i + 6, true),
        entriesOnDisk: view.getUint16(i + 8, true),
        totalEntries: view.getUint16(i + 10, true),
        cdSize: view.getUint32(i + 12, true),
        cdOffset: view.getUint32(i + 16, true),
        comment: commentLen > 0 ? utf8Decoder.decode(commentBytes) : '',
      };
    }

    if (fallbackOffset === -1 && i + 22 + commentLen <= tail.byteLength) {
      fallbackOffset = i;
    }
  }

  if (fallbackOffset !== -1) {
    const i = fallbackOffset;
    const commentLen = view.getUint16(i + 20, true);
    return {
      eocdOffsetInBuffer: i,
      diskNumber: view.getUint16(i + 4, true),
      cdDiskNumber: view.getUint16(i + 6, true),
      entriesOnDisk: view.getUint16(i + 8, true),
      totalEntries: view.getUint16(i + 10, true),
      cdSize: view.getUint32(i + 12, true),
      cdOffset: view.getUint32(i + 16, true),
      comment: commentLen > 0 ? utf8Decoder.decode(tail.subarray(i + 22, i + 22 + commentLen)) : '',
    };
  }

  throw new ZipPeekError('NOT_A_ZIP', 'End of Central Directory (0x06054b50) not found');
}

export function parseZip64LocatorInBuffer(
  tail: Uint8Array,
  eocdOffsetInBuffer: number,
): ParsedZip64Locator | null {
  if (eocdOffsetInBuffer < ZIP64_LOCATOR_SIZE) return null;
  const locPos = eocdOffsetInBuffer - ZIP64_LOCATOR_SIZE;
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  if (view.getUint32(locPos, true) !== SIG_ZIP64_EOCD_LOCATOR) {
    return null;
  }

  return {
    diskNumber: view.getUint32(locPos + 4, true),
    zip64EocdOffset: view.getBigUint64(locPos + 8, true),
    totalDisks: view.getUint32(locPos + 16, true),
  };
}

export function parseZip64EocdRecord(buffer: Uint8Array): ParsedZip64Eocd {
  if (buffer.byteLength < ZIP64_EOCD_MIN_SIZE) {
    throw new ZipPeekError('INVALID_ARCHIVE', 'ZIP64 EOCD record is truncated');
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const sig = view.getUint32(0, true);
  if (sig !== SIG_ZIP64_EOCD) {
    throw new ZipPeekError(
      'INVALID_ARCHIVE',
      `Invalid ZIP64 EOCD signature: 0x${sig.toString(16)}`,
    );
  }

  return {
    totalEntries: view.getBigUint64(32, true),
    cdSize: view.getBigUint64(40, true),
    cdOffset: view.getBigUint64(48, true),
  };
}

function decodeFilename(rawBytes: Uint8Array, isUtf8Flag: boolean, unicodePathExtra?: Uint8Array): string {
  if (unicodePathExtra && unicodePathExtra.byteLength > 5) {
    // Info-ZIP Unicode Path Extra Field: version (1B), nameCRC32 (4B), UTF-8 name
    const version = unicodePathExtra[0];
    if (version === 1) {
      try {
        return utf8StrictDecoder.decode(unicodePathExtra.subarray(5));
      } catch {
        // Fallback below
      }
    }
  }
  if (isUtf8Flag) {
    try {
      return utf8StrictDecoder.decode(rawBytes);
    } catch {
      return utf8Decoder.decode(rawBytes);
    }
  }
  return utf8Decoder.decode(rawBytes);
}

export function parseCentralDirectory(cdBytes: Uint8Array): ZipEntry[] {
  const entries: ZipEntry[] = [];
  const view = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  let offset = 0;
  let index = 0;

  while (offset + 46 <= cdBytes.byteLength) {
    const sig = view.getUint32(offset, true);
    if (sig !== SIG_CENTRAL_DIR_HEADER) {
      throw new ZipPeekError(
        'INVALID_ARCHIVE',
        `Unexpected Central Directory signature 0x${sig.toString(16)} at offset ${offset}`,
      );
    }

    const flags = view.getUint16(offset + 8, true);
    const compressionMethod = view.getUint16(offset + 10, true);
    const dosTime = view.getUint16(offset + 12, true);
    const dosDate = view.getUint16(offset + 14, true);
    const crc32 = view.getUint32(offset + 16, true);
    const compressedSize32 = view.getUint32(offset + 20, true);
    const uncompressedSize32 = view.getUint32(offset + 24, true);
    const fileNameLen = view.getUint16(offset + 28, true);
    const extraFieldLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const diskStart16 = view.getUint16(offset + 34, true);
    const externalAttrs = view.getUint32(offset + 38, true);
    const localHeaderOffset32 = view.getUint32(offset + 42, true);

    const recordEnd = offset + 46 + fileNameLen + extraFieldLen + commentLen;
    if (recordEnd > cdBytes.byteLength) {
      throw new ZipPeekError('INVALID_ARCHIVE', 'Central Directory entry extends beyond CD bounds');
    }

    const rawNameBytes = cdBytes.subarray(offset + 46, offset + 46 + fileNameLen);
    const extraStart = offset + 46 + fileNameLen;
    const extraEnd = extraStart + extraFieldLen;

    let compressedSize = BigInt(compressedSize32);
    let uncompressedSize = BigInt(uncompressedSize32);
    let localHeaderOffset = BigInt(localHeaderOffset32);
    let unicodePathExtra: Uint8Array | undefined;

    let ep = extraStart;
    while (ep + 4 <= extraEnd) {
      const headerId = view.getUint16(ep, true);
      const dataSize = view.getUint16(ep + 2, true);
      const dataStart = ep + 4;
      const dataEnd = Math.min(extraEnd, dataStart + dataSize);

      if (headerId === 0x0001) {
        // ZIP64 Extended Information Extra Field:
        // Fields appear ONLY when the corresponding 32-bit/16-bit header field is all-1s (0xFFFF[FFFF]).
        let p = dataStart;
        if (uncompressedSize32 === 0xffffffff && p + 8 <= dataEnd) {
          uncompressedSize = view.getBigUint64(p, true);
          p += 8;
        }
        if (compressedSize32 === 0xffffffff && p + 8 <= dataEnd) {
          compressedSize = view.getBigUint64(p, true);
          p += 8;
        }
        if (localHeaderOffset32 === 0xffffffff && p + 8 <= dataEnd) {
          localHeaderOffset = view.getBigUint64(p, true);
          p += 8;
        }
        if (diskStart16 === 0xffff && p + 4 <= dataEnd) {
          // Skip 4-byte diskStart if present
          p += 4;
        }
      } else if (headerId === 0x7075 && dataEnd > dataStart) {
        unicodePathExtra = cdBytes.subarray(dataStart, dataEnd);
      }

      ep = dataStart + dataSize;
    }

    const isUtf8 = (flags & 0x0800) !== 0;
    const rawFilename = decodeFilename(rawNameBytes, isUtf8, unicodePathExtra);
    const normalizedFilename = rawFilename.replace(/\\/g, '/').replace(/^\/+/, '');
    const isDirectory =
      normalizedFilename.endsWith('/') ||
      ((externalAttrs & 0x10) !== 0 && uncompressedSize === 0n && compressedSize === 0n && !normalizedFilename.includes('.'));

    const cleanName = normalizedFilename.replace(/\/+$/, '');
    const basename = cleanName.split('/').pop() ?? cleanName;
    const isEncrypted = (flags & 0x0001) !== 0 || (flags & 0x0040) !== 0 || compressionMethod === 99;

    entries.push({
      id: `${index}:${localHeaderOffset.toString()}`,
      filename: normalizedFilename,
      name: basename,
      compressedSize,
      uncompressedSize,
      compressionMethod,
      localHeaderOffset,
      isDirectory,
      isEncrypted,
      lastModified: decodeDosDateTime(dosTime, dosDate),
      crc32,
    });

    index++;
    offset = recordEnd;
  }

  if (offset !== cdBytes.byteLength) {
    throw new ZipPeekError(
      'INVALID_ARCHIVE',
      `Central Directory trailing bytes mismatch (${offset} parsed of ${cdBytes.byteLength})`,
    );
  }

  return entries;
}

export async function inspectRemoteZip(
  url: string,
  options?: RangeClientOptions,
): Promise<{ info: ZipArchiveInfo; client: RangeClient }> {
  const client = new RangeClient(url, options);
  const { totalSize } = await client.probeTotalSize(options?.signal);

  if (totalSize < 22n) {
    throw new ZipPeekError('NOT_A_ZIP', 'Remote file is too small to be a ZIP archive');
  }

  const tailSize = totalSize < MAX_EOCD_TAIL_BYTES ? totalSize : MAX_EOCD_TAIL_BYTES;
  const tailStart = totalSize - tailSize;
  const tailBytes = await client.fetchRangeBytes(tailStart, totalSize - 1n, {
    signal: options?.signal,
    totalArchiveSize: totalSize,
  });

  const eocd = locateEocdInBuffer(tailBytes);
  const zip64Locator = parseZip64LocatorInBuffer(tailBytes, eocd.eocdOffsetInBuffer);

  const needsZip64 =
    eocd.diskNumber === 0xffff ||
    eocd.cdDiskNumber === 0xffff ||
    eocd.entriesOnDisk === 0xffff ||
    eocd.totalEntries === 0xffff ||
    eocd.cdSize === 0xffffffff ||
    eocd.cdOffset === 0xffffffff;

  let isZip64 = false;
  let totalEntriesReported = BigInt(eocd.totalEntries);
  let cdSize = BigInt(eocd.cdSize);
  let cdOffset = BigInt(eocd.cdOffset);

  if (zip64Locator) {
    isZip64 = true;
    const z64Off = zip64Locator.zip64EocdOffset;
    if (z64Off < 0n || z64Off + BigInt(ZIP64_EOCD_MIN_SIZE) > totalSize) {
      throw new ZipPeekError('INVALID_ARCHIVE', 'ZIP64 EOCD offset is out of archive bounds');
    }

    let z64Bytes: Uint8Array;
    if (z64Off >= tailStart && z64Off + BigInt(ZIP64_EOCD_MIN_SIZE) <= tailStart + BigInt(tailBytes.byteLength)) {
      const localStart = Number(z64Off - tailStart);
      z64Bytes = tailBytes.subarray(localStart, localStart + ZIP64_EOCD_MIN_SIZE);
    } else {
      z64Bytes = await client.fetchRangeBytes(
        z64Off,
        z64Off + BigInt(ZIP64_EOCD_MIN_SIZE - 1),
        { signal: options?.signal, totalArchiveSize: totalSize },
      );
    }

    const z64 = parseZip64EocdRecord(z64Bytes);
    if (eocd.totalEntries === 0xffff || z64.totalEntries > 0n) {
      totalEntriesReported = z64.totalEntries;
    }
    if (eocd.cdSize === 0xffffffff || z64.cdSize > 0n) {
      cdSize = z64.cdSize;
    }
    if (eocd.cdOffset === 0xffffffff || z64.cdOffset > 0n) {
      cdOffset = z64.cdOffset;
    }
  } else if (needsZip64) {
    throw new ZipPeekError(
      'INVALID_ARCHIVE',
      'Archive EOCD has ZIP64 sentinel values (0xFFFF/0xFFFFFFFF) without a ZIP64 EOCD Locator',
    );
  }

  if (cdOffset < 0n || cdSize < 0n || cdOffset + cdSize > totalSize) {
    throw new ZipPeekError(
      'INVALID_ARCHIVE',
      `Central Directory range (${cdOffset}..${cdOffset + cdSize}) exceeds archive size (${totalSize})`,
    );
  }

  let entries: ZipEntry[] = [];
  if (cdSize > 0n) {
    let cdBytes: Uint8Array;
    if (cdOffset >= tailStart && cdOffset + cdSize <= tailStart + BigInt(tailBytes.byteLength)) {
      const localStart = Number(cdOffset - tailStart);
      const localEnd = localStart + Number(cdSize);
      cdBytes = tailBytes.subarray(localStart, localEnd);
    } else {
      cdBytes = await client.fetchRangeBytes(cdOffset, cdOffset + cdSize - 1n, {
        signal: options?.signal,
        totalArchiveSize: totalSize,
      });
    }
    entries = parseCentralDirectory(cdBytes);
  }

  return {
    client,
    info: {
      totalSize,
      isZip64,
      totalEntriesReported,
      centralDirectoryOffset: cdOffset,
      centralDirectorySize: cdSize,
      entries,
      bytesTransferred: client.bytesTransferred,
      requestsCount: client.requestsCount,
      comment: eocd.comment,
    },
  };
}
