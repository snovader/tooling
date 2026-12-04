import fs from 'node:fs';
import type { ModuleFormat, ResolveFnOutput } from 'node:module';
import path from 'node:path/posix';
import type { PathConditionsMap, resolveExports } from 'resolve-pkg-maps';
import {
    extnameFromUrl,
    fileUrlToPath,
    pathRootLength,
    pathToFileUrl
} from './url.ts';

export interface PackageData {
    directory: string;
    exports?: PathConditionsMap;
    imports?: PathConditionsMap;
    main?: string;
    module?: string;
    type?: ModuleFormat;
}

/** A bare specifier's package name, and its subpath without the leading `./` */
export interface PackageRequest {
    name: string;
    /** `''` for the package's root, as resolve-pkg-maps takes it */
    subpath: string;
}

export type ResolveExports = typeof resolveExports;

const packageCache = new Map<string, PackageData | false>();

/**
 * Splits a bare specifier into its package's name, which has a scope's
 * segment too, and the rest
 */
export function parsePackageRequest(specifier: string): PackageRequest {
    let slashIndex = specifier.indexOf('/');
    if (specifier[0] === '@' && slashIndex !== -1) {
        slashIndex = specifier.indexOf('/', slashIndex + 1);
    }

    if (slashIndex === -1) {
        return { name: specifier, subpath: '' };
    }

    return {
        name: specifier.slice(0, slashIndex),
        subpath: specifier.slice(slashIndex + 1)
    };
}

/**
 * Resolves a subpath of a package through its `exports`, with the first target
 * that the conditions select, to a URL in the package's directory. Throws
 * resolve-pkg-maps' errors, such as `ERR_PACKAGE_PATH_NOT_EXPORTED`.
 */
export function resolvePackageExports(
    exports: PathConditionsMap,
    directory: string,
    subpath: string,
    conditions: string[],
    resolve: ResolveExports
): string {
    const [target] = resolve(exports, subpath, conditions);

    return new URL(target, pathToFileUrl(`${directory}/`)).href;
}

/**
 * Finds the nearest package.json above a file without leaving the file's
 * `node_modules` directory.
 */
export function readPackageScope(urlString: string): PackageData | undefined {
    let currentPath = fileUrlToPath(urlString);
    // Past a Windows drive's root, path.dirname gives the relative "."
    const rootLength = pathRootLength(currentPath);

    while (true) {
        const dirname = path.dirname(currentPath);
        if (
            dirname === currentPath ||
            dirname.length < rootLength ||
            dirname.endsWith('/node_modules')
        ) {
            return;
        }

        const packageData = readPackage(dirname);
        if (packageData) {
            return packageData;
        }

        currentPath = dirname;
    }
}

/** Reads the package.json in a directory, a path with forward slashes */
export function readPackage(directory: string): PackageData | undefined {
    // Node 24 has no Map.prototype.getOrInsertComputed
    let packageData = packageCache.get(directory);
    if (packageData == null) {
        packageData = readPackageFile(directory);
        packageCache.set(directory, packageData);
    }

    return packageData === false ? undefined : packageData;
}

/** Reads a directory's package.json, or gives false where it has none */
function readPackageFile(directory: string): PackageData | false {
    try {
        // path.join would turn the // of a UNC share into /
        const content = fs.readFileSync(
            `${directory === '/' ? '' : directory}/package.json`,
            'utf8'
        );

        const { type, main, module, exports, imports } = JSON.parse(
            content
        ) as PackageData;

        return { directory, type, main, module, exports, imports };
    } catch {
        return false;
    }
}

/**
 * Determines a file's format from its extension and package type. TypeScript
 * files load as ES modules unless their package's type is `commonjs`, where
 * Node would detect the syntax of a file in a package without a type.
 */
export function getFileFormat(urlString: string): ModuleFormat | null {
    const ext = extnameFromUrl(urlString);

    switch (ext) {
        case '.mjs':
            return 'module';

        case '.cjs':
            return 'commonjs';

        case '.mts':
            return 'module-typescript';

        case '.cts':
            return 'commonjs-typescript';

        case '.ts':
        case '.tsx':
            return readPackageScope(urlString)?.type === 'commonjs'
                ? 'commonjs-typescript'
                : 'module-typescript';

        case '.json':
            return 'json';

        case '.node':
            return 'addon';

        case '.wasm':
            return 'wasm';

        default:
            return readPackageScope(urlString)?.type ?? 'commonjs';
    }
}

export function resolveBuiltin(specifier: string): ResolveFnOutput {
    return {
        url: specifier.startsWith('node:') ? specifier : `node:${specifier}`,
        format: 'builtin',
        shortCircuit: true
    };
}
