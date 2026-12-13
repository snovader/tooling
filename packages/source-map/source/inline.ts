import { Buffer } from 'node:buffer';
import { isInputSourceMap, type InputSourceMap } from './input-map.ts';

/** A module's code, and the inline source map that it ended with, if any */
export interface SplitSource {
    code: string;
    map: InputSourceMap | undefined;
}

const SOURCE_MAPPING_URL = '//# sourceMappingURL=';
/** The starts of a source map's base64 data URL, as tools write it */
const DATA_URLS = [
    'data:application/json;base64,',
    'data:application/json;charset=utf-8;base64,'
];

/**
 * Splits the inline source map off the end of a module's source, where it's a
 * base64 data URL. Node reads only a module's last source map, so a map
 * comment that isn't on the source's last line, but for whitespace, stays in
 * the code. A map that doesn't parse, or isn't a source map, is split off and
 * dropped, as Node would ignore it.
 */
export function splitInlineSourceMap(source: string): SplitSource {
    const end = trimmedEnd(source);
    // Most modules end in `}` or `;`, which can't end the map's base64, and
    // need no search of their code
    if (end === 0 || !isBase64Digit(source.charCodeAt(end - 1))) {
        return { code: source, map: undefined };
    }

    const index = lastIndexOf(source, SOURCE_MAPPING_URL);
    if (index === -1) {
        return { code: source, map: undefined };
    }

    const data = dataUrlData(source, index + SOURCE_MAPPING_URL.length, end);
    if (data == null) {
        return { code: source, map: undefined };
    }

    // Buffer skips characters that aren't base64, and JSON.parse() then
    // rejects what's left
    const code = source.slice(0, index);
    try {
        const json = Buffer.from(data, 'base64').toString('utf8');
        const map: unknown = JSON.parse(json);
        return { code, map: isInputSourceMap(map) ? map : undefined };
    } catch {
        return { code, map: undefined };
    }
}

/** Appends a source map to the code, as a base64 data URL on its last line */
export function appendInlineSourceMap(code: string, map: object): string {
    const encoded = Buffer.from(JSON.stringify(map)).toString('base64');

    return `${code}\n${SOURCE_MAPPING_URL}data:application/json;base64,${encoded}\n`;
}

/** Where the whitespace at the end of the source starts */
function trimmedEnd(source: string): number {
    let end = source.length;
    while (end > 0 && isWhitespace(source.charCodeAt(end - 1))) {
        end--;
    }

    return end;
}

function isWhitespace(code: number): boolean {
    // Tab, line feed, carriage return, space
    return code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20;
}

/** Whether the code is that of a digit of base64, or its padding */
function isBase64Digit(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x2b ||
        code === 0x2f ||
        code === 0x3d
    );
}

/**
 * The index of the last occurrence of the search string, which this finds
 * by searching forwards from each occurrence: V8 searches forwards several
 * times as fast as backwards, through a map's base64 as well
 */
function lastIndexOf(source: string, search: string): number {
    let index = source.indexOf(search);
    if (index === -1) {
        return -1;
    }

    let next = source.indexOf(search, index + 1);
    while (next !== -1) {
        index = next;
        next = source.indexOf(search, index + 1);
    }

    return index;
}

/**
 * The data of a base64 data URL of JSON from the start up to the end, if
 * the URL is one, and on the source's last line
 */
function dataUrlData(
    source: string,
    start: number,
    end: number
): string | undefined {
    const prefix = DATA_URLS.find(url => source.startsWith(url, start));
    if (prefix == null) {
        return undefined;
    }

    const dataStart = start + prefix.length;
    const lineEnd = source.indexOf('\n', dataStart);
    if (lineEnd !== -1 && lineEnd < end) {
        return undefined;
    }

    return source.slice(dataStart, end);
}
