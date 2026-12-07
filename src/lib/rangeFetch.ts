import { ZipPeekError } from './types';

export interface RangeClientOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onStatsUpdate?: (bytesTransferred: bigint, requestsCount: number) => void;
}

export class RangeClient {
  readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onStatsUpdate?: (bytesTransferred: bigint, requestsCount: number) => void;
  private credentialsMode: RequestCredentials = 'include';

  bytesTransferred = 0n;
  requestsCount = 0;

  constructor(url: string, options?: RangeClientOptions) {
    this.url = url;
    this.fetchImpl = options?.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.onStatsUpdate = options?.onStatsUpdate;
  }

  private recordBytes(bytes: bigint): void {
    this.bytesTransferred += bytes;
    this.requestsCount += 1;
    this.onStatsUpdate?.(this.bytesTransferred, this.requestsCount);
  }

  private async performFetch(init: RequestInit): Promise<Response> {
    const attempt = async (credentials: RequestCredentials): Promise<Response> => {
      return this.fetchImpl(this.url, {
        ...init,
        credentials,
        cache: 'no-store',
      });
    };

    try {
      return await attempt(this.credentialsMode);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ZipPeekError('ABORTED', 'Request aborted', { cause: err });
      }
      // Retry without credentials if 'include' hit a wildcard ACAO CORS restriction
      if (this.credentialsMode === 'include') {
        try {
          const res = await attempt('omit');
          this.credentialsMode = 'omit';
          return res;
        } catch (retryErr) {
          if (retryErr instanceof DOMException && retryErr.name === 'AbortError') {
            throw new ZipPeekError('ABORTED', 'Request aborted', { cause: retryErr });
          }
          throw new ZipPeekError(
            'CORS_OR_NETWORK_ERROR',
            `Network/CORS error fetching ${this.url}`,
            { cause: retryErr },
          );
        }
      }
      throw new ZipPeekError(
        'CORS_OR_NETWORK_ERROR',
        `Network/CORS error fetching ${this.url}`,
        { cause: err },
      );
    }
  }

  async probeTotalSize(signal?: AbortSignal): Promise<{ totalSize: bigint; rangeVerified: boolean }> {
    // Try HEAD first (zero payload bytes)
    let headSize: bigint | null = null;
    let acceptRanges: string | null = null;

    try {
      const headRes = await this.performFetch({ method: 'HEAD', signal });
      this.recordBytes(0n);

      if (headRes.ok) {
        const cl = headRes.headers.get('content-length');
        acceptRanges = headRes.headers.get('accept-ranges');
        if (cl && /^\d+$/.test(cl.trim())) {
          headSize = BigInt(cl.trim());
        }
        if (acceptRanges?.toLowerCase() === 'none') {
          throw new ZipPeekError(
            'RANGE_NOT_SUPPORTED',
            'Server explicitly advertised Accept-Ranges: none',
          );
        }
        if (headSize !== null && acceptRanges?.toLowerCase() === 'bytes') {
          return { totalSize: headSize, rangeVerified: true };
        }
      }
      // If HEAD returned 403/405/501 (common on S3 presigned GET URLs), fall through to Range 0-0
    } catch (err) {
      if (err instanceof ZipPeekError && (err.code === 'ABORTED' || err.code === 'RANGE_NOT_SUPPORTED')) {
        throw err;
      }
      // Fall through to GET Range: bytes=0-0
    }

    // Fallback or verify via GET Range: bytes=0-0
    const probeRes = await this.performFetch({
      method: 'GET',
      headers: { Range: 'bytes=0-0' },
      signal,
    });

    if (probeRes.status === 200) {
      // Server ignored Range header and started streaming the entire file! Cancel immediately.
      await probeRes.body?.cancel().catch(() => {});
      this.recordBytes(0n);
      throw new ZipPeekError(
        'RANGE_NOT_SUPPORTED',
        'Server returned HTTP 200 instead of 206 Partial Content for Range: bytes=0-0',
      );
    }

    if (probeRes.status === 416) {
      const cr = probeRes.headers.get('content-range');
      await probeRes.body?.cancel().catch(() => {});
      this.recordBytes(0n);
      const match = /\*\/(\d+)/.exec(cr ?? '');
      if (match?.[1]) {
        return { totalSize: BigInt(match[1]), rangeVerified: true };
      }
      throw new ZipPeekError('HTTP_ERROR', 'HTTP 416 Range Not Satisfiable', { statusCode: 416 });
    }

    if (probeRes.status !== 206) {
      await probeRes.body?.cancel().catch(() => {});
      this.recordBytes(0n);
      throw new ZipPeekError(
        'HTTP_ERROR',
        `Server returned HTTP ${probeRes.status} ${probeRes.statusText}`.trim(),
        { statusCode: probeRes.status },
      );
    }

    const contentRange = probeRes.headers.get('content-range');
    const buf = new Uint8Array(await probeRes.arrayBuffer());
    this.recordBytes(BigInt(buf.byteLength));

    const match = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange ?? '');
    if (match?.[1]) {
      return { totalSize: BigInt(match[1]), rangeVerified: true };
    }

    if (headSize !== null) {
      return { totalSize: headSize, rangeVerified: true };
    }

    throw new ZipPeekError(
      'RANGE_NOT_SUPPORTED',
      'Server returned 206 Partial Content without a valid Content-Range total size',
    );
  }

  async fetchRangeStream(
    start: bigint,
    end: bigint,
    options?: { signal?: AbortSignal; totalArchiveSize?: bigint },
  ): Promise<Response> {
    if (start < 0n || end < start) {
      throw new ZipPeekError('INVALID_ARCHIVE', `Invalid byte range ${start}-${end}`);
    }

    const res = await this.performFetch({
      method: 'GET',
      headers: { Range: `bytes=${start.toString()}-${end.toString()}` },
      signal: options?.signal,
    });

    if (res.status === 200) {
      const expectedLen = end - start + 1n;
      const cl = res.headers.get('content-length');
      const isExactFullFile =
        start === 0n &&
        cl !== null &&
        /^\d+$/.test(cl.trim()) &&
        BigInt(cl.trim()) === expectedLen &&
        (options?.totalArchiveSize === undefined || options.totalArchiveSize === expectedLen);

      if (!isExactFullFile) {
        await res.body?.cancel().catch(() => {});
        this.recordBytes(0n);
        throw new ZipPeekError(
          'RANGE_NOT_SUPPORTED',
          `Server ignored Range header (${start}-${end}) and returned HTTP 200`,
        );
      }
      return res;
    }

    if (res.status !== 206) {
      await res.body?.cancel().catch(() => {});
      this.recordBytes(0n);
      throw new ZipPeekError(
        'HTTP_ERROR',
        `Range request (${start}-${end}) failed with HTTP ${res.status}`,
        { statusCode: res.status },
      );
    }

    return res;
  }

  async fetchRangeBytes(
    start: bigint,
    end: bigint,
    options?: { signal?: AbortSignal; totalArchiveSize?: bigint },
  ): Promise<Uint8Array> {
    const res = await this.fetchRangeStream(start, end, options);
    try {
      const data = new Uint8Array(await res.arrayBuffer());
      this.recordBytes(BigInt(data.byteLength));
      return data;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ZipPeekError('ABORTED', 'Transfer aborted', { cause: err });
      }
      throw new ZipPeekError('CORS_OR_NETWORK_ERROR', 'Failed reading range response stream', {
        cause: err,
      });
    }
  }

  addStreamBytes(bytes: bigint): void {
    this.recordBytes(bytes);
  }
}
