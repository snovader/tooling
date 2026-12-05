import {
    isBuiltin,
    type ResolveFnOutput,
    type ResolveHookSync
} from 'node:module';
import { resolveBuiltin } from './internal/packages.ts';
import { directoryOf } from './internal/url.ts';

const resolveCache = new Map<string, ResolveFnOutput>();

/**
 * Remembers each resolution for the rest of the process, by specifier, the
 * importing module's directory, and the conditions. Resolves built-in modules
 * without the hooks after it.
 */
export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
    if (isBuiltin(specifier)) {
        return resolveBuiltin(specifier);
    }

    const { parentURL, conditions } = context;

    // What `--import` names resolves from the working directory, whose URL
    // ends with `/`, rather than from its parent
    const parentDirectory = parentURL && directoryOf(parentURL);
    const cacheKey = `${specifier}|${parentDirectory}|${conditions.join(',')}`;

    // Node 24 has no Map.prototype.getOrInsertComputed
    let resolution = resolveCache.get(cacheKey);
    if (resolution == null) {
        resolution = { ...nextResolve(specifier, context), shortCircuit: true };
        resolveCache.set(cacheKey, resolution);
    }

    return resolution;
};
