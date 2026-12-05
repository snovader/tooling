import fs from 'node:fs';
import module, {
    isBuiltin,
    type LoadHookSync,
    type ModuleFormat,
    type ResolveHookSync
} from 'node:module';
import path from 'node:path/posix';
import process from 'node:process';
import {
    importerName,
    moduleNotFoundError,
    requireOfImportNotFoundError
} from './internal/errors.ts';
import { resolveImports, type ImportingModule } from './internal/exports.ts';
import {
    namesDirectory,
    resolveImportFile,
    resolveRequireFile
} from './internal/file-resolution.ts';
import { isFile } from './internal/files.ts';
import {
    resolvePackageAsImport,
    resolvePackageSubpath
} from './internal/package-resolution.ts';
import {
    getFileFormat,
    isBareSpecifier,
    packageJsonPath,
    packageUrl,
    parsePackageRequest,
    readPackageScope,
    resolveBuiltin,
    type PackageData
} from './internal/packages.ts';
import {
    appendUrlSearchAndHash,
    fileUrlToPath,
    isFileUrl,
    isRelativeOrAbsoluteSpecifier,
    normalizePath,
    pathRootLength,
    pathToFileUrl,
    resolvePath
} from './internal/url.ts';

interface PnpApi {
    resolveToUnqualified(request: string, issuer: string | null): string;
}

// Yarn's runtime, `.pnp.cjs`, adds findPnpApi when it's loaded
const findPnpApi = (
    module as typeof module & {
        findPnpApi?: (specifier: string) => PnpApi | null;
    }
).findPnpApi;

/**
 * Resolves packages with Yarn PnP's API, and their subpaths as Node does,
 * through the `exports` of their package.json or without them. Resolves the
 * `imports` of the importer's package.json, and paths, as Node does, through
 * `fs`, which reads Yarn's archives. Defers to the next hook a package that
 * PnP doesn't know, and URLs.
 */
export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
    if (isBuiltin(specifier)) {
        return resolveBuiltin(specifier);
    }

    const { parentURL, conditions } = context;

    // Node resolves only a file URL from a module of another scheme, such as
    // `data:`, which has no directory or package
    if (parentURL && !isFileUrl(parentURL) && !isFileUrl(specifier)) {
        return nextResolve(specifier, context);
    }

    const issuer = parentURL ?? pathToFileUrl(`${process.cwd()}/`);

    let resolved: string | undefined;

    if (isRelativeOrAbsoluteSpecifier(specifier)) {
        resolved = resolveFile(specifier, issuer, context);
    } else if (specifier[0] === '#') {
        resolved = resolvePrivateRequest(specifier, issuer, conditions);
    } else if (isBareSpecifier(specifier)) {
        resolved = resolveRequest(specifier, issuer, context);
    }

    if (!resolved) {
        return nextResolve(specifier, context);
    }

    return {
        url: appendUrlSearchAndHash(resolved, specifier, parentURL),
        format: getFileFormat(resolved),
        shortCircuit: true
    };
};

/** Reads files through fs, which Yarn PnP patches to read zip archives */
export const load: LoadHookSync = (urlString, context, nextLoad) => {
    if (!isFileUrl(urlString)) {
        return nextLoad(urlString, context);
    }

    const format = (context.format ??
        getFileFormat(urlString)) as ModuleFormat | null;
    if (!format) {
        return nextLoad(urlString, context);
    }

    const filePath = fileUrlToPath(urlString);

    return {
        format,
        // Wasm is binary and must not be decoded as UTF-8
        source:
            format === 'wasm'
                ? fs.readFileSync(filePath)
                : fs.readFileSync(filePath, 'utf8'),
        shortCircuit: true
    };
};

/**
 * Resolves a bare specifier in the package that PnP's API finds, or gives
 * undefined where PnP doesn't know the package
 */
function resolveRequest(
    specifier: string,
    issuer: string,
    { parentURL, conditions }: Parameters<ResolveHookSync>[1]
): string | undefined {
    const { name, subpath } = parsePackageRequest(specifier);

    // PnP returns the package's root, whose package.json can name another
    // package, as under an alias such as `npm:other@1`, or none at all
    const directory = tryResolveToUnqualified(name, specifier, issuer);
    if (!directory) {
        return undefined;
    }

    return resolvePackageSubpath({
        specifier,
        directory,
        subpath,
        conditions,
        importerPath: importerName(parentURL),
        parentURL
    });
}

function importingModule(issuer: string): ImportingModule {
    return { path: fileUrlToPath(issuer), url: issuer };
}

function tryResolveToUnqualified(
    packageName: string,
    specifier: string,
    issuer: string
): string | undefined {
    if (!findPnpApi) {
        return;
    }

    const issuerPath = fileUrlToPath(issuer);
    const pnpapi = findPnpApi(issuerPath) ?? findPnpApi(specifier);
    if (!pnpapi) {
        return;
    }

    try {
        const resolved = pnpapi.resolveToUnqualified(packageName, issuerPath);
        return normalizePath(resolved.slice(0, -1));
    } catch {}
}

function resolvePrivateRequest(
    specifier: string,
    issuer: string,
    conditions: string[]
): string | undefined {
    const pkg = readPackageScope(issuer);
    if (!pkg?.imports) {
        return;
    }

    const importer = importingModule(issuer);
    const resolvedImport = resolveImports(pkg.imports, specifier, {
        conditions,
        packageJsonPath: packageJsonPath(pkg.directory),
        importer
    });

    // An empty target names no package, which Node can't find
    if (!resolvedImport) {
        throw moduleNotFoundError(specifier, importer.path, conditions);
    }

    if (isBuiltin(resolvedImport)) {
        return;
    }

    const isRequire = conditions.includes('require');

    if (!isRequire) {
        return resolveImportTarget(resolvedImport, pkg, conditions);
    }

    return resolveRequireTarget(specifier, resolvedImport, pkg, conditions);
}

/**
 * Resolves the target of a subpath import: a file, without extensions to
 * try, or a package, which resolves as an import does, from the package.json,
 * for an import and for a `require()`, as in Node. Gives undefined where PnP
 * doesn't know the package.
 */
function resolveImportTarget(
    target: string,
    pkg: PackageData,
    conditions: string[]
): string | undefined {
    if (target.startsWith('./')) {
        return packageUrl(pkg.directory, target);
    }

    const { name, subpath } = parsePackageRequest(target);
    const jsonPath = packageJsonPath(pkg.directory);
    const jsonUrl = pathToFileUrl(jsonPath);

    const directory = tryResolveToUnqualified(name, target, jsonUrl);
    if (!directory) {
        return undefined;
    }

    return resolvePackageAsImport({
        specifier: target,
        directory,
        subpath,
        conditions,
        importerPath: jsonPath,
        parentURL: jsonUrl
    });
}

/**
 * Resolves the target of a subpath import for a `require()`, which checks
 * that the file is there, and throws CommonJS's error, as Node does in
 * finalizeEsmResolution
 */
function resolveRequireTarget(
    specifier: string,
    target: string,
    pkg: PackageData,
    conditions: string[]
): string | undefined {
    const jsonPath = packageJsonPath(pkg.directory);

    let url: string | undefined;
    try {
        url = resolveImportTarget(target, pkg, conditions);
    } catch (error) {
        throw requireOfImportError(error, specifier, jsonPath);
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

/**
 * Resolves a relative or absolute path, or a file URL: for an import, the
 * file that it names, and for a `require()`, with the search of CommonJS
 */
function resolveFile(
    specifier: string,
    issuer: string,
    { parentURL, conditions }: Parameters<ResolveHookSync>[1]
): string {
    const importerPath = importerName(parentURL);

    if (!conditions.includes('require')) {
        return resolveImportFile(new URL(specifier, issuer).href, importerPath);
    }

    return resolveRequireFile({
        basePath: requirePath(specifier, parentURL),
        specifier,
        namesDirectory: namesDirectory(specifier),
        importerPath
    });
}

/**
 * The path that a `require()` names, which CommonJS reads as a path rather
 * than as a URL, relative to the importing file's directory
 */
function requirePath(specifier: string, parentURL: string | undefined): string {
    if (isFileUrl(specifier)) {
        return fileUrlToPath(specifier);
    }

    const directory = parentURL
        ? path.dirname(fileUrlToPath(parentURL))
        : normalizePath(process.cwd());

    // An absolute path starts at the root of the importer's drive or share
    return specifier[0] === '/'
        ? resolvePath(directory.slice(0, pathRootLength(directory)), specifier)
        : resolvePath(directory, specifier);
}
