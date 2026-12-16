# @snovader/node-hooks

Synchronous Node.js module hooks for `module.registerHooks`:

- strip TypeScript's types with oxc instead of Node's own stripping;
- import a file's bytes;
- cache resolutions;
- resolve Yarn Plug'n'Play packages;
- resolve packages through a package map.

```sh
npm install @snovader/node-hooks
```

Requires Node.js 24.12 or later. Earlier releases of Node 24 have no
`--no-strip-types`, and before 24.6 Node passes the hooks no array of conditions
for a `require()`, which the cache and PnP hooks read.

## Why

Node strips types with amaro, which is swc compiled to WebAssembly. Its memory
grows for a file larger than about 1.2–1.7 KB, and growing it detaches an
`ArrayBuffer`. Detaching any buffer invalidates V8's ArrayBufferDetaching
protector for the rest of the process. From then on, optimized code checks every
typed-array access for a detached buffer. This happens in Node 24.12, Node
26.13, and Node 27.0.0-alpha alike.

The TypeScript hook strips types with oxc's native transform instead, which
detaches nothing. The package itself is compiled JavaScript, so registering it
strips nothing either. In benchmarks of a binary-format reader run from source:

- the reader's primitive getters took 0.65× as long in Node 26 and 0.62× in Node
  27;
- its typed-array getters and setters took about 0.9× as long.

To see whether a process has lost the protector, run it with
`node --trace-protector-invalidation`. Node's own stripping of a large module
prints `Invalidating protector cell ArrayBufferDetaching`.

## TypeScript

Register the hook when Node starts:

```sh
node --no-strip-types --import @snovader/node-hooks/register app.ts
```

The hook strips the types of `.ts`, `.mts`, and `.cts` files with `file:` URLs:

- `.mts` files load as ES modules and `.cts` files as CommonJS.
- `.ts` files follow their package's `type`.
- A `.ts` file in a package without a `type` loads as an ES module.
- Imports keep the names that aren't marked as types, as Node's stripping does
  (`onlyRemoveTypeImports`).
- Syntax that this version of Node supports stays as it is.
- Invalid syntax fails the import with a `SyntaxError` and oxc's code frame.

The hook strips the source that the next hook loads. A hook that runs after it
can serve or change the TypeScript, such as one that generates a module. What
the next hook loads as JavaScript, with the format `module` or `commonjs`, stays
as it is.

`--no-strip-types` keeps Node from stripping types itself, which it otherwise
does a second time for CommonJS that an ES module imports (see
[Limitations](#limitations)).

To compose the hook with others, or to compile `.tsx` files, import it from
`@snovader/node-hooks/typescript`:

```js
import { registerHooks } from 'node:module';
import { createLoadHook, load } from '@snovader/node-hooks/typescript';

// Only .ts, .mts, and .cts files
registerHooks({ load });

// .tsx files too, with options of oxc's JSX transform
registerHooks({ load: createLoadHook({ jsx: { importSource: 'preact' } }) });
```

Without JSX options, `.tsx` files go to the next hook, and Node doesn't load
them.

### Differences from Node's stripping

- oxc prints the code anew, so lines and columns in stack traces shift. With
  `--enable-source-maps`, or `process.setSourceMapsEnabled(true)`, the hook adds
  an inline source map, and stack traces show the TypeScript positions.
- Where the source that the next hook loads ends with an inline source map, the
  hook's map maps through it, even without `--enable-source-maps`. Node reads
  only a module's last source map. The hook's map keeps the sources, their
  contents, the names, and the `sourceRoot` of the next hook's map. Node's
  stripping keeps the positions instead, so that the next hook's map stays
  valid.
- oxc also compiles syntax that Node's stripping rejects, such as enums,
  namespaces, and parameter properties.
- Files inside `node_modules` load as well, where Node refuses to strip them.
- Node detects the syntax of a `.ts` file in a package without a `type`; the
  hook loads it as an ES module.
- Neither checks types.

## Bytes

`@snovader/node-hooks/bytes` loads a file imported with the `bytes` type as a
module whose default export is a `Uint8Array` of the file's contents:

```js
import { registerHooks } from 'node:module';
import { load } from '@snovader/node-hooks/bytes';

registerHooks({ load });
```

```js
import bytes from './image.png' with { type: 'bytes' };
```

The module reads the file when it's evaluated, synchronously. So a module that
imports bytes loads with `require()` as well as with `import`:

```js
// length.mjs
import bytes from './image.png' with { type: 'bytes' };

export default bytes.length;
```

```js
// main.cjs
console.log(require('./length.mjs').default);
```

- Every import of a file as bytes gives the same array, static or dynamic. The
  file is read once.
- The array's `buffer` holds the file's bytes and nothing else, from offset 0,
  so it's safe to pass on as an `ArrayBuffer`.
- A file loads as bytes whatever its extension. Imported without the attribute,
  or as `json`, the same file loads as Node loads it, as another module.
- A file that doesn't exist fails as any import does, with
  `ERR_MODULE_NOT_FOUND`.
- With the [PnP hooks](#yarn-plugnplay), the file can be in one of Yarn's zip
  archives.

Unlike the TC39 [Import Bytes](https://github.com/tc39/proposal-import-bytes)
proposal, the bytes aren't immutable: a module that writes to the array changes
it for every importer. No released version of Node loads the `bytes` type
itself.

## Resolution cache

`@snovader/node-hooks/cache` remembers each resolution for the rest of the
process, by specifier, importing directory, and conditions:

- A resolution stays as it was, even if files change later.
- Import attributes aren't part of the key.
- Built-in modules resolve without the hooks after it.

Register it after the resolve hooks whose answers don't change, so that it runs
before them. Register it before a hook whose answers change, such as one that
mocks modules. Run before such a hook, it would keep the hook's first answer,
and resolve built-ins without it (see [Composing hooks](#composing-hooks)).

## Yarn Plug'n'Play

`@snovader/node-hooks/pnp` resolves packages through Yarn PnP's API, without
Yarn's ES module loader:

- Packages resolve through their `exports`, and subpath imports through the
  `imports` of the importing package, as Node resolves them. An `imports` target
  that names a package resolves as Node imports the package, for a `require()`
  too.
- A package without `exports` resolves as Node resolves it in `node_modules`,
  and fails with Node's errors. An import takes the package's `main` or its
  index file.
- A path, or a subpath of a package without `exports`, resolves as Node resolves
  it. An import takes the file that it names, without trying extensions. A
  `require()` tries the file, then the extensions `.js`, `.json`, and `.node`,
  and then a directory's `main` and index file.
- Files are read through `fs`, which Yarn's runtime patches to read its zip
  archives.

A package that PnP's API doesn't know goes to the next hook, as do URLs, such as
`data:` and `https:`, and an `imports` target that names a built-in module. So
does what a module with such a URL imports, except a `file:` URL.

It needs Yarn's runtime, loaded with `--require ./.pnp.cjs`.

Without Yarn's ES module loader, Node can't resolve this package by name from an
ES module, nor import files from Yarn's archives. Resolve the package through
`require`, which Yarn's runtime patches, and unplug it in `package.json`, so
that its files are on disk:

```json
{
    "dependenciesMeta": {
        "@snovader/node-hooks": { "unplugged": true }
    }
}
```

```js
// register.mjs
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const importHooks = name =>
    import(pathToFileURL(require.resolve(`@snovader/node-hooks/${name}`)).href);

const pnp = await importHooks('pnp');
const typescript = await importHooks('typescript');
const bytes = await importHooks('bytes');
const cache = await importHooks('cache');

// Node runs the hooks registered last first
registerHooks({ resolve: pnp.resolve, load: pnp.load });
registerHooks({ load: typescript.load });
registerHooks({ load: bytes.load });
registerHooks({ resolve: cache.resolve });
```

```sh
node --require ./.pnp.cjs --import ./register.mjs app.ts
```

### Differences from Node's resolution

A package's `exports` and `imports` fail as they fail in Node, with the same
codes and messages, such as `ERR_PACKAGE_PATH_NOT_EXPORTED` and
`ERR_INVALID_PACKAGE_TARGET`. The PnP hook differs from Node in these ways:

- Node warns with DEP0155 for a subpath that ends with `/` and matches a
  pattern, and with DEP0166 for an empty segment, as in `./dist//index.js`. The
  hook doesn't.
- In a package without `exports`, Node warns with DEP0151 when an import takes
  the index file, and with DEP0128 when a `require()` takes it in place of a
  missing `main`. The hook doesn't.
- The hook returns the file that `exports` names, or that `imports` names for an
  import, without checking that it exists. A missing file fails when it loads,
  with `ENOENT`, where Node fails with `ERR_MODULE_NOT_FOUND` or
  `MODULE_NOT_FOUND`. A `require()` of a subpath import checks the file, as Node
  does.
- In a package without `exports`, the hook remembers the `main` or index file
  that an import finds, for the rest of the process. If the file is removed
  later, an import from another module still gets it, and fails as it loads,
  with `ENOENT`. Node checks the file again, and fails with
  `ERR_MODULE_NOT_FOUND`. A file that wasn't found is searched for again.
- Where an import fails as a missing file or a directory, Node's message
  suggests the file that `require()` would find, as in
  `Did you mean to import "pkg/file.js"?`. The hook's message doesn't.
- On Windows, the messages name paths with forward slashes.
- An empty `imports` target fails with Node's codes, `ERR_MODULE_NOT_FOUND` on
  import and `MODULE_NOT_FOUND` on require, but with messages of its own.
- Node 24.12 and 24.13 reject a specifier that starts with `#/`, as in
  `#/utils.js`, with `ERR_INVALID_MODULE_SPECIFIER`. The hook resolves it, as
  Node 24.14 and later do.
- Node 24.12 to 24.20, and 26.0 to 26.7, take a package.json that they can't
  read as missing, such as one without read permission. The hook fails with
  `ERR_INVALID_PACKAGE_CONFIG`, as Node 24.21, 26.8, and later do. This was
  checked on Node 24.12.0, 24.15.0, 24.22.3, and 26.13.0.
- Node skips the fields of a package.json that it doesn't read, and accepts some
  syntax errors in them: a trailing comma in an object or an array, as in
  `scripts` or `files`, and an invalid escape in a string, as in `description`.
  The hook parses the whole file as JSON, and fails such a package.json with
  `ERR_INVALID_PACKAGE_CONFIG`. This was checked on Node 24.12.0, 24.22.3,
  26.13.0, and 26.15.0.

## Package maps

`@snovader/node-hooks/package-map` resolves packages through a
[package map](https://nodejs.org/api/packages.html#package-maps), as Node's
`--experimental-package-map` does. A package imports the packages that its
`dependencies` in the map name, and no others. A package that's hoisted into
`node_modules`, but that the importer doesn't declare, fails to resolve.

Yarn writes a map to `node_modules/.package-map.json` on each install with
`nodeLinker: node-modules`. Register the hook, and Node resolves through it:

```js
// register.mjs
import { registerHooks } from 'node:module';
import { resolve } from '@snovader/node-hooks/package-map';

registerHooks({ resolve });
```

```sh
node --import ./register.mjs app.js
```

The hook finds the map once, at the first bare specifier or subpath import:

1. the file that `--experimental-package-map` names, in the command's arguments
   or in `NODE_OPTIONS`;
2. otherwise the nearest `node_modules/.package-map.json` in the working
   directory or above it;
3. otherwise none: the hook passes every specifier to the next hook, and Node
   resolves as it does without the hook.

So the working directory decides which map a process uses, unless the option
names one. The option works only on a Node that has it, which rejects a map's
path otherwise: Node 22.23.5 exits with
`--experimental-package-map= is not allowed in NODE_OPTIONS`. The hook doesn't
need it, nor Yarn's `nodeExperimentalPackageMap`, which adds it to
`NODE_OPTIONS`.

The hook resolves bare specifiers that aren't built-in modules, and subpath
imports (`#`). Relative and absolute paths and URLs go to the next hook, as do
imports from a module whose URL isn't a `file:` URL. A bare specifier resolves
in these steps:

1. The importer's package is the nearest package of the map whose directory
   contains the importing file. A module without a parent, such as the entry
   point, resolves from the working directory.
2. The importer's `dependencies` in the map name the package's id, and the id
   names its directory.
3. A package with `exports` resolves through them. Without `exports`, an import
   takes the package's `main` or its index file, and a subpath as the file that
   it names. A `require()` tries the file, then the extensions `.js`, `.json`,
   and `.node`, and then a directory's `main` and index file, as Node's CommonJS
   resolution does.

A subpath import resolves through the `imports` of the importer's package.json,
as Node resolves it with the option:

- A target that names a package, such as `"#dependency": "dependency"`, resolves
  through the map. The package that contains the package.json has to declare it.
  It resolves as an import does, for a `require()` too.
- A target that names a file of the package, such as `"#utils": "./utils.js"`,
  resolves without the map. A `require()` checks that the file is there.
- A target that names a built-in module goes to the next hook, as does a subpath
  import in a package without `imports`.

The hook reads the map where a resolution first needs it, as Node does: at the
first bare specifier, or subpath import whose target names a package.

Node then detects the module's format as it does without the hook. The hook
fails where Node's option fails, with Node's codes:

| Case                                                 | Error                                                           |
| ---------------------------------------------------- | --------------------------------------------------------------- |
| The importer's dependencies don't name the package   | `ERR_MODULE_NOT_FOUND` on import, `MODULE_NOT_FOUND` on require |
| A subpath import names a package that isn't declared | `ERR_MODULE_NOT_FOUND` on import, `MODULE_NOT_FOUND` on require |
| No package of the map contains the importer          | `ERR_PACKAGE_MAP_EXTERNAL_FILE`                                 |
| A dependency names an id that the map doesn't have   | `ERR_PACKAGE_MAP_KEY_NOT_FOUND`                                 |
| The map can't be read, or isn't valid                | `ERR_PACKAGE_MAP_INVALID`                                       |
| `pkg/` names a package with `exports`                | `ERR_PACKAGE_PATH_NOT_EXPORTED`                                 |
| An import names a directory, as `pkg/` can           | `ERR_UNSUPPORTED_DIR_IMPORT`                                    |
| Without `exports`, the file isn't there              | `ERR_MODULE_NOT_FOUND` on import, `MODULE_NOT_FOUND` on require |

A trailing slash, as in `pkg/`, names the package's directory. `exports` can't
export it. Without `exports`, `import.meta.resolve()` gives the directory's URL,
an import fails, and `require()` loads the package's `main`.

On Node 24.12 to 24.14, `require.resolve()` doesn't run the hook (see
[Limitations](#limitations)). It finds a hoisted package that the importer
doesn't declare, and fails only with Node's `MODULE_NOT_FOUND`. `require()` runs
the hook, and fails as the table says.

A map isn't valid without a `packages` object, or with a package whose `url` is
missing, empty, or not a `file:` URL. Node also rejects two packages with the
same `url` for now, and so does the hook.

With Yarn's `nodePackageMapType: loose`, the map lets each package import the
packages hoisted to the top of `node_modules` too.

### Differences from Node's option

- The hook works on Node 24.12 to 24.19, and 26.0 to 26.3, which don't have the
  option, from the map that Yarn writes. On 24.12 to 24.14, it doesn't resolve
  `require.resolve()`.
- Node 24 finds no package for a file in a package whose `url` ends with a
  slash, such as Yarn's root package, whose `url` is `..`. So the files of
  Yarn's root package fail with `ERR_PACKAGE_MAP_EXTERNAL_FILE`. Node 26 ignores
  the slash, and so does the hook. This was checked on Node 24.22.3, and Node
  24.20.0's source reads the URL in the same way.
- Node prints an `ExperimentalWarning`; the hook doesn't.
- The hook resolves `exports` as Node does, with Node's errors, but doesn't warn
  with DEP0155 or DEP0166 for a deprecated subpath or target.
- The hook doesn't resolve symbolic links. It returns the file that `exports`
  name, or that `imports` name for an import, without checking that it exists. A
  missing file fails when it loads, with `ENOENT`, where Node fails to resolve
  it with `ERR_MODULE_NOT_FOUND` or `MODULE_NOT_FOUND`. Leaving the checks to
  Node made an import of 400 packages take about 50 ms longer, as long as Node's
  own option. In a package without `exports`, the hook checks the files, as it
  searches them. It remembers the `main` or index file that an import finds, for
  the rest of the process, as the PnP hook does (see
  [its differences](#differences-from-nodes-resolution)).
- Where a `require()` finds no file in a package without `exports`, Node's
  option fails with `ENOENT`, as it opens a file named `false`. The hook fails
  with `MODULE_NOT_FOUND`, as Node does without the option. This was checked on
  Node 24.22.3 and 26.13.1.
- Where a directory's package.json names a missing `main`, the error has a
  `requestPath`. The hook gives the specifier, as Node does without the option.
  Node's option gives the path in the package, such as `./dir`.
- Where an import fails as a missing file or a directory, Node's message
  suggests the file that `require()` would find, as in
  `Did you mean to import "pkg/file.js"?`. The hook's message doesn't.
- Where a package's `exports` fail a `require()`, Node's option names the
  importer in the message, as in `imported from /project/main.cjs`. The hook
  names it only for an import, as Node does without the option. This was checked
  on Node 26.13.1.
- Node 24.20 to 24.22, and 26.4 to 26.11, fail a `require()` of any subpath
  import with their option. They look up the specifier, such as `#utils`, as a
  package in the map, and fail with `MODULE_NOT_FOUND`, or
  `ERR_PACKAGE_MAP_EXTERNAL_FILE` outside the map's packages. The hook resolves
  it through `imports`, as Node 24.23 and 26.12 do. This was checked on Node
  24.22.3.
- An empty `imports` target fails with Node's codes, `ERR_MODULE_NOT_FOUND` on
  import and `MODULE_NOT_FOUND` on require, but with messages of its own.
- Node 24.12 and 24.13 reject a specifier that starts with `#/`, as in
  `#/utils.js`, with `ERR_INVALID_MODULE_SPECIFIER`. The hook resolves it, as
  Node 24.14 and later do.
- The hook fails a package's package.json that it can't read on every Node, and
  one with a syntax error in a field that Node skips, as the PnP hook does (see
  [its differences](#differences-from-nodes-resolution)). Node reads the
  package.json of a relative path's file, for the file's format, as it does
  without the hook.
- Once a map fails to load, each resolution through the map fails with the same
  error. Node fails the ones after the first with
  `ERR_PACKAGE_MAP_EXTERNAL_FILE`.
- The require stack of `MODULE_NOT_FOUND` names only the importing file.
- Node warns with DEP0151 when an ES module imports a package's `main` by
  another file name, or its index file, and with DEP0128 when a `require()`
  takes the index file in place of a missing `main`. The hook doesn't.

## Composing hooks

Node runs the hooks registered last first. Each hook either handles a module
itself, or passes it to the next hook with `nextResolve` or `nextLoad`. What it
handles, the hooks after it don't see:

| Hook                  | Handles                          | Passes on                               |
| --------------------- | -------------------------------- | --------------------------------------- |
| TypeScript `load`     | none; strips the result          | every module                            |
| bytes `load`          | imports of the `bytes` type      | other imports                           |
| cache `resolve`       | built-ins, what it resolved      | a first resolution                      |
| PnP `resolve`         | built-ins, PnP's packages, paths | other packages, URLs                    |
| PnP `load`            | files of a known format          | other URLs                              |
| package-map `resolve` | bare specifiers, subpath imports | other specifiers, and all without a map |

A hook that changes the TypeScript of a module, such as one that moves calls
above its imports, runs on either side of the TypeScript hook:

- Registered before the TypeScript hook, it changes the TypeScript, and the
  TypeScript hook maps through its source map.
- Registered after it, it changes the JavaScript. Its source map has to map
  through the one that the TypeScript hook appended, or stack traces show the
  positions in the JavaScript.

## Start-up

Each entry point is one bundled module. It imports only `oxc-transform`, once
the TypeScript hook strips its first file. It takes Node's built-in modules from
`process.getBuiltinModule()` rather than importing them. A process's first ESM
import of `node:fs` and `node:process` took about 3 ms. On an Apple M2 Pro,
importing an entry point in a fresh process took these medians, on Node 24.12.0
and 26.13.0:

| Entry point   | Import     |
| ------------- | ---------- |
| `package-map` | 0.7–0.8 ms |
| `pnp`         | 0.7–0.8 ms |
| `typescript`  | 0.6 ms     |
| `cache`       | 0.4 ms     |
| `bytes`       | 0.3 ms     |

An empty module takes 0.2 ms there.

- The entry points share no module. Each hook that reads package.json files
  keeps its own cache of them, so two hooks can each read the same file once.
- The package has no source maps. A stack trace from inside a hook names the
  hook's functions, at lines of the module in `dist/`.

## Limitations

- Node 24.12 to 24.14 don't run resolve hooks for `require.resolve()`, only for
  `require()` and imports. There, `require.resolve()` resolves as if the cache,
  PnP, and package-map hooks weren't registered. Node 24.15 and 25.8 run them
  ([nodejs/node#62028](https://github.com/nodejs/node/pull/62028)).
- Before Node 24.18 and 26.2, the PnP load hook can make a `require()` of JSON
  fail. This happens in a CommonJS module that an import loaded, for a JSON file
  that an earlier `require()` loaded. Node throws `ERR_INTERNAL_ASSERTION`,
  "failed to load module ... using require() due to missed cache". Any load hook
  that returns the source of CommonJS does this, not only the PnP hook. Load the
  module with `require()` rather than an import, or use a later Node. Node 24.18
  and 26.2 fixed it
  ([nodejs/node#62920](https://github.com/nodejs/node/pull/62920)). It fails on
  Node 24.12.0, 24.14.1, and 24.15.0, and works on 24.22.3 and 26.13.0.
- When an ES module imports CommonJS TypeScript, Node 26 and 27 strip the hook's
  output again with amaro, which detaches a buffer for a large file. This
  applies to `.cts` files, and to `.ts` files in a `commonjs` package.
  `require()` doesn't do this, and `--no-strip-types` prevents it.
- The hook depends on oxc's native binding, which `oxc-transform` installs for
  common platforms. oxc's WebAssembly fallback hasn't been checked for detached
  buffers.
- Windows paths, on drives and on UNC shares (`\\server\share`), have been
  tested only by simulating Windows on Linux and macOS, not on Windows.
