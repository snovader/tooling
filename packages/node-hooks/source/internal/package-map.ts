import fs from 'node:fs';
import path from 'node:path/posix';
import { parsePackageRequest } from './packages.ts';
import {
    fileUrlToPath,
    normalizePath,
    pathRootLength,
    pathToFileUrl
} from './url.ts';

/** A package of the map, by the directory that its `url` names */
interface MappedPackage {
    readonly id: string;
    readonly directory: string;
    /** The parsed object, whose own properties map package names to ids */
    readonly dependencies: Readonly<Record<string, unknown>>;
}

/**
 * The module that imports a bare specifier, and where the map looks up its
 * package. Errors of `exports` take `ImportingModule` instead, which has the
 * URL that one of them names, and which an entry point doesn't have.
 */
export interface Importer {
    /** The importing file's path, which errors name */
    readonly path: string;
    /** The directory from which its package is looked up */
    readonly directory: string;
}

/** The package that a bare specifier names, and its subpath */
export interface PackageTarget {
    readonly directory: string;
    /** `''` for the package's root, without the leading `./` */
    readonly subpath: string;
}

/**
 * A package map, as Node's `--experimental-package-map` reads it: packages by
 * id, each with the directory that its `url` names, and the ids of the
 * packages that it may import by name.
 */
export class PackageMap {
    readonly #path: string;
    readonly #packages = new Map<string, MappedPackage>();
    readonly #packagesByDirectory = new Map<string, MappedPackage>();
    /** The package that contains a directory, or null where none does */
    readonly #containingPackages = new Map<string, MappedPackage | null>();

    private constructor(mapPath: string, data: unknown) {
        this.#path = mapPath;
        this.#parse(data);
    }

    /**
     * Reads and validates a map, whose path is resolved through symbolic
     * links, as Node does, so that its packages' directories match the real
     * paths of modules. Throws `ERR_PACKAGE_MAP_INVALID`.
     */
    static load(mapPath: string): PackageMap {
        let content: string;
        try {
            content = fs.readFileSync(mapPath, 'utf8');
        } catch (error) {
            throw invalidMapError(mapPath, 'failed to read', error);
        }

        const realPath = normalizePath(fs.realpathSync(mapPath));

        let data: unknown;
        try {
            data = JSON.parse(content);
        } catch (error) {
            throw invalidMapError(realPath, 'invalid JSON', error);
        }

        return new PackageMap(realPath, data);
    }

    /**
     * Finds the package that a bare specifier names in the dependencies of
     * the importer's package, or gives undefined where they don't name it.
     * Throws `ERR_PACKAGE_MAP_EXTERNAL_FILE` where no package contains the
     * importer, and `ERR_PACKAGE_MAP_KEY_NOT_FOUND` where a dependency names
     * an id that the map lacks.
     */
    resolve(specifier: string, importer: Importer): PackageTarget | undefined {
        const importerPackage = this.#findContainingPackage(importer.directory);
        if (!importerPackage) {
            throw Object.assign(
                new Error(
                    `Cannot resolve "${specifier}" from "${importer.path}": file is not within any package defined in ${this.#path}`
                ),
                { code: 'ERR_PACKAGE_MAP_EXTERNAL_FILE' }
            );
        }

        const { name, subpath } = parsePackageRequest(specifier);
        const { dependencies } = importerPackage;
        if (!Object.hasOwn(dependencies, name)) {
            return;
        }

        const id = dependencies[name];
        const target =
            typeof id === 'string' ? this.#packages.get(id) : undefined;
        if (!target) {
            throw Object.assign(
                new Error(
                    `Package key "${String(id)}" referenced in dependencies but not defined in ${this.#path}`
                ),
                { code: 'ERR_PACKAGE_MAP_KEY_NOT_FOUND' }
            );
        }

        return { directory: target.directory, subpath };
    }

    #parse(data: unknown): void {
        const packages = (data as { packages?: unknown } | null)?.packages;
        if (!packages || typeof packages !== 'object') {
            throw invalidMapError(this.#path, 'missing "packages" object');
        }

        const baseUrl = pathToFileUrl(this.#path);

        for (const [id, entry] of Object.entries(packages)) {
            const directory = this.#parseDirectory(id, entry, baseUrl);

            const existing = this.#packagesByDirectory.get(directory);
            if (existing) {
                // Node rejects these until module ids name the package too
                throw invalidMapError(
                    this.#path,
                    `packages "${existing.id}" and "${id}" have the same url "${(entry as { url: string }).url}"; this will be supported in the future`
                );
            }

            const { dependencies } = entry as { dependencies?: unknown };
            const mappedPackage: MappedPackage = {
                id,
                directory,
                dependencies:
                    dependencies && typeof dependencies === 'object'
                        ? (dependencies as Record<string, unknown>)
                        : {}
            };

            this.#packages.set(id, mappedPackage);
            this.#packagesByDirectory.set(directory, mappedPackage);
        }
    }

    /** Resolves a package's `url` against the map's to a directory */
    #parseDirectory(id: string, entry: unknown, baseUrl: string): string {
        const url = (entry as { url?: unknown } | null)?.url;
        if (typeof url !== 'string') {
            throw invalidMapError(
                this.#path,
                url === undefined
                    ? `package "${id}" is missing "url" field`
                    : `package "${id}" has invalid "url" field: expected string, got ${typeof url}`
            );
        }
        if (!url) {
            throw invalidMapError(
                this.#path,
                `package "${id}" has an empty "url" field`
            );
        }

        const packageUrl = URL.parse(url, baseUrl);
        if (!packageUrl) {
            throw invalidMapError(
                this.#path,
                `package "${id}" has invalid url "${url}"`
            );
        }
        if (packageUrl.protocol !== 'file:') {
            throw invalidMapError(
                this.#path,
                `package "${id}" has unsupported URL scheme in url "${url}"; only file: URLs and relative URLs are currently supported`
            );
        }

        let directory: string;
        try {
            directory = fileUrlToPath(packageUrl.href);
        } catch (error) {
            throw invalidMapError(
                this.#path,
                `package "${id}" has invalid file url "${url}"`,
                error
            );
        }

        return trimTrailingSlash(directory);
    }

    /**
     * Finds the nearest package whose directory is the given one or one of
     * its parents, as Node 26 does, and remembers it for each directory that
     * the walk passed.
     */
    #findContainingPackage(directory: string): MappedPackage | undefined {
        const start = trimTrailingSlash(directory);
        const rootLength = pathRootLength(start);
        const passed: string[] = [];

        let found: MappedPackage | null = null;
        let current = start;

        while (true) {
            const mappedPackage = this.#packagesByDirectory.get(current);
            if (mappedPackage) {
                found = mappedPackage;
                break;
            }

            const cached = this.#containingPackages.get(current);
            if (cached !== undefined) {
                found = cached;
                break;
            }

            passed.push(current);

            const parent = path.dirname(current);
            if (parent === current || parent.length < rootLength) {
                break;
            }
            current = parent;
        }

        for (const passedDirectory of passed) {
            this.#containingPackages.set(passedDirectory, found);
        }

        return found ?? undefined;
    }
}

/**
 * Removes a directory's trailing slash, which a `url` such as `..` resolves
 * to, except at a root, so that it compares with `path.dirname`'s results
 */
function trimTrailingSlash(directory: string): string {
    if (
        directory.length > pathRootLength(directory) &&
        directory[directory.length - 1] === '/'
    ) {
        return directory.slice(0, -1);
    }

    return directory;
}

/** Node's error for a map that can't be used, a SyntaxError */
function invalidMapError(
    mapPath: string,
    reason: string,
    cause?: unknown
): SyntaxError {
    return Object.assign(
        new SyntaxError(
            `Invalid package-map.json at "${mapPath}": ${reason}`,
            cause === undefined ? undefined : { cause }
        ),
        { code: 'ERR_PACKAGE_MAP_INVALID' }
    );
}
