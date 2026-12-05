import fs from 'node:fs';
import module, {
    isBuiltin,
    type LoadHookSync,
    type ModuleFormat,
    type ResolveHookSync
} from 'node:module';
import process from 'node:process';
import { moduleNotFoundError } from './internal/errors.ts';
import { resolveImports, type ImportingModule } from './internal/exports.ts';
import { isFile } from './internal/files.ts';
import { resolvePackageSubpath } from './internal/package-resolution.ts';
import {
    getFileFormat,
    isBareSpecifier,
    packageJsonPath,
    packageUrl,
    parsePackageRequest,
    readPackageScope,
    resolveBuiltin
} from './internal/packages.ts';
import {
    appendUrlSearchAndHash,
    extnameFromUrl,
    fileUrlToPath,
    isFileUrl,
    isRelativeOrAbsoluteSpecifier,
    normalizePath,
    pathToFileUrl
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
 * `imports` of the importer's package.json, and relative paths without an
 * extension as CommonJS does. Defers to the next hook a package that PnP
 * doesn't know, URLs, and what it can't resolve.
 */
export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
    if (isBuiltin(specifier)) {
        return resolveBuiltin(specifier);
    }

    const { parentURL, conditions } = context;

    const issuer = parentURL ?? pathToFileUrl(`${process.cwd()}/`);

    let resolved: string | undefined;

    if (isRelativeOrAbsoluteSpecifier(specifier)) {
        resolved = resolveWithExtension(new URL(specifier, issuer).href);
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
        importerPath: fileUrlToPath(issuer),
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

    // The target names a file, without extensions to try, for an import and
    // for a require(), as in Node
    return packageUrl(pkg.directory, resolvedImport);
}

const blessedExtensions = new Set([
    '.cjs',
    '.cts',
    '.js',
    '.json',
    '.mjs',
    '.mts',
    '.node',
    '.ts',
    '.tsx',
    '.wasm'
]);

const extensions = ['.js', '.ts', '.json'];

function resolveWithExtension(urlString: string): string | undefined {
    if (blessedExtensions.has(extnameFromUrl(urlString))) {
        return urlString;
    }

    const format = getFileFormat(urlString);
    if (format === 'module') {
        return urlString;
    }

    const filePath = fileUrlToPath(urlString);
    if (isFile(filePath)) {
        return urlString;
    }

    const endsWithSlash = filePath.at(-1) === '/';

    if (!endsWithSlash) {
        for (const extension of extensions) {
            const maybeFilePath = `${filePath}${extension}`;
            if (isFile(maybeFilePath)) {
                return pathToFileUrl(maybeFilePath);
            }
        }
    }

    for (const extension of extensions) {
        const maybeFilePath = `${filePath}/index${extension}`;
        if (isFile(maybeFilePath)) {
            return pathToFileUrl(maybeFilePath);
        }
    }
}
