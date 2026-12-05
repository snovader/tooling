// Errors as Node throws them, with Node's codes, classes, and properties, so
// that a caller that checks them sees what it sees without the hooks.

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
    return conditions.includes('require')
        ? requireNotFoundError(specifier, importerPath)
        : importNotFoundError(specifier, importerPath);
}

/** Node's error for an import of a package that it can't find */
export function importNotFoundError(
    request: string,
    importerPath: string
): Error {
    return nodeError(
        'ERR_MODULE_NOT_FOUND',
        `Cannot find package '${request}' imported from ${importerPath}`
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
