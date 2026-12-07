import { describe, expect, it } from 'vitest';
import type { ZipEntry } from '../src/lib/types';
import {
  buildZipTree,
  filterTree,
  flattenVisibleTree,
  sortTree,
} from '../src/lib/zipTree';

function makeEntry(
  filename: string,
  uncompressedSize: bigint,
  compressedSize: bigint,
  isDirectory = false,
): ZipEntry {
  return {
    id: filename,
    filename,
    name: filename.replace(/\/+$/, '').split('/').pop() ?? filename,
    compressedSize,
    uncompressedSize,
    compressionMethod: 8,
    localHeaderOffset: 0n,
    isDirectory,
    isEncrypted: false,
    lastModified: new Date('2026-01-15T12:00:00Z'),
    crc32: 0,
  };
}

describe('zipTree', () => {
  it('aggregates >4GB folder sizes accurately using BigInt', () => {
    const entries: ZipEntry[] = [
      makeEntry('data/', 0n, 0n, true),
      makeEntry('data/part1.bin', 3_000_000_000n, 2_500_000_000n),
      makeEntry('data/part2.bin', 3_000_000_000n, 2_500_000_000n),
      makeEntry('data/nested/notes.md', 512n, 256n),
      makeEntry('readme.txt', 1024n, 512n),
    ];

    const tree = buildZipTree(entries);
    expect(tree.fileCount).toBe(4);
    expect(tree.totalUncompressedSize).toBe(6_000_001_536n);

    const dataFolder = tree.children.find((c) => c.name === 'data');
    expect(dataFolder).toBeDefined();
    expect(dataFolder!.fileCount).toBe(3);
    expect(dataFolder!.totalUncompressedSize).toBe(6_000_000_512n);
  });

  it('filters, sorts, and flattens expanded folder paths', () => {
    const entries: ZipEntry[] = [
      makeEntry('src/b.ts', 200n, 100n),
      makeEntry('src/a.json', 500n, 200n),
      makeEntry('assets/logo.png', 10_000n, 9_500n),
    ];

    const tree = buildZipTree(entries);
    const sorted = sortTree(tree, 'name', 'asc');

    const collapsedRows = flattenVisibleTree(sorted, new Set());
    expect(collapsedRows.map((r) => r.node.name)).toEqual(['assets', 'src']);

    const expandedRows = flattenVisibleTree(sorted, new Set(['src']));
    expect(expandedRows.map((r) => r.node.name)).toEqual(['assets', 'src', 'a.json', 'b.ts']);

    const previewFiltered = filterTree(sorted, '', true);
    expect(previewFiltered).not.toBeNull();
    const previewRows = flattenVisibleTree(previewFiltered!, new Set(), true);
    expect(previewRows.map((r) => r.node.name)).toEqual(['assets', 'logo.png', 'src', 'a.json']);
  });
});
