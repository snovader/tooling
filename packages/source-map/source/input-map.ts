import { decodeMappings, decodeMovedMappings, type Lines } from './mappings.ts';

/**
 * The fields of a map of one module that chaining reads. Null names or
 * contents are the same as none, as some tools write them.
 */
export interface ModuleSourceMap {
    sources: Array<string | null>;
    mappings: string;
    names?: string[] | null;
    sourceRoot?: string;
    sourcesContent?: Array<string | null> | null;
}

/** A map of a part of a module, from where the part starts */
export interface Section {
    offset: { line: number; column: number };
    map: ModuleSourceMap;
}

/** A map of a module in sections, each of which maps a part of it */
export interface IndexSourceMap {
    sections: Section[];
}

/** A source map that a map chains through, as it was split off a module */
export type InputSourceMap = IndexSourceMap | ModuleSourceMap;

/**
 * An input map, decoded by line, with what its segments index. An index map's
 * sections are flattened: each section's segments move to where it starts,
 * and its sources and names follow the sections' before it.
 */
export interface MapIndex {
    /** The segments that map to a source */
    lines: Lines;
    sources: Array<string | null>;
    /** By the index of their sources, if the map has any */
    sourcesContent: Array<string | null> | undefined;
    names: string[];
    /**
     * The map's `sourceRoot`, which an index map's sections' don't give:
     * their sources keep their names without theirs
     */
    sourceRoot: string | undefined;
}

/** Whether a parsed value is a source map that chaining can read */
export function isInputSourceMap(value: unknown): value is InputSourceMap {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    if ('sections' in value) {
        return Array.isArray(value.sections) && value.sections.every(isSection);
    }

    return isModuleSourceMap(value);
}

function isSection(value: unknown): value is Section {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    const { offset, map } = value as Partial<Record<keyof Section, unknown>>;
    return (
        typeof offset === 'object' &&
        offset !== null &&
        Number.isInteger((offset as { line?: unknown }).line) &&
        Number.isInteger((offset as { column?: unknown }).column) &&
        isModuleSourceMap(map)
    );
}

function isModuleSourceMap(value: unknown): value is ModuleSourceMap {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    const { sources, mappings, names, sourcesContent } = value as Partial<
        Record<keyof ModuleSourceMap, unknown>
    >;
    return (
        typeof mappings === 'string' &&
        Array.isArray(sources) &&
        (names == null || Array.isArray(names)) &&
        (sourcesContent == null || Array.isArray(sourcesContent))
    );
}

/**
 * Decodes an input map by line, with the segments of each section of an
 * index map moved to where the section starts. The segments that map to no
 * source are left out, so a position after one maps through the segment
 * before it.
 */
export function indexSourceMap(map: InputSourceMap): MapIndex {
    if (!('sections' in map)) {
        return {
            lines: decodeMappings(map.mappings),
            sources: map.sources,
            sourcesContent: map.sourcesContent ?? undefined,
            names: map.names ?? [],
            sourceRoot:
                typeof map.sourceRoot === 'string' ? map.sourceRoot : undefined
        };
    }

    const lines: Lines = [];
    const sources: Array<string | null> = [];
    const sourcesContent: Array<string | null> = [];
    const names: string[] = [];
    let hasContent = false;
    for (const { offset, map: section } of map.sections) {
        const decoded = decodeMovedMappings(
            section.mappings,
            {
                column: offset.column,
                source: sources.length,
                name: names.length
            },
            false
        );
        addSection(lines, decoded, offset.line);

        hasContent ||= section.sourcesContent != null;
        for (const [index, source] of section.sources.entries()) {
            sources.push(source);
            sourcesContent.push(section.sourcesContent?.[index] ?? null);
        }
        names.push(...(section.names ?? []));
    }

    return {
        lines,
        sources,
        sourcesContent: hasContent ? sourcesContent : undefined,
        names,
        sourceRoot: undefined
    };
}

/**
 * Adds the lines of a section from the line where it starts, where the
 * section before it may end
 */
function addSection(lines: Lines, section: Lines, start: number): void {
    while (lines.length < start) {
        lines.push([]);
    }

    for (const [index, segments] of section.entries()) {
        const line = lines[start + index];
        if (line == null) {
            lines.push(segments);
        } else {
            line.push(...segments);
        }
    }
}
