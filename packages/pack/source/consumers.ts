// Temporary projects that install packed packages, as a consumer would
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { npmCommand, succeed, yarn } from './process.ts';

/**
 * Creates a project in a new directory that installs packages with npm into
 * `node_modules`: tarballs by their paths, and others as npm names them, as
 * `name@version`. Leaves out their peer dependencies, and runs no install
 * scripts.
 */
export function installNodeModules(
    directory: string,
    packages: string[]
): void {
    mkdirSync(directory, { recursive: true });
    writeJson(join(directory, 'package.json'), {
        private: true,
        type: 'module'
    });
    const [npm, before] = npmCommand();
    succeed(
        npm,
        [
            ...before,
            'install',
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--package-lock=false',
            '--legacy-peer-deps',
            ...packages
        ],
        { cwd: directory }
    );
}

/**
 * Creates a project in a new directory that installs its dependencies with
 * Yarn Plug'n'Play. `manifest` is the rest of its package.json, with its
 * `dependencies`, where a tarball is `file:<path>`, and `settings` are more
 * lines of its `.yarnrc.yml`.
 */
export function installPnp(
    directory: string,
    manifest: Record<string, unknown>,
    settings: string[] = []
): void {
    mkdirSync(directory, { recursive: true });
    writeJson(join(directory, 'package.json'), {
        name: 'pnp-consumer',
        private: true,
        type: 'module',
        ...manifest
    });
    writeFileSync(join(directory, 'yarn.lock'), '');
    writeFileSync(
        join(directory, '.yarnrc.yml'),
        [
            'nodeLinker: pnp',
            'enableTelemetry: false',
            // The project creates its own lockfile, in CI too
            'enableImmutableInstalls: false',
            ...settings,
            ''
        ].join('\n')
    );
    yarn(['install'], { cwd: directory });
}

function writeJson(path: string, value: unknown): void {
    writeFileSync(path, `${JSON.stringify(value, null, 4)}\n`);
}
