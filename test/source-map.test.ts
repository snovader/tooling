import assert from 'node:assert/strict';
import { readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import type * as SourceMap from '@snovader/source-map';
import { createSandbox, installNodeModules, pack } from './consumers.ts';

const sandbox = createSandbox();
const consumer = join(sandbox, 'consumer');
// Yarn packs the exports of publishConfig, which name the build
const tarball = pack('@snovader/source-map', sandbox);
installNodeModules(consumer, [tarball]);
const installed = realpathSync(join(consumer, 'node_modules/@snovader/source-map'));

after(() => rmSync(sandbox, { recursive: true, force: true }));

const {
    appendInlineSourceMap,
    ChainedNames,
    ChainedSources,
    decodeMappings,
    findSegment,
    indexSourceMap,
    isInputSourceMap,
    MappingsEncoder,
    splitInlineSourceMap,
    STRIDE
} = (await import(pathToFileURL(join(installed, 'dist/index.js')).href)) as typeof SourceMap;

/** A source map's comment, as a base64 data URL of the value's JSON */
function mapComment(map: unknown, prefix = 'data:application/json;base64,'): string {
    const encoded = Buffer.from(JSON.stringify(map)).toString('base64');
    return `//# sourceMappingURL=${prefix}${encoded}`;
}

/** The segments of each line, as arrays of `STRIDE` numbers */
function segmentsOf(lines: number[][]): number[][][] {
    return lines.map(line =>
        Array.from({ length: line.length / STRIDE }, (_, index) =>
            line.slice(index * STRIDE, (index + 1) * STRIDE)
        )
    );
}

const map = { version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA' };

test('the packed package exports its build, with types, and has no dependencies', () => {
    const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as {
        exports: unknown;
        dependencies?: unknown;
    };
    assert.deepEqual(manifest.exports, {
        '.': { types: './dist/index.d.ts', default: './dist/index.js' }
    });
    assert.equal(manifest.dependencies, undefined);
    assert.ok(readdirSync(join(installed, 'dist')).includes('index.d.ts'));
});

describe('splitInlineSourceMap', () => {
    test('splits a base64 map off the end of the code', () => {
        const code = 'export const a = 1;\n';
        assert.deepEqual(splitInlineSourceMap(`${code}${mapComment(map)}\n`), { code, map });
    });

    test('splits a map with a charset, followed by whitespace', () => {
        const code = 'export const a = 1;\n';
        const comment = mapComment(map, 'data:application/json;charset=utf-8;base64,');
        assert.deepEqual(splitInlineSourceMap(`${code}${comment}\r\n\t \r\n`), {
            code,
            map
        });
    });

    test('splits the last of two maps, and leaves the first in the code', () => {
        const code = `export const a = 1;\n${mapComment({ ...map, sources: ['first.ts'] })}\n`;
        assert.deepEqual(splitInlineSourceMap(`${code}${mapComment(map)}`), { code, map });
    });

    test('splits a map whose names and contents are null, as one without them', () => {
        const code = 'export const a = 1;\n';
        const nulls = { ...map, names: null, sourcesContent: null };
        const split = splitInlineSourceMap(code + mapComment(nulls));
        assert.deepEqual(split, { code, map: nulls });

        const index = indexSourceMap(split.map);
        assert.deepEqual(index.names, []);
        assert.equal(index.sourcesContent, undefined);
    });

    test('leaves code without a map as it is', () => {
        for (const source of ['', 'export const a = 1;\n', 'const b = a\n', 'const c = d']) {
            assert.deepEqual(splitInlineSourceMap(source), { code: source, map: undefined });
        }
    });

    test('leaves a map that code follows in the code', () => {
        const source = `${mapComment(map)}\nexport const a = 1`;
        assert.deepEqual(splitInlineSourceMap(source), { code: source, map: undefined });
    });

    test('leaves a map that is not a base64 data URL of JSON in the code', () => {
        for (const url of ['map.js.map', 'data:text/plain;base64,e30=']) {
            const source = `const a = 1;\n//# sourceMappingURL=${url}`;
            assert.deepEqual(splitInlineSourceMap(source), { code: source, map: undefined });
        }
    });

    test('splits off and drops a map that does not parse or is not a source map', () => {
        const code = 'export const a = 1;\n';
        for (const comment of [
            '//# sourceMappingURL=data:application/json;base64,bm90IGpzb24=',
            mapComment({ version: 3 }),
            mapComment({ ...map, names: 'a' }),
            mapComment({ ...map, sourcesContent: 'a' }),
            mapComment({ sections: [{ offset: { line: 0 }, map }] }),
            mapComment(null)
        ]) {
            assert.deepEqual(splitInlineSourceMap(code + comment), { code, map: undefined });
        }
    });
});

test('appendInlineSourceMap appends a map that splitInlineSourceMap splits off', () => {
    const code = 'export const a = 1;';
    const appended = appendInlineSourceMap(code, map);

    assert.match(appended, /\n\/\/# sourceMappingURL=data:application\/json;base64,[\w+/=]+\n$/);
    assert.deepEqual(splitInlineSourceMap(appended), { code: `${code}\n`, map });
});

describe('decodeMappings', () => {
    test('decodes segments by line, with names, and columns from 0 on each line', () => {
        // The second line's fields are relative to the first's, but its column
        assert.deepEqual(segmentsOf(decodeMappings('AAAA,EAAEA;CAAC,GACEC;;')), [
            [
                [0, 0, 0, 0, -1],
                [2, 0, 0, 2, 0]
            ],
            [
                [1, 0, 0, 3, -1],
                [4, 0, 1, 5, 1]
            ],
            [],
            []
        ]);
    });

    test('decodes values of more than one digit, and negative values', () => {
        // 16 is gAA's column, and -16 is the next segment's change of it
        assert.deepEqual(segmentsOf(decodeMappings('gBAAgB;AAAhB')), [
            [[16, 0, 0, 16, -1]],
            [[0, 0, 0, 0, -1]]
        ]);
    });

    test('leaves out segments without a source, unless told to keep them', () => {
        assert.deepEqual(segmentsOf(decodeMappings('AAAA,E,EAAE')), [
            [
                [0, 0, 0, 0, -1],
                [4, 0, 0, 2, -1]
            ]
        ]);
        assert.deepEqual(segmentsOf(decodeMappings('AAAA,E,EAAE', { unmapped: true })), [
            [
                [0, 0, 0, 0, -1],
                [2, -1, -1, -1, -1],
                [4, 0, 0, 2, -1]
            ]
        ]);
    });

    test('decodes invalid mappings to some positions, without throwing', () => {
        assert.equal(decodeMappings('!!!!;@@@@').length, 2);
    });
});

test('findSegment finds the last segment at or before a column', () => {
    const [line] = decodeMappings('EAAA,EAAE,IAAE');
    assert.deepEqual(
        [0, 2, 3, 4, 8, 100].map(column => findSegment(line, column)),
        [-1, 0, 0, STRIDE, 2 * STRIDE, 2 * STRIDE]
    );
    assert.equal(findSegment([], 0), -1);
});

describe('indexSourceMap', () => {
    test("indexes a map's segments, sources, contents, names and sourceRoot", () => {
        const index = indexSourceMap({
            sources: ['a.ts', null],
            sourcesContent: ['a', null],
            names: ['first'],
            sourceRoot: '',
            mappings: 'AAAAA,E,ECAA'
        });

        assert.deepEqual(segmentsOf(index.lines), [
            [
                [0, 0, 0, 0, 0],
                [4, 1, 0, 0, -1]
            ]
        ]);
        assert.deepEqual(
            { ...index, lines: undefined },
            {
                lines: undefined,
                sources: ['a.ts', null],
                sourcesContent: ['a', null],
                names: ['first'],
                sourceRoot: ''
            }
        );
    });

    test("moves an index map's sections to where they start, after the sources and names before them", () => {
        const index = indexSourceMap({
            sections: [
                {
                    offset: { line: 1, column: 2 },
                    map: { sources: ['a.ts'], names: ['a'], mappings: 'AAAAA,CAAC;AACA' }
                },
                {
                    offset: { line: 2, column: 4 },
                    map: {
                        sources: ['b.ts'],
                        sourcesContent: ['b'],
                        names: ['b'],
                        sourceRoot: 'root/',
                        mappings: 'AAAAA;;AAAA'
                    }
                }
            ]
        });

        assert.deepEqual(segmentsOf(index.lines), [
            [],
            [
                [2, 0, 0, 0, 0],
                [3, 0, 0, 1, -1]
            ],
            [
                [0, 0, 1, 1, -1],
                [4, 1, 0, 0, 1]
            ],
            [],
            [[0, 1, 0, 0, -1]]
        ]);
        assert.deepEqual(index.sources, ['a.ts', 'b.ts']);
        assert.deepEqual(index.sourcesContent, [null, 'b']);
        assert.deepEqual(index.names, ['a', 'b']);
        assert.equal(index.sourceRoot, undefined);
    });

    test('gives no contents for an index map whose sections have none', () => {
        const index = indexSourceMap({
            sections: [{ offset: { line: 0, column: 0 }, map: { sources: ['a.ts'], mappings: '' } }]
        });
        assert.equal(index.sourcesContent, undefined);
        assert.deepEqual(index.names, []);
    });
});

test('isInputSourceMap accepts maps and index maps, and rejects other values', () => {
    assert.ok(isInputSourceMap(map));
    assert.ok(isInputSourceMap({ sections: [{ offset: { line: 0, column: 0 }, map }] }));
    assert.ok(isInputSourceMap({ sections: [] }));

    for (const value of [
        null,
        'map',
        { sources: [] },
        { mappings: '' },
        { sections: {} },
        { sections: [{ offset: { line: 0, column: 0.5 }, map }] },
        { sections: [{ offset: { line: 0, column: 0 }, map: { mappings: '' } }] }
    ]) {
        assert.equal(isInputSourceMap(value), false, JSON.stringify(value));
    }
});

describe('MappingsEncoder', () => {
    test('encodes what decodeMappings decodes, with names, unmapped segments, and empty lines', () => {
        const encoder = new MappingsEncoder();
        encoder.add(0, 0, 0, 0, 0, -1);
        encoder.add(0, 2, 0, 0, 2, 0);
        encoder.addUnmapped(0, 5);
        encoder.add(1, 1, 0, 0, 3, -1);
        encoder.add(1, 4, 0, 1, 5, 1);
        encoder.add(3, 16, 1, 0, 0, 0);

        const mappings = encoder.mappings();
        assert.equal(mappings, 'AAAA,EAAEA,G;CAAC,GACEC;;gBCDLD');
        assert.deepEqual(segmentsOf(decodeMappings(mappings, { unmapped: true })), [
            [
                [0, 0, 0, 0, -1],
                [2, 0, 0, 2, 0],
                [5, -1, -1, -1, -1]
            ],
            [
                [1, 0, 0, 3, -1],
                [4, 0, 1, 5, 1]
            ],
            [],
            [[16, 1, 0, 0, 0]]
        ]);
    });

    test('encodes no segments as empty mappings', () => {
        assert.equal(new MappingsEncoder().mappings(), '');
    });

    test('encodes again what it decodes from canonical mappings', () => {
        const mappings =
            'AAAA,OAAO,SAAS,EAAE,GAAmB;CAAE,MAAM,MAAM;CAAG,OAAO,MAAM;AAAE;AACrE,OAAO,MAAM,IAAY';
        const encoder = new MappingsEncoder();
        for (const [line, segments] of segmentsOf(decodeMappings(mappings)).entries()) {
            for (const [column, source, originalLine, originalColumn, name] of segments) {
                encoder.add(line, column, source, originalLine, originalColumn, name);
            }
        }

        assert.equal(encoder.mappings(), mappings);
    });
});

describe('ChainedSources', () => {
    const index = indexSourceMap({
        sources: ['a.ts', 'b.ts', 'c.ts'],
        sourcesContent: ['a', null],
        mappings: ''
    });

    test('numbers the sources in the order they are first referred to, with their contents', () => {
        const sources = new ChainedSources(index);

        assert.deepEqual(
            [2, 0, 2, 1].map(source => sources.indexOf(source)),
            [0, 1, 0, 2]
        );
        assert.deepEqual(sources.sources(), ['c.ts', 'a.ts', 'b.ts']);
        assert.deepEqual(sources.sourcesContent(), [null, 'a', null]);
    });

    test('gives -1 for a source that the input map does not have', () => {
        const sources = new ChainedSources(index);

        assert.deepEqual(
            [3, -1, 0.5].map(source => sources.indexOf(source)),
            [-1, -1, -1]
        );
        assert.deepEqual(sources.sources(), []);
    });

    test('gives no contents where the input map has none', () => {
        const sources = new ChainedSources(indexSourceMap({ sources: ['a.ts'], mappings: '' }));
        sources.indexOf(0);

        assert.equal(sources.sourcesContent(), undefined);
    });
});

test("ChainedNames takes the input segment's name, or else the segment's own", () => {
    const names = new ChainedNames(
        indexSourceMap({ sources: [], names: ['a', 'b'], mappings: '' })
    );

    assert.deepEqual(
        [
            names.indexOf(1, 'own'),
            names.indexOf(-1, 'own'),
            names.indexOf(-1, undefined),
            names.indexOf(5, 'own'),
            names.indexOf(5, undefined),
            names.indexOf(1, undefined),
            names.indexOf(0, undefined)
        ],
        [0, 1, -1, 1, -1, 0, 2]
    );
    assert.deepEqual(names.names(), ['b', 'own', 'a']);
});
