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
 * `yarn test` does. Outside a script, it's the release that a `.yarnrc.yml`
 * names as its `yarnPath`, in the directory that Yarn runs in or above, or
 * else in the working directory or above. Without one, it's the `yarn` on
 * the path, which may be another version.
 *
 * On Windows, Yarn is a script that a process starts only through a shell,
 * both the one that names the running Yarn and yarn.cmd on the path. So
 * there it's always the checked-in release, and throws if there's none.
 */
export function yarn(args: string[], options: RunOptions): string {
    const [command, before] = yarnCommand(resolve(options.cwd));

    return succeed(command, [...before, ...args], options);
}

function yarnCommand(directory: string): [command: string, args: string[]] {
    const windows = process.platform === 'win32';
    const runsUnderYarn =
        process.env.npm_config_user_agent?.startsWith('yarn/');
    const running =
        runsUnderYarn && !windows ? process.env.npm_execpath : undefined;
    if (running != null) {
        return [running, []];
    }

    // A project that installPnp creates names none, and takes the Yarn of the
    // project that creates it
    const release = checkedInYarn(directory) ?? checkedInYarn(process.cwd());
    if (release != null) {
        return [process.execPath, [release]];
    }
    if (windows) {
        throw new Error(
            `No .yarnrc.yml in ${directory}, ${process.cwd()}, or above names a yarnPath. Windows has Yarn as a script that a process starts only through a shell, so @snovader/pack runs the release that yarnPath names.`
        );
    }

    return ['yarn', []];
}

/** The path of the Yarn release that a directory's `.yarnrc.yml`, or an ancestor's, names */
function checkedInYarn(directory: string): string | undefined {
    const settings = join(directory, '.yarnrc.yml');
    const yarnPath = existsSync(settings)
        ? yarnPathSetting(readFileSync(settings, 'utf8'))
        : undefined;
    if (yarnPath) {
        return resolve(directory, yarnPath);
    }

    // A `.yarnrc.yml` without `yarnPath` leaves it to the one in an ancestor
    const parent = dirname(directory);

    return parent === directory ? undefined : checkedInYarn(parent);
}

/**
 * The top-level `yarnPath` of a `.yarnrc.yml`, as YAML reads it. Its key can
 * be quoted. Its value can be in double quotes, with YAML's escapes, in
 * single quotes, or plain, where a comment starts with a space and a `#`. A
 * quoted value can have a comment after it too. A value that continues on
 * the next line isn't read.
 */
const YARN_PATH =
    /^(?:yarnPath|"yarnPath"|'yarnPath')[ \t]*:[ \t]*(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|(.*?))(?:[ \t]+#.*)?[ \t]*$/m;

function yarnPathSetting(settings: string): string | undefined {
    // Without the byte order mark that an editor on Windows may write
    const text =
        settings.charCodeAt(0) === 0xfeff ? settings.slice(1) : settings;
    const match = YARN_PATH.exec(text);
    if (match == null) {
        return undefined;
    }

    const [, doubleQuoted, singleQuoted, plain] = match;
    if (doubleQuoted != null) {
        return unescapeDoubleQuoted(doubleQuoted);
    }

    return singleQuoted == null ? plain : singleQuoted.replaceAll("''", "'");
}

/** What YAML's escapes of one character stand for in double quotes */
const ESCAPES = new Map([
    ['0', '\0'],
    ['a', '\u0007'],
    ['b', '\b'],
    ['t', '\t'],
    ['\t', '\t'],
    ['n', '\n'],
    ['v', '\v'],
    ['f', '\f'],
    ['r', '\r'],
    ['e', '\u001B'],
    [' ', ' '],
    ['"', '"'],
    ['/', '/'],
    ['\\', '\\'],
    ['N', '\u0085'],
    ['_', '\u00A0'],
    ['L', '\u2028'],
    ['P', '\u2029']
]);

/** An escape: of a byte, a UTF-16 code unit, or a code point, by its hex digits, or of one character */
const ESCAPE = /\\(?:x([\dA-Fa-f]{2})|u([\dA-Fa-f]{4})|U([\dA-Fa-f]{8})|(.))/g;

/** A double-quoted scalar's text, with its escapes replaced. Leaves an invalid escape as it is. */
function unescapeDoubleQuoted(text: string): string {
    return text.replaceAll(ESCAPE, replaceEscape);
}

function replaceEscape(
    escape: string,
    byte: string | undefined,
    unit: string | undefined,
    point: string | undefined,
    character: string | undefined
): string {
    const hex = byte ?? unit ?? point;
    if (hex == null) {
        return ESCAPES.get(character ?? '') ?? escape;
    }

    const codePoint = Number.parseInt(hex, 16);

    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : escape;
}
