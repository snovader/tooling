# @snovader/source-map

Chains a module's source map through the inline source map that the module came
with, for Node.js load hooks.

A load hook that transforms a module, such as one that strips types, often gets
code that another hook already transformed and mapped. Node reads only a
module's last `sourceMappingURL`. So the hook splits the inline map off, maps
its own output through it, and appends the chained map. `@snovader/node-hooks`'
TypeScript hook and hypotes' `vi.mock()` hoisting do this, in either order.

```sh
npm install --save-dev @snovader/source-map
```

Requires Node.js 24.12 or later. The package has no dependencies. node-hooks and
hypotes bundle it into their builds, so it's a development dependency of theirs.

## Chaining a map

A hook splits the map off the code that the next hook loaded, transforms the
code, and chains its own map through the one that it split off. This `chain.ts`
chains an encoded map, as a tool such as oxc writes it:

```ts
import {
    appendInlineSourceMap,
    decodeMappings,
    findSegment,
    indexSourceMap,
    splitInlineSourceMap,
    ChainedNames,
    ChainedSources,
    MappingsEncoder,
    STRIDE,
    type InputSourceMap
} from '@snovader/source-map';

interface EncodedMap {
    sources: Array<string | null>;
    names: string[];
    mappings: string;
}

/** Maps each position that `map` maps through `input`, to its sources */
export function chain(map: EncodedMap, input: InputSourceMap): object {
    const index = indexSourceMap(input);
    const sources = new ChainedSources(index);
    const names = new ChainedNames(index);
    const encoder = new MappingsEncoder();

    const lines = decodeMappings(map.mappings, { unmapped: true });
    for (const [line, segments] of lines.entries()) {
        for (let offset = 0; offset < segments.length; offset += STRIDE) {
            const column = segments[offset];
            if (segments[offset + 1] === -1) {
                encoder.addUnmapped(line, column);
                continue;
            }

            const inputLine = index.lines[segments[offset + 2]] ?? [];
            const found = findSegment(inputLine, segments[offset + 3]);
            const source =
                found === -1 ? -1 : sources.indexOf(inputLine[found + 1]);
            if (source === -1) {
                continue;
            }

            const ownName = map.names[segments[offset + 4]];
            const name = names.indexOf(inputLine[found + 4], ownName);
            encoder.add(
                line,
                column,
                source,
                inputLine[found + 2],
                inputLine[found + 3],
                name
            );
        }
    }

    return {
        version: 3,
        sourceRoot: index.sourceRoot,
        sources: sources.sources(),
        sourcesContent: sources.sourcesContent(),
        names: names.names(),
        mappings: encoder.mappings()
    };
}

/** Splits the map off the source, transforms the code, and chains its map */
export function transform(
    source: string,
    transformCode: (code: string) => { code: string; map: EncodedMap }
): string {
    const { code, map: input } = splitInlineSourceMap(source);
    const output = transformCode(code);

    return appendInlineSourceMap(
        output.code,
        input ? chain(output.map, input) : output.map
    );
}
```

`JSON.stringify()` leaves out the fields that are `undefined`. A tool that takes
decoded mappings, such as magic-string, can take the segments in place of the
encoder, as hypotes does.

## How positions map

| Case                                                   | What the chained map has                                     |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| A position on a line that the input map maps           | The input's last segment at or before it on that line        |
| A position on a line that the input map doesn't map    | Nothing: the caller leaves it out                            |
| A segment of the input map without a source            | Left out, so a position after it maps through the one before |
| A segment of the hook's map without a source           | Kept, with `{ unmapped: true }` and `addUnmapped()`          |
| A segment's name                                       | The input segment's name, or else the segment's own          |
| The input's sources                                    | Those that a position maps to, in that order, with contents  |
| The input's `sourceRoot`                               | Kept, even when empty                                        |
| An index map's sections                                | Flattened, with their sources named without their roots      |
| An inline map that doesn't parse or isn't a source map | Split off and dropped, as Node would ignore it               |
| A map comment that code follows                        | Left in the code, as Node reads only the last line's         |

Invalid mappings decode to positions that map nowhere useful, rather than
throwing, as Node's own decoding does. A segment whose source the input map
doesn't have gets -1 from `ChainedSources.indexOf()`. One whose name the input
map doesn't have keeps its own.

## API

| Export                               | What it does                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| `splitInlineSourceMap(source)`       | Splits a base64 map off the end of the source: `{ code, map }`                   |
| `appendInlineSourceMap(code, map)`   | Appends a map to the code as a base64 data URL                                   |
| `isInputSourceMap(value)`            | Whether a parsed value is a map or an index map that chaining reads              |
| `indexSourceMap(map)`                | Decodes an input map by line, with its sources, contents, names and `sourceRoot` |
| `decodeMappings(mappings, options?)` | Decodes mappings by line, `STRIDE` numbers to a segment                          |
| `findSegment(segments, column)`      | The offset of a line's last segment at or before the column, or -1               |
| `ChainedSources`                     | Numbers the input's sources in the order the chained map refers to them          |
| `ChainedNames`                       | Numbers the chained map's names, from the input's segments or the map's own      |
| `MappingsEncoder`                    | Encodes segments, in order, as base64 VLQ                                        |

A decoded segment is five numbers: its column, the index of its source, the line
and column in the source, all from 0, and the index of its name, or -1. A
segment without a source has -1 for the last four.

## Cost

Chaining reads the input map itself, rather than with Node's `SourceMap`, whose
construction took most of the time of chaining. On an Apple M2 Pro, on Node
26.13.1, with a test module of 604 KB of TypeScript and 28,000 lines, the median
calls took:

| Step                                                         | Time   |
| ------------------------------------------------------------ | ------ |
| Split oxc's inline map off its output, 1.8 MB in all         | 1.1 ms |
| Decode oxc's map of it, 422 KB of mappings                   | 2.0 ms |
| Decode magic-string's map of hoisting it, 1.7 MB of mappings | 11 ms  |
| Chain oxc's map through magic-string's, as node-hooks does   | 20 ms  |
| Chain magic-string's map through oxc's, as hypotes does      | 7 ms   |

Each segment keeps the index of its name, which takes a decode 1.08 times as
long as one that leaves names out.
