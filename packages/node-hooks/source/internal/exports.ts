// Resolves a package's `exports` and `imports` as Node's
// lib/internal/modules/esm/resolve.js does, in packageExportsResolve,
// packageImportsResolve, and resolvePackageTarget, with Node's errors. It
// reads no files: the callers read package.json, and turn the target that it
// gives into a URL in the package's directory.

/**
 * A target of `exports` or `imports`: a path, a list of fallbacks, conditions
 * that select a target, or null, which excludes the request
 */
export type ExportsTarget =
    | string
    | null
    | readonly ExportsTarget[]
    | { readonly [condition: string]: ExportsTarget };

/** The `exports` of a package.json: a target, or targets by subpath */
export type PackageExports = ExportsTarget;

/** The `imports` of a package.json: targets by specifier, such as `#name` */
export type PackageImports = Readonly<Record<string, ExportsTarget>>;

/**
 * The module that imports a package, as Node's errors name it, by its path and
 * in one error by its URL. The package-map hook's `Importer` is another thing:
 * the directory where it looks up the importer's package, which is the working
 * directory for an entry point, where Node's errors name no importer.
 */
export interface ImportingModule {
    readonly path: string;
    readonly url: string;
}

/** What a resolution needs besides the field, and what its errors name */
export interface PackageResolveContext {
    /** The conditions that select a target, such as `import` and `node` */
    readonly conditions: readonly string[];
    /** The path of the package.json whose field resolves */
    readonly packageJsonPath: string;
    /** The importing module, where Node's errors name it */
    readonly importer?: ImportingModule;
}

type Field = 'exports' | 'imports';

type PackageErrorCode =
    | 'ERR_INVALID_MODULE_SPECIFIER'
    | 'ERR_INVALID_PACKAGE_CONFIG'
    | 'ERR_INVALID_PACKAGE_TARGET'
    | 'ERR_PACKAGE_IMPORT_NOT_DEFINED'
    | 'ERR_PACKAGE_PATH_NOT_EXPORTED';

/** The key of a field that a request matches */
interface KeyMatch {
    readonly key: string;
    /** The text that the `*` of a pattern stands for, which isn't empty */
    readonly substitution?: string;
}

/** A matched key's target as it resolves, through lists and conditions */
interface TargetResolution {
    readonly field: Field;
    readonly match: KeyMatch;
    readonly context: PackageResolveContext;
}

/**
 * A target's result: a path, null where the package excludes the request, or
 * undefined where no condition selects a target
 */
type TargetResult = string | null | undefined;

// A segment of `.`, `..`, or `node_modules`, in any case, and percent-encoded.
// Node only warns about an empty segment, as in `.//`, so it's left out.
const invalidSegmentPattern =
    /(?:^|\\|\/)(?:(?:\.|%2e)(?:\.|%2e)?|(?:n|%6e|%4e)(?:o|%6f|%4f)(?:d|%64|%44)(?:e|%65|%45)(?:_|%5f)(?:m|%6d|%4d)(?:o|%6f|%4f)(?:d|%64|%44)(?:u|%75|%55)(?:l|%6c|%4c)(?:e|%65|%45)(?:s|%73|%53))(?:\\|\/|$)/i;

// The characters that URL's parser drops anywhere in a URL
const urlDroppedPattern = /[\t\n\r]/;

// The URL that a target is checked against, which stands for any package
const packageBase = 'file:///package/package.json';
const packagePathname = '/package/';

/**
 * Resolves a subpath of a package, `.` or `./name`, through its `exports`.
 * Gives a path relative to the package's directory, which starts with `./`.
 * Throws Node's errors: `ERR_PACKAGE_PATH_NOT_EXPORTED`,
 * `ERR_INVALID_PACKAGE_TARGET`, `ERR_INVALID_PACKAGE_CONFIG`, and
 * `ERR_INVALID_MODULE_SPECIFIER`.
 */
export function resolveExports(
    exports: PackageExports,
    subpath: string,
    context: PackageResolveContext
): string {
    const targets = exportsBySubpath(exports, context);

    const match = findKeyMatch(targets, subpath);
    const resolved =
        match &&
        resolveTarget(targets[match.key], {
            field: 'exports',
            match,
            context
        });

    if (resolved == null) {
        throw pathNotExportedError(subpath, context);
    }

    return resolved;
}

/**
 * Resolves a specifier that starts with `#` through a package's `imports`.
 * Gives a path relative to the package's directory, which starts with `./`, or
 * a bare specifier, which names a package or a built-in module. Throws Node's
 * errors: `ERR_PACKAGE_IMPORT_NOT_DEFINED`, `ERR_INVALID_PACKAGE_TARGET`,
 * `ERR_INVALID_PACKAGE_CONFIG`, and `ERR_INVALID_MODULE_SPECIFIER`.
 */
export function resolveImports(
    imports: PackageImports,
    specifier: string,
    context: PackageResolveContext
): string {
    if (specifier === '#' || specifier.endsWith('/')) {
        throw invalidSpecifierError(
            specifier,
            'is not a valid internal imports specifier name',
            context
        );
    }

    const match = findKeyMatch(imports, specifier);
    const resolved =
        match &&
        resolveTarget(imports[match.key], {
            field: 'imports',
            match,
            context
        });

    if (resolved == null) {
        throw packageError(
            'ERR_PACKAGE_IMPORT_NOT_DEFINED',
            `Package import specifier "${specifier}" is not defined in package ${context.packageJsonPath}${importedFrom(context)}`
        );
    }

    return resolved;
}

/** Node's error for a subpath that `exports` don't export */
export function pathNotExportedError(
    subpath: string,
    context: PackageResolveContext
): Error {
    const message =
        subpath === '.'
            ? `No "exports" main defined in ${context.packageJsonPath}`
            : `Package subpath '${subpath}' is not defined by "exports" in ${context.packageJsonPath}`;

    return packageError(
        'ERR_PACKAGE_PATH_NOT_EXPORTED',
        `${message}${importedFrom(context)}`
    );
}

/**
 * Turns `exports` into targets by subpath. A string, a list, or conditions
 * are the target of `.`, and keys can't mix subpaths with conditions.
 */
function exportsBySubpath(
    exports: PackageExports,
    context: PackageResolveContext
): Readonly<Record<string, unknown>> {
    if (typeof exports === 'string' || Array.isArray(exports)) {
        return { '.': exports };
    }

    if (typeof exports !== 'object' || exports === null) {
        return {};
    }

    // Array.isArray doesn't narrow a readonly array out of the union
    const targets = exports as Readonly<Record<string, ExportsTarget>>;

    let hasSubpaths: boolean | undefined;
    for (const key of Object.keys(targets)) {
        const isSubpath = key[0] === '.';
        if (hasSubpaths == null) {
            hasSubpaths = isSubpath;
        } else if (hasSubpaths !== isSubpath) {
            throw invalidConfigError(
                '"exports" cannot contain some keys starting with \'.\' and some not. The exports object must either be an object of package subpath keys or an object of main entry condition name keys only.',
                context
            );
        }
    }

    return hasSubpaths === false ? { '.': targets } : targets;
}

/**
 * Finds the key that a request matches: the request itself, unless it has a
 * `*` or ends with `/`, or else the most specific pattern
 */
function findKeyMatch(
    targets: Readonly<Record<string, unknown>>,
    request: string
): KeyMatch | undefined {
    if (
        Object.hasOwn(targets, request) &&
        !request.includes('*') &&
        !request.endsWith('/')
    ) {
        return { key: request };
    }

    return findPatternMatch(Object.keys(targets), request);
}

/**
 * Finds the pattern, a key with one `*`, that matches the request with the
 * longest text before its `*`, and then the longest text after it, as
 * `./features/*.js` and `./features/*` do
 */
function findPatternMatch(
    keys: readonly string[],
    request: string
): KeyMatch | undefined {
    let bestMatch: KeyMatch | undefined;

    for (const key of keys) {
        const starIndex = key.indexOf('*');
        if (starIndex === -1 || key.lastIndexOf('*') !== starIndex) {
            continue;
        }

        const trailer = key.slice(starIndex + 1);
        if (
            request.length >= key.length &&
            request.startsWith(key.slice(0, starIndex)) &&
            request.endsWith(trailer) &&
            patternKeyCompare(bestMatch?.key ?? '', key) === 1
        ) {
            bestMatch = {
                key,
                substitution: request.slice(
                    starIndex,
                    request.length - trailer.length
                )
            };
        }
    }

    return bestMatch;
}

/**
 * Node's order of keys: 1 where `b` is more specific than `a`, by the length
 * up to and with its `*`, and then by its whole length
 */
function patternKeyCompare(a: string, b: string): -1 | 0 | 1 {
    const aStarIndex = a.indexOf('*');
    const bStarIndex = b.indexOf('*');
    const aBaseLength = aStarIndex === -1 ? a.length : aStarIndex + 1;
    const bBaseLength = bStarIndex === -1 ? b.length : bStarIndex + 1;

    if (aBaseLength !== bBaseLength) {
        return aBaseLength > bBaseLength ? -1 : 1;
    }

    if (aStarIndex === -1) {
        return 1;
    }

    if (bStarIndex === -1) {
        return -1;
    }

    if (a.length !== b.length) {
        return a.length > b.length ? -1 : 1;
    }

    return 0;
}

/** Resolves a target, which package.json can give in any JSON type */
function resolveTarget(
    target: unknown,
    resolution: TargetResolution
): TargetResult {
    if (typeof target === 'string') {
        return resolveTargetString(target, resolution);
    }

    if (Array.isArray(target)) {
        return resolveTargetList(target, resolution);
    }

    if (target === null) {
        return null;
    }

    if (typeof target === 'object') {
        return resolveConditions(
            target as Readonly<Record<string, unknown>>,
            resolution
        );
    }

    throw invalidTargetError(target, resolution);
}

/**
 * Gives the first target of a list that resolves. An invalid target, null, or
 * one that no condition selects falls back to the next; other errors throw.
 * Where none resolves, throws the last invalid target's error, unless null
 * came after it.
 */
function resolveTargetList(
    targets: readonly unknown[],
    resolution: TargetResolution
): TargetResult {
    if (targets.length === 0) {
        return null;
    }

    let lastError: Error | null | undefined;

    for (const target of targets) {
        let resolved: TargetResult;
        try {
            resolved = resolveTarget(target, resolution);
        } catch (error) {
            if (
                (error as { code?: unknown }).code !==
                'ERR_INVALID_PACKAGE_TARGET'
            ) {
                throw error;
            }

            lastError = error as Error;
            continue;
        }

        if (resolved === null) {
            lastError = null;
        } else if (resolved !== undefined) {
            return resolved;
        }
    }

    if (lastError == null) {
        return lastError;
    }

    throw lastError;
}

/**
 * Resolves the target of the first condition that applies, in the order of the
 * keys. A target that resolves to nothing falls through to the next condition,
 * and null stops at its own.
 */
function resolveConditions(
    conditions: Readonly<Record<string, unknown>>,
    resolution: TargetResolution
): TargetResult {
    const keys = Object.keys(conditions);
    if (keys.some(isArrayIndex)) {
        throw invalidConfigError(
            '"exports" cannot contain numeric property keys.',
            resolution.context
        );
    }

    for (const key of keys) {
        if (key === 'default' || resolution.context.conditions.includes(key)) {
            const resolved = resolveTarget(conditions[key], resolution);
            if (resolved !== undefined) {
                return resolved;
            }
        }
    }

    return undefined;
}

function isArrayIndex(key: string): boolean {
    const index = Number(key);

    return `${index}` === key && index >= 0 && index < 0xff_ff_ff_ff;
}

/**
 * Validates a path target, and puts a pattern's text in place of its `*`. An
 * import can also map to a bare specifier.
 */
function resolveTargetString(
    target: string,
    resolution: TargetResolution
): string {
    const { substitution } = resolution.match;

    if (!target.startsWith('./')) {
        if (resolution.field === 'imports' && isBareTarget(target)) {
            return substitute(target, substitution);
        }

        throw invalidTargetError(target, resolution);
    }

    if (
        invalidSegmentPattern.test(target.slice(2)) ||
        !staysInPackage(target)
    ) {
        throw invalidTargetError(target, resolution);
    }

    if (substitution == null) {
        return target;
    }

    if (invalidSegmentPattern.test(substitution)) {
        throw invalidSubpathError(resolution);
    }

    return substitute(target, substitution);
}

/** A target that's neither a path nor a URL, which names a package */
function isBareTarget(target: string): boolean {
    return (
        target[0] !== '/' && !target.startsWith('../') && !URL.canParse(target)
    );
}

/**
 * Whether a target that passed the segment check resolves inside its package.
 * URL's parser drops tabs and newlines, and trailing spaces and control
 * characters, which can make a `..` that the check didn't see. Only such a
 * target is parsed, since parsing every target took most of a resolution's
 * time.
 */
function staysInPackage(target: string): boolean {
    if (
        !urlDroppedPattern.test(target) &&
        target.charCodeAt(target.length - 1) > 0x20
    ) {
        return true;
    }

    return new URL(target, packageBase).pathname.startsWith(packagePathname);
}

function substitute(target: string, substitution: string | undefined): string {
    if (substitution == null) {
        return target;
    }

    // A function, since a replacement string would expand patterns such as `$&`
    return target.replaceAll('*', () => substitution);
}

function invalidTargetError(
    target: unknown,
    { field, match, context }: TargetResolution
): Error {
    // Node turns an object into JSON, and then quotes it as a string
    const text =
        typeof target === 'object' && target !== null
            ? JSON.stringify(target)
            : String(target);
    const needsDotSlash =
        field === 'exports' && text.length > 0 && !text.startsWith('./');

    const where =
        match.key === '.'
            ? `"exports" main target ${JSON.stringify(text)} defined`
            : `"${field}" target ${JSON.stringify(text)} defined for '${match.key}'`;

    return packageError(
        'ERR_INVALID_PACKAGE_TARGET',
        `Invalid ${where} in the package config ${context.packageJsonPath}${importedFrom(context)}${needsDotSlash ? '; targets must start with "./"' : ''}`
    );
}

function invalidSubpathError({
    field,
    match,
    context
}: TargetResolution): Error {
    const request = match.key.replace('*', () => match.substitution ?? '');

    return invalidSpecifierError(
        request,
        `request is not a valid match in pattern "${match.key}" for the "${field}" resolution of ${context.packageJsonPath}`,
        context
    );
}

function invalidSpecifierError(
    request: string,
    reason: string,
    context: PackageResolveContext
): Error {
    return packageError(
        'ERR_INVALID_MODULE_SPECIFIER',
        `Invalid module "${request}" ${reason}${importedFrom(context)}`
    );
}

/** Node names the importer by its URL in this error */
function invalidConfigError(
    reason: string,
    context: PackageResolveContext
): Error {
    const { importer } = context;

    return packageError(
        'ERR_INVALID_PACKAGE_CONFIG',
        `Invalid package config ${context.packageJsonPath}${importer ? ` while importing ${importer.url}` : ''}. ${reason}`
    );
}

function importedFrom({ importer }: PackageResolveContext): string {
    return importer ? ` imported from ${importer.path}` : '';
}

/** An error with Node's code, and its class: TypeError for two of them */
function packageError(code: PackageErrorCode, message: string): Error {
    const error =
        code === 'ERR_INVALID_MODULE_SPECIFIER' ||
        code === 'ERR_PACKAGE_IMPORT_NOT_DEFINED'
            ? new TypeError(message)
            : new Error(message);

    return Object.assign(error, { code });
}
