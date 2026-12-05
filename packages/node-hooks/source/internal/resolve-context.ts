// What a resolve hook's context tells a resolution: the module that imports
// the specifier, and whether a `require()` resolves it.

import path from 'node:path/posix';
import {
    fileUrlToPath,
    isFileUrl,
    joinPath,
    pathToFileUrl,
    trimTrailingSlash,
    workingDirectory
} from './url.ts';

/** The module that imports a specifier, as resolutions and errors take it */
export interface Importer {
    /**
     * The path that Node's errors name: the importing file's, the URL of a
     * module that isn't a file, such as a `data:` URL, or for an entry point
     * the working directory's, with a trailing slash
     */
    path: string;
    /**
     * The importing module's URL. An entry point has none, and Node's errors
     * of `exports` then name no importer.
     */
    url: string | undefined;
}

/** The importer of a resolution, from its context's `parentURL` */
export function importerOf(parentURL: string | undefined): Importer {
    if (!parentURL) {
        return { path: joinPath(workingDirectory(), ''), url: undefined };
    }

    return {
        path: isFileUrl(parentURL) ? fileUrlToPath(parentURL) : parentURL,
        url: parentURL
    };
}

/**
 * The importer that a package.json is, which imports the package that a
 * target of its `imports` names
 */
export function packageJsonImporter(packageJsonPath: string): Importer {
    return { path: packageJsonPath, url: pathToFileUrl(packageJsonPath) };
}

/**
 * The URL that an importer's relative specifiers and package scope resolve
 * from: its own, or for an entry point the working directory's
 */
export function importerBaseUrl(importer: Importer): string {
    return importer.url ?? pathToFileUrl(importer.path);
}

/**
 * The directory that an importer resolves from: a file's, or a directory
 * itself, as the working directory is for an entry point, and for what
 * `--import` names
 */
export function importerDirectory({ path: importerPath }: Importer): string {
    return importerPath[importerPath.length - 1] === '/'
        ? trimTrailingSlash(importerPath)
        : path.dirname(importerPath);
}

/** Whether a resolution is for a `require()`, whose conditions have it */
export function isRequire(conditions: string[]): boolean {
    return conditions.includes('require');
}
