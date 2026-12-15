import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import {
    createSandbox,
    installNodeModules,
    installPnp,
    npm,
    pack,
    run,
    succeed,
    writeJson,
    YARN,
    type Result
} from './consumers.ts';

const sandbox = createSandbox();
const consumer = join(sandbox, 'consumer');
const tarball = pack('@snovader/pack', sandbox);

installNodeModules(consumer, [tarball]);

after(() => rmSync(sandbox, { recursive: true, force: true }));

/** Runs a module in the consumer, which imports the packed package */
function evaluate(script: string, env: NodeJS.ProcessEnv = {}): Result {
    return run(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: consumer,
        env: { ...process.env, SNOVADER_PACKED: undefined, ...env }
    });
}

/** The packed package's installed manifest */
function installedManifest(): { bin: Record<string, string>; exports: unknown } {
    return JSON.parse(
        readFileSync(join(consumer, 'node_modules/@snovader/pack/package.json'), 'utf8')
    ) as { bin: Record<string, string>; exports: unknown };
}

/**
 * Runs one of the packed package's commands with Node, by the file that its
 * manifest names, in the environment that a package's script would give it.
 * On Windows, `node_modules/.bin` has a command as a script for a shell.
 */
function command(name: string, args: string[], env: NodeJS.ProcessEnv = {}): Result {
    const file = join(consumer, 'node_modules/@snovader/pack', installedManifest().bin[name]);

    return run(process.execPath, [file, ...args], {
        cwd: consumer,
        env: { ...process.env, ...env }
    });
}

/**
 * A package whose build wrote `dist/index.js` alone, and its tarball, which
 * npm packs as it is: the manifest names files that it leaves out
 */
function createIncompletePackage(): { directory: string; tarball: string } {
    const directory = join(sandbox, 'incomplete');
    mkdirSync(join(directory, 'dist'), { recursive: true });
    writeFileSync(join(directory, 'dist/index.js'), 'export const answer = 42;\n');
    writeJson(join(directory, 'package.json'), {
        name: '@example/incomplete',
        version: '1.0.0',
        type: 'module',
        files: ['dist'],
        bin: './dist/cli.js',
        exports: {
            '.': { types: './dist/index.d.ts', default: './dist/index.js' },
            './rules/*': './dist/rules/*.js'
        },
        imports: { '#main': './dist/index.js', '#other': 'another-package' }
    });
    const packing = npm(['pack', '--pack-destination', sandbox], { cwd: directory });
    assert.equal(packing.status, 0, packing.stderr);

    // As Yarn's `%s.tgz` names it
    const packed = join(sandbox, '@example-incomplete.tgz');
    renameSync(join(sandbox, 'example-incomplete-1.0.0.tgz'), packed);

    return { directory, tarball: packed };
}

const incomplete = createIncompletePackage();

test('the packed package names its build, and holds it without the source', () => {
    const manifest = installedManifest();
    assert.deepEqual(manifest.bin, {
        'check-tarball': './dist/check-tarball.js',
        'require-yarn': './dist/require-yarn.js'
    });
    assert.deepEqual(manifest.exports, {
        '.': { types: './dist/index.d.ts', default: './dist/index.js' }
    });

    const result = evaluate(
        `import { readTarball } from '@snovader/pack';
        const { manifest, files } = readTarball(${JSON.stringify(tarball)});
        console.log(JSON.stringify([manifest.name, files.filter(file => !file.startsWith('./dist/'))]));`
    );
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [
        '@snovader/pack',
        ['./LICENSE', './README.md', './package.json']
    ]);
});

test('require-yarn passes under Yarn, and fails under npm with the name of the package', () => {
    const underYarn = command('require-yarn', [], {
        npm_config_user_agent: 'yarn/4.18.1 npm/? node/v26.0.0 linux x64',
        npm_package_name: '@example/library'
    });
    assert.equal(underYarn.status, 0, underYarn.stderr);
    assert.equal(underYarn.stderr, '');

    const underNpm = command('require-yarn', [], {
        npm_config_user_agent: 'npm/11.6.0 node/v26.0.0 linux x64 workspaces/false',
        npm_package_name: '@example/library'
    });
    assert.equal(underNpm.status, 1);
    assert.match(underNpm.stderr, /^Pack and publish @example\/library with Yarn/);

    const underNeither = command('require-yarn', [], {
        npm_config_user_agent: undefined,
        npm_package_name: undefined
    });
    assert.equal(underNeither.status, 1);
    assert.match(underNeither.stderr, /^Pack and publish the package with Yarn/);
});

test('check-tarball passes a tarball that holds what its manifest names', () => {
    const result = command('check-tarball', [tarball]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^@snovader\/pack@\d+\.\d+\.\d+: \d+ files, /);
});

test('check-tarball names each file that a manifest names and the tarball leaves out', () => {
    const result = command('check-tarball', [tarball, incomplete.tarball]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /^@snovader\/pack@/);
    assert.equal(
        result.stderr,
        `${incomplete.tarball} leaves out files that its package.json names:\n` +
            '  bin["incomplete"]: ./dist/cli.js\n' +
            '  exports["."]["types"]: ./dist/index.d.ts\n' +
            '  exports["./rules/*"]: ./dist/rules/*.js\n'
    );
});

test('check-tarball without a tarball prints its usage', () => {
    const result = command('check-tarball', []);
    assert.equal(result.status, 2);
    assert.equal(result.stderr, 'Usage: check-tarball <tarball>...\n');
});

test('npm runs a command that a package installs, through npm exec', () => {
    const result = evaluate(
        `import { npm } from '@snovader/pack';
        const result = npm(['exec', '--offline', '--no', '--', 'check-tarball', ${JSON.stringify(tarball)}], { cwd: '.' });
        process.stdout.write(result.stdout);
        process.exitCode = result.status;`
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^@snovader\/pack@\d+\.\d+\.\d+: \d+ files, /);
});

describe(
    'npm on Windows',
    { skip: process.platform === 'win32' && 'npm runs as it is here' },
    () => {
        /**
         * A folder of its own with a Node, as Node's installer for Windows
         * puts node.exe and npm in one, and an npm that runs `cli` if it's
         * given. Returns the Node's path.
         */
        function windowsNode(name: string, cli?: string): string {
            const folder = join(sandbox, name);
            mkdirSync(folder);
            const node = join(folder, 'node');
            symlinkSync(process.execPath, node);
            if (cli != null) {
                const file = join(folder, 'node_modules/npm/bin/npm-cli.js');
                mkdirSync(dirname(file), { recursive: true });
                writeFileSync(file, cli);
            }

            return node;
        }

        /** Runs npm with arguments in the consumer, as on Windows, with a Node */
        function windowsNpm(node: string, args: string[]): Result {
            return evaluate(
                `import { npm } from '@snovader/pack';
                Object.defineProperty(process, 'platform', { value: 'win32' });
                process.execPath = ${JSON.stringify(node)};
                const result = npm(${JSON.stringify(args)}, { cwd: '.' });
                process.stdout.write(result.stdout);`
            );
        }

        test('runs the npm beside Node, with Node, rather than npm.cmd', () => {
            const node = windowsNode(
                'windows-node',
                'console.log(JSON.stringify(process.argv.slice(2)));\n'
            );

            const result = windowsNpm(node, ['exec', '--', 'a command', '"quoted"']);
            assert.equal(result.status, 0, result.stderr);
            assert.deepEqual(JSON.parse(result.stdout), ['exec', '--', 'a command', '"quoted"']);
        });

        test('throws where Node has no npm beside it', () => {
            const node = windowsNode('windows-node-without-npm');

            const result = windowsNpm(node, ['--version']);
            assert.equal(result.status, 1);
            const cli = join(dirname(node), 'node_modules/npm/bin/npm-cli.js');
            assert.ok(
                result.stderr.includes(
                    `npm isn't beside Node, at ${cli}. Windows has npm as npm.cmd`
                ),
                result.stderr
            );
        });
    }
);

test('pack takes the tarball that SNOVADER_PACKED holds, and checks it', () => {
    const script = `import { pack } from '@snovader/pack';
        console.log(pack(${JSON.stringify(incomplete.directory)}, ${JSON.stringify(consumer)}));`;

    const checked = evaluate(script, { SNOVADER_PACKED: sandbox });
    assert.equal(checked.status, 1);
    assert.match(
        checked.stderr,
        /example-incomplete\.tgz leaves out files that its package\.json names/
    );

    const empty = join(sandbox, 'empty');
    mkdirSync(empty);
    const absent = evaluate(script, { SNOVADER_PACKED: empty });
    assert.equal(absent.status, 1);
    assert.match(
        absent.stderr,
        /SNOVADER_PACKED names .*empty, which has no @example-incomplete\.tgz/
    );
});

test('pack refuses a package whose publishConfig exports other subpaths or commands', () => {
    const directory = join(sandbox, 'disagreeing');
    mkdirSync(directory);
    writeJson(join(directory, 'package.json'), {
        name: 'disagreeing',
        bin: { one: './source/one.ts', two: './source/two.ts' },
        exports: { '.': './source/index.ts', './extra': './source/extra.ts' },
        publishConfig: {
            bin: { one: './dist/one.js' },
            exports: { '.': './dist/index.js', './renamed': './dist/renamed.js' }
        }
    });

    const result = evaluate(
        `import { pack } from '@snovader/pack';
        pack(${JSON.stringify(directory)}, ${JSON.stringify(consumer)});`
    );
    assert.equal(result.status, 1);
    assert.match(
        result.stderr,
        new RegExp(
            'package\\.json and its publishConfig disagree:\\n' +
                "  exports has \\./extra, and publishConfig\\.exports doesn't\\n" +
                "  publishConfig\\.exports has \\./renamed, and exports doesn't\\n" +
                "  bin has two, and publishConfig\\.bin doesn't\\n"
        )
    );
});

describe('the Yarn that pack runs', () => {
    // A project whose yarnPath names a Yarn that prints its arguments, in an
    // inner project whose .yarnrc.yml names none
    const outer = join(sandbox, 'yarn-path');
    const inner = join(outer, 'inner');
    mkdirSync(inner, { recursive: true });
    writeFileSync(
        join(outer, 'fake-yarn.cjs'),
        "console.log('fake yarn', ...process.argv.slice(2));\nprocess.exitCode = 1;\n"
    );
    writeFileSync(join(outer, '.yarnrc.yml'), 'yarnPath: "./fake-yarn.cjs"\n');
    writeFileSync(join(inner, '.yarnrc.yml'), 'enableTelemetry: false\n');
    writeJson(join(inner, 'package.json'), { name: 'yarn-path', version: '1.0.0' });
    // Without a yarn on the path, which would read the outer yarnPath itself
    const emptyPath = join(sandbox, 'empty-path');
    mkdirSync(emptyPath);
    // As Yarn names the script that starts it, for a script that it runs
    const underYarn = {
        npm_config_user_agent: 'yarn/4.18.1 npm/? node/v26.0.0 win32 x64',
        npm_execpath: join(sandbox, 'yarn-bin/yarn')
    };

    /** A project whose yarnPath, as `setting` writes it, names a Yarn in `file` */
    function yarnProject(name: string, setting: string, file: string): string {
        const directory = join(sandbox, name);
        mkdirSync(directory);
        writeFileSync(join(directory, file), "console.log('fake yarn');\nprocess.exitCode = 1;\n");
        writeFileSync(join(directory, '.yarnrc.yml'), `${setting}\nenableTelemetry: false\n`);
        writeJson(join(directory, 'package.json'), { name, version: '1.0.0' });

        return directory;
    }

    interface PackOptions {
        env?: NodeJS.ProcessEnv;
        windows?: boolean;
        /** The working directory: the package's by default */
        from?: string;
    }

    /** Packs the package in a directory, outside a Yarn script by default */
    function packIn(directory: string, options: PackOptions = {}): Result {
        const platform = options.windows
            ? "Object.defineProperty(process, 'platform', { value: 'win32' });"
            : '';
        const env = options.env ?? { npm_config_user_agent: undefined, npm_execpath: undefined };

        return evaluate(
            `import { pack } from '@snovader/pack';
            ${platform}
            process.chdir(${JSON.stringify(options.from ?? directory)});
            pack(${JSON.stringify(directory)}, ${JSON.stringify(sandbox)});`,
            { PATH: emptyPath, ...env }
        );
    }

    test('outside a Yarn script, it is the yarnPath of the nearest .yarnrc.yml that names one', () => {
        const result = packIn(inner);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /fake yarn pack --out /);
    });

    test('a yarnPath is read as Yarn reads it, as YAML allows it to be written', () => {
        // Each as Yarn 4.18.1 runs the file
        const settings = [
            ['plain-comment', 'yarnPath: ./fake-yarn.cjs # pinned', 'fake-yarn.cjs'],
            ['plain-hash', 'yarnPath: ./fake#yarn.cjs', 'fake#yarn.cjs'],
            ['double-quoted', 'yarnPath: "./fake yarn.cjs" # pinned', 'fake yarn.cjs'],
            ['single-quoted', "yarnPath: './it''s yarn.cjs'", "it's yarn.cjs"],
            ['byte-order-mark', '\uFEFFyarnPath: ./fake-yarn.cjs', 'fake-yarn.cjs'],
            ['double-quoted-key', '"yarnPath": ./fake-yarn.cjs', 'fake-yarn.cjs'],
            ['single-quoted-key', "'yarnPath' : ./fake-yarn.cjs", 'fake-yarn.cjs'],
            ['escapes', String.raw`yarnPath: "./\x41\u0020\U0001F600\_.cjs"`, 'A 😀\u00A0.cjs']
        ];
        for (const [name, setting, file] of settings) {
            const result = packIn(yarnProject(`yarn-path-${name}`, setting, file));
            assert.equal(result.status, 1);
            assert.match(result.stderr, /fake yarn\n/, `${setting}\n${result.stderr}`);
        }
    });

    test("on Windows, it is the yarnPath under a Yarn script too, rather than Yarn's shell script", () => {
        const result = packIn(inner, { env: underYarn, windows: true });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /fake yarn pack --out /);
    });

    test("on Windows, it is the package's yarnPath, from a working directory that names none", () => {
        const elsewhere = join(sandbox, 'elsewhere');
        mkdirSync(elsewhere);

        const result = packIn(inner, { env: underYarn, windows: true, from: elsewhere });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /fake yarn pack --out /);
    });

    test('on Windows, without a yarnPath, pack throws', () => {
        const directory = join(sandbox, 'no-yarn-path');
        mkdirSync(directory);
        writeJson(join(directory, 'package.json'), { name: 'no-yarn-path', version: '1.0.0' });

        const result = packIn(directory, { env: underYarn, windows: true });
        assert.equal(result.status, 1);
        assert.match(
            result.stderr,
            /No \.yarnrc\.yml in .*no-yarn-path, .*no-yarn-path, or above names a yarnPath\./
        );
    });
});

test('a Yarn PnP project that installPnp creates imports the packed package', () => {
    const directory = join(sandbox, 'pnp-consumer');
    installPnp(directory, { dependencies: { '@snovader/pack': `file:${tarball}` } });

    const names = succeed(
        process.execPath,
        [
            YARN,
            'node',
            '--input-type=module',
            '--eval',
            "console.log(Object.keys(await import('@snovader/pack')).sort().join(' '));"
        ],
        { cwd: directory }
    );
    assert.equal(
        names,
        'PACKED_VARIABLE checkPublishConfig checkTarball installNodeModules installPnp ' +
            'missingFiles npm pack readTarball run succeed tarballName\n'
    );
});
