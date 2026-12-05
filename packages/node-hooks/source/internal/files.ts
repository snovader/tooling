import fs from 'node:fs';

/** Whether a path names a file, through `fs`, which Yarn PnP patches */
export function isFile(path: string): boolean {
    return fs.statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}
