// The rules of this package for oxlint, which loads them as a JS plugin. The
// base configuration names the plugin and turns its rules on.
import type { RuleTester } from 'oxlint/plugins-dev';

// oxlint names the types of its plugins' API only in RuleTester's
type Rule = Parameters<RuleTester['run']>[1];
type Context = Parameters<NonNullable<Rule['create']>>[0];
type Visitor = ReturnType<NonNullable<Rule['create']>>;
type ImportDeclaration = Parameters<
    NonNullable<Visitor['ImportDeclaration']>
>[0];
type ImportDeclarationSpecifier = ImportDeclaration['specifiers'][number];
type ImportSpecifier = Extract<
    ImportDeclarationSpecifier,
    { type: 'ImportSpecifier' }
>;
type Report = Parameters<Context['report']>[0];
type Fix = NonNullable<Report['fix']>;
type Suggestion = NonNullable<Report['suggest']>[number];
type NodeOf<Type extends keyof Visitor> = Parameters<
    NonNullable<Visitor[Type]>
>[0];
type Program = NodeOf<'Program'>;
type TSTypeReference = NodeOf<'TSTypeReference'>;
type TSTypeOperator = NodeOf<'TSTypeOperator'>;
type TSMappedType = NodeOf<'TSMappedType'>;
type TSType = TSTypeOperator['typeAnnotation'];
type VariableDeclarator = NodeOf<'VariableDeclarator'>;
type Node = NonNullable<TSTypeReference['parent']>;
type TSPropertySignature = NodeOf<'TSPropertySignature'>;
type TSIndexSignature = NodeOf<'TSIndexSignature'>;
type ModifiedNode = TSPropertySignature | TSIndexSignature | TSMappedType;
type HeritageNode = NodeOf<'TSInterfaceHeritage'> | NodeOf<'TSClassImplements'>;

// Natural order, ignoring case: `SIZEOF_8` before `SIZEOF_16`
const COLLATOR = new Intl.Collator('en', {
    numeric: true,
    sensitivity: 'base'
});

/**
 * The group of an imported name: functions and other values whose names
 * start in lower case, then classes and constants, then other names, then
 * types
 */
function groupOf(
    specifier: ImportSpecifier,
    declaration: ImportDeclaration
): number {
    if (declaration.importKind === 'type' || specifier.importKind === 'type') {
        return 3;
    }

    const first = specifier.local.name.charAt(0);
    if (first >= 'a' && first <= 'z') {
        return 0;
    }
    if (first >= 'A' && first <= 'Z') {
        return 1;
    }

    return 2;
}

function isImportSpecifier(
    node: ImportDeclarationSpecifier
): node is ImportSpecifier {
    return node.type === 'ImportSpecifier';
}

interface SortEntry {
    specifier: ImportSpecifier;
    group: number;
}

function compareEntries(left: SortEntry, right: SortEntry): number {
    return (
        left.group - right.group ||
        COLLATOR.compare(left.specifier.local.name, right.specifier.local.name)
    );
}

/** The names of an import in the order that the rule expects */
function sortedSpecifiers(
    declaration: ImportDeclaration
): [ImportSpecifier[], ImportSpecifier[]] {
    const specifiers = declaration.specifiers.filter(isImportSpecifier);
    const entries = specifiers.map(specifier => ({
        specifier,
        group: groupOf(specifier, declaration)
    }));
    const sorted = entries.sort(compareEntries).map(entry => entry.specifier);

    return [specifiers, sorted];
}

/** Writes the text of each name where the sorted order puts it */
function moveSpecifiers(
    context: Context,
    specifiers: ImportSpecifier[],
    sorted: ImportSpecifier[]
): Fix {
    return fixer =>
        specifiers.map((specifier, i) =>
            fixer.replaceText(specifier, context.sourceCode.getText(sorted[i]))
        );
}

const sortNamedImports: Rule = {
    meta: {
        type: 'layout',
        fixable: 'code',
        docs: {
            description:
                'Orders the names in braces of an import: names in lower case, then upper case, then types, each in natural order'
        }
    },
    create(context) {
        return {
            ImportDeclaration(declaration): void {
                const [specifiers, sorted] = sortedSpecifiers(declaration);
                const index = specifiers.findIndex(
                    (specifier, i) => specifier !== sorted[i]
                );
                if (index === -1) {
                    return;
                }

                // Names can't move without the comments between them
                const movable =
                    context.sourceCode.getCommentsInside(declaration).length ===
                    0;
                const expected = sorted[index].local.name;
                const found = specifiers[index].local.name;

                context.report({
                    node: specifiers[index],
                    message: `Expected "${expected}" before "${found}": names in lower case, then upper case, then types, each in natural order`,
                    fix: movable
                        ? moveSpecifiers(context, specifiers, sorted)
                        : undefined
                });
            }
        };
    }
};

// Types where a parameter's or a return's type is written, which an exported
// constant's annotation can hold too
const FUNCTION_TYPES = new Set([
    'TSFunctionType',
    'TSConstructorType',
    'TSMethodSignature',
    'TSCallSignatureDeclaration',
    'TSConstructSignatureDeclaration'
]);

// Types that bind no looser than an array type, so that they need no
// parentheses where `Readonly<…>` stood, besides keywords
const PRIMARY_TYPES = new Set([
    'TSArrayType',
    'TSImportType',
    'TSIndexedAccessType',
    'TSLiteralType',
    'TSMappedType',
    'TSTemplateLiteralType',
    'TSThisType',
    'TSTupleType',
    'TSTypeLiteral',
    'TSTypeQuery',
    'TSTypeReference'
]);

// Types that bind tighter than a union or a function type, which needs
// parentheses in them
const TIGHT_TYPES = new Set([
    'TSArrayType',
    'TSIndexedAccessType',
    'TSIntersectionType',
    'TSOptionalType',
    'TSRestType',
    'TSTypeOperator',
    'TSUnionType'
]);

// Types that extend to the end of a conditional type, so that they need
// parentheses as its checked type or the type that it extends
const OPEN_TYPES = new Set([
    'TSConditionalType',
    'TSConstructorType',
    'TSFunctionType'
]);

// The mutable types of the readonly types that `ReadonlyMap` and `ReadonlySet`
// name
const MUTABLE_NAMES = new Map([
    ['ReadonlyMap', 'Map'],
    ['ReadonlySet', 'Set']
]);

function isWithin(inner: Node, outer: Node): boolean {
    return inner.start >= outer.start && inner.end <= outer.end;
}

/**
 * The names that a module exports by `export { … }` or `export default`, which
 * name a constant that it declares elsewhere
 */
function exportedNames(program: Program): Set<string> {
    const names = new Set<string>();
    for (const statement of program.body) {
        if (
            statement.type === 'ExportNamedDeclaration' &&
            statement.source == null
        ) {
            for (const specifier of statement.specifiers) {
                if (specifier.local.type === 'Identifier') {
                    names.add(specifier.local.name);
                }
            }
        } else if (
            statement.type === 'ExportDefaultDeclaration' &&
            statement.declaration.type === 'Identifier'
        ) {
            names.add(statement.declaration.name);
        }
    }

    return names;
}

/**
 * Whether a declarator declares an exported constant: by `export const`, or at
 * the module's top level by a `const` whose name the module exports
 */
function isExportedConstant(
    declarator: VariableDeclarator,
    exported: Set<string>
): boolean {
    const declaration = declarator.parent;
    if (declaration.type !== 'VariableDeclaration') {
        return false;
    }
    if (declaration.kind !== 'const') {
        return false;
    }
    if (declaration.parent.type === 'ExportNamedDeclaration') {
        return true;
    }

    return (
        declaration.parent.type === 'Program' &&
        declarator.id.type === 'Identifier' &&
        exported.has(declarator.id.name)
    );
}

/**
 * The type that a constant's value is asserted as or satisfies, where the
 * assertion is the whole value
 */
function assertedType(init: VariableDeclarator['init']): TSType | undefined {
    switch (init?.type) {
        case 'TSAsExpression':
        case 'TSSatisfiesExpression':
        case 'TSTypeAssertion':
            return init.typeAnnotation;
        default:
            return undefined;
    }
}

/**
 * Whether a node is in an exported constant's own type: its annotation, or the
 * type that its whole value satisfies or is asserted as, outside the parameters
 * and returns of a function type there
 */
function isInExportedConstantType(node: Node, exported: Set<string>): boolean {
    for (
        let ancestor = node.parent;
        ancestor != null;
        ancestor = ancestor.parent
    ) {
        if (FUNCTION_TYPES.has(ancestor.type)) {
            return false;
        }
        if (ancestor.type === 'VariableDeclarator') {
            const { id, init } = ancestor;
            const asserted = assertedType(init);
            const declared =
                isWithin(node, id) ||
                (asserted != null && isWithin(node, asserted));

            return declared && isExportedConstant(ancestor, exported);
        }
    }

    return false;
}

/**
 * Removes a member's `readonly` modifier, or a mapped type's `+readonly`, with
 * the space after it
 */
function removeModifier(context: Context, node: ModifiedNode): Fix {
    const { sourceCode } = context;
    const modifier = sourceCode.getFirstToken(node, {
        filter: token => token.value === 'readonly'
    });
    // Each of these nodes starts with its modifiers, so its first `readonly`
    // is the modifier, even of a member named `readonly`
    if (modifier == null) {
        throw new Error('A readonly member has no readonly token');
    }

    const sign =
        node.type === 'TSMappedType' && node.readonly === '+'
            ? sourceCode.getTokenBefore(modifier)
            : null;
    const next = sourceCode.getTokenAfter(modifier, { includeComments: true });
    const start = (sign ?? modifier).range[0];
    const end = next?.range[0] ?? modifier.range[1];

    return fixer => fixer.removeRange([start, end]);
}

function isUniqueSymbol(node: TSPropertySignature): boolean {
    const type = node.typeAnnotation?.typeAnnotation;

    return type?.type === 'TSTypeOperator' && type.operator === 'unique';
}

function isPrimary(type: TSType): boolean {
    return type.type.endsWith('Keyword') || PRIMARY_TYPES.has(type.type);
}

/** Whether a type needs parentheses where it replaces a reference */
function needsParentheses(node: TSTypeReference, type: TSType): boolean {
    if (isPrimary(type)) {
        return false;
    }

    const { parent } = node;
    if (TIGHT_TYPES.has(parent.type)) {
        return true;
    }
    if (parent.type !== 'TSConditionalType') {
        return false;
    }

    const bounded = parent.checkType === node || parent.extendsType === node;

    return bounded && OPEN_TYPES.has(type.type);
}

/** Whether `typescript/array-type` writes an array of a type as `T[]` */
function isSimple(type: TSType): boolean {
    if (type.type === 'TSArrayType') {
        return isSimple(type.elementType);
    }
    if (type.type === 'TSTypeReference') {
        return type.typeArguments == null;
    }

    return type.type.endsWith('Keyword') || type.type === 'TSThisType';
}

/** The mutable type that replaces a `Readonly…` reference, if it has one */
function mutableReference(
    context: Context,
    node: TSTypeReference,
    name: string
): string | undefined {
    const params = node.typeArguments?.params ?? [];
    const mutableName = MUTABLE_NAMES.get(name);
    if (mutableName != null) {
        const typeArguments = node.typeArguments;

        return (
            mutableName +
            (typeArguments ? context.sourceCode.getText(typeArguments) : '')
        );
    }
    if (params.length !== 1) {
        return undefined;
    }

    const [type] = params;
    const text = context.sourceCode.getText(type);
    if (name === 'ReadonlyArray') {
        return isSimple(type) ? `${text}[]` : `Array<${text}>`;
    }

    // `Readonly<…>`
    return needsParentheses(node, type) ? `(${text})` : text;
}

const READONLY_NAMES = new Set([
    'Readonly',
    'ReadonlyArray',
    'ReadonlyMap',
    'ReadonlySet'
]);

const noReadonlyTypes: Rule = {
    meta: {
        type: 'suggestion',
        fixable: 'code',
        hasSuggestions: true,
        docs: {
            description:
                'Allows `readonly` only on class fields and in the types of exported constants'
        },
        messages: {
            member: 'Write `readonly` on class fields and exported constants: on a member of a type, TypeScript ignores it when a value is assigned',
            mapped: 'Write `readonly` on class fields and exported constants: a mapped type adds it to members, where TypeScript ignores it, and to arrays, where it spreads',
            type: 'Write readonly types on exported constants: elsewhere, they spread to every function that the value is passed to',
            remove: 'Remove `readonly`',
            replace: 'Replace with `{{replacement}}`'
        }
    },
    create(context) {
        let exported = new Set<string>();

        function isAllowed(node: Node): boolean {
            return isInExportedConstantType(node, exported);
        }

        function reportMember(node: ModifiedNode): void {
            if (node.readonly !== true || isAllowed(node)) {
                return;
            }
            context.report({
                node,
                messageId: 'member',
                fix: removeModifier(context, node)
            });
        }

        // A readonly type in a heritage clause asks for its own members,
        // which the mutable type's don't replace, so there's no suggestion
        function reportHeritage(node: HeritageNode): void {
            const { expression } = node;
            if (
                expression.type === 'Identifier' &&
                READONLY_NAMES.has(expression.name)
            ) {
                reportType(node, null);
            }
        }

        // Removing a readonly type can fail the check of a readonly value
        // that's passed where it stood, so the rule only suggests it
        function reportType(node: Node, suggestion: Suggestion | null): void {
            context.report({
                node,
                messageId: 'type',
                suggest: suggestion ? [suggestion] : null
            });
        }

        return {
            Program(program): void {
                exported = exportedNames(program);
            },
            TSPropertySignature(node): void {
                // TypeScript requires `readonly` on a `unique symbol` member
                if (!isUniqueSymbol(node)) {
                    reportMember(node);
                }
            },
            TSIndexSignature(node): void {
                // A class's index signature is one of its fields
                if (node.parent.type !== 'ClassBody') {
                    reportMember(node);
                }
            },
            TSInterfaceHeritage: reportHeritage,
            TSClassImplements: reportHeritage,
            TSMappedType(node): void {
                // `-readonly` removes the modifier
                if (
                    node.readonly == null ||
                    node.readonly === '-' ||
                    isAllowed(node)
                ) {
                    return;
                }
                context.report({
                    node,
                    messageId: 'mapped',
                    suggest: [
                        {
                            messageId: 'remove',
                            fix: removeModifier(context, node)
                        }
                    ]
                });
            },
            TSTypeOperator(node): void {
                if (node.operator !== 'readonly' || isAllowed(node)) {
                    return;
                }
                const replacement = context.sourceCode.getText(
                    node.typeAnnotation
                );
                reportType(node, {
                    messageId: 'replace',
                    data: { replacement },
                    fix: fixer => fixer.replaceText(node, replacement)
                });
            },
            TSTypeReference(node): void {
                const { typeName } = node;
                if (
                    typeName.type !== 'Identifier' ||
                    !READONLY_NAMES.has(typeName.name) ||
                    isAllowed(node)
                ) {
                    return;
                }
                const replacement = mutableReference(
                    context,
                    node,
                    typeName.name
                );
                reportType(
                    node,
                    replacement == null
                        ? null
                        : {
                              messageId: 'replace',
                              data: { replacement },
                              fix: fixer => fixer.replaceText(node, replacement)
                          }
                );
            }
        };
    }
};

interface Plugin {
    meta: { name: string };
    rules: Record<string, Rule>;
}

const plugin: Plugin = {
    meta: { name: 'snovader' },
    rules: {
        'no-readonly-types': noReadonlyTypes,
        'sort-named-imports': sortNamedImports
    }
};

export default plugin;
