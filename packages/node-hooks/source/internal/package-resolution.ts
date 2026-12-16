// Resolves a bare specifier's subpath once a hook has found the package's
// directory, through Yarn PnP's API or a package map, as Node resolves it in
// node_modules: through the package's `exports`, or without them as
// lib/internal/modules/esm/resolve.js does for an import, in
// legacyMainResolve, and as lib/internal/modules/cjs/loader.js does for a
// `require()`.

import {
    directoryImportError,
    importNotFoundError,
    type PackageReadContext
} from './errors.ts';
import { resolveExports, type PackageExports } from './exports.ts';
import {
    findWithExtension,
    namesDirectory,
    requireExtensions,
    resolveImportFile,
    resolveRequireFile
} from './file-resolution.ts';
import { isFile } from './files.ts';
import {
    packageJsonPath,
    packageUrl,
    readPackage,
    type PackageTarget
} from './packages.ts';
import { isRequire, type Importer } from './resolve-context.ts';
import { fileUrlToPath, joinPath, pathToFileUrl, resolvePath } from './url.ts';

/** A bare specifier whose package's directory a hook has found */
export interface PackageSubpathRequest extends PackageTarget {
    /** The bare specifier, whose trailing slash names a directory */
    specifier: string;
    /** The conditions of the resolution, which have `require` for a require() */
    conditions: string[];
    importer: Importer;
}

// What an import of a package without `exports` tries on its `main`: the
// file, with an extension, and the directory's index file
const legacyMainSuffixes = [
    '',
    ...requireExtensions,
    ...requireExtensions.map(extension => `/index${extension}`)
];
const repeatedSlashPattern = /\/{2,}/g;

// The entry point of each package without `exports` that an import found, by
// the package's directory, whose package.json `readPackage` reads once. Like
// the cache hook's resolutions, it outlives a file that's removed later in
// the process, which then fails as it loads. A failure isn't remembered, so a
// file that's added later is found.
const legacyMainUrls = new Map<string, string>();

/**
 * Resolves a subpath of a package whose directory is known, to a URL, as
 * Node does. Throws Node's errors, such as `ERR_PACKAGE_PATH_NOT_EXPORTED`,
 * `ERR_INVALID_PACKAGE_CONFIG`, `ERR_MODULE_NOT_FOUND`, and
 * `MODULE_NOT_FOUND`. A target of `exports` isn't checked to exist; a file
 * without them is.
 */
export function resolvePackageSubpath(request: PackageSubpathRequest): string {
    const { directory, conditions } = request;
    const requires = isRequire(conditions);

    // Node's error for a package.json that isn't JSON names the importer of
    // an import, and not of a require()
    const pkg = readPackage(
        directory,
        requires ? undefined : readContext(request)
    );

    if (pkg?.exports != null) {
        // Node's errors name the importer of an import, and not of a require()
        return resolveThroughExports(pkg.exports, request, {
            namesImporter: !requires,
            rejectsDirectory: !requires
        });
    }

    return requires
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
    const pkg = readPackage(request.directory, readContext(request));

    if (pkg?.exports != null) {
        return resolveThroughExports(pkg.exports, request, {
            namesImporter: true,
            rejectsDirectory: !isRequire(request.conditions)
        });
    }

    return resolveLegacyImport(request, pkg?.main);
}

/** The import that reads the package.json, as Node's errors name it */
function readContext({
    specifier,
    importer
}: PackageSubpathRequest): PackageReadContext {
    return { specifier, importerPath: importer.path };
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
    const { specifier, directory, subpath, conditions, importer } = request;

    // `pkg/` names the package's directory, which `exports` can't export
    const exportsSubpath = subpath
        ? `./${subpath}`
        : specifier.endsWith('/')
          ? './'
          : '.';

    const target = resolveExports(exports, exportsSubpath, {
        conditions,
        packageJsonPath: packageJsonPath(directory),
        importer: namesImporter ? importer : undefined
    });
    const url = packageUrl(directory, target);

    if (rejectsDirectory && url.endsWith('/')) {
        throw directoryImportError(url, importer.path);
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
    const { specifier, directory, subpath, importer } = request;

    if (!subpath && !specifier.endsWith('/')) {
        return resolveLegacyMain(directory, main, importer.path);
    }

    // A subpath that starts with `/` stays in the package, and loses the
    // empty segment, which Node's realpath removes
    const relativePath = `./${subpath}`.replaceAll(repeatedSlashPattern, '/');

    return resolveImportFile(
        packageUrl(directory, relativePath),
        importer.path
    );
}

/**
 * Finds the entry point of a package without `exports` for an import, and
 * remembers it for the package's directory. Throws `ERR_MODULE_NOT_FOUND`
 * where it finds none, each time it's asked.
 */
function resolveLegacyMain(
    directory: string,
    main: string | undefined,
    importerPath: string
): string {
    // Node 24 has no Map.prototype.getOrInsertComputed
    let url = legacyMainUrls.get(directory);
    if (url == null) {
        url = findLegacyMain(directory, main, importerPath);
        legacyMainUrls.set(directory, url);
    }

    return url;
}

/**
 * Finds the entry point of a package without `exports` for an import: its
 * `main`, with the suffixes that Node tries, or its index file. As in Node, a
 * suffix is tried on the path of `main`, and the file that's found is the URL
 * of `main` with the suffix, which is another file where `main` ends with
 * `/`, or is `.`, and can be missing.
 */
function findLegacyMain(
    directory: string,
    main: string | undefined,
    importerPath: string
): string {
    const mainPath = main ? resolvePath(directory, main) : undefined;

    if (main && mainPath) {
        for (const suffix of legacyMainSuffixes) {
            const filePath = `${mainPath}${suffix}`;
            if (isFile(filePath)) {
                const url = packageUrl(directory, mainWithSuffix(main, suffix));

                // The URL names the file that was found, unless `main` ends
                // with `/` or is `.`, where the file it names is checked
                return fileUrlToPath(url) === filePath
                    ? url
                    : resolveImportFile(url, importerPath);
            }
        }
    }

    const indexPath = findWithExtension(joinPath(directory, 'index'));
    if (indexPath) {
        return pathToFileUrl(indexPath);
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
    const { specifier, directory, subpath, importer } = request;

    return resolveRequireFile({
        basePath: subpath ? resolvePath(directory, subpath) : directory,
        specifier,
        namesDirectory: namesDirectory(subpath),
        importerPath: importer.path
    });
}
