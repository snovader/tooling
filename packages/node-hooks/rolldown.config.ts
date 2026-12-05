import { join } from 'node:path';
import { defineConfig, type RolldownOptions } from 'rolldown';

/** The entry points that package.json exports, by their names in `dist/` */
const entryPoints = [
    'register',
    'typescript',
    'bytes',
    'cache',
    'pnp',
    'package-map'
];

/**
 * Bundles one entry point into a single module in `dist/`, which imports only
 * Node's built-in modules, and oxc-transform, the package's dependency. Each
 * bundle loads as one module, where tsc's output loaded one module per
 * source file, and the module count dominated the cost of importing an entry
 * point at start-up.
 */
function bundle(name: string): RolldownOptions {
    return {
        input: { [name]: join(import.meta.dirname, 'source', `${name}.ts`) },
        platform: 'node',
        external: ['oxc-transform'],
        output: {
            dir: join(import.meta.dirname, 'dist'),
            format: 'esm'
        }
    };
}

// One build for each entry point, so that they share no chunk, and each
// bundle has its own copy of the internal modules that it uses
export default defineConfig(entryPoints.map(bundle));
