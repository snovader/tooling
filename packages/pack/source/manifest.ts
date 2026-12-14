// The parts of package.json that say which files a package's users load

/** A target of `exports` or `imports`: a path, or targets by condition */
export type Target = string | null | Target[] | { [key: string]: Target };

export interface Manifest {
    name: string;
    version?: string;
    main?: string;
    types?: string;
    bin?: string | Record<string, string>;
    exports?: Target;
    imports?: Record<string, Target>;
    publishConfig?: {
        bin?: string | Record<string, string>;
        exports?: Target;
    };
}

/** A file that a manifest names, and where it names it */
export interface NamedFile {
    /** As `exports["./core"].types` */
    field: string;
    /** As `./dist/core.d.ts`, or `./dist/*.js` for a pattern */
    path: string;
}

/**
 * The files of the package itself that a manifest names: the targets of
 * `exports` and `imports` that start with `./`, the commands of `bin`, and
 * `main` and `types`. An import's target can be another package, which isn't
 * one.
 */
export function namedFiles(manifest: Manifest): NamedFile[] {
    const files: NamedFile[] = [];

    for (const field of ['main', 'types'] as const) {
        const path = manifest[field];
        if (path != null) {
            files.push({ field, path: relative(path) });
        }
    }
    for (const [name, path] of Object.entries(
        commands(manifest.bin, manifest.name)
    )) {
        files.push({
            field: `bin[${JSON.stringify(name)}]`,
            path: relative(path)
        });
    }
    collectTargets('exports', manifest.exports, files);
    collectTargets('imports', manifest.imports, files);

    return files;
}

/** The commands of a `bin`, by name: one that is a path is named for the package */
export function commands(
    bin: string | Record<string, string> | undefined,
    packageName: string
): Record<string, string> {
    if (typeof bin === 'string') {
        return { [packageName.slice(packageName.indexOf('/') + 1)]: bin };
    }

    return bin ?? {};
}

/** The subpaths of an `exports`: `.` alone, unless its keys are subpaths */
export function subpaths(exports: Target | undefined): string[] {
    if (exports == null) {
        return [];
    }
    if (typeof exports === 'string' || Array.isArray(exports)) {
        return ['.'];
    }

    const keys = Object.keys(exports);

    return keys.every(key => key.startsWith('.')) ? keys : ['.'];
}

function collectTargets(
    field: string,
    target: Target | undefined,
    files: NamedFile[]
): void {
    if (target == null) {
        return;
    }
    if (typeof target === 'string') {
        if (target.startsWith('./')) {
            files.push({ field, path: target });
        }
        return;
    }
    if (Array.isArray(target)) {
        for (const [index, alternative] of target.entries()) {
            collectTargets(`${field}[${index}]`, alternative, files);
        }
        return;
    }

    for (const [key, value] of Object.entries(target)) {
        collectTargets(`${field}[${JSON.stringify(key)}]`, value, files);
    }
}

/** A path of `main`, `types`, or `bin`, which may leave out the `./` */
function relative(path: string): string {
    return path.startsWith('./') ? path : `./${path}`;
}
