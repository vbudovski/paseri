import ts from '@typescript/typescript6';
import {
    assign,
    booleanType,
    castTo,
    expressionStatement,
    ifStatement,
    letStatement,
    numberType,
    numericLiteral,
    undefinedExpression,
    unknownType,
} from './builders.ts';
import { assignedName, declaredFlag, FLAGS_PER_NUMBER, type Flag, readFlag, setFlag } from './pack-flags.ts';
import { freshIdentifier, type State } from './state.ts';
import { forEachNode, visitEachChild } from './walk.ts';

const { factory } = ts;

const printer = ts.createPrinter({ removeComments: true });
const printerFile = ts.createSourceFile('share-locals.ts', '', ts.ScriptTarget.Latest);
const stringType = factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword);

const typeTexts = new WeakMap<ts.TypeNode, string>();

/** Cached, because the type of a recursive object lists all of its fields. */
function typeText(type: ts.TypeNode): string {
    let text = typeTexts.get(type);
    if (text === undefined) {
        text = printer.printNode(ts.EmitHint.Unspecified, type, printerFile);
        typeTexts.set(type, text);
    }
    return text;
}

function recursiveFunctions(statements: readonly ts.Statement[]): Set<ts.Statement> {
    const functions = new Map<string, ts.FunctionDeclaration>();
    for (const statement of statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
            functions.set(statement.name.text, statement);
        }
    }
    const references = new Map<string, Set<string>>();
    for (const [name, declaration] of functions) {
        const names = new Set<string>();
        for (const statement of declaration.body?.statements ?? []) {
            forEachNode(statement, (node) => {
                if (ts.isIdentifier(node) && functions.has(node.text)) {
                    names.add(node.text);
                }
            });
        }
        references.set(name, names);
    }
    const recursive = new Set<ts.Statement>();
    for (const [name, declaration] of functions) {
        const reached = new Set<string>();
        const pending = [...(references.get(name) ?? [])];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            if (!reached.has(next)) {
                reached.add(next);
                pending.push(...(references.get(next) ?? []));
            }
        }
        if (reached.has(name)) {
            recursive.add(declaration);
        }
    }
    return recursive;
}

function isUnknownRecord(node: ts.Expression): boolean {
    const cast = ts.isParenthesizedExpression(node) ? node.expression : node;
    return (
        ts.isAsExpression(cast) &&
        ts.isTypeReferenceNode(cast.type) &&
        cast.type.typeArguments?.[1]?.kind === ts.SyntaxKind.UnknownKeyword
    );
}

function localType(
    declaration: ts.VariableDeclaration,
    returnTypes: ReadonlyMap<string, ts.TypeNode>,
): ts.TypeNode | undefined {
    const { type, initializer } = declaration;
    if (type !== undefined || initializer === undefined) {
        return type;
    }
    if (initializer.kind === ts.SyntaxKind.FalseKeyword || initializer.kind === ts.SyntaxKind.TrueKeyword) {
        return booleanType;
    }
    if (ts.isNumericLiteral(initializer)) {
        return numberType;
    }
    if (ts.isBinaryExpression(initializer) && initializer.operatorToken.kind === ts.SyntaxKind.InKeyword) {
        return booleanType;
    }
    if (
        ts.isElementAccessExpression(initializer) &&
        (isUnknownRecord(initializer.expression) ||
            ts.isNumericLiteral(initializer.argumentExpression) ||
            ts.isIdentifier(initializer.argumentExpression))
    ) {
        return unknownType;
    }
    if (
        ts.isNewExpression(initializer) &&
        ts.isIdentifier(initializer.expression) &&
        initializer.expression.text === 'Set'
    ) {
        return factory.createTypeReferenceNode('Set', initializer.typeArguments ?? [unknownType]);
    }
    if (ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression)) {
        return returnTypes.get(initializer.expression.text);
    }
    return undefined;
}

/** The type of the entries of a collection, from its `Set<T>` or `Map<K, V>` annotation. Without one, it is unknown. */
function entryType(collection: ts.TypeNode | undefined): ts.TypeNode {
    const members = collection !== undefined && ts.isUnionTypeNode(collection) ? collection.types : [collection];
    for (const member of members) {
        if (member !== undefined && ts.isTypeReferenceNode(member) && member.typeArguments !== undefined) {
            const entry = member.typeArguments;
            return entry.length === 1 ? entry[0] : factory.createTupleTypeNode(entry);
        }
    }
    return unknownType;
}

/** Without the cast, TypeScript narrows the variable to `undefined`. */
function unassigned(type: ts.TypeNode): ts.Expression {
    return type.kind === ts.SyntaxKind.UnknownKeyword ? undefinedExpression : castTo(undefinedExpression, type);
}

type Replacement = ts.Identifier | Flag;

/** A replaced local. `hidden` is the replacement that the same name had before. */
interface Taken {
    readonly name: string;
    readonly shared: ts.Identifier | undefined;
    readonly hidden: Replacement | undefined;
}

/** For each local of a block, the index of the last statement of the block that refers to it. */
type LastReferences = Map<string, number>;

/** A single walk collects these, because blocks can be deeply nested. */
interface Usage {
    readonly annotations: ReadonlyMap<string, ts.TypeNode>;
    /** The names that get a value other than `true` after their declaration. */
    readonly resets: ReadonlySet<string>;
    /** By the statements of each block. Two blocks can have a local of the same name. */
    readonly lastReferences: ReadonlyMap<readonly ts.Statement[], LastReferences>;
}

function usageOf(declaration: ts.FunctionDeclaration): Usage {
    const annotations = new Map<string, ts.TypeNode>();
    const resets = new Set<string>();
    const lastReferences = new Map<readonly ts.Statement[], LastReferences>();
    /** The innermost block around the current node that declares each name, and the current statement of that block. */
    const declaredIn = new Map<string, { readonly last: LastReferences; index: number }>();

    // A loop with its own stack, because a long check can use all of the stack.
    const pending: (ts.Node | (() => void))[] = [declaration];
    const enterBlock = (statements: readonly ts.Statement[]): void => {
        const block = { last: new Map<string, number>(), index: 0 };
        lastReferences.set(statements, block.last);
        for (const statement of statements) {
            if (ts.isVariableStatement(statement)) {
                for (const { name } of statement.declarationList.declarations) {
                    if (ts.isIdentifier(name)) {
                        const outer = declaredIn.get(name.text);
                        declaredIn.set(name.text, block);
                        pending.push(() => {
                            if (outer === undefined) {
                                declaredIn.delete(name.text);
                            } else {
                                declaredIn.set(name.text, outer);
                            }
                        });
                    }
                }
            }
        }
        statements.forEach((statement, index) => {
            pending.push(statement, () => {
                block.index = index;
            });
        });
    };
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        if (typeof next === 'function') {
            next();
            continue;
        }
        const node = next;
        if (ts.isIdentifier(node)) {
            const block = declaredIn.get(node.text);
            if (block !== undefined) {
                block.last.set(node.text, Math.max(block.index, block.last.get(node.text) ?? 0));
            }
            continue;
        }
        if (
            (ts.isVariableDeclaration(node) || ts.isParameter(node)) &&
            ts.isIdentifier(node.name) &&
            node.type !== undefined
        ) {
            annotations.set(node.name.text, node.type);
        }
        const assigned = assignedName(node);
        if (assigned !== undefined && ts.isBinaryExpression(node) && node.right.kind !== ts.SyntaxKind.TrueKeyword) {
            resets.add(assigned);
        }
        if (ts.isBlock(node) || ts.isDefaultClause(node)) {
            enterBlock(node.statements);
        } else if (ts.isCaseClause(node)) {
            pending.push(node.expression);
            enterBlock(node.statements);
        } else {
            ts.forEachChild(node, (child) => {
                pending.push(child);
            });
        }
    }
    return { annotations, resets, lastReferences };
}

function shareLocalsInFunction(
    declaration: ts.FunctionDeclaration,
    returnTypes: ReadonlyMap<string, ts.TypeNode>,
    state: State,
): ts.FunctionDeclaration {
    const shared = new Map<string, ts.Identifier[]>();
    const sharedDeclarations: ts.Statement[] = [];
    const usage = usageOf(declaration);
    const replacements = new Map<string, Replacement>();
    const inUse = new Set<ts.Identifier>();
    let takenInBlock: Taken[] = [];
    const replace = (name: string, replacement: Replacement, shared?: ts.Identifier): void => {
        takenInBlock.push({ name, shared, hidden: replacements.get(name) });
        replacements.set(name, replacement);
    };
    const take = (type: ts.TypeNode, name: ts.Identifier): ts.Identifier => {
        const key = typeText(type);
        const identifiers = shared.get(key) ?? [];
        shared.set(key, identifiers);
        let identifier = identifiers.find((candidate) => !inUse.has(candidate));
        if (identifier === undefined) {
            identifier = freshIdentifier(state, 'shared');
            identifiers.push(identifier);
            sharedDeclarations.push(letStatement(identifier, type));
        }
        inUse.add(identifier);
        replace(name.text, identifier, identifier);
        return identifier;
    };
    const inBlockScope = <R>(run: () => R): R => {
        const outer = takenInBlock;
        takenInBlock = [];
        const value = run();
        for (const { name, shared: identifier, hidden } of takenInBlock.reverse()) {
            if (identifier !== undefined) {
                inUse.delete(identifier);
            }
            if (hidden === undefined) {
                replacements.delete(name);
            } else {
                replacements.set(name, hidden);
            }
        }
        takenInBlock = outer;
        return value;
    };

    if (declaration.body === undefined) {
        return declaration;
    }
    const functionBody = declaration.body;
    const result = ts.transform(functionBody, [
        (context) => {
            const visitStatements = (statements: readonly ts.Statement[], isFunctionBody: boolean): ts.Statement[] => {
                const output: ts.Statement[] = [];
                const lastReferences = usage.lastReferences.get(statements);
                const releases = new Map<number, ts.Identifier[]>();
                const releaseAfter = (index: number, identifier: ts.Identifier): void => {
                    releases.set(index, [...(releases.get(index) ?? []), identifier]);
                };
                const flagNames = statements.flatMap((statement) => {
                    const name = declaredFlag(statement)?.name;
                    return name === undefined || usage.resets.has(name) ? [] : [name];
                });
                const packed = new Map<string, Flag>();
                for (let start = 0; flagNames.length > 1 && start < flagNames.length; start += FLAGS_PER_NUMBER) {
                    const names = flagNames.slice(start, start + FLAGS_PER_NUMBER);
                    const local = freshIdentifier(state, 'flags');
                    const flags = isFunctionBody ? local : take(numberType, local);
                    output.push(
                        isFunctionBody
                            ? letStatement(flags, undefined, numericLiteral(0))
                            : assign(flags, numericLiteral(0)),
                    );
                    names.forEach((name, index) => {
                        const flag = { flags, bit: 1 << index };
                        packed.set(name, flag);
                        replace(name, flag);
                    });
                    if (!isFunctionBody) {
                        releaseAfter(Math.max(...names.map((name) => lastReferences?.get(name) ?? 0)), flags);
                    }
                }
                statements.forEach((statement, index) => {
                    for (const identifier of releases.get(index - 1) ?? []) {
                        inUse.delete(identifier);
                    }
                    const declared = declaredFlag(statement);
                    const flag = packed.get(declared?.name ?? '');
                    if (declared !== undefined && flag !== undefined) {
                        if (declared.initializer.kind !== ts.SyntaxKind.FalseKeyword) {
                            const condition = ts.visitNode(declared.initializer, visit, ts.isExpression);
                            output.push(ifStatement(condition, [expressionStatement(setFlag(flag))]));
                        }
                        return;
                    }
                    if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) {
                        output.push(ts.visitNode(statement, visit, ts.isStatement));
                        return;
                    }
                    const local = statement.declarationList.declarations[0];
                    const type = localType(local, returnTypes);
                    const lastReference = ts.isIdentifier(local.name)
                        ? lastReferences?.get(local.name.text)
                        : undefined;
                    // A local that the function uses until it ends has nothing to share its variable with.
                    if (
                        !ts.isIdentifier(local.name) ||
                        type === undefined ||
                        (isFunctionBody &&
                            type.kind !== ts.SyntaxKind.UnknownKeyword &&
                            lastReference === statements.length - 1)
                    ) {
                        output.push(ts.visitEachChild(statement, visit, context));
                        return;
                    }
                    const value =
                        local.initializer === undefined
                            ? unassigned(type)
                            : ts.visitNode(local.initializer, visit, ts.isExpression);
                    const identifier = take(type, local.name);
                    releaseAfter(lastReference ?? index, identifier);
                    output.push(assign(identifier, value));
                });
                return output;
            };
            const visit = (node: ts.Node): ts.Node => {
                if (ts.isIdentifier(node)) {
                    const replacement = replacements.get(node.text);
                    return replacement !== undefined && 'bit' in replacement
                        ? readFlag(replacement)
                        : (replacement ?? node);
                }
                const assigned = replacements.get(assignedName(node) ?? '');
                if (assigned !== undefined && 'bit' in assigned) {
                    return setFlag(assigned);
                }
                if (ts.isTypeNode(node)) {
                    return node;
                }
                if (ts.isForInStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
                    const { name } = node.initializer.declarations[0];
                    if (ts.isIdentifier(name)) {
                        return inBlockScope(() =>
                            factory.updateForInStatement(
                                node,
                                take(stringType, name),
                                ts.visitNode(node.expression, visit, ts.isExpression),
                                ts.visitNode(node.statement, visit, ts.isStatement),
                            ),
                        );
                    }
                }
                if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
                    const { name } = node.initializer.declarations[0];
                    const collection = ts.isIdentifier(node.expression)
                        ? usage.annotations.get(node.expression.text)
                        : undefined;
                    return inBlockScope(() => {
                        const expression = ts.visitNode(node.expression, visit, ts.isExpression);
                        const target = ts.isIdentifier(name)
                            ? take(entryType(collection), name)
                            : factory.createArrayLiteralExpression(
                                  name.elements.map((element) =>
                                      ts.isBindingElement(element) && ts.isIdentifier(element.name)
                                          ? take(unknownType, element.name)
                                          : factory.createOmittedExpression(),
                                  ),
                              );
                        return factory.updateForOfStatement(
                            node,
                            node.awaitModifier,
                            target,
                            expression,
                            ts.visitNode(node.statement, visit, ts.isStatement),
                        );
                    });
                }
                if (ts.isForStatement(node) && node.initializer !== undefined) {
                    const list = node.initializer;
                    const local = ts.isVariableDeclarationList(list) ? list.declarations[0] : undefined;
                    const type = local === undefined ? undefined : localType(local, returnTypes);
                    if (
                        local?.initializer !== undefined &&
                        ts.isVariableDeclarationList(list) &&
                        list.declarations.length === 1 &&
                        ts.isIdentifier(local.name) &&
                        type !== undefined
                    ) {
                        const { name, initializer } = local;
                        return inBlockScope(() =>
                            factory.updateForStatement(
                                node,
                                factory.createAssignment(
                                    take(type, name),
                                    ts.visitNode(initializer, visit, ts.isExpression),
                                ),
                                ts.visitNode(node.condition, visit, ts.isExpression),
                                ts.visitNode(node.incrementor, visit, ts.isExpression),
                                ts.visitNode(node.statement, visit, ts.isStatement),
                            ),
                        );
                    }
                }
                if (ts.isBlock(node)) {
                    return inBlockScope(() =>
                        factory.updateBlock(node, visitStatements(node.statements, node === functionBody)),
                    );
                }
                if (ts.isCaseClause(node)) {
                    return inBlockScope(() =>
                        factory.updateCaseClause(
                            node,
                            ts.visitNode(node.expression, visit, ts.isExpression),
                            visitStatements(node.statements, false),
                        ),
                    );
                }
                if (ts.isDefaultClause(node)) {
                    return inBlockScope(() =>
                        factory.updateDefaultClause(node, visitStatements(node.statements, false)),
                    );
                }
                return visitEachChild(node, visit, context);
            };
            return (node) => ts.visitNode(node, visit, ts.isBlock);
        },
    ]);
    return factory.updateFunctionDeclaration(
        declaration,
        declaration.modifiers,
        declaration.asteriskToken,
        declaration.name,
        declaration.typeParameters,
        declaration.parameters,
        declaration.type,
        factory.createBlock([...sharedDeclarations, ...result.transformed[0].statements], true),
    );
}

/**
 * In each function that can call itself, lets locals that are never in use at the same time share one variable.
 * V8 reserves stack space for every local at each level of recursion, even in a block that does not run.
 */
function shareLocals(statements: readonly ts.Statement[], state: State): ReadonlyMap<ts.Statement, ts.Statement> {
    const returnTypes = new Map<string, ts.TypeNode>();
    for (const statement of statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.type !== undefined) {
            returnTypes.set(statement.name.text, statement.type);
        }
    }
    const replacements = new Map<ts.Statement, ts.Statement>();
    for (const statement of recursiveFunctions(statements)) {
        if (ts.isFunctionDeclaration(statement)) {
            replacements.set(statement, shareLocalsInFunction(statement, returnTypes, state));
        }
    }
    return replacements;
}

export { shareLocals };
