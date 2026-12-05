// Resolves a subpath import, a specifier that starts with `#`, through the
// `imports` of the importer's package.json, as Node does: for an import in
// packageImportsResolve, in lib/internal/modules/esm/resolve.js, and for a
// `require()` with finalizeEsmResolution, in lib/internal/modules/cjs/loader.js.
// A hook finds the package that a target names, through Yarn PnP's API or a
// package map.

import { isBuiltin } from 'node:module';
import { moduleNotFoundError, requireOfImportNotFoundError } from './errors.ts';
import { resolveImports } from './exports.ts';
import { isFile } from './files.ts';
import { resolvePackageAsImport } from './package-resolution.ts';
import {
    packageJsonPath,
    packageUrl,
    readPackageScope,
    type PackageTarget
} from './packages.ts';
import {
    importerBaseUrl,
    isRequire,
    packageJsonImporter,
    type Importer
} from './resolve-context.ts';
import { fileUrlToPath } from './url.ts';

/**
 * Finds the package that a bare specifier names for an importer. Gives
 * undefined to leave the subpath import to the next hook, and throws Node's
 * error where the importer can't import the package.
 */
export type PackageFinder = (
    specifier: string,
    importer: Importer
) => PackageTarget | undefined;

export interface SubpathImportRequest {
    /** The specifier, which starts with `#` */
    specifier: string;
    importer: Importer;
    /** The conditions of the resolution, which have `require` for a require() */
    conditions: string[];
    /** Finds the package that a target names, which the package.json imports */
    findPackage: PackageFinder;
}

/**
 * Resolves a subpath import to a URL: a file of the importer's package, or a
 * package, which resolves as an import does, for a `require()` too. A
 * `require()` checks that the file is there. Gives undefined, for the next
 * hook, where the importer's package has no `imports`, where the target is a
 * built-in module, and where `findPackage` gives undefined. Throws Node's
 * errors otherwise.
 */
export function resolveSubpathImport(
    request: SubpathImportRequest
): string | undefined {
    const { specifier, importer, conditions } = request;

    // An entry point resolves from the working directory, which errors name
    const url = importerBaseUrl(importer);
    const pkg = readPackageScope(url);
    if (!pkg?.imports) {
        return undefined;
    }

    const target = resolveImports(pkg.imports, specifier, {
        conditions,
        packageJsonPath: packageJsonPath(pkg.directory),
        importer: { path: importer.path, url }
    });

    // An empty target names no package, which Node can't find
    if (!target) {
        throw moduleNotFoundError(specifier, importer.path, conditions);
    }

    if (isBuiltin(target)) {
        return undefined;
    }

    return isRequire(conditions)
        ? resolveRequireTarget(target, pkg.directory, request)
        : resolveImportTarget(target, pkg.directory, request);
}

/**
 * Resolves the target of a subpath import in the package's directory: a
 * file, without extensions to try, or a package that the package.json
 * imports, which resolves as an import does, whatever the conditions
 */
function resolveImportTarget(
    target: string,
    directory: string,
    { conditions, findPackage }: SubpathImportRequest
): string | undefined {
    if (target.startsWith('./')) {
        return packageUrl(directory, target);
    }

    const importer = packageJsonImporter(packageJsonPath(directory));
    const found = findPackage(target, importer);
    if (!found) {
        return undefined;
    }

    return resolvePackageAsImport({
        specifier: target,
        directory: found.directory,
        subpath: found.subpath,
        conditions,
        importer
    });
}

/**
 * Resolves the target of a subpath import for a `require()`, which checks
 * that the file is there, and throws CommonJS's error, as Node does in
 * finalizeEsmResolution
 */
function resolveRequireTarget(
    target: string,
    directory: string,
    request: SubpathImportRequest
): string | undefined {
    const jsonPath = packageJsonPath(directory);

    let url: string | undefined;
    try {
        url = resolveImportTarget(target, directory, request);
    } catch (error) {
        throw requireOfImportError(error, request.specifier, jsonPath);
    }

    if (url && !isFile(fileUrlToPath(url))) {
        throw requireOfImportNotFoundError(fileUrlToPath(url), jsonPath);
    }

    return url;
}

/**
 * The error of a `require()` whose target fails to resolve as an import: a
 * file that isn't there, which an import's error gives the URL of, or else
 * the request, where the package isn't found
 */
function requireOfImportError(
    error: unknown,
    specifier: string,
    jsonPath: string
): unknown {
    const { code, url } = error as { code?: unknown; url?: unknown };

    if (
        code !== 'ERR_MODULE_NOT_FOUND' &&
        code !== 'ERR_UNSUPPORTED_DIR_IMPORT'
    ) {
        return error;
    }

    return typeof url === 'string'
        ? requireOfImportNotFoundError(fileUrlToPath(url), jsonPath)
        : requireOfImportNotFoundError(specifier);
}
