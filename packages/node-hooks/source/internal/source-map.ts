import {
    decodeMappings,
    findSegment,
    indexSourceMap,
    ChainedNames,
    ChainedSources,
    MappingsEncoder,
    STRIDE,
    type InputSourceMap,
    type MapIndex
} from '@snovader/source-map';

/** A source map as oxc and the hook write it, with the fields that Node reads */
export interface SourceMapJson {
    version: number;
    sources: Array<string | null>;
    mappings: string;
    names: string[];
    sourceRoot?: string;
    sourcesContent?: Array<string | null>;
}

/**
 * Maps each position that `map` maps, from the code that it generated, on to
 * the original sources of `input`, which mapped the code that `map` was
 * generated from. A position maps through the last segment of `input` at or
 * before it on the same line; one on a line that `input` doesn't map is left
 * out, and a segment of `map` without a source stays as it is. The sources
 * keep the names and contents that `input` gives them, with its `sourceRoot`.
 * A segment's name is that of the segment of `input`, or else its own.
 */
export function remapSourceMap(
    map: SourceMapJson,
    input: InputSourceMap
): SourceMapJson {
    const generated = decodeMappings(map.mappings, { unmapped: true });
    const index = indexSourceMap(input);
    const output: Output = {
        sources: new ChainedSources(index),
        names: new ChainedNames(index),
        encoder: new MappingsEncoder()
    };

    for (const [line, segments] of generated.entries()) {
        for (let offset = 0; offset < segments.length; offset += STRIDE) {
            remapSegment(segments, offset, line, map.names, index, output);
        }
    }

    const { sources, names, encoder } = output;
    const sourcesContent = sources.sourcesContent();
    return {
        version: 3,
        ...(index.sourceRoot == null ? {} : { sourceRoot: index.sourceRoot }),
        sources: sources.sources(),
        ...(sourcesContent == null ? {} : { sourcesContent }),
        names: names.names(),
        mappings: encoder.mappings()
    };
}

/** What a remapped map is written to */
interface Output {
    sources: ChainedSources;
    names: ChainedNames;
    encoder: MappingsEncoder;
}

/** Writes the segment of the generated map at the offset, through `input` */
function remapSegment(
    segments: number[],
    offset: number,
    line: number,
    mapNames: string[],
    input: MapIndex,
    { sources, names, encoder }: Output
): void {
    const column = segments[offset];
    if (segments[offset + 1] === -1) {
        encoder.addUnmapped(line, column);
        return;
    }

    const inputSegments = input.lines[segments[offset + 2]];
    if (inputSegments == null) {
        return;
    }

    const found = findSegment(inputSegments, segments[offset + 3]);
    if (found === -1) {
        return;
    }

    const source = sources.indexOf(inputSegments[found + 1]);
    if (source === -1) {
        return;
    }

    const ownName = segments[offset + 4];
    const name = names.indexOf(
        inputSegments[found + 4],
        ownName === -1 ? undefined : mapNames[ownName]
    );
    encoder.add(
        line,
        column,
        source,
        inputSegments[found + 2],
        inputSegments[found + 3],
        name
    );
}
