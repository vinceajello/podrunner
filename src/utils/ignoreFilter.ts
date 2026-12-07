import * as fs from 'fs';
import * as path from 'path';

export interface LocalUploadFile {
  localPath: string;
  relativePosixPath: string;
  sizeBytes: number;
}

/**
 * Matches a simple glob-like pattern (e.g. ".git", "*.pyc", "dist/*") against
 * a relative POSIX path or any of its path segments.
 */
export function matchesExcludePattern(relativePosixPath: string, patterns: string[]): boolean {
  const normalized = relativePosixPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/');
  const basename = segments[segments.length - 1] ?? '';

  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!pattern) {
      continue;
    }

    if (pattern.includes('*') || pattern.includes('?')) {
      const regex = globToRegex(pattern);
      if (regex.test(normalized) || regex.test(basename) || segments.some((s) => regex.test(s))) {
        return true;
      }
    } else {
      if (normalized === pattern || segments.includes(pattern) || normalized.startsWith(`${pattern}/`)) {
        return true;
      }
    }
  }
  return false;
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

/**
 * Recursively collects files under rootDir while skipping excluded paths.
 */
export function collectProjectFiles(rootDir: string, excludePatterns: string[]): LocalUploadFile[] {
  const results: LocalUploadFile[] = [];

  function walk(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relNative = path.relative(rootDir, fullPath);
      const relPosix = relNative.split(path.sep).join('/');

      if (matchesExcludePattern(relPosix, excludePatterns)) {
        continue;
      }

      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const stat = fs.statSync(fullPath);
        results.push({
          localPath: fullPath,
          relativePosixPath: relPosix,
          sizeBytes: stat.size,
        });
      }
    }
  }

  walk(rootDir);
  results.sort((a, b) => a.relativePosixPath.localeCompare(b.relativePosixPath));
  return results;
}
