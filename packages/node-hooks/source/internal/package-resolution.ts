// Resolves a bare specifier's subpath once a hook has found the package's
// directory, through Yarn PnP's API or a package map, as Node resolves it in
// node_modules: through the package's `exports`, or without them as
// lib/internal/modules/esm/resolve.js does for an import, in legacyMainResolve
// and finalizeResolution, and as lib/internal/modules/cjs/loader.js does for a
// `require()`, in Module._findPath and tryPackage.

import {
    directoryImportError,
    importNotFoundError,
    invalidMainError,
    requireNotFoundError
} from './errors.ts';
import { resolveExports, type PackageExports } from './exports.ts';
import { isFile, pathKind } from './files.ts';
import { packageJsonPath, packageUrl, readPackage } from './packages.ts';
import {
    fileUrlToPath,
    joinPath,
    pathToFileUrl,
    resolvePath,
    trimTrailingSlash
} from './url.ts';

/** A bare specifier whose package's directory a hook has found */
export interface PackageSubpathRequest {
    /** The bare specifier, whose trailing slash names a directory */
    specifier: string;
    /** The package's directory, a path with forward slashes */
    directory: string;
    /** The specifier's subpath, `''` for the package's root, without `./` */
    subpath: string;
    /** The conditions of the resolution, which have `require` for a require() */
    conditions: string[];
    /**
     * The path that errors name: the importing file's, or for an entry point
     * the working directory's
     */
    importerPath: string;
    /** The importing module's URL, which an entry point doesn't have */
    parentURL: string | undefined;
}

// The extensions that require() tries, the keys of Module._extensions
const requireExtensions = ['.js', '.json', '.node'];

// What an import of a package without `exports` tries after its `main`
const legacyMainSuffixes = [
    '',
    '.js',
    '.json',
    '.node',
    '/index.js',
    '/index.json',
    '/index.node'
];
const indexFiles = ['index.js', 'index.json', 'index.node'];

// A request that names a directory, which require() doesn't try as a file:
// the package's root, or one that ends with `/`, `/.`, or `/..`
const directoryRequestPattern = /(?:^|\/)\.{0,2}$/;

/**
 * Resolves a subpath of a package whose directory is known, to a URL, as
 * Node does. Throws Node's errors, such as `ERR_PACKAGE_PATH_NOT_EXPORTED`,
 * `ERR_MODULE_NOT_FOUND`, and `MODULE_NOT_FOUND`. A target of `exports` isn't
 * checked to exist; a file without them is.
 */
export function resolvePackageSubpath(request: PackageSubpathRequest): string {
    const { directory, conditions } = request;
    const pkg = readPackage(directory);
    const isRequire = conditions.includes('require');

    if (pkg?.exports != null) {
        return resolveThroughExports(pkg.exports, request, isRequire);
    }

    return isRequire
        ? resolveRequire(request)
        : resolveLegacyImport(request, pkg?.main);
}

function resolveThroughExports(
    exports: PackageExports,
    request: PackageSubpathRequest,
    isRequire: boolean
): string {
    const { specifier, directory, subpath, conditions, importerPath } = request;
    const { parentURL } = request;

    // `pkg/` names the package's directory, which `exports` can't export
    const exportsSubpath = subpath
        ? `./${subpath}`
        : specifier.endsWith('/')
          ? './'
          : '.';

    const target = resolveExports(exports, exportsSubpath, {
        conditions,
        packageJsonPath: packageJsonPath(directory),
        // Node's errors name the importer of an import, and not of a require()
        importer:
            parentURL && !isRequire
                ? { path: importerPath, url: parentURL }
                : undefined
    });
    const url = packageUrl(directory, target);

    if (!isRequire && url.endsWith('/')) {
        throw directoryImportError(url, importerPath);
    }

    return url;
}

/**
 * Resolves an import of a package without `exports`: its `main` or index
 * file, or a subpath as the file that it names, without trying extensions
 */
function resolveLegacyImport(
    request: PackageSubpathRequest,
    main: string | undefined
): string {
    const { specifier, directory, subpath, importerPath } = request;

    if (!subpath && !specifier.endsWith('/')) {
        return resolveLegacyMain(directory, main, importerPath);
    }

    const url = packageUrl(directory, subpath);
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
 * Finds the entry point of a package without `exports` for an import: its
 * `main`, with the suffixes that Node tries, or its index file
 */
function resolveLegacyMain(
    directory: string,
    main: string | undefined,
    importerPath: string
): string {
    const mainPath = main ? resolvePath(directory, main) : undefined;

    if (mainPath) {
        for (const suffix of legacyMainSuffixes) {
            if (isFile(`${mainPath}${suffix}`)) {
                return pathToFileUrl(`${mainPath}${suffix}`);
            }
        }
    }

    for (const indexFile of indexFiles) {
        const indexPath = joinPath(directory, indexFile);
        if (isFile(indexPath)) {
            return pathToFileUrl(indexPath);
        }
    }

    throw importNotFoundError(
        mainPath ?? joinPath(directory, 'index.js'),
        importerPath
    );
}

/**
 * Resolves a `require()` of a package without `exports`: the file that the
 * subpath names, then the file with an extension, then the directory's
 * `main` or index file
 */
function resolveRequire(request: PackageSubpathRequest): string {
    const { specifier, directory, subpath, importerPath } = request;
    const basePath = subpath ? resolvePath(directory, subpath) : directory;
    const kind = pathKind(basePath);

    let filePath: string | undefined;

    if (!directoryRequestPattern.test(subpath)) {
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

function findWithExtension(basePath: string): string | undefined {
    for (const extension of requireExtensions) {
        if (isFile(`${basePath}${extension}`)) {
            return `${basePath}${extension}`;
        }
    }

    return undefined;
}
