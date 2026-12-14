import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
    createSandbox,
    installNodeModules,
    installPnp,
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

/** Runs one of the packed package's commands, as a package's script would */
function command(name: string, args: string[], env: NodeJS.ProcessEnv = {}): Result {
    return run(process.execPath, [join(consumer, 'node_modules/.bin', name), ...args], {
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
    succeed('npm', ['pack', '--pack-destination', sandbox], { cwd: directory });

    // As Yarn's `%s.tgz` names it
    const packed = join(sandbox, '@example-incomplete.tgz');
    renameSync(join(sandbox, 'example-incomplete-1.0.0.tgz'), packed);

    return { directory, tarball: packed };
}

const incomplete = createIncompletePackage();

test('the packed package names its build, and holds it without the source', () => {
    const manifest = JSON.parse(
        readFileSync(join(consumer, 'node_modules/@snovader/pack/package.json'), 'utf8')
    ) as { bin: unknown; exports: unknown };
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

test('pack outside a Yarn script runs the yarnPath of the nearest .yarnrc.yml that names one', () => {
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

    const result = evaluate(
        `import { pack } from '@snovader/pack';
        process.chdir(${JSON.stringify(inner)});
        pack('.', ${JSON.stringify(sandbox)});`,
        { PATH: emptyPath, npm_config_user_agent: undefined, npm_execpath: undefined }
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fake yarn pack --out /);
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
            'missingFiles pack readTarball run succeed tarballName\n'
    );
});
