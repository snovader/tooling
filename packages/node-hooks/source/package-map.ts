import { createRequire, isBuiltin, type ResolveHookSync } from 'node:module';
import path from 'node:path/posix';
import process from 'node:process';
import type * as ResolvePkgMaps from 'resolve-pkg-maps';
import { isFile } from './internal/files.ts';
import {
    PackageMap,
    type Importer,
    type PackageTarget
} from './internal/package-map.ts';
import {
    readPackage,
    resolvePackageExports,
    type ResolveExports
} from './internal/packages.ts';
import {
    appendUrlSearchAndHash,
    fileUrlToPath,
    isFileUrl,
    normalizePath,
    pathRootLength,
    pathToFileUrl
} from './internal/url.ts';

type NextResolve = Parameters<ResolveHookSync>[2];
type ResolveContext = Parameters<ResolveHookSync>[1];

const mapOption = '--experimental-package-map';
const mapFileName = 'node_modules/.package-map.json';

// A scheme, such as `node:` or `data:`, or a Windows drive's letter
const urlSchemePattern = /^[A-Za-z][\w+.-]*:/;

// Node's legacy main resolution, which an import of a package without
// `exports` takes: the `main` with these suffixes, then the index files
const mainSuffixes = [
    '',
    '.js',
    '.json',
    '.node',
    '/index.js',
    '/index.json',
    '/index.node'
];
const indexFiles = ['index.js', 'index.json', 'index.node'];

/**
 * The peer dependency resolve-pkg-maps, which is loaded with the module,
 * before the hook is registered, so that the hook never resolves its own
 * dependency. Its failure waits until a package's `exports` need it.
 */
let resolveExports: ResolveExports | undefined;
let resolvePkgMapsError: unknown;
try {
    const require = createRequire(import.meta.url);
    ({ resolveExports } = require('resolve-pkg-maps') as typeof ResolvePkgMaps);
} catch (error) {
    resolvePkgMapsError = error;
}

// The map once it's found, null where there is none, and the error of
// loading it, which every bare specifier after it throws
let packageMap: PackageMap | null | undefined;
let packageMapError: Error | undefined;

/**
 * Resolves bare specifiers through a package map, as Node's
 * `--experimental-package-map` does: an importer's package can import the
 * packages that its dependencies in the map name, and no others. Defers other
 * specifiers to the next hook, and every specifier where there is no map.
 */
export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
    const { parentURL } = context;
    if (!isBareSpecifier(specifier) || (parentURL && !isFileUrl(parentURL))) {
        return nextResolve(specifier, context);
    }

    const map = getPackageMap();
    if (!map) {
        return nextResolve(specifier, context);
    }

    const importer = parentURL
        ? importerOfFile(parentURL)
        : importerOfWorkingDirectory();

    const target = map.resolve(specifier, importer);
    if (!target) {
        throw notFoundError(specifier, importer, context.conditions);
    }

    return resolveInPackage(target, specifier, context, nextResolve, importer);
};

function isBareSpecifier(specifier: string): boolean {
    const first = specifier[0];

    return (
        first !== undefined &&
        first !== '.' &&
        first !== '/' &&
        first !== '\\' &&
        first !== '#' &&
        !urlSchemePattern.test(specifier) &&
        !isBuiltin(specifier)
    );
}

function importerOfFile(parentURL: string): Importer {
    const filePath = fileUrlToPath(parentURL);

    return { path: filePath, directory: path.dirname(filePath) };
}

/** An entry point without a parent resolves from the working directory */
function importerOfWorkingDirectory(): Importer {
    const directory = normalizePath(process.cwd());

    return { path: directory, directory };
}

/**
 * Resolves a subpath of the package that the map gave, as Node does after
 * the map: through `exports`, or without them as CommonJS or ES modules do
 */
function resolveInPackage(
    target: PackageTarget,
    specifier: string,
    context: ResolveContext,
    nextResolve: NextResolve,
    importer: Importer
): ReturnType<ResolveHookSync> {
    const { directory, subpath } = target;
    const { conditions, parentURL } = context;
    const pkg = readPackage(directory);
    const isRequire = conditions.includes('require');
    // `pkg/` names the package's directory, rather than its entry point
    const namesDirectory = !subpath && specifier.endsWith('/');

    let url: string;

    if (pkg?.exports) {
        if (namesDirectory) {
            throw notExportedError(directory, importer);
        }

        url = resolvePackageExports(
            pkg.exports,
            directory,
            subpath,
            conditions,
            getResolveExports()
        );
    } else if (isRequire) {
        // Node's CommonJS resolution tries extensions, directories, and the
        // `main`, which a trailing slash keeps to the package's directory
        return nextResolve(`${directory}/${subpath}`, context);
    } else if (subpath || namesDirectory) {
        url = new URL(subpath, pathToFileUrl(`${directory}/`)).href;
    } else {
        url = resolveLegacyMain(directory, pkg?.main, importer);
    }

    if (!isRequire && url.endsWith('/')) {
        throw directoryImportError(url, importer);
    }

    return {
        url: appendUrlSearchAndHash(url, specifier, parentURL),
        shortCircuit: true
    };
}

/**
 * Finds the entry point of a package without `exports` for an import: its
 * `main`, with the suffixes that Node tries, or its index file
 */
function resolveLegacyMain(
    directory: string,
    main: string | undefined,
    importer: Importer
): string {
    const directoryUrl = pathToFileUrl(`${directory}/`);
    const candidates = main
        ? [...mainSuffixes.map(suffix => `./${main}${suffix}`), ...indexFiles]
        : indexFiles;

    for (const candidate of candidates) {
        const url = new URL(candidate, directoryUrl).href;
        if (isFile(fileUrlToPath(url))) {
            return url;
        }
    }

    throw Object.assign(
        new Error(
            `Cannot find package '${main ? `${directory}/${main}` : directory}' imported from ${importer.path}`
        ),
        { code: 'ERR_MODULE_NOT_FOUND' }
    );
}

/**
 * Node's error for a package that the importer's dependencies don't name:
 * `ERR_MODULE_NOT_FOUND` for an import, `MODULE_NOT_FOUND` for a `require()`
 */
function notFoundError(
    specifier: string,
    importer: Importer,
    conditions: readonly string[]
): Error {
    if (conditions.includes('require')) {
        return Object.assign(
            new Error(
                `Cannot find module '${specifier}'\nRequire stack:\n- ${importer.path}`
            ),
            { code: 'MODULE_NOT_FOUND', requireStack: [importer.path] }
        );
    }

    return Object.assign(
        new Error(
            `Cannot find package '${specifier}' imported from ${importer.path}`
        ),
        { code: 'ERR_MODULE_NOT_FOUND' }
    );
}

/**
 * Node's error for `pkg/` where the package has `exports`, whose keys can't
 * export the subpath `./`
 */
function notExportedError(directory: string, importer: Importer): Error {
    return Object.assign(
        new Error(
            `Package subpath './' is not defined by "exports" in ${directory}/package.json imported from ${importer.path}`
        ),
        { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' }
    );
}

/**
 * Node's error for an import of a directory. Its `url` is what
 * `import.meta.resolve()` gives, as Node's error does.
 */
function directoryImportError(url: string, importer: Importer): Error {
    return Object.assign(
        new Error(
            `Directory import '${fileUrlToPath(url)}' is not supported resolving ES modules imported from ${importer.path}`
        ),
        { code: 'ERR_UNSUPPORTED_DIR_IMPORT', url }
    );
}

function getResolveExports(): ResolveExports {
    if (!resolveExports) {
        throw new Error(
            "@snovader/node-hooks/package-map needs its peer dependency 'resolve-pkg-maps' to resolve packages' exports",
            { cause: resolvePkgMapsError }
        );
    }

    return resolveExports;
}

/**
 * Finds and loads the map once, on the first bare specifier, and gives the
 * same map, or throws the same error, for every specifier after it
 */
function getPackageMap(): PackageMap | null {
    if (packageMapError) {
        throw packageMapError;
    }

    if (packageMap === undefined) {
        try {
            const mapPath = findPackageMapPath();
            packageMap = mapPath ? PackageMap.load(mapPath) : null;
        } catch (error) {
            // Loading throws the map's errors and those of fs
            packageMapError = error as Error;
            throw error;
        }
    }

    return packageMap;
}

/**
 * The map that Node's option names, which a command's arguments override in
 * NODE_OPTIONS, or else the nearest that Yarn writes above the working
 * directory
 */
function findPackageMapPath(): string | undefined {
    const option =
        findOptionValue(process.execArgv) ??
        findOptionValue(splitNodeOptions(process.env.NODE_OPTIONS ?? ''));
    if (option) {
        // Resolves a relative path against the working directory
        return fileUrlToPath(pathToFileUrl(option));
    }

    return findNearestMapFile(normalizePath(process.cwd()));
}

/** The last value of the option, as `--option=value` or `--option value` */
function findOptionValue(args: readonly string[]): string | undefined {
    let value: string | undefined;

    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === mapOption) {
            value = args[index + 1];
            index++;
        } else if (arg.startsWith(`${mapOption}=`)) {
            value = arg.slice(mapOption.length + 1);
        }
    }

    return value;
}

/**
 * Splits NODE_OPTIONS as Node does: at spaces outside double quotes, where a
 * backslash escapes the next character
 */
function splitNodeOptions(nodeOptions: string): string[] {
    const args: string[] = [];
    let inQuotes = false;
    let startsArg = true;

    for (let index = 0; index < nodeOptions.length; index++) {
        let char = nodeOptions[index];

        if (char === '\\' && inQuotes) {
            index++;
            char = nodeOptions[index] ?? '';
        } else if (char === ' ' && !inQuotes) {
            startsArg = true;
            continue;
        } else if (char === '"') {
            inQuotes = !inQuotes;
            continue;
        }

        if (startsArg) {
            args.push(char);
            startsArg = false;
        } else {
            args[args.length - 1] += char;
        }
    }

    return args;
}

function findNearestMapFile(directory: string): string | undefined {
    const rootLength = pathRootLength(directory);
    let current = directory;

    while (true) {
        const mapPath = `${current === '/' ? '' : current}/${mapFileName}`;
        if (isFile(mapPath)) {
            return mapPath;
        }

        const parent = path.dirname(current);
        if (parent === current || parent.length < rootLength) {
            return;
        }
        current = parent;
    }
}
