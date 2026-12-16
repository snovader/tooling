import fs from 'node:fs';
import module, {
    isBuiltin,
    type LoadHookSync,
    type ModuleFormat,
    type ResolveHookSync
} from 'node:module';
import {
    namesDirectory,
    resolveImportFile,
    resolveRequireFile
} from './internal/file-resolution.ts';
import { resolvePackageSubpath } from './internal/package-resolution.ts';
import {
    getFileFormat,
    isBareSpecifier,
    parsePackageRequest,
    resolveBuiltin,
    type PackageTarget
} from './internal/packages.ts';
import {
    importerBaseUrl,
    importerDirectory,
    importerOf,
    isRequire,
    type Importer
} from './internal/resolve-context.ts';
import { resolveSubpathImport } from './internal/subpath-imports.ts';
import {
    appendUrlSearchAndHash,
    fileUrlToPath,
    isFileUrl,
    isRelativeOrAbsoluteSpecifier,
    normalizePath,
    pathRootLength,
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

    const importer = importerOf(parentURL);

    let resolved: string | undefined;

    if (isRelativeOrAbsoluteSpecifier(specifier)) {
        resolved = resolveFile(specifier, importer, conditions);
    } else if (specifier[0] === '#') {
        resolved = resolveSubpathImport({
            specifier,
            importer,
            conditions,
            findPackage: findPnpPackage
        });
    } else if (isBareSpecifier(specifier)) {
        resolved = resolveRequest(specifier, importer, conditions);
    }

    if (!resolved) {
        return nextResolve(specifier, context);
    }

    return {
        url: appendUrlSearchAndHash(resolved, specifier, parentURL),
        format: resolvedFormat(resolved, conditions),
        shortCircuit: true
    };
};

/**
 * The format of a resolved file, which Node's resolution of an import gives,
 * and its resolution of a `require()` leaves to the load, so that
 * `require.resolve()` doesn't read the file's package scope, which can fail
 */
function resolvedFormat(
    urlString: string,
    conditions: string[]
): ModuleFormat | null | undefined {
    return isRequire(conditions) ? undefined : getFileFormat(urlString);
}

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
    importer: Importer,
    conditions: string[]
): string | undefined {
    const target = findPnpPackage(specifier, importer);
    if (!target) {
        return undefined;
    }

    return resolvePackageSubpath({
        specifier,
        directory: target.directory,
        subpath: target.subpath,
        conditions,
        importer
    });
}

/**
 * Finds the package that a bare specifier names through PnP's API, or gives
 * undefined where PnP doesn't know it. PnP returns the package's root, whose
 * package.json can name another package, as under an alias such as
 * `npm:other@1`, or none at all.
 */
function findPnpPackage(
    specifier: string,
    importer: Importer
): PackageTarget | undefined {
    const { name, subpath } = parsePackageRequest(specifier);

    const directory = tryResolveToUnqualified(name, specifier, importer.path);
    if (!directory) {
        return undefined;
    }

    return { directory, subpath };
}

function tryResolveToUnqualified(
    packageName: string,
    specifier: string,
    issuerPath: string
): string | undefined {
    if (!findPnpApi) {
        return;
    }

    const pnpapi = findPnpApi(issuerPath) ?? findPnpApi(specifier);
    if (!pnpapi) {
        return;
    }

    try {
        const resolved = pnpapi.resolveToUnqualified(packageName, issuerPath);
        return normalizePath(resolved.slice(0, -1));
    } catch {}
}

/**
 * Resolves a relative or absolute path, or a file URL: for an import, the
 * file that it names, and for a `require()`, with the search of CommonJS
 */
function resolveFile(
    specifier: string,
    importer: Importer,
    conditions: string[]
): string {
    if (!isRequire(conditions)) {
        const url = new URL(specifier, importerBaseUrl(importer)).href;

        return resolveImportFile(url, importer.path);
    }

    return resolveRequireFile({
        basePath: requirePath(specifier, importer),
        specifier,
        namesDirectory: namesDirectory(specifier),
        importerPath: importer.path
    });
}

/**
 * The path that a `require()` names, which CommonJS reads as a path rather
 * than as a URL, relative to the importing file's directory
 */
function requirePath(specifier: string, importer: Importer): string {
    if (isFileUrl(specifier)) {
        return fileUrlToPath(specifier);
    }

    const directory = importerDirectory(importer);

    // An absolute path starts at the root of the importer's drive or share
    return specifier[0] === '/'
        ? resolvePath(directory.slice(0, pathRootLength(directory)), specifier)
        : resolvePath(directory, specifier);
}
