# @snovader/pack

Packs a package that publishes its build, checks the tarball, and installs it in
temporary projects, so that a package's tests run on what its users install.

It's for a package that names its TypeScript source in the `exports` and `bin`
of package.json, so that Node runs the source in the repository, and its build
in those of `publishConfig`. Only Yarn replaces the former with the latter when
it packs. Three things go wrong with such a package, each only once it's
published:

- npm packed it, so the package exports source that it leaves out;
- an entry point is in `exports` and not in `publishConfig.exports`;
- the manifest names a file that the build didn't write, or that `files` leaves
  out.

```sh
yarn add --dev @snovader/pack
```

Requires Node.js 24.12 or later, Yarn 4, and the system's `tar`. The package has
no dependencies.

On Windows, `npm` and `yarn` are command scripts, which a process starts only
through a shell. So there the package runs each with Node:

- npm is the one that comes with Node, beside `node.exe`, rather than another on
  the path;
- Yarn is the release that the project's `.yarnrc.yml` names as its `yarnPath`.
  Without one, `pack` and `installPnp` throw.
  `yarn set version self --yarn-path` writes one for the version that the
  project runs.

Its tests run on Windows by simulating it on Linux and macOS, and haven't run on
Windows itself.

## Refusing other package managers

Run `require-yarn` first in the package's `prepack` script, in `package.json`:

```json
{
    "scripts": {
        "build": "rolldown -c && tsc -p tsconfig.dist.json",
        "prepack": "require-yarn && yarn build"
    }
}
```

`npm pack` and `npm publish` then stop before they build:

```text
Pack and publish @example/library with Yarn, as `yarn pack` or `yarn npm publish`, which replace the exports of package.json with those of its publishConfig. npm keeps the source's exports, which the package leaves out.
```

## Testing the tarball

`pack` packs the package in a directory with Yarn, and returns the tarball's
path. `installNodeModules` and `installPnp` create a project that installs it.
This `test/package.test.ts` imports the packed package as a user would:

```ts
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { installNodeModules, pack, succeed } from '@snovader/pack';

const sandbox = mkdtempSync(join(tmpdir(), 'library-'));
const consumer = join(sandbox, 'consumer');
const tarball = pack(join(import.meta.dirname, '..'), sandbox);

installNodeModules(consumer, [tarball]);

after(() => rmSync(sandbox, { recursive: true, force: true }));

test('the packed package imports under plain Node', () => {
    const output = succeed(
        process.execPath,
        [
            '--input-type=module',
            '--eval',
            "console.log(typeof (await import('@example/library')).parse);"
        ],
        { cwd: consumer }
    );
    assert.equal(output, 'function\n');
});
```

Packing builds the package in place, so pack once, in one test file, and before
the tests rather than in one.

| Function                                     | What it does                                                                                                         |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `pack(directory, into)`                      | Packs the package in `directory` into the directory `into`, checks both ways below, and returns the tarball's path   |
| `checkPublishConfig(directory)`              | Throws unless `publishConfig` has the subpaths of `exports` and the commands of `bin`, where it has either           |
| `checkTarball(tarball)`                      | Throws unless the tarball holds each file that its `exports`, `imports`, `bin`, `main` and `types` name              |
| `readTarball(tarball)`                       | Returns the tarball's `manifest` and its `files`, as `./dist/index.js`                                               |
| `missingFiles(tarball)`                      | Returns the files that a read tarball's manifest names and it doesn't hold                                           |
| `installNodeModules(directory, packages)`    | Creates a project that installs tarballs, or `name@version`, with npm, without peer dependencies and install scripts |
| `installPnp(directory, manifest, settings?)` | Creates a Yarn Plug'n'Play project from the rest of a package.json, where a tarball is `file:<path>`                 |
| `npm(args, options)`                         | Runs npm to its end, as `run` does, and on Windows the npm beside Node                                               |
| `run(command, args, options)`                | Runs a command to its end, and returns its `status`, `stdout` and `stderr`                                           |
| `succeed(command, args, options)`            | Runs a command, throws with its output unless it exits with 0, and returns what it printed                           |

`pack` and `installPnp` run the Yarn that runs the tests, as `yarn test` does.
Outside a script, they run the release that a `.yarnrc.yml` names as its
`yarnPath`, in the package's directory or above, or else in the working
directory or above. Without one, they run the `yarn` on the path.

To run a command that the package installs, run it through `npm exec` in the
consumer. npm starts it through a shell, so the command script that it installs
on Windows runs too. `--offline --no` keep npm from installing a package that
the project doesn't have:

```ts
const command = ['library-cli', '--help'];
const result = npm(['exec', '--offline', '--no', '--', ...command], {
    cwd: consumer
});
assert.equal(result.status, 0, result.stderr);
```

A target with a `*`, as `./dist/rules/*.js`, needs one file that matches it. A
target of `imports` that names another package isn't checked.

## Publishing the tarball that was tested

`yarn npm publish` packs the package again, so what it publishes is another
build than the one that the tests ran on. To publish the tested one, pack once,
and give the tests and the release the same file.

1. Add scripts that pack, test, and check, in the root's `package.json`:

   ```json
   {
       "scripts": {
           "pack:all": "yarn workspaces foreach --all --no-private pack --out \"$PROJECT_CWD/packed/%s.tgz\"",
           "test:packed": "SNOVADER_PACKED=\"$PROJECT_CWD/packed\" yarn test",
           "check:packed": "check-tarball packed/*.tgz"
       }
   }
   ```

   Yarn runs a script in a shell of its own, which sets the variable and expands
   the pattern on Windows too. It sets `PROJECT_CWD` to the project's root,
   wherever the script runs. It has no `PWD` on Windows, where a script that
   names `$PWD` stops with `Unbound variable "PWD"`. In a repository of one
   package, `pack:all` runs `yarn pack --out "$PROJECT_CWD/packed/%s.tgz"`.

2. Pack each package into `packed`, under the name that `pack` looks for:

   ```sh
   yarn pack:all
   ```

3. Run the tests with `SNOVADER_PACKED` naming the directory. `pack` then
   returns the tarball there rather than packing, and throws if it's missing:

   ```sh
   yarn test:packed
   ```

4. Check the tarballs once more where they're published, and publish them with
   npm, which takes a tarball as it is:

   ```sh
   yarn check:packed
   ```

   ```text
   @example/library@1.2.3: 14 files, with each that package.json names
   ```

`check-tarball` exits with 1 and names each missing file otherwise:

```text
packed/@example-library.tgz leaves out files that its package.json names:
  exports["./rules/*"]: ./dist/rules/*.js
```
