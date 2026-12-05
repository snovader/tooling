import fs from 'node:fs';
import type { ModuleFormat, ResolveFnOutput } from 'node:module';
import path from 'node:path/posix';
import {
    resolveExports,
    type ImportingModule,
    type PackageExports,
    type PackageImports
} from './exports.ts';
import {
    extnameFromUrl,
    fileUrlToPath,
    pathRootLength,
    pathToFileUrl
} from './url.ts';

export interface PackageData {
    directory: string;
    exports?: PackageExports;
    imports?: PackageImports;
    main?: string;
    module?: string;
    type?: ModuleFormat;
}

/** A bare specifier's package name, and its subpath without the leading `./` */
export interface PackageRequest {
    name: string;
    /** `''` for the package's root */
    subpath: string;
}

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
 * A bare specifier's subpath as `exports` take it: `.` for the package, `./`
 * for `pkg/`, which names its directory, or `./name`
 */
export function exportsSubpath(specifier: string, subpath: string): string {
    if (subpath) {
        return `./${subpath}`;
    }

    return specifier.endsWith('/') ? './' : '.';
}

/**
 * Resolves a subpath of a package, from `exportsSubpath`, through its
 * `exports`, to a URL in the package's directory. Throws Node's errors, such
 * as `ERR_PACKAGE_PATH_NOT_EXPORTED`, which name the importer where it's
 * given.
 */
export function resolvePackageExports(
    exports: PackageExports,
    directory: string,
    subpath: string,
    conditions: readonly string[],
    importer: ImportingModule | undefined
): string {
    const target = resolveExports(exports, subpath, {
        conditions,
        packageJsonPath: packageJsonPath(directory),
        importer
    });

    return new URL(target, pathToFileUrl(`${directory}/`)).href;
}

/** The path of a directory's package.json, a path with forward slashes */
export function packageJsonPath(directory: string): string {
    // path.join would turn the // of a UNC share into /
    return `${directory === '/' ? '' : directory}/package.json`;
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
        const content = fs.readFileSync(packageJsonPath(directory), 'utf8');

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

/**
 * Node's error for a package that it can't find: `ERR_MODULE_NOT_FOUND` for
 * an import, `MODULE_NOT_FOUND` for a `require()`
 */
export function moduleNotFoundError(
    specifier: string,
    importerPath: string,
    conditions: readonly string[]
): Error {
    if (conditions.includes('require')) {
        return Object.assign(
            new Error(
                `Cannot find module '${specifier}'\nRequire stack:\n- ${importerPath}`
            ),
            { code: 'MODULE_NOT_FOUND', requireStack: [importerPath] }
        );
    }

    return Object.assign(
        new Error(
            `Cannot find package '${specifier}' imported from ${importerPath}`
        ),
        { code: 'ERR_MODULE_NOT_FOUND' }
    );
}

export function resolveBuiltin(specifier: string): ResolveFnOutput {
    return {
        url: specifier.startsWith('node:') ? specifier : `node:${specifier}`,
        format: 'builtin',
        shortCircuit: true
    };
}
