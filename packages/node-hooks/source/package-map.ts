import type { ResolveHookSync } from 'node:module';
import process from 'node:process';
import { importNotFoundError, moduleNotFoundError } from './internal/errors.ts';
import { isFile } from './internal/files.ts';
import { PackageMap } from './internal/package-map.ts';
import { resolvePackageSubpath } from './internal/package-resolution.ts';
import { isBareSpecifier, type PackageTarget } from './internal/packages.ts';
import { importerOf, type Importer } from './internal/resolve-context.ts';
import { resolveSubpathImport } from './internal/subpath-imports.ts';
import {
    appendUrlSearchAndHash,
    fileUrlToPath,
    findUp,
    isFileUrl,
    joinPath,
    pathToFileUrl,
    workingDirectory
} from './internal/url.ts';

const mapOption = '--experimental-package-map';
const mapFileName = 'node_modules/.package-map.json';

// The map's path once it's searched for, null where there is none
let packageMapPath: string | null | undefined;
// The map once it's loaded, and the error of loading it, which every
// resolution through the map throws after it
let packageMap: PackageMap | undefined;
let packageMapError: Error | undefined;

/**
 * Resolves bare specifiers through a package map, as Node's
 * `--experimental-package-map` does: an importer's package can import the
 * packages that its dependencies in the map name, and no others. Resolves a
 * subpath of the package as Node does, and subpath imports, whose targets
 * that name packages resolve through the map too. Throws Node's errors where
 * a resolution fails. Defers other specifiers to the next hook, and every
 * specifier where there is no map.
 */
export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
    const { parentURL, conditions } = context;
    const isSubpathImport = specifier[0] === '#';

    if (
        (!isSubpathImport && !isBareSpecifier(specifier)) ||
        (parentURL && !isFileUrl(parentURL)) ||
        !findPackageMap()
    ) {
        return nextResolve(specifier, context);
    }

    const importer = importerOf(parentURL);
    const url = isSubpathImport
        ? resolveSubpathImport({
              specifier,
              importer,
              conditions,
              findPackage: findImportedPackage
          })
        : resolveBareSpecifier(specifier, importer, conditions);

    if (!url) {
        return nextResolve(specifier, context);
    }

    return {
        url: appendUrlSearchAndHash(url, specifier, parentURL),
        shortCircuit: true
    };
};

/** Resolves a bare specifier in the package that the map names */
function resolveBareSpecifier(
    specifier: string,
    importer: Importer,
    conditions: string[]
): string {
    const target = getPackageMap()?.resolve(specifier, importer);
    if (!target) {
        throw moduleNotFoundError(specifier, importer.path, conditions);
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
 * Finds the package that a target of `imports` names, which the package of
 * the package.json has to declare in the map. Throws an import's error where
 * it doesn't, which a `require()` turns into its own, as Node does.
 */
function findImportedPackage(
    specifier: string,
    importer: Importer
): PackageTarget {
    const target = getPackageMap()?.resolve(specifier, importer);
    if (!target) {
        throw importNotFoundError(specifier, importer.path);
    }

    return target;
}

/**
 * Finds the map's path once, on the first bare specifier or subpath import,
 * and gives it, or null where there is none, for every specifier after it
 */
function findPackageMap(): string | null {
    if (packageMapPath === undefined) {
        packageMapPath = findPackageMapPath() ?? null;
    }

    return packageMapPath;
}

/**
 * Loads the map once, where a resolution first needs it, as Node does, and
 * gives the same map, or throws the same error, for every resolution after
 * it. Gives null where there is no map.
 */
function getPackageMap(): PackageMap | null {
    if (packageMapError) {
        throw packageMapError;
    }

    const mapPath = findPackageMap();
    if (!mapPath) {
        return null;
    }

    try {
        packageMap ??= PackageMap.load(mapPath);
    } catch (error) {
        // Loading throws the map's errors and those of fs
        packageMapError = error as Error;
        throw error;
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

    return findNearestMapFile(workingDirectory());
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
