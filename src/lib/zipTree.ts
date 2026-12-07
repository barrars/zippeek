import type { ZipEntry } from './types';

export interface TreeNode {
  id: string;
  name: string;
  path: string;
  isFolder: boolean;
  children: TreeNode[];
  entry?: ZipEntry;
  totalUncompressedSize: bigint;
  totalCompressedSize: bigint;
  fileCount: number;
}

export interface FlattenedTreeRow {
  node: TreeNode;
  depth: number;
  hasChildren: boolean;
}

export type SortField = 'name' | 'size' | 'date';
export type SortDirection = 'asc' | 'desc';

export function buildZipTree(entries: ZipEntry[]): TreeNode {
  const root: TreeNode = {
    id: '__root__',
    name: '',
    path: '',
    isFolder: true,
    children: [],
    totalUncompressedSize: 0n,
    totalCompressedSize: 0n,
    fileCount: 0,
  };

  const folderMap = new Map<string, TreeNode>([['', root]]);

  const ensureFolder = (folderPath: string): TreeNode => {
    const existing = folderMap.get(folderPath);
    if (existing) return existing;

    const parts = folderPath.split('/').filter(Boolean);
    let currentPath = '';
    let parent = root;

    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      let folder = folderMap.get(currentPath);
      if (!folder) {
        folder = {
          id: `dir:${currentPath}`,
          name: part,
          path: currentPath,
          isFolder: true,
          children: [],
          totalUncompressedSize: 0n,
          totalCompressedSize: 0n,
          fileCount: 0,
        };
        folderMap.set(currentPath, folder);
        parent.children.push(folder);
      }
      parent = folder;
    }
    return parent;
  };

  for (const entry of entries) {
    const trimmed = entry.filename.replace(/\/+$/, '');
    if (!trimmed) continue;

    if (entry.isDirectory) {
      const folder = ensureFolder(trimmed);
      if (!folder.entry) folder.entry = entry;
      continue;
    }

    const parts = trimmed.split('/').filter(Boolean);
    const fileName = parts.pop() ?? trimmed;
    const parentPath = parts.join('/');
    const parent = ensureFolder(parentPath);

    const fileNode: TreeNode = {
      id: entry.id,
      name: fileName,
      path: trimmed,
      isFolder: false,
      children: [],
      entry,
      totalUncompressedSize: entry.uncompressedSize,
      totalCompressedSize: entry.compressedSize,
      fileCount: 1,
    };

    parent.children.push(fileNode);
  }

  aggregateTreeStats(root);
  return root;
}

function aggregateTreeStats(node: TreeNode): void {
  if (!node.isFolder) return;

  let totalUncomp = 0n;
  let totalComp = 0n;
  let files = 0;

  for (const child of node.children) {
    if (child.isFolder) {
      aggregateTreeStats(child);
      totalUncomp += child.totalUncompressedSize;
      totalComp += child.totalCompressedSize;
      files += child.fileCount;
    } else {
      totalUncomp += child.totalUncompressedSize;
      totalComp += child.totalCompressedSize;
      files += 1;
    }
  }

  node.totalUncompressedSize = totalUncomp;
  node.totalCompressedSize = totalComp;
  node.fileCount = files;
}

export function sortTree(node: TreeNode, field: SortField, dir: SortDirection): TreeNode {
  if (!node.isFolder) return node;

  const sortedChildren = node.children
    .map((child) => (child.isFolder ? sortTree(child, field, dir) : child))
    .sort((a, b) => {
      // Keep folders before files
      if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;

      let cmp = 0;
      if (field === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      } else if (field === 'size') {
        if (a.totalUncompressedSize < b.totalUncompressedSize) cmp = -1;
        else if (a.totalUncompressedSize > b.totalUncompressedSize) cmp = 1;
      } else if (field === 'date') {
        const ta = a.entry?.lastModified?.getTime() ?? 0;
        const tb = b.entry?.lastModified?.getTime() ?? 0;
        cmp = ta - tb;
      }

      if (cmp === 0) {
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      return dir === 'asc' ? cmp : -cmp;
    });

  return {
    ...node,
    children: sortedChildren,
  };
}

export function filterTree(node: TreeNode, query: string, previewableOnly: boolean): TreeNode | null {
  const q = query.trim().toLowerCase();

  if (!node.isFolder) {
    const matchesQuery = !q || node.path.toLowerCase().includes(q);
    const matchesPreview = !previewableOnly || isPreviewableFilename(node.name);
    return matchesQuery && matchesPreview ? node : null;
  }

  const filteredChildren: TreeNode[] = [];
  for (const child of node.children) {
    const filtered = filterTree(child, query, previewableOnly);
    if (filtered) filteredChildren.push(filtered);
  }

  if (node.id === '__root__') {
    const nextRoot: TreeNode = { ...node, children: filteredChildren };
    aggregateTreeStats(nextRoot);
    return nextRoot;
  }

  const folderMatchesQuery = !previewableOnly && q.length > 0 && node.path.toLowerCase().includes(q);
  if (filteredChildren.length === 0 && !folderMatchesQuery) {
    return null;
  }

  const nextFolder: TreeNode = {
    ...node,
    children: folderMatchesQuery && filteredChildren.length === 0 ? node.children : filteredChildren,
  };
  aggregateTreeStats(nextFolder);
  return nextFolder;
}

export function flattenVisibleTree(
  root: TreeNode,
  expandedPaths: Set<string>,
  forceExpandAll = false,
): FlattenedTreeRow[] {
  const rows: FlattenedTreeRow[] = [];

  const visit = (node: TreeNode, depth: number) => {
    for (const child of node.children) {
      const hasChildren = child.isFolder && child.children.length > 0;
      rows.push({ node: child, depth, hasChildren });
      if (hasChildren && (forceExpandAll || expandedPaths.has(child.path))) {
        visit(child, depth + 1);
      }
    }
  };

  visit(root, 0);
  return rows;
}

export function collectAllFolderPaths(root: TreeNode): string[] {
  const paths: string[] = [];
  const visit = (node: TreeNode) => {
    for (const child of node.children) {
      if (child.isFolder) {
        paths.push(child.path);
        visit(child);
      }
    }
  };
  visit(root);
  return paths;
}

const PREVIEW_TEXT_EXTS = new Set(['txt', 'json', 'md', 'csv', 'log', 'xml', 'yml', 'yaml', 'tsv']);
const PREVIEW_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg']);

export function getFileExtension(filename: string): string {
  const base = filename.split('/').pop() ?? filename;
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function getPreviewKind(filename: string): 'text' | 'image' | null {
  const ext = getFileExtension(filename);
  if (PREVIEW_TEXT_EXTS.has(ext)) return 'text';
  if (PREVIEW_IMAGE_EXTS.has(ext)) return 'image';
  return null;
}

export function isPreviewableFilename(filename: string): boolean {
  return getPreviewKind(filename) !== null;
}
