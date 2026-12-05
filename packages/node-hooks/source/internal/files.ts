import type { Stats } from 'node:fs';
import { fs } from './fs.ts';

/**
 * Whether a path names a file or a directory, through `fs`, which Yarn PnP
 * patches. Gives undefined where it names neither, or where a parent is a
 * file, which fails with ENOTDIR.
 */
export function pathKind(path: string): 'file' | 'directory' | undefined {
    let stats: Stats | undefined;
    try {
        stats = fs.statSync(path, { throwIfNoEntry: false });
    } catch {
        return undefined;
    }

    if (stats?.isFile()) {
        return 'file';
    }

    return stats?.isDirectory() ? 'directory' : undefined;
}

/** Whether a path names a file */
export function isFile(path: string): boolean {
    return pathKind(path) === 'file';
}
