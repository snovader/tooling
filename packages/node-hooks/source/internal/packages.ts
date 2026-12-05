import {
    isBuiltin,
    type ModuleFormat,
    type ResolveFnOutput
} from 'node:module';
import type { PackageExports, PackageImports } from './exports.ts';
import { fs } from './fs.ts';
import {
    directoryOf,
    extnameFromUrl,
    fileUrlToPath,
    findUp,
    joinPath,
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

/** The package that a bare specifier names, found by a hook, and its subpath */
export interface PackageTarget {
    /** The package's directory, a path with forward slashes */
    directory: string;
    /** `''` for the package's root, without the leading `./` */
    subpath: string;
}

const packageCache = new Map<string, PackageData | false>();

// A scheme, such as `node:` or `data:`, or a Windows drive's letter
const urlSchemePattern = /^[A-Za-z][\w+.-]*:/;

// A relative path that a URL keeps as it is after an optional `./`: segments
// of characters that a URL doesn't encode, none of them empty, `.`, or `..`,
// which a URL resolves, and the last of them empty for a directory
const plainRelativePathPattern =
    /^(?:\.\/)?(?:(?!\.{1,2}\/)[\w.-]+\/)*(?!\.{1,2}$)[\w.-]*$/;

/**
 * Whether a specifier names a package: not a path, a URL, a subpath import,
 * or a built-in module
 */
export function isBareSpecifier(specifier: string): boolean {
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
 * The URL of a path relative to a package's directory, which has no `.` or
 * `..` segments, as a URL's path has none
 */
export function packageUrl(directory: string, relativePath: string): string {
    const directoryUrl = pathToFileUrl(`${directory}/`);

    // The hooks resolve every package's file here, so a plain path is
    // appended rather than parsed as a URL
    if (plainRelativePathPattern.test(relativePath)) {
        const start = relativePath.startsWith('./') ? 2 : 0;

        return `${directoryUrl}${relativePath.slice(start)}`;
    }

    return new URL(relativePath, directoryUrl).href;
}

/** The path of a directory's package.json, a path with forward slashes */
export function packageJsonPath(directory: string): string {
    return joinPath(directory, 'package.json');
}

/**
 * Finds the nearest package.json above a file, or in a directory whose URL
 * ends with `/` and above it, as Node finds `./package.json` relative to the
 * URL, without leaving the `node_modules` directory
 */
export function readPackageScope(urlString: string): PackageData | undefined {
    const directory = directoryOf(fileUrlToPath(urlString));

    return findUp(directory, readScopeDirectory) ?? undefined;
}

/** A directory's package, or null at a `node_modules` directory, which stops */
function readScopeDirectory(directory: string): PackageData | null | undefined {
    return directory.endsWith('/node_modules') ? null : readPackage(directory);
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

        // Node ignores a `main` that isn't a string
        return {
            directory,
            type,
            main: typeof main === 'string' ? main : undefined,
            module,
            exports,
            imports
        };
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
