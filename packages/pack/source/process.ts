// The commands that packing and installing run, each to its end
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';

export interface RunOptions {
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

/**
 * Runs a command to its end, and returns its exit status and what it printed.
 * Throws if the command couldn't start, or if a signal ended it.
 */
export function run(
    command: string,
    args: string[],
    options: RunOptions
): Result {
    const result = spawnSync(command, args, {
        cwd: options.cwd,
        encoding: 'utf8',
        env: options.env,
        input: options.input,
        // A tarball's listing, or an installation's log, can be long
        maxBuffer: Infinity
    });

    if (result.error != null) {
        throw result.error;
    }
    if (result.signal != null) {
        throw new Error(
            `${command} was ended by ${result.signal}:\n${result.stderr}`
        );
    }

    return result;
}

/**
 * Runs a command that has to succeed, and returns what it printed. Throws
 * with its output if it exits with another status than 0.
 */
export function succeed(
    command: string,
    args: string[],
    options: RunOptions
): string {
    const result = run(command, args, options);
    if (result.status !== 0) {
        throw new Error(
            `${[command, ...args].join(' ')} exited with ${result.status}:\n` +
                result.stdout +
                result.stderr
        );
    }

    return result.stdout;
}

/**
 * Runs npm with arguments to its end, as `run` does, and returns its exit
 * status and what it printed. Throws if npm couldn't start.
 */
export function npm(args: string[], options: RunOptions): Result {
    const [command, before] = npmCommand();

    return run(command, [...before, ...args], options);
}

/**
 * The command that starts npm, and the arguments before npm's own. Windows
 * has npm as npm.cmd, a script that a process starts only through a shell,
 * so there it's the npm that comes with Node, beside it, run by Node.
 * Elsewhere it's the `npm` on the path. Throws on Windows if Node has no npm
 * beside it.
 */
export function npmCommand(): [command: string, args: string[]] {
    if (process.platform !== 'win32') {
        return ['npm', []];
    }

    const cli = join(
        dirname(process.execPath),
        'node_modules',
        'npm',
        'bin',
        'npm-cli.js'
    );
    if (!existsSync(cli)) {
        throw new Error(
            `npm isn't beside Node, at ${cli}. Windows has npm as npm.cmd, which a process starts only through a shell, so @snovader/pack runs the npm that comes with Node.`
        );
    }

    return [process.execPath, [cli]];
}

/**
 * Runs Yarn with arguments, which has to succeed, and returns what it
 * printed. The Yarn is the one that runs the script that this is part of, as
 * `yarn test` does. Outside a script, it's the release that the repository
 * around the working directory checks in and names as its `yarnPath`, or
 * else the `yarn` on the path, which may be another version.
 *
 * On Windows, Yarn is a script that a process starts only through a shell,
 * both the one that names the running Yarn and yarn.cmd on the path. So
 * there it's always the checked-in release, and throws if there's none.
 */
export function yarn(args: string[], options: RunOptions): string {
    const [command, before] = yarnCommand();

    return succeed(command, [...before, ...args], options);
}

function yarnCommand(): [command: string, args: string[]] {
    const windows = process.platform === 'win32';
    const runsUnderYarn =
        process.env.npm_config_user_agent?.startsWith('yarn/');
    const running =
        runsUnderYarn && !windows ? process.env.npm_execpath : undefined;
    if (running != null) {
        return [running, []];
    }

    const release = checkedInYarn(process.cwd());
    if (release != null) {
        return [process.execPath, [release]];
    }
    if (windows) {
        throw new Error(
            `No .yarnrc.yml in ${process.cwd()} or above names a yarnPath. Windows has Yarn as a script that a process starts only through a shell, so @snovader/pack runs the release that yarnPath names.`
        );
    }

    return ['yarn', []];
}

/** The path of the Yarn release that a directory's `.yarnrc.yml`, or an ancestor's, names */
function checkedInYarn(directory: string): string | undefined {
    const settings = join(directory, '.yarnrc.yml');
    if (existsSync(settings)) {
        // The value, without the single or double quotes that YAML allows
        const yarnPath = /^yarnPath:\s*(["']?)(.+?)\1\s*$/m.exec(
            readFileSync(settings, 'utf8')
        );
        if (yarnPath?.[2] != null) {
            return resolve(directory, yarnPath[2]);
        }
    }

    // A `.yarnrc.yml` without `yarnPath` leaves it to the one in an ancestor
    const parent = dirname(directory);

    return parent === directory ? undefined : checkedInYarn(parent);
}
