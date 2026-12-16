// Errors as Node throws them, with Node's codes, classes, and properties, so
// that a caller that checks them sees what it sees without the hooks.

import { getSystemErrorMessage } from 'node:util';
import { isRequire } from './resolve-context.ts';
import { fileUrlToPath } from './url.ts';

type ErrorClass = new (message: string, options?: ErrorOptions) => Error;

export interface NodeErrorOptions {
    /** The class of Node's error, where it isn't Error */
    errorClass?: ErrorClass;
    cause?: unknown;
    /** Further properties of Node's error, such as its `url` */
    properties?: object;
}

/** An error with Node's code, and the class and properties of Node's error */
export function nodeError(
    code: string,
    message: string,
    options: NodeErrorOptions = {}
): Error {
    const { errorClass = Error, cause, properties } = options;
    const error = new errorClass(
        message,
        cause === undefined ? undefined : { cause }
    );

    return Object.assign(error, { code, ...properties });
}

/**
 * Node's error for a module that it can't find: `ERR_MODULE_NOT_FOUND` for
 * an import, `MODULE_NOT_FOUND` for a `require()`
 */
export function moduleNotFoundError(
    specifier: string,
    importerPath: string,
    conditions: string[]
): Error {
    return isRequire(conditions)
        ? requireNotFoundError(specifier, importerPath)
        : importNotFoundError(specifier, importerPath);
}

/**
 * Node's error for an import that it can't find. It names a module where it
 * has the module's URL, which `import.meta.resolve()` gives instead of the
 * error, and a package otherwise.
 */
export function importNotFoundError(
    request: string,
    importerPath: string,
    url?: string
): Error {
    return nodeError(
        'ERR_MODULE_NOT_FOUND',
        `Cannot find ${url ? 'module' : 'package'} '${request}' imported from ${importerPath}`,
        url ? { properties: { url } } : {}
    );
}

/** Node's error for a `require()` that it can't resolve */
export function requireNotFoundError(
    request: string,
    importerPath: string
): Error {
    return nodeError(
        'MODULE_NOT_FOUND',
        `Cannot find module '${request}'\nRequire stack:\n- ${importerPath}`,
        { properties: { requireStack: [importerPath] } }
    );
}

/**
 * Node's error for a `require()` that resolves as an import, as a subpath
 * import whose target is a package does: it names the request where the
 * package isn't found, and the file and the package.json where the file isn't
 */
export function requireOfImportNotFoundError(
    request: string,
    packageJsonPath?: string
): Error {
    return nodeError(
        'MODULE_NOT_FOUND',
        `Cannot find module '${request}'`,
        packageJsonPath ? { properties: { path: packageJsonPath } } : {}
    );
}

/**
 * Node's error for a `require()` of a directory whose package.json names a
 * `main` that isn't there, and that has no index file
 */
export function invalidMainError(
    mainPath: string,
    packageJsonPath: string,
    request: string
): Error {
    return nodeError(
        'MODULE_NOT_FOUND',
        `Cannot find module '${mainPath}'. Please verify that the package.json has a valid "main" entry`,
        { properties: { path: packageJsonPath, requestPath: request } }
    );
}

/** The import whose resolution reads a package.json, as Node's errors name it */
export interface PackageReadContext {
    specifier: string;
    /** The path that Node's errors name, as `Importer` has it */
    importerPath: string;
}

/**
 * Node's error for a package.json that isn't a JSON object. An import's names
 * the specifier and its importer, and a `require()`'s and a package scope's
 * name neither.
 */
export function invalidPackageConfigError(
    packageJsonPath: string,
    context?: PackageReadContext
): Error {
    const importing = context
        ? ` while importing "${context.specifier}" from ${context.importerPath}`
        : '';

    return nodeError(
        'ERR_INVALID_PACKAGE_CONFIG',
        `Invalid package config ${packageJsonPath}${importing}.`
    );
}

/**
 * Node's error for a package.json that's there but can't be read, such as
 * one without read permission. It names libuv's description of the error,
 * where `fs` gives its number.
 */
export function unreadablePackageConfigError(
    packageJsonPath: string,
    error: NodeJS.ErrnoException
): Error {
    const reason =
        typeof error.errno === 'number'
            ? getSystemErrorMessage(error.errno)
            : error.message;

    return nodeError(
        'ERR_INVALID_PACKAGE_CONFIG',
        `Cannot read package config ${packageJsonPath}: ${reason}.`
    );
}

/**
 * Node's error for an import of a directory. Its `url` is what
 * `import.meta.resolve()` gives, as Node's error does.
 */
export function directoryImportError(url: string, importerPath: string): Error {
    return nodeError(
        'ERR_UNSUPPORTED_DIR_IMPORT',
        `Directory import '${fileUrlToPath(url)}' is not supported resolving ES modules imported from ${importerPath}`,
        { properties: { url } }
    );
}
