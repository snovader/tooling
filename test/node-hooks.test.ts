import assert from 'node:assert/strict';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
    atInstalledVersion,
    createSandbox,
    installNodeModules,
    installPnp,
    npm,
    pack,
    run,
    succeed,
    ROOT,
    YARN,
    type Options,
    type Result
} from './consumers.ts';

/** A file's text, its bytes, or an object to write as JSON */
type Content = string | Buffer | object;

/** A case for the PnP resolve hook, which `pathProbe` runs */
interface PathProbe {
    windows: boolean;
    files: Record<string, unknown>;
    specifier: string;
    parentURL: string;
    /** `['node', 'import']` unless given */
    conditions?: string[];
}

interface PathCase {
    name: string;
    probe: PathProbe;
    expected: unknown;
}

const packageDirectory = join(ROOT, 'packages/node-hooks');
const register = '@snovader/node-hooks/register';
const entryPoints = ['register', 'typescript', 'bytes', 'cache', 'pnp', 'package-map'];
const protectorInvalidation = /Invalidating protector cell ArrayBufferDetaching/;

const sandbox = createSandbox();
const consumer = join(sandbox, 'consumer');
// Yarn packs the exports of publishConfig, which name the build
const tarball = pack('@snovader/node-hooks', sandbox);
installNodeModules(consumer, [tarball]);

after(() => rmSync(sandbox, { recursive: true, force: true }));

/** Runs Node in the consumer, unless told another directory */
function node(args: string[], options: Partial<Options> = {}): Result {
    return run(process.execPath, args, { cwd: consumer, ...options });
}

/** Runs Node, which has to succeed, and parses the JSON that it prints */
function nodeJson(args: string[], options: Partial<Options> = {}): unknown {
    return JSON.parse(succeed(process.execPath, args, { cwd: consumer, ...options }));
}

/** Writes files by path, with objects as JSON and buffers as bytes */
function writeFiles(directory: string, files: Record<string, Content>): void {
    for (const [path, content] of Object.entries(files)) {
        const file = join(directory, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(
            file,
            typeof content === 'string' || Buffer.isBuffer(content)
                ? content
                : `${JSON.stringify(content, null, 4)}\n`
        );
    }
}

/** A module of typed functions, larger than amaro's initial memory */
function largeModule(functionCount: number, exportKeyword = 'export '): string {
    const functions = Array.from(
        { length: functionCount },
        (_, index) =>
            `${exportKeyword}function scale${index}(value: number, factor: number): number {\n    return value * factor + ${index};\n}\n`
    );
    return functions.join('\n');
}

function assertProtectorIntact(result: Result): void {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /loaded/);
    assert.doesNotMatch(result.stdout + result.stderr, protectorInvalidation);
}

test('the packed package exports each hook from its build, with types', () => {
    const installed = realpathSync(join(consumer, 'node_modules/@snovader/node-hooks'));
    const { exports } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as {
        exports: unknown;
    };
    assert.deepEqual(
        exports,
        Object.fromEntries(
            entryPoints.map(name => [
                `./${name}`,
                { types: `./dist/${name}.d.ts`, default: `./dist/${name}.js` }
            ])
        )
    );
    // Each entry point is one bundled module, with no chunks or internal
    // modules beside it, so that importing it loads one file
    assert.deepEqual(
        readdirSync(join(installed, 'dist')).sort(),
        entryPoints.flatMap(name => [`${name}.d.ts`, `${name}.js`]).sort()
    );
    assert.ok(!existsSync(join(installed, 'source')));

    writeFiles(consumer, {
        'entries/resolve.mjs': `const names = ${JSON.stringify(entryPoints)};
console.log(JSON.stringify(names.map(name => import.meta.resolve(\`@snovader/node-hooks/\${name}\`))));
`
    });
    const resolved = nodeJson(['entries/resolve.mjs']) as string[];
    for (const [index, name] of entryPoints.entries()) {
        assert.equal(resolved[index], pathToFileURL(join(installed, `dist/${name}.js`)).href);
    }
});

test('packing with npm fails, as npm would keep the exports that name the source', () => {
    // npm keeps a user agent that it inherits, as from Yarn running the tests
    const env = { ...process.env };
    delete env.npm_config_user_agent;
    const result = npm(['pack', '--pack-destination', sandbox], {
        cwd: packageDirectory,
        env
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Pack and publish @snovader\/node-hooks with Yarn/);
    assert.ok(!readdirSync(sandbox).some(file => file.startsWith('snovader-node-hooks-')));
});

test('register loads TypeScript as ES modules and CommonJS by package type and extension', () => {
    writeFiles(consumer, {
        'formats/module/package.json': { type: 'module' },
        'formats/module/value.ts':
            "interface Named {\n    name: string;\n}\n\nconst value: Named = { name: 'module' };\nexport default value.name;\n",
        'formats/commonjs/package.json': { type: 'commonjs' },
        'formats/commonjs/value.ts': "const name: string = 'commonjs';\nmodule.exports = name;\n",
        'formats/untyped/package.json': {},
        'formats/untyped/value.ts': "export default 'untyped' as string;\n",
        'formats/value.mts': "export default 'mts' as string;\n",
        'formats/value.cts': "const name: string = 'cts';\nmodule.exports = name;\n",
        'formats/entry.ts': `import { createRequire } from 'node:module';
import moduleValue from './module/value.ts';
import commonjsValue from './commonjs/value.ts';
import untypedValue from './untyped/value.ts';
import mtsValue from './value.mts';
import ctsValue from './value.cts';

const require = createRequire(import.meta.url);
const required: string[] = [require('./commonjs/value.ts'), require('./value.cts')];
const imported: string[] = [moduleValue, commonjsValue, untypedValue, mtsValue, ctsValue];
console.log(JSON.stringify({ imported, required }));
`
    });

    assert.deepEqual(nodeJson(['--import', register, 'formats/entry.ts']), {
        imported: ['module', 'commonjs', 'untyped', 'mts', 'cts'],
        required: ['commonjs', 'cts']
    });
});

test('register loads TypeScript inside node_modules, which Node refuses', () => {
    writeFiles(consumer, {
        'packaged/node_modules/typed/package.json': {
            name: 'typed',
            type: 'module',
            exports: './index.ts'
        },
        'packaged/node_modules/typed/index.ts': "export const source: string = 'package';\n",
        'packaged/entry.mjs':
            "import { source } from 'typed';\n\nconsole.log(JSON.stringify(source));\n"
    });

    assert.equal(nodeJson(['--import', register, 'packaged/entry.mjs']), 'package');

    const stripped = node(['packaged/entry.mjs']);
    assert.notEqual(stripped.status, 0);
    assert.match(stripped.stderr, /ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/);
});

test('register keeps an import of only inline types for its side effects, as Node does', () => {
    writeFiles(consumer, {
        'imports/registry.ts':
            'export interface Shape {\n    width: number;\n}\n\n(globalThis as { registered?: boolean }).registered = true;\n',
        'imports/entry.ts': `import { type Shape } from './registry.ts';

const shape: Shape = { width: 2 };
const { registered } = globalThis as { registered?: boolean };
console.log(JSON.stringify({ registered, width: shape.width }));
`
    });

    const hooked = nodeJson(['--import', register, 'imports/entry.ts']);
    assert.deepEqual(hooked, { registered: true, width: 2 });
    assert.deepEqual(nodeJson(['imports/entry.ts']), hooked);
});

test('register compiles TypeScript that Node only strips, such as enums', () => {
    writeFiles(consumer, {
        'enums/entry.ts':
            'enum Direction {\n    Up = 1,\n    Down\n}\n\nconsole.log(JSON.stringify(Direction.Down));\n'
    });

    assert.equal(nodeJson(['--import', register, 'enums/entry.ts']), 2);
});

test('register leaves the ArrayBufferDetaching protector intact for a large module', () => {
    const source = `${largeModule(150)}\nconsole.log('loaded');\n`;
    assert.ok(source.length > 8000);
    writeFiles(consumer, { 'protector/large.ts': source });

    assertProtectorIntact(
        node(['--trace-protector-invalidation', '--import', register, 'protector/large.ts'])
    );

    // The same module through Node's own stripping shows that it's large enough
    const stripped = node(['--trace-protector-invalidation', 'protector/large.ts']);
    assert.equal(stripped.status, 0, stripped.stderr);
    assert.match(
        stripped.stdout,
        protectorInvalidation,
        "Node's type stripping no longer invalidates the protector"
    );
});

test('register leaves the protector intact for large CommonJS that is required, or imported without Node stripping', () => {
    writeFiles(consumer, {
        'protector/large.cts': `${largeModule(150, '')}\nmodule.exports = { scale0 };\n`,
        'protector/require.cjs': "require('./large.cts');\nconsole.log('loaded');\n",
        'protector/import.mjs': "await import('./large.cts');\nconsole.log('loaded');\n"
    });

    assertProtectorIntact(
        node(['--trace-protector-invalidation', '--import', register, 'protector/require.cjs'])
    );
    assertProtectorIntact(
        node([
            '--no-strip-types',
            '--trace-protector-invalidation',
            '--import',
            register,
            'protector/import.mjs'
        ])
    );
});

test('register maps stack traces to TypeScript lines with --enable-source-maps', () => {
    writeFiles(consumer, {
        'maps/thrower.ts': `interface Shape {
    width: number;
}

export function fail(shape: Shape): never {
    throw new Error(\`width \${shape.width}\`);
}
`,
        'maps/entry.ts':
            "import { fail } from './thrower.ts';\n\ntry {\n    fail({ width: 1 });\n} catch (error) {\n    console.log((error as Error).stack);\n}\n"
    });

    const stack = succeed(
        process.execPath,
        ['--enable-source-maps', '--import', register, 'maps/entry.ts'],
        { cwd: consumer }
    );
    assert.match(stack, /thrower\.ts:6:11/);
    assert.match(stack, /entry\.ts:4:5/);
});

test('TypeScript hook strips the TypeScript that the next hook loads, and leaves its JavaScript as it is', () => {
    writeFiles(consumer, {
        // Registered before the TypeScript hook, so that it runs after it
        'next-load/register.mjs': `import { registerHooks } from 'node:module';
import { load } from '@snovader/node-hooks/typescript';

registerHooks({
    load(url, context, nextLoad) {
        if (url.endsWith('/generated.ts')) {
            const source = "export function label(): string {\\n    return 'generated';\\n}\\n";
            return { format: 'module-typescript', source, shortCircuit: true };
        }
        if (url.endsWith('/compiled.ts')) {
            const source = "export function label() {\\n    return 'compiled';\\n}\\n";
            return { format: 'module', source, shortCircuit: true };
        }
        return nextLoad(url, context);
    }
});
registerHooks({ load });
`,
        'next-load/generated.ts': 'export const label: string = "on disk";\n',
        'next-load/compiled.ts': 'export const label: string = "on disk";\n',
        'next-load/entry.ts': `import { label as generated } from './generated.ts';
import { label as compiled } from './compiled.ts';

console.log(JSON.stringify({
    values: [generated(), compiled()],
    // oxc prints its output anew, with double quotes
    sources: [generated.toString(), compiled.toString()]
}));
`
    });

    assert.deepEqual(
        nodeJson([
            '--no-strip-types',
            '--import',
            './next-load/register.mjs',
            'next-load/entry.ts'
        ]),
        {
            values: ['generated', 'compiled'],
            sources: [
                'function label() {\n\treturn "generated";\n}',
                "function label() {\n    return 'compiled';\n}"
            ]
        }
    );
});

const thrower = `interface Shape {
    width: number;
}

export function fail(shape: Shape): never {
    throw new Error(\`width \${shape.width}\`);
}
`;
const throwerLineCount = thrower.split('\n').length;

/**
 * Runs a module whose source the next hook prepends two lines to, and
 * appends a source map to, which `map` writes from the module's `url`, and
 * returns what it prints: a line that the prepended code sets, and the stack
 * of an error that the module throws at its line 6, and then the map that
 * Node read of it, after `map `. The map's comment starts with `comment`,
 * and `after` follows it.
 */
interface NextMapOptions {
    comment?: string;
    after?: string;
}

function stackThroughNextMap(
    directory: string,
    map: string,
    {
        comment = '//# sourceMappingURL=data:application/json;base64,',
        after = '\n'
    }: NextMapOptions = {}
): string {
    writeFiles(consumer, {
        [`${directory}/register.mjs`]: `import { registerHooks } from 'node:module';
import { load } from '@snovader/node-hooks/typescript';

registerHooks({
    load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (!url.endsWith('/thrower.ts')) {
            return loaded;
        }

        const map = ${map};
        const encoded = Buffer.from(JSON.stringify(map)).toString('base64');
        const source = \`export const added: number = 1;\\nexport const lines: number = 2;\\n\${loaded.source}\\n${comment}\${encoded}${JSON.stringify(after).slice(1, -1)}\`;
        return { ...loaded, source };
    }
});
registerHooks({ load });
`,
        [`${directory}/thrower.ts`]: thrower,
        [`${directory}/entry.ts`]:
            "import { added, fail } from './thrower.ts';\n\nconsole.log(`added ${added}`);\ntry {\n    fail({ width: 1 });\n} catch (error) {\n    console.log((error as Error).stack);\n}\n\nconst { findSourceMap } = await import('node:module');\nconst { payload } = findSourceMap(new URL('./thrower.ts', import.meta.url).href)!;\nconsole.log(`map ${JSON.stringify(payload)}`);\n"
    });

    const output = succeed(
        process.execPath,
        [
            '--enable-source-maps',
            '--no-strip-types',
            '--import',
            `./${directory}/register.mjs`,
            `${directory}/entry.ts`
        ],
        { cwd: consumer }
    );
    assert.match(output, /^added 1$/m);
    assert.match(output, /entry\.ts:5:5/);
    return output;
}

test('TypeScript hook maps stack traces through a source map that the next hook appends', () => {
    // Each line after the two prepended ones maps to the line two above it
    const mappings = `;;AAAA${';AACA'.repeat(throwerLineCount - 1)}`;
    const output = stackThroughNextMap(
        'next-map',
        `{ version: 3, sources: [url], names: [], mappings: ${JSON.stringify(mappings)} }`
    );

    assert.match(output, /thrower\.ts:6:\d+/);
});

test("TypeScript hook keeps the names, contents and sourceRoot of the next hook's map", () => {
    // Each line after the two prepended ones maps to the line two above it,
    // with the name `fail`
    const mappings = `;;AAAAA${';AACAA'.repeat(throwerLineCount - 1)}`;
    const output = stackThroughNextMap(
        'next-map-names',
        `{ version: 3, sources: ['thrower.ts'], sourcesContent: ['original'], sourceRoot: 'lib/', names: ['fail'], mappings: ${JSON.stringify(mappings)} }`
    );

    // Node resolves the sources against the sourceRoot and the module's URL
    assert.match(output, /next-map-names\/lib\/thrower\.ts:6:\d+/);
    const { sources, sourcesContent, names } = JSON.parse(/^map (.*)$/m.exec(output)![1]) as {
        sources: string[];
        sourcesContent: string[];
        names: string[];
    };
    assert.equal(sources.length, 1);
    assert.match(sources[0], /^file:.*\/next-map-names\/lib\/thrower\.ts$/);
    assert.deepEqual({ sourcesContent, names }, { sourcesContent: ['original'], names: ['fail'] });
});

test('TypeScript hook maps stack traces through an index map of sections that the next hook appends', () => {
    // The module's first three lines in one section, and the rest in another
    const first = 'AAAA;AACA;AACA';
    const rest = `AAGA${';AACA'.repeat(throwerLineCount - 4)}`;
    const output = stackThroughNextMap(
        'next-index-map',
        `{ version: 3, sections: [
            { offset: { line: 2, column: 0 }, map: { version: 3, sources: [url], names: [], mappings: '${first}' } },
            { offset: { line: 5, column: 0 }, map: { version: 3, sources: [url], names: [], mappings: '${rest}' } }
        ] }`
    );

    assert.match(output, /thrower\.ts:6:\d+/);
});

test('TypeScript hook maps through a map with a charset, followed by whitespace', () => {
    const mappings = `;;AAAA${';AACA'.repeat(throwerLineCount - 1)}`;
    const output = stackThroughNextMap(
        'next-map-charset',
        `{ version: 3, sources: [url], names: [], mappings: ${JSON.stringify(mappings)} }`,
        {
            comment: '//# sourceMappingURL=data:application/json;charset=utf-8;base64,',
            after: '\r\n\t \r\n'
        }
    );

    assert.match(output, /thrower\.ts:6:\d+/);
});

test('TypeScript hook leaves an inline map that code follows, and maps to the code as the next hook gives it', () => {
    const mappings = `;;AAAA${';AACA'.repeat(throwerLineCount - 1)}`;
    const output = stackThroughNextMap(
        'next-map-before-code',
        `{ version: 3, sources: [url], names: [], mappings: ${JSON.stringify(mappings)} }`,
        { after: '\nexport const later: number = 3;\n' }
    );

    // The hook's own map comes last, which Node reads
    assert.match(output, /thrower\.ts:8:\d+/);
});

test('TypeScript hook drops an inline map that is not a source map, and maps to the code as the next hook gives it', () => {
    const output = stackThroughNextMap('next-invalid-map', '{ version: 3 }');

    // Two lines below where it's written, past the prepended lines
    assert.match(output, /thrower\.ts:8:\d+/);
});

test('register fails a module with invalid syntax with a SyntaxError and a code frame', () => {
    writeFiles(consumer, {
        'errors/invalid.ts': 'export const width: number = ;\n',
        'errors/entry.mjs': `try {
    await import('./invalid.ts');
} catch (error) {
    console.log(JSON.stringify({ name: error.name, message: error.message }));
}
`
    });

    const { name, message } = nodeJson(['--import', register, 'errors/entry.mjs']) as {
        name: string;
        message: string;
    };
    assert.equal(name, 'SyntaxError');
    assert.match(message, /Unexpected token/);
    assert.match(message, /invalid\.ts:1:/);
});

test('register loads TypeScript from paths that URLs percent-encode', () => {
    writeFiles(consumer, {
        'paths/with space/åäö/value.ts': "export default 'encoded' as string;\n",
        'paths/entry.ts':
            "import value from './with space/åäö/value.ts';\n\nconsole.log(JSON.stringify(value));\n"
    });

    assert.equal(nodeJson(['--import', register, 'paths/entry.ts']), 'encoded');
});

test('JSX options compile .tsx files, which register leaves to Node', () => {
    writeFiles(consumer, {
        'jsx/register.mjs': `import { registerHooks } from 'node:module';
import { createLoadHook } from '@snovader/node-hooks/typescript';

registerHooks({ load: createLoadHook({ jsx: { runtime: 'classic', pragma: 'h' } }) });
`,
        'jsx/view.tsx': `function h(type: string, props: object | null, ...children: unknown[]) {
    return { type, props, children };
}

export const view = <p title="greeting">{'hello'}</p>;
`,
        'jsx/entry.mjs':
            "const { view } = await import('./view.tsx');\nconsole.log(JSON.stringify(view));\n"
    });

    assert.deepEqual(nodeJson(['--import', './jsx/register.mjs', 'jsx/entry.mjs']), {
        type: 'p',
        props: { title: 'greeting' },
        children: ['hello']
    });

    const unhandled = node(['--import', register, 'jsx/entry.mjs']);
    assert.notEqual(unhandled.status, 0);
    assert.match(unhandled.stderr, /ERR_UNKNOWN_FILE_EXTENSION/);
});

test('bytes hook imports a file as a Uint8Array of its contents', () => {
    writeFiles(consumer, {
        'bytes/data files/blob.bin': Buffer.from([0, 255, 10, 13, 128]),
        'bytes/register.mjs': `import { registerHooks } from 'node:module';
import { load } from '@snovader/node-hooks/bytes';

registerHooks({ load });
`,
        'bytes/entry.mjs': `import bytes from './data files/blob.bin' with { type: 'bytes' };
import again from './data files/blob.bin' with { type: 'bytes' };

console.log(JSON.stringify({
    isUint8Array: bytes instanceof Uint8Array,
    values: [...bytes],
    same: bytes === again
}));
`
    });

    assert.deepEqual(nodeJson(['--import', './bytes/register.mjs', 'bytes/entry.mjs']), {
        isUint8Array: true,
        values: [0, 255, 10, 13, 128],
        same: true
    });
});

test('bytes hook loads a module that imports bytes with require() and import()', () => {
    writeFiles(consumer, {
        'bytes/blob.bin': Buffer.from([1, 2, 3]),
        'bytes/length.mjs': `import bytes from './blob.bin' with { type: 'bytes' };

export default bytes.length;
`,
        'bytes/require.cjs': `const required = require('./length.mjs').default;

import('./blob.bin', { with: { type: 'bytes' } }).then(({ default: bytes }) => {
    console.log(JSON.stringify({ required, imported: [...bytes] }));
});
`
    });

    // A wrapper with a top-level await fails here with ERR_REQUIRE_ASYNC_MODULE
    assert.deepEqual(nodeJson(['--import', './bytes/register.mjs', 'bytes/require.cjs']), {
        required: 3,
        imported: [1, 2, 3]
    });
});

test("bytes hook gives each file a plain Uint8Array over a buffer of the file's size", () => {
    // Node reads a file of a few kilobytes into the pool that its buffers share
    const sizes = [0, 5, 5000, 70_000];
    writeFiles(consumer, {
        ...Object.fromEntries(
            sizes.map(size => [`bytes/sizes/${size}.bin`, Buffer.alloc(size, 7)])
        ),
        'bytes/sizes.mjs': `const sizes = ${JSON.stringify(sizes)};
const described = [];

for (const size of sizes) {
    const { default: bytes } = await import(\`./sizes/\${size}.bin\`, { with: { type: 'bytes' } });
    described.push({
        plain: Object.getPrototypeOf(bytes) === Uint8Array.prototype,
        length: bytes.length,
        bufferLength: bytes.buffer.byteLength,
        offset: bytes.byteOffset,
        filled: bytes.every(value => value === 7)
    });
}

console.log(JSON.stringify(described));
`
    });

    assert.deepEqual(
        nodeJson(['--import', './bytes/register.mjs', 'bytes/sizes.mjs']),
        sizes.map(size => ({
            plain: true,
            length: size,
            bufferLength: size,
            offset: 0,
            filled: true
        }))
    );
});

test('bytes hook reads files whose names need escaping in a URL or in source', () => {
    const names = [
        'sp ace.bin',
        'qu\'o"te.bin',
        'ha#sh.bin',
        'per%cent.bin',
        'per%20cent.bin',
        'tick`${x}.bin',
        'ünï✓.bin'
    ];
    writeFiles(consumer, {
        ...Object.fromEntries(names.map(name => [`bytes/names/${name}`, `named ${name}`])),
        'bytes/names.mjs': `import { pathToFileURL } from 'node:url';

const names = ${JSON.stringify(names)};
const texts = [];

for (const name of names) {
    const { href } = pathToFileURL(\`bytes/names/\${name}\`);
    const { default: bytes } = await import(href, { with: { type: 'bytes' } });
    texts.push(new TextDecoder().decode(bytes));
}

console.log(JSON.stringify(texts));
`
    });

    assert.deepEqual(
        nodeJson(['--import', './bytes/register.mjs', 'bytes/names.mjs']),
        names.map(name => `named ${name}`)
    );
});

test('bytes hook loads a file as bytes beside the same file as a module', () => {
    const moduleSource = "export default 'evaluated';\n";
    const jsonSource = '{ "key": "value" }\n';
    writeFiles(consumer, {
        'bytes/both/module.mjs': moduleSource,
        'bytes/both/data.json': jsonSource,
        'bytes/both/entry.mjs': `import moduleBytes from './module.mjs' with { type: 'bytes' };
import evaluated from './module.mjs';
import data from './data.json' with { type: 'json' };
import dataBytes from './data.json' with { type: 'bytes' };

const decoder = new TextDecoder();
console.log(JSON.stringify({
    evaluated,
    moduleSource: decoder.decode(moduleBytes),
    data,
    jsonSource: decoder.decode(dataBytes)
}));
`
    });

    assert.deepEqual(nodeJson(['--import', './bytes/register.mjs', 'bytes/both/entry.mjs']), {
        evaluated: 'evaluated',
        moduleSource,
        data: { key: 'value' },
        jsonSource
    });
});

test("bytes hook leaves a missing file to Node's resolution, which reports it", () => {
    writeFiles(consumer, {
        'bytes/missing.mjs': "import bytes from './missing.bin' with { type: 'bytes' };\n"
    });

    const result = node(['--import', './bytes/register.mjs', 'bytes/missing.mjs']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ERR_MODULE_NOT_FOUND/);
    assert.match(result.stderr, /missing\.bin/);
});

/**
 * Runs the PnP resolve hook on Windows or POSIX paths on any platform. The
 * hooks choose by `process.platform`, which the probe sets before importing
 * them. Drives and UNC shares don't exist everywhere, so the probe replaces
 * fs with the case's files and prints the package.json paths the hook reads.
 */
const pathProbe = `import fs from 'node:fs';

const { windows, files, specifier, parentURL, conditions } = JSON.parse(process.argv[2]);

if (windows !== (process.platform === 'win32')) {
    Object.defineProperty(process, 'platform', { value: windows ? 'win32' : 'linux' });
}
const { resolve } = await import('@snovader/node-hooks/pnp');

const reads = [];
// Bytes without an encoding, as fs gives them
fs.readFileSync = (path, encoding) => {
    reads.push(path);
    if (!Object.hasOwn(files, path)) {
        throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
    }
    const text = JSON.stringify(files[path]);
    return encoding ? text : Buffer.from(text);
};
// A path above a file is a directory
fs.statSync = path => {
    if (Object.hasOwn(files, path)) {
        return { isFile: () => true, isDirectory: () => false };
    }
    if (Object.keys(files).some(file => file.startsWith(\`\${path}/\`))) {
        return { isFile: () => false, isDirectory: () => true };
    }
    return undefined;
};

try {
    const context = { parentURL, conditions: conditions ?? ['node', 'import'] };
    const { url, format } = resolve(specifier, context, () => ({ url: 'next' }));
    console.log(JSON.stringify({ url, format, reads }));
} catch (error) {
    console.log(JSON.stringify({ error: error.code, reads }));
}
`;

function probePaths(probeCase: PathProbe): unknown {
    writeFiles(consumer, { 'platform-paths/probe.mjs': pathProbe });
    return nodeJson(['platform-paths/probe.mjs', JSON.stringify(probeCase)]);
}

// A relative path such as package.json would read the working directory's
const workingDirectoryPackage = { 'package.json': { type: 'module' } };

const pathCases: PathCase[] = [
    {
        name: 'Windows paths: PnP resolve reads package.json up to the drive root, not the working directory',
        probe: {
            windows: true,
            files: { ...workingDirectoryPackage, 'C:/outside/b.js': '' },
            specifier: './b.js',
            parentURL: 'file:///C:/outside/a.js'
        },
        expected: {
            url: 'file:///C:/outside/b.js',
            format: 'commonjs',
            reads: ['C:/outside/package.json', 'C:/package.json']
        }
    },
    {
        name: "Windows paths: PnP resolve reads package.json up to a UNC share's root, not the working directory",
        probe: {
            windows: true,
            files: { ...workingDirectoryPackage, '//server/share/dir/b.js': '' },
            specifier: './b.js',
            parentURL: 'file://server/share/dir/a.js'
        },
        expected: {
            url: 'file://server/share/dir/b.js',
            format: 'commonjs',
            reads: ['//server/share/dir/package.json', '//server/share/package.json']
        }
    },
    {
        name: 'Windows paths: PnP resolve rejects a file URL without a drive, as Node does',
        probe: {
            windows: true,
            files: workingDirectoryPackage,
            specifier: './b.js',
            parentURL: 'file:///outside/a.js'
        },
        expected: { error: 'ERR_INVALID_FILE_URL_PATH', reads: [] }
    },
    {
        name: 'Windows paths: PnP resolve finds a file without an extension for require() on a UNC share',
        probe: {
            windows: true,
            files: {
                '//server/share/project/package.json': { type: 'commonjs' },
                '//server/share/project/value.js': ''
            },
            specifier: './value',
            parentURL: 'file://server/share/project/a.js',
            conditions: ['node', 'require']
        },
        // A require() leaves the format to the load, which reads the scope
        expected: { url: 'file://server/share/project/value.js', reads: [] }
    },
    {
        name: "Windows paths: PnP resolve finds a directory's main for require() on a UNC share",
        probe: {
            windows: true,
            files: {
                '//server/share/project/lib/package.json': { main: '../src/main' },
                '//server/share/project/src/main.js': ''
            },
            specifier: '/project/lib',
            parentURL: 'file://server/share/project/a.js',
            conditions: ['node', 'require']
        },
        expected: {
            url: 'file://server/share/project/src/main.js',
            reads: ['//server/share/project/lib/package.json']
        }
    },
    {
        name: 'Windows paths: PnP resolve finds a file without an extension for require() in a percent-encoded drive path',
        probe: {
            windows: true,
            files: {
                'C:/with space/package.json': { type: 'commonjs' },
                'C:/with space/value.json': ''
            },
            specifier: './value',
            parentURL: 'file:///C:/with%20space/a.js',
            conditions: ['node', 'require']
        },
        expected: { url: 'file:///C:/with%20space/value.json', reads: [] }
    },
    {
        name: 'Windows paths: PnP resolve imports a file by its exact path, without trying extensions',
        probe: {
            windows: true,
            files: {
                'C:/project/package.json': { type: 'commonjs' },
                'C:/project/value.ts': ''
            },
            specifier: './value',
            parentURL: 'file:///C:/project/a.js'
        },
        expected: { error: 'ERR_MODULE_NOT_FOUND', reads: [] }
    },
    {
        name: 'POSIX paths: PnP resolve keeps a first directory named like a Windows drive',
        probe: {
            windows: false,
            files: { ...workingDirectoryPackage, '/C:/outside/b.js': '' },
            specifier: './b.js',
            parentURL: 'file:///C:/outside/a.js'
        },
        expected: {
            url: 'file:///C:/outside/b.js',
            format: 'commonjs',
            reads: ['/C:/outside/package.json', '/C:/package.json', '/package.json']
        }
    },
    {
        name: 'POSIX paths: PnP resolve keeps backslashes in directory names',
        probe: {
            windows: false,
            files: { '/project/back\\slash/value.js': '' },
            specifier: './value.js',
            parentURL: 'file:///project/back%5Cslash/a.js'
        },
        expected: {
            url: 'file:///project/back%5Cslash/value.js',
            format: 'commonjs',
            reads: ['/project/back\\slash/package.json', '/project/package.json', '/package.json']
        }
    },
    {
        name: 'PnP resolve passes a URL specifier to the next hook, without reading package.json',
        probe: {
            windows: false,
            files: workingDirectoryPackage,
            specifier: 'data:text/javascript,export default 1',
            parentURL: 'file:///project/a.js'
        },
        expected: { url: 'next', reads: [] }
    },
    {
        name: 'POSIX paths: PnP resolve rejects a file URL with a host, as Node does',
        probe: {
            windows: false,
            files: workingDirectoryPackage,
            specifier: './b.js',
            parentURL: 'file://server/share/dir/a.js'
        },
        expected: { error: 'ERR_INVALID_FILE_URL_HOST', reads: [] }
    }
];

for (const { name, probe, expected } of pathCases) {
    test(name, () => assert.deepEqual(probePaths(probe), expected));
}

test('cache hook keeps resolutions apart by directory and conditions', () => {
    writeFiles(consumer, {
        'cache/register.mjs': `import { registerHooks } from 'node:module';
import * as cache from '@snovader/node-hooks/cache';
import * as typescript from '@snovader/node-hooks/typescript';

registerHooks({ load: typescript.load });
registerHooks({ resolve: cache.resolve });
`,
        'cache/one/value.ts': "export default 'one' as string;\n",
        'cache/one/read.ts': "export { default } from './value.ts';\n",
        'cache/two/value.ts': "export default 'two' as string;\n",
        'cache/two/read.ts': "export { default } from './value.ts';\n",
        'cache/node_modules/dual/package.json': {
            name: 'dual',
            exports: { import: './esm.mjs', require: './cjs.cjs' }
        },
        'cache/node_modules/dual/esm.mjs': "export default 'import';\n",
        'cache/node_modules/dual/cjs.cjs': "module.exports = 'require';\n",
        'cache/entry.ts': `import { readFileSync } from 'fs';
import { createRequire } from 'node:module';
import imported from 'dual';
import one from './one/read.ts';
import two from './two/read.ts';

const required: string = createRequire(import.meta.url)('dual');
console.log(JSON.stringify({
    values: [one, two],
    dual: [imported, required],
    builtin: typeof readFileSync
}));
`
    });

    assert.deepEqual(nodeJson(['--import', './cache/register.mjs', 'cache/entry.ts']), {
        values: ['one', 'two'],
        dual: ['import', 'require'],
        builtin: 'function'
    });
});

test('cache hook remembers what the next hooks resolve, and leaves the hooks before it to change their answers', () => {
    // A hook that redirects a module, or a built-in, while a global names it
    const redirect = `export function resolve(specifier, context, nextResolve) {
    const { redirects } = globalThis;
    if (redirects?.[specifier] !== undefined) {
        return nextResolve(redirects[specifier], context);
    }
    return nextResolve(specifier, context);
}
`;
    const register = (order: string): string => `import { registerHooks } from 'node:module';
import * as cache from '@snovader/node-hooks/cache';
import * as typescript from '@snovader/node-hooks/typescript';
import * as redirect from './redirect.mjs';

registerHooks({ load: typescript.load });
${order}
`;

    writeFiles(consumer, {
        'cache-order/redirect.mjs': redirect,
        // The cache runs after the redirects, and remembers what they lead to
        'cache-order/cache-inside.mjs': register(
            'registerHooks({ resolve: cache.resolve });\nregisterHooks({ resolve: redirect.resolve });'
        ),
        // The cache runs first, and remembers the first answer of the redirects
        'cache-order/cache-outside.mjs': register(
            'registerHooks({ resolve: redirect.resolve });\nregisterHooks({ resolve: cache.resolve });'
        ),
        'cache-order/value.ts': "export default 'value' as string;\n",
        'cache-order/other.ts': "export default 'other' as string;\n",
        'cache-order/path.ts': "export const sep: string = 'redirected';\n",
        'cache-order/entry.ts': `const before = await import('./value.ts');
const sepBefore = (await import('node:path')).sep;
(globalThis as { redirects?: object }).redirects = {
    './value.ts': './other.ts',
    'node:path': new URL('./path.ts', import.meta.url).href
};
const after = await import('./value.ts');
const sepAfter = (await import('node:path')).sep;
console.log(JSON.stringify({
    values: [before.default, after.default],
    builtin: [sepBefore, sepAfter]
}));
`
    });

    assert.deepEqual(
        nodeJson(['--import', './cache-order/cache-inside.mjs', 'cache-order/entry.ts']),
        { values: ['value', 'other'], builtin: [sep, 'redirected'] }
    );
    assert.deepEqual(
        nodeJson(['--import', './cache-order/cache-outside.mjs', 'cache-order/entry.ts']),
        { values: ['value', 'value'], builtin: [sep, sep] }
    );
});

test("Yarn PnP projects load TypeScript, and the PnP hooks resolve packages' exports and imports", () => {
    const directory = join(sandbox, 'pnp-consumer');
    writeFiles(directory, {
        'package.json': {
            name: 'pnp-consumer',
            private: true,
            type: 'module',
            imports: { '#internal': './internal.ts' },
            dependencies: {
                '@snovader/node-hooks': `file:${tarball}`,
                dual: 'file:./dual',
                // Installed under names that differ from their package.json.
                // resolve-pkg-maps is only a package with exports from the
                // registry, for the npm: alias.
                aliased: 'file:./target',
                'aliased-maps': 'npm:resolve-pkg-maps@^1.0.0',
                nameless: 'file:./nameless',
                // TypeScript in Yarn's zip archive, which the PnP load hook reads
                typed: 'file:./typed',
                // An archive's package type, which Node can't read, for a
                // require() of TypeScript and of an ES module
                'typed-commonjs': 'file:./typed-commonjs',
                'archived-module': 'file:./archived-module',
                // A file in the archive, for the bytes hook
                blob: 'file:./blob'
            },
            dependenciesMeta: {
                '@snovader/node-hooks': { unplugged: true }
            }
        },
        // This temporary consumer creates its own lockfile, including in CI.
        '.yarnrc.yml': 'nodeLinker: pnp\nenableTelemetry: false\nenableImmutableInstalls: false\n',
        'yarn.lock': '',
        'dual/package.json': {
            name: 'dual',
            version: '1.0.0',
            exports: { import: './esm.mjs', require: './cjs.cjs' }
        },
        'dual/esm.mjs': "export default 'import';\n",
        'dual/cjs.cjs': "module.exports = 'require';\n",
        'target/package.json': {
            name: 'target',
            version: '1.0.0',
            type: 'module',
            exports: { '.': './index.js', './feature': './feature.js' }
        },
        'target/index.js': "export default 'aliased';\n",
        'target/feature.js': "export default 'feature';\n",
        'nameless/package.json': { version: '1.0.0', type: 'module' },
        'nameless/index.js': "export default 'nameless';\n",
        'typed/package.json': {
            name: 'typed',
            version: '1.0.0',
            type: 'module',
            exports: './index.ts'
        },
        'typed/index.ts': "const typed: string = 'typed';\nexport default typed;\n",
        'typed-commonjs/package.json': {
            name: 'typed-commonjs',
            version: '1.0.0',
            type: 'commonjs',
            exports: './index.ts'
        },
        'typed-commonjs/index.ts':
            'const typedCommonJs: number = 42;\nmodule.exports = typedCommonJs;\n',
        'archived-module/package.json': {
            name: 'archived-module',
            version: '1.0.0',
            type: 'module',
            exports: './index.js'
        },
        'archived-module/index.js': "export default 'archived-module';\n",
        'blob/package.json': {
            name: 'blob',
            version: '1.0.0',
            exports: { './data.dat': './data.dat' }
        },
        'blob/data.dat': 'archived',
        'bytes.mjs': `import { registerHooks } from 'node:module';
import { importHooks } from './import-hooks.mjs';

const pnp = await importHooks('pnp');
const bytes = await importHooks('bytes');
registerHooks({ resolve: pnp.resolve, load: pnp.load });
registerHooks({ load: bytes.load });
`,
        'archived.mjs': `import bytes from 'blob/data.dat' with { type: 'bytes' };

export default new TextDecoder().decode(bytes);
export const inArchive = import.meta.resolve('blob/data.dat').includes('.zip/');
`,
        'archived.cjs': `const { default: text, inArchive } = require('./archived.mjs');

console.log(JSON.stringify({ text, inArchive }));
`,
        // Only Yarn's CommonJS runtime runs, so the hooks are imported by path
        'import-hooks.mjs': `import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

export function importHooks(name) {
    return import(pathToFileURL(require.resolve(\`@snovader/node-hooks/\${name}\`)).href);
}
`,
        'typescript.mjs': `import { registerHooks } from 'node:module';
import { importHooks } from './import-hooks.mjs';

const typescript = await importHooks('typescript');
registerHooks({ load: typescript.load });
`,
        'register.mjs': `import { registerHooks } from 'node:module';
import { importHooks } from './import-hooks.mjs';

const pnp = await importHooks('pnp');
const typescript = await importHooks('typescript');
registerHooks({ resolve: pnp.resolve, load: pnp.load });
registerHooks({ load: typescript.load });
`,
        'internal.ts':
            "const internal: string = 'internal';\nexport default internal;\n\nif (import.meta.main) {\n    console.log(JSON.stringify(internal));\n}\n",
        'main.ts': `import { createRequire } from 'node:module';
import aliased from 'aliased';
import feature from 'aliased/feature';
import { resolveExports } from 'aliased-maps';
import imported from 'dual';
import nameless from 'nameless';
import typed from 'typed';
import internal from '#internal';

const require = createRequire(import.meta.url);
const required: string = require('dual');
console.log(JSON.stringify({
    dual: [imported, required],
    internal,
    aliased: [aliased, feature, typeof resolveExports],
    nameless,
    typed,
    typedCommonJs: require('typed-commonjs'),
    archivedModule: require('archived-module').default
}));
`
    });
    succeed(process.execPath, [YARN, 'install'], { cwd: directory });

    // Every hook resolves to its build through the exports that Yarn packed
    writeFiles(directory, {
        'entries.cjs': `const names = ${JSON.stringify(entryPoints)};
console.log(JSON.stringify(names.map(name => require.resolve(\`@snovader/node-hooks/\${name}\`))));
`
    });
    const resolved = nodeJson(['--require', './.pnp.cjs', 'entries.cjs'], {
        cwd: directory
    }) as string[];
    for (const [index, name] of entryPoints.entries()) {
        assert.match(
            resolved[index],
            new RegExp(`[\\\\/]node-hooks[\\\\/]dist[\\\\/]${name}\\.js$`, 'u')
        );
    }

    assert.equal(
        nodeJson(['--require', './.pnp.cjs', '--import', './typescript.mjs', 'internal.ts'], {
            cwd: directory
        }),
        'internal'
    );
    assert.deepEqual(
        nodeJson(['--require', './.pnp.cjs', '--import', './register.mjs', 'main.ts'], {
            cwd: directory
        }),
        {
            dual: ['import', 'require'],
            internal: 'internal',
            aliased: ['aliased', 'feature', 'function'],
            nameless: 'nameless',
            typed: 'typed',
            typedCommonJs: 42,
            archivedModule: 'archived-module'
        }
    );

    // Yarn's runtime patches fs, through which the bytes module reads the archive
    assert.deepEqual(
        nodeJson(['--require', './.pnp.cjs', '--import', './bytes.mjs', 'archived.cjs'], {
            cwd: directory
        }),
        { text: 'archived', inArchive: true }
    );
});

// Before Node 24.18 and 26.2, a CommonJS module whose source a load hook
// returned, and that an import loaded, requires through an ES module cache,
// which misses JSON that require() loaded before
const missesRequiredJson = /^v(24\.1[2-7]|26\.[01])\./.test(process.version);

test('PnP load hook fails a require() of JSON that require() loaded before in imported CommonJS, on Node 24.12 to 24.17, 26.0, and 26.1', () => {
    // Only the load hook takes part, which needs no Yarn runtime
    writeFiles(consumer, {
        'required-json/register.mjs': `import { registerHooks } from 'node:module';
import { load } from '@snovader/node-hooks/pnp';

registerHooks({ load });
`,
        'required-json/data.json': '"data"\n',
        'required-json/reader.cjs': "module.exports = require('./data.json');\n",
        'required-json/entry.mjs': `import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const required = require('./data.json');
try {
    const { default: imported } = await import('./reader.cjs');
    console.log(JSON.stringify([required, imported]));
} catch (error) {
    console.log(JSON.stringify([required, error.code]));
}
`
    });

    assert.deepEqual(
        nodeJson(['--import', './required-json/register.mjs', 'required-json/entry.mjs']),
        ['data', missesRequiredJson ? 'ERR_INTERNAL_ASSERTION' : 'data']
    );
});

// Node 26.4 and 24.20 have `--experimental-package-map`. Node 24 finds no
// package for a file in a package whose `url` ends with a slash, as Yarn's
// root package's `..` does.
const hasNativePackageMap = process.allowedNodeEnvironmentFlags.has('--experimental-package-map');
const nativeTrimsPackageUrls = hasNativePackageMap && !process.version.startsWith('v24.');

// Node 24.20 to 24.22, and 26.4 to 26.11, resolve a require() of a subpath
// import through the map as a package's name, which fails. Node 24.23 and
// 26.12 resolve it through the imports.
const nativeFailsRequiredImports = /^v(24\.2[0-2]|26\.([4-9]|1[01]))\./.test(process.version);

/**
 * Keeps only what an import gives for each subpath import, where Node's
 * option fails a require() of one, and everything elsewhere
 */
function comparableImports<T>(resolutions: Record<string, T[]>): Record<string, T[]> {
    if (!nativeFailsRequiredImports) {
        return resolutions;
    }

    return Object.fromEntries(
        Object.entries(resolutions).map(([specifier, results]) => [
            specifier,
            specifier[0] === '#' ? results.slice(0, 1) : results
        ])
    );
}

const packageMapRegister = `import { registerHooks } from 'node:module';
import { resolve } from '@snovader/node-hooks/package-map';

registerHooks({ resolve });
`;

/**
 * Prints what an importer gets for each specifier: the URL that an import
 * resolves to, and what \`require()\` loads, a string or its type, or the
 * error's code. Node 24.12 to 24.14 don't run the hook for \`require.resolve()\`.
 */
const resolutionsSource = `const attempt = resolve => {
    try {
        return resolve();
    } catch (error) {
        return error.code;
    }
};

const describe = value => (typeof value === 'string' ? value : typeof value);

export function resolutions(specifiers, importMeta) {
    const require = createRequire(importMeta.url);
    return Object.fromEntries(
        specifiers.map(specifier => [
            specifier,
            [attempt(() => importMeta.resolve(specifier)), attempt(() => describe(require(specifier)))]
        ])
    );
}
`;

/**
 * A Yarn project that installs into node_modules, where Yarn writes the
 * package map, with a workspace, a scoped package, an alias, and packages
 * with and without exports. `@snovader/node-hooks` depends on oxc-transform,
 * which Yarn hoists, and which the project doesn't declare.
 */
function installYarnNodeModules(directory: string, settings: string[] = []): void {
    writeFiles(directory, {
        'package.json': {
            name: 'mapped-consumer',
            private: true,
            type: 'module',
            workspaces: ['packages/*'],
            imports: { '#dual': '@scope/dual', '#hoisted': 'oxc-transform' },
            dependencies: {
                '@snovader/node-hooks': `file:${tarball}`,
                '@scope/dual': 'file:./dual',
                plain: 'file:./plain',
                // Only a package with exports from the registry, for the alias
                'aliased-maps': 'npm:resolve-pkg-maps@^1.0.0',
                workspace: 'workspace:^'
            }
        },
        // This temporary consumer creates its own lockfile, including in CI
        '.yarnrc.yml': [
            'nodeLinker: node-modules',
            'enableTelemetry: false',
            'enableImmutableInstalls: false',
            ...settings,
            ''
        ].join('\n'),
        'yarn.lock': '',
        'packages/workspace/package.json': {
            name: 'workspace',
            version: '1.0.0',
            type: 'module',
            exports: './index.js'
        },
        'packages/workspace/index.js': "export default 'workspace';\n",
        'dual/package.json': {
            name: '@scope/dual',
            version: '1.0.0',
            exports: { import: './esm.mjs', require: './cjs.cjs' }
        },
        'dual/esm.mjs': "export default 'import';\n",
        'dual/cjs.cjs': "module.exports = 'require';\n",
        'plain/package.json': { name: 'plain', version: '1.0.0', main: 'lib/main' },
        'plain/lib/main.js': "module.exports = 'main';\n",
        'plain/lib/extra.js': "module.exports = 'extra';\n",
        'register.mjs': packageMapRegister,
        'resolutions.mjs': `import { createRequire } from 'node:module';\n\n${resolutionsSource}`,
        'main.mjs': `import { createRequire } from 'node:module';
import dual from '@scope/dual';
import plain from 'plain';
import extra from 'plain/lib/extra.js';
import workspace from 'workspace';
import { resolveExports } from 'aliased-maps';
import subpathDual from '#dual';

const require = createRequire(import.meta.url);
const attempt = load => {
    try {
        return load();
    } catch (error) {
        return error.code;
    }
};

console.log(JSON.stringify({
    dual: [dual, require('@scope/dual')],
    plain: [plain, require('plain'), extra, require('plain/lib/extra')],
    workspace,
    aliased: typeof resolveExports,
    subpathImport: [subpathDual, require('#dual')],
    hoisted: [
        attempt(() => typeof import.meta.resolve('oxc-transform')),
        attempt(() => typeof require('oxc-transform')),
        attempt(() => typeof import.meta.resolve('#hoisted')),
        attempt(() => typeof require('#hoisted'))
    ]
}));
`,
        'compare.mjs': `import { resolutions } from './resolutions.mjs';

const specifiers = ['@scope/dual', 'plain', 'plain/lib/extra', 'plain/lib/extra.js', 'workspace', 'aliased-maps', 'oxc-transform', 'missing', '#dual', '#hoisted'];
console.log(JSON.stringify(resolutions(specifiers, import.meta)));
`
    });
    succeed(process.execPath, [YARN, 'install'], { cwd: directory });
}

const yarnProject = join(sandbox, 'package-map-yarn');
installYarnNodeModules(yarnProject);

const declaredResolutions = {
    dual: ['import', 'require'],
    plain: ['main', 'main', 'extra', 'extra'],
    workspace: 'workspace',
    aliased: 'function',
    subpathImport: ['import', 'require']
};

test('package-map hook resolves the dependencies in the map that Yarn writes, and rejects a hoisted package that the project does not declare, by name or as a subpath import', () => {
    assert.ok(existsSync(join(yarnProject, 'node_modules/.package-map.json')));

    assert.deepEqual(nodeJson(['--import', './register.mjs', 'main.mjs'], { cwd: yarnProject }), {
        ...declaredResolutions,
        hoisted: [
            'ERR_MODULE_NOT_FOUND',
            'MODULE_NOT_FOUND',
            'ERR_MODULE_NOT_FOUND',
            'MODULE_NOT_FOUND'
        ]
    });

    // Without the hook, Node finds the hoisted package in node_modules
    assert.deepEqual(nodeJson(['main.mjs'], { cwd: yarnProject }), {
        ...declaredResolutions,
        hoisted: ['string', 'object', 'string', 'object']
    });
});

// Node 24.15 and 25.8 run the resolve hooks of registerHooks for
// require.resolve(), and earlier releases don't
const requireResolveSkipsHooks = /^v24\.1[2-4]\./.test(process.version);

test('package-map hook rejects a hoisted package in require.resolve(), except on Node 24.12 to 24.14, which skip the hooks', () => {
    writeFiles(yarnProject, {
        'require-resolve.mjs': `import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
try {
    console.log(JSON.stringify(typeof require.resolve('oxc-transform')));
} catch (error) {
    console.log(JSON.stringify(error.code));
}
`
    });

    assert.equal(
        nodeJson(['--import', './register.mjs', 'require-resolve.mjs'], { cwd: yarnProject }),
        requireResolveSkipsHooks ? 'string' : 'MODULE_NOT_FOUND'
    );
});

test("package-map hook resolves a hoisted package with Yarn's loose map", () => {
    const directory = join(sandbox, 'package-map-yarn-loose');
    installYarnNodeModules(directory, ['nodePackageMapType: loose']);

    assert.deepEqual(nodeJson(['--import', './register.mjs', 'main.mjs'], { cwd: directory }), {
        ...declaredResolutions,
        hoisted: ['string', 'object', 'string', 'object']
    });
});

test(
    "package-map hook resolves as Node's --experimental-package-map does with Yarn's map",
    {
        skip:
            !nativeTrimsPackageUrls &&
            'this Node has no package maps, or keeps the slash of the root package'
    },
    () => {
        const hooked = nodeJson(['--import', './register.mjs', 'compare.mjs'], {
            cwd: yarnProject
        }) as Record<string, unknown[]>;
        const native = nodeJson(
            ['--experimental-package-map=node_modules/.package-map.json', 'compare.mjs'],
            { cwd: yarnProject }
        ) as Record<string, unknown[]>;

        assert.deepEqual(comparableImports(hooked), comparableImports(native));
        for (const specifier of ['oxc-transform', '#hoisted']) {
            assert.deepEqual(hooked[specifier], ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND']);
        }
    }
);

/** The imports of a package of the hand-written maps */
const subpathImports = {
    '#dual': 'dual',
    '#dual/*': 'dual/*',
    '#plain': 'plain',
    '#plain-extra': 'plain/lib/extra.js',
    // Two versions are in the map, and none in node_modules
    '#lib': 'lib',
    // The project declares it, and the package doesn't
    '#undeclared': 'two',
    '#missing-key': 'missing',
    '#file': './file.cjs',
    '#missing-file': './missing.cjs',
    '#builtin': 'fs'
};

/**
 * What the package gets for each subpath import, as `resolutions` prints it:
 * a URL or a code, and what `require()` loads, or a code
 */
const expectedSubpathImports = {
    '#dual': ['packages/dual/esm.mjs', 'require'],
    '#dual/feature': ['packages/dual/feature.js', 'feature'],
    '#dual/missing': ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    '#plain': ['packages/plain/lib/main.js', 'main'],
    '#plain-extra': ['packages/plain/lib/extra.js', 'extra'],
    '#lib': ['packages/lib-2/index.js', 'lib 2'],
    '#undeclared': ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
    '#missing-key': ['ERR_PACKAGE_MAP_KEY_NOT_FOUND', 'ERR_PACKAGE_MAP_KEY_NOT_FOUND'],
    '#file': ['packages/imports/file.cjs', 'file'],
    // import.meta.resolve() gives the URL of a missing file, and require() fails
    '#missing-file': ['packages/imports/missing.cjs', 'MODULE_NOT_FOUND'],
    // Node's require() fails to turn the built-in module's URL into a path
    '#builtin': ['node:fs', 'ERR_INVALID_URL_SCHEME'],
    '#undefined': ['ERR_PACKAGE_IMPORT_NOT_DEFINED', 'ERR_PACKAGE_IMPORT_NOT_DEFINED']
};

/**
 * A project of hand-written maps, which npm installs the hooks into. The
 * packages are outside node_modules, and the maps name them by absolute file
 * URLs, without a trailing slash, which Node 24 reads as Node 26 does.
 */
installNodeModules(join(sandbox, 'package-map-npm'), [tarball]);
// Modules have real paths, which the maps' URLs have to match
const mapProject = realpathSync(join(sandbox, 'package-map-npm'));

const mapProjectUrl = (path: string): string => pathToFileURL(join(mapProject, path)).href;

function mappedPackages(): Record<string, unknown> {
    return {
        app: {
            url: pathToFileURL(mapProject).href,
            dependencies: {
                one: 'one',
                two: 'two',
                dual: 'dual',
                plain: 'plain',
                indexed: 'indexed',
                changing: 'changing',
                constructor: 'gone'
            }
        },
        one: { url: mapProjectUrl('packages/one'), dependencies: { lib: 'lib@1' } },
        two: { url: mapProjectUrl('packages/two'), dependencies: { lib: 'lib@2' } },
        'lib@1': { url: mapProjectUrl('packages/lib-1') },
        'lib@2': { url: mapProjectUrl('packages/lib-2') },
        dual: { url: mapProjectUrl('packages/dual') },
        plain: { url: mapProjectUrl('packages/plain') },
        indexed: { url: mapProjectUrl('packages/indexed') },
        changing: { url: mapProjectUrl('packages/changing') },
        imports: {
            url: mapProjectUrl('packages/imports'),
            dependencies: { dual: 'dual', plain: 'plain', lib: 'lib@2', missing: 'gone' }
        },
        // A package inside the project's, which declares what the project doesn't
        'scope-app': { url: mapProjectUrl('scope/app'), dependencies: { announce: 'announce' } },
        announce: { url: mapProjectUrl('packages/announce') }
    };
}

writeFiles(mapProject, {
    'node_modules/.package-map.json': { packages: mappedPackages() },
    'register.mjs': packageMapRegister,
    'resolutions.mjs': `import { createRequire } from 'node:module';\n\n${resolutionsSource}`,
    // CommonJS that requires the first version, and an ES module that imports the second
    'packages/one/package.json': { name: 'one', main: 'index.js' },
    'packages/one/index.js': "exports.lib = require('lib');\n",
    'packages/two/package.json': { name: 'two', type: 'module', exports: './index.js' },
    'packages/two/index.js': "export { default as lib } from 'lib';\n",
    'packages/lib-1/package.json': { name: 'lib', exports: './index.cjs' },
    'packages/lib-1/index.cjs': "module.exports = 'lib 1';\n",
    'packages/lib-2/package.json': { name: 'lib', main: 'index.js' },
    'packages/lib-2/index.js': "module.exports = 'lib 2';\n",
    'packages/dual/package.json': {
        name: 'dual',
        exports: { '.': { import: './esm.mjs', require: './cjs.cjs' }, './feature': './feature.js' }
    },
    'packages/dual/esm.mjs': "export default 'import';\n",
    'packages/dual/cjs.cjs': "module.exports = 'require';\n",
    'packages/dual/feature.js': "module.exports = 'feature';\n",
    // Without exports: a main without its extension, and files by subpath
    'packages/plain/package.json': { name: 'plain', main: 'lib/main' },
    'packages/plain/lib/main.js': "module.exports = 'main';\n",
    'packages/plain/lib/extra.js': "module.exports = 'extra';\n",
    'packages/indexed/package.json': { name: 'indexed' },
    'packages/indexed/index.js': "module.exports = 'index';\n",
    // Without exports, and a main that the probe adds and removes
    'packages/changing/package.json': { name: 'changing', main: 'lib/main' },
    'importers/second.mjs': 'export const resolve = specifier => import.meta.resolve(specifier);\n',
    'importers/third.mjs': 'export const resolve = specifier => import.meta.resolve(specifier);\n',
    'changing-main.mjs': `import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve as resolveInSecond } from './importers/second.mjs';
import { resolve as resolveInThird } from './importers/third.mjs';

const projectUrl = new URL('./', import.meta.url).href;
const normalize = text =>
    text.replaceAll(projectUrl, '<project>/').replaceAll(fileURLToPath(projectUrl), '<project>/');
const attempt = resolve => {
    try {
        return normalize(resolve());
    } catch ({ code, message }) {
        return { code, message: normalize(message) };
    }
};
const mainFile = new URL('./packages/changing/lib/main.js', import.meta.url);

const missing = [
    attempt(() => import.meta.resolve('changing')),
    attempt(() => import.meta.resolve('changing')),
    attempt(() => resolveInSecond('changing'))
];

mkdirSync(new URL('./', mainFile), { recursive: true });
writeFileSync(mainFile, "module.exports = 'main';\\n");
const added = attempt(() => resolveInSecond('changing'));

rmSync(mainFile);
const removed = attempt(() => resolveInThird('changing'));
const loaded = await import('changing').then(() => 'loaded', error => error.code);

console.log(JSON.stringify({ missing, added, removed, loaded }));
`,
    // Subpath imports whose targets name packages that the map declares, or doesn't
    'packages/imports/package.json': { name: 'imports', type: 'module', imports: subpathImports },
    'packages/imports/file.cjs': "module.exports = 'file';\n",
    'packages/imports/compare.mjs': `import { resolutions } from '../../resolutions.mjs';

const specifiers = ${JSON.stringify(Object.keys(expectedSubpathImports))};
console.log(JSON.stringify(resolutions(specifiers, import.meta)));
`,
    'main.mjs': `import { createRequire } from 'node:module';
import dual from 'dual';
import feature from 'dual/feature';
import plain from 'plain';
import extra from 'plain/lib/extra.js';
import indexed from 'indexed';
import * as two from 'two';

const require = createRequire(import.meta.url);
const attempt = load => {
    try {
        return load();
    } catch (error) {
        return error.code;
    }
};

console.log(JSON.stringify({
    versions: [require('one').lib, two.lib],
    dual: [dual, require('dual'), feature, require('dual/feature')],
    plain: [plain, require('plain'), extra, require('plain/lib/extra')],
    indexed: [indexed, require('indexed')],
    missingKey: [attempt(() => import.meta.resolve('constructor')), attempt(() => require('constructor'))],
    undeclared: [attempt(() => import.meta.resolve('lib')), attempt(() => require('lib'))],
    notExported: attempt(() => import.meta.resolve('dual/missing')),
    directories: {
        'dual/': [attempt(() => import.meta.resolve('dual/')), attempt(() => require('dual/'))],
        'plain/': [
            attempt(() => import.meta.resolve('plain/')),
            await import('plain/').then(() => 'loaded', error => error.code),
            attempt(() => require('plain/'))
        ],
        'plain/lib/': [
            attempt(() => import.meta.resolve('plain/lib/')),
            await import('plain/lib/').then(() => 'loaded', error => error.code)
        ]
    }
}));
`,
    'compare.mjs': `import { resolutions } from './resolutions.mjs';

const specifiers = ['one', 'two', 'dual', 'dual/feature', 'dual/', 'plain', 'plain/', 'plain/lib/extra', 'plain/lib/extra.js', 'indexed', 'lib', 'constructor', 'toString'];
console.log(JSON.stringify(resolutions(specifiers, import.meta)));
`
});

test('package-map hook resolves two versions of a package for different importers, with and without exports', () => {
    assert.deepEqual(nodeJson(['--import', './register.mjs', 'main.mjs'], { cwd: mapProject }), {
        versions: ['lib 1', 'lib 2'],
        dual: ['import', 'require', 'feature', 'feature'],
        plain: ['main', 'main', 'extra', 'extra'],
        indexed: ['index', 'index'],
        missingKey: ['ERR_PACKAGE_MAP_KEY_NOT_FOUND', 'ERR_PACKAGE_MAP_KEY_NOT_FOUND'],
        undeclared: ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
        notExported: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
        // Node resolves a trailing slash to the package's directory, which
        // exports can't export, and which an import can't load
        directories: {
            'dual/': ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
            'plain/': [mapProjectUrl('packages/plain/'), 'ERR_UNSUPPORTED_DIR_IMPORT', 'main'],
            'plain/lib/': [mapProjectUrl('packages/plain/lib/'), 'ERR_UNSUPPORTED_DIR_IMPORT']
        }
    });
});

test('package-map hook remembers the main of a package without exports that an import finds, and not one that it misses', () => {
    const notFound = (importer: string): object => ({
        code: 'ERR_MODULE_NOT_FOUND',
        message: `Cannot find package '<project>/packages/changing/lib/main' imported from <project>/${importer}`
    });

    assert.deepEqual(
        nodeJson(['--import', './register.mjs', 'changing-main.mjs'], { cwd: mapProject }),
        {
            missing: [
                notFound('changing-main.mjs'),
                notFound('changing-main.mjs'),
                notFound('importers/second.mjs')
            ],
            added: '<project>/packages/changing/lib/main.js',
            // A new importer gets the file that was found, which fails as it
            // loads, where Node would fail to resolve it
            removed: '<project>/packages/changing/lib/main.js',
            loaded: 'ENOENT'
        }
    );
});

test(
    "package-map hook resolves as Node's --experimental-package-map does with a hand-written map",
    { skip: !hasNativePackageMap && 'this Node has no package maps' },
    () => {
        const hooked = nodeJson(['--import', './register.mjs', 'compare.mjs'], { cwd: mapProject });
        const native = nodeJson(
            ['--experimental-package-map=node_modules/.package-map.json', 'compare.mjs'],
            { cwd: mapProject }
        );

        assert.deepEqual(hooked, native);
    }
);

const subpathImportsArgs = ['--import', './register.mjs', 'packages/imports/compare.mjs'];

test("package-map hook resolves subpath imports whose targets name packages through the map, with Node's errors", () => {
    const resolutions = nodeJson(subpathImportsArgs, { cwd: mapProject });
    const withUrls = Object.fromEntries(
        Object.entries(expectedSubpathImports).map(([specifier, [resolved, required]]) => [
            specifier,
            [resolved.startsWith('packages/') ? mapProjectUrl(resolved) : resolved, required]
        ])
    );

    assert.deepEqual(resolutions, withUrls);
});

test(
    "package-map hook resolves subpath imports as Node's --experimental-package-map does",
    { skip: !hasNativePackageMap && 'this Node has no package maps' },
    () => {
        const hooked = nodeJson(subpathImportsArgs, { cwd: mapProject }) as Record<
            string,
            unknown[]
        >;
        const native = nodeJson(
            [
                '--experimental-package-map=node_modules/.package-map.json',
                'packages/imports/compare.mjs'
            ],
            { cwd: mapProject }
        ) as Record<string, unknown[]>;

        assert.deepEqual(comparableImports(hooked), comparableImports(native));
    }
);

/**
 * A package outside every package of the map, whose subpath imports name a
 * package and a file
 */
const outsideArgs = ['../package-map-outside/entry.mjs'];
writeFiles(sandbox, {
    'package-map-outside/package.json': {
        type: 'module',
        imports: { '#dual': 'dual', '#file': './file.cjs' }
    },
    'package-map-outside/file.cjs': "module.exports = 'file';\n",
    'package-map-outside/entry.mjs': `import { resolutions } from '${mapProjectUrl('resolutions.mjs')}';

console.log(JSON.stringify(resolutions(['dual', '#dual', '#file'], import.meta)));
`
});

test('package-map hook throws for an importer outside every package of the map, and resolves its subpath imports of files, as Node does', () => {
    const fileUrl = pathToFileURL(join(realpathSync(sandbox), 'package-map-outside/file.cjs')).href;

    const hooked = nodeJson(['--import', './register.mjs', ...outsideArgs], {
        cwd: mapProject
    }) as Record<string, unknown[]>;
    assert.deepEqual(hooked, {
        dual: ['ERR_PACKAGE_MAP_EXTERNAL_FILE', 'ERR_PACKAGE_MAP_EXTERNAL_FILE'],
        '#dual': ['ERR_PACKAGE_MAP_EXTERNAL_FILE', 'ERR_PACKAGE_MAP_EXTERNAL_FILE'],
        '#file': [fileUrl, 'file']
    });

    if (hasNativePackageMap) {
        const native = nodeJson(
            ['--experimental-package-map=node_modules/.package-map.json', ...outsideArgs],
            { cwd: mapProject }
        ) as Record<string, unknown[]>;
        assert.deepEqual(comparableImports(hooked), comparableImports(native));
    }
});

/**
 * A package whose parent directory has a package.json with imports of its
 * own. What `--import` names resolves from the working directory, whose URL
 * ends with `/`. Each module that `--import` loads records itself.
 */
const scopeApp = join(mapProject, 'scope/app');
const scopeHooks = {
    pnp: "import { registerHooks } from 'node:module';\nimport { resolve } from '@snovader/node-hooks/pnp';\n\nregisterHooks({ resolve });\n",
    'package-map': packageMapRegister
};
writeFiles(mapProject, {
    'scope/package.json': {
        type: 'module',
        imports: { '#setup': './parent.js', '#*': './parent.js' }
    },
    'scope/parent.js': "globalThis.loaded = [...(globalThis.loaded ?? []), 'parent'];\n",
    'scope/app/package.json': {
        name: 'scope-app',
        type: 'module',
        imports: { '#setup': './setup.js', '#*': './src/*.js' }
    },
    'scope/app/setup.js': "globalThis.loaded = [...(globalThis.loaded ?? []), 'app'];\n",
    'scope/app/register-pnp.mjs': scopeHooks.pnp,
    'scope/app/register-package-map.mjs': scopeHooks['package-map'],
    'scope/app/register-cache.mjs':
        "import { registerHooks } from 'node:module';\nimport { resolve } from '@snovader/node-hooks/cache';\n\nregisterHooks({ resolve });\n",
    // A module of the parent directory, whose `#setup` is the parent's
    'scope/main.js': "import '#setup';\n\nconsole.log(JSON.stringify(globalThis.loaded));\n",
    // A subpath import's `?` is part of its key, which a pattern substitutes
    'scope/app/main.js': `console.log(JSON.stringify({ loaded: globalThis.loaded, util: import.meta.resolve('#util?v=1') }));\n`,
    'packages/announce/package.json': { name: 'announce', type: 'module', exports: './index.js' },
    'packages/announce/index.js':
        "globalThis.loaded = [...(globalThis.loaded ?? []), 'announce'];\n"
});

const scopeAppUrl = pathToFileURL(scopeApp).href;

for (const hook of ['pnp', 'package-map'] as const) {
    test(`${hook} hook resolves what --import names from the working directory, and keeps the ? of a subpath import in its key, as Node does`, () => {
        const args = ['--import', '#setup', 'main.js'];
        const hooked = nodeJson(['--import', `./register-${hook}.mjs`, ...args], { cwd: scopeApp });

        assert.deepEqual(hooked, { loaded: ['app'], util: `${scopeAppUrl}/src/util?v=1.js` });
        assert.deepEqual(hooked, nodeJson(args, { cwd: scopeApp }));
    });
}

test("package-map hook resolves a package that --import names in the working directory's package of the map, as Node does", () => {
    const args = ['--import', 'announce', 'main.js'];
    const hooked = nodeJson(['--import', './register-package-map.mjs', ...args], { cwd: scopeApp });

    assert.deepEqual(hooked, { loaded: ['announce'], util: `${scopeAppUrl}/src/util?v=1.js` });
    if (hasNativePackageMap) {
        const native = nodeJson(
            ['--experimental-package-map=../../node_modules/.package-map.json', ...args],
            { cwd: scopeApp }
        );
        assert.deepEqual(hooked, native);
    }
});

test('cache hook keeps apart what --import resolves from the working directory and a module of its parent directory resolves', () => {
    const args = ['--import', '#setup', '../main.js'];
    const cached = nodeJson(['--import', './register-cache.mjs', ...args], { cwd: scopeApp });

    assert.deepEqual(cached, ['app', 'parent']);
    assert.deepEqual(cached, nodeJson(args, { cwd: scopeApp }));
});

test(
    'package-map hook reads the map that --experimental-package-map names, in the arguments or NODE_OPTIONS',
    { skip: !hasNativePackageMap && 'this Node has no package maps' },
    () => {
        // Node's own map resolves the hooks before the hook is registered
        const hooksDirectory = realpathSync(join(mapProject, 'node_modules/@snovader/node-hooks'));
        const packages = mappedPackages();
        writeFiles(mapProject, {
            'flagged maps/package map.json': {
                packages: {
                    ...packages,
                    app: {
                        url: pathToFileURL(mapProject).href,
                        dependencies: { '@snovader/node-hooks': 'hooks', lib: 'lib@2' }
                    },
                    hooks: { url: pathToFileURL(hooksDirectory).href }
                }
            },
            // The map that the hook finds otherwise doesn't name lib for the project
            'flagged.mjs': "import lib from 'lib';\n\nconsole.log(JSON.stringify(lib));\n"
        });

        assert.equal(
            nodeJson(
                [
                    '--experimental-package-map',
                    'flagged maps/package map.json',
                    '--import',
                    './register.mjs',
                    'flagged.mjs'
                ],
                { cwd: mapProject }
            ),
            'lib 2'
        );
        assert.equal(
            nodeJson(['--import', './register.mjs', 'flagged.mjs'], {
                cwd: mapProject,
                env: {
                    ...process.env,
                    NODE_OPTIONS: '--experimental-package-map="flagged maps/package map.json"'
                }
            }),
            'lib 2'
        );
    }
);

const invalidMaps: Record<string, [map: string | object, reason: RegExp]> = {
    'invalid JSON': ['{', /: invalid JSON$/],
    'no packages': [{}, /: missing "packages" object$/],
    'no url': [{ packages: { a: {} } }, /: package "a" is missing "url" field$/],
    'empty url': [{ packages: { a: { url: '' } } }, /: package "a" has an empty "url" field$/],
    'url of another type': [
        { packages: { a: { url: 1 } } },
        /: package "a" has invalid "url" field: expected string, got number$/
    ],
    'invalid url': [
        { packages: { a: { url: 'http://[' } } },
        /: package "a" has invalid url "http:\/\/\["$/
    ],
    'url of another scheme': [
        { packages: { a: { url: 'https://example.com/a' } } },
        /: package "a" has unsupported URL scheme in url "https:\/\/example\.com\/a"; only file: URLs/
    ],
    'same url twice': [
        { packages: { a: { url: '../a' }, b: { url: '../a' } } },
        /: packages "a" and "b" have the same url "\.\.\/a"; this will be supported in the future$/
    ]
};

const invalidMapEntry = `import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const errors = [];
for (const resolve of [() => import.meta.resolve('dependency'), () => require('dependency')]) {
    try {
        resolve();
    } catch ({ name, code, message }) {
        errors.push({ name, code, message });
    }
}
console.log(JSON.stringify(errors));
`;

/** An error that `invalidMapEntry` prints */
interface MapError {
    name: string;
    code: string;
    message: string;
}

/** Resolves a specifier with a map, and gives the errors for import and require */
function invalidMapErrors(name: string, map: string | object, args: string[]): unknown {
    const directory = join(sandbox, 'package-map-invalid', name.replaceAll(' ', '-'));
    writeFiles(directory, {
        'node_modules/.package-map.json': map,
        'entry.mjs': invalidMapEntry
    });

    return nodeJson([...args, 'entry.mjs'], { cwd: directory });
}

for (const [name, [map, reason]] of Object.entries(invalidMaps)) {
    test(`package-map hook rejects a map with ${name}, as Node does`, () => {
        const register = join(mapProject, 'register.mjs');
        const errors = invalidMapErrors(name, map, ['--import', register]) as MapError[];

        assert.equal(errors.length, 2);
        for (const error of errors) {
            assert.equal(error.name, 'SyntaxError');
            assert.equal(error.code, 'ERR_PACKAGE_MAP_INVALID');
            assert.match(
                error.message,
                /^Invalid package-map\.json at ".+[\\/]\.package-map\.json"/
            );
            assert.match(error.message, reason);
        }

        if (hasNativePackageMap) {
            const native = invalidMapErrors(name, map, [
                '--experimental-package-map=node_modules/.package-map.json'
            ]) as typeof errors;
            assert.deepEqual(errors[0], native[0]);
        }
    });
}

test(
    'package-map hook rejects a map that it cannot read',
    {
        skip: process.getuid?.() === 0 && 'root reads any file'
    },
    () => {
        const directory = join(sandbox, 'package-map-invalid/unreadable');
        writeFiles(directory, {
            'node_modules/.package-map.json': '{}',
            'entry.mjs': invalidMapEntry
        });
        chmodSync(join(directory, 'node_modules/.package-map.json'), 0o000);

        const errors = nodeJson(['--import', join(mapProject, 'register.mjs'), 'entry.mjs'], {
            cwd: directory
        }) as MapError[];
        assert.deepEqual(
            errors.map(({ code }) => code),
            ['ERR_PACKAGE_MAP_INVALID', 'ERR_PACKAGE_MAP_INVALID']
        );
        assert.match(errors[0].message, /: failed to read$/);
    }
);

test('package-map hook leaves resolution to Node in a project without a map, as npm installs it', () => {
    writeFiles(consumer, {
        'package-map/register.mjs': packageMapRegister,
        'package-map/entry.mjs':
            "console.log(JSON.stringify(import.meta.resolve('@snovader/node-hooks/cache')));\n"
    });

    const expected = nodeJson(['package-map/entry.mjs']);
    assert.match(expected as string, /node_modules\/@snovader\/node-hooks\/dist\/cache\.js$/);
    assert.equal(
        nodeJson(['--import', './package-map/register.mjs', 'package-map/entry.mjs']),
        expected
    );
});

/** A file of the exports fixture, which exports its own path */
const exportedFile = (path: string): string => `module.exports = '${path}';\n`;

/**
 * Two packages whose `exports` and `imports` cover Node's algorithm: targets
 * that are strings, lists, nested conditions, and null; patterns; invalid
 * targets; and invalid keys. `require()` shows which file loads.
 */
const exportsFixture: Record<string, Content> = {
    'exported/package.json': {
        name: 'exported',
        version: '1.0.0',
        exports: {
            '.': './main.js',
            './probe': './probe.mjs',
            './list': ['./list.js', './unused.js'],
            './list-skips-invalid': ['list.js', './list.js'],
            './list-conditions': [{ browser: './browser.js' }, './list.js'],
            './list-of-invalid': ['./../outside.js'],
            './list-empty': [],
            './nested': {
                node: { import: './nested-import.js', require: './nested-require.js' },
                default: './nested-default.js'
            },
            './fall-through': { import: { browser: './browser.js' }, default: './fallback.js' },
            './excluded': null,
            './excluded-condition': { import: null, default: './fallback.js' },
            './features/*': './features/*.js',
            './features/*.js': './features/*.js',
            './features/internal/*': null,
            './wild/*': './wild/*.js',
            './invalid-prefix': 'main.js',
            './invalid-parent': './../outside.js',
            './invalid-encoded': './%2E%2e/outside.js',
            './invalid-node-modules': './node_modules/dependency/index.js',
            // URL's parser drops the tab, which makes `..`
            './invalid-hidden-parent': './.\t./outside.js',
            './invalid-type': 1,
            './numeric': { 0: './main.js', default: './main.js' }
        },
        imports: {
            '#exact': './internal/exact.js',
            '#internal/*': './internal/*.js',
            '#internal/private/*': null,
            '#conditional': { import: './internal/import.js', default: './internal/default.js' },
            '#fall-through': {
                import: { browser: './internal/browser.js' },
                default: './internal/default.js'
            },
            '#invalid': '../outside.js',
            '#empty': '',
            '#/internal': './internal/a.js',
            '#gone': './internal/gone.js',
            // Targets that name packages, which resolve as imports do
            '#dependency': 'legacy',
            '#dependency/*': 'legacy/*',
            '#dependency-missing': 'nomain',
            '#dependency-directory': 'legacy/both',
            '#self': 'exported/nested'
        }
    },
    ...Object.fromEntries(
        [
            'main.js',
            'list.js',
            'fallback.js',
            'nested-import.js',
            'nested-require.js',
            'nested-default.js',
            'features/a.js',
            'wild/a.js',
            'internal/exact.js',
            'internal/a.js',
            'internal/import.js',
            'internal/default.js'
        ].map(path => [`exported/${path}`, exportedFile(path)])
    ),
    // Gives the probe a module in the package, whose imports resolve
    'exported/probe.mjs': 'export const importMeta = import.meta;\n',
    'mixed-keys/package.json': {
        name: 'mixed-keys',
        version: '1.0.0',
        exports: { '.': './main.js', import: './main.js' }
    },
    'mixed-keys/main.js': exportedFile('main.js')
};

/** What an import and a `require()` give: a URL or a file's path, or a code */
const expectedExports = {
    exported: ['<exported>/main.js', 'main.js'],
    // `pkg/` names the package's directory, which `exports` can't export
    'exported/': ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    'exported/list': ['<exported>/list.js', 'list.js'],
    'exported/list-skips-invalid': ['<exported>/list.js', 'list.js'],
    'exported/list-conditions': ['<exported>/list.js', 'list.js'],
    'exported/list-of-invalid': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    'exported/list-empty': ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    'exported/nested': ['<exported>/nested-import.js', 'nested-require.js'],
    // A condition that selects nothing falls through to the next, and null stops
    'exported/fall-through': ['<exported>/fallback.js', 'fallback.js'],
    'exported/excluded': ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    'exported/excluded-condition': ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'fallback.js'],
    // The longest text before the `*` wins, and then the longest key
    'exported/features/a': ['<exported>/features/a.js', 'features/a.js'],
    'exported/features/a.js': ['<exported>/features/a.js', 'features/a.js'],
    'exported/features/internal/a': [
        'ERR_PACKAGE_PATH_NOT_EXPORTED',
        'ERR_PACKAGE_PATH_NOT_EXPORTED'
    ],
    'exported/features/internal/a.js': [
        'ERR_PACKAGE_PATH_NOT_EXPORTED',
        'ERR_PACKAGE_PATH_NOT_EXPORTED'
    ],
    'exported/wild/a': ['<exported>/wild/a.js', 'wild/a.js'],
    'exported/wild/../main': ['ERR_INVALID_MODULE_SPECIFIER', 'ERR_INVALID_MODULE_SPECIFIER'],
    'exported/wild/node_modules/a': [
        'ERR_INVALID_MODULE_SPECIFIER',
        'ERR_INVALID_MODULE_SPECIFIER'
    ],
    'exported/wild/%2e%2e/main': ['ERR_INVALID_MODULE_SPECIFIER', 'ERR_INVALID_MODULE_SPECIFIER'],
    'exported/invalid-prefix': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    'exported/invalid-parent': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    'exported/invalid-encoded': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    'exported/invalid-node-modules': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    'exported/invalid-hidden-parent': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    'exported/invalid-type': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    'exported/numeric': ['ERR_INVALID_PACKAGE_CONFIG', 'ERR_INVALID_PACKAGE_CONFIG'],
    'exported/missing': ['ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_PACKAGE_PATH_NOT_EXPORTED'],
    'mixed-keys': ['ERR_INVALID_PACKAGE_CONFIG', 'ERR_INVALID_PACKAGE_CONFIG']
};

// Node 24.14 resolves an import that starts with `#/`, and earlier releases
// reject it. The PnP hook resolves it on every Node.
const rejectsSlashImports = /^v24\.1[23]\./.test(process.version);

/** What a module of the package gets for each import, as `expectedExports` */
const expectedImports = {
    '#exact': ['<exported>/internal/exact.js', 'internal/exact.js'],
    '#internal/a': ['<exported>/internal/a.js', 'internal/a.js'],
    '#internal/private/a': ['ERR_PACKAGE_IMPORT_NOT_DEFINED', 'ERR_PACKAGE_IMPORT_NOT_DEFINED'],
    '#conditional': ['<exported>/internal/import.js', 'internal/default.js'],
    '#fall-through': ['<exported>/internal/default.js', 'internal/default.js'],
    '#invalid': ['ERR_INVALID_PACKAGE_TARGET', 'ERR_INVALID_PACKAGE_TARGET'],
    // Node looks for a package without a name, whose messages the PnP hook
    // doesn't reproduce
    '#empty': ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
    // Node 24.12 and 24.13 reject a specifier that starts with `#/`
    '#/internal': rejectsSlashImports
        ? ['ERR_INVALID_MODULE_SPECIFIER', 'ERR_INVALID_MODULE_SPECIFIER']
        : ['<exported>/internal/a.js', 'internal/a.js'],
    '#missing': ['ERR_PACKAGE_IMPORT_NOT_DEFINED', 'ERR_PACKAGE_IMPORT_NOT_DEFINED'],
    '#internal/': ['ERR_INVALID_MODULE_SPECIFIER', 'ERR_INVALID_MODULE_SPECIFIER'],
    '#': ['ERR_INVALID_MODULE_SPECIFIER', 'ERR_INVALID_MODULE_SPECIFIER'],
    // A require() checks that the file is there
    '#gone': ['<exported>/internal/gone.js', 'MODULE_NOT_FOUND'],
    // A package resolves as an import does, for a require() too, which takes
    // the file without trying extensions, and then checks that it's there
    '#dependency': ['<legacy>/lib/index.js', 'lib/index.js'],
    '#dependency/file': ['<legacy>/file', 'MODULE_NOT_FOUND'],
    '#dependency/file.js': ['<legacy>/file.js', 'file.js'],
    '#dependency-missing': ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
    '#dependency-directory': ['<legacy>/both', 'MODULE_NOT_FOUND'],
    '#self': ['<exported>/nested-import.js', 'nested-require.js']
};

/** What a relative `require()` in the legacy package gives */
const expectedRelativeRequires = {
    './file': 'file.js',
    // A JSON file that no require() loaded before: Node 24.12 to 24.15 fail
    // with ERR_INTERNAL_ASSERTION where a CommonJS module whose source a load
    // hook gave requires one that was
    './config': 'config.json',
    './script': 'MODULE_NOT_FOUND',
    './addon': 'ERR_DLOPEN_FAILED',
    './missing.js': 'MODULE_NOT_FOUND',
    './both': 'both.js',
    './both/': 'both/index.js',
    './sub': 'sub/entry.js',
    './broken': 'MODULE_NOT_FOUND',
    './indexed': 'indexed/index.js',
    '.': 'lib/index.js',
    './lib/../file.js': 'file.js'
};

/** What a relative import in the legacy package gives, without extensions */
const expectedRelativeImports = {
    './file': 'ERR_MODULE_NOT_FOUND',
    './file.js': 'file.js',
    './script': 'ERR_MODULE_NOT_FOUND',
    './missing.js': 'ERR_MODULE_NOT_FOUND',
    './both': 'ERR_UNSUPPORTED_DIR_IMPORT',
    './both/': 'ERR_UNSUPPORTED_DIR_IMPORT',
    './lib/': 'ERR_UNSUPPORTED_DIR_IMPORT'
};

const relativeRequires = JSON.stringify(Object.entries(expectedRelativeRequires));
const relativeImports = JSON.stringify(Object.entries(expectedRelativeImports));

/**
 * Packages without `exports`, whose files export their own paths: a `main`
 * that names a directory, files with and without extensions, a file and a
 * directory of the same name, and directories with and without a package.json
 */
const legacyFixture: Record<string, Content> = {
    'legacy/package.json': { name: 'legacy', version: '1.0.0', main: 'lib' },
    'legacy/lib/index.js': exportedFile('lib/index.js'),
    'legacy/file.js': exportedFile('file.js'),
    'legacy/data.json': '"data.json"\n',
    'legacy/config.json': '"config.json"\n',
    'legacy/script.ts': exportedFile('script.ts'),
    // Not an addon, which require() fails to load once it resolves it
    'legacy/addon.node': 'addon\n',
    'legacy/both.js': exportedFile('both.js'),
    'legacy/both/index.js': exportedFile('both/index.js'),
    'legacy/sub/package.json': { main: 'entry.js' },
    'legacy/sub/entry.js': exportedFile('sub/entry.js'),
    'legacy/broken/package.json': { main: 'gone.js' },
    'legacy/indexed/index.js': exportedFile('indexed/index.js'),
    // What relative requests in the package give: a file's path or a code
    'legacy/relative.cjs': `const attempt = load => {
    try {
        return load();
    } catch (error) {
        return error.code;
    }
};
const requests = ${JSON.stringify(Object.keys(expectedRelativeRequires))};
module.exports = JSON.stringify(requests.map(request => [request, attempt(() => require(request))]));
`,
    'legacy/relative.mjs': `const attempt = async load => {
    try {
        return (await load()).default;
    } catch (error) {
        return error.code;
    }
};
const results = [];
for (const request of ${JSON.stringify(Object.keys(expectedRelativeImports))}) {
    results.push([request, await attempt(() => import(request))]);
}
export default JSON.stringify(results);
`,
    'fallback/package.json': { name: 'fallback', version: '1.0.0', main: 'gone.js' },
    'fallback/index.js': exportedFile('index.js'),
    'nomain/package.json': { name: 'nomain', version: '1.0.0' },
    'typed-module/package.json': { name: 'typed-module', version: '1.0.0', type: 'module' },
    'typed-module/index.js': "export default 'index.js';\n",
    'typed-module/file.js': "export default 'file.js';\n",
    // Node ignores a `main` that isn't a string
    'arraymain/package.json': { name: 'arraymain', version: '1.0.0', main: ['lib.js'] },
    'arraymain/index.js': exportedFile('index.js'),
    'arraymain/lib.js': exportedFile('lib.js'),
    // An import tries the suffixes on the path of `main`, and takes the URL
    // of `main` with the suffix, which differ where `main` ends with `/` or `.`
    'slashmain/package.json': { name: 'slashmain', version: '1.0.0', main: './lib/' },
    'slashmain/lib.js': exportedFile('lib.js'),
    'slashmain/lib/index.js': exportedFile('lib/index.js'),
    'slashindex/package.json': { name: 'slashindex', version: '1.0.0', main: './lib/' },
    'slashindex/lib/index.js': exportedFile('lib/index.js'),
    'dotmain/package.json': { name: 'dotmain', version: '1.0.0', main: 'lib/.' },
    'dotmain/lib.js': exportedFile('lib.js'),
    'dotmain/lib/index.js': exportedFile('lib/index.js')
};

const legacyPackages = [
    'legacy',
    'fallback',
    'nomain',
    'typed-module',
    'arraymain',
    'slashmain',
    'slashindex',
    'dotmain'
];

/**
 * What `import.meta.resolve()`, an import, and a `require()` give: a URL, the
 * path that a file exports, the type of an ES module's namespace, or a code.
 * `import.meta.resolve()` gives the URL of an import that fails as a missing
 * file or a directory.
 */
const expectedLegacy = {
    // `main` names a directory, whose index file loads
    legacy: ['<legacy>/lib/index.js', 'lib/index.js', 'lib/index.js'],
    'legacy/': ['<legacy>/', 'ERR_UNSUPPORTED_DIR_IMPORT', 'lib/index.js'],
    // An import names a file by its extension, and require() tries them
    'legacy/file': ['<legacy>/file', 'ERR_MODULE_NOT_FOUND', 'file.js'],
    'legacy/file.js': ['<legacy>/file.js', 'file.js', 'file.js'],
    'legacy/data': ['<legacy>/data', 'ERR_MODULE_NOT_FOUND', 'data.json'],
    'legacy/script': ['<legacy>/script', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
    'legacy/addon': ['<legacy>/addon', 'ERR_MODULE_NOT_FOUND', 'ERR_DLOPEN_FAILED'],
    'legacy/missing.js': ['<legacy>/missing.js', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
    // require() tries a file before a directory of the same name
    'legacy/both': ['<legacy>/both', 'ERR_UNSUPPORTED_DIR_IMPORT', 'both.js'],
    'legacy/both/': ['<legacy>/both/', 'ERR_UNSUPPORTED_DIR_IMPORT', 'both/index.js'],
    // A directory's package.json names its main for require()
    'legacy/sub': ['<legacy>/sub', 'ERR_UNSUPPORTED_DIR_IMPORT', 'sub/entry.js'],
    'legacy/broken': ['<legacy>/broken', 'ERR_UNSUPPORTED_DIR_IMPORT', 'MODULE_NOT_FOUND'],
    'legacy/indexed': ['<legacy>/indexed', 'ERR_UNSUPPORTED_DIR_IMPORT', 'indexed/index.js'],
    // A missing main falls back to the package's index file
    fallback: ['<fallback>/index.js', 'index.js', 'index.js'],
    nomain: ['ERR_MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'],
    // A package's type doesn't change the search
    'typed-module': ['<typed-module>/index.js', 'index.js', 'object'],
    'typed-module/file': ['<typed-module>/file', 'ERR_MODULE_NOT_FOUND', 'object'],
    // A subpath that starts with `/` stays in the package
    'legacy//file.js': ['<legacy>/file.js', 'file.js', 'file.js'],
    arraymain: ['<arraymain>/index.js', 'index.js', 'index.js'],
    slashmain: ['<slashmain>/lib/.js', 'ERR_MODULE_NOT_FOUND', 'lib.js'],
    slashindex: ['<slashindex>/lib/index.js', 'lib/index.js', 'lib/index.js'],
    dotmain: ['<dotmain>/lib/..js', 'ERR_MODULE_NOT_FOUND', 'lib.js'],
    // Relative requests in the package
    'legacy/relative.cjs': ['<legacy>/relative.cjs', relativeRequires, relativeRequires],
    // An ES module that awaits can't be required
    'legacy/relative.mjs': ['<legacy>/relative.mjs', relativeImports, 'ERR_REQUIRE_ASYNC_MODULE']
};

/**
 * Prints what \`import.meta.resolve()\`, an import, and a \`require()\` give
 * for each specifier that argv names, as \`expectedLegacy\` has them, or the
 * error's properties. The packages' and the project's paths become
 * placeholders.
 */
const legacyProbe = `import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const specifiers = JSON.parse(process.argv[2]);
const require = createRequire(import.meta.url);

const packageDirectory = /[^\\s']*\\/node_modules\\/(${legacyPackages.join('|')})\\//g;
const projectUrl = new URL('./', import.meta.url).href;
const normalize = text =>
    text === undefined
        ? undefined
        : text
              .replaceAll(packageDirectory, '<$1>/')
              .replaceAll(projectUrl, '<project>/')
              .replaceAll(fileURLToPath(projectUrl), '<project>/');

const describe = value => normalize(typeof value === 'string' ? value : typeof value);
const describeError = ({ name, code, message, url, path, requestPath, requireStack }) => ({
    name,
    code,
    message: normalize(message),
    url: normalize(url),
    path: normalize(path),
    requestPath,
    requireStack: requireStack?.map(normalize)
});

const results = {};
for (const specifier of specifiers) {
    const result = [];
    try {
        result.push(normalize(import.meta.resolve(specifier)));
    } catch (error) {
        result.push(describeError(error));
    }
    try {
        result.push(describe((await import(specifier)).default));
    } catch (error) {
        result.push(describeError(error));
    }
    try {
        result.push(describe(require(specifier)));
    } catch (error) {
        result.push(describeError(error));
    }
    results[specifier] = result;
}
console.log(JSON.stringify(results));
`;

/** What `legacyProbe` prints: a URL, a path, or a type, or an error */
type LegacyResult = string | { code: string; message: string; requestPath?: string };

type LegacyResolutions = Record<string, LegacyResult[]>;

const legacyProbeArgs = ['legacy-probe.mjs', JSON.stringify(Object.keys(expectedLegacy))];

/**
 * Registers a hook that fails where it runs for a package of the legacy
 * fixture, and the hooks before it, which run first. The resolutions show
 * where a hook defers what it should resolve itself.
 */
const guardedRegister = (
    registerHooks: string
): string => `import { registerHooks } from 'node:module';

const packagePattern = /^(?:${legacyPackages.join('|')})(?:\\/|$)/;
registerHooks({
    resolve(specifier, context, nextResolve) {
        if (packagePattern.test(specifier)) {
            throw Object.assign(new Error(\`The next hook resolves \${specifier}\`), { code: 'NEXT_HOOK' });
        }
        return nextResolve(specifier, context);
    }
});
${registerHooks}`;

/**
 * Leaves out of Node's messages the hint of its own resolver, which the hooks
 * don't give: \`Did you mean to import "pkg/file.js"?\`
 */
function withoutHints(resolutions: LegacyResolutions): LegacyResolutions {
    const withoutHint = (result: LegacyResult): LegacyResult =>
        typeof result === 'string'
            ? result
            : { ...result, message: result.message.replace(/\nDid you mean to import .*$/s, '') };

    return Object.fromEntries(
        Object.entries(resolutions).map(([specifier, results]) => [
            specifier,
            results.map(withoutHint)
        ])
    );
}

function withoutRequestPath(result: LegacyResult): unknown {
    return typeof result === 'string'
        ? result
        : Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'requestPath'));
}

/** Each resolution's URL or path, or its error's code */
function legacyCodes(resolutions: LegacyResolutions): unknown {
    return Object.fromEntries(
        Object.entries(resolutions).map(([specifier, results]) => [
            specifier,
            results.map(result => (typeof result === 'string' ? result : result.code))
        ])
    );
}

/**
 * Prints the import and the `require()` of each specifier that argv names,
 * from the project and from a module of the package: a URL, the path that a
 * file exports, or the error's name, code, and message. The packages' and the
 * project's paths become placeholders, which differ between installs.
 */
const exportsProbe = `import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { importMeta } from 'exported/probe';

const { exports, imports } = JSON.parse(process.argv[2]);

// A package's directory, as a path or a URL, which an install chooses
const packageDirectory = /\\S*\\/node_modules\\/(${['exported', 'mixed-keys', ...legacyPackages].join('|')})\\//g;
const projectUrl = new URL('./', import.meta.url).href;
const normalize = text =>
    text
        .replaceAll(packageDirectory, '<$1>/')
        .replaceAll(projectUrl, '<project>/')
        .replaceAll(fileURLToPath(projectUrl), '<project>/');

const attempt = resolve => {
    try {
        return normalize(resolve());
    } catch ({ name, code, message }) {
        return { name, code, message: normalize(message) };
    }
};

function resolutions(specifiers, meta) {
    const require = createRequire(meta.url);
    return Object.fromEntries(
        specifiers.map(specifier => [
            specifier,
            [attempt(() => meta.resolve(specifier)), attempt(() => require(specifier))]
        ])
    );
}

console.log(JSON.stringify({
    exports: resolutions(exports, import.meta),
    imports: resolutions(imports, importMeta)
}));
`;

type Resolution = string | { code: string };

interface ExportsResolutions {
    exports: Record<string, Resolution[]>;
    imports: Record<string, Resolution[]>;
}

const exportsProbeArgs = [
    'probe.mjs',
    JSON.stringify({ exports: Object.keys(expectedExports), imports: Object.keys(expectedImports) })
];

/**
 * Leaves out what the PnP and package-map hooks give apart from Node: the
 * messages of an empty import target, and `#/`, which Node 24.12 and 24.13
 * reject
 */
function withoutHookDifferences(resolutions: ExportsResolutions): ExportsResolutions {
    const { '#empty': empty, '#/internal': slashImport, ...imports } = resolutions.imports;
    const codes = empty.map(result => (typeof result === 'string' ? result : result.code));

    return {
        exports: resolutions.exports,
        imports: {
            ...imports,
            '#empty': codes,
            ...(!rejectsSlashImports && { '#/internal': slashImport })
        }
    };
}

/** Each resolution's URL or path, or its error's code */
function resolutionCodes(resolutions: ExportsResolutions): unknown {
    const codes = (field: Record<string, Resolution[]>): unknown =>
        Object.fromEntries(
            Object.entries(field).map(([specifier, results]) => [
                specifier,
                results.map(result => (typeof result === 'string' ? result : result.code))
            ])
        );

    return { exports: codes(resolutions.exports), imports: codes(resolutions.imports) };
}

/** The fixture in node_modules, as npm installs it, with a map of it */
const exportsProject = join(sandbox, 'exports-node-modules');
installNodeModules(exportsProject, [tarball]);
const realExportsProject = realpathSync(exportsProject);
writeFiles(join(exportsProject, 'node_modules'), { ...exportsFixture, ...legacyFixture });

const exportsProjectPackages = ['exported', 'mixed-keys', ...legacyPackages];
writeFiles(exportsProject, {
    'node_modules/.package-map.json': {
        packages: {
            project: {
                url: pathToFileURL(realExportsProject).href,
                dependencies: Object.fromEntries(exportsProjectPackages.map(name => [name, name]))
            },
            ...Object.fromEntries(
                exportsProjectPackages.map(name => [
                    name,
                    { url: pathToFileURL(join(realExportsProject, 'node_modules', name)).href }
                ])
            ),
            // The packages that the targets of its imports name, itself too
            exported: {
                url: pathToFileURL(join(realExportsProject, 'node_modules/exported')).href,
                dependencies: { legacy: 'legacy', nomain: 'nomain', exported: 'exported' }
            }
        }
    },
    'register.mjs': packageMapRegister,
    'register-guarded.mjs': guardedRegister(
        "const { resolve } = await import('@snovader/node-hooks/package-map');\nregisterHooks({ resolve });\n"
    ),
    'probe.mjs': exportsProbe,
    'legacy-probe.mjs': legacyProbe
});

let unhookedResolutions: ExportsResolutions | undefined;

/** What Node resolves without hooks, which ignores the map */
function resolveExportsWithoutHooks(): ExportsResolutions {
    unhookedResolutions ??= nodeJson(exportsProbeArgs, {
        cwd: exportsProject
    }) as ExportsResolutions;
    return unhookedResolutions;
}

test('Node resolves the exports fixture without hooks as the tables say', () => {
    assert.deepEqual(resolutionCodes(resolveExportsWithoutHooks()), {
        exports: expectedExports,
        imports: expectedImports
    });
});

test("package-map hook resolves packages' exports and imports as Node does without hooks, with Node's errors", () => {
    const hooked = nodeJson(['--import', './register.mjs', ...exportsProbeArgs], {
        cwd: exportsProject
    }) as ExportsResolutions;

    assert.deepEqual(resolutionCodes(hooked), {
        exports: expectedExports,
        imports: {
            ...expectedImports,
            '#/internal': ['<exported>/internal/a.js', 'internal/a.js']
        }
    });
    assert.deepEqual(
        withoutHookDifferences(hooked),
        withoutHookDifferences(resolveExportsWithoutHooks())
    );
});

test(
    "package-map hook resolves packages' exports and imports as Node's --experimental-package-map does",
    { skip: !hasNativePackageMap && 'this Node has no package maps' },
    () => {
        const hooked = nodeJson(['--import', './register.mjs', ...exportsProbeArgs], {
            cwd: exportsProject
        }) as ExportsResolutions;
        const native = nodeJson(
            ['--experimental-package-map=node_modules/.package-map.json', ...exportsProbeArgs],
            { cwd: exportsProject }
        ) as ExportsResolutions;

        // Node's option names the importer in the errors of a require()
        // whose package's exports fail, which Node doesn't without it
        const withExportsCodes = (resolutions: ExportsResolutions): unknown => ({
            exports: (resolutionCodes(resolutions) as ExportsResolutions).exports,
            imports: comparableImports(withoutHookDifferences(resolutions).imports)
        });
        assert.deepEqual(withExportsCodes(hooked), withExportsCodes(native));
    }
);

let unhookedLegacy: LegacyResolutions | undefined;

/** What Node resolves of the legacy fixture without hooks, in node_modules */
function resolveLegacyWithoutHooks(): LegacyResolutions {
    unhookedLegacy ??= nodeJson(legacyProbeArgs, { cwd: exportsProject }) as LegacyResolutions;
    return unhookedLegacy;
}

test('Node resolves packages without exports without hooks as the table says', () => {
    assert.deepEqual(legacyCodes(resolveLegacyWithoutHooks()), expectedLegacy);
});

test("package-map hook resolves packages without exports as Node does without hooks, with Node's errors, and without the next hook", () => {
    const hooked = nodeJson(['--import', './register-guarded.mjs', ...legacyProbeArgs], {
        cwd: exportsProject
    });

    assert.deepEqual(hooked, withoutHints(resolveLegacyWithoutHooks()));
});

test(
    "package-map hook resolves packages without exports as Node's --experimental-package-map does, where Node's option doesn't fail a require() with ENOENT",
    { skip: !hasNativePackageMap && 'this Node has no package maps' },
    () => {
        const hooked = nodeJson(['--import', './register.mjs', ...legacyProbeArgs], {
            cwd: exportsProject
        }) as LegacyResolutions;
        const native = nodeJson(
            ['--experimental-package-map=node_modules/.package-map.json', ...legacyProbeArgs],
            { cwd: exportsProject }
        ) as LegacyResolutions;

        // Node's option opens a file named `false` where require() finds no
        // file, as on Node 24.22.3 and 26.13.1, and names the request of a
        // missing main relative to the package
        const failsWithEnoent = Object.keys(native).filter(
            specifier => (native[specifier][2] as { code: string }).code === 'ENOENT'
        );
        assert.deepEqual(failsWithEnoent, ['legacy/script', 'legacy/missing.js', 'nomain']);

        const comparable = (resolutions: LegacyResolutions): unknown =>
            Object.fromEntries(
                Object.entries(resolutions)
                    .filter(([specifier]) => !failsWithEnoent.includes(specifier))
                    .map(([specifier, results]) => [specifier, results.map(withoutRequestPath)])
            );
        assert.deepEqual(comparable(hooked), comparable(withoutHints(native)));
    }
);

/**
 * The fixtures of packages with and without exports, which Yarn installs
 * with PnP, in its zip archives
 */
const pnpExportsProject = join(sandbox, 'exports-pnp');
const pnpRegister = `const { createRequire } = await import('node:module');
const { pathToFileURL } = await import('node:url');

const require = createRequire(import.meta.url);
const pnp = await import(pathToFileURL(require.resolve('@snovader/node-hooks/pnp')).href);
registerHooks({ resolve: pnp.resolve, load: pnp.load });
`;
writeFiles(pnpExportsProject, {
    ...exportsFixture,
    ...legacyFixture,
    'package.json': {
        name: 'exports-pnp',
        private: true,
        type: 'module',
        dependencies: {
            '@snovader/node-hooks': `file:${tarball}`,
            ...Object.fromEntries(exportsProjectPackages.map(name => [name, `file:./${name}`]))
        },
        dependenciesMeta: { '@snovader/node-hooks': { unplugged: true } }
    },
    // This temporary consumer creates its own lockfile, including in CI
    '.yarnrc.yml': 'nodeLinker: pnp\nenableTelemetry: false\nenableImmutableInstalls: false\n',
    'yarn.lock': '',
    // Only Yarn's CommonJS runtime runs, so the hooks are imported by path
    'register.mjs': `import { registerHooks } from 'node:module';\n\n${pnpRegister}`,
    'register-guarded.mjs': guardedRegister(pnpRegister),
    'probe.mjs': exportsProbe,
    'legacy-probe.mjs': legacyProbe
});
succeed(process.execPath, [YARN, 'install'], { cwd: pnpExportsProject });

test("PnP hooks resolve packages' exports and imports as Node does without hooks, with Node's errors", () => {
    const hooked = nodeJson(
        ['--require', './.pnp.cjs', '--import', './register.mjs', ...exportsProbeArgs],
        { cwd: pnpExportsProject }
    ) as ExportsResolutions;

    assert.deepEqual(resolutionCodes(hooked), {
        exports: expectedExports,
        imports: {
            ...expectedImports,
            '#/internal': ['<exported>/internal/a.js', 'internal/a.js']
        }
    });
    assert.deepEqual(
        withoutHookDifferences(hooked),
        withoutHookDifferences(resolveExportsWithoutHooks())
    );
});

test("PnP hooks resolve packages without exports as Node does without hooks, with Node's errors, and without the next hook", () => {
    const hooked = nodeJson(
        ['--require', './.pnp.cjs', '--import', './register-guarded.mjs', ...legacyProbeArgs],
        { cwd: pnpExportsProject }
    );

    assert.deepEqual(hooked, withoutHints(resolveLegacyWithoutHooks()));
});

/**
 * The manifest of the `dual` package, whose root exports name an ES module
 * for an import and CommonJS for a `require()`, beside an index file that a
 * resolution without the exports would find
 */
const dualManifest = `${JSON.stringify(
    {
        name: 'dual',
        version: '1.0.0',
        exports: { '.': { import: './entry.mjs', require: './actual.cjs' } }
    },
    null,
    4
)}\n`;

/** The files of the `dual` package besides its manifest, which export their names */
const dualFiles: Record<string, Content> = {
    'entry.mjs': "export default 'entry.mjs';\n",
    'actual.cjs': "module.exports = 'actual.cjs';\n",
    'index.js': "module.exports = 'index.js';\n"
};

const byteOrderMark = Buffer.from([0xef, 0xbb, 0xbf]);

// The manifest cut off before its last brace
const truncatedManifest = Buffer.from(dualManifest.slice(0, dualManifest.lastIndexOf('}')));

/**
 * The specifiers that `dualProbe` resolves, imports, and requires from the
 * project. The last is the relative path of a file in `dual`, whose package
 * scope is the package.json, and which `dualProbe` gives its path.
 */
const dualSpecifiers = ['dual', '#dual', 'dual/index.js', './<dual>/index.js'];

/**
 * What `import.meta.resolve()`, an import, `require.resolve()`, and a
 * `require()` give: a URL or a path, the value that a file exports, or a code
 */
type DualCodes = Record<string, string[]>;

const notExported = 'ERR_PACKAGE_PATH_NOT_EXPORTED';
const invalid = 'ERR_INVALID_PACKAGE_CONFIG';

const indexFile = ['<dual>/index.js', 'index.js', '<dual>/index.js', 'index.js'];

const exportedTargets: DualCodes = {
    dual: ['<dual>/entry.mjs', 'entry.mjs', '<dual>/actual.cjs', 'actual.cjs'],
    '#dual': ['<dual>/entry.mjs', 'entry.mjs', '<dual>/actual.cjs', 'actual.cjs'],
    'dual/index.js': [notExported, notExported, notExported, notExported],
    './<dual>/index.js': indexFile
};
const legacyIndex: DualCodes = Object.fromEntries(
    dualSpecifiers.map(specifier => [specifier, indexFile])
);
// require.resolve() of a file doesn't read its package scope, which an import
// reads for the file's format, and a require() as it loads the file
const invalidConfig: DualCodes = {
    dual: [invalid, invalid, invalid, invalid],
    '#dual': [invalid, invalid, invalid, invalid],
    'dual/index.js': [invalid, invalid, invalid, invalid],
    './<dual>/index.js': [invalid, invalid, '<dual>/index.js', invalid]
};

interface ManifestVariant {
    /** The bytes of the package.json, a directory in its place, or none */
    manifest?: Buffer | 'directory';
    /** Whether the package.json loses its permissions, so it can't be read */
    unreadable?: boolean;
    /** Whether the probe writes a valid package.json after its first round */
    repaired?: boolean;
    /** What each round gives, which is what the first gives unless repaired */
    expected: DualCodes;
}

/**
 * The package.json of `dual` in each variant of the project. Node skips one
 * leading byte order mark, and fails a package.json that isn't UTF-8 or a JSON
 * object with ERR_INVALID_PACKAGE_CONFIG, rather than resolving without it.
 */
const manifestVariants: Record<string, ManifestVariant> = {
    plain: { manifest: Buffer.from(dualManifest), expected: exportedTargets },
    bom: {
        manifest: Buffer.concat([byteOrderMark, Buffer.from(dualManifest)]),
        expected: exportedTargets
    },
    // A package without exports, whose `main` an import and a require() take
    'bom-main': {
        manifest: Buffer.concat([
            byteOrderMark,
            Buffer.from('{ "name": "dual", "version": "1.0.0", "main": "./actual.cjs" }\n')
        ]),
        expected: {
            dual: ['<dual>/actual.cjs', 'actual.cjs', '<dual>/actual.cjs', 'actual.cjs'],
            '#dual': ['<dual>/actual.cjs', 'actual.cjs', '<dual>/actual.cjs', 'actual.cjs'],
            'dual/index.js': indexFile,
            './<dual>/index.js': indexFile
        }
    },
    'two-boms': {
        manifest: Buffer.concat([byteOrderMark, byteOrderMark, Buffer.from(dualManifest)]),
        expected: invalidConfig
    },
    malformed: { manifest: truncatedManifest, expected: invalidConfig },
    // A description with a byte that UTF-8 never has, which decoding would
    // replace with U+FFFD
    'invalid-utf8': {
        manifest: Buffer.concat([
            byteOrderMark,
            Buffer.from('{ "description": "'),
            Buffer.from([0xff]),
            Buffer.from(`",${dualManifest.slice(1)}`)
        ]),
        expected: invalidConfig
    },
    array: { manifest: Buffer.from('[]\n'), expected: invalidConfig },
    // Node reads it again after an error, and finds the exports
    repaired: {
        manifest: truncatedManifest,
        repaired: true,
        expected: invalidConfig
    },
    // Node takes a package.json that is a directory as missing
    directory: { manifest: 'directory', expected: legacyIndex },
    absent: { expected: legacyIndex },
    // Only for a user other than root, which reads a file without permissions
    ...(process.getuid?.() !== 0 && {
        unreadable: {
            manifest: Buffer.from(dualManifest),
            unreadable: true,
            expected: invalidConfig
        }
    })
};

// Node 24.21 and 26.8 fail a package.json that is there and can't be read.
// Earlier releases take it as missing, which the hooks don't.
const nativeReadsUnreadableAsMissing = /^v(24\.(1\d|20)|26\.[0-7])\./.test(process.version);

/**
 * Prints what `import.meta.resolve()`, an import, `require.resolve()`, and a
 * `require()` of each specifier give in two rounds: the URL or the path, the
 * value that a file exports, or the error's name, code, and message. Between
 * the rounds, it writes the manifest that argv names, if any. The package's
 * and the project's paths become placeholders.
 */
const dualProbe = `import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const [packagePath, repairedManifest] = process.argv.slice(2);
const require = createRequire(import.meta.url);

const packageUrl = new URL(packagePath, import.meta.url);
const projectUrl = new URL('./', import.meta.url);
const normalize = text =>
    [[packageUrl, '<dual>/'], [projectUrl, '<project>/']].reduce(
        (result, [url, placeholder]) =>
            result.replaceAll(url.href, placeholder).replaceAll(fileURLToPath(url), placeholder),
        text
    );

const attempt = async load => {
    try {
        return await load();
    } catch ({ name, code, message }) {
        return { name, code, message: normalize(message) };
    }
};

async function round() {
    const results = {};
    for (const specifier of ${JSON.stringify(dualSpecifiers)}) {
        const request = specifier.replace('<dual>/', packagePath);
        results[specifier] = [
            await attempt(() => normalize(import.meta.resolve(request))),
            await attempt(async () => (await import(request)).default),
            await attempt(() => normalize(require.resolve(request))),
            await attempt(() => require(request))
        ];
    }
    return results;
}

const first = await round();
if (repairedManifest) {
    writeFileSync(new URL('package.json', packageUrl), repairedManifest);
}
console.log(JSON.stringify([first, await round()]));
`;

type DualResult = string | { name: string; code: string; message: string };

/** What `dualProbe` prints: what each round gives for each specifier */
type DualRounds = Array<Record<string, DualResult[]>>;

/**
 * The project of each variant, with the files that `variantFiles` gives it,
 * such as its package.json, which imports `dual` as `#dual` too
 */
function manifestProjectFiles(
    packagePath: string,
    variantFiles: (variant: string) => Record<string, Content>
): Record<string, Content> {
    const files: Record<string, Content> = {};

    for (const variant of Object.keys(manifestVariants)) {
        Object.assign(files, variantFiles(variant));
        files[`${variant}/probe.mjs`] = dualProbe;
        for (const [path, content] of Object.entries(dualFiles)) {
            files[`${variant}/${packagePath}${path}`] = content;
        }
    }

    return files;
}

/**
 * Writes the package.json of a variant's `dual`, after the package manager
 * installed it, and checks its bytes, which a package manager could rewrite
 */
function writeDualManifest(packageDirectory: string, variant: ManifestVariant): void {
    const path = join(packageDirectory, 'package.json');
    rmSync(path, { recursive: true, force: true });

    const { manifest, unreadable } = variant;
    if (manifest === 'directory') {
        mkdirSync(path);
    } else if (manifest) {
        writeFileSync(path, manifest);
        assert.deepEqual(readFileSync(path), manifest);
    }

    if (unreadable) {
        chmodSync(path, 0o000);
    }
}

/**
 * Runs `dualProbe` in each variant's project, with the manifest written anew,
 * as the first round reads it
 */
function probeManifests(
    project: string,
    packagePath: string,
    args: string[]
): Record<string, DualRounds> {
    const results: Record<string, DualRounds> = {};

    for (const [name, variant] of Object.entries(manifestVariants)) {
        const directory = join(project, name);
        writeDualManifest(join(directory, packagePath), variant);

        const repairedManifest = variant.repaired ? dualManifest : '';
        results[name] = nodeJson([...args, 'probe.mjs', packagePath, repairedManifest], {
            cwd: directory
        }) as DualRounds;
    }

    return results;
}

/** Each result's value, or its error's code */
function dualCodes(rounds: DualRounds): DualCodes[] {
    return rounds.map(round =>
        Object.fromEntries(
            Object.entries(round).map(([specifier, results]) => [
                specifier,
                results.map(result => (typeof result === 'string' ? result : result.code))
            ])
        )
    );
}

/** What each round of a variant gives, as `dualCodes` has it */
function expectedDualCodes({ expected, repaired }: ManifestVariant): DualCodes[] {
    return [expected, repaired ? exportedTargets : expected];
}

/**
 * What the package-map hook gives in each round of a variant. It leaves a
 * relative path to Node, which reads the file's package scope, and takes one
 * that it can't read as missing where `nativeReadsUnreadableAsMissing` says.
 */
function expectedMapCodes(name: string, variant: ManifestVariant): DualCodes[] {
    if (name !== 'unreadable' || !nativeReadsUnreadableAsMissing) {
        return expectedDualCodes(variant);
    }

    // The unreadable variant isn't repaired, so both rounds give the same
    const expected = { ...variant.expected, './<dual>/index.js': indexFile };
    return [expected, expected];
}

/**
 * What the hooks give in each round, without the require.resolve() of each
 * specifier on Node 24.12 to 24.14, which don't run the hooks for it
 */
function hookedColumns<Result>(
    rounds: Array<Record<string, Result[]>>
): Array<Record<string, Result[]>> {
    return requireResolveSkipsHooks ? rounds.map(withoutRequireResolve) : rounds;
}

function withoutRequireResolve<Result>(round: Record<string, Result[]>): Record<string, Result[]> {
    const results: Record<string, Result[]> = {};
    for (const [specifier, specifierResults] of Object.entries(round)) {
        results[specifier] = specifierResults.toSpliced(2, 1);
    }

    return results;
}

/**
 * What both the hooks and Node give: without the unreadable variant where
 * Node takes its package.json as missing, and the hooks fail it, and without
 * what `hookedColumns` leaves out
 */
function comparableManifests(results: Record<string, DualRounds>): Record<string, DualRounds> {
    const comparable: Record<string, DualRounds> = {};
    for (const [name, rounds] of Object.entries(results)) {
        if (name !== 'unreadable' || !nativeReadsUnreadableAsMissing) {
            comparable[name] = hookedColumns(rounds);
        }
    }

    return comparable;
}

/**
 * What the package-map hook and Node's --experimental-package-map both give.
 * Some releases of Node's option fail a require() of a subpath import, as
 * `nativeFailsRequiredImports` says. Node's option also names the importer
 * in the error of a require() of a subpath that the exports don't export,
 * which Node doesn't without it.
 */
function comparableWithNativeMap(results: Record<string, DualRounds>): unknown {
    const comparable = Object.entries(comparableManifests(results)).map(([name, rounds]) => [
        name,
        rounds.map(comparableMapRound)
    ]);

    return Object.fromEntries(comparable);
}

function comparableMapRound(round: Record<string, DualResult[]>): Record<string, DualResult[]> {
    const withoutExportsMessage = (result: DualResult): DualResult =>
        typeof result !== 'string' && result.code === notExported ? result.code : result;

    const comparable: Record<string, DualResult[]> = {};
    for (const [specifier, results] of Object.entries(round)) {
        const compared =
            nativeFailsRequiredImports && specifier[0] === '#' ? results.slice(0, 2) : results;
        comparable[specifier] = compared.map(withoutExportsMessage);
    }

    return comparable;
}

/**
 * The variants in node_modules, under the exports fixture's project, which
 * has the package-map hook installed
 */
const manifestsProject = join(exportsProject, 'manifests');
const realManifestsProject = join(realExportsProject, 'manifests');

/** A variant's package.json, and its map, which names its project and `dual` */
function mappedVariantFiles(variant: string): Record<string, Content> {
    const directory = join(realManifestsProject, variant);

    return {
        [`${variant}/package.json`]: { name: `app-${variant}`, imports: { '#dual': 'dual' } },
        [`${variant}/node_modules/.package-map.json`]: {
            packages: {
                project: { url: pathToFileURL(directory).href, dependencies: { dual: 'dual' } },
                dual: { url: pathToFileURL(join(directory, 'node_modules/dual')).href }
            }
        }
    };
}

writeFiles(manifestsProject, {
    ...manifestProjectFiles('node_modules/dual/', mappedVariantFiles),
    'register.mjs': packageMapRegister,
    'register-cache.mjs': `import { registerHooks } from 'node:module';
import * as cache from '@snovader/node-hooks/cache';
import { resolve } from '@snovader/node-hooks/package-map';

registerHooks({ resolve });
registerHooks({ resolve: cache.resolve });
`
});

let unhookedManifests: Record<string, DualRounds> | undefined;

/** What Node resolves in each variant without hooks */
function resolveManifestsWithoutHooks(): Record<string, DualRounds> {
    unhookedManifests ??= probeManifests(manifestsProject, 'node_modules/dual/', []);
    return unhookedManifests;
}

test('Node skips one byte order mark of a package.json, and fails one that is not UTF-8 or a JSON object, without hooks', () => {
    const native = resolveManifestsWithoutHooks();

    for (const [name, variant] of Object.entries(manifestVariants)) {
        const expected =
            name === 'unreadable' && nativeReadsUnreadableAsMissing
                ? [legacyIndex, legacyIndex]
                : expectedDualCodes(variant);
        assert.deepEqual(dualCodes(native[name]), expected, name);
    }
});

for (const [hooks, register] of [
    ['package-map hook', '../register.mjs'],
    ['package-map hook behind the cache hook', '../register-cache.mjs']
]) {
    test(`${hooks} reads a package.json with a byte order mark, and fails one that is not UTF-8 or a JSON object, as Node does without hooks`, () => {
        const hooked = probeManifests(manifestsProject, 'node_modules/dual/', [
            '--import',
            register
        ]);

        for (const [name, variant] of Object.entries(manifestVariants)) {
            assert.deepEqual(
                hookedColumns(dualCodes(hooked[name])),
                hookedColumns(expectedMapCodes(name, variant)),
                name
            );
        }
        assert.deepEqual(
            comparableManifests(hooked),
            comparableManifests(resolveManifestsWithoutHooks())
        );
    });
}

test(
    "package-map hook reads a package.json with a byte order mark, and fails one that is not UTF-8 or a JSON object, as Node's --experimental-package-map does",
    { skip: !hasNativePackageMap && 'this Node has no package maps' },
    () => {
        const hooked = probeManifests(manifestsProject, 'node_modules/dual/', [
            '--import',
            '../register.mjs'
        ]);
        const native = probeManifests(manifestsProject, 'node_modules/dual/', [
            '--experimental-package-map=node_modules/.package-map.json'
        ]);

        assert.deepEqual(comparableWithNativeMap(hooked), comparableWithNativeMap(native));
    }
);

/** The variants in a Yarn PnP project, whose workspaces link their `dual` */
const pnpManifestsProject = join(sandbox, 'manifests-pnp');
writeFiles(pnpManifestsProject, {
    ...manifestProjectFiles('dual/', variant => ({
        [`${variant}/package.json`]: {
            name: `app-${variant}`,
            private: true,
            imports: { '#dual': 'dual' },
            // Yarn reads no manifest of a linked directory
            dependencies: { dual: 'link:./dual' }
        }
    })),
    'register.mjs': `import { registerHooks } from 'node:module';\n\n${pnpRegister}`,
    'register-cache.mjs': `import { registerHooks } from 'node:module';

${pnpRegister}const cache = await import(pathToFileURL(require.resolve('@snovader/node-hooks/cache')).href);
registerHooks({ resolve: cache.resolve });
`
});
installPnp(pnpManifestsProject, {
    workspaces: Object.keys(manifestVariants),
    dependencies: { '@snovader/node-hooks': `file:${tarball}` },
    dependenciesMeta: { '@snovader/node-hooks': { unplugged: true } }
});

for (const [hooks, register] of [
    ['PnP hooks', '../register.mjs'],
    ['PnP hooks behind the cache hook', '../register-cache.mjs']
]) {
    test(`${hooks} read a package.json with a byte order mark, and fail one that is not UTF-8 or a JSON object, as Node does without hooks`, () => {
        const hooked = probeManifests(pnpManifestsProject, 'dual/', [
            '--require',
            '../.pnp.cjs',
            '--import',
            register
        ]);

        for (const [name, variant] of Object.entries(manifestVariants)) {
            assert.deepEqual(
                hookedColumns(dualCodes(hooked[name])),
                hookedColumns(expectedDualCodes(variant)),
                name
            );
        }
        assert.deepEqual(
            comparableManifests(hooked),
            comparableManifests(resolveManifestsWithoutHooks())
        );
    });
}

/**
 * Imports specifiers from a `data:` module, which has no directory or
 * package: file URLs, a package, and a relative path. Prints what each
 * exports, or the error's code and message.
 */
const dataParentProbe = `const fileUrl = path => new URL(path, import.meta.url).href;
const specifiers = [fileUrl('./legacy/file.js'), fileUrl('./missing.js'), 'legacy', './legacy/file.js'];

const results = [];
for (const specifier of specifiers) {
    const source = \`export default (await import(\${JSON.stringify(specifier)})).default;\`;
    try {
        results.push((await import(\`data:text/javascript,\${encodeURIComponent(source)}\`)).default);
    } catch ({ code, message }) {
        results.push({ code, message });
    }
}
console.log(JSON.stringify(results));
`;

test('PnP hooks resolve a file URL from a data: module, and leave the rest to Node, as Node does', () => {
    writeFiles(pnpExportsProject, { 'data-parent.mjs': dataParentProbe });
    const run = (args: string[]): unknown =>
        nodeJson(['--require', './.pnp.cjs', ...args, 'data-parent.mjs'], {
            cwd: pnpExportsProject
        });

    const hooked = run(['--import', './register.mjs']) as LegacyResult[];

    assert.deepEqual(
        hooked.map(result => (typeof result === 'string' ? result : result.code)),
        [
            'file.js',
            'ERR_MODULE_NOT_FOUND',
            'ERR_UNSUPPORTED_RESOLVE_REQUEST',
            'ERR_UNSUPPORTED_RESOLVE_REQUEST'
        ]
    );
    assert.deepEqual(hooked, run([]));
});

/** A case for the package-map resolve hook, which `packageMapProbe` runs */
interface PackageMapProbe {
    windows: boolean;
    cwd: string;
    nodeOptions?: string;
    files: Record<string, unknown>;
    specifier: string;
    /** Missing for an entry point */
    parentURL?: string;
    /** Whether an error prints its message as well as its code */
    withMessage?: boolean;
}

/**
 * Runs the package-map resolve hook on Windows or POSIX paths on any
 * platform, as `pathProbe` does, with the working directory and NODE_OPTIONS
 * of the case. It runs in the project of hand-written maps.
 */
const packageMapProbe = `import fs from 'node:fs';

const { windows, cwd, nodeOptions, files, specifier, parentURL, withMessage } = JSON.parse(process.argv[2]);

if (windows !== (process.platform === 'win32')) {
    Object.defineProperty(process, 'platform', { value: windows ? 'win32' : 'linux' });
}
const { resolve } = await import('@snovader/node-hooks/package-map');

process.cwd = () => cwd;
process.env.NODE_OPTIONS = nodeOptions ?? '';
fs.readFileSync = (path, encoding) => {
    if (!Object.hasOwn(files, path)) {
        throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
    }
    const text = JSON.stringify(files[path]);
    return encoding ? text : Buffer.from(text);
};
fs.statSync = path => (Object.hasOwn(files, path) ? { isFile: () => true } : undefined);
fs.realpathSync = path => path;

try {
    const context = { parentURL, conditions: ['node', 'import'] };
    const { url } = resolve(specifier, context, () => ({ url: 'next' }));
    console.log(JSON.stringify({ url }));
} catch (error) {
    console.log(JSON.stringify({ error: error.code, ...(withMessage && { message: error.message }) }));
}
`;

function probePackageMap(probeCase: PackageMapProbe): unknown {
    writeFiles(mapProject, { 'platform-paths/probe.mjs': packageMapProbe });
    return nodeJson(['platform-paths/probe.mjs', JSON.stringify(probeCase)], { cwd: mapProject });
}

/** A map whose root package, at `root`, depends on a package with exports */
function rootWithDependency(
    root: string,
    mapDirectory = `${root}/node_modules`
): Record<string, unknown> {
    return {
        [`${mapDirectory}/.package-map.json`]: {
            packages: {
                '.': { url: '..', dependencies: { dependency: 'dependency' } },
                dependency: { url: './dependency' }
            }
        },
        [`${root}/node_modules/dependency/package.json`]: { exports: './index.js' }
    };
}

interface PackageMapPathCase {
    name: string;
    probe: PackageMapProbe;
    expected: unknown;
}

const packageMapPathCases: PackageMapPathCase[] = [
    {
        name: 'Windows paths: package-map resolve finds the map above the working directory on a drive',
        probe: {
            windows: true,
            cwd: 'C:\\project\\src',
            files: rootWithDependency('C:/project'),
            specifier: 'dependency',
            parentURL: 'file:///C:/project/src/a.js'
        },
        expected: { url: 'file:///C:/project/node_modules/dependency/index.js' }
    },
    {
        name: "Windows paths: package-map resolve finds a package at a drive's root",
        probe: {
            windows: true,
            cwd: 'C:\\project',
            files: rootWithDependency('C:', 'C:/node_modules'),
            specifier: 'dependency',
            parentURL: 'file:///C:/a.js'
        },
        expected: { url: 'file:///C:/node_modules/dependency/index.js' }
    },
    {
        name: 'Windows paths: package-map resolve finds the map on a UNC share',
        probe: {
            windows: true,
            cwd: '\\\\server\\share\\project',
            files: rootWithDependency('//server/share/project'),
            specifier: 'dependency',
            parentURL: 'file://server/share/project/a.js'
        },
        expected: { url: 'file://server/share/project/node_modules/dependency/index.js' }
    },
    {
        name: 'Windows paths: package-map resolve reads a map that NODE_OPTIONS names by a path with backslashes',
        probe: {
            windows: true,
            cwd: 'C:\\elsewhere',
            nodeOptions: '--experimental-package-map=C:\\project\\node_modules\\.package-map.json',
            files: rootWithDependency('C:/project'),
            specifier: 'dependency',
            parentURL: 'file:///C:/project/a.js'
        },
        expected: { url: 'file:///C:/project/node_modules/dependency/index.js' }
    },
    {
        name: 'Windows paths: package-map resolve reads a map that NODE_OPTIONS names relative to the working directory',
        probe: {
            windows: true,
            cwd: 'C:\\project',
            nodeOptions: '--experimental-package-map node_modules\\.package-map.json',
            files: rootWithDependency('C:/project'),
            specifier: 'dependency',
            parentURL: 'file:///C:/project/a.js'
        },
        expected: { url: 'file:///C:/project/node_modules/dependency/index.js' }
    },
    {
        name: 'Windows paths: package-map resolve finds the package that a subpath import names through the map',
        probe: {
            windows: true,
            cwd: 'C:\\project',
            files: {
                ...rootWithDependency('C:/project'),
                'C:/project/package.json': { imports: { '#dependency': 'dependency' } }
            },
            specifier: '#dependency',
            parentURL: 'file:///C:/project/src/a.js'
        },
        expected: { url: 'file:///C:/project/node_modules/dependency/index.js' }
    },
    {
        name: 'Windows paths: package-map resolve throws for an importer on another drive',
        probe: {
            windows: true,
            cwd: 'C:\\project',
            files: rootWithDependency('C:/project'),
            specifier: 'dependency',
            parentURL: 'file:///D:/project/a.js'
        },
        expected: { error: 'ERR_PACKAGE_MAP_EXTERNAL_FILE' }
    },
    {
        name: 'Windows paths: package-map resolve finds the main of a package without exports on a UNC share',
        probe: {
            windows: true,
            cwd: '\\\\server\\share\\project',
            files: {
                ...rootWithDependency('//server/share/project'),
                '//server/share/project/node_modules/dependency/package.json': {
                    main: './lib/../main'
                },
                '//server/share/project/node_modules/dependency/main.js': ''
            },
            specifier: 'dependency',
            parentURL: 'file://server/share/project/a.js'
        },
        expected: { url: 'file://server/share/project/node_modules/dependency/main.js' }
    },
    {
        name: 'Windows paths: package-map resolve finds the main of a package without exports on a drive',
        probe: {
            windows: true,
            cwd: 'C:\\project',
            files: {
                ...rootWithDependency('C:/project'),
                'C:/project/node_modules/dependency/package.json': { main: 'lib/../main/' },
                'C:/project/node_modules/dependency/main/index.js': ''
            },
            specifier: 'dependency',
            parentURL: 'file:///C:/project/a.js'
        },
        expected: { url: 'file:///C:/project/node_modules/dependency/main/index.js' }
    },
    {
        name: 'POSIX paths: package-map resolve keeps backslashes in directory names',
        probe: {
            windows: false,
            cwd: '/back\\slash',
            files: rootWithDependency('/back\\slash'),
            specifier: 'dependency',
            parentURL: 'file:///back%5Cslash/a.js'
        },
        expected: { url: 'file:///back%5Cslash/node_modules/dependency/index.js' }
    },
    {
        name: 'POSIX paths: package-map resolve names the working directory with a trailing slash where there is no parent, as Node does',
        probe: {
            windows: false,
            cwd: '/project',
            files: rootWithDependency('/project'),
            specifier: 'undeclared',
            withMessage: true
        },
        expected: {
            error: 'ERR_MODULE_NOT_FOUND',
            message: "Cannot find package 'undeclared' imported from /project/"
        }
    },
    {
        name: 'POSIX paths: package-map resolve tries suffixes on the path of a main of `.`, and fails where the URL of the main with the suffix is missing, as Node does',
        probe: {
            windows: false,
            cwd: '/project',
            files: {
                ...rootWithDependency('/project'),
                '/project/node_modules/dependency/package.json': { main: '.' },
                '/project/node_modules/dependency.js': '',
                '/project/node_modules/dependency/index.js': ''
            },
            specifier: 'dependency',
            parentURL: 'file:///project/a.js'
        },
        expected: { error: 'ERR_MODULE_NOT_FOUND' }
    }
];

for (const { name, probe, expected } of packageMapPathCases) {
    test(name, () => assert.deepEqual(probePackageMap(probe), expected));
}

describe("with hypotes' module mocks", () => {
    // hypotes/register moves vi.mock() above a module's imports, and appends
    // a source map of its own, which the TypeScript hook maps through when
    // it runs first, and which maps through the TypeScript hook's otherwise
    const directory = join(sandbox, 'hypotes-consumer');
    // hypotes, and its optional peer dependencies that hoist vi.mock()
    installNodeModules(directory, [
        tarball,
        atInstalledVersion('hypotes'),
        atInstalledVersion('oxc-parser'),
        atInstalledVersion('magic-string')
    ]);
    writeFiles(directory, {
        'greet.ts':
            'export function greet(name: string): string {\n    return `hello ${name}`;\n}\n',
        'greet.test.ts': `import { expect, it, vi } from 'hypotes';
import { greet } from './greet.ts';

interface Shape {
    width: number;
}

enum Direction {
    Up = 'up'
}

vi.mock('./greet.ts', () => ({ greet: (name: string) => \`mocked \${name}\` }));

it('mocks the module, and maps the stack to the TypeScript', () => {
    const shape: Shape = { width: 1 };
    expect(greet(Direction.Up)).toBe('mocked up');
    console.log(\`stack \${new Error(\`width \${shape.width}\`).stack}\`);
});
`
    });

    // Unset, node:test reports to the runner of this test file
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;

    const preloads = ['hypotes/register', register];
    for (const order of [preloads, preloads.toReversed()]) {
        test(`maps a stack trace with --import ${order.join(' --import ')}`, () => {
            const output = succeed(
                process.execPath,
                [
                    '--enable-source-maps',
                    '--no-strip-types',
                    ...order.flatMap(preload => ['--import', preload]),
                    '--test',
                    'greet.test.ts'
                ],
                { cwd: directory, env }
            );

            // Where `new Error()` is in the TypeScript
            assert.match(output, /stack Error: width 1\n\s+at .*greet\.test\.ts:17:26\)$/m);
        });
    }
});
