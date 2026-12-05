// Resolves a path to a file as Node does: for an import, the file that the
// URL names, as lib/internal/modules/esm/resolve.js checks it in
// finalizeResolution, and for a `require()`, the search of
// lib/internal/modules/cjs/loader.js, in Module._findPath and tryPackage.

import {
    directoryImportError,
    importNotFoundError,
    invalidMainError,
    requireNotFoundError
} from './errors.ts';
import { isFile, pathKind } from './files.ts';
import { packageJsonPath, readPackage } from './packages.ts';
import {
    fileUrlToPath,
    joinPath,
    pathToFileUrl,
    resolvePath,
    trimTrailingSlash
} from './url.ts';

/** What a `require()` of a path names, and what its errors name */
export interface RequireFileRequest {
    /** The path that the request names, without `.` and `..` segments */
    basePath: string;
    /** The specifier, which errors name */
    specifier: string;
    /** Whether the request names a directory, which isn't tried as a file */
    namesDirectory: boolean;
    /** The path of the importing file, which errors name */
    importerPath: string;
}

/**
 * The extensions that `require()` tries, in its order, the keys of
 * Module._extensions. An import of a package without `exports` tries them too.
 */
export const requireExtensions: readonly string[] = ['.js', '.json', '.node'];

// A request that ends with `/`, `/.`, or `/..`, or is `.` or `..`
const directoryRequestPattern = /(?:^|\/)\.{0,2}$/;

/**
 * Whether a `require()` request names a directory, as Node reads it: an
 * empty subpath, or one that ends with `/`, `/.`, or `/..`
 */
export function namesDirectory(request: string): boolean {
    return directoryRequestPattern.test(request);
}

/**
 * Checks that the URL of an import names a file, without trying extensions.
 * Throws `ERR_UNSUPPORTED_DIR_IMPORT` for a directory and
 * `ERR_MODULE_NOT_FOUND` otherwise, whose `url` `import.meta.resolve()` gives.
 */
export function resolveImportFile(url: string, importerPath: string): string {
    const filePath = fileUrlToPath(url);

    switch (pathKind(trimTrailingSlash(filePath))) {
        case 'file':
            return url;

        case 'directory':
            throw directoryImportError(url, importerPath);

        default:
            throw importNotFoundError(filePath, importerPath, url);
    }
}

/**
 * Resolves a `require()` of a path to a file's URL: the file, then the file
 * with an extension, then the directory's `main` or index file. Throws
 * `MODULE_NOT_FOUND`.
 */
export function resolveRequireFile(request: RequireFileRequest): string {
    const { basePath, specifier, importerPath } = request;
    const kind = pathKind(basePath);

    let filePath: string | undefined;

    if (!request.namesDirectory) {
        filePath = kind === 'file' ? basePath : findWithExtension(basePath);
    }

    if (!filePath && kind === 'directory') {
        filePath = resolveDirectory(basePath, specifier);
    }

    if (!filePath) {
        throw requireNotFoundError(specifier, importerPath);
    }

    return pathToFileUrl(filePath);
}

/**
 * Finds the file of a directory that `require()` names: the `main` of its
 * package.json, with an extension or an index file, or else its own index
 * file. Throws where the `main` and the index file are both missing.
 */
function resolveDirectory(
    directory: string,
    specifier: string
): string | undefined {
    const main = readPackage(directory)?.main;
    if (!main) {
        return findWithExtension(joinPath(directory, 'index'));
    }

    const mainPath = resolvePath(directory, main);
    const filePath =
        (isFile(mainPath) ? mainPath : undefined) ??
        findWithExtension(mainPath) ??
        findWithExtension(joinPath(mainPath, 'index')) ??
        findWithExtension(joinPath(directory, 'index'));

    if (!filePath) {
        throw invalidMainError(mainPath, packageJsonPath(directory), specifier);
    }

    return filePath;
}

/** The first file that a path names with one of `requireExtensions` */
export function findWithExtension(basePath: string): string | undefined {
    for (const extension of requireExtensions) {
        if (isFile(`${basePath}${extension}`)) {
            return `${basePath}${extension}`;
        }
    }

    return undefined;
}
