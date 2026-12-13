import type { MapIndex } from './input-map.ts';

/**
 * The sources of an input map that a chained map refers to, in the order that
 * they're first referred to, with their contents
 */
export class ChainedSources {
    readonly #input: MapIndex;
    /** The index of each input source among the chained map's, or -1 */
    readonly #indices: Int32Array;
    readonly #sources: Array<string | null> = [];
    readonly #inputIndices: number[] = [];

    constructor(input: MapIndex) {
        this.#input = input;
        this.#indices = new Int32Array(input.sources.length).fill(-1);
    }

    /**
     * The index in the chained map of the input's source at the index, or -1
     * where the input has no source there, as in invalid mappings
     */
    indexOf(inputSource: number): number {
        let index = this.#indices[inputSource];
        if (index === -1) {
            index = this.#sources.push(this.#input.sources[inputSource]) - 1;
            this.#inputIndices.push(inputSource);
            this.#indices[inputSource] = index;
        }

        // Out of range, a typed array reads undefined
        return index ?? -1;
    }

    /** The sources, by their index in the chained map */
    sources(): Array<string | null> {
        return this.#sources;
    }

    /**
     * The contents of the sources, by their index in the chained map, or
     * undefined where the input map has none
     */
    sourcesContent(): Array<string | null> | undefined {
        const content = this.#input.sourcesContent;
        if (content == null) {
            return undefined;
        }

        return this.#inputIndices.map(index => content[index] ?? null);
    }
}

/** The names of a chained map, in the order that they're first given */
export class ChainedNames {
    readonly #input: MapIndex;
    readonly #indices = new Map<string, number>();
    readonly #names: string[] = [];

    constructor(input: MapIndex) {
        this.#input = input;
    }

    /**
     * The index in the chained map of the name of a segment: the name of the
     * input's segment that it maps through, at that index, or else its own,
     * as where the input has no name there. -1 where neither has a name.
     */
    indexOf(inputName: number, ownName: string | undefined): number {
        // Most segments have no name, and V8 reads names[-1] on its slow
        // path, as -1 isn't an element index. An index out of range reads
        // undefined, and keeps the segment's own name too.
        const name =
            inputName === -1
                ? ownName
                : (this.#input.names[inputName] ?? ownName);
        if (name == null) {
            return -1;
        }

        let index = this.#indices.get(name);
        if (index == null) {
            index = this.#names.push(name) - 1;
            this.#indices.set(name, index);
        }

        return index;
    }

    names(): string[] {
        return this.#names;
    }
}
