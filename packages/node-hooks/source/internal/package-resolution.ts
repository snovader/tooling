// Resolves a bare specifier's subpath once a hook has found the package's
// directory, through Yarn PnP's API or a package map, as Node resolves it in
// node_modules: through the package's `exports`, or without them as
// lib/internal/modules/esm/resolve.js does for an import, in
// legacyMainResolve, and as lib/internal/modules/cjs/loader.js does for a
// `require()`.

import { directoryImportError, importNotFoundError } from './errors.ts';
import { resolveExports, type PackageExports } from './exports.ts';
import {
    namesDirectory,
    resolveImportFile,
    resolveRequireFile
} from './file-resolution.ts';
import { isFile } from './files.ts';
import { packageJsonPath, packageUrl, readPackage } from './packages.ts';
import { joinPath, pathToFileUrl, resolvePath } from './url.ts';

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
const repeatedSlashPattern = /\/{2,}/g;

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
        // Node's errors name the importer of an import, and not of a require()
        return resolveThroughExports(pkg.exports, request, {
            namesImporter: !isRequire,
            rejectsDirectory: !isRequire
        });
    }

    return isRequire
        ? resolveRequire(request)
        : resolveLegacyImport(request, pkg?.main);
}

/**
 * Resolves a subpath of a package as an import does, whatever the conditions,
 * as Node resolves the package that a subpath import's target names, for an
 * import and for a `require()`, in packageResolve. Throws as an import does,
 * but leaves a directory that a `require()` resolves to for its caller to
 * check.
 */
export function resolvePackageAsImport(request: PackageSubpathRequest): string {
    const pkg = readPackage(request.directory);

    if (pkg?.exports != null) {
        return resolveThroughExports(pkg.exports, request, {
            namesImporter: true,
            rejectsDirectory: !request.conditions.includes('require')
        });
    }

    return resolveLegacyImport(request, pkg?.main);
}

interface ExportsResolution {
    /** Whether errors name the importer, which they do where it has a URL */
    namesImporter: boolean;
    /** Whether a target that names a directory throws */
    rejectsDirectory: boolean;
}

function resolveThroughExports(
    exports: PackageExports,
    request: PackageSubpathRequest,
    { namesImporter, rejectsDirectory }: ExportsResolution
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
        importer:
            parentURL && namesImporter
                ? { path: importerPath, url: parentURL }
                : undefined
    });
    const url = packageUrl(directory, target);

    if (rejectsDirectory && url.endsWith('/')) {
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

    // A subpath that starts with `/` stays in the package, and loses the
    // empty segment, which Node's realpath removes
    const relativePath = `./${subpath}`.replaceAll(repeatedSlashPattern, '/');

    return resolveImportFile(packageUrl(directory, relativePath), importerPath);
}

/**
 * Finds the entry point of a package without `exports` for an import: its
 * `main`, with the suffixes that Node tries, or its index file. As in Node, a
 * suffix is tried on the path of `main`, and the file that's found is the URL
 * of `main` with the suffix, which is another file where `main` ends with
 * `/`, or is `.`, and can be missing.
 */
function resolveLegacyMain(
    directory: string,
    main: string | undefined,
    importerPath: string
): string {
    const mainPath = main ? resolvePath(directory, main) : undefined;

    if (main && mainPath) {
        for (const suffix of legacyMainSuffixes) {
            if (isFile(`${mainPath}${suffix}`)) {
                const url = packageUrl(directory, mainWithSuffix(main, suffix));

                return resolveImportFile(url, importerPath);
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
 * Appends a suffix to `main`, without the empty segment of `lib//index.js`,
 * which Node's URL has, and its realpath removes
 */
function mainWithSuffix(main: string, suffix: string): string {
    return main.endsWith('/') && suffix[0] === '/'
        ? `${main}${suffix.slice(1)}`
        : `${main}${suffix}`;
}

/**
 * Resolves a `require()` of a package without `exports`: the file that the
 * subpath names, then the file with an extension, then the directory's
 * `main` or index file. The package's root is a directory.
 */
function resolveRequire(request: PackageSubpathRequest): string {
    const { specifier, directory, subpath, importerPath } = request;

    return resolveRequireFile({
        basePath: subpath ? resolvePath(directory, subpath) : directory,
        specifier,
        namesDirectory: namesDirectory(subpath),
        importerPath
    });
}
