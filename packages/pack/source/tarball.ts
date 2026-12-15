// What a packed package holds, and whether it holds what its manifest names
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
    commands,
    namedFiles,
    subpaths,
    type Manifest,
    type NamedFile
} from './manifest.ts';
import { succeed } from './process.ts';

/** The folder that npm's and Yarn's tarballs keep a package's files in */
const PACKAGE_PREFIX = 'package/';

export interface Tarball {
    /** The package.json that was packed, with what `publishConfig` replaced */
    manifest: Manifest;
    /** The files' paths from the package's root, as `./dist/index.js` */
    files: string[];
}

/**
 * Reads a tarball's manifest and the paths of its files, with the system's
 * `tar`, which Linux, macOS, and Windows 10 and later have
 */
export function readTarball(path: string): Tarball {
    // By its name in its directory: GNU tar, as Git for Windows has it, takes
    // the `C:` of a Windows path for the name of a remote host
    const options = { cwd: dirname(path) };
    const file = basename(path);
    const listing = succeed('tar', ['-tzf', file], options);
    const manifest = succeed(
        'tar',
        ['-xzOf', file, `${PACKAGE_PREFIX}package.json`],
        options
    );

    const files = listing
        .split(/\r?\n/)
        .filter(
            entry => entry.startsWith(PACKAGE_PREFIX) && !entry.endsWith('/')
        )
        .map(entry => `./${entry.slice(PACKAGE_PREFIX.length)}`);

    return { manifest: JSON.parse(manifest) as Manifest, files };
}

/**
 * The files that a tarball's manifest names and the tarball doesn't hold. A
 * target with a `*` needs one file that matches it.
 */
export function missingFiles(tarball: Tarball): NamedFile[] {
    const held = new Set(tarball.files);

    return namedFiles(tarball.manifest).filter(
        named => !holds(held, tarball.files, named.path)
    );
}

function holds(held: Set<string>, files: string[], path: string): boolean {
    if (!path.includes('*')) {
        // A target that ends with a slash names a folder, as subpaths did
        return path.endsWith('/')
            ? files.some(file => file.startsWith(path))
            : held.has(path);
    }

    // Node allows one `*` in a target, which matches a non-empty string
    const star = path.indexOf('*');
    const before = path.slice(0, star);
    const after = path.slice(star + 1);

    return files.some(
        file =>
            file.length > before.length + after.length &&
            file.startsWith(before) &&
            file.endsWith(after)
    );
}

/**
 * Reads a tarball, and throws unless it holds every file that its manifest
 * names: a build that left an entry point out, or a `files` that leaves a
 * build's file out, would publish a package whose import fails.
 */
export function checkTarball(path: string): Tarball {
    const tarball = readTarball(path);
    const missing = missingFiles(tarball);

    if (missing.length > 0) {
        const lines = missing.map(named => `  ${named.field}: ${named.path}`);
        throw new Error(
            `${path} leaves out files that its package.json names:\n${lines.join('\n')}`
        );
    }

    return tarball;
}

/**
 * Throws unless the package.json in a package's directory exports the same
 * subpaths and commands through `publishConfig` as it does in the
 * repository. Each is declared in both, and one that's only in the former
 * works in the repository's tests, and is missing from the published package.
 * A package without `publishConfig.exports` or `publishConfig.bin` publishes
 * its own, which pass.
 */
export function checkPublishConfig(directory: string): void {
    const path = join(directory, 'package.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as Manifest;
    const published = manifest.publishConfig ?? {};
    const differences: string[] = [];

    if (published.exports != null) {
        differences.push(
            ...difference(
                'exports',
                subpaths(manifest.exports),
                subpaths(published.exports)
            )
        );
    }
    if (published.bin != null) {
        differences.push(
            ...difference(
                'bin',
                Object.keys(commands(manifest.bin, manifest.name)),
                Object.keys(commands(published.bin, manifest.name))
            )
        );
    }

    if (differences.length > 0) {
        throw new Error(
            `${path} and its publishConfig disagree:\n${differences.join('\n')}`
        );
    }
}

/** What one of two lists of a field's keys has and the other doesn't */
function difference(
    field: string,
    source: string[],
    published: string[]
): string[] {
    const onlySource = source.filter(key => !published.includes(key));
    const onlyPublished = published.filter(key => !source.includes(key));

    return [
        ...onlySource.map(
            key => `  ${field} has ${key}, and publishConfig.${field} doesn't`
        ),
        ...onlyPublished.map(
            key => `  publishConfig.${field} has ${key}, and ${field} doesn't`
        )
    ];
}
