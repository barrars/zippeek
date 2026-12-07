import { describe, expect, it } from 'vitest';
import { inspectRemoteZip, parseCentralDirectory } from '../src/lib/zipRangeParser';
import { extractEntryToBytes } from '../src/lib/zipExtractor';
import { RangeClient } from '../src/lib/rangeFetch';
import { ZipPeekError } from '../src/lib/types';

async function deflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  await writer.write(input as unknown as BufferSource);
  await writer.close();
  const ab = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function crc32(buf: Uint8Array): number {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
  }
  return (c ^ -1) >>> 0;
}

interface TestZipEntryInput {
  filename: string;
  content: Uint8Array;
  method: 0 | 8;
  encrypted?: boolean;
}

async function buildStandardZip(entries: TestZipEntryInput[], comment = ''): Promise<Uint8Array> {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const item of entries) {
    const nameBytes = new TextEncoder().encode(item.filename);
    const compressed = item.method === 8 ? await deflateRaw(item.content) : item.content;
    const crc = crc32(item.content);
    const flags = 0x0800 | (item.encrypted ? 0x0001 : 0);

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, item.method, true);
    lv.setUint16(10, 0x5421, true); // DOS time
    lv.setUint16(12, 0x5847, true); // DOS date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, compressed.byteLength, true);
    lv.setUint32(22, item.content.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, compressed);

    // Central Directory Header (46 bytes + name)
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, item.method, true);
    cv.setUint16(12, 0x5421, true);
    cv.setUint16(14, 0x5847, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, compressed.byteLength, true);
    cv.setUint32(24, item.content.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    cdParts.push(cd);
    offset += lfh.byteLength + compressed.byteLength;
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((sum, p) => sum + p.byteLength, 0);
  const commentBytes = new TextEncoder().encode(comment);

  const eocd = new Uint8Array(22 + commentBytes.length);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);
  ev.setUint16(20, commentBytes.length, true);
  eocd.set(commentBytes, 22);

  const total = offset + cdSize + eocd.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function createRangeFetchFromBuffer(
  buffer: Uint8Array,
  options?: { rejectHead?: boolean; ignoreRange?: boolean },
): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method === 'HEAD') {
      if (options?.rejectHead) {
        return new Response(null, { status: 403, statusText: 'Forbidden' });
      }
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Length': String(buffer.byteLength),
          'Accept-Ranges': 'bytes',
        },
      });
    }

    if (options?.ignoreRange) {
      return new Response(new Uint8Array(buffer), {
        status: 200,
        headers: { 'Content-Length': String(buffer.byteLength) },
      });
    }

    const headers = new Headers(init?.headers);
    const rangeHeader = headers.get('Range');
    if (!rangeHeader) {
      return new Response(new Uint8Array(buffer), { status: 200 });
    }

    const match = /bytes=(\d+)-(\d+)/i.exec(rangeHeader);
    if (!match) {
      return new Response(null, { status: 416 });
    }
    const start = Number(match[1]);
    const end = Math.min(buffer.byteLength - 1, Number(match[2]));
    const slice = buffer.subarray(start, end + 1);
    return new Response(new Uint8Array(slice), {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${buffer.byteLength}`,
        'Content-Length': String(slice.byteLength),
      },
    });
  }) as typeof fetch;
}

describe('zipRangeParser & zipExtractor', () => {
  it('parses standard ZIP and extracts Stored and Deflate entries', async () => {
    const helloBytes = new TextEncoder().encode('Hello from Stored ZIP entry!');
    const jsonText = JSON.stringify({ zippeek: true, items: Array.from({ length: 40 }, (_, i) => i) });
    const jsonBytes = new TextEncoder().encode(jsonText);

    const zipBytes = await buildStandardZip(
      [
        { filename: 'docs/hello.txt', content: helloBytes, method: 0 },
        { filename: 'data/payload.json', content: jsonBytes, method: 8 },
        { filename: 'secret/locked.bin', content: new Uint8Array([1, 2, 3]), method: 8, encrypted: true },
      ],
      'Test ZIP comment',
    );

    const mockFetch = createRangeFetchFromBuffer(zipBytes);
    const { info, client } = await inspectRemoteZip('https://cdn.example.com/test.zip', {
      fetchImpl: mockFetch,
    });

    expect(info.isZip64).toBe(false);
    expect(info.totalSize).toBe(BigInt(zipBytes.byteLength));
    expect(info.comment).toBe('Test ZIP comment');
    expect(info.entries).toHaveLength(3);

    const storedEntry = info.entries[0];
    const deflateEntry = info.entries[1];
    const encryptedEntry = info.entries[2];

    expect(storedEntry.filename).toBe('docs/hello.txt');
    expect(storedEntry.isEncrypted).toBe(false);
    expect(encryptedEntry.isEncrypted).toBe(true);

    const extractedStored = await extractEntryToBytes(client, storedEntry, info.totalSize);
    expect(new TextDecoder().decode(extractedStored)).toBe('Hello from Stored ZIP entry!');

    const extractedDeflate = await extractEntryToBytes(client, deflateEntry, info.totalSize);
    expect(new TextDecoder().decode(extractedDeflate)).toBe(jsonText);

    await expect(extractEntryToBytes(client, encryptedEntry, info.totalSize)).rejects.toMatchObject({
      code: 'ENCRYPTED_ARCHIVE',
    });
  });

  it('falls back to GET Range: bytes=0-0 when HEAD returns 403 (S3 presigned URL)', async () => {
    const zipBytes = await buildStandardZip([
      { filename: 'readme.md', content: new TextEncoder().encode('# S3 Presigned'), method: 8 },
    ]);

    const mockFetch = createRangeFetchFromBuffer(zipBytes, { rejectHead: true });
    const { info, client } = await inspectRemoteZip('https://s3.example.com/presigned.zip?X-Amz-Signature=abc', {
      fetchImpl: mockFetch,
    });

    expect(info.entries).toHaveLength(1);
    const content = await extractEntryToBytes(client, info.entries[0], info.totalSize);
    expect(new TextDecoder().decode(content)).toBe('# S3 Presigned');
  });

  it('aborts and throws RANGE_NOT_SUPPORTED if server ignores Range and returns 200', async () => {
    const zipBytes = await buildStandardZip([
      { filename: 'a.txt', content: new TextEncoder().encode('hello'), method: 0 },
    ]);
    const mockFetch = createRangeFetchFromBuffer(zipBytes, { rejectHead: true, ignoreRange: true });

    await expect(
      inspectRemoteZip('https://no-range.example.com/file.zip', { fetchImpl: mockFetch }),
    ).rejects.toMatchObject({
      code: 'RANGE_NOT_SUPPORTED',
    });
  });

  it('throws NOT_A_ZIP for non-ZIP payloads', async () => {
    const html = new TextEncoder().encode('<html><body>Sign in required</body></html>');
    const mockFetch = createRangeFetchFromBuffer(html);

    await expect(
      inspectRemoteZip('https://login.example.com/file.zip', { fetchImpl: mockFetch }),
    ).rejects.toMatchObject({
      code: 'NOT_A_ZIP',
    });
  });

  it('parses >4GB ZIP64 archive with BigInt offsets/sizes and extracts a file above 12 GiB', async () => {
    const totalArchiveSize = 15_000_000_000n; // ~15 GB sparse archive
    const hugeEntryOffset = 100n;
    const hugeUncompressedSize = 8_589_934_592n; // 8 GiB
    const hugeCompressedSize = 5_368_709_120n; // 5 GiB

    const smallOffset = 12_884_901_888n; // 12 GiB
    const smallPayloadText = 'Extracted from byte offset 12 GiB inside a 15 GB ZIP64 archive!';
    const smallPayload = new TextEncoder().encode(smallPayloadText);
    const smallCompressed = await deflateRaw(smallPayload);

    // Build Local File Header + payload at 12 GiB
    const smallName = new TextEncoder().encode('logs/12gb-deep-file.txt');
    const smallLfh = new Uint8Array(30 + smallName.length);
    const slv = new DataView(smallLfh.buffer);
    slv.setUint32(0, 0x04034b50, true);
    slv.setUint16(4, 45, true);
    slv.setUint16(6, 0x0800, true);
    slv.setUint16(8, 8, true);
    slv.setUint32(14, crc32(smallPayload), true);
    slv.setUint32(18, smallCompressed.byteLength, true);
    slv.setUint32(22, smallPayload.byteLength, true);
    slv.setUint16(26, smallName.length, true);
    slv.setUint16(28, 0, true);
    smallLfh.set(smallName, 30);

    // Build Central Directory Entry 1 (huge 8 GiB file, all 3 ZIP64 extra fields)
    const hugeName = new TextEncoder().encode('datasets/huge-8gb.bin');
    const hugeExtra = new Uint8Array(4 + 24);
    const hev = new DataView(hugeExtra.buffer);
    hev.setUint16(0, 0x0001, true);
    hev.setUint16(2, 24, true);
    hev.setBigUint64(4, hugeUncompressedSize, true);
    hev.setBigUint64(12, hugeCompressedSize, true);
    hev.setBigUint64(20, hugeEntryOffset, true);

    const cd1 = new Uint8Array(46 + hugeName.length + hugeExtra.length);
    const c1 = new DataView(cd1.buffer);
    c1.setUint32(0, 0x02014b50, true);
    c1.setUint16(4, 45, true);
    c1.setUint16(6, 45, true);
    c1.setUint16(8, 0x0800, true);
    c1.setUint16(10, 8, true);
    c1.setUint32(20, 0xffffffff, true); // compressed sentinel
    c1.setUint32(24, 0xffffffff, true); // uncompressed sentinel
    c1.setUint16(28, hugeName.length, true);
    c1.setUint16(30, hugeExtra.length, true);
    c1.setUint32(42, 0xffffffff, true); // local header offset sentinel
    cd1.set(hugeName, 46);
    cd1.set(hugeExtra, 46 + hugeName.length);

    // Build Central Directory Entry 2 (small file at >4GB offset -> ONLY offset is in 0x0001 extra field)
    const smallExtra = new Uint8Array(4 + 8);
    const sev = new DataView(smallExtra.buffer);
    sev.setUint16(0, 0x0001, true);
    sev.setUint16(2, 8, true);
    sev.setBigUint64(4, smallOffset, true);

    const cd2 = new Uint8Array(46 + smallName.length + smallExtra.length);
    const c2 = new DataView(cd2.buffer);
    c2.setUint32(0, 0x02014b50, true);
    c2.setUint16(4, 45, true);
    c2.setUint16(6, 45, true);
    c2.setUint16(8, 0x0800, true);
    c2.setUint16(10, 8, true);
    c2.setUint32(16, crc32(smallPayload), true);
    c2.setUint32(20, smallCompressed.byteLength, true);
    c2.setUint32(24, smallPayload.byteLength, true);
    c2.setUint16(28, smallName.length, true);
    c2.setUint16(30, smallExtra.length, true);
    c2.setUint32(42, 0xffffffff, true); // ONLY offset sentinel
    cd2.set(smallName, 46);
    cd2.set(smallExtra, 46 + smallName.length);

    const cdBytes = new Uint8Array(cd1.byteLength + cd2.byteLength);
    cdBytes.set(cd1, 0);
    cdBytes.set(cd2, cd1.byteLength);

    const cdSize = BigInt(cdBytes.byteLength);
    const eocdSize = 22n;
    const z64LocSize = 20n;
    const z64EocdSize = 56n;
    const cdOffset = totalArchiveSize - eocdSize - z64LocSize - z64EocdSize - cdSize;
    const z64EocdOffset = cdOffset + cdSize;

    // ZIP64 EOCD Record (56 bytes)
    const z64Eocd = new Uint8Array(56);
    const zv = new DataView(z64Eocd.buffer);
    zv.setUint32(0, 0x06064b50, true);
    zv.setBigUint64(4, 44n, true);
    zv.setUint16(12, 45, true);
    zv.setUint16(14, 45, true);
    zv.setBigUint64(24, 2n, true);
    zv.setBigUint64(32, 2n, true);
    zv.setBigUint64(40, cdSize, true);
    zv.setBigUint64(48, cdOffset, true);

    // ZIP64 EOCD Locator (20 bytes)
    const z64Loc = new Uint8Array(20);
    const lv = new DataView(z64Loc.buffer);
    lv.setUint32(0, 0x07064b50, true);
    lv.setUint32(4, 0, true);
    lv.setBigUint64(8, z64EocdOffset, true);
    lv.setUint32(16, 1, true);

    // Standard EOCD with sentinel values
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 0xffff, true);
    ev.setUint16(10, 0xffff, true);
    ev.setUint32(12, 0xffffffff, true);
    ev.setUint32(16, 0xffffffff, true);

    // Sparse segments map for our 15 GB virtual remote archive
    const segments: Array<{ start: bigint; data: Uint8Array }> = [
      { start: smallOffset, data: smallLfh },
      { start: smallOffset + BigInt(smallLfh.byteLength), data: smallCompressed },
      { start: cdOffset, data: cdBytes },
      { start: z64EocdOffset, data: z64Eocd },
      { start: z64EocdOffset + z64EocdSize, data: z64Loc },
      { start: totalArchiveSize - eocdSize, data: eocd },
    ];

    const sparseFetch = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Length': totalArchiveSize.toString(),
            'Accept-Ranges': 'bytes',
          },
        });
      }

      const range = new Headers(init?.headers).get('Range') ?? '';
      const match = /bytes=(\d+)-(\d+)/i.exec(range);
      if (!match) return new Response(null, { status: 416 });

      const reqStart = BigInt(match[1]);
      const reqEnd = BigInt(match[2]);
      const len = Number(reqEnd - reqStart + 1n);
      const out = new Uint8Array(len);

      for (const seg of segments) {
        const segEnd = seg.start + BigInt(seg.data.byteLength) - 1n;
        const overlapStart = reqStart > seg.start ? reqStart : seg.start;
        const overlapEnd = reqEnd < segEnd ? reqEnd : segEnd;
        if (overlapStart <= overlapEnd) {
          const srcOffset = Number(overlapStart - seg.start);
          const dstOffset = Number(overlapStart - reqStart);
          const copyLen = Number(overlapEnd - overlapStart + 1n);
          out.set(seg.data.subarray(srcOffset, srcOffset + copyLen), dstOffset);
        }
      }

      return new Response(out, {
        status: 206,
        headers: {
          'Content-Range': `bytes ${reqStart}-${reqEnd}/${totalArchiveSize}`,
          'Content-Length': String(len),
        },
      });
    }) as typeof fetch;

    const { info, client } = await inspectRemoteZip('https://onedrive.example.com/15gb-backup.zip', {
      fetchImpl: sparseFetch,
    });

    expect(info.isZip64).toBe(true);
    expect(info.totalSize).toBe(totalArchiveSize);
    expect(info.totalEntriesReported).toBe(2n);
    expect(info.entries).toHaveLength(2);

    // Inspect transferred bytes: should be tiny (< 70 KB) for a 15 GB archive!
    expect(info.bytesTransferred).toBeLessThan(70_000n);

    const [hugeEntry, deepSmallEntry] = info.entries;
    expect(hugeEntry.filename).toBe('datasets/huge-8gb.bin');
    expect(hugeEntry.uncompressedSize).toBe(hugeUncompressedSize);
    expect(hugeEntry.compressedSize).toBe(hugeCompressedSize);
    expect(hugeEntry.localHeaderOffset).toBe(hugeEntryOffset);

    expect(deepSmallEntry.filename).toBe('logs/12gb-deep-file.txt');
    expect(deepSmallEntry.localHeaderOffset).toBe(smallOffset);

    const extracted = await extractEntryToBytes(client, deepSmallEntry, info.totalSize);
    expect(new TextDecoder().decode(extracted)).toBe(smallPayloadText);
  });

  it('parses Central Directory directly when CD contains ZIP64 extra fields', () => {
    const name = new TextEncoder().encode('big.iso');
    const extra = new Uint8Array(4 + 16);
    const ev = new DataView(extra.buffer);
    ev.setUint16(0, 0x0001, true);
    ev.setUint16(2, 16, true);
    ev.setBigUint64(4, 5_000_000_000n, true);
    ev.setBigUint64(12, 4_500_000_000n, true);

    const cd = new Uint8Array(46 + name.length + extra.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, 0xffffffff, true);
    cv.setUint32(24, 0xffffffff, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, extra.length, true);
    cv.setUint32(42, 1024, true);
    cd.set(name, 46);
    cd.set(extra, 46 + name.length);

    const parsed = parseCentralDirectory(cd);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].uncompressedSize).toBe(5_000_000_000n);
    expect(parsed[0].compressedSize).toBe(4_500_000_000n);
    expect(parsed[0].localHeaderOffset).toBe(1024n);
  });

  it('handles RangeClient class exports cleanly', () => {
    const client = new RangeClient('https://example.com/a.zip');
    expect(client.bytesTransferred).toBe(0n);
    expect(ZipPeekError).toBeDefined();
  });
});
