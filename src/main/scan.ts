/**
 * Physical folder scan for Quick View (docs/08_FILE_INDEX_HISTORY.md, P0 subset).
 * Lists Markdown files only. Symlinks/junctions are not followed. Bounded by limits.
 */
import { promises as fs, type Dirent } from 'node:fs';
import path from 'node:path';
import type { TreeNode } from '../shared/model';
import { MARKDOWN_EXTENSIONS } from './safe-fs';

/** Folders that are never descended into. Name-based exclusion is a convenience, not a security boundary. */
export const EXCLUDED_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'dist', 'build', 'out', 'release', '.next', '.nuxt', '.cache',
  '.vite', '.wrangler', 'coverage', 'test-results', '.venv', 'venv', '__pycache__', '.idea', '.vs', '.turbo',
]);

export interface ScanLimits {
  maxDepth: number;
  maxEntries: number;
  maxFiles: number;
}

export const DEFAULT_SCAN_LIMITS: ScanLimits = { maxDepth: 16, maxEntries: 20000, maxFiles: 5000 };

export interface ScanResult {
  tree: TreeNode[];
  fileCount: number;
  truncated: boolean;
}

const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });

function isExcludedFile(name: string): boolean {
  return name.startsWith('.env');
}

export async function scanMarkdownTree(realRoot: string, limits: ScanLimits = DEFAULT_SCAN_LIMITS): Promise<ScanResult> {
  let entries = 0;
  let fileCount = 0;
  let truncated = false;

  async function walk(dirAbs: string, dirRel: string, depth: number): Promise<TreeNode[]> {
    if (depth > limits.maxDepth) {
      truncated = true;
      return [];
    }
    let dirents: Dirent[];
    try {
      dirents = await fs.readdir(dirAbs, { withFileTypes: true });
    } catch {
      return [];
    }
    const dirs: TreeNode[] = [];
    const files: TreeNode[] = [];
    for (const dirent of dirents) {
      if (++entries > limits.maxEntries || fileCount >= limits.maxFiles) {
        truncated = true;
        break;
      }
      // Never follow links: a junction/symlink could point outside the root.
      if (dirent.isSymbolicLink()) continue;
      const rel = dirRel === '' ? dirent.name : `${dirRel}/${dirent.name}`;
      if (dirent.isDirectory()) {
        if (EXCLUDED_DIRS.has(dirent.name.toLowerCase())) continue;
        const children = await walk(path.join(dirAbs, dirent.name), rel, depth + 1);
        if (children.length > 0) dirs.push({ name: dirent.name, path: rel, kind: 'dir', children });
      } else if (dirent.isFile()) {
        if (isExcludedFile(dirent.name)) continue;
        if (!MARKDOWN_EXTENSIONS.includes(path.extname(dirent.name).toLowerCase())) continue;
        fileCount++;
        files.push({ name: dirent.name, path: rel, kind: 'file' });
      }
    }
    dirs.sort((a, b) => collator.compare(a.name, b.name));
    files.sort((a, b) => {
      // ANDW.md and README first, then natural order.
      const rank = (n: string) => (n === 'ANDW.md' ? 0 : /^readme\./i.test(n) ? 1 : 2);
      return rank(a.name) - rank(b.name) || collator.compare(a.name, b.name);
    });
    return [...files, ...dirs];
  }

  const tree = await walk(realRoot, '', 0);
  return { tree, fileCount, truncated };
}
