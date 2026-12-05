// The base configuration for oxlint, which a project's `oxlint.config.ts`
// extends, with the presets that it needs and the paths that it ignores
import { fileURLToPath } from 'node:url';
import type { OxlintConfig } from 'oxlint';

/**
 * The plugin with this package's rules, by its path. oxlint can't resolve a
 * package name under Yarn Plug'n'Play, and can't load a module from Yarn's
 * zip archives, so the package resolves its own export, which names the source
 * in this repository and the build once published, and asks Yarn to unpack it
 * with `preferUnplugged`.
 */
const PLUGIN = fileURLToPath(
    import.meta.resolve('@snovader/oxc-config/oxlint/plugin')
);

const config = {
    options: {
        // Rules marked as type-aware run through tsrs or tsgolint, on TypeScript 7
        typeAware: true,
        reportUnusedDisableDirectives: 'error'
    },
    plugins: [
        'eslint',
        'typescript',
        'unicorn',
        'oxc',
        'import',
        'jsdoc',
        'promise'
    ],
    // oxfmt sorts import declarations, but not the names that they import
    jsPlugins: [PLUGIN],
    // Every rule of these categories runs, except those turned off below. Rules
    // of the style and restriction categories run only when listed, as most
    // describe a house style other than this one, and a new version of oxlint
    // adds rules to them.
    categories: {
        correctness: 'error',
        suspicious: 'error',
        pedantic: 'error',
        perf: 'error'
    },
    rules: {
        // Arrays of simple types use `T[]` and `readonly T[]`, and all others
        // `Array<T>` and `ReadonlyArray<T>`: `number[][]` and `Buffer[]`, but
        // `Array<Span<Date>>` and `Array<[key: string, value: number]>`
        'typescript/array-type': ['error', { default: 'array-simple' }],
        // Declarations, class members, and functions bound to variables declare
        // their return types. Inline callbacks don't need one, and neither do
        // functions that TypeScript types from where they appear.
        'typescript/explicit-function-return-type': [
            'error',
            {
                allowExpressions: true,
                allowTypedFunctionExpressions: true,
                allowHigherOrderFunctions: true,
                allowDirectConstAssertionInArrowFunctions: true,
                allowIIFEs: true
            }
        ],
        // A `default` case counts as handling the rest
        'typescript/switch-exhaustiveness-check': [
            'error',
            { considerDefaultExhaustiveForUnions: true }
        ],
        // A `never` is what a check of a value from outside TypeScript prints
        'typescript/restrict-template-expressions': [
            'error',
            { allowNever: true }
        ],
        'typescript/no-confusing-void-expression': [
            'error',
            { ignoreArrowShorthand: true }
        ],
        // A condition tests a boolean, or a value that may be missing: a
        // nullable boolean, number or string, or an `any`, such as parsed
        // JSON. An object that's always truthy is still reported, and so is
        // `||` where `??` would do, by `prefer-nullish-coalescing`.
        'typescript/strict-boolean-expressions': [
            'error',
            {
                allowAny: true,
                allowNullableBoolean: true,
                allowNullableNumber: true,
                allowNullableString: true
            }
        ],
        // A JSDoc cast, `/** @type {T} */ (value)`, lies inline with the
        // value that it types
        'eslint/no-inline-comments': [
            'error',
            { ignorePattern: '^\\*\\s*@type\\s' }
        ],

        // Types at the API's boundaries
        'typescript/consistent-type-definitions': ['error', 'interface'],
        'typescript/consistent-type-imports': 'error',
        'typescript/consistent-type-exports': 'error',
        'typescript/no-import-type-side-effects': 'error',
        'typescript/no-inferrable-types': 'error',
        'typescript/no-explicit-any': 'error',
        // `readonly` marks a class field that isn't reassigned, as
        // `prefer-readonly` asks, and an exported constant, which importers
        // share. A member of an interface or a type literal is left without
        // it, as TypeScript ignores it when a value is assigned. Readonly
        // arrays, tuples, maps, and sets are left out of parameters, returns,
        // and other types, because TypeScript does check those, so that a
        // readonly type spreads to every function that a value is passed to.
        'typescript/prefer-readonly': 'error',
        'snovader/no-readonly-types': 'error',
        'typescript/consistent-generic-constructors': 'error',
        'typescript/consistent-indexed-object-style': 'error',
        // An empty interface that extends one type merges it into a
        // declaration, such as a module's or a global's, which a type alias
        // can't do
        'typescript/no-empty-interface': [
            'error',
            { allowSingleExtends: true }
        ],
        'typescript/no-namespace': 'error',
        'typescript/prefer-as-const': 'error',
        'typescript/prefer-function-type': 'error',
        'typescript/no-non-null-asserted-nullish-coalescing': 'error',

        // Errors that callers can tell apart, with their causes
        'typescript/only-throw-error': 'error',
        'unicorn/throw-new-error': 'error',
        'unicorn/error-message': 'error',
        'unicorn/prefer-type-error': 'error',
        'eslint/preserve-caught-error': 'error',

        // Modules
        'import/first': 'error',
        'import/no-cycle': 'error',
        'import/no-default-export': 'error',
        // One import declaration for each module. Types imported along with
        // values are marked inline, rather than in an `import type` beside it:
        // `import { createRequire, type LoadHookSync } from 'node:module'`.
        // An import of types only stays `import type`, as the rules for type
        // imports ask.
        'import/no-duplicates': ['error', { preferInline: true }],
        'import/no-empty-named-blocks': 'error',
        'import/no-mutable-exports': 'error',
        'unicorn/prefer-node-protocol': 'error',
        // Files are named in kebab-case, whatever they export, so that an
        // import path reads the same on file systems that ignore case
        'unicorn/filename-case': ['error', { case: 'kebabCase' }],
        // Named imports list functions and values whose names start in lower
        // case, then classes and constants, then types, each in natural order:
        // `SIZEOF_8` before `SIZEOF_16`
        'snovader/sort-named-imports': 'error',

        'eslint/curly': 'error',
        'eslint/default-param-last': 'error',
        // `== null` and `!= null` match both null and undefined, which is how
        // to check for a missing value. Every other comparison is strict.
        'eslint/eqeqeq': ['error', 'always', { null: 'ignore' }],
        'eslint/no-else-return': ['error', { allowElseIf: false }],
        'eslint/no-lonely-if': 'error',
        'eslint/no-param-reassign': 'error',
        'eslint/no-useless-computed-key': 'error',
        'eslint/no-useless-constructor': 'error',
        'eslint/no-useless-rename': 'error',
        'eslint/no-var': 'error',
        'eslint/prefer-const': 'error',
        'eslint/prefer-exponentiation-operator': 'error',
        'eslint/prefer-object-has-own': 'error',
        'eslint/prefer-rest-params': 'error',
        'eslint/prefer-spread': 'error',
        'unicorn/no-useless-spread': 'error',
        'unicorn/no-zero-fractions': 'error',
        'unicorn/prefer-bigint-literals': 'error',
        'unicorn/prefer-number-properties': 'error',
        'unicorn/prefer-structured-clone': 'error',

        // Turned off

        // TypeScript reports these itself, with a strict tsconfig such as
        // those of `@snovader/tsconfig`
        'eslint/constructor-super': 'off',
        'eslint/getter-return': 'off',
        'eslint/no-class-assign': 'off',
        'eslint/no-const-assign': 'off',
        'eslint/no-delete-var': 'off',
        'eslint/no-dupe-class-members': 'off',
        'eslint/no-dupe-keys': 'off',
        'eslint/no-fallthrough': 'off',
        'eslint/no-func-assign': 'off',
        'eslint/no-import-assign': 'off',
        'eslint/no-new-native-nonconstructor': 'off',
        'eslint/no-obj-calls': 'off',
        'eslint/no-redeclare': 'off',
        'eslint/no-setter-return': 'off',
        'eslint/no-this-before-super': 'off',
        'eslint/no-unreachable': 'off',
        'eslint/no-unsafe-negation': 'off',
        'eslint/no-unsafe-optional-chaining': 'off',
        'eslint/no-unused-labels': 'off',
        'eslint/no-unused-private-class-members': 'off',
        'eslint/no-with': 'off',
        'eslint/use-isnan': 'off',
        'eslint/valid-typeof': 'off',
        'import/default': 'off',
        'import/namespace': 'off',

        // Values are passed to be read and written as they are, such as
        // buffers, builders and recorded results, rather than as deeply
        // readonly types
        'typescript/prefer-readonly-parameter-types': 'off',
        // Code asserts the types that it established, or that a library that
        // it wraps leaves out, rather than checking them again
        'typescript/no-unsafe-type-assertion': 'off',
        // TypeScript checks that every path returns or throws
        'typescript/consistent-return': 'off',
        // Named callbacks, local helpers, named conversions, and typed defaults
        'unicorn/no-array-callback-reference': 'off',
        'unicorn/consistent-function-scoping': 'off',
        'unicorn/prefer-native-coercion-functions': 'off',
        'unicorn/no-useless-undefined': 'off',
        'unicorn/no-object-as-default-parameter': 'off',
        'eslint/no-shadow': 'off',
        // They also report `.sort()` and `.reverse()` on a copy made to be
        // sorted, such as `Float64Array.from(values).sort()`, where
        // `toSorted()` would copy twice
        'unicorn/no-array-sort': 'off',
        'unicorn/no-array-reverse': 'off',
        // Arrays allocated at their length and filled by index, and arrays of
        // holes, which `toStrictEqual` tells from arrays of undefined
        'unicorn/no-new-array': 'off',
        // Indexed access, whose type has no `undefined` to handle, UTF-16
        // code units, which encodings handle one by one, and conversions to
        // int32 with `| 0`
        'unicorn/prefer-at': 'off',
        'unicorn/prefer-code-point': 'off',
        'unicorn/prefer-math-trunc': 'off',
        // A `u` flag on every regular expression doesn't say which of them
        // handle text beyond ASCII. `no-misleading-character-class` asks for
        // it where a pattern needs it.
        'eslint/require-unicode-regexp': 'off',
        // An await in a loop is sequential on purpose: steps that depend on
        // the one before, files written in order, or variants timed one at
        // a time
        'eslint/no-await-in-loop': 'off',
        // `typescript/require-await` reports the same, with type
        // information, so it knows a function that returns a promise
        'eslint/require-await': 'off',
        // No arbitrary limits of length
        'eslint/max-lines': 'off',
        'eslint/max-lines-per-function': 'off',
        'eslint/max-classes-per-file': 'off',
        'eslint/max-depth': 'off',
        'eslint/max-nested-callbacks': 'off',
        'import/max-dependencies': 'off',
        // Comments are prose, and TypeScript holds the types: JSDoc's tags
        // describe what isn't obvious, rather than every parameter
        'jsdoc/require-param': 'off',
        'jsdoc/require-param-description': 'off',
        'jsdoc/require-param-type': 'off',
        'jsdoc/require-property-description': 'off',
        'jsdoc/require-returns': 'off',
        'jsdoc/require-returns-description': 'off',
        'jsdoc/require-returns-type': 'off',
        'jsdoc/require-throws-type': 'off',
        'jsdoc/require-yields': 'off',
        'jsdoc/require-yields-type': 'off'
    },
    overrides: [
        {
            // JavaScript has no `readonly`
            files: ['**/*.js', '**/*.mjs', '**/*.cjs', '**/*.jsx'],
            rules: {
                'typescript/prefer-readonly': 'off'
            }
        },
        {
            // Tests pass mocks, and callbacks that return values, to setters
            // that take callbacks that return nothing, and expect asymmetric
            // matchers, such as `expect.any()`, which are typed `any`
            files: ['**/*.test.ts', '**/*.test.tsx'],
            rules: {
                'typescript/strict-void-return': 'off',
                'typescript/no-unsafe-assignment': 'off'
            }
        },
        {
            // oxlint, oxfmt and bundlers read their configurations from
            // default exports
            files: ['**/*.config.ts'],
            rules: {
                'import/no-default-export': 'off'
            }
        }
    ]
} satisfies OxlintConfig;

export default config;
