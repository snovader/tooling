import type { ResolveHookSync } from 'node:module';
import path from 'node:path/posix';
import process from 'node:process';
import { importerName, moduleNotFoundError } from './internal/errors.ts';
import { isFile } from './internal/files.ts';
import { PackageMap, type Importer } from './internal/package-map.ts';
import { resolvePackageSubpath } from './internal/package-resolution.ts';
import { isBareSpecifier } from './internal/packages.ts';
import {
    appendUrlSearchAndHash,
    fileUrlToPath,
    findUp,
    isFileUrl,
    joinPath,
    normalizePath,
    pathToFileUrl
} from './internal/url.ts';

const mapOption = '--experimental-package-map';
const mapFileName = 'node_modules/.package-map.json';

// The map once it's found, null where there is none, and the error of
// loading it, which every bare specifier after it throws
let packageMap: PackageMap | null | undefined;
let packageMapError: Error | undefined;

/**
 * Resolves bare specifiers through a package map, as Node's
 * `--experimental-package-map` does: an importer's package can import the
 * packages that its dependencies in the map name, and no others. Resolves a
 * subpath of the package as Node does, and throws Node's errors where it
 * fails. Defers other specifiers to the next hook, and every specifier where
 * there is no map.
 */
export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
    const { parentURL, conditions } = context;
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
        throw moduleNotFoundError(specifier, importer.path, conditions);
    }

    const url = resolvePackageSubpath({
        specifier,
        directory: target.directory,
        subpath: target.subpath,
        conditions,
        importerPath: importer.path,
        parentURL
    });

    return {
        url: appendUrlSearchAndHash(url, specifier, parentURL),
        shortCircuit: true
    };
};

function importerOfFile(parentURL: string): Importer {
    const filePath = fileUrlToPath(parentURL);

    return { path: filePath, directory: path.dirname(filePath) };
}

/**
 * An entry point without a parent resolves from the working directory, which
 * errors name with a trailing slash, as Node's do
 */
function importerOfWorkingDirectory(): Importer {
    return {
        path: importerName(undefined),
        directory: normalizePath(process.cwd())
    };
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
function findOptionValue(args: string[]): string | undefined {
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
    return findUp(directory, current => {
        const mapPath = joinPath(current, mapFileName);

        return isFile(mapPath) ? mapPath : undefined;
    });
}
