// Temporary projects that install the packed packages, as a consumer would,
// and the commands that the tests run in them
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The repository, whose tools the tests run */
export const ROOT = join(import.meta.dirname, '..');

/** The checked-in Yarn release, which packs the packages */
export const YARN = join(ROOT, '.yarn/releases/yarn-4.18.1.cjs');

export interface Options {
    cwd: string;
    input?: string;
    /** The whole environment, as spawnSync takes it: process.env by default */
    env?: NodeJS.ProcessEnv;
}

export interface Result {
    status: number | null;
    stdout: string;
    stderr: string;
}

/** Runs a command to its end, which a test expects to finish on its own */
export function run(command: string, args: string[], options: Options): Result {
    const result = spawnSync(command, args, {
        cwd: options.cwd,
        encoding: 'utf8',
        env: options.env,
        input: options.input
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null, result.stderr);

    return result;
}

/** Runs a command that has to succeed, and returns what it prints */
export function succeed(
    command: string,
    args: string[],
    options: Options
): string {
    const result = run(command, args, options);
    assert.equal(result.status, 0, result.stdout + result.stderr);

    return result.stdout;
}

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
 * its exports with those of its publishConfig, and returns the tarball's path
 */
export function pack(workspace: string, sandbox: string): string {
    const tarball = join(sandbox, `${workspace.replaceAll(/\W+/g, '-')}.tgz`);
    succeed(
        process.execPath,
        [YARN, 'workspace', workspace, 'pack', '--out', tarball],
        { cwd: ROOT }
    );

    return tarball;
}

/**
 * Creates a project that installs packages with npm into `node_modules`,
 * leaving out their peer dependencies, which the tests take from the
 * repository instead
 */
export function installNodeModules(
    directory: string,
    packages: string[]
): void {
    mkdirSync(directory);
    writeJson(join(directory, 'package.json'), {
        private: true,
        type: 'module'
    });
    succeed(
        'npm',
        [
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

/** Creates a project that installs its dependencies with Yarn Plug'n'Play */
export function installPnp(
    directory: string,
    manifest: Record<string, unknown>,
    settings: string[] = []
): void {
    mkdirSync(directory);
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
            // This temporary consumer creates its own lockfile, including in CI
            'enableImmutableInstalls: false',
            ...settings,
            ''
        ].join('\n')
    );
    succeed(process.execPath, [YARN, 'install'], { cwd: directory });
}
