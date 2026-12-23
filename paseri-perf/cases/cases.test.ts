import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import '@paseri/paseri/introspect';
import { toSource } from '@paseri/compiler';
import type { IR } from '@paseri/paseri/introspect';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import * as typescript from '@typescript/typescript6';
import { expandDefinitions } from '../src/cases.ts';
import { CONTROL_CASE_ID } from '../src/schedule.ts';
import type { GroupName, SchemaDefinition } from './_definition.ts';
import { ALL_GROUPS, findDefinition, moduleName } from './_definition.ts';
import { definitions } from './index.ts';

const EARLY_REJECTION_GROUPS: readonly GroupName[] = ['object', 'array', 'refine-chain', 'set'];
const CASE_NAME = /^[a-z]+(-[a-z]+)*$/;
const VALIDATOR_KINDS: ReadonlySet<IR['kind']> = new Set(['string', 'number', 'bigint']);
const CASE_FILE_IMPORTS: ReadonlySet<string> = new Set(['@paseri/paseri', './_definition.ts']);
const casesFolder = fileURLToPath(new URL('./', import.meta.url));

type Edge = 'first' | 'last';

function caseFiles(): string[] {
    return readdirSync(casesFolder)
        .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
        .filter((name) => name !== 'index.ts' && name !== '_definition.ts')
        .sort();
}

function holdsLooseObject(node: IR, named: Readonly<Record<string, IR>>, visited: Set<string>): boolean {
    const holds = (child: IR): boolean => holdsLooseObject(child, named, visited);
    switch (node.kind) {
        case 'object':
            return node.mode === 'strip' || node.mode === 'passthrough' || Object.values(node.fields).some(holds);
        case 'array':
        case 'set':
        case 'record':
            return holds(node.element);
        case 'tuple':
            return node.elements.some(holds);
        case 'map':
            return holds(node.key) || holds(node.value);
        case 'union':
            return node.members.some(holds);
        case 'optional':
        case 'nullable':
        case 'default':
        case 'refine':
            return holds(node.inner);
        case 'chain':
            return holds(node.from);
        case 'ref': {
            const target = named[node.name];
            if (visited.has(node.name) || target === undefined) {
                return false;
            }
            visited.add(node.name);
            return holds(target);
        }
        default:
            return false;
    }
}

// Objects built key by key get a different hidden class from a literal, and delete or a long loop turns them into
// dictionaries, so a case would time a shape no caller passes. Read from the syntax tree, so text in a string or comment
// doesn't count.
const KEY_BY_KEY_CALLS = new Map<string, readonly string[] | 'any'>([
    ['Object', ['assign', 'defineProperties', 'defineProperty', 'fromEntries']],
    ['Reflect', 'any'],
]);

function keyByKeyCall(node: typescript.Node): string | undefined {
    if (!typescript.isPropertyAccessExpression(node) || !typescript.isIdentifier(node.expression)) {
        return undefined;
    }
    const names = KEY_BY_KEY_CALLS.get(node.expression.text);
    const call = `${node.expression.text}.${node.name.text}`;
    return names === 'any' || names?.includes(node.name.text) === true ? call : undefined;
}

function isField(node: typescript.Node): boolean {
    return typescript.isPropertyAccessExpression(node) || typescript.isElementAccessExpression(node);
}

// The TypeScript API has no public helper for this. A wrapped field, as in `(a.b as number) = 1`, is still written to.
function unwrapped(node: typescript.Expression): typescript.Expression {
    if (
        typescript.isParenthesizedExpression(node) ||
        typescript.isAsExpression(node) ||
        typescript.isSatisfiesExpression(node) ||
        typescript.isNonNullExpression(node) ||
        typescript.isTypeAssertionExpression(node)
    ) {
        return unwrapped(node.expression);
    }
    return node;
}

function isFieldAssignment(node: typescript.Node): node is typescript.BinaryExpression {
    return (
        typescript.isBinaryExpression(node) &&
        node.operatorToken.kind >= typescript.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= typescript.SyntaxKind.LastAssignment &&
        isField(unwrapped(node.left))
    );
}

function fieldUpdate(node: typescript.Node, file: typescript.SourceFile): string | undefined {
    if (
        (typescript.isPrefixUnaryExpression(node) || typescript.isPostfixUnaryExpression(node)) &&
        (node.operator === typescript.SyntaxKind.PlusPlusToken ||
            node.operator === typescript.SyntaxKind.MinusMinusToken) &&
        isField(unwrapped(node.operand))
    ) {
        const update = node.operator === typescript.SyntaxKind.PlusPlusToken ? 'increment' : 'decrement';
        return `${update} of ${node.operand.getText(file)}`;
    }
    return undefined;
}

function destructuredFields(wrapped: typescript.Expression): typescript.Expression[] {
    const target = unwrapped(wrapped);
    if (isField(target)) {
        return [target];
    }
    if (typescript.isBinaryExpression(target) && target.operatorToken.kind === typescript.SyntaxKind.EqualsToken) {
        return destructuredFields(target.left);
    }
    if (typescript.isSpreadElement(target)) {
        return destructuredFields(target.expression);
    }
    if (typescript.isArrayLiteralExpression(target)) {
        return target.elements.flatMap(destructuredFields);
    }
    if (typescript.isObjectLiteralExpression(target)) {
        return target.properties.flatMap((property) => {
            if (typescript.isPropertyAssignment(property)) {
                return destructuredFields(property.initializer);
            }
            return typescript.isSpreadAssignment(property) ? destructuredFields(property.expression) : [];
        });
    }
    return [];
}

function isDestructuringAssignment(node: typescript.Node): node is typescript.BinaryExpression {
    return (
        typescript.isBinaryExpression(node) &&
        node.operatorToken.kind === typescript.SyntaxKind.EqualsToken &&
        (typescript.isObjectLiteralExpression(node.left) || typescript.isArrayLiteralExpression(node.left))
    );
}

function builtShapes(name: string, source: string): string[] {
    const file = typescript.createSourceFile(name, source, typescript.ScriptTarget.Latest, true);
    const found: string[] = [];
    // A default inside a pattern is also an assignment; the pattern has named its field already.
    const destructured = new Set<typescript.Node>();
    function report(node: typescript.Node, what: string): void {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        found.push(`${name}:${line + 1}: ${what}`);
    }
    function visit(node: typescript.Node): void {
        const kind = typescript.SyntaxKind[node.kind];
        const call = keyByKeyCall(node);
        const update = fieldUpdate(node, file);
        if (
            typescript.isForStatement(node) ||
            typescript.isForInStatement(node) ||
            typescript.isForOfStatement(node) ||
            typescript.isWhileStatement(node) ||
            typescript.isDoStatement(node) ||
            typescript.isSpreadElement(node) ||
            typescript.isSpreadAssignment(node) ||
            typescript.isDeleteExpression(node)
        ) {
            report(node, kind);
        } else if (isFieldAssignment(node)) {
            if (!destructured.has(unwrapped(node.left))) {
                report(node, `assignment to ${node.left.getText(file)}`);
            }
        } else if (isDestructuringAssignment(node)) {
            for (const field of destructuredFields(node.left)) {
                if (!destructured.has(field)) {
                    destructured.add(field);
                    report(field, `destructuring into ${field.getText(file)}`);
                }
            }
        } else if (update !== undefined) {
            report(node, update);
        } else if (call !== undefined) {
            report(node, call);
        }
        typescript.forEachChild(node, visit);
    }
    visit(file);
    return found;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function isStructured(value: unknown): boolean {
    return Array.isArray(value) || value instanceof Set || value instanceof Map || isPlainObject(value);
}

function edgeIndex(size: number, edge: Edge): number {
    return edge === 'first' ? 0 : size - 1;
}

// Follows an issue path down the input; each segment must name the first or last key or member at its level. A union
// reports its own issue with the path so far, so a path that ends early still counts.
function staysOnEdge(value: unknown, path: readonly PropertyKey[], edge: Edge): boolean {
    if (path.length === 0) {
        return true;
    }
    const [segment, ...rest] = path;
    if (value instanceof Map) {
        const entries = [...value.entries()];
        if (entries.length === 0 || segment !== edgeIndex(entries.length, edge)) {
            return false;
        }
        const [part, ...deeper] = rest;
        if (part === undefined) {
            return true;
        }
        if (part !== 0 && part !== 1) {
            return false;
        }
        return staysOnEdge(entries[edgeIndex(entries.length, edge)][part], deeper, edge);
    }
    const children: (readonly [string | number, unknown])[] | undefined = Array.isArray(value)
        ? value.map((member, index) => [index, member] as const)
        : value instanceof Set
          ? [...value].map((member, index) => [index, member] as const)
          : isPlainObject(value)
            ? Object.keys(value).map((key) => [key, value[key]] as const)
            : undefined;
    if (children === undefined || children.length === 0) {
        return false;
    }
    const [edgeSegment, child] = children[edgeIndex(children.length, edge)];
    return segment === edgeSegment && staysOnEdge(child, rest, edge);
}

function issuePaths(definition: SchemaDefinition, input: unknown): (readonly PropertyKey[])[] {
    const result = definition.schema().safeParse(input);
    if (result.ok) {
        throw new Error('expected the input to be rejected');
    }
    return result.messages().map((message) => message.path);
}

function fittingMatrix(definition: SchemaDefinition): SchemaDefinition['matrix'] {
    const { entry, named } = definition.schema().toIR();
    if (VALIDATOR_KINDS.has(entry.kind)) {
        return 'validator';
    }
    if (holdsLooseObject(entry, named, new Set())) {
        return 'extra-keys';
    }
    return 'standard';
}

function definedGroups(): Set<GroupName> {
    return new Set(definitions.map((definition) => definition.group));
}

describe('definitions', () => {
    for (const definition of definitions) {
        describe(`${definition.group}/${definition.name}`, () => {
            it('accepts the valid input', () => {
                expect(definition.schema().safeParse(definition.inputs.valid).ok).toBe(true);
            });
            it('rejects the invalid input', () => {
                expect(definition.schema().safeParse(definition.inputs.invalid).ok).toBe(false);
            });
            if (definition.matrix === 'extra-keys') {
                const { extraKeys } = definition.inputs;
                it('accepts the input with extra keys', () => {
                    expect(definition.schema().safeParse(extraKeys).ok).toBe(true);
                });
            }
            if (definition.inputs.invalidEarly !== undefined) {
                const { invalidEarly } = definition.inputs;
                it('rejects the early-rejection input with is', () => {
                    expect(definition.schema().is(invalidEarly)).toBe(false);
                });
                if (isStructured(invalidEarly)) {
                    it('fails the early-rejection input at its first field or member', () => {
                        const paths = issuePaths(definition, invalidEarly);
                        const onFirstEdge = paths.some((path) => staysOnEdge(invalidEarly, path, 'first'));
                        expect(onFirstEdge, `issue paths ${JSON.stringify(paths)}`).toBe(true);
                    });
                }
            }
            if (isStructured(definition.inputs.invalid)) {
                const { invalid } = definition.inputs;
                it('fails the invalid input only at its last field or member', () => {
                    const offEdge = issuePaths(definition, invalid).filter(
                        (path) => !staysOnEdge(invalid, path, 'last'),
                    );
                    expect(offEdge).toEqual([]);
                });
            }
            it('compiles', () => {
                expect(() => toSource(definition.schema().toIR(), { name: moduleName(definition) })).not.toThrow();
            });
        });
    }

    it('names each definition with lowercase words joined by hyphens', () => {
        expect(definitions.map((definition) => definition.name).filter((name) => !CASE_NAME.test(name))).toEqual([]);
    });
    it('uses validator for string, number and bigint schemas and extra-keys for any holding a strip or passthrough object', () => {
        const misfits = definitions
            .filter((definition) => definition.matrix !== fittingMatrix(definition))
            .map(
                (definition) =>
                    `${definition.group}/${definition.name} (${definition.matrix}, fits ${fittingMatrix(definition)})`,
            );
        expect(misfits).toEqual([]);
    });
    it('imports only Paseri and the definition types in each case file', () => {
        const strayImports = caseFiles().flatMap((name) =>
            typescript
                .preProcessFile(readFileSync(`${casesFolder}${name}`, 'utf8'), true, true)
                .importedFiles.map(({ fileName }) => fileName)
                .filter((specifier) => !CASE_FILE_IMPORTS.has(specifier))
                .map((specifier) => `${name}: ${specifier}`),
        );
        expect(strayImports).toEqual([]);
    });
    it('builds no object key by key in any case file', () => {
        expect(caseFiles().flatMap((name) => builtShapes(name, readFileSync(`${casesFolder}${name}`, 'utf8')))).toEqual(
            [],
        );
    });
    it('has at least one definition in every group', () => {
        const groups = definedGroups();
        expect(ALL_GROUPS.filter((group) => !groups.has(group))).toEqual([]);
    });
    it('gives early-rejection input to one or two definitions in the object, array, refine-chain and set groups only', () => {
        const wrongCount = ALL_GROUPS.map((group) => ({
            group,
            count: definitions.filter(
                (definition) => definition.group === group && definition.inputs.invalidEarly !== undefined,
            ).length,
        })).filter(({ group, count }) =>
            EARLY_REJECTION_GROUPS.includes(group) ? count < 1 || count > 2 : count !== 0,
        );
        expect(wrongCount).toEqual([]);
    });
    it('gives every group with definitions two or three representative cases', () => {
        const cases = expandDefinitions(definitions);
        const outOfRange = [...definedGroups()]
            .map((group) => ({
                group,
                count: cases.filter((perfCase) => perfCase.group === group && perfCase.representative).length,
            }))
            .filter(({ count }) => count < 2 || count > 3);
        expect(outOfRange).toEqual([]);
    });
    it('gives every group with definitions one or two is and ~standard definitions, the map group up to four and the set group up to five', () => {
        // `is` takes a different path for plain elements, elements with a callback, and elements that a default changes.
        // For plain elements and for a default, the path also depends on whether there is a refine.
        const most: Partial<Record<GroupName, number>> = { set: 5, map: 4 };
        const wrongCount = [...definedGroups()]
            .map((group) => ({
                group,
                count: definitions.filter(
                    (definition) => definition.group === group && definition.includeIsAndStandard === true,
                ).length,
            }))
            .filter(({ group, count }) => count < 1 || count > (most[group] ?? 2));
        expect(wrongCount).toEqual([]);
    });
    it('contains the control case', () => {
        expect(expandDefinitions(definitions).map((perfCase) => perfCase.id)).toContain(CONTROL_CASE_ID);
    });
    it('gives the union group one union whose members are all literals', () => {
        const literalUnions = definitions.filter((definition) => {
            if (definition.group !== 'union') {
                return false;
            }
            const { entry } = definition.schema().toIR();

            return entry.kind === 'union' && entry.members.every((member) => member.kind === 'literal');
        });
        expect(literalUnions.map((definition) => definition.name)).toEqual(['literal-set']);
    });
    it('keeps the derived object strict, so a key that pick dropped fails', () => {
        const definition = findDefinition(definitions, 'object', 'strict-derived');
        const withDroppedKey = {
            string1: 'hello',
            string2: 'world',
            number1: 1,
            number2: 2,
            boolean1: true,
            string3: 'lorem',
            number3: 3,
            boolean2: true,
        };
        expect(definition.schema().safeParse(withDroppedKey).ok).toBe(false);
    });
});

describe('builtShapes', () => {
    const flagged: readonly (readonly [string, string, readonly string[]])[] = [
        ['a for loop', 'for (let index = 0; index < 2; index++) {}', ['ForStatement']],
        ['a for...in loop', 'for (const key in source) {}', ['ForInStatement']],
        ['a for...of loop', 'for (const item of list) {}', ['ForOfStatement']],
        ['a while loop', 'while (ready) {}', ['WhileStatement']],
        ['a do loop', 'do {} while (ready);', ['DoStatement']],
        ['an array spread', 'const copy = [...list];', ['SpreadElement']],
        ['an object spread', 'const copy = { ...source };', ['SpreadAssignment']],
        ['Object.fromEntries', 'const built = Object.fromEntries(pairs);', ['Object.fromEntries']],
        ['Object.assign', 'Object.assign(target, source);', ['Object.assign']],
        ['Object.defineProperty', "Object.defineProperty(target, 'id', { value: 1 });", ['Object.defineProperty']],
        ['Object.defineProperties', 'Object.defineProperties(target, {});', ['Object.defineProperties']],
        ['a Reflect call', "Reflect.set(target, 'id', 1);", ['Reflect.set']],
        ['a property assignment', 'target.id = 1;', ['assignment to target.id']],
        ['an element assignment', "target['id'] = 1;", ["assignment to target['id']"]],
        ['a compound assignment', 'target.id ??= 1;', ['assignment to target.id']],
        ['delete', 'delete target.id;', ['DeleteExpression']],
        ['a prefix increment of a field', '++target.count;', ['increment of target.count']],
        ['a postfix increment of a field', 'target.count++;', ['increment of target.count']],
        ['a prefix decrement of a field', '--target.count;', ['decrement of target.count']],
        ['a postfix decrement of a field', 'target.count--;', ['decrement of target.count']],
        [
            'destructuring into fields with an object pattern',
            "({ id: target.id, name: target['name'] } = source);",
            ['destructuring into target.id', "destructuring into target['name']"],
        ],
        [
            'destructuring into fields with an array pattern',
            '[target.id, target.name] = list;',
            ['destructuring into target.id', 'destructuring into target.name'],
        ],
        [
            'a field in a nested pattern with a default, once',
            '[[target.id] = [0]] = list;',
            ['destructuring into target.id'],
        ],
        ['a parenthesised field assignment', '(target.id) = 1;', ['assignment to (target.id)']],
        ['a parenthesised field increment', '(target.count)++;', ['increment of (target.count)']],
        ['a non-null field assignment', 'target.id! = 1;', ['assignment to target.id!']],
        ['a non-null field increment', 'target.count!++;', ['increment of target.count!']],
        ['an assignment to a field with as', '(target.id as number) = 1;', ['assignment to (target.id as number)']],
        [
            'an assignment to a field with satisfies',
            '(target.id satisfies number) = 1;',
            ['assignment to (target.id satisfies number)'],
        ],
        // Only the parenthesised form parses as an assignment. No case file can hold it: deno check rejects it (TS1294).
        [
            'an assignment to a field with a type assertion',
            '(<number>target.y) = 1;',
            ['assignment to (<number>target.y)'],
        ],
        [
            'an increment of a field in nested wrappers, once',
            '((target.y as number))!++;',
            ['increment of ((target.y as number))!'],
        ],
        [
            'a parenthesised field with a default in a pattern, once',
            '[(target.id) = 1] = list;',
            ['destructuring into target.id'],
        ],
        ['a field with as in a pattern', '[(target.id as number)] = list;', ['destructuring into target.id']],
        ['a non-null field in a pattern', '[target.id!] = list;', ['destructuring into target.id']],
    ];
    for (const [form, source, findings] of flagged) {
        it(`flags ${form}`, () => {
            expect(builtShapes('snippet.ts', source)).toEqual(findings.map((finding) => `snippet.ts:1: ${finding}`));
        });
    }

    const unflagged: readonly (readonly [string, string])[] = [
        ['an assignment to a variable', 'let total = 0; total = 1;'],
        ['an object literal with properties', "const user = { id: 1, name: 'Ada' };"],
        [
            'a local named constructor with a field read',
            "const constructor = { name: 'local' }; void constructor.name;",
        ],
        ['an array literal', 'const list = [1, 2, 3];'],
        ['JSON.parse', 'const input = JSON.parse(\'{"id":1}\');'],
    ];
    for (const [form, source] of unflagged) {
        it(`does not flag ${form}`, () => {
            expect(builtShapes('snippet.ts', source)).toEqual([]);
        });
    }
});
