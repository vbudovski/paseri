import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    assign,
    assignOwnProperty,
    assignOwnPropertyDynamic,
    binary,
    block,
    booleanType,
    breakStatement,
    call,
    caseClause,
    castTo,
    constStatement,
    elementAccess,
    equals,
    expressionStatement,
    falseLiteral,
    forIn,
    forOf,
    identifier,
    ifStatement,
    instanceOf,
    letStatement,
    literalExpression,
    not,
    notEquals,
    nullExpression,
    numericLiteral,
    objectLiteral,
    property,
    recordAccess,
    recordCast,
    recordType,
    returnStatement,
    stringLiteral,
    switchStatement,
    ternary,
    trueLiteral,
    typeofExpression,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownAccess,
} from '../../builders.ts';
import { modifies } from '../../can-modify.ts';
import { emitType } from '../../emit-type.ts';
import { successPayload } from '../../issues.ts';
import { freshIdentifier, registerDefault, type State } from '../../state.ts';
import { findDiscriminator } from '../union/discriminator.ts';
import {
    type FieldIR,
    isFieldOptional,
    isReconstructableStripObject,
    needsStripReconstruct,
    PROTOTYPE_NAMES,
    SHAPE_ENTRY_ELIGIBLE_KINDS,
    type StrictLevel,
} from './common.ts';
import {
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
    pushStrictLevel,
    shapeHidesStrip,
    shapeMatchesUndefined,
    tryShape,
    tryShapeSelfContained,
    tryVerdictShape,
    withShapeAttempt,
} from './shape.ts';

/**
 * What the entry returns once the shape matches: the validator's success result for `_validate${Name}`, `true` for
 * `_is${Name}`, or the bare value for the direct strip parse entry. The shape check is the same in all three, so a
 * match is valid in all three.
 */
type EntrySuccess = 'parseResult' | 'boolean' | 'value';

/** The success return of an entry whose value comes out unchanged. */
function unchangedSuccessReturn(success: EntrySuccess, valueExpression: ts.Expression): ts.Statement {
    if (success === 'boolean') {
        return returnStatement(trueLiteral);
    }
    return returnStatement(success === 'value' ? valueExpression : undefinedExpression);
}

/** Whether a discriminant value can be used as a `switch` case label (strict-equality matchable as a literal). */
function isSwitchSafe(value: unknown): boolean {
    if (typeof value === 'number') {
        return !Number.isNaN(value);
    }
    return typeof value === 'string' || typeof value === 'bigint' || typeof value === 'boolean';
}

/**
 * Builds the statements that, when the surrounding shape check has matched, verify no extras at any strict/strip level
 * and only then run `successReturn`: each level's `extrasCheckStatements` routes an input with an unknown key to
 * `slowFallback`. When there are no strict/strip levels this is just `[successReturn]`.
 */
function buildSuccessWithExtrasCheck(
    strictLevels: readonly StrictLevel[],
    successReturn: ts.Statement,
    slowFallback: ts.Statement,
    state: State,
): ts.Statement[] {
    const statements: ts.Statement[] = [];
    for (const level of strictLevels) {
        statements.push(...extrasCheckStatements(level.fieldNames, level.valueExpression, slowFallback, state));
    }
    statements.push(successReturn);
    return statements;
}

type MemberPlan = { readonly shape: ts.Expression; readonly strictLevels: StrictLevel[] };

/**
 * Union fast path. Two forms, tried in order:
 *
 * Discriminated dispatch (every member an object sharing a literal key with distinct values): `switch` on the key —
 * O(1) to reach the matching member. A member's shape failing routes to the slow call, never to a sibling, so
 * under-matching shapes (members containing a `.default()`) are sound here.
 *
 * Sequential per-member blocks otherwise: `if (member_shape) <extras check + success>` per member, falling through
 * to the next member and finally the slow call — the runtime's first-match semantics. Fallthrough makes
 * under-matching shapes unsound (a later member would accept input the runtime resolves via an earlier member's
 * default), so the usable run of members stops at the first default-containing or unshapeable member; with no
 * leading run there's nothing to gain, and when the run covers every member without extras handling the caller's
 * cheaper OR-chain form (tryShape's `case 'union'` arm) is used instead.
 */
function tryEmitUnionShapeEntryBody(
    ir: Extract<IR, { kind: 'union' }>,
    valueExpression: ts.Expression,
    slowCall: ts.Statement,
    success: EntrySuccess,
    state: State,
): ts.Statement[] | undefined {
    const discriminator = findDiscriminator(ir);
    if (discriminator?.cases.every((entry) => isSwitchSafe(entry.value))) {
        // One transactional attempt for the whole switch: if any member turns out unshapeable, every plan's hoisted
        // helpers roll back rather than lingering as dead module code.
        const dispatchStatements = withShapeAttempt(state, () => {
            const plans: MemberPlan[] = [];
            for (const member of ir.members) {
                const memberStrictLevels: StrictLevel[] = [];
                const memberShape = tryShape(member, valueExpression, memberStrictLevels, state);
                if (memberShape === undefined) {
                    return undefined;
                }
                plans.push({ shape: memberShape, strictLevels: memberStrictLevels });
            }
            const successReturn = unchangedSuccessReturn(success, valueExpression);
            const clauses: ts.CaseOrDefaultClause[] = plans.map((plan, index) =>
                caseClause(literalExpression(discriminator.cases[index].value as string | number | bigint | boolean), [
                    ifStatement(
                        plan.shape,
                        buildSuccessWithExtrasCheck(plan.strictLevels, successReturn, slowCall, state),
                    ),
                    breakStatement(),
                ]),
            );
            // `value[key]` throws on null/undefined, and only objects can match, so guard the discriminant read.
            const objectGuard = binary(
                equals(typeofExpression(valueExpression), stringLiteral('object')),
                ts.SyntaxKind.AmpersandAmpersandToken,
                notEquals(valueExpression, nullExpression),
            );
            const dispatch = switchStatement(unknownAccess(valueExpression, stringLiteral(discriminator.key)), clauses);
            return [ifStatement(objectGuard, [dispatch]), slowCall];
        });
        if (dispatchStatements !== undefined) {
            return dispatchStatements;
        }
    }
    const marksBefore = state.shapeInexactMarks;
    const prefixPlans: (MemberPlan & { readonly tellsExtrasApart: boolean })[] = [];
    let sawCutoff = false;
    let sawHiddenStrip = false;
    for (const [index, member] of ir.members.entries()) {
        // Check for defaults BEFORE generating the member's shape: a default-containing member never participates
        // in the sequential form, and generating its shape first would hoist helpers that go dead when it's cut.
        if (containsReachableDefault(member, state, new Set())) {
            sawCutoff = true;
            break;
        }
        const hidesStrip = shapeHidesStrip(member, state) && competesWithLaterMember(ir, index, state);
        const plan = withShapeAttempt(state, () => {
            const verdict = hidesStrip ? tryVerdictShape(member, valueExpression, state) : undefined;
            if (verdict !== undefined) {
                return { shape: verdict, strictLevels: [], tellsExtrasApart: true };
            }
            const memberStrictLevels: StrictLevel[] = [];
            const memberShape = tryShape(member, valueExpression, memberStrictLevels, state);
            if (memberShape === undefined) {
                return undefined;
            }
            return { shape: memberShape, strictLevels: memberStrictLevels, tellsExtrasApart: false };
        });
        if (plan === undefined) {
            sawCutoff = true;
            break;
        }
        prefixPlans.push(plan);
        if (hidesStrip) {
            sawHiddenStrip = true;
            if (!plan.tellsExtrasApart) {
                sawCutoff = true;
                break;
            }
        }
    }
    if (
        prefixPlans.length === 0 ||
        (!sawCutoff && !sawHiddenStrip && prefixPlans.every((plan) => plan.strictLevels.length === 0))
    ) {
        state.shapeInexactMarks = marksBefore;
        return undefined;
    }
    // Members past a cutoff are left to the slow call, and a member whose shape matches but whose extras check fails
    // goes to the slow call without trying the later members the validator would still try.
    if (sawCutoff || sawHiddenStrip || prefixPlans.slice(0, -1).some((plan) => plan.strictLevels.length > 0)) {
        markShapeInexact(state);
    }
    const successReturn = unchangedSuccessReturn(success, valueExpression);
    const memberBlocks: ts.Statement[] = [];
    for (const plan of prefixPlans) {
        const successStatements = buildSuccessWithExtrasCheck(plan.strictLevels, successReturn, slowCall, state);
        if (!plan.tellsExtrasApart) {
            memberBlocks.push(ifStatement(plan.shape, successStatements));
            continue;
        }
        const verdict = freshIdentifier(state, 'verdict');
        memberBlocks.push(
            constStatement(verdict, typeUnion([booleanType, undefinedType]), plan.shape),
            ifStatement(verdict, successStatements),
            ifStatement(equals(verdict, undefinedExpression), [slowCall]),
        );
    }
    return [...memberBlocks, slowCall];
}

/**
 * Most optional fields the strip fold branches on. Each doubles the literals emitted, and the entry function must stay
 * small enough for the engine to inline it into `safeParse`, so later optional fields are assigned instead.
 */
const BRANCHED_OPTIONAL_LIMIT = 1;

/**
 * The strip fold's success: a static-key literal of the fields with absent defaults filled. An absent optional key must
 * stay absent, so the literal is picked by which of the first optional fields are present, keeping one allocation with
 * every key in place; optional fields past the limit are added only when present.
 */
function emitStripFoldSuccess(
    fields: readonly (readonly [string, FieldIR])[],
    defaultIdentifiers: ReadonlyMap<string, ts.Identifier>,
    valueExpression: ts.Expression,
    outputType: ts.TypeNode,
    success: EntrySuccess,
    state: State,
): ts.Statement[] {
    const successReturn = (expression: ts.Expression): ts.Statement =>
        returnStatement(success === 'value' ? castTo(expression, outputType) : successPayload(expression, outputType));
    const optionalNames = fields.filter(([, fieldIR]) => isFieldOptional(fieldIR)).map(([name]) => name);
    const branchedNames = optionalNames.slice(0, BRANCHED_OPTIONAL_LIMIT);
    const assignedNames = optionalNames.slice(BRANCHED_OPTIONAL_LIMIT);
    const fieldValue = (fieldName: string): ts.Expression => {
        const accessor = recordAccess(valueExpression, stringLiteral(fieldName));
        const defaultIdentifier = defaultIdentifiers.get(fieldName);
        if (defaultIdentifier === undefined) {
            return accessor;
        }
        return ternary(equals(accessor, undefinedExpression), defaultIdentifier, accessor);
    };
    const presence = (fieldName: string): ts.Expression =>
        binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, recordCast(valueExpression));
    const literalOf = (presentNames: ReadonlySet<string>): ts.Expression => {
        const props: Record<string, ts.Expression> = {};
        for (const [fieldName] of fields) {
            if (!optionalNames.includes(fieldName) || presentNames.has(fieldName)) {
                props[fieldName] = fieldValue(fieldName);
            }
        }
        return objectLiteral(props);
    };
    const branch = (index: number, presentNames: ReadonlySet<string>): ts.Expression => {
        if (index === branchedNames.length) {
            return literalOf(presentNames);
        }
        const fieldName = branchedNames[index];
        return ternary(
            presence(fieldName),
            branch(index + 1, new Set([...presentNames, fieldName])),
            branch(index + 1, presentNames),
        );
    };
    const branched = branch(0, new Set());
    const output = branchedNames.length === 0 ? branched : ts.factory.createParenthesizedExpression(branched);
    if (assignedNames.length === 0) {
        return [successReturn(output)];
    }
    const outIdentifier = freshIdentifier(state, 'out');
    const statements: ts.Statement[] = [constStatement(outIdentifier, recordType, output)];
    for (const fieldName of assignedNames) {
        statements.push(
            ifStatement(presence(fieldName), [assignOwnProperty(outIdentifier, fieldName, fieldValue(fieldName))]),
        );
    }
    statements.push(successReturn(outIdentifier));
    return statements;
}

/**
 * Fast path for a top-level object whose only modification is top-level `.default()` fields. The generic shape check
 * rejects an absent default field (`typeof undefined !== T`), forcing the default-firing case — the case the default
 * exists for — onto the slow for-in+switch path. Here an absent default passes (`value[k] === undefined || inner`)
 * and the defaults are applied inline on success via `{ ...value }` + per-absent-default assignment, only when at
 * least one default is actually absent (the all-present case returns `value` untouched).
 *
 * Returns undefined (caller falls back to the generic shape / slow path) unless EVERY field is fast-path-safe: no
 * prototype-name fields; no non-default field that modifies; and each default's inner is a non-modifying shape that
 * pushes no nested extras level (so the present case needs no slow handling either). A strict parent's own extras are
 * caught by the extras check below, but any nested strict/strip sibling's extras level makes the parent defer to the
 * generic path. Only top-level defaults are handled — nested defaults stay on the generic path (their absent case
 * correctly routes to slow, which applies them).
 */
function tryEmitDefaultObjectEntry(
    ir: Extract<IR, { kind: 'object' }>,
    valueExpression: ts.Expression,
    slowCall: ts.Statement,
    success: EntrySuccess,
    state: State,
): ts.Statement[] | undefined {
    const fields = Object.entries(ir.fields);
    // No `.default()` field means this lean path can't apply — it bails at `defaults.length === 0` below. Detect that
    // up front, before running `tryShape` over the fields: those calls hoist shape-helper functions as a side effect,
    // and the caller's generic `tryShape` pass re-hoists the live set, so a late bail would leave the dry run's set as
    // dead module code.
    if (!fields.some(([, fieldIR]) => fieldIR.kind === 'default')) {
        return undefined;
    }
    for (const [name] of fields) {
        if (PROTOTYPE_NAMES.has(name)) {
            return undefined;
        }
    }
    const strictLevels: StrictLevel[] = [];
    const defaults: { readonly key: string; readonly accessor: ts.Expression; readonly identifier: ts.Identifier }[] =
        [];
    // Gate with the spliced `isPlainObject` (as tryShape's object arm does), not a bespoke typeof + prototype
    // check — the latter accepts a plain-looking object whose own `constructor` is undefined, which the runtime
    // rejects. `isPlainObject` also subsumes the prototype/array guards, so no separate proto check is appended.
    let shape: ts.Expression = call(identifier('isPlainObject'), [valueExpression]);
    for (const [fieldName, fieldIR] of fields) {
        // A plain read, as in tryShape's object arm, so the field's checks narrow it.
        const accessor = elementAccess(valueExpression, stringLiteral(fieldName));
        if (fieldIR.kind === 'default') {
            // The present case is handled inline too, so the default's inner must be a simple non-modifying shape
            // that pushes no nested extras level.
            if (modifies(fieldIR.inner, state)) {
                return undefined;
            }
            const levelsBefore = strictLevels.length;
            const innerShape = tryShape(fieldIR.inner, accessor, strictLevels, state);
            if (innerShape === undefined || strictLevels.length !== levelsBefore) {
                return undefined;
            }
            shape = binary(
                shape,
                ts.SyntaxKind.AmpersandAmpersandToken,
                binary(equals(accessor, undefinedExpression), ts.SyntaxKind.BarBarToken, innerShape),
            );
            defaults.push({ key: fieldName, accessor, identifier: registerDefault(state, fieldIR.value) });
        } else {
            if (modifies(fieldIR, state)) {
                return undefined;
            }
            const fieldShape = tryShape(fieldIR, accessor, strictLevels, state);
            if (fieldShape === undefined || fieldShape === falseLiteral) {
                return undefined;
            }
            if (!isFieldOptional(fieldIR) && shapeMatchesUndefined(fieldIR)) {
                // Same presence guard as tryShape's object arm: a required field whose shape accepts undefined
                // must not treat an absent key as matching.
                shape = binary(
                    shape,
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, recordCast(valueExpression)),
                );
            }
            shape = binary(
                shape,
                ts.SyntaxKind.AmpersandAmpersandToken,
                fieldShapeWhenPresent(fieldIR, fieldName, valueExpression, fieldShape),
            );
        }
    }
    if (defaults.length === 0) {
        return undefined;
    }
    const outputType = emitType(ir);
    // Strip + default fold: emit the OUTER object as a static-key literal — its own unknown keys drop out by
    // construction, absent defaults fill inline, one allocation. A nested strict/strip sibling records an extras
    // level during the field walk that the literal rebuild can't honour, so defer the whole object to the generic
    // path (which validates nested extras correctly) rather than fast-folding it.
    if (ir.mode === 'strip') {
        if (strictLevels.length > 0) {
            return undefined;
        }
        if (success === 'boolean') {
            return [ifStatement(shape, [returnStatement(trueLiteral)]), slowCall];
        }
        const defaultIdentifiers = new Map(defaults.map((entry) => [entry.key, entry.identifier]));
        return [
            ifStatement(
                shape,
                emitStripFoldSuccess(fields, defaultIdentifiers, valueExpression, outputType, success, state),
            ),
            slowCall,
        ];
    }
    // A nested strict/strip sibling's extras level: defer the whole object to the generic path (as the strip branch
    // above does), rather than folding its extras check into this fast path. Only the outer strict level below stays.
    if (strictLevels.length > 0) {
        return undefined;
    }
    if (ir.mode === 'strict') {
        pushStrictLevel(strictLevels, ir.mode, { valueExpression, fieldNames: fields.map(([name]) => name) }, state);
    }
    if (success === 'boolean') {
        const successStatements = buildSuccessWithExtrasCheck(
            strictLevels,
            returnStatement(trueLiteral),
            slowCall,
            state,
        );
        return [ifStatement(shape, successStatements), slowCall];
    }
    // On success: if any default field is absent, clone the value and fill in the absent defaults; otherwise the
    // value is already complete, so return it untouched (no allocation on the all-present happy path).
    const outIdentifier = freshIdentifier(state, 'out');
    let anyAbsent: ts.Expression = equals(defaults[0].accessor, undefinedExpression);
    for (let index = 1; index < defaults.length; index++) {
        anyAbsent = binary(anyAbsent, ts.SyntaxKind.BarBarToken, equals(defaults[index].accessor, undefinedExpression));
    }
    const applyStatements: ts.Statement[] = [
        constStatement(
            outIdentifier,
            undefined,
            ts.factory.createObjectLiteralExpression(
                [ts.factory.createSpreadAssignment(recordCast(valueExpression))],
                false,
            ),
        ),
    ];
    for (const entry of defaults) {
        applyStatements.push(
            ifStatement(equals(entry.accessor, undefinedExpression), [
                assign(elementAccess(outIdentifier, stringLiteral(entry.key)), entry.identifier),
            ]),
        );
    }
    applyStatements.push(returnStatement(successPayload(outIdentifier, outputType)));
    const successReturn = block([ifStatement(anyAbsent, applyStatements), returnStatement(undefinedExpression)]);
    const successStatements = buildSuccessWithExtrasCheck(strictLevels, successReturn, slowCall, state);
    return [ifStatement(shape, successStatements), slowCall];
}

type OutputField = {
    readonly name: string;
    readonly local: ts.Identifier;
    readonly optional: boolean;
    readonly ir: FieldIR;
    readonly output?: ts.Expression;
};

/**
 * Whether shaping the IR reaches a ref. A ref's shape counts depth from the scope of the helper it sits in, which the
 * inline strip helpers don't set up, so they leave such fields to `tryShape`'s container arms.
 */
function reachesRef(ir: IR): boolean {
    switch (ir.kind) {
        case 'ref':
            return true;
        case 'default':
        case 'optional':
        case 'nullable':
        case 'refine':
            return reachesRef(ir.inner);
        case 'array':
        case 'set':
        case 'record':
            return reachesRef(ir.element);
        case 'map':
            return reachesRef(ir.key) || reachesRef(ir.value);
        case 'tuple':
            return ir.elements.some(reachesRef);
        case 'object':
            return Object.values(ir.fields).some(reachesRef);
        case 'union':
            return ir.members.some(reachesRef);
        case 'chain':
            return reachesRef(ir.from) || reachesRef(ir.to);
        default:
            return false;
    }
}

/**
 * Whether rebuilding the value walks a record of strip values. A record needs a second pass over its entries to find
 * extras, so a clean record is cheaper to confirm with the single-pass exact check and keep by reference.
 */
function reconstructsRecord(ir: FieldIR): boolean {
    if (!needsStripReconstruct(ir)) {
        return false;
    }
    switch (ir.kind) {
        case 'record':
            return true;
        case 'array':
        case 'set':
            return reconstructsRecord(ir.element);
        case 'tuple':
            return ir.elements.some(reconstructsRecord);
        case 'map':
            return reconstructsRecord(ir.key) || reconstructsRecord(ir.value);
        case 'object':
            return Object.values(ir.fields).some(reconstructsRecord);
        default:
            return false;
    }
}

/**
 * Statements that set `outputLocal` to the rebuilt field, or take the slow path when its full shape fails. Run only
 * after the exact check fails, and only for container kinds, so a rebuilt value is never `undefined`.
 */
function rebuildFieldStatements(
    fieldIR: FieldIR,
    fieldLocal: ts.Identifier,
    fieldShape: ts.Expression,
    outputLocal: ts.Identifier,
    slowCall: ts.Statement,
    state: State,
): ts.Statement[] {
    const rebuilt = reconstructStripValue(fieldIR, fieldLocal, state);
    // A ref's depth check reads the entry's `maxDepth`, so a field that reaches one stays inline.
    if (reachesRef(fieldIR)) {
        return [ifStatement(fieldShape, [assign(outputLocal, rebuilt)], [slowCall])];
    }
    // Outlined so the entry doesn't carry the field's shape check twice, which slowed clean input.
    const unknownType = ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
    const rebuildHelper = emitShapeHelper(
        state,
        'rebuildField',
        [{ name: fieldLocal, type: unknownType }],
        [ifStatement(fieldShape, [returnStatement(rebuilt)]), returnStatement(undefinedExpression)],
        unknownType,
    );
    return [
        assign(outputLocal, call(rebuildHelper, [fieldLocal])),
        ifStatement(equals(outputLocal, undefinedExpression), [slowCall]),
    ];
}

/**
 * The field's shape with every nested strip object's extras check kept, so a pass means the value needs no rebuild.
 * Undefined when the field can't be shaped that way. A failed exact check whose extras check failed falls through to
 * the rebuild rather than the slow path, so its strip levels leave the entry's shape check exact.
 */
function tryUnchangedShape(
    fieldIR: FieldIR,
    fieldLocal: ts.Identifier,
    state: State,
): { shape: ts.Expression; notesExtras: boolean } | undefined {
    const marksBefore = state.shapeInexactMarks;
    const notedBefore = state.notedExtrasChecks;
    state.reconstructingStrip = false;
    state.noteExtrasFailure = true;
    try {
        const shape = withShapeAttempt(state, () => tryShapeSelfContained(fieldIR, fieldLocal, state));
        return shape === undefined ? undefined : { shape, notesExtras: state.notedExtrasChecks > notedBefore };
    } finally {
        state.noteExtrasFailure = false;
        state.shapeInexactMarks = marksBefore;
    }
}

/**
 * The output value for one validated field. A reconstructable strip object is rebuilt as a static-key literal of its
 * fields (recursively), dropping unknown keys by construction (the extras check `tryShape` suppressed for it).
 * Containers holding one (arrays, tuples, records, Sets, Maps) are rebuilt too; anything else is kept by reference.
 */
function reconstructStripValue(ir: FieldIR, access: ts.Expression, state: State): ts.Expression {
    if (ir.kind === 'array' && needsStripReconstruct(ir.element)) {
        const element = freshIdentifier(state, 'el');
        const elementArrayType = ts.factory.createArrayTypeNode(
            ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
        );
        const callback = ts.factory.createArrowFunction(
            undefined,
            undefined,
            [ts.factory.createParameterDeclaration(undefined, undefined, element, undefined, undefined)],
            undefined,
            ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
            reconstructStripValue(ir.element, element, state),
        );
        return call(property(castTo(access, elementArrayType), 'map'), [callback]);
    }
    if (ir.kind === 'tuple' && needsStripReconstruct(ir)) {
        const tupleAccess = castTo(
            access,
            ts.factory.createArrayTypeNode(ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)),
        );
        const elements = ir.elements.map((element, index) =>
            reconstructStripValue(element, elementAccess(tupleAccess, numericLiteral(index)), state),
        );
        return ts.factory.createArrayLiteralExpression(elements, false);
    }
    if (ir.kind === 'record' && needsStripReconstruct(ir.element)) {
        const recordParameter = freshIdentifier(state, 'rec');
        const outIdentifier = freshIdentifier(state, 'out');
        const keyIdentifier = freshIdentifier(state, 'k');
        const elementIdentifier = freshIdentifier(state, 'el');
        const valueIdentifier = freshIdentifier(state, 'v');
        const elementIR = ir.element;
        const leafStripObject =
            elementIR.kind === 'object' &&
            isReconstructableStripObject(elementIR) &&
            !Object.values(elementIR.fields).some(needsStripReconstruct);
        let bodyStatements: ts.Statement[];
        if (leafStripObject) {
            const extrasHelper = emitExtrasHelper(state, {
                valueExpression: elementIdentifier,
                fieldNames: Object.keys(elementIR.fields),
            });
            const outType = ts.factory.createUnionTypeNode([
                recordType,
                ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
            ]);
            bodyStatements = [
                letStatement(outIdentifier, outType, undefinedExpression),
                forIn(keyIdentifier, recordParameter, [
                    constStatement(elementIdentifier, undefined, elementAccess(recordParameter, keyIdentifier)),
                    ifStatement(not(call(extrasHelper, [recordCast(elementIdentifier)])), [
                        // The copy starts from every entry, so the clean entries already walked past are kept.
                        ifStatement(equals(outIdentifier, undefinedExpression), [
                            assign(
                                outIdentifier,
                                ts.factory.createObjectLiteralExpression(
                                    [ts.factory.createSpreadAssignment(recordParameter)],
                                    false,
                                ),
                            ),
                        ]),
                        constStatement(
                            valueIdentifier,
                            undefined,
                            reconstructStripValue(elementIR, elementIdentifier, state),
                        ),
                        assignOwnPropertyDynamic(outIdentifier, keyIdentifier, valueIdentifier),
                    ]),
                ]),
                returnStatement(ternary(equals(outIdentifier, undefinedExpression), recordParameter, outIdentifier)),
            ];
        } else {
            bodyStatements = [
                // Spread first, as the runtime does, so the copy keeps the record's symbol keys.
                constStatement(
                    outIdentifier,
                    recordType,
                    ts.factory.createObjectLiteralExpression(
                        [ts.factory.createSpreadAssignment(recordParameter)],
                        false,
                    ),
                ),
                forIn(keyIdentifier, recordParameter, [
                    constStatement(elementIdentifier, undefined, elementAccess(recordParameter, keyIdentifier)),
                    constStatement(
                        valueIdentifier,
                        undefined,
                        reconstructStripValue(elementIR, elementIdentifier, state),
                    ),
                    assignOwnPropertyDynamic(outIdentifier, keyIdentifier, valueIdentifier),
                ]),
                returnStatement(outIdentifier),
            ];
        }
        const helperName = emitShapeHelper(
            state,
            'stripRecord',
            [{ name: recordParameter, type: recordType }],
            bodyStatements,
            recordType,
        );
        return call(helperName, [castTo(access, recordType)]);
    }
    if (ir.kind === 'set' && needsStripReconstruct(ir.element)) {
        const setType = ts.factory.createTypeReferenceNode('Set', [
            ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
        ]);
        const setParameter = freshIdentifier(state, 's');
        const element = freshIdentifier(state, 'el');
        const outIdentifier = freshIdentifier(state, 'out');
        const helperName = emitShapeHelper(
            state,
            'stripSet',
            [{ name: setParameter, type: setType }],
            [
                constStatement(
                    outIdentifier,
                    undefined,
                    ts.factory.createNewExpression(identifier('Set'), undefined, []),
                ),
                forOf(element, setParameter, [
                    expressionStatement(
                        call(property(outIdentifier, 'add'), [reconstructStripValue(ir.element, element, state)]),
                    ),
                ]),
                returnStatement(outIdentifier),
            ],
            setType,
        );
        return call(helperName, [castTo(access, setType)]);
    }
    if (ir.kind === 'map' && needsStripReconstruct(ir)) {
        const unknown = () => ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
        const mapType = ts.factory.createTypeReferenceNode('Map', [unknown(), unknown()]);
        const mapParameter = freshIdentifier(state, 'm');
        const entryParameter = freshIdentifier(state, 'entry');
        const keyLocal = freshIdentifier(state, 'mk');
        const valueLocal = freshIdentifier(state, 'mv');
        const outIdentifier = freshIdentifier(state, 'out');
        const helperName = emitShapeHelper(
            state,
            'stripMap',
            [{ name: mapParameter, type: mapType }],
            [
                constStatement(
                    outIdentifier,
                    undefined,
                    ts.factory.createNewExpression(identifier('Map'), undefined, []),
                ),
                forOf(entryParameter, mapParameter, [
                    constStatement(keyLocal, undefined, elementAccess(entryParameter, numericLiteral(0))),
                    constStatement(valueLocal, undefined, elementAccess(entryParameter, numericLiteral(1))),
                    expressionStatement(
                        call(property(outIdentifier, 'set'), [
                            reconstructStripValue(ir.key, keyLocal, state),
                            reconstructStripValue(ir.value, valueLocal, state),
                        ]),
                    ),
                ]),
                returnStatement(outIdentifier),
            ],
            mapType,
        );
        return call(helperName, [castTo(access, mapType)]);
    }
    if (ir.kind !== 'object' || !isReconstructableStripObject(ir)) {
        return access;
    }
    const entries = Object.entries(ir.fields);
    const optionalEntries = entries.filter(([, sub]) => isFieldOptional(sub));
    if (optionalEntries.length > 0) {
        const objectParameter = freshIdentifier(state, 'obj');
        const outIdentifier = freshIdentifier(state, 'out');
        const requiredProps: Record<string, ts.Expression> = {};
        for (const [name, sub] of entries) {
            if (!isFieldOptional(sub)) {
                requiredProps[name] = reconstructStripValue(
                    sub,
                    recordAccess(objectParameter, stringLiteral(name)),
                    state,
                );
            }
        }
        const helperName = emitShapeHelper(
            state,
            'stripObject',
            [{ name: objectParameter, type: recordType }],
            [
                constStatement(outIdentifier, recordType, objectLiteral(requiredProps)),
                ...optionalEntries.map(([name, sub]) =>
                    ifStatement(binary(stringLiteral(name), ts.SyntaxKind.InKeyword, recordCast(objectParameter)), [
                        assignOwnProperty(
                            outIdentifier,
                            name,
                            reconstructStripValue(sub, recordAccess(objectParameter, stringLiteral(name)), state),
                        ),
                    ]),
                ),
                returnStatement(outIdentifier),
            ],
            recordType,
        );
        return call(helperName, [castTo(access, recordType)]);
    }
    const props: Record<string, ts.Expression> = {};
    for (const [name, sub] of entries) {
        props[name] = reconstructStripValue(sub, recordAccess(access, stringLiteral(name)), state);
    }
    return objectLiteral(props);
}

/**
 * Strip-mode success: build the output from validated field locals rather than returning the original. Required keys
 * form a static-key literal; optionals are written only when present (`"k" in value`). Nested strip objects are
 * rebuilt via {@linkcode reconstructStripValue}.
 */
function emitStripSuccess(
    outputFields: readonly OutputField[],
    valueExpression: ts.Expression,
    outputType: ts.TypeNode,
    success: EntrySuccess,
    state: State,
): ts.Statement {
    const successReturn = (expression: ts.Expression): ts.Statement =>
        returnStatement(success === 'value' ? castTo(expression, outputType) : successPayload(expression, outputType));
    const requiredProps: Record<string, ts.Expression> = {};
    const optionalFields: OutputField[] = [];
    for (const field of outputFields) {
        if (field.optional) {
            optionalFields.push(field);
        } else {
            requiredProps[field.name] = field.output ?? reconstructStripValue(field.ir, field.local, state);
        }
    }
    if (optionalFields.length === 0) {
        return successReturn(objectLiteral(requiredProps));
    }
    const outIdentifier = freshIdentifier(state, 'out');
    const statements: ts.Statement[] = [constStatement(outIdentifier, recordType, objectLiteral(requiredProps))];
    for (const field of optionalFields) {
        statements.push(
            ifStatement(binary(stringLiteral(field.name), ts.SyntaxKind.InKeyword, recordCast(valueExpression)), [
                assignOwnProperty(
                    outIdentifier,
                    field.name,
                    field.output ?? reconstructStripValue(field.ir, field.local, state),
                ),
            ]),
        );
    }
    statements.push(successReturn(outIdentifier));
    return block(statements);
}

/**
 * Element kinds whose `tryShape` predicate is a single self-contained expression: no hoisted helper, recursive ref,
 * or strict/strip level. Only a container of these is eligible for element-loop inlining below.
 */
const INLINE_ELEMENT_KINDS: ReadonlySet<IR['kind']> = new Set<IR['kind']>([
    'string',
    'number',
    'boolean',
    'bigint',
    'literal',
    'enum',
    'null',
    'undefined',
    'symbol',
    'unknown',
    'never',
    'date',
    'duration',
    'instant',
    'plainDate',
    'plainDateTime',
    'plainMonthDay',
    'plainTime',
    'plainYearMonth',
    'zonedDateTime',
]);

/** Whether an element/key/value IR can inline as a single leaf predicate: an inline-eligible kind that doesn't modify. */
function isInlineEligibleKind(ir: IR, state: State): boolean {
    return INLINE_ELEMENT_KINDS.has(ir.kind) && !modifies(ir, state);
}

/** The leaf predicate for a container element, or undefined when the element isn't inline-eligible. */
function inlineElementShape(elementIR: IR, elementLocal: ts.Identifier, state: State): ts.Expression | undefined {
    if (!isInlineEligibleKind(elementIR, state)) {
        return undefined;
    }
    const subLevels: StrictLevel[] = [];
    const shape = tryShape(elementIR, elementLocal, subLevels, state);
    if (shape === undefined || subLevels.length !== 0) {
        return undefined;
    }
    return shape;
}

/**
 * Statement-form inline of a required collection field's element check: the container guard followed by an element
 * loop routing a failing element to `slowCall`, replacing the helper-call form `Array.isArray(x) && _shapeArrayN(x)`.
 * In a wide entry V8 won't inline the per-container helper (its inline budget is spent on the big entry), so that
 * call is a real per-parse cost the inline loop removes. Only for array/set/map/record whose element (and map key)
 * is an inline-eligible leaf with no size checks: a leaf hoists no helper, so no dedup is lost. Returns undefined
 * otherwise, so the caller keeps the helper-call form. Lazy/ref elements are recursive and never inline.
 */
function tryEmitInlineCollectionCheck(
    fieldIR: FieldIR,
    fieldLocal: ts.Identifier,
    slowCall: ts.Statement,
    state: State,
): ts.Statement[] | undefined {
    // array/set/map carry size checks the loop can't honour (record has none); bail so the caller keeps the helper.
    if ((fieldIR.kind === 'array' || fieldIR.kind === 'set' || fieldIR.kind === 'map') && fieldIR.checks.length > 0) {
        return undefined;
    }
    switch (fieldIR.kind) {
        case 'array': {
            const elementLocal = freshIdentifier(state, 'el');
            const elementShape = inlineElementShape(fieldIR.element, elementLocal, state);
            if (elementShape === undefined) {
                return undefined;
            }
            const indexIdentifier = freshIdentifier(state, 'i');
            const loop = ts.factory.createForStatement(
                ts.factory.createVariableDeclarationList(
                    [ts.factory.createVariableDeclaration(indexIdentifier, undefined, undefined, numericLiteral(0))],
                    ts.NodeFlags.Let,
                ),
                binary(indexIdentifier, ts.SyntaxKind.LessThanToken, property(fieldLocal, 'length')),
                ts.factory.createPostfixUnaryExpression(indexIdentifier, ts.SyntaxKind.PlusPlusToken),
                block([
                    constStatement(elementLocal, undefined, elementAccess(fieldLocal, indexIdentifier)),
                    ifStatement(not(elementShape), [slowCall]),
                ]),
            );
            return [ifStatement(not(call(property(identifier('Array'), 'isArray'), [fieldLocal])), [slowCall]), loop];
        }
        case 'set': {
            const elementLocal = freshIdentifier(state, 'el');
            const elementShape = inlineElementShape(fieldIR.element, elementLocal, state);
            if (elementShape === undefined) {
                return undefined;
            }
            return [
                ifStatement(not(instanceOf(fieldLocal, identifier('Set'))), [slowCall]),
                forOf(elementLocal, fieldLocal, [ifStatement(not(elementShape), [slowCall])]),
            ];
        }
        case 'map': {
            // Check both kinds before shaping so an ineligible value doesn't waste tryShape on the key.
            if (!isInlineEligibleKind(fieldIR.key, state) || !isInlineEligibleKind(fieldIR.value, state)) {
                return undefined;
            }
            const keyLocal = freshIdentifier(state, 'mk');
            const valueLocal = freshIdentifier(state, 'mv');
            const keyShape = inlineElementShape(fieldIR.key, keyLocal, state);
            const valueShape = inlineElementShape(fieldIR.value, valueLocal, state);
            if (keyShape === undefined || valueShape === undefined) {
                return undefined;
            }
            const entryLocal = freshIdentifier(state, 'entry');
            return [
                ifStatement(not(instanceOf(fieldLocal, identifier('Map'))), [slowCall]),
                forOf(entryLocal, fieldLocal, [
                    constStatement(keyLocal, undefined, elementAccess(entryLocal, numericLiteral(0))),
                    constStatement(valueLocal, undefined, elementAccess(entryLocal, numericLiteral(1))),
                    ifStatement(not(keyShape), [slowCall]),
                    ifStatement(not(valueShape), [slowCall]),
                ]),
            ];
        }
        case 'record': {
            const elementLocal = freshIdentifier(state, 'el');
            const elementShape = inlineElementShape(fieldIR.element, elementLocal, state);
            if (elementShape === undefined) {
                return undefined;
            }
            const keyIdentifier = freshIdentifier(state, 'k');
            return [
                ifStatement(not(call(identifier('isPlainObject'), [fieldLocal])), [slowCall]),
                forIn(keyIdentifier, fieldLocal, [
                    constStatement(elementLocal, undefined, elementAccess(fieldLocal, keyIdentifier)),
                    ifStatement(not(elementShape), [slowCall]),
                ]),
            ];
        }
        default:
            return undefined;
    }
}

/**
 * Statement-form array validation and stripping for a required array field whose element is a reconstructable leaf
 * strip object with optional fields. Validates variables and extras in one pass and returns the original array when
 * every element is clean.
 */
function tryEmitInlineArrayStrip(
    fieldIR: Extract<FieldIR, { kind: 'array' }>,
    fieldLocal: ts.Identifier,
    slowCall: ts.Statement,
    state: State,
): { readonly statements: ts.Statement[]; readonly output: ts.Expression } | undefined {
    if (reachesRef(fieldIR)) {
        return undefined;
    }
    if (fieldIR.checks.length > 0) {
        return undefined;
    }
    const elementIR = fieldIR.element;
    if (
        elementIR.kind !== 'object' ||
        !isReconstructableStripObject(elementIR) ||
        !Object.values(elementIR.fields).some(isFieldOptional) ||
        Object.values(elementIR.fields).some(needsStripReconstruct)
    ) {
        return undefined;
    }
    const arrayType = ts.factory.createArrayTypeNode(ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword));
    const elementLocal = freshIdentifier(state, 'el');
    const subLevels: StrictLevel[] = [];
    state.reconstructingStrip = true;
    const elementShape = tryShape(elementIR, elementLocal, subLevels, state);
    state.reconstructingStrip = false;
    if (elementShape === undefined || subLevels.length > 0) {
        return undefined;
    }
    const extrasHelper = emitExtrasHelper(state, {
        valueExpression: elementLocal,
        fieldNames: Object.keys(elementIR.fields),
    });
    const arrayLoop = (
        arrayParameter: ts.Identifier,
        statements: (indexIdentifier: ts.Identifier) => ts.Statement[],
    ): ts.ForStatement => {
        const indexIdentifier = freshIdentifier(state, 'i');
        return ts.factory.createForStatement(
            ts.factory.createVariableDeclarationList(
                [ts.factory.createVariableDeclaration(indexIdentifier, undefined, undefined, numericLiteral(0))],
                ts.NodeFlags.Let,
            ),
            binary(indexIdentifier, ts.SyntaxKind.LessThanToken, property(arrayParameter, 'length')),
            ts.factory.createPostfixUnaryExpression(indexIdentifier, ts.SyntaxKind.PlusPlusToken),
            block(statements(indexIdentifier)),
        );
    };
    const rebuildArrayParameter = freshIdentifier(state, 'arr');
    const rebuildElement = freshIdentifier(state, 'el');
    const rebuildOut = freshIdentifier(state, 'out');
    const rebuildHelper = emitShapeHelper(
        state,
        'stripArrayRebuild',
        [{ name: rebuildArrayParameter, type: arrayType }],
        [
            constStatement(
                rebuildOut,
                undefined,
                ts.factory.createNewExpression(identifier('Array'), undefined, [
                    property(rebuildArrayParameter, 'length'),
                ]),
            ),
            arrayLoop(rebuildArrayParameter, (indexIdentifier) => [
                constStatement(rebuildElement, undefined, elementAccess(rebuildArrayParameter, indexIdentifier)),
                assign(
                    elementAccess(rebuildOut, indexIdentifier),
                    ternary(
                        call(extrasHelper, [recordCast(rebuildElement)]),
                        rebuildElement,
                        reconstructStripValue(elementIR, rebuildElement, state),
                    ),
                ),
            ]),
            returnStatement(rebuildOut),
        ],
        arrayType,
    );
    const arrayParameter = freshIdentifier(state, 'arr');
    const needsRebuildIdentifier = freshIdentifier(state, 'needsRebuild');
    const helperName = emitShapeHelper(
        state,
        'stripArray',
        [{ name: arrayParameter, type: arrayType }],
        [
            letStatement(
                needsRebuildIdentifier,
                ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
                falseLiteral,
            ),
            arrayLoop(arrayParameter, (indexIdentifier) => [
                constStatement(elementLocal, undefined, elementAccess(arrayParameter, indexIdentifier)),
                ifStatement(not(elementShape), [returnStatement(undefinedExpression)]),
                ifStatement(not(call(extrasHelper, [recordCast(elementLocal)])), [
                    assign(needsRebuildIdentifier, trueLiteral),
                ]),
            ]),
            returnStatement(
                ternary(
                    needsRebuildIdentifier,
                    // The rebuild is a plain Array; the slow path copies a subclass the way the runtime does.
                    ternary(
                        hasPlainConstructor(arrayParameter, 'Array'),
                        call(rebuildHelper, [castTo(arrayParameter, arrayType)]),
                        undefinedExpression,
                    ),
                    arrayParameter,
                ),
            ),
        ],
        ts.factory.createUnionTypeNode([arrayType, ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword)]),
    );
    const outputLocal = freshIdentifier(state, 'fieldOut');
    return {
        statements: [
            ifStatement(not(call(property(identifier('Array'), 'isArray'), [fieldLocal])), [slowCall]),
            constStatement(outputLocal, undefined, call(helperName, [castTo(fieldLocal, arrayType)])),
            ifStatement(equals(outputLocal, undefinedExpression), [slowCall]),
        ],
        output: outputLocal,
    };
}

interface StripMemberShape {
    /** True if the member accepts the value and it can be rebuilt here. */
    readonly shape: ts.Expression;
    /** Whether `shape` is undefined for a value that the member accepts but that cannot be rebuilt here. */
    readonly tellsExtrasApart: boolean;
}

/** Whether a rebuild of `ir` reaches a container that a subclass can stand in for (see `hasPlainConstructor`). */
function rebuildsPlainContainer(ir: IR, state: State): boolean {
    const matches = (node: IR) => node.kind === 'set' || node.kind === 'map' || node.kind === 'tuple';
    return needsStripReconstruct(ir) && containsReachable(ir, matches, state, new Set());
}

/** The shapes of each member. Undefined if a member has none. */
function stripUnionMemberShapes(
    ir: Extract<FieldIR, { kind: 'union' }>,
    valueExpression: ts.Expression,
    state: State,
): StripMemberShape[] | undefined {
    const memberShapes: StripMemberShape[] = [];
    for (const [index, member] of ir.members.entries()) {
        const marksBefore = state.shapeInexactMarks;
        state.reconstructingStrip = true;
        const verdict = tryVerdictShape(member, valueExpression, state);
        state.reconstructingStrip = true;
        const shape = verdict ?? tryShapeSelfContained(member, valueExpression, state);
        state.reconstructingStrip = false;
        const inexact = state.shapeInexactMarks !== marksBefore || rebuildsPlainContainer(member, state);
        const tellsExtrasApart = inexact && competesWithLaterMember(ir, index, state);
        if (shape === undefined || (tellsExtrasApart && verdict === undefined)) {
            return undefined;
        }
        memberShapes.push({ shape, tellsExtrasApart });
    }

    return memberShapes;
}

/**
 * Statement-form union validation and stripping for a required union field with reconstructable members. Members are
 * tested in order with reconstruction active, so strip members accept extras and the first matching member is rebuilt.
 */
function tryEmitInlineUnionStrip(
    fieldIR: Extract<FieldIR, { kind: 'union' }>,
    fieldLocal: ts.Identifier,
    slowCall: ts.Statement,
    success: EntrySuccess,
    state: State,
): { readonly statements: ts.Statement[]; readonly output?: ts.Expression } | undefined {
    if (!fieldIR.members.some(needsStripReconstruct)) {
        return undefined;
    }
    // A member with a reachable default fails its shape where the runtime matches it and fills the default, so a later
    // member would win instead. Same guard as `tryShape`'s union arm.
    if (fieldIR.members.some((member) => containsReachableDefault(member, state, new Set()))) {
        return undefined;
    }
    const memberShapes = withShapeAttempt(state, () => stripUnionMemberShapes(fieldIR, fieldLocal, state));
    if (memberShapes === undefined) {
        return undefined;
    }
    if (success === 'boolean' && !memberShapes.some(({ tellsExtrasApart }) => tellsExtrasApart)) {
        return { statements: [ifStatement(not(anyOf(memberShapes.map(({ shape }) => shape))), [slowCall])] };
    }
    const outputLocal = freshIdentifier(state, 'fieldOut');
    let chain: ts.Statement = slowCall;
    for (const [index, { shape, tellsExtrasApart }] of [...memberShapes.entries()].reverse()) {
        const onMatch =
            success === 'boolean'
                ? []
                : [assign(outputLocal, reconstructStripValue(fieldIR.members[index], fieldLocal, state))];
        if (!tellsExtrasApart) {
            chain = ts.factory.createIfStatement(shape, block(onMatch), chain);
            continue;
        }
        const verdict = freshIdentifier(state, 'verdict');
        const onMismatch = ts.factory.createIfStatement(equals(verdict, undefinedExpression), block([slowCall]), chain);
        chain = block([
            constStatement(verdict, typeUnion([booleanType, undefinedType]), shape),
            ts.factory.createIfStatement(verdict, block(onMatch), onMismatch),
        ]);
    }
    if (success === 'boolean') {
        return { statements: [chain] };
    }
    return {
        statements: [
            letStatement(
                outputLocal,
                ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
                undefinedExpression,
            ),
            chain,
        ],
        output: outputLocal,
    };
}

/**
 * Statement-form Set validation and stripping for a required Set field whose element is a reconstructable leaf strip
 * object. Returns the original Set when every element is clean and a rebuilt Set only when stripping is needed.
 */
function tryEmitInlineSetStrip(
    fieldIR: Extract<FieldIR, { kind: 'set' }>,
    fieldLocal: ts.Identifier,
    slowCall: ts.Statement,
    state: State,
): { readonly statements: ts.Statement[]; readonly output: ts.Expression } | undefined {
    if (reachesRef(fieldIR)) {
        return undefined;
    }
    if (fieldIR.checks.length > 0) {
        return undefined;
    }
    const elementIR = fieldIR.element;
    if (
        elementIR.kind !== 'object' ||
        !isReconstructableStripObject(elementIR) ||
        Object.values(elementIR.fields).some(needsStripReconstruct)
    ) {
        return undefined;
    }
    const setType = ts.factory.createTypeReferenceNode('Set', [
        ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
    ]);
    const elementLocal = freshIdentifier(state, 'el');
    const subLevels: StrictLevel[] = [];
    state.reconstructingStrip = true;
    const elementShape = tryShape(elementIR, elementLocal, subLevels, state);
    state.reconstructingStrip = false;
    if (elementShape === undefined || subLevels.length > 0) {
        return undefined;
    }
    const extrasHelper = emitExtrasHelper(state, {
        valueExpression: elementLocal,
        fieldNames: Object.keys(elementIR.fields),
    });
    const rebuildSetParameter = freshIdentifier(state, 's');
    const rebuildElement = freshIdentifier(state, 'el');
    const rebuildOut = freshIdentifier(state, 'out');
    const rebuildHelper = emitShapeHelper(
        state,
        'stripSetRebuild',
        [{ name: rebuildSetParameter, type: setType }],
        [
            constStatement(rebuildOut, undefined, ts.factory.createNewExpression(identifier('Set'), undefined, [])),
            forOf(rebuildElement, rebuildSetParameter, [
                expressionStatement(
                    call(property(rebuildOut, 'add'), [
                        ternary(
                            call(extrasHelper, [recordCast(rebuildElement)]),
                            rebuildElement,
                            reconstructStripValue(elementIR, rebuildElement, state),
                        ),
                    ]),
                ),
            ]),
            returnStatement(rebuildOut),
        ],
        setType,
    );
    const setParameter = freshIdentifier(state, 's');
    const needsRebuildIdentifier = freshIdentifier(state, 'needsRebuild');
    const helperName = emitShapeHelper(
        state,
        'stripSet',
        [{ name: setParameter, type: setType }],
        [
            letStatement(
                needsRebuildIdentifier,
                ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
                falseLiteral,
            ),
            forOf(elementLocal, setParameter, [
                ifStatement(not(elementShape), [returnStatement(undefinedExpression)]),
                ifStatement(not(call(extrasHelper, [recordCast(elementLocal)])), [
                    assign(needsRebuildIdentifier, trueLiteral),
                ]),
            ]),
            returnStatement(
                ternary(needsRebuildIdentifier, call(rebuildHelper, [castTo(setParameter, setType)]), setParameter),
            ),
        ],
        ts.factory.createUnionTypeNode([setType, ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword)]),
    );
    const outputLocal = freshIdentifier(state, 'fieldOut');
    return {
        statements: [
            ifStatement(not(instanceOf(fieldLocal, identifier('Set'))), [slowCall]),
            constStatement(outputLocal, undefined, call(helperName, [castTo(fieldLocal, setType)])),
            ifStatement(equals(outputLocal, undefinedExpression), [slowCall]),
        ],
        output: outputLocal,
    };
}

/**
 * Statement-form Map validation and stripping for a required Map field whose key and/or value needs stripping.
 * Supports leaf reconstructable strip objects and inline-eligible leaves; returns the original Map when clean.
 */
function tryEmitInlineMapStrip(
    fieldIR: Extract<FieldIR, { kind: 'map' }>,
    fieldLocal: ts.Identifier,
    slowCall: ts.Statement,
    state: State,
): { readonly statements: ts.Statement[]; readonly output: ts.Expression } | undefined {
    if (reachesRef(fieldIR)) {
        return undefined;
    }
    if (fieldIR.checks.length > 0) {
        return undefined;
    }
    const keyNeeds = needsStripReconstruct(fieldIR.key);
    const valueNeeds = needsStripReconstruct(fieldIR.value);
    if (!keyNeeds && !valueNeeds) {
        return undefined;
    }
    const unknown = () => ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
    const mapType = ts.factory.createTypeReferenceNode('Map', [unknown(), unknown()]);
    const keyLocal = freshIdentifier(state, 'mk');
    const valueLocal = freshIdentifier(state, 'mv');
    const leafStrip = (ir: FieldIR): ir is Extract<FieldIR, { kind: 'object' }> =>
        ir.kind === 'object' &&
        isReconstructableStripObject(ir) &&
        !Object.values(ir.fields).some(needsStripReconstruct);
    const buildSide = (
        ir: FieldIR,
        local: ts.Identifier,
        needs: boolean,
    ): { shape: ts.Expression; extras?: ts.Identifier } | undefined => {
        if (!needs) {
            const shape = inlineElementShape(ir, local, state);
            return shape === undefined ? undefined : { shape };
        }
        if (!leafStrip(ir)) {
            return undefined;
        }
        const levels: StrictLevel[] = [];
        state.reconstructingStrip = true;
        const shape = tryShape(ir, local, levels, state);
        state.reconstructingStrip = false;
        if (shape === undefined || levels.length > 0) {
            return undefined;
        }
        const extras = emitExtrasHelper(state, {
            valueExpression: local,
            fieldNames: Object.keys(ir.fields),
        });
        return { shape, extras };
    };
    const keySide = buildSide(fieldIR.key, keyLocal, keyNeeds);
    const valueSide = buildSide(fieldIR.value, valueLocal, valueNeeds);
    if (keySide === undefined || valueSide === undefined) {
        return undefined;
    }
    const keyPasses = (): boolean => true;
    void keyPasses;
    const needsFlag = freshIdentifier(state, 'needsRebuild');
    const entryLocal = freshIdentifier(state, 'entry');
    const mapParameter = freshIdentifier(state, 'm');
    const checks: ts.Statement[] = [
        ifStatement(not(keySide.shape), [returnStatement(undefinedExpression)]),
        ifStatement(not(valueSide.shape), [returnStatement(undefinedExpression)]),
    ];
    if (keySide.extras !== undefined) {
        checks.push(ifStatement(not(call(keySide.extras, [recordCast(keyLocal)])), [assign(needsFlag, trueLiteral)]));
    }
    if (valueSide.extras !== undefined) {
        checks.push(
            ifStatement(not(call(valueSide.extras, [recordCast(valueLocal)])), [assign(needsFlag, trueLiteral)]),
        );
    }
    const rebuildParameter = freshIdentifier(state, 'm');
    const rebuildEntry = freshIdentifier(state, 'entry');
    const rebuildKey = freshIdentifier(state, 'mk');
    const rebuildValue = freshIdentifier(state, 'mv');
    const rebuildOut = freshIdentifier(state, 'out');
    const outKey = keyNeeds
        ? ternary(
              call(keySide.extras as ts.Identifier, [recordCast(rebuildKey)]),
              rebuildKey,
              reconstructStripValue(fieldIR.key, rebuildKey, state),
          )
        : rebuildKey;
    const outValue = valueNeeds
        ? ternary(
              call(valueSide.extras as ts.Identifier, [recordCast(rebuildValue)]),
              rebuildValue,
              reconstructStripValue(fieldIR.value, rebuildValue, state),
          )
        : rebuildValue;
    const rebuildHelper = emitShapeHelper(
        state,
        'stripMapRebuild',
        [{ name: rebuildParameter, type: mapType }],
        [
            constStatement(rebuildOut, undefined, ts.factory.createNewExpression(identifier('Map'), undefined, [])),
            forOf(rebuildEntry, rebuildParameter, [
                constStatement(rebuildKey, undefined, elementAccess(rebuildEntry, numericLiteral(0))),
                constStatement(rebuildValue, undefined, elementAccess(rebuildEntry, numericLiteral(1))),
                expressionStatement(call(property(rebuildOut, 'set'), [outKey, outValue])),
            ]),
            returnStatement(rebuildOut),
        ],
        mapType,
    );
    const helperName = emitShapeHelper(
        state,
        'stripMap',
        [{ name: mapParameter, type: mapType }],
        [
            letStatement(needsFlag, ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword), falseLiteral),
            forOf(entryLocal, mapParameter, [
                constStatement(keyLocal, undefined, elementAccess(entryLocal, numericLiteral(0))),
                constStatement(valueLocal, undefined, elementAccess(entryLocal, numericLiteral(1))),
                ...checks,
            ]),
            returnStatement(ternary(needsFlag, call(rebuildHelper, [castTo(mapParameter, mapType)]), mapParameter)),
        ],
        ts.factory.createUnionTypeNode([mapType, ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword)]),
    );
    const outputLocal = freshIdentifier(state, 'fieldOut');
    return {
        statements: [
            ifStatement(not(instanceOf(fieldLocal, identifier('Map'))), [slowCall]),
            constStatement(outputLocal, undefined, call(helperName, [castTo(fieldLocal, mapType)])),
            ifStatement(equals(outputLocal, undefinedExpression), [slowCall]),
        ],
        output: outputLocal,
    };
}

/**
 * Statement-form record validation and stripping for a required record field whose element is a reconstructable
 * leaf strip object. One helper validates every element and rebuilds only elements with unknown keys, returning the
 * original record when nothing changed. Returns undefined when the record doesn't meet those restrictions.
 */
function tryEmitInlineRecordStrip(
    fieldIR: Extract<FieldIR, { kind: 'record' }>,
    fieldLocal: ts.Identifier,
    slowCall: ts.Statement,
    state: State,
): { readonly statements: ts.Statement[]; readonly output: ts.Expression } | undefined {
    if (reachesRef(fieldIR)) {
        return undefined;
    }
    const elementIR = fieldIR.element;
    if (
        elementIR.kind !== 'object' ||
        !isReconstructableStripObject(elementIR) ||
        Object.values(elementIR.fields).some(needsStripReconstruct)
    ) {
        return undefined;
    }
    const elementLocal = freshIdentifier(state, 'el');
    const subLevels: StrictLevel[] = [];
    state.reconstructingStrip = true;
    const elementShape = tryShape(elementIR, elementLocal, subLevels, state);
    state.reconstructingStrip = false;
    if (elementShape === undefined || subLevels.length > 0) {
        return undefined;
    }
    const extrasHelper = emitExtrasHelper(state, {
        valueExpression: elementLocal,
        fieldNames: Object.keys(elementIR.fields),
    });
    const rebuildRecordParameter = freshIdentifier(state, 'rec');
    const rebuildOut = freshIdentifier(state, 'out');
    const rebuildKey = freshIdentifier(state, 'k');
    const rebuildElement = freshIdentifier(state, 'el');
    const rebuildValue = freshIdentifier(state, 'v');
    const rebuildHelper = emitShapeHelper(
        state,
        'stripRecordRebuild',
        [{ name: rebuildRecordParameter, type: recordType }],
        [
            // Spread first, as the runtime does, so the copy keeps the record's symbol keys and only stripped entries change.
            constStatement(
                rebuildOut,
                recordType,
                ts.factory.createObjectLiteralExpression(
                    [ts.factory.createSpreadAssignment(rebuildRecordParameter)],
                    false,
                ),
            ),
            forIn(rebuildKey, rebuildRecordParameter, [
                constStatement(rebuildElement, undefined, elementAccess(rebuildRecordParameter, rebuildKey)),
                ifStatement(not(call(extrasHelper, [recordCast(rebuildElement)])), [
                    constStatement(rebuildValue, undefined, reconstructStripValue(elementIR, rebuildElement, state)),
                    assignOwnPropertyDynamic(rebuildOut, rebuildKey, rebuildValue),
                ]),
            ]),
            returnStatement(rebuildOut),
        ],
        recordType,
    );
    const recordParameter = freshIdentifier(state, 'rec');
    const needsRebuildIdentifier = freshIdentifier(state, 'needsRebuild');
    const keyIdentifier = freshIdentifier(state, 'k');
    const helperName = emitShapeHelper(
        state,
        'stripRecord',
        [{ name: recordParameter, type: recordType }],
        [
            letStatement(
                needsRebuildIdentifier,
                ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
                falseLiteral,
            ),
            forIn(keyIdentifier, recordParameter, [
                constStatement(elementLocal, undefined, elementAccess(recordParameter, keyIdentifier)),
                ifStatement(not(elementShape), [returnStatement(undefinedExpression)]),
                ifStatement(not(call(extrasHelper, [recordCast(elementLocal)])), [
                    assign(needsRebuildIdentifier, trueLiteral),
                ]),
            ]),
            returnStatement(
                ternary(
                    needsRebuildIdentifier,
                    call(rebuildHelper, [castTo(recordParameter, recordType)]),
                    recordParameter,
                ),
            ),
        ],
        ts.factory.createUnionTypeNode([recordType, ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword)]),
    );
    const outputLocal = freshIdentifier(state, 'fieldOut');
    return {
        statements: [
            ifStatement(not(call(identifier('isPlainObject'), [fieldLocal])), [slowCall]),
            constStatement(outputLocal, undefined, call(helperName, [castTo(fieldLocal, recordType)])),
            ifStatement(equals(outputLocal, undefinedExpression), [slowCall]),
        ],
        output: outputLocal,
    };
}

/**
 * Root tuple validation and stripping. Validates fixed positions and lazily rebuilds the tuple only when a strip member
 * has unknown keys; returns the original tuple when clean and undefined when invalid.
 */
function tryEmitInlineTupleStrip(
    ir: Extract<FieldIR, { kind: 'tuple' }>,
    valueExpression: ts.Expression,
    slowCall: ts.Statement,
    state: State,
): ts.Statement[] | undefined {
    if (reachesRef(ir)) {
        return undefined;
    }
    if (!ir.elements.some(needsStripReconstruct)) {
        return undefined;
    }
    const unknown = () => ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword);
    const arrayType = ts.factory.createArrayTypeNode(unknown());
    const helperParameter = freshIdentifier(state, 'arr');
    const needsRebuildIdentifier = freshIdentifier(state, 'needsRebuild');
    const statements: ts.Statement[] = [
        ifStatement(
            not(
                binary(
                    property(helperParameter, 'length'),
                    ts.SyntaxKind.EqualsEqualsEqualsToken,
                    numericLiteral(ir.elements.length),
                ),
            ),
            [returnStatement(undefinedExpression)],
        ),
        letStatement(
            needsRebuildIdentifier,
            ts.factory.createKeywordTypeNode(ts.SyntaxKind.BooleanKeyword),
            falseLiteral,
        ),
    ];
    const outputElements: ts.Expression[] = [];
    for (let index = 0; index < ir.elements.length; index++) {
        const member = ir.elements[index];
        const elementLocal = freshIdentifier(state, 'el');
        statements.push(constStatement(elementLocal, undefined, elementAccess(helperParameter, numericLiteral(index))));
        const levels: StrictLevel[] = [];
        state.reconstructingStrip = true;
        const shape = tryShape(member, elementLocal, levels, state);
        state.reconstructingStrip = false;
        if (shape === undefined || levels.length > 0) {
            return undefined;
        }
        statements.push(ifStatement(not(shape), [returnStatement(undefinedExpression)]));
        if (needsStripReconstruct(member)) {
            if (
                member.kind !== 'object' ||
                !isReconstructableStripObject(member) ||
                Object.values(member.fields).some(needsStripReconstruct)
            ) {
                return undefined;
            }
            const extrasHelper = emitExtrasHelper(state, {
                valueExpression: elementLocal,
                fieldNames: Object.keys(member.fields),
            });
            statements.push(
                ifStatement(not(call(extrasHelper, [recordCast(elementLocal)])), [
                    assign(needsRebuildIdentifier, trueLiteral),
                ]),
            );
            outputElements.push(
                ternary(
                    call(extrasHelper, [recordCast(elementLocal)]),
                    elementLocal,
                    reconstructStripValue(member, elementLocal, state),
                ),
            );
        } else {
            outputElements.push(elementLocal);
        }
    }
    statements.push(
        returnStatement(
            ternary(
                needsRebuildIdentifier,
                // A literal is a plain Array; the slow path copies a subclass the way the runtime does.
                ternary(
                    hasPlainConstructor(helperParameter, 'Array'),
                    ts.factory.createArrayLiteralExpression(outputElements, false),
                    undefinedExpression,
                ),
                helperParameter,
            ),
        ),
    );
    const helperName = emitShapeHelper(
        state,
        'stripTuple',
        [{ name: helperParameter, type: arrayType }],
        statements,
        ts.factory.createUnionTypeNode([arrayType, ts.factory.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword)]),
    );
    const outputType = emitType(ir);
    const outputLocal = freshIdentifier(state, 'fieldOut');
    return [
        ifStatement(not(call(property(identifier('Array'), 'isArray'), [valueExpression])), [slowCall]),
        constStatement(outputLocal, undefined, call(helperName, [castTo(valueExpression, arrayType)])),
        ifStatement(equals(outputLocal, undefinedExpression), [slowCall]),
        returnStatement(castTo(outputLocal, outputType)),
    ];
}

/**
 * Statement-form shape check for a top-level object entry: each field is read once into a local and its shape
 * expression tests that local, replacing the giant-boolean form whose conjuncts re-load the property for every
 * check. Same match semantics — a failing check routes to the slow call exactly like a false conjunct — and
 * field shapes still come from `tryShape`, so nested structure, strict levels, and the bail conditions
 * (prototype-name fields, unshapeable field) match the expression form.
 */
function tryEmitObjectShapeEntryBody(
    ir: Extract<IR, { kind: 'object' }>,
    valueExpression: ts.Expression,
    slowCall: ts.Statement,
    success: EntrySuccess,
    state: State,
): ts.Statement[] | undefined {
    const fields = Object.entries(ir.fields);
    for (const [name] of fields) {
        if (PROTOTYPE_NAMES.has(name)) {
            return undefined;
        }
    }
    const strictLevels: StrictLevel[] = [];
    const statements: ts.Statement[] = [
        ifStatement(not(call(identifier('isPlainObject'), [valueExpression])), [slowCall]),
    ];
    const outputFields: OutputField[] = [];
    // Only a strip entry rebuilds its output, so only it can reconstruct a nested strip field (and suppress its extras
    // check); strict/passthrough entries return the input by reference.
    const reconstructStrip = ir.mode === 'strip';
    state.rebuildingStripValue = reconstructStrip && success !== 'boolean';
    for (const [fieldName, fieldIR] of fields) {
        const optional = isFieldOptional(fieldIR);
        if (!optional && shapeMatchesUndefined(fieldIR)) {
            // Same presence guard as tryShape's object arm: a required field whose shape accepts undefined must
            // not treat an absent key as matching. Prototype-name fields are rejected above, so `in` is safe.
            statements.push(
                ifStatement(
                    not(binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, recordCast(valueExpression))),
                    [slowCall],
                ),
            );
        }
        const fieldLocal = freshIdentifier(state, 'field');
        statements.push(constStatement(fieldLocal, undefined, recordAccess(valueExpression, stringLiteral(fieldName))));
        // Set before both branches so an inlined element's `tryShape` sees the current mode; the inline attempt can
        // still reset it (it runs `tryShape` on elements), so the helper-call branch re-sets it below.
        state.reconstructingStrip = reconstructStrip;
        let output: ts.Expression | undefined;
        let handled = false;
        if (!optional && reconstructStrip && (success !== 'boolean' || fieldIR.kind === 'union')) {
            const inline =
                fieldIR.kind === 'array'
                    ? tryEmitInlineArrayStrip(fieldIR, fieldLocal, slowCall, state)
                    : fieldIR.kind === 'record'
                      ? tryEmitInlineRecordStrip(fieldIR, fieldLocal, slowCall, state)
                      : fieldIR.kind === 'set'
                        ? tryEmitInlineSetStrip(fieldIR, fieldLocal, slowCall, state)
                        : fieldIR.kind === 'map'
                          ? tryEmitInlineMapStrip(fieldIR, fieldLocal, slowCall, state)
                          : fieldIR.kind === 'union'
                            ? tryEmitInlineUnionStrip(fieldIR, fieldLocal, slowCall, success, state)
                            : undefined;
            if (inline !== undefined) {
                statements.push(...inline.statements);
                output = inline.output;
                handled = true;
            }
        }
        if (!handled) {
            // An eligible required leaf-collection inlines its element loop; everything else keeps the helper-call form.
            const inlined = optional ? undefined : tryEmitInlineCollectionCheck(fieldIR, fieldLocal, slowCall, state);
            if (inlined !== undefined) {
                statements.push(...inlined);
            } else {
                state.reconstructingStrip = reconstructStrip;
                const fieldShape = tryShape(fieldIR, fieldLocal, strictLevels, state);
                if (fieldShape === undefined) {
                    return undefined;
                }
                const unchangedShape =
                    reconstructStrip && success !== 'boolean' && reconstructsRecord(fieldIR)
                        ? tryUnchangedShape(fieldIR, fieldLocal, state)
                        : undefined;
                if (unchangedShape === undefined) {
                    statements.push(
                        ifStatement(not(fieldShapeWhenPresent(fieldIR, fieldName, valueExpression, fieldShape)), [
                            slowCall,
                        ]),
                    );
                } else {
                    const outputLocal = freshIdentifier(state, 'fieldOut');
                    const rebuild = rebuildFieldStatements(
                        fieldIR,
                        fieldLocal,
                        fieldShape,
                        outputLocal,
                        slowCall,
                        state,
                    );
                    const flag = state.extrasFailedFlag;
                    // With no extras check failed, a value did, so the rebuild's shape check would fail too.
                    const onMismatch =
                        unchangedShape.notesExtras && flag !== undefined
                            ? [ifStatement(flag, [assign(flag, falseLiteral), ...rebuild], [slowCall])]
                            : rebuild;
                    statements.push(
                        letStatement(outputLocal, ts.factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword)),
                        ifStatement(
                            fieldShapeWhenPresent(fieldIR, fieldName, valueExpression, unchangedShape.shape),
                            [assign(outputLocal, fieldLocal)],
                            onMismatch,
                        ),
                    );
                    output = outputLocal;
                }
            }
        }
        outputFields.push(
            output === undefined
                ? { name: fieldName, local: fieldLocal, optional, ir: fieldIR }
                : { name: fieldName, local: fieldLocal, optional, ir: fieldIR, output },
        );
    }
    state.rebuildingStripValue = false;
    const outputType = emitType(ir);
    let successReturn: ts.Statement;
    if (ir.mode === 'strip') {
        // Always-copy: top-level extras are excluded by construction, so no top-level extras level is pushed. Nested
        // strict/strip levels keep their extras checks below, so every field local copied here is already clean.
        successReturn =
            success === 'boolean'
                ? returnStatement(trueLiteral)
                : emitStripSuccess(outputFields, valueExpression, outputType, success, state);
    } else {
        if (ir.mode === 'strict') {
            pushStrictLevel(
                strictLevels,
                ir.mode,
                { valueExpression, fieldNames: fields.map(([name]) => name) },
                state,
            );
        }
        successReturn = unchangedSuccessReturn(success, valueExpression);
    }
    return [...statements, ...buildSuccessWithExtrasCheck(strictLevels, successReturn, slowCall, state)];
}

/**
 * Tries to emit a split pair (tiny exported entry + private slow function)
 * for object-typed entries whose structure can be expressed as a pure boolean
 * shape check. Keeps the slow function cold on the happy path. Returns
 * undefined when the IR isn't shape-checkable; caller falls back to a single
 * emitted function.
 */
function tryEmitShapeEntryBody(
    ir: IR,
    valueExpression: ts.Expression,
    slowCall: ts.Statement,
    success: EntrySuccess,
    state: State,
): ts.Statement[] | undefined {
    // Direct value mode covers only a top-level strip object or tuple: shape success returns the rebuilt value straight
    // to `parse`, and any mismatch leaves `parse` to call the slow validator.
    if (success === 'value') {
        if (ir.kind === 'tuple') {
            if (!needsStripReconstruct(ir)) {
                return undefined;
            }
            return withShapeAttempt(state, () => {
                const marksBefore = state.shapeInexactMarks;
                const statements = tryEmitInlineTupleStrip(ir, valueExpression, slowCall, state);
                if (statements === undefined || state.shapeInexactMarks !== marksBefore) {
                    return undefined;
                }
                return statements;
            });
        }
        if (ir.kind !== 'object' || ir.mode !== 'strip') {
            return undefined;
        }
        return withShapeAttempt(
            state,
            () =>
                tryEmitDefaultObjectEntry(ir, valueExpression, slowCall, success, state) ??
                tryEmitObjectShapeEntryBody(ir, valueExpression, slowCall, success, state),
        );
    }
    // Restricted to compound kinds — primitives are fast as single functions;
    // splitting adds a call without payoff on the hot path.
    if (!SHAPE_ENTRY_ELIGIBLE_KINDS.has(ir.kind)) {
        return undefined;
    }
    // Union entries: try the per-member form first; falls through to the
    // single-OR-chain form below when no member needs extras detection.
    if (ir.kind === 'union') {
        const unionStatements = tryEmitUnionShapeEntryBody(ir, valueExpression, slowCall, success, state);
        if (unionStatements !== undefined) {
            return unionStatements;
        }
    }
    // Objects with top-level `.default()` fields: apply the defaults inline rather than routing the default-firing
    // case to the slow path. Returns undefined for objects with no defaults (→ statement form below) or with
    // modifications the lean path can't handle.
    if (ir.kind === 'object') {
        const defaultStatements = withShapeAttempt(state, () =>
            tryEmitDefaultObjectEntry(ir, valueExpression, slowCall, success, state),
        );
        if (defaultStatements !== undefined) {
            return defaultStatements;
        }
        const statementForm = withShapeAttempt(state, () =>
            tryEmitObjectShapeEntryBody(ir, valueExpression, slowCall, success, state),
        );
        if (statementForm !== undefined) {
            return statementForm;
        }
    }
    // A bailed strip statement-form may leave `reconstructingStrip` and `rebuildingStripValue` set; clear them so the
    // generic attempt shapes with reconstruction off, like every other entry path.
    state.reconstructingStrip = false;
    state.rebuildingStripValue = false;
    const generic = withShapeAttempt(state, () => {
        const strictLevels: StrictLevel[] = [];
        const shape = tryShape(ir, valueExpression, strictLevels, state);
        if (shape === undefined) {
            return undefined;
        }
        return { shape, strictLevels };
    });
    if (generic === undefined) {
        return undefined;
    }
    const successReturn = unchangedSuccessReturn(success, valueExpression);
    const successStatements = buildSuccessWithExtrasCheck(generic.strictLevels, successReturn, slowCall, state);
    return [ifStatement(generic.shape, successStatements), slowCall];
}

export { tryEmitShapeEntryBody };
