/**
 * The segments of each line of a map, each as `STRIDE` numbers: its column,
 * the index of its source, the line and column in the source, all from 0, and
 * the index of its name, or -1. A segment that maps to no source has -1 for
 * its source, line, column, and name. A line without segments is empty, so
 * that the array has no holes, which V8 reads more slowly.
 */
export type Lines = number[][];

/** How many numbers each segment of `Lines` takes */
export const STRIDE = 5;

export interface DecodeOptions {
    /**
     * Keeps the segments that map to no source, which end the segment before
     * them. Without it, they're left out, and a position after one maps
     * through the segment before it.
     */
    unmapped?: boolean;
}

/**
 * What decoded positions move by: the column of the first line, where a
 * section of an index map starts, and the indices of its first source and
 * name among the sections'
 */
export interface DecodeOffset {
    column: number;
    source: number;
    name: number;
}

const BASE64 =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const COMMA = 0x2c;
const SEMICOLON = 0x3b;

const NO_OFFSET: DecodeOffset = { column: 0, source: 0, name: 0 };

/**
 * Decodes a map's mappings by line. Invalid mappings decode to positions that
 * map nowhere useful, rather than throwing, as Node's own decoding does.
 */
export function decodeMappings(
    mappings: string,
    options: DecodeOptions = {}
): Lines {
    return decodeMovedMappings(mappings, NO_OFFSET, options.unmapped === true);
}

/**
 * Decodes mappings by line, with their positions moved by the offset, as a
 * section of an index map's are
 */
export function decodeMovedMappings(
    mappings: string,
    offset: DecodeOffset,
    unmapped: boolean
): Lines {
    const { length } = mappings;
    const lines: Lines = [];
    const fields = [0, 0, 0, 0, 0];
    let segments: number[] = [];
    let fieldCount = 0;
    let column = offset.column;
    let source = offset.source;
    let originalLine = 0;
    let originalColumn = 0;
    let name = offset.name;
    let value = 0;
    let shift = 0;

    for (let index = 0; index <= length; index++) {
        // A semicolon past the end ends the last line. Reading a character
        // there instead took a third of the time of chaining a small map,
        // and codePointAt() a quarter, though the mappings are base64.
        const char = index < length ? mappings.charCodeAt(index) : SEMICOLON;

        if (char === COMMA || char === SEMICOLON) {
            if (fieldCount > 0) {
                column += fields[0];
            }
            if (fieldCount >= 4) {
                source += fields[1];
                originalLine += fields[2];
                originalColumn += fields[3];
                if (fieldCount >= 5) {
                    name += fields[4];
                }
                segments.push(
                    column,
                    source,
                    originalLine,
                    originalColumn,
                    fieldCount >= 5 ? name : -1
                );
            } else if (fieldCount > 0 && unmapped) {
                segments.push(column, -1, -1, -1, -1);
            }
            fieldCount = 0;

            if (char === SEMICOLON) {
                lines.push(segments);
                segments = [];
                column = 0;
            }
            continue;
        }

        // Each digit holds five bits of the value, and whether more follow
        const digit = base64Value(char);
        value += (digit & 31) << shift;
        if ((digit & 32) === 0) {
            fields[fieldCount++] = value & 1 ? -(value >>> 1) : value >>> 1;
            value = 0;
            shift = 0;
        } else {
            shift += 5;
        }
    }

    return lines;
}

/** The value of a base64 digit, from its code */
function base64Value(code: number): number {
    if (code >= 0x61) {
        // a-z
        return code - 0x61 + 26;
    }
    if (code >= 0x41) {
        // A-Z
        return code - 0x41;
    }
    if (code >= 0x30) {
        // 0-9
        return code - 0x30 + 52;
    }

    return code === 0x2b ? 62 : 63;
}

/**
 * The offset in a line's segments of the last segment at or before the
 * column, or -1, by a binary search of the segments, which are in order
 */
export function findSegment(segments: number[], column: number): number {
    let low = 0;
    let high = segments.length / STRIDE - 1;
    let found = -1;

    while (low <= high) {
        const middle = (low + high) >>> 1;
        if (segments[middle * STRIDE] <= column) {
            found = middle * STRIDE;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }

    return found;
}

/**
 * Encodes mappings as base64 VLQ, segment by segment, in the order of their
 * lines and columns
 */
export class MappingsEncoder {
    readonly #lines: string[] = [];
    #lineMappings = '';
    #column = 0;
    #source = 0;
    #originalLine = 0;
    #originalColumn = 0;
    #name = 0;

    /**
     * Adds a segment that maps the column of the line to a position in a
     * source, with the index of its name, or -1 for none
     */
    add(
        line: number,
        column: number,
        source: number,
        originalLine: number,
        originalColumn: number,
        name: number
    ): void {
        this.#startSegment(line, column);
        this.#lineMappings +=
            encodeValue(source - this.#source) +
            encodeValue(originalLine - this.#originalLine) +
            encodeValue(originalColumn - this.#originalColumn);
        if (name !== -1) {
            this.#lineMappings += encodeValue(name - this.#name);
            this.#name = name;
        }

        this.#source = source;
        this.#originalLine = originalLine;
        this.#originalColumn = originalColumn;
    }

    /** Adds a segment that maps the column of the line to no source */
    addUnmapped(line: number, column: number): void {
        this.#startSegment(line, column);
    }

    /** The mappings of the segments added */
    mappings(): string {
        return [...this.#lines, this.#lineMappings].join(';');
    }

    /** Ends the lines before the segment's, and writes its column */
    #startSegment(line: number, column: number): void {
        while (this.#lines.length < line) {
            this.#lines.push(this.#lineMappings);
            this.#lineMappings = '';
            this.#column = 0;
        }

        if (this.#lineMappings !== '') {
            this.#lineMappings += ',';
        }
        this.#lineMappings += encodeValue(column - this.#column);
        this.#column = column;
    }
}

/** Encodes a value as base64 VLQ, with its sign in the lowest bit */
function encodeValue(value: number): string {
    let rest = value < 0 ? (-value << 1) | 1 : value << 1;
    let encoded = '';

    do {
        let digit = rest & 31;
        rest >>>= 5;
        if (rest > 0) {
            digit |= 32;
        }
        encoded += BASE64[digit];
    } while (rest > 0);

    return encoded;
}
