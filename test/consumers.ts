// Temporary projects that install the packed packages, as a consumer would,
// and the commands that the tests run in them
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pack as packDirectory } from '@snovader/pack';

export {
    installNodeModules,
    installPnp,
    npm,
    run,
    succeed
} from '@snovader/pack';
export type { Result, RunOptions as Options } from '@snovader/pack';

/** The repository, whose tools the tests run */
export const ROOT = join(import.meta.dirname, '..');

/** The checked-in Yarn release, which packs the packages */
export const YARN = join(ROOT, '.yarn/releases/yarn-4.18.1.cjs');

export function writeJson(path: string, value: unknown): void {
    writeFileSync(path, `${JSON.stringify(value, null, 4)}\n`);
}

/**
 * The version of a package that the repository installs, for a consumer to
 * install from the registry. Dependabot updates the repository's
 * dependencies, and can't see a version that a test names.
 */
export function installedVersion(name: string): string {
    const manifest = JSON.parse(
        readFileSync(join(ROOT, 'node_modules', name, 'package.json'), 'utf8')
    ) as { version: string };

    return manifest.version;
}

/** A package as `name@version`, at the version that the repository installs */
export function atInstalledVersion(name: string): string {
    return `${name}@${installedVersion(name)}`;
}

/** A directory for a test file's consumers, which it removes after */
export function createSandbox(): string {
    return mkdtempSync(join(tmpdir(), 'snovader-tooling-'));
}

/**
 * Packs a workspace with Yarn, which runs its `prepack` script and replaces
 * its exports with those of its publishConfig, and returns the tarball's
 * path. In CI, the tarball is the one that the workflow packed, and that a
 * release publishes.
 */
export function pack(workspace: string, sandbox: string): string {
    const directory = workspace.slice(workspace.indexOf('/') + 1);

    return packDirectory(join(ROOT, 'packages', directory), sandbox);
}
