import { join } from 'node:path';
import { defineConfig, type Plugin, type RolldownOptions } from 'rolldown';

/** The entry points that package.json exports, by their names in `dist/` */
const entryPoints = [
    'register',
    'typescript',
    'bytes',
    'cache',
    'pnp',
    'package-map'
];

/** Marks the modules that stand in for Node's built-in modules */
const builtinPrefix = '\0builtin:';

/**
 * Replaces the imports of Node's built-in modules with modules that take them
 * from `process.getBuiltinModule()`, and `node:process` from the global
 * `process`. Node has loaded them already, and only creates their ESM modules
 * on an import, which took about 3 ms in a process's first import of
 * `node:fs` and `node:process`: most of the time to import an entry point.
 *
 * The default export is the module's object, as an import's is, so a hook
 * that calls `fs.readFileSync` sees what a preloaded script patched in. The
 * named exports are read when the bundle is evaluated, as Node's are, but
 * `syncBuiltinESMExports()` doesn't update them. They're the names that the
 * Node running the build exports, and rolldown leaves out those that the
 * bundle doesn't use.
 */
function builtinsFromProcess(): Plugin {
    return {
        name: 'builtins-from-process',
        resolveId(id) {
            return id.startsWith('node:') ? builtinPrefix + id : null;
        },
        load(id) {
            if (!id.startsWith(builtinPrefix)) {
                return null;
            }

            return builtinModuleSource(id.slice(builtinPrefix.length));
        }
    };
}

/**
 * The source of a module that stands in for a built-in module. Its object is
 * named after the module, as `fs`, `pathPosix`, or `nodeProcess`, as the
 * bundle names it.
 */
function builtinModuleSource(specifier: string): string {
    const builtin = process.getBuiltinModule(specifier);
    if (builtin == null) {
        throw new Error(`${specifier} isn't a built-in module`);
    }

    // The global can't be exported by its own name
    const names = Object.keys(builtin);
    if (specifier === 'node:process') {
        return moduleSource('nodeProcess', 'process', names);
    }

    const local = specifier
        .slice('node:'.length)
        .replaceAll(/[^\w$]+(\w)/g, (_, letter: string) =>
            letter.toUpperCase()
        );
    if (names.includes(local)) {
        throw new Error(
            `${specifier} exports ${local}, the name of its object`
        );
    }

    return moduleSource(
        local,
        `/* @__PURE__ */ process.getBuiltinModule(${JSON.stringify(specifier)})`,
        names
    );
}

/**
 * A module whose default export is a value, which it declares as `local`,
 * and whose named exports are the value's properties
 */
function moduleSource(local: string, value: string, names: string[]): string {
    // A property read could run a getter, so each is marked pure, for
    // rolldown to leave out those that the bundle doesn't use
    const namedExports = names.map(
        name =>
            `export const ${name} = /* @__PURE__ */ (() => ${local}.${name})();`
    );

    return [
        `const ${local} = ${value};`,
        `export default ${local};`,
        ...namedExports
    ].join('\n');
}

/**
 * Bundles one entry point into a single module in `dist/`, which imports only
 * oxc-transform, the package's dependency. Each bundle loads as one module,
 * where tsc's output loaded one module per source file, and the module count
 * dominated the cost of importing an entry point at start-up.
 */
function bundle(name: string): RolldownOptions {
    return {
        input: { [name]: join(import.meta.dirname, 'source', `${name}.ts`) },
        platform: 'node',
        external: ['oxc-transform'],
        plugins: [builtinsFromProcess()],
        output: {
            dir: join(import.meta.dirname, 'dist'),
            format: 'esm'
        }
    };
}

// One build for each entry point, so that they share no chunk, and each
// bundle has its own copy of the internal modules that it uses
export default defineConfig(entryPoints.map(bundle));
