# Code and design guidelines

These repository guidelines apply when designing, implementing, reviewing, and
refactoring code. Use judgment about tradeoffs; existing code is evidence of
intent, not a requirement to preserve every detail.

## Responsibilities and architecture

- Give each function, class, and module a clear scope of responsibility. For
  example, in `@snovader/oxc-config`, `oxfmt.ts` holds the formatting,
  `oxlint/index.ts` the base rules, `vitest.ts`, `hypotes.ts`, and `preact.ts`
  the rules of their presets, and `oxlint/plugin.ts` the package's own rules,
  `snovader/sort-named-imports` and `snovader/no-readonly-types`. In
  `@snovader/node-hooks`, `typescript.ts` strips types, `bytes.ts` loads bytes,
  `cache.ts` caches resolutions, `pnp.ts` resolves through Yarn PnP,
  `package-map.ts` resolves through a package map, and `internal/` holds what
  they share, such as `internal/package-map.ts`'s map and `internal/exports.ts`,
  which resolves packages' `exports` and `imports` as Node does.
  `@snovader/source-map` chains a module's source map through the inline map
  that it came with, for node-hooks' TypeScript hook and hypotes' `vi.mock()`
  hoisting alike. `inline.ts` splits and appends inline maps, `mappings.ts`
  decodes, searches, and encodes mappings, `input-map.ts` validates and indexes
  the map that a hook chains through, and `chained.ts` numbers the chained map's
  sources and names. Keep what both callers do there, and only what differs,
  such as how hypotes takes decoded mappings from magic-string, in theirs.
  `@snovader/pack` is for a package that names its source in package.json and
  its build in `publishConfig`, as these do, and benk, hypotes, and tssql.
  `require-yarn.ts` keeps other package managers from packing one, `tarball.ts`
  checks that a tarball holds what its manifest names, `pack.ts` packs one or
  takes the tarball that was packed, and `consumers.ts` installs tarballs in
  temporary projects. It has what any such package's tests need, and nothing of
  this repository's: the tests' own helpers stay in `test/consumers.ts`.
- Search for existing implementations and related abstractions before adding
  code. Always consider reusability and where behavior belongs. Keep a helper
  local when its responsibility is local; share it when it has a coherent role
  across callers.
- Use classes for encapsulated state, identity, lifecycle, or meaningful
  behavior. Use functions for stateless operations. Caches can own mutable state
  when that is part of their purpose.
- Introduce interfaces at meaningful boundaries or useful substitution points.
  Inject dependencies directly through constructors or callbacks. A hypothetical
  future implementation alone needs stronger justification.
- A stable domain-facing API can justify a thin delegating wrapper, provided its
  purpose is clear. Do not remove such a wrapper merely because it delegates.
- Respect package exports. Keep dependencies consistent with the responsibility
  of the package and consider their runtime costs.

## Functions and readability

- Prefer small, focused functions with intentional names. A single caller does
  not prevent extraction: naming a meaningful operation or clarifying its scope
  is sufficient. Avoid arbitrary function-length limits.
- Use whitespace deliberately to separate logical sections within a function,
  such as preparation, computation, side effects, and the result. Keep closely
  related statements together.
- Avoid chained calls with large inline function bodies. Extract substantial
  callbacks into named functions or methods so the overall operation stays easy
  to follow.
- Review adjacent multiline calls and deeply nested expressions for readability.
  Use blank lines between distinct steps and meaningful intermediate variables
  where they clarify the sequence. Preserve efficient execution when
  restructuring expressions; readability does not require extra copies or
  traversals.
- Check for a missing value with `== null` or `!= null`, which match both null
  and undefined. Compare strictly, with `=== null` or `=== undefined`, only
  where null and undefined mean different things. The base's `eqeqeq` allows the
  loose comparison with null, and no other. This is guidance: no rule reports a
  strict comparison.
- Test a nullable string, number, or boolean by its truthiness, as `if (value)`,
  rather than with `!== undefined && !== ''` or `=== true`, where an empty
  string, 0, or NaN means the same as a missing value. Where one of them is a
  value to keep, such as an empty string that parses further, check with
  `== null`.
- Write a default for a missing value as `a ?? b`. Use `a || b` only where an
  empty string or 0 is replaced too, on a value that isn't nullable, or say so
  beside it: `prefer-nullish-coalescing` reports `||` on a nullable value.
- Sort or reverse a copy that the function owns in place, with `.sort()` or
  `.reverse()`: an array that it made, or that `filter`, `map`, or a spread
  returned. `toSorted()` and `toReversed()` are for an array that belongs to the
  caller.
- Give a regular expression the `u` flag only where it needs one: for `\p{…}`,
  `\u{…}`, or a character class or quantifier that has to take a character
  beyond the Basic Multilingual Plane as one. The flag also changes which
  escapes are valid, so check both before adding or removing it.
- Read an element by its index, as `values[0]` or `text[text.length - 1]`, where
  the index is known to be in range, and a UTF-16 code unit with `charCodeAt`,
  where no surrogate pair can start there. `.at()` and `codePointAt()` return a
  type with `undefined` to handle.
- Fix what a rule reports rather than suppressing it. Where the code that the
  rule asks for reads worse, keep the code with an `oxlint-disable` directive
  that names the rule and says why. Where two or more of the projects would need
  the same directive, change the base instead, as
  [In step with benk, hypotes, tafla, and tssql](#in-step-with-benk-hypotes-tafla-and-tssql)
  describes.
- Use domain terminology consistently. Comments should explain non-obvious
  constraints, algorithms, units, external behavior, or implementation
  tradeoffs. Document public contracts where callers need that information.

## Encapsulation and API design

- Prefer private fields and method-style accessors, especially when access
  performs computation, validation, caching, or other logic. This preference can
  evolve when language features offer a compelling improvement.
- Use `readonly` on class fields that aren't reassigned, and in the types of
  exported constants, which importers share. Leave it off interface and type
  members, parameters, return types, and a class field's type:
  `snovader/no-readonly-types` reports it there. A readonly array spreads to
  every function that the value is passed to, and a member's modifier enforces
  nothing when a value is assigned. Take a library's readonly type by reference,
  or copy the value at the boundary.
- Make construction and conversion intentional, using named factories or
  conversion methods where they clarify semantics.
- Make call sites understandable. Use options objects for related configuration.
- Use types to express contracts, including identifiers, units, and supported
  representations where useful. Follow the existing explicit return types and
  type-only imports at API boundaries.
- Decide failure behavior explicitly for each API. Consider possible inputs, who
  calls it, and how its output will be consumed before choosing exceptions,
  missing values, non-finite results, or fallbacks. Document and test that
  choice.
- Validate external data at appropriate boundaries and establish internal
  invariants deliberately. Avoid silently replacing invalid results with
  plausible values unless that is the intended contract.
- Don't recheck at runtime what documented usage or the types already guarantee.
  Enforce correctness at the boundary that owns it, such as the API's contract.

## Shared configuration

- A shared configuration holds what suits any project that extends it: the
  formatting, the rules and their options, the compiler's flags, and presets for
  an environment or a framework. What depends on the project stays in the
  project's configuration, rather than in a package or one of its presets:
  - the paths that the tools ignore, and the files that TypeScript checks, with
    `rootDir`, `outDir`, and `references`. `@snovader/tsconfig/dist` is the one
    exception. It sets `rootDir` and `outDir` to `source` and `dist` under
    `${configDir}`, since every package that publishes from source has that
    layout, and its exports and the tests of its tarball assume it. The files
    stay the project's;
  - the names that a project imports itself by, which oxfmt's
    `sortImports.internalPattern` takes;
  - restrictions on importing a project's entry points, with
    `no-restricted-imports`;
  - the rules that a project turns off for reasons of its own;
  - ambient typings of an application, and custom module conditions.

  The root README lists these for the packages' users.

- A change that fails a consumer's check where it passed before is a breaking
  change: a new or stricter rule, a stricter compiler flag, or a formatting
  option that changes the output. Release it as one, with a new major version,
  or a new minor version while the major is 0. Raising the range of a peer
  dependency, such as oxlint's, can be one too, since a new version of oxlint
  can add rules to the categories that the base turns on. The base runs the
  rules of the style and restriction categories only where it lists them, as its
  comment says, since most describe another house style, and a new version of
  oxlint adds rules to them.
- Say why beside each setting whose reason isn't obvious, and beside each rule
  that's turned off, as `oxlint/index.ts` does.
- Test the configurations and the plugin through the package as it's published.
  `test/consumers.ts` packs each package with `@snovader/pack`, through Yarn,
  which runs its `prepack`, and installs the tarball in a temporary project,
  with npm into `node_modules`, and in another with Yarn PnP. The tests run the
  tools there, and check what a consumer sees: oxfmt's output, oxlint's
  diagnostics and fixes, tsc's errors and `tsc --showConfig`'s options, and what
  Node prints of a module that loads through the hooks. Add valid examples as
  well as reported ones, and a regression case for each known failure.
- Where a tool can't do what a setting needs, test the limitation, so that the
  test fails once it's gone: the Preact preset's test of signals that hooks
  leave out, and the test that oxlint can't load the plugin from Yarn's zip
  archive, are such tests. Say what it costs a consumer in the package's README.

### In step with benk, hypotes, tafla, and tssql

- `@snovader/oxc-config` shares the formatting and lint rules of benk, hypotes,
  tafla, and tssql. Each of them extends the base from an `oxlint.config.ts` of
  its own, which adds its ignored paths and the rules that it sets for reasons
  of its own. benk, tafla, and tssql extend `oxlint/hypotes` too. hypotes lints
  its tests with the plugin in its source, with the list of rules that the
  preset has.
- The base has the rules that suit all of them, with the comments that say why.
  A rule that only some of them set for reasons of their own stays in theirs,
  such as `import/no-relative-parent-imports` and `no-restricted-imports` in
  benk and hypotes, or `unicorn/prefer-spread` and `no-underscore-dangle` in
  tafla.
- A rule that two or more of them turn off or loosen for a reason that isn't the
  project's own goes off in the base, or gets the looser options there, as
  `no-await-in-loop`, `unicorn/no-new-array`, and `unicorn/prefer-at` did in
  0.3.0. The projects then remove the setting from theirs.
- Turning a rule off in the base makes a consumer's `oxlint-disable` directive
  for it unused, which the base reports as an error. So that is a breaking
  change too, and the projects remove those directives when they take the
  version.
- `oxlint/hypotes` turns on the rules of hypotes' plugin that hypotes lists in
  its own configuration, and `oxlint/vitest` the same rules, by oxlint's
  `vitest` names, except `require-mock-type-parameters`. oxlint's rule also asks
  for type arguments on `vi.fn(implementation)`, so the Vitest preset turns it
  off. `snovader/sort-named-imports` is the rule that hypotes and tafla had in
  their own plugins, with the same message and fix. `snovader/no-readonly-types`
  keeps `readonly` to class fields and exported constants in benk, hypotes, and
  tssql. tafla turns it off, and its `AGENTS.md` says where it allows `readonly`
  besides.
- When one of them changes a rule that the package shares, compare the four
  configurations again, on their default branches. Change the base or the
  preset, its comment, and its tests in the same change, and release it as the
  change above says.

## Module hooks

- `@snovader/node-hooks` strips types with oxc because Node's own stripping
  detaches an `ArrayBuffer`, which invalidates V8's ArrayBufferDetaching
  protector for the rest of the process. Keep the tests that a large module
  loaded through the hooks leaves the protector intact, which run Node with
  `--trace-protector-invalidation`.
- Each entry point is published as one module, which rolldown bundles with the
  internal modules that it uses. In tsc's output, an entry point loaded one
  module per source file, and that took up to twice as long at start-up. The
  bundles share no chunk, since each chunk is a module to load again. So each
  bundle has its own copy of the internal modules' state, such as the cache of
  package.json files in `internal/packages.ts`. Two hooks can each read the same
  package.json once. Keep state that the entry points have to share out of the
  internal modules.
- The TypeScript hook chains source maps with `@snovader/source-map`, a
  development dependency that rolldown bundles into the entry points, as it
  bundles the internal modules. So node-hooks publishes no dependency on it.
- The bundles take Node's built-in modules from `process.getBuiltinModule()`,
  and `node:process` from the global `process`, which a plugin in
  `rolldown.config.ts` puts in place of their imports. A process's first ESM
  import of `node:fs` and `node:process` took about 3 ms, most of the time to
  import an entry point. So import built-ins in the source as usual, by `node:`
  specifiers. Read `fs` through its default export where a preloaded script may
  patch it, as Yarn PnP does: a named export is read when the bundle is
  evaluated.
- The bundles have no source maps. A stack trace names the functions of the
  source, in the bundle, and a comment in the bundle names each source module. A
  map would name source files that the package doesn't publish.
- The hooks are synchronous, for `module.registerHooks`. Where a hook does what
  Node does, match Node's behavior, and list each difference in the README's
  differences from Node's stripping or limitations.
- The package-map hook follows Node 26's `--experimental-package-map`, whose
  source is `lib/internal/modules/package_map.js`. On a Node that has the
  option, the tests compare the hook's resolutions with Node's for the same map,
  and skip where it's missing: Node 24.12 and 26.0 don't have it.
- The hooks handle Windows paths, on drives and UNC shares, which the tests
  check by simulating Windows on Linux and macOS: a probe sets
  `process.platform` and replaces `fs`. CI has no Windows job, so the README
  says that they haven't run on Windows.

## CPU, memory, and measurement

- Design for CPU and memory efficiency from the outset. Avoid unnecessary
  copies, allocations, loops, conversions, and repeated computation.
- Balance performance against complexity and clarity. When the tradeoff is
  uncertain, run the code, measure representative workloads, and evaluate the
  result. Do not rely solely on intuition about what should be faster.
- For performance changes, compare actual behavior before and after, including
  relevant CPU or memory costs. Preserve correctness and public contracts.
  Report the workload, results, and limitations of the measurement; distinguish
  measured results from expectations.

## Refactoring and language evolution

- Before undertaking a broader refactor discovered during a task, propose it to
  the user. Show concrete evidence of the problem, the proposed design, affected
  scope, benefits, and costs. Wait for a decision before implementing that
  broader change. Routine local structuring within the agreed task can proceed.
- Consider current language and platform capabilities. A built-in may replace
  custom code or a dependency when supported by the project's target runtimes
  and compatible with the required behavior. Preserve the intent of the design
  while evaluating better ways to express it.

## Tests

- Test the public API, not the implementation. Assert what a consumer can
  observe, such as a tool's output and exit code, the options that a
  configuration resolves to, and what a module prints. Do not assert private
  state or which code path ran.
- Each package has a test file of its own in `test/`, which packs it once, in a
  sandbox that it removes after its tests, as
  [Shared configuration](#shared-configuration) describes.
- A test that installs a package from the registry takes its version from the
  repository's own installation, with `atInstalledVersion()` or
  `installedVersion()`, as the tests that install hypotes do. The package is a
  development dependency of the root, so Dependabot updates it, where it can't
  see a version in a test.
- Use generic shapes in examples and tests, rather than the formats of any one
  application.
- Use meaningful test names and keep grouping shallow. Add `describe` blocks
  when they organize related behavior, rather than repeating the file's
  identity.
- Run the relevant code and checks, and state anything that could not be run.

## Package and runtime

- The packages support the versions of Node that their `engines` name:
  `@snovader/node-hooks`, `@snovader/source-map`, and `@snovader/pack` Node
  24.12 and later, and `@snovader/oxc-config` Node 26 and later. CI tests the
  oldest of each, Node 24.12.0 and 26.0.0, and the latest Node 24 and 26. Use a
  built-in only when every version that the package supports has it: Node 24 has
  no `Map.prototype.getOrInsertComputed`, for one, and TypeScript's `ESNext`
  library doesn't tell.
- Node runs the repository's TypeScript as it is, by stripping its types: the
  tests, the configurations of oxfmt and oxlint, and the source of
  `@snovader/oxc-config`, which they import. So use only erasable syntax, which
  the base's `erasableSyntaxOnly` checks, and import relative modules with their
  `.ts` extensions.
- Name TypeScript and JavaScript files and their folders in kebab-case, as
  `require-yarn.ts`, whatever they export. oxlint checks the files' names.
- `@snovader/oxc-config`, `@snovader/node-hooks`, `@snovader/source-map`, and
  `@snovader/pack` are written in TypeScript under `source/`, and their
  `prepack` runs their `build` script. `@snovader/oxc-config`'s,
  `@snovader/source-map`'s, and `@snovader/pack`'s compile the source to
  `dist/`, with declarations, through `tsconfig.dist.json`.
  `@snovader/node-hooks`' bundles each entry point into one module in `dist/`
  with rolldown, through `rolldown.config.ts`. Then tsc writes the declarations
  beside them, through `tsconfig.dist.json`. In this repository, their exports
  name the source; the published package's, in `publishConfig`, name the build.
  A new entry point goes in both, and in `@snovader/node-hooks`'
  `rolldown.config.ts`. `pack` fails a test's setup where the two disagree, or
  where the tarball leaves out a file that its manifest names.
- `@snovader/tsconfig` publishes its JSON files as they are. Extend a preset by
  the subpath that `exports` names; a new preset goes in `exports` and in the
  tests' `SUBPATHS`.
- The configuration packages have no dependencies. The tools that they configure
  are optional peer dependencies, which the consumer installs.
  `@snovader/node-hooks` depends only on `oxc-transform`, and
  `@snovader/source-map` on nothing, so that hypotes can bundle it without oxc's
  native binding. `@snovader/pack` depends on nothing either, and reads a
  tarball with the system's `tar`. Adding a dependency needs strong
  justification.

## Documentation

- The root `README.md` is for those who use the packages: what each one is, how
  to start, what stays in a project, and Yarn PnP. Each package's `README.md` is
  published with it, and has its presets, rules, or hooks. This file is for
  those who change the packages. Keep each fact in one of them.
- Lead with the common case. The quick start is the shortest path from
  installing a package to a passing check. Introduce what only some projects
  need where they need it, as the presets for Vitest and Preact come after the
  base.
- Give steps in the order that a reader takes them. Name the file that a sample
  goes in, and show a command's output where it tells the reader that the step
  worked.
- Say why, not only what. A reader chooses between a shared setting and one of
  their own, so say what each setting prevents, and what it costs. Don't retell
  the source: describe what a consumer does and sees.
- Write short sentences, one idea in each. Two sentences read better than one
  with a chain of clauses, and a list or a table better than a long sentence of
  alternatives. Use numbered steps for a procedure, and a table for what a
  reader looks up. Leave out emoji, praise of the packages, and sections that
  say nothing a reader needs.
- State only what was checked. Run every sample and command before committing
  it, on the packed package, in a project outside the repository. Say in the
  pull request what was run, and what wasn't.
- A change to what a package exports changes its README in the same change: a
  new preset, rule, hook, or entry point, or a limitation that goes away.
- Link to the documentation of oxfmt, oxlint, TypeScript, and Node for what they
  document, rather than restating it.
- Don't add other documentation files, such as a changelog or a contributing
  guide, unless asked to.
- oxfmt wraps prose at 80 columns and aligns the columns of tables, so write
  them as they come, and run `yarn format:write`. It leaves fenced code as it's
  written: format a sample as oxfmt formats a file of its language.

## Formatting

- Follow the formatter and compiler configurations, which the repository takes
  from its own packages. oxfmt sets four-space indentation, single quotes,
  semicolons, no trailing commas, and contextual line widths, and YAML indents
  by two spaces, with double quotes. Markdown wraps its prose at 80 columns, and
  indents a list's content by two spaces. It leaves out `package.json`, which
  Yarn writes in a format of its own. Intentional whitespace and readable
  structure still require judgment after automatic formatting.

## Repository commands

- Run the checks from the repository's root: `yarn format:check`,
  `yarn lint:check`, `yarn typecheck`, and `yarn test`, which packs each package
  and runs the tests on the tarballs. `yarn check` runs the four in turn, and
  `yarn format:write` and `yarn lint:write` fix what they can.
  `.github/workflows/ci.yml` runs the same checks in CI, and the tests on Node
  24.12.0, 26.0.0, and the latest Node 24 and 26 on Ubuntu, and on the latest
  Node 26 on macOS, whose runners are scarce. Its `Pack` job packs each package
  once, and the test jobs install those tarballs, which `SNOVADER_PACKED` names
  for `pack`, rather than packing their own. Its `Checks` job passes when every
  other job passed, and is the check that `main`'s ruleset requires of a pull
  request.
- Use the Yarn release in `.yarn/releases`, which `.yarnrc.yml` names. The
  repository installs into `node_modules`; the tests make their own Yarn PnP
  projects.
- Yarn installs a version only once it's a day old, by its default
  `npmMinimalAgeGate`. `.yarnrc.yml` exempts `@snovader/*` and `hypotes` with
  `npmPreapprovedPackages`, so that a version of the owner's packages installs
  on the day it's published. A test's PnP project is outside the repository and
  doesn't read that file, so the one that installs hypotes from the registry
  sets the exception itself.
- Dependabot updates the dependencies and the actions daily, with oxc's packages
  in one group. `.github/workflows/dependabot.yml` approves its pull requests
  and turns on auto-merge, so that each merges once `Checks` passes.

### Releasing

- A release on GitHub publishes one package. Set `version` in the package's
  `package.json` in a pull request, then publish a release whose tag names the
  package's directory and the version, as `tsconfig/v1.2.3`.
  `.github/workflows/release.yml` checks that the tag names the version, runs
  `ci.yml` on the tag, and publishes the tarball that its `Pack` job packed and
  its tests installed, with `npm publish <tarball>`, through npm's trusted
  publishing, with provenance. `yarn npm publish` would pack the package again,
  and publish a build that no test ran on. The job runs in the `npm`
  environment, which waits for the owner's approval. A release marked as a
  pre-release goes under npm's `next` tag, and others under `latest`. The
  repository's rules keep `*/v*` tags from being moved or deleted, so a release
  that went wrong takes a new version.
- A trusted publisher is set up in a package's settings on npm, so the owner
  publishes a package's first version by hand. Then the package's trusted
  publisher names this repository, `release.yml`, and the `npm` environment.
- Pack and publish only with Yarn, which replaces the exports with those of
  `publishConfig`. npm keeps the source's, which the package leaves out, so each
  such package's `prepack` runs `require-yarn` first, `@snovader/pack`'s
  command, which fails under any other package manager.
  `yarn workspace <name> pack --dry-run` lists the files that a package
  publishes.
- The steps that pack, take, and publish the tarballs are composite actions in
  `.github/actions`, with `prepare-node-dependencies`, for benk, hypotes, and
  tssql to use by this repository's name and a commit. They run in the calling
  job, so npm's trusted publisher still names the caller's `release.yml`: a
  reusable workflow in this repository would publish under a workflow that the
  caller's publisher can't name. A change to one reaches the others when they
  take the commit, so keep their inputs compatible, or say in the pull request
  what a caller changes.
- Nothing publishes on a push or in the checks.
