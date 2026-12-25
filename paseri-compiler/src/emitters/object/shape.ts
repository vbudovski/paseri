import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    binary,
    block,
    booleanType,
    call,
    castTo,
    conditional,
    constStatement,
    elementAccess,
    equals,
    falseLiteral,
    forIn,
    forOf,
    functionType,
    identifier,
    ifStatement,
    incrementDepth,
    instanceOf,
    isZeroDepth,
    letStatement,
    literalExpression,
    not,
    notEquals,
    numericLiteral,
    property,
    recordCast,
    returnStatement,
    stringLiteral,
    toBoolean,
    trueLiteral,
    typeofExpression,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from '../../builders.ts';
import { checksElementsInPass } from '../../callback-pass.ts';
import { modifies } from '../../can-modify.ts';
import { emitType } from '../../emit-type.ts';
import { containsCallback } from '../../reject-support.ts';
import { ResolutionError } from '../../resolver.ts';
import { acceptsEverything } from '../../simplify-unions.ts';
import { freshIdentifier, hoistEnum, hoistRegex, type RefShapeHelper, type State } from '../../state.ts';
import { getOrCreateCallback } from '../refine/index.ts';
import { regexTestExpression } from '../string.ts';
import {
    type FieldIR,
    isFieldOptional,
    isReconstructableStripObject,
    knownKeyCondition,
    needsStripReconstruct,
    PROTOTYPE_NAMES,
    refinesAbsentOptional,
    type StrictLevel,
} from './common.ts';

const { factory } = ts;

const helperKeyPrinter = ts.createPrinter();
const helperKeySourceFile = ts.createSourceFile('_helper.ts', '', ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);

/**
 * Collects, in source order, the identifier names a function declaration *binds* — its own name, its parameters,
 * every variable it declares, and every statement label (fresh `_labelCheck<N>` labels would otherwise keep
 * structurally-identical bodies from sharing a key). Free references (hoisted helper names, regexes, builtins)
 * are deliberately excluded so they survive normalisation intact.
 */
function collectBoundNames(node: ts.Node, names: string[]): void {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined && !names.includes(node.name.text)) {
        names.push(node.name.text);
    }
    if (
        (ts.isParameter(node) || ts.isVariableDeclaration(node)) &&
        ts.isIdentifier(node.name) &&
        !names.includes(node.name.text)
    ) {
        names.push(node.name.text);
    }
    if (ts.isLabeledStatement(node) && !names.includes(node.label.text)) {
        names.push(node.label.text);
    }
    ts.forEachChild(node, (child) => collectBoundNames(child, names));
}

/**
 * Normalizes a shape helper to a dedup key: its bound locals (name / params / declared vars) renamed to positional
 * `__bound<N>__` sentinels in declaration order, with free references left untouched. Two helpers sharing a key are
 * byte-identical up to local renaming AND reference the same free identifiers (e.g. the same hoisted inner helper), so
 * collapsing them to one declaration is sound — distinct free references (different inner helpers / regexes) keep the
 * keys apart. The sentinel can't collide with a generated identifier (those are `_<word><digits>`, never `__bound`).
 */
function normalizeShapeHelper(helperFunction: ts.FunctionDeclaration): string {
    const boundNames: string[] = [];
    collectBoundNames(helperFunction, boundNames);
    const placeholders = new Map(boundNames.map((name, index) => [name, `__bound${index}__`]));
    const renamed = ts.transform(helperFunction, [boundNameRenamer(placeholders)]);
    const text = helperKeyPrinter.printNode(ts.EmitHint.Unspecified, renamed.transformed[0], helperKeySourceFile);
    renamed.dispose();
    return text;
}

/**
 * Renames bound identifiers on the syntax tree, so a string literal or property name that happens to read like a local
 * (a field named `_k7`) keeps its text and still tells two helpers apart.
 */
function boundNameRenamer(placeholders: ReadonlyMap<string, string>): ts.TransformerFactory<ts.FunctionDeclaration> {
    return (context) => {
        const visit = (node: ts.Node): ts.Node => {
            if (ts.isIdentifier(node)) {
                const placeholder = placeholders.get(node.text);
                return placeholder === undefined ? node : factory.createIdentifier(placeholder);
            }
            if (ts.isPropertyAccessExpression(node)) {
                return factory.updatePropertyAccessExpression(
                    node,
                    ts.visitNode(node.expression, visit, ts.isExpression),
                    node.name,
                );
            }
            if (ts.isPropertyAssignment(node)) {
                return factory.updatePropertyAssignment(
                    node,
                    node.name,
                    ts.visitNode(node.initializer, visit, ts.isExpression),
                );
            }
            if (ts.isShorthandPropertyAssignment(node)) {
                return node;
            }
            return ts.visitEachChild(node, visit, context);
        };
        return (root) => ts.visitNode(root, visit, ts.isFunctionDeclaration);
    };
}

const verdictType = factory.createUnionTypeNode([
    factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
    factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
]);

const numberType = factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);

type HelperParameter = { readonly name: ts.Identifier; readonly type: ts.TypeNode };

/**
 * Hoists a module-scope `function <namePrefix>N(...parameters)` with the given body. Returns the helper's
 * name. Used by container shape-checks (array/record/set/map) to outline a tight per-element check that V8 can
 * inline at the call site, and by the strict-extras check. Deduplicated by normalized body, so
 * structurally-identical helpers share one declaration. While a ref-shape transaction is open the declaration is
 * buffered on it instead of hoisted directly (see `State.refShapeSession`).
 */
function emitShapeHelper(
    state: State,
    namePrefix: string,
    parameters: readonly HelperParameter[],
    bodyStatements: readonly ts.Statement[],
    returnType: ts.TypeNode = factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
): ts.Identifier {
    const helperName = freshIdentifier(state, namePrefix);
    const helperFunction = factory.createFunctionDeclaration(
        undefined,
        undefined,
        helperName,
        undefined,
        parameters.map((parameter) =>
            factory.createParameterDeclaration(undefined, undefined, parameter.name, undefined, parameter.type),
        ),
        returnType,
        block(bodyStatements),
    );
    const key = normalizeShapeHelper(helperFunction);
    const existing = state.shapeHelperCache.get(key);
    if (existing !== undefined) {
        return existing;
    }
    if (state.refShapeSession !== undefined) {
        state.refShapeSession.bufferedDeclarations.push(helperFunction);
        state.refShapeSession.shapeHelperKeys.push(key);
    } else {
        state.hoistedDeclarations.push(helperFunction);
    }
    state.shapeHelperCache.set(key, helperName);
    return helperName;
}

/** Statements that run `onExtras` when `objectExpression` has an enumerable key outside `fieldNames`. */
function extrasCheckStatements(
    fieldNames: readonly string[],
    objectExpression: ts.Expression,
    onExtras: ts.Statement,
    state: State,
): ts.Statement[] {
    const keyIdentifier = freshIdentifier(state, 'k');
    const isUnknown = not(knownKeyCondition(keyIdentifier, fieldNames));
    return [forIn(keyIdentifier, objectExpression, [ifStatement(isUnknown, [onExtras])])];
}

/**
 * Hoists `function _extrasOkN(obj): boolean | undefined` returning whether `obj` has no enumerable key outside the
 * level's fields, by the same check `buildSuccessWithExtrasCheck` emits in statement form. Used where a strict/strip
 * level can't propagate to the entry's statement-form pass (container elements, union members, recursive ref targets):
 * a `false` routes the value to the slow path, which re-validates and reports the unrecognised keys exactly. If
 * `tellsApart` is set, an unknown key gives `undefined`, not `false`, so that a union does not try its next member.
 */
function emitExtrasHelper(state: State, level: Omit<StrictLevel, 'mode'>, tellsApart = false): ts.Identifier {
    const objectParameter = freshIdentifier(state, 'obj');
    const statements: ts.Statement[] = [
        ...extrasCheckStatements(
            level.fieldNames,
            objectParameter,
            returnStatement(tellsApart ? undefinedExpression : falseLiteral),
            state,
        ),
        returnStatement(trueLiteral),
    ];
    const parameterType = factory.createTypeReferenceNode('Record', [
        factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
        unknownType,
    ]);
    return emitShapeHelper(
        state,
        'extrasOk',
        [{ name: objectParameter, type: parameterType }],
        statements,
        tellsApart ? verdictType : undefined,
    );
}

/** Records that the shape check being built can fail a value the validator accepts (see `State.shapeInexactMarks`). */
function markShapeInexact(state: State): void {
    state.shapeInexactMarks += 1;
}

/**
 * `value.constructor === Name`. A container the strip entry rebuilds comes back as a plain one, so a subclass takes the
 * slow path, which keeps it the way the runtime does. Reads `constructor` rather than calling `Object.getPrototypeOf`
 * for the reason `isPlainObject` does: the reflective call isn't inlined here and costs a quarter of a tuple parse. Not
 * counted as inexact: only a subclass fails it, and `is` entries, which read the count, never emit it.
 */
function hasPlainConstructor(valueExpression: ts.Expression, constructorName: 'Array' | 'Map' | 'Set'): ts.Expression {
    return equals(property(valueExpression, 'constructor'), identifier(constructorName));
}

/** `hasPlainConstructor`. If the shape tells extras apart, a subclass gets the same verdict as extras. */
function plainConstructorCondition(
    valueExpression: ts.Expression,
    constructorName: 'Array' | 'Map' | 'Set',
    state: State,
): ts.Expression {
    const condition = hasPlainConstructor(valueExpression, constructorName);
    if (!state.tellsExtrasApart) {
        return condition;
    }
    return factory.createParenthesizedExpression(binary(condition, ts.SyntaxKind.BarBarToken, undefinedExpression));
}

/** Statements for a loop that return the verdict of an element that does not match. */
function returnUnlessMatch(shape: ts.Expression, state: State): ts.Statement[] {
    if (!state.tellsExtrasApart) {
        return [ifStatement(not(shape), [returnStatement(falseLiteral)])];
    }
    const verdict = freshIdentifier(state, 'verdict');
    return [
        constStatement(verdict, typeUnion([booleanType, undefinedType]), shape),
        ifStatement(not(verdict), [returnStatement(verdict)]),
    ];
}

/**
 * Adds a level for the caller's extras pass. A strip level fails on extras the slow path drops, so it makes the check
 * inexact. A strict level fails only on a key the validator rejects too.
 */
function pushStrictLevel(
    strictLevels: StrictLevel[],
    mode: 'strict' | 'strip',
    level: Omit<StrictLevel, 'mode'>,
    state: State,
): void {
    if (mode === 'strip') {
        markShapeInexact(state);
    }
    strictLevels.push({ ...level, mode });
}

/**
 * Whether a cached ref-shape helper and every helper it reaches leave the shape check exact. A helper still being
 * built counts as exact here: its marks land in the shape check that is building it.
 */
function isRefShapeHelperExact(name: string, state: State, visited: Set<string>): boolean {
    if (visited.has(name)) {
        return true;
    }
    visited.add(name);
    const helper = state.refShapeCache.get(name);
    if (helper === undefined || helper === 'failed') {
        return false;
    }
    if (helper.exact === undefined) {
        return true;
    }
    return helper.exact && helper.references.every((reference) => isRefShapeHelperExact(reference, state, visited));
}

/** Whether `matches` is true for `ir`, or for any schema that `ir` passes a value to. */
function containsReachable(ir: IR, matches: (node: IR) => boolean, state: State, visited: Set<string>): boolean {
    if (matches(ir)) {
        return true;
    }
    switch (ir.kind) {
        case 'default':
        case 'optional':
        case 'nullable':
        case 'refine':
            return containsReachable(ir.inner, matches, state, visited);
        case 'array':
        case 'set':
        case 'record':
            return containsReachable(ir.element, matches, state, visited);
        case 'map':
            return (
                containsReachable(ir.key, matches, state, visited) ||
                containsReachable(ir.value, matches, state, visited)
            );
        case 'tuple':
            return ir.elements.some((element) => containsReachable(element, matches, state, visited));
        case 'object':
            return Object.values(ir.fields).some((field) => containsReachable(field, matches, state, visited));
        case 'union':
            return ir.members.some((member) => containsReachable(member, matches, state, visited));
        case 'chain':
            return (
                containsReachable(ir.from, matches, state, visited) || containsReachable(ir.to, matches, state, visited)
            );
        case 'ref': {
            if (visited.has(ir.name)) {
                return false;
            }
            visited.add(ir.name);
            const target = state.namedIRs[ir.name];
            return target !== undefined && containsReachable(target, matches, state, visited);
        }
        default:
            return false;
    }
}

/**
 * Whether validating `ir` can apply a `.default()` anywhere, including through named (lazy) targets. A default
 * makes a shape under-matching (false while the runtime MATCHES, with modification), which is sound when shape
 * failure routes to the slow path but unsound when it falls through to a sibling union member: the sibling would
 * fast-accept the input unmodified while the runtime returns the earlier member's defaulted value. Union shape
 * forms with member-to-member fallthrough must therefore cut off at the first default-containing member.
 */
function containsReachableDefault(ir: IR, state: State, visited: Set<string>): boolean {
    return containsReachable(ir, (node) => node.kind === 'default', state, visited);
}

function containsReachableStrip(ir: IR, state: State): boolean {
    return containsReachable(ir, (node) => node.kind === 'object' && node.mode === 'strip', state, new Set());
}

/**
 * Whether the shape contains the extras check of a strip object. If not, that check is in the strict levels.
 * Such a shape is false for some input that the validator accepts after it removes the extras.
 */
function shapeHidesStrip(ir: IR, state: State): boolean {
    if (ir.kind === 'object') {
        return Object.values(ir.fields).some((field) => shapeHidesStrip(field, state));
    }
    return containsReachableStrip(ir, state);
}

/**
 * Runs one shape-generation attempt transactionally. Helper declarations created inside (container shape helpers,
 * extras helpers, recursive ref helpers) buffer on `state.refShapeSession`; when `generate` fails (returns
 * undefined) the attempt's additions are rolled back — declarations discarded, dedup-cache keys evicted, and
 * completed-but-discarded ref helpers un-cached so a later attempt can regenerate them (structurally failed refs
 * stay `'failed'`). A leftover declaration could otherwise reference a recursive identifier that is never emitted,
 * and even a self-contained one would be dead module code. The outermost attempt owns the session and flushes the
 * surviving buffer to `hoistedDeclarations`; nested attempts (union members inside an entry attempt, refs inside
 * anything) roll back only their own slice. A failed attempt also takes back its inexact marks.
 */
function withShapeAttempt<T>(state: State, generate: () => T | undefined): T | undefined {
    const isRoot = state.refShapeSession === undefined;
    if (isRoot) {
        state.refShapeSession = { bufferedDeclarations: [], names: [], shapeHelperKeys: [] };
    }
    const session = state.refShapeSession;
    if (session === undefined) {
        return undefined;
    }
    const declarationsMark = session.bufferedDeclarations.length;
    const namesMark = session.names.length;
    const keysMark = session.shapeHelperKeys.length;
    const inexactMarks = state.shapeInexactMarks;
    const result = generate();
    if (result === undefined) {
        state.shapeInexactMarks = inexactMarks;
        for (const name of session.names.slice(namesMark)) {
            if (state.refShapeCache.get(name) !== 'failed') {
                state.refShapeCache.delete(name);
            }
        }
        for (const key of session.shapeHelperKeys.slice(keysMark)) {
            state.shapeHelperCache.delete(key);
        }
        session.bufferedDeclarations.length = declarationsMark;
        session.names.length = namesMark;
        session.shapeHelperKeys.length = keysMark;
    }
    if (isRoot) {
        state.hoistedDeclarations.push(...session.bufferedDeclarations);
        state.refShapeSession = undefined;
    }
    return result;
}

/**
 * `tryShape` for positions where strict/strip levels can't aggregate into the caller's statement-form extras pass
 * (container elements, union members, ref targets, and the inner of an optional or nullable, whose value may be
 * absent): each level folds into the expression itself as a hoisted
 * extras helper call. The calls are appended AFTER the structural conjuncts, so a level's check only runs once the
 * structure around it has matched, by the same ordering argument as `buildSuccessWithExtrasCheck`.
 */
function tryShapeSelfContained(ir: IR, valueExpression: ts.Expression, state: State): ts.Expression | undefined {
    const strictLevels: StrictLevel[] = [];
    const shape = tryShape(ir, valueExpression, strictLevels, state);
    return shape === undefined ? undefined : allOf([shape, ...extrasConditions(strictLevels, state)]);
}

function extrasConditions(strictLevels: readonly StrictLevel[], state: State): ts.Expression[] {
    return strictLevels.map((level) => {
        const tellsApart = state.tellsExtrasApart && level.mode === 'strip';
        const extrasCheck = call(emitExtrasHelper(state, level, tellsApart), [recordCast(level.valueExpression)]);
        const notes = state.noteExtrasFailure && !(state.tellsExtrasApart && level.mode === 'strict');
        return notes ? noteFailedExtras(extrasCheck, state) : extrasCheck;
    });
}

/** The types of value that `ir` can accept, or undefined if they are not known. */
function acceptedTypes(ir: IR, state: State, visited: Set<string>): ReadonlySet<string> | undefined {
    const allOfThem = (nodes: readonly IR[], extra: readonly string[] = []): ReadonlySet<string> | undefined => {
        const types = new Set(extra);
        for (const node of nodes) {
            const nodeTypes = acceptedTypes(node, state, visited);
            if (nodeTypes === undefined) {
                return undefined;
            }
            for (const type of nodeTypes) {
                types.add(type);
            }
        }
        return types;
    };
    switch (ir.kind) {
        case 'unknown':
        case 'unsupported':
            return undefined;
        case 'never':
            return new Set();
        case 'literal':
            return new Set([typeof ir.value]);
        case 'enum':
            return new Set(ir.values.map((value) => typeof value));
        case 'record':
            return new Set(['object']);
        case 'tuple':
            return new Set(['array']);
        case 'nullable':
            return allOfThem([ir.inner], ['null']);
        case 'optional':
        case 'default':
            return allOfThem([ir.inner], ['undefined']);
        case 'refine':
            return allOfThem([ir.inner]);
        case 'chain':
            return allOfThem([ir.from]);
        case 'union':
            return allOfThem(ir.members);
        case 'ref': {
            const target = state.namedIRs[ir.name];
            if (target === undefined || visited.has(ir.name)) {
                return undefined;
            }
            visited.add(ir.name);
            const types = allOfThem([target]);
            visited.delete(ir.name);
            return types;
        }
        case 'map':
        case 'set':
        case 'date':
        case 'duration':
        case 'instant':
        case 'plainDate':
        case 'plainDateTime':
        case 'plainMonthDay':
        case 'plainTime':
        case 'plainYearMonth':
        case 'zonedDateTime':
            // `isPlainObject` accepts one of these if its own `constructor` is `Object`.
            return new Set([ir.kind, 'object']);
        default:
            return new Set([ir.kind]);
    }
}

/** Whether a later member can accept a value that this member accepts. If so, the order of the members matters. */
function competesWithLaterMember(ir: Extract<IR, { kind: 'union' }>, index: number, state: State): boolean {
    // Members with distinct tags never compete for a value.
    if (ir.discriminator !== undefined) {
        return false;
    }
    const types = acceptedTypes(ir.members[index], state, new Set());
    return ir.members.slice(index + 1).some((later) => {
        const laterTypes = acceptedTypes(later, state, new Set());
        return types === undefined || laterTypes === undefined || !types.isDisjointFrom(laterTypes);
    });
}

type UnionShape = { readonly shape: ts.Expression; readonly coversEveryMember: boolean };

/**
 * One shape for the leading members, in order. It is true only if the first member that matches does not change the
 * value. It stops at a member whose shape can fail a value that the runtime accepts and changes, unless the shape tells
 * extras apart (see `State.tellsExtrasApart`). Undefined if the first member has no shape.
 */
function tryUnionShape(
    ir: Extract<IR, { kind: 'union' }>,
    valueExpression: ts.Expression,
    state: State,
): UnionShape | undefined {
    if (acceptsEverything(ir) && !containsCallback(ir, state) && !modifies(ir, state)) {
        return { shape: trueLiteral, coversEveryMember: true };
    }
    const dropsExtras = (member: IR, index: number) =>
        containsReachableStrip(member, state) && competesWithLaterMember(ir, index, state);
    // `||` turns the undefined of an earlier member into the false of a later one.
    const needsVerdicts = ir.members.some((member, index) =>
        state.tellsExtrasApart
            ? index < ir.members.length - 1 && containsReachableStrip(member, state)
            : dropsExtras(member, index) && shapeHidesStrip(member, state),
    );
    if (needsVerdicts) {
        return tryUnionVerdicts(ir, valueExpression, state);
    }
    const alternatives: { readonly shape: ts.Expression; readonly extras: ts.Expression | undefined }[] = [];
    let coversEveryMember = true;
    for (const [index, member] of ir.members.entries()) {
        if (containsReachableDefault(member, state, new Set())) {
            coversEveryMember = false;
            break;
        }
        const alternative = withShapeAttempt(state, () => {
            if (!dropsExtras(member, index)) {
                const shape = tryShapeSelfContained(member, valueExpression, state);
                return shape === undefined ? undefined : { shape, extras: undefined };
            }
            const strictLevels: StrictLevel[] = [];
            const shape = tryShape(member, valueExpression, strictLevels, state);
            if (shape === undefined) {
                return undefined;
            }
            return { shape, extras: shape === falseLiteral ? undefined : allOf(extrasConditions(strictLevels, state)) };
        });
        if (alternative === undefined) {
            coversEveryMember = false;
            break;
        }
        alternatives.push(alternative);
    }
    const last = alternatives.pop();
    if (last === undefined) {
        return undefined;
    }
    const lastShape = last.extras === undefined ? last.shape : allOf([last.shape, last.extras]);
    let untilExtras = [lastShape];
    for (const { shape, extras } of alternatives.reverse()) {
        untilExtras = extras === undefined ? [shape, ...untilExtras] : [conditional(shape, extras, anyOf(untilExtras))];
    }
    return { shape: anyOf(untilExtras), coversEveryMember };
}

/** `tryShapeSelfContained` that tells extras apart. Undefined if a callback or default can also fail the shape. */
function tryVerdictShape(ir: IR, valueExpression: ts.Expression, state: State): ts.Expression | undefined {
    if (containsCallback(ir, state) || containsReachableDefault(ir, state, new Set())) {
        return undefined;
    }
    const tellsAlready = state.tellsExtrasApart;
    state.tellsExtrasApart = true;
    const shape = tryShapeSelfContained(ir, valueExpression, state);
    state.tellsExtrasApart = tellsAlready;
    return shape;
}

/** The union as a helper that returns the verdict of the first member that does not reject the value. */
function tryUnionVerdicts(
    ir: Extract<IR, { kind: 'union' }>,
    valueExpression: ts.Expression,
    state: State,
): UnionShape | undefined {
    const valueParameter = freshIdentifier(state, 'val');
    let coversEveryMember = true;
    const scoped = withScopedDepth(state, () => {
        const verdicts: ts.Expression[] = [];
        for (const member of ir.members) {
            const verdict = withShapeAttempt(state, () => tryVerdictShape(member, valueParameter, state));
            if (verdict === undefined) {
                coversEveryMember = false;
                break;
            }
            verdicts.push(verdict);
        }
        return verdicts.length === 0 ? undefined : verdicts;
    });
    const threading = scoped === undefined ? undefined : depthThreading(scoped, state);
    if (scoped === undefined || threading === undefined) {
        return undefined;
    }
    markShapeInexact(state);
    const statements = scoped.result.flatMap((verdict, index): ts.Statement[] => {
        if (index === scoped.result.length - 1) {
            return [returnStatement(verdict)];
        }
        const local = freshIdentifier(state, 'verdict');
        return [
            constStatement(local, typeUnion([booleanType, undefinedType]), verdict),
            ifStatement(notEquals(local, falseLiteral), [returnStatement(local)]),
        ];
    });
    const helperName = emitShapeHelper(
        state,
        'shapeUnion',
        [{ name: valueParameter, type: unknownType }, ...threading.parameters],
        statements,
        verdictType,
    );
    const verdict = call(helperName, [valueExpression, ...threading.callArguments]);
    return { shape: state.tellsExtrasApart ? verdict : equals(verdict, trueLiteral), coversEveryMember };
}

function allOf(conditions: readonly ts.Expression[]): ts.Expression {
    return conditions.reduce((left, right) => binary(left, ts.SyntaxKind.AmpersandAmpersandToken, right));
}

function anyOf(conditions: readonly ts.Expression[]): ts.Expression {
    return conditions.reduce((left, right) => binary(left, ts.SyntaxKind.BarBarToken, right));
}

function extrasFailedFlag(state: State): ts.Identifier {
    if (state.extrasFailedFlag === undefined) {
        state.extrasFailedFlag = freshIdentifier(state, 'extrasFailed');
        // Onto the module directly, not a ref session's buffer, so a rolled-back shape attempt can't drop it.
        state.hoistedDeclarations.push(letStatement(state.extrasFailedFlag, undefined, falseLiteral));
    }
    return state.extrasFailedFlag;
}

/**
 * `(check || (flag = true, false))`: the check's own result, recording a failure in the module-level flag. Gives
 * `undefined`, not `false`, if the shape tells extras apart.
 */
function noteFailedExtras(check: ts.Expression, state: State): ts.Expression {
    state.notedExtrasChecks += 1;
    const setFlag = binary(extrasFailedFlag(state), ts.SyntaxKind.EqualsToken, trueLiteral);
    const noted = ts.factory.createParenthesizedExpression(
        binary(setFlag, ts.SyntaxKind.CommaToken, state.tellsExtrasApart ? undefinedExpression : falseLiteral),
    );
    return ts.factory.createParenthesizedExpression(binary(check, ts.SyntaxKind.BarBarToken, noted));
}

interface ScopedShape<T> {
    readonly result: T;
    /** Whether generation emitted any recursive ref-helper call, i.e. the depth parameters are actually referenced. */
    readonly usedRef: boolean;
    readonly depthParameter: ts.Identifier;
    readonly maxDepthParameter: ts.Identifier;
}

/**
 * Runs `generate` with `state.currentDepth` / `state.maxDepthIdentifier` pointed at fresh parameter identifiers, so
 * recursive ref-helper calls emitted inside a hoisted container helper reference the helper's own parameters rather
 * than identifiers from the enclosing scope (which wouldn't exist at module scope). The caller threads the
 * parameters through the helper signature when `usedRef` is set, passing the enclosing scope's depth verbatim — the
 * `+ 1` per lazy level is applied at ref-helper boundaries, mirroring the runtime's accounting.
 */
function withScopedDepth<T>(state: State, generate: () => T | undefined): ScopedShape<T> | undefined {
    const depthParameter = freshIdentifier(state, 'depth');
    const maxDepthParameter = freshIdentifier(state, 'maxDepth');
    const savedDepth = state.currentDepth;
    const savedMaxDepth = state.maxDepthIdentifier;
    const usesBefore = state.refShapeUses;
    state.currentDepth = depthParameter;
    state.maxDepthIdentifier = maxDepthParameter;
    const result = generate();
    state.currentDepth = savedDepth;
    state.maxDepthIdentifier = savedMaxDepth;
    if (result === undefined) {
        return undefined;
    }
    return { result, usedRef: state.refShapeUses > usesBefore, depthParameter, maxDepthParameter };
}

/**
 * The extra helper parameters and call-site arguments for a container helper whose element shape used recursive
 * refs. Returns undefined when threading is needed but no `maxDepth` is in scope (unreachable in practice: refs only
 * exist when the entry threads depth).
 */
function depthThreading(
    scoped: ScopedShape<unknown>,
    state: State,
): { readonly parameters: HelperParameter[]; readonly callArguments: ts.Expression[] } | undefined {
    if (!scoped.usedRef) {
        return { parameters: [], callArguments: [] };
    }
    if (state.maxDepthIdentifier === undefined) {
        return undefined;
    }
    return {
        parameters: [
            { name: scoped.depthParameter, type: numberType },
            { name: scoped.maxDepthParameter, type: numberType },
        ],
        callArguments: [state.currentDepth, state.maxDepthIdentifier],
    };
}

/**
 * Returns the recursive shape helper `_shapeLazyN(value, depth, maxDepth)` for a named (lazy) graph entry,
 * generating and hoisting it on first use. The helper mirrors the named function's depth accounting exactly — the
 * same entry check and the same `depth + 1` at nested ref calls — so it returns false for every input the runtime
 * rejects with `too_deep`, and the slow path reproduces the issue. A shape that tells extras apart has its own helper,
 * which can also return `undefined`.
 *
 * Generation runs inside `withShapeAttempt`; on failure the attempt's declarations roll back and the name is cached
 * as `'failed'` (structural unshapeability is permanent) so later references bail immediately.
 */
function getOrCreateRefShapeHelper(name: string, state: State): ts.Identifier | undefined {
    const key = state.tellsExtrasApart ? `${name} verdict` : name;
    const cached = state.refShapeCache.get(key);
    if (cached === 'failed') {
        return undefined;
    }
    state.refShapeReferences?.push(key);
    if (cached !== undefined) {
        if (!isRefShapeHelperExact(key, state, new Set())) {
            markShapeInexact(state);
        }
        return cached.identifier;
    }
    const target = state.namedIRs[name];
    if (target === undefined) {
        return undefined;
    }
    const result = withShapeAttempt(state, () => {
        const session = state.refShapeSession;
        if (session === undefined) {
            return undefined;
        }
        const helperName = freshIdentifier(state, 'shapeLazy');
        const helper: RefShapeHelper = { identifier: helperName, exact: undefined, references: [] };
        // Cache before generating the body: a recursive reference to `name` mid-generation resolves to this
        // identifier. The attempt records the name, so a failure rolls the cache entry back.
        state.refShapeCache.set(key, helper);
        session.names.push(key);

        const valueParameter = identifier('value');
        const depthParameter = identifier('depth');
        const maxDepthParameter = identifier('maxDepth');
        const savedDepth = state.currentDepth;
        const savedMaxDepth = state.maxDepthIdentifier;
        const savedReferences = state.refShapeReferences;
        const marksBefore = state.shapeInexactMarks;
        state.currentDepth = binary(depthParameter, ts.SyntaxKind.PlusToken, numericLiteral(1));
        state.maxDepthIdentifier = maxDepthParameter;
        state.refShapeReferences = helper.references;
        const shape = tryShapeSelfContained(target, valueParameter, state);
        state.currentDepth = savedDepth;
        state.maxDepthIdentifier = savedMaxDepth;
        state.refShapeReferences = savedReferences;
        if (shape === undefined) {
            return undefined;
        }
        helper.exact = state.shapeInexactMarks === marksBefore;

        const helperFunction = factory.createFunctionDeclaration(
            undefined,
            undefined,
            helperName,
            undefined,
            [
                factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
                factory.createParameterDeclaration(undefined, undefined, depthParameter, undefined, numberType),
                factory.createParameterDeclaration(undefined, undefined, maxDepthParameter, undefined, numberType),
            ],
            state.tellsExtrasApart ? verdictType : booleanType,
            block([
                ifStatement(binary(depthParameter, ts.SyntaxKind.GreaterThanEqualsToken, maxDepthParameter), [
                    returnStatement(falseLiteral),
                ]),
                returnStatement(shape),
            ]),
        );
        session.bufferedDeclarations.push(helperFunction);
        return helperName;
    });
    if (result === undefined) {
        state.refShapeCache.set(key, 'failed');
    }
    return result;
}

/**
 * A field's shape conjunct, passed for an absent key when a refine above the field's `.optional()` would otherwise run
 * its predicate on `undefined`. Callers exclude prototype-name fields, so `in` can't hit an inherited key.
 */
function fieldShapeWhenPresent(
    fieldIR: FieldIR,
    fieldName: string,
    objectExpression: ts.Expression,
    fieldShape: ts.Expression,
): ts.Expression {
    if (!refinesAbsentOptional(fieldIR)) {
        return fieldShape;
    }
    return binary(
        not(binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, recordCast(objectExpression))),
        ts.SyntaxKind.BarBarToken,
        fieldShape,
    );
}

/**
 * Whether the expression `tryShape(ir, ...)` builds can evaluate to true for `undefined` — i.e. whether reading an
 * absent object key could satisfy the field's shape check. Required fields with such shapes need an explicit
 * presence conjunct (see the `object` arm and `tryEmitDefaultObjectEntry`). Conservative: kinds not known to reject
 * undefined return true (the presence check is always sound for a required field, it just costs one `in` test).
 */
function shapeMatchesUndefined(ir: IR): boolean {
    switch (ir.kind) {
        case 'undefined':
        case 'unknown':
        case 'optional':
            return true;
        case 'nullable':
        case 'refine':
            return shapeMatchesUndefined(ir.inner);
        case 'union':
            return ir.members.some(shapeMatchesUndefined);
        case 'default':
            // The `default` arm guards with `value !== undefined` whenever its inner shape accepts undefined.
            return false;
        case 'string':
        case 'number':
        case 'bigint':
        case 'boolean':
        case 'null':
        case 'symbol':
        case 'never':
        case 'literal':
        case 'enum':
        case 'date':
        case 'duration':
        case 'instant':
        case 'plainDate':
        case 'plainDateTime':
        case 'plainMonthDay':
        case 'plainTime':
        case 'plainYearMonth':
        case 'zonedDateTime':
        case 'record':
        case 'set':
        case 'map':
        case 'array':
        case 'tuple':
        case 'object':
            return false;
        default:
            return true;
    }
}

/**
 * Builds a pure boolean expression that's true iff `valueExpression` matches
 * `ir`'s structural shape. Returns undefined when the IR uses constructs that
 * can't be inlined as a pure expression (chain, refine with unresolvable
 * predicate, primitives with checks, etc.). Strict/strip object levels are
 * appended to `strictLevels` so the caller can emit an extras-detection pass.
 *
 * Chained boolean over typeof / Number.isNaN / Object.getPrototypeOf
 * optimises well on stable hidden classes.
 */
function tryShape(
    ir: IR,
    valueExpression: ts.Expression,
    strictLevels: StrictLevel[],
    state: State,
): ts.Expression | undefined {
    // Reconstruction context is for this one node; capture and clear so it can't leak into nested positions. The
    // `object` arm re-sets it only for fields it reconstructs.
    const reconstructing = state.reconstructingStrip;
    // Without a strip object there are no extras to tell apart, and a plain boolean check is faster.
    if (state.tellsExtrasApart && !containsReachableStrip(ir, state)) {
        state.tellsExtrasApart = false;
        const shape = tryShape(ir, valueExpression, strictLevels, state);
        state.tellsExtrasApart = true;
        return shape;
    }
    state.reconstructingStrip = false;
    switch (ir.kind) {
        case 'string': {
            let result: ts.Expression = equals(typeofExpression(valueExpression), stringLiteral('string'));
            for (const check of ir.checks) {
                let clause: ts.Expression;
                switch (check.name) {
                    case 'min':
                        clause = binary(
                            property(valueExpression, 'length'),
                            ts.SyntaxKind.GreaterThanEqualsToken,
                            numericLiteral(check.value),
                        );
                        break;
                    case 'max':
                        clause = binary(
                            property(valueExpression, 'length'),
                            ts.SyntaxKind.LessThanEqualsToken,
                            numericLiteral(check.value),
                        );
                        break;
                    case 'includes':
                        clause = call(property(valueExpression, 'includes'), [stringLiteral(check.value)]);
                        break;
                    case 'startsWith':
                        clause = call(property(valueExpression, 'startsWith'), [stringLiteral(check.value)]);
                        break;
                    case 'endsWith':
                        clause = call(property(valueExpression, 'endsWith'), [stringLiteral(check.value)]);
                        break;
                    case 'url': {
                        // Two-stage `fastAccept.test(value) || URL.canParse(value)`, matching the return-sink arm.
                        const regexIdentifier = hoistRegex(state, check.source, check.flags);
                        clause = binary(
                            regexTestExpression(regexIdentifier, valueExpression, check.flags),
                            ts.SyntaxKind.BarBarToken,
                            call(property(identifier('URL'), 'canParse'), [valueExpression]),
                        );
                        break;
                    }
                    default: {
                        // Regex-based check (uses check.source / check.flags). RegExp hoisted to module scope
                        // (deduplicated by source+flags via `hoistRegex`) to avoid per-parse allocation.
                        // `regexTestExpression` resets lastIndex for global/sticky regexes so a match doesn't
                        // send the next call down the slow path.
                        const regexIdentifier = hoistRegex(state, check.source, check.flags);
                        clause = regexTestExpression(regexIdentifier, valueExpression, check.flags);
                    }
                }
                result = binary(result, ts.SyntaxKind.AmpersandAmpersandToken, clause);
            }
            return result;
        }
        case 'number': {
            let result: ts.Expression = binary(
                equals(typeofExpression(valueExpression), stringLiteral('number')),
                ts.SyntaxKind.AmpersandAmpersandToken,
                not(call(property(identifier('Number'), 'isNaN'), [valueExpression])),
            );
            for (const check of ir.checks) {
                let clause: ts.Expression;
                switch (check.name) {
                    case 'gt':
                        clause = binary(
                            valueExpression,
                            ts.SyntaxKind.GreaterThanToken,
                            literalExpression(check.value),
                        );
                        break;
                    case 'gte':
                        clause = binary(
                            valueExpression,
                            ts.SyntaxKind.GreaterThanEqualsToken,
                            literalExpression(check.value),
                        );
                        break;
                    case 'lt':
                        clause = binary(valueExpression, ts.SyntaxKind.LessThanToken, literalExpression(check.value));
                        break;
                    case 'lte':
                        clause = binary(
                            valueExpression,
                            ts.SyntaxKind.LessThanEqualsToken,
                            literalExpression(check.value),
                        );
                        break;
                    case 'int':
                        clause = call(property(identifier('Number'), 'isInteger'), [valueExpression]);
                        break;
                    case 'finite':
                        clause = call(property(identifier('Number'), 'isFinite'), [valueExpression]);
                        break;
                    case 'safe':
                        clause = call(property(identifier('Number'), 'isSafeInteger'), [valueExpression]);
                        break;
                }
                result = binary(result, ts.SyntaxKind.AmpersandAmpersandToken, clause);
            }
            return result;
        }
        case 'bigint': {
            let result: ts.Expression = equals(typeofExpression(valueExpression), stringLiteral('bigint'));
            for (const check of ir.checks) {
                let operator: ts.BinaryOperator;
                switch (check.name) {
                    case 'gt':
                        operator = ts.SyntaxKind.GreaterThanToken;
                        break;
                    case 'gte':
                        operator = ts.SyntaxKind.GreaterThanEqualsToken;
                        break;
                    case 'lt':
                        operator = ts.SyntaxKind.LessThanToken;
                        break;
                    case 'lte':
                        operator = ts.SyntaxKind.LessThanEqualsToken;
                        break;
                }
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    binary(valueExpression, operator, literalExpression(check.value)),
                );
            }
            return result;
        }
        case 'boolean':
            return equals(typeofExpression(valueExpression), stringLiteral('boolean'));
        case 'null':
            return equals(valueExpression, ts.factory.createNull());
        case 'undefined':
            return equals(valueExpression, undefinedExpression);
        case 'symbol':
            return equals(typeofExpression(valueExpression), stringLiteral('symbol'));
        case 'unknown':
            return trueLiteral;
        case 'never':
            return falseLiteral;
        case 'literal':
            if (typeof ir.value === 'number' && Number.isNaN(ir.value)) {
                return call(property(identifier('Number'), 'isNaN'), [valueExpression]);
            }
            return equals(valueExpression, literalExpression(ir.value));
        case 'date': {
            if (ir.checks.length !== 0) {
                return undefined;
            }
            // Paseri rejects `new Date('invalid')` (NaN time), so the shape
            // check has to mirror that.
            return binary(
                instanceOf(valueExpression, identifier('Date')),
                ts.SyntaxKind.AmpersandAmpersandToken,
                not(call(property(identifier('Number'), 'isNaN'), [call(property(valueExpression, 'getTime'), [])])),
            );
        }
        case 'duration':
            return instanceOf(valueExpression, property(identifier('Temporal'), 'Duration'));
        case 'instant':
            if (ir.checks.length !== 0) {
                return undefined;
            }
            return instanceOf(valueExpression, property(identifier('Temporal'), 'Instant'));
        case 'plainDate':
            if (ir.checks.length !== 0) {
                return undefined;
            }
            return instanceOf(valueExpression, property(identifier('Temporal'), 'PlainDate'));
        case 'plainDateTime':
            if (ir.checks.length !== 0) {
                return undefined;
            }
            return instanceOf(valueExpression, property(identifier('Temporal'), 'PlainDateTime'));
        case 'plainMonthDay':
            return instanceOf(valueExpression, property(identifier('Temporal'), 'PlainMonthDay'));
        case 'plainTime':
            if (ir.checks.length !== 0) {
                return undefined;
            }
            return instanceOf(valueExpression, property(identifier('Temporal'), 'PlainTime'));
        case 'plainYearMonth':
            if (ir.checks.length !== 0) {
                return undefined;
            }
            return instanceOf(valueExpression, property(identifier('Temporal'), 'PlainYearMonth'));
        case 'zonedDateTime':
            if (ir.checks.length !== 0) {
                return undefined;
            }
            return instanceOf(valueExpression, property(identifier('Temporal'), 'ZonedDateTime'));
        case 'nullable': {
            // Self-contained: a strict/strip level inside would otherwise be checked after the shape check, where the
            // value may be the null this arm accepted.
            const innerShape = tryShapeSelfContained(ir.inner, valueExpression, state);
            if (innerShape === undefined) {
                return undefined;
            }
            return binary(equals(valueExpression, ts.factory.createNull()), ts.SyntaxKind.BarBarToken, innerShape);
        }
        case 'optional': {
            // Self-contained for the same reason as `nullable`: the value may be the undefined this arm accepted.
            const innerShape = tryShapeSelfContained(ir.inner, valueExpression, state);
            if (innerShape === undefined) {
                return undefined;
            }
            return binary(equals(valueExpression, undefinedExpression), ts.SyntaxKind.BarBarToken, innerShape);
        }
        case 'default': {
            // Fast path delegates to the inner's shape check. Undefined inputs (where the default would fire)
            // must fail the shape and route to the slow path, which applies the default; when the inner shape
            // itself accepts undefined, that needs an explicit non-undefined guard.
            const innerShape = tryShape(ir.inner, valueExpression, strictLevels, state);
            if (innerShape === undefined) {
                return undefined;
            }
            markShapeInexact(state);
            if (shapeMatchesUndefined(ir.inner)) {
                return binary(
                    notEquals(valueExpression, undefinedExpression),
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    innerShape,
                );
            }
            return innerShape;
        }
        case 'refine': {
            // The predicate may only see a value the inner accepts unchanged, as the runtime's does, so the inner's
            // extras checks run before it rather than joining the caller's.
            const innerShape = tryShapeSelfContained(ir.inner, valueExpression, state);
            if (innerShape === undefined) {
                return undefined;
            }
            if (state.shapeDefersCallbacks) {
                return innerShape;
            }
            if (state.storedPredicateResults?.has(ir) && state.shapeStoresPredicateResults === undefined) {
                return undefined;
            }
            // Hoist the predicate via the same path the slow accumulator uses; `getOrCreateCallback` dedups via
            // `state.callbackCache`, so both call sites share an identifier. If the predicate's free identifiers
            // can't be resolved, bail to the slow path so the user sees a single canonical error there.
            const inputType = emitType(ir.inner);
            let predicateIdentifier: ts.Identifier;
            try {
                predicateIdentifier = getOrCreateCallback(
                    ir.callback,
                    state,
                    'refine',
                    functionType(inputType, booleanType),
                );
            } catch (error) {
                if (error instanceof ResolutionError) {
                    return undefined;
                }
                throw error;
            }
            const predicateCall = call(predicateIdentifier, [castTo(valueExpression, inputType)]);
            const storedResults = state.shapeStoresPredicateResults;
            if (storedResults !== undefined) {
                const resultIdentifier = storedResults.get(ir);
                if (resultIdentifier === undefined) {
                    return undefined;
                }
                return binary(
                    innerShape,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    factory.createParenthesizedExpression(
                        factory.createBinaryExpression(
                            resultIdentifier,
                            ts.SyntaxKind.EqualsToken,
                            toBoolean(predicateCall),
                        ),
                    ),
                );
            }
            return binary(innerShape, ts.SyntaxKind.AmpersandAmpersandToken, predicateCall);
        }
        case 'enum': {
            const setIdentifier = hoistEnum(state, ir.values);
            return call(property(setIdentifier, 'has'), [valueExpression]);
        }
        case 'union': {
            // With predicates left out, a refined member's shape can pass a value its predicate rejects. A later
            // member that changes the value would then match, and the pass has nowhere to put the changed value.
            if (state.shapeDefersCallbacks && callbackPrecedesChange(ir, state)) {
                return undefined;
            }
            const unionShape = tryUnionShape(ir, valueExpression, state);
            return unionShape?.coversEveryMember ? unionShape.shape : undefined;
        }
        case 'record': {
            const elementParameter = freshIdentifier(state, 'el');
            const scoped = withScopedDepth(state, () => {
                state.reconstructingStrip = reconstructing;
                const result = tryShapeSelfContained(ir.element, elementParameter, state);
                state.reconstructingStrip = false;
                return result;
            });
            if (scoped === undefined) {
                return undefined;
            }
            const threading = depthThreading(scoped, state);
            if (threading === undefined) {
                return undefined;
            }
            const objectParameter = freshIdentifier(state, 'obj');
            const keyIdentifier = freshIdentifier(state, 'k');
            const forInLoop = forIn(keyIdentifier, objectParameter, [
                constStatement(elementParameter, undefined, elementAccess(objectParameter, keyIdentifier)),
                ...returnUnlessMatch(scoped.result, state),
            ]);
            const helperName = emitShapeHelper(
                state,
                'shapeRecord',
                [
                    {
                        name: objectParameter,
                        type: factory.createTypeReferenceNode('Record', [
                            factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
                            unknownType,
                        ]),
                    },
                    ...threading.parameters,
                ],
                [forInLoop, returnStatement(trueLiteral)],
                state.tellsExtrasApart ? verdictType : undefined,
            );
            // `isPlainObject` (always spliced for record schemas) gates the shape; the hoisted helper iterates the
            // unknown-key set. Call the spliced predicate so it stays in lockstep with paseri-lib's check.
            const result = binary(
                call(identifier('isPlainObject'), [valueExpression]),
                ts.SyntaxKind.AmpersandAmpersandToken,
                call(helperName, [valueExpression, ...threading.callArguments]),
            );
            return result;
        }
        case 'set': {
            const elementParameter = freshIdentifier(state, 'el');
            const scoped = withScopedDepth(state, () => {
                state.reconstructingStrip = reconstructing;
                const result = tryShapeSelfContained(ir.element, elementParameter, state);
                state.reconstructingStrip = false;
                return result;
            });
            if (scoped === undefined) {
                return undefined;
            }
            const threading = depthThreading(scoped, state);
            if (threading === undefined) {
                return undefined;
            }
            const setParameter = freshIdentifier(state, 'set');
            const forOfLoop = forOf(elementParameter, setParameter, [...returnUnlessMatch(scoped.result, state)]);
            const helperName = emitShapeHelper(
                state,
                'shapeSet',
                [
                    { name: setParameter, type: factory.createTypeReferenceNode('Set', [unknownType]) },
                    ...threading.parameters,
                ],
                [forOfLoop, returnStatement(trueLiteral)],
                state.tellsExtrasApart ? verdictType : undefined,
            );
            let result: ts.Expression = instanceOf(valueExpression, identifier('Set'));
            if (reconstructing && state.rebuildingStripValue && needsStripReconstruct(ir)) {
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    plainConstructorCondition(valueExpression, 'Set', state),
                );
            }
            for (const check of ir.checks) {
                const operator =
                    check.name === 'min' ? ts.SyntaxKind.GreaterThanEqualsToken : ts.SyntaxKind.LessThanEqualsToken;
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    binary(property(valueExpression, 'size'), operator, numericLiteral(check.value)),
                );
            }
            result = binary(
                result,
                ts.SyntaxKind.AmpersandAmpersandToken,
                call(helperName, [valueExpression, ...threading.callArguments]),
            );
            return result;
        }
        case 'map': {
            const keyParameter = freshIdentifier(state, 'mk');
            const valueElementParameter = freshIdentifier(state, 'mv');
            // Key and value shapes share one depth scope — they live in the same hoisted helper.
            const scoped = withScopedDepth(state, () => {
                state.reconstructingStrip = reconstructing;
                const keyShape = tryShapeSelfContained(ir.key, keyParameter, state);
                if (keyShape === undefined) {
                    state.reconstructingStrip = false;
                    return undefined;
                }
                state.reconstructingStrip = reconstructing;
                const valueShape = tryShapeSelfContained(ir.value, valueElementParameter, state);
                state.reconstructingStrip = false;
                if (valueShape === undefined) {
                    return undefined;
                }
                return { keyShape, valueShape };
            });
            if (scoped === undefined) {
                return undefined;
            }
            const threading = depthThreading(scoped, state);
            if (threading === undefined) {
                return undefined;
            }
            const mapParameter = freshIdentifier(state, 'm');
            const entryParameter = freshIdentifier(state, 'entry');
            // Array access rather than destructuring because the forOf builder
            // takes a single Identifier; cost is equal.
            const forOfLoop = forOf(entryParameter, mapParameter, [
                constStatement(keyParameter, undefined, elementAccess(entryParameter, numericLiteral(0))),
                constStatement(valueElementParameter, undefined, elementAccess(entryParameter, numericLiteral(1))),
                ...returnUnlessMatch(scoped.result.keyShape, state),
                ...returnUnlessMatch(scoped.result.valueShape, state),
            ]);
            const helperName = emitShapeHelper(
                state,
                'shapeMap',
                [
                    { name: mapParameter, type: factory.createTypeReferenceNode('Map', [unknownType, unknownType]) },
                    ...threading.parameters,
                ],
                [forOfLoop, returnStatement(trueLiteral)],
                state.tellsExtrasApart ? verdictType : undefined,
            );
            let result: ts.Expression = instanceOf(valueExpression, identifier('Map'));
            if (reconstructing && state.rebuildingStripValue && needsStripReconstruct(ir)) {
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    plainConstructorCondition(valueExpression, 'Map', state),
                );
            }
            for (const check of ir.checks) {
                const operator =
                    check.name === 'min' ? ts.SyntaxKind.GreaterThanEqualsToken : ts.SyntaxKind.LessThanEqualsToken;
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    binary(property(valueExpression, 'size'), operator, numericLiteral(check.value)),
                );
            }
            result = binary(
                result,
                ts.SyntaxKind.AmpersandAmpersandToken,
                call(helperName, [valueExpression, ...threading.callArguments]),
            );
            return result;
        }
        case 'array': {
            const elementParameter = freshIdentifier(state, 'el');
            const scoped = withScopedDepth(state, () => {
                state.reconstructingStrip = reconstructing;
                const result = tryShapeSelfContained(ir.element, elementParameter, state);
                state.reconstructingStrip = false;
                return result;
            });
            if (scoped === undefined) {
                return undefined;
            }
            const threading = depthThreading(scoped, state);
            if (threading === undefined) {
                return undefined;
            }
            let result: ts.Expression = call(property(identifier('Array'), 'isArray'), [valueExpression]);
            for (const check of ir.checks) {
                const operator =
                    check.name === 'min' ? ts.SyntaxKind.GreaterThanEqualsToken : ts.SyntaxKind.LessThanEqualsToken;
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    binary(property(valueExpression, 'length'), operator, numericLiteral(check.value)),
                );
            }
            if (state.shapeDefersCallbacks && checksElementsInPass(ir, state)) {
                return result;
            }
            // Hoisted helper + indexed for-loop. V8 inlines a monomorphic call
            // to a small hot module-scope helper, giving for-loop perf without
            // bloating the wrapper. (Inline arrows via Array.prototype.every
            // are much slower.)
            const arrayParameter = freshIdentifier(state, 'arr');
            const indexIdentifier = freshIdentifier(state, 'i');
            const loopBody = block([
                constStatement(elementParameter, undefined, elementAccess(arrayParameter, indexIdentifier)),
                ...returnUnlessMatch(scoped.result, state),
            ]);
            const forLoop = factory.createForStatement(
                factory.createVariableDeclarationList(
                    [factory.createVariableDeclaration(indexIdentifier, undefined, undefined, numericLiteral(0))],
                    ts.NodeFlags.Let,
                ),
                binary(indexIdentifier, ts.SyntaxKind.LessThanToken, property(arrayParameter, 'length')),
                factory.createPostfixUnaryExpression(indexIdentifier, ts.SyntaxKind.PlusPlusToken),
                loopBody,
            );
            const helperName = emitShapeHelper(
                state,
                'shapeArray',
                [{ name: arrayParameter, type: factory.createArrayTypeNode(unknownType) }, ...threading.parameters],
                [forLoop, returnStatement(trueLiteral)],
                state.tellsExtrasApart ? verdictType : undefined,
            );
            result = binary(
                result,
                ts.SyntaxKind.AmpersandAmpersandToken,
                call(helperName, [valueExpression, ...threading.callArguments]),
            );
            return result;
        }
        case 'tuple': {
            let result: ts.Expression = call(property(identifier('Array'), 'isArray'), [valueExpression]);
            if (reconstructing && state.rebuildingStripValue && needsStripReconstruct(ir)) {
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    plainConstructorCondition(valueExpression, 'Array', state),
                );
            }
            result = binary(
                result,
                ts.SyntaxKind.AmpersandAmpersandToken,
                binary(
                    property(valueExpression, 'length'),
                    ts.SyntaxKind.EqualsEqualsEqualsToken,
                    numericLiteral(ir.elements.length),
                ),
            );
            const outerLevels = strictLevels.length;
            for (let index = 0; index < ir.elements.length; index++) {
                const elementExpression = elementAccess(valueExpression, numericLiteral(index));
                state.reconstructingStrip = reconstructing;
                const elementShape = tryShape(ir.elements[index], elementExpression, strictLevels, state);
                state.reconstructingStrip = false;
                if (elementShape === falseLiteral) {
                    strictLevels.length = outerLevels;
                    return falseLiteral;
                }
                if (elementShape === undefined) {
                    return undefined;
                }
                result = binary(result, ts.SyntaxKind.AmpersandAmpersandToken, elementShape);
            }
            return result;
        }
        case 'object': {
            const fields = Object.entries(ir.fields);
            // Field-kind filtering is handled by the recursive `tryShape` call
            // below — anything that can modify its value (default / refine /
            // chain / ref) falls into the switch's `default` arm and returns
            // undefined, which bails this branch too. We don't gate on
            // `canModify` here because nested strip-mode objects only mutate
            // when extras are present, and the wrapper's extras-detection
            // pass already routes that case to the slow function.
            for (const [name] of fields) {
                if (PROTOTYPE_NAMES.has(name)) {
                    return undefined;
                }
            }
            // A reconstructed strip object reconstructs its strip fields too (suppressing their loops in turn). A
            // strict/passthrough object is kept by reference, so its fields are not — `thisReconstructed` is false.
            const thisReconstructed = reconstructing && isReconstructableStripObject(ir);
            // `isPlainObject` (always spliced for object schemas) gates the shape, then each field's inline check.
            // Call the spliced predicate so it stays in lockstep with paseri-lib (the constructor / Array.isArray
            // cases are easy to miss when re-inlined).
            let result: ts.Expression = plainObjectCondition(valueExpression, state);
            const outerLevels = strictLevels.length;
            for (const [fieldName, fieldIR] of fields) {
                // A plain read, not a cast: `isPlainObject` above narrows the value, and the read stays a reference
                // that the field's own checks narrow in turn. A cast would leave nested fields typed `unknown`.
                const fieldExpression = elementAccess(valueExpression, stringLiteral(fieldName));
                state.reconstructingStrip = thisReconstructed;
                const fieldShape = tryShape(fieldIR, fieldExpression, strictLevels, state);
                // TypeScript does not narrow the reads that follow a literal `false`, in later fields or extras checks.
                if (fieldShape === falseLiteral) {
                    strictLevels.length = outerLevels;
                    return falseLiteral;
                }
                if (fieldShape === undefined) {
                    return undefined;
                }
                if (!isFieldOptional(fieldIR) && shapeMatchesUndefined(fieldIR)) {
                    // A required field whose shape accepts undefined would otherwise match an absent key
                    // (`value["k"]` reads undefined); require presence explicitly. Prototype-name fields are
                    // rejected above, so `in` can't hit an inherited key.
                    result = binary(
                        result,
                        ts.SyntaxKind.AmpersandAmpersandToken,
                        binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, recordCast(valueExpression)),
                    );
                }
                result = binary(
                    result,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    fieldShapeWhenPresent(fieldIR, fieldName, valueExpression, fieldShape),
                );
            }
            // A reconstructed strip object needs no extras check (the rebuild drops unknown keys). Strict objects and
            // non-reconstructed strip objects still push a level for the caller's extras pass.
            if (ir.mode === 'strict' || (ir.mode === 'strip' && !thisReconstructed)) {
                pushStrictLevel(
                    strictLevels,
                    ir.mode,
                    { valueExpression, fieldNames: fields.map(([name]) => name) },
                    state,
                );
            }
            return result;
        }
        case 'ref': {
            // `maxDepth` is always in scope when the graph has refs; the guard is defensive.
            if (state.maxDepthIdentifier === undefined) {
                return undefined;
            }
            if (!state.cyclicNames.has(ir.name)) {
                // Acyclic (forward-reference / shared) target: inline its shape with the boundary as a
                // `depth < maxDepth` conjunct (omitted at the statically-dead entry depth 0). A false routes to
                // the slow path, whose inlined statement form reports `too_deep` at the same depth.
                const target = state.namedIRs[ir.name];
                const savedDepth = state.currentDepth;
                state.currentDepth = incrementDepth(savedDepth);
                const targetShape = tryShapeSelfContained(target, valueExpression, state);
                state.currentDepth = savedDepth;
                if (targetShape === undefined) {
                    return undefined;
                }
                if (isZeroDepth(savedDepth)) {
                    return targetShape;
                }
                if (!ts.isNumericLiteral(savedDepth)) {
                    // The conjunct references a scoped depth parameter (inside a container helper or a cyclic
                    // function); count it so the helper threads (depth, maxDepth) through its signature.
                    state.refShapeUses += 1;
                }
                return binary(
                    binary(savedDepth, ts.SyntaxKind.LessThanToken, state.maxDepthIdentifier),
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    targetShape,
                );
            }
            // Cyclic target: delegate to a hoisted boolean helper mirroring the named function's depth accounting. The
            // helper is cached by name, so a shape leaving callbacks out can't share it.
            if (state.shapeDefersCallbacks && containsCallback(ir, state)) {
                return undefined;
            }
            const helperName = getOrCreateRefShapeHelper(ir.name, state);
            if (helperName === undefined) {
                return undefined;
            }
            state.refShapeUses += 1;
            return call(helperName, [valueExpression, state.currentDepth, state.maxDepthIdentifier]);
        }
        default:
            return undefined;
    }
}

/** Whether a member holding a callback comes before one that can change the value, with no discriminator to pick. */
function callbackPrecedesChange(ir: Extract<IR, { kind: 'union' }>, state: State): boolean {
    if (ir.discriminator !== undefined) {
        return false;
    }
    let callbackSeen = false;
    for (const member of ir.members) {
        if (callbackSeen && modifies(member, state)) {
            return true;
        }
        callbackSeen = callbackSeen || containsCallback(member, state);
    }
    return false;
}

/**
 * The value's shape with every refine predicate left out, for an entry that runs each predicate once after it passes.
 * It also leaves out the elements the pass checks itself (see `checksElementsInPass`). Once the pass finds no issue,
 * the validator would return the value unchanged, since strip objects keep their extras checks here.
 */
function tryShapeWithoutCallbacks(ir: IR, valueExpression: ts.Expression, state: State): ts.Expression | undefined {
    const defersBefore = state.shapeDefersCallbacks;
    state.shapeDefersCallbacks = true;
    try {
        const shape = withShapeAttempt(state, () => tryShapeSelfContained(ir, valueExpression, state));
        // A pass behind `if (false)` never runs, and TypeScript does not narrow inside it.
        return shape === falseLiteral ? undefined : shape;
    } finally {
        state.shapeDefersCallbacks = defersBefore;
    }
}

/**
 * The value's shape with each refine predicate it reaches storing its result in `results`, for a union member whose
 * issues are built from them. A value that passes it is valid, since every predicate in it returned true.
 */
function tryShapeStoringResults(
    ir: IR,
    valueExpression: ts.Expression,
    results: ReadonlyMap<IR, ts.Identifier>,
    state: State,
): ts.Expression | undefined {
    const defersBefore = state.shapeDefersCallbacks;
    const storesBefore = state.shapeStoresPredicateResults;
    state.shapeDefersCallbacks = false;
    state.shapeStoresPredicateResults = results;
    try {
        return withShapeAttempt(state, () => tryShapeSelfContained(ir, valueExpression, state));
    } finally {
        state.shapeDefersCallbacks = defersBefore;
        state.shapeStoresPredicateResults = storesBefore;
    }
}

/** `isPlainObject(value)`, or the local that already holds it. */
function plainObjectCondition(valueExpression: ts.Expression, state: State): ts.Expression {
    const check = state.plainObjectCheck;
    if (check !== undefined && check.expression === valueExpression) {
        check.used = true;
        return check.identifier;
    }
    return call(identifier('isPlainObject'), [valueExpression]);
}

export {
    anyOf,
    competesWithLaterMember,
    containsReachable,
    containsReachableDefault,
    emitExtrasHelper,
    emitShapeHelper,
    extrasCheckStatements,
    fieldShapeWhenPresent,
    hasPlainConstructor,
    markShapeInexact,
    normalizeShapeHelper,
    plainObjectCondition,
    pushStrictLevel,
    shapeHidesStrip,
    shapeMatchesUndefined,
    tryShape,
    tryShapeSelfContained,
    tryShapeStoringResults,
    tryShapeWithoutCallbacks,
    tryUnionShape,
    tryVerdictShape,
    withShapeAttempt,
};
