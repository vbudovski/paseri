import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    booleanType,
    call,
    castTo,
    constStatement,
    elementAccess,
    equals,
    expressionStatement,
    forIn,
    forOf,
    functionType,
    ifStatement,
    incrementDepth,
    indexLoop,
    letStatement,
    not,
    notEquals,
    nullExpression,
    numericLiteral,
    postfixIncrement,
    recordAccess,
    recordCast,
    returnStatement,
    stringLiteral,
    typeReference,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from './builders.ts';
import { modifies } from './can-modify.ts';
import { emitType } from './emit-type.ts';
import { isFieldOptional, presenceCheck } from './emitters/object/common.ts';
import { buildRefineIssue, getOrCreateCallback } from './emitters/refine/index.ts';
import { emitFailureRouting } from './issues.ts';
import { containsCallback } from './reject-support.ts';
import { type AccumulateSink, freshIdentifier, type RejectSink, type State } from './state.ts';
import { emitValidation, subtreeHasRef, tryShapeStoringResults, tryShapeWithoutCallbacks } from './toSource.ts';

const { factory } = ts;
const numberType = factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);

type RefineIR = Extract<IR, { kind: 'refine' }>;
type SetIR = Extract<IR, { kind: 'set' }>;
type MapIR = Extract<IR, { kind: 'map' }>;

type PassSink = AccumulateSink | RejectSink;
type SinkAt = (keyExpression: ts.Expression) => PassSink;

function issueType(): ts.TypeNode {
    return typeUnion([typeReference('TreeNode'), undefinedType]);
}

/**
 * Runs the refine predicates under `ir` on a value a shape check without them has accepted. Its structure is valid,
 * apart from the array elements checked here (see `checksElementsInPass`), and nothing in it changes, so only the
 * predicates are left to run, each once. A union, a cyclic ref or a chain is validated whole.
 */
function emitCallbackPass(ir: IR, valueExpression: ts.Expression, sink: PassSink, state: State): ts.Statement[] {
    if (!containsCallback(ir, state)) {
        return [];
    }
    switch (ir.kind) {
        case 'refine':
            return emitRefinePass(ir, valueExpression, sink, state);
        case 'object':
            return emitChildren(sink, state, (sinkAt) =>
                Object.entries(ir.fields).flatMap(([key, field]) =>
                    emitFieldPass(key, field, valueExpression, sinkAt, state),
                ),
            );
        case 'array': {
            const array = castTo(valueExpression, typeReference('Array', [unknownType]));
            return emitChildren(sink, state, (sinkAt) => {
                const indexIdentifier = freshIdentifier(state, 'index');
                const elementIdentifier = freshIdentifier(state, 'element');
                const elementSink = sinkAt(indexIdentifier);
                return [
                    indexLoop(indexIdentifier, array, [
                        constStatement(elementIdentifier, undefined, elementAccess(array, indexIdentifier)),
                        ...(checksElementsInPass(ir, state)
                            ? emitElementCheck(ir.element, elementIdentifier, elementSink, state)
                            : emitCallbackPass(ir.element, elementIdentifier, elementSink, state)),
                    ]),
                ];
            });
        }
        case 'tuple': {
            const tuple = castTo(valueExpression, typeReference('Array', [unknownType]));
            return emitChildren(sink, state, (sinkAt) =>
                ir.elements.flatMap((element, index) => {
                    const elementIdentifier = freshIdentifier(state, 'element');
                    const statements = emitCallbackPass(
                        element,
                        elementIdentifier,
                        sinkAt(numericLiteral(index)),
                        state,
                    );
                    if (statements.length === 0) {
                        return [];
                    }
                    return [
                        constStatement(elementIdentifier, undefined, elementAccess(tuple, numericLiteral(index))),
                        ...statements,
                    ];
                }),
            );
        }
        case 'record':
            return emitChildren(sink, state, (sinkAt) => {
                const keyIdentifier = freshIdentifier(state, 'key');
                const elementIdentifier = freshIdentifier(state, 'value');
                return [
                    forIn(keyIdentifier, recordCast(valueExpression), [
                        constStatement(elementIdentifier, undefined, recordAccess(valueExpression, keyIdentifier)),
                        ...emitCallbackPass(ir.element, elementIdentifier, sinkAt(keyIdentifier), state),
                    ]),
                ];
            });
        case 'set':
            return emitSetPass(ir, valueExpression, sink, state);
        case 'map':
            return emitMapPass(ir, valueExpression, sink, state);
        case 'optional':
            return [
                ifStatement(
                    notEquals(valueExpression, undefinedExpression),
                    emitCallbackPass(ir.inner, valueExpression, sink, state),
                ),
            ];
        case 'nullable':
            return [
                ifStatement(
                    notEquals(valueExpression, nullExpression),
                    emitCallbackPass(ir.inner, valueExpression, sink, state),
                ),
            ];
        case 'default':
            return emitCallbackPass(ir.inner, valueExpression, sink, state);
        case 'ref':
            if (!state.cyclicNames.has(ir.name) && Object.hasOwn(state.namedIRs, ir.name)) {
                const savedDepth = state.currentDepth;
                state.currentDepth = incrementDepth(savedDepth);
                const statements = emitCallbackPass(state.namedIRs[ir.name], valueExpression, sink, state);
                state.currentDepth = savedDepth;
                return statements;
            }
            return emitValidation(ir, valueExpression, sink, state);
        default:
            return emitValidation(ir, valueExpression, sink, state);
    }
}

/**
 * Whether the shape check leaves out this array's elements for the pass to check one at a time, so a valid array is
 * walked once. Only elements that can't change the value qualify: one that fails its shape check is validated in full
 * on the spot, and its output must still be the element itself.
 */
function checksElementsInPass(ir: Extract<IR, { kind: 'array' }>, state: State): boolean {
    return containsCallback(ir.element, state) && !modifies(ir.element, state);
}

function emitElementCheck(element: IR, elementIdentifier: ts.Identifier, sink: PassSink, state: State): ts.Statement[] {
    const stored =
        sink.kind === 'accumulate' ? tryEmitStoringElementCheck(element, elementIdentifier, sink, state) : undefined;
    if (stored !== undefined) {
        return stored;
    }
    const shape = tryShapeWithoutCallbacks(element, elementIdentifier, state);
    const validation = emitValidation(element, elementIdentifier, sink, state);
    if (shape === undefined) {
        return validation;
    }
    const pass = emitCallbackPass(element, elementIdentifier, sink, state);
    if (pass.length === 0) {
        return [ifStatement(not(shape), validation)];
    }
    return [ifStatement(shape, pass, validation)];
}

/**
 * An element's shape check that stores the results of the predicates it reaches, so a valid element is read once. An
 * element that fails it has its issues built from those results, and the predicates the check didn't reach run then.
 */
function tryEmitStoringElementCheck(
    element: IR,
    elementIdentifier: ts.Identifier,
    sink: AccumulateSink,
    state: State,
): ts.Statement[] | undefined {
    const results = tryCollectStoredResults(element, state);
    if (results === undefined || results.size === 0) {
        return undefined;
    }
    const shape = tryShapeStoringResults(element, elementIdentifier, results, state);
    if (shape === undefined) {
        return undefined;
    }
    const issueIdentifier = freshIdentifier(state, 'elementIssue');
    return [
        ...declareStoredResults(results),
        ifStatement(not(shape), [
            constStatement(issueIdentifier, undefined, storedIssuesCall(element, elementIdentifier, results, state)),
            ifStatement(notEquals(issueIdentifier, undefinedExpression), [emitFailureRouting(issueIdentifier, sink)]),
        ]),
    ];
}

/**
 * Locals for the refine predicates whose results a shape check can store: those at a fixed place in the value, under
 * objects, optionals, nullables and other refines. Undefined when a callback sits anywhere else.
 */
function tryCollectStoredResults(ir: IR, state: State): Map<IR, ts.Identifier> | undefined {
    const results = new Map<IR, ts.Identifier>();
    return collectStoredResults(ir, results, state) ? results : undefined;
}

function collectStoredResults(ir: IR, results: Map<IR, ts.Identifier>, state: State): boolean {
    if (!containsCallback(ir, state)) {
        return true;
    }
    switch (ir.kind) {
        case 'refine':
            if (results.has(ir)) {
                return false;
            }
            results.set(ir, freshIdentifier(state, 'refined'));
            return collectStoredResults(ir.inner, results, state);
        case 'object':
            return Object.values(ir.fields).every((field) => collectStoredResults(field, results, state));
        case 'optional':
        case 'nullable':
            return collectStoredResults(ir.inner, results, state);
        default:
            return false;
    }
}

/** A stored predicate result: undefined until the predicate runs. */
function storedResultType(): ts.TypeNode {
    return typeUnion([booleanType, undefinedType]);
}

function declareStoredResults(results: ReadonlyMap<IR, ts.Identifier>): ts.Statement[] {
    return [...results.values()].map((resultIdentifier) => letStatement(resultIdentifier, storedResultType()));
}

/**
 * Calls a hoisted function that returns the issues of a value whose shape check failed, reading the stored predicate
 * results and running the predicates that have none. It runs only on a failure, so it stays out of the validator that
 * runs on every value.
 */
function storedIssuesCall(
    ir: IR,
    valueExpression: ts.Expression,
    results: ReadonlyMap<IR, ts.Identifier>,
    state: State,
): ts.Expression {
    const threadsDepth = subtreeHasRef(ir) && state.maxDepthIdentifier !== undefined;
    const valueParameter = freshIdentifier(state, 'val');
    const parameters = [
        factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
    ];
    const parameterResults = new Map<IR, ts.Identifier>();
    for (const refine of results.keys()) {
        const resultParameter = freshIdentifier(state, 'refined');
        parameterResults.set(refine, resultParameter);
        parameters.push(
            factory.createParameterDeclaration(undefined, undefined, resultParameter, undefined, storedResultType()),
        );
    }
    const callArguments: ts.Expression[] = [valueExpression, ...results.values()];
    const savedDepth = state.currentDepth;
    const savedMaxDepth = state.maxDepthIdentifier;
    const savedResults = state.storedPredicateResults;
    if (threadsDepth && state.maxDepthIdentifier !== undefined) {
        callArguments.push(state.currentDepth, state.maxDepthIdentifier);
        const depthParameter = freshIdentifier(state, 'depth');
        const maxDepthParameter = freshIdentifier(state, 'maxDepth');
        parameters.push(
            factory.createParameterDeclaration(undefined, undefined, depthParameter, undefined, numberType),
            factory.createParameterDeclaration(undefined, undefined, maxDepthParameter, undefined, numberType),
        );
        state.currentDepth = depthParameter;
        state.maxDepthIdentifier = maxDepthParameter;
    }
    state.storedPredicateResults = parameterResults;
    const issueIdentifier = freshIdentifier(state, 'issue');
    let validation: ts.Statement[];
    try {
        validation = emitValidation(
            ir,
            valueParameter,
            { kind: 'accumulate', issueIdentifier, keyExpression: undefined },
            state,
        );
    } finally {
        state.currentDepth = savedDepth;
        state.maxDepthIdentifier = savedMaxDepth;
        state.storedPredicateResults = savedResults;
    }
    const helperName = freshIdentifier(state, 'storedIssues');
    state.hoistedDeclarations.push(
        factory.createFunctionDeclaration(
            undefined,
            undefined,
            helperName,
            undefined,
            parameters,
            issueType(),
            factory.createBlock(
                [letStatement(issueIdentifier, issueType()), ...validation, returnStatement(issueIdentifier)],
                true,
            ),
        ),
    );
    return call(helperName, callArguments);
}

/**
 * Gives `emit` the sink for each child key. Under an accumulate sink the children's issues are gathered first, so
 * they nest under this value's key.
 */
function emitChildren(sink: PassSink, state: State, emit: (sinkAt: SinkAt) => ts.Statement[]): ts.Statement[] {
    if (sink.kind === 'reject') {
        return emit(() => sink);
    }
    if (sink.keyExpression === undefined) {
        const { issueIdentifier } = sink;
        return emit((keyExpression) => ({ kind: 'accumulate', issueIdentifier, keyExpression }));
    }
    const issueIdentifier = freshIdentifier(state, 'issue');
    const statements = emit((keyExpression) => ({ kind: 'accumulate', issueIdentifier, keyExpression }));
    return [
        letStatement(issueIdentifier, issueType()),
        ...statements,
        ifStatement(notEquals(issueIdentifier, undefinedExpression), [emitFailureRouting(issueIdentifier, sink)]),
    ];
}

function emitFieldPass(
    key: string,
    field: IR,
    objectExpression: ts.Expression,
    sinkAt: SinkAt,
    state: State,
): ts.Statement[] {
    const fieldIdentifier = freshIdentifier(state, 'value');
    const keyExpression = stringLiteral(key);
    const statements = emitCallbackPass(field, fieldIdentifier, sinkAt(keyExpression), state);
    if (statements.length === 0) {
        return [];
    }
    statements.unshift(constStatement(fieldIdentifier, undefined, recordAccess(objectExpression, keyExpression)));
    // An optional field may be absent, and the runtime then skips it, refine and all.
    return isFieldOptional(field) ? [ifStatement(presenceCheck(objectExpression, key), statements)] : statements;
}

function emitRefinePass(ir: RefineIR, valueExpression: ts.Expression, sink: PassSink, state: State): ts.Statement[] {
    const inputType = emitType(ir.inner);
    const predicateIdentifier = getOrCreateCallback(ir.callback, state, 'refine', functionType(inputType, booleanType));
    const predicateFails = not(call(predicateIdentifier, [castTo(valueExpression, inputType)]));
    if (sink.kind === 'reject') {
        return [
            ...emitRejectInnerPass(ir.inner, valueExpression, sink, state),
            ifStatement(predicateFails, [sink.failure]),
        ];
    }
    const failure = ifStatement(predicateFails, [emitFailureRouting(buildRefineIssue(ir), sink)]);
    const innerStatements = emitCallbackPass(ir.inner, valueExpression, sink, state);
    if (innerStatements.length === 0) {
        return [failure];
    }
    // The runtime skips the predicate when the schema under it fails.
    const snapshotIdentifier = freshIdentifier(state, 'refineBefore');
    return [
        constStatement(snapshotIdentifier, issueType(), sink.issueIdentifier),
        ...innerStatements,
        ifStatement(equals(snapshotIdentifier, sink.issueIdentifier), [failure]),
    ];
}

/**
 * The runtime's `is` validates a schema that can change the value whole, not stopping at its first failure, before a
 * callback that reads the value it builds.
 */
function emitRejectInnerPass(ir: IR, valueExpression: ts.Expression, sink: RejectSink, state: State): ts.Statement[] {
    if (!modifies(ir, state)) {
        return emitCallbackPass(ir, valueExpression, sink, state);
    }
    const issueIdentifier = freshIdentifier(state, 'issue');
    const statements = emitCallbackPass(
        ir,
        valueExpression,
        { kind: 'accumulate', issueIdentifier, keyExpression: undefined },
        state,
    );
    if (statements.length === 0) {
        return [];
    }
    return [
        letStatement(issueIdentifier, issueType()),
        ...statements,
        ifStatement(notEquals(issueIdentifier, undefinedExpression), [sink.failure]),
    ];
}

function emitSetPass(ir: SetIR, valueExpression: ts.Expression, sink: PassSink, state: State): ts.Statement[] {
    const set = castTo(valueExpression, typeReference('Set', [unknownType]));
    const elementIdentifier = freshIdentifier(state, 'element');
    if (sink.kind === 'reject') {
        return [forOf(elementIdentifier, set, emitRejectInnerPass(ir.element, elementIdentifier, sink, state))];
    }
    return emitChildren(sink, state, (sinkAt) => {
        const indexIdentifier = freshIdentifier(state, 'index');
        return [
            letStatement(indexIdentifier, undefined, numericLiteral(0)),
            forOf(elementIdentifier, set, [
                ...emitCallbackPass(ir.element, elementIdentifier, sinkAt(indexIdentifier), state),
                expressionStatement(postfixIncrement(indexIdentifier)),
            ]),
        ];
    });
}

function emitMapPass(ir: MapIR, valueExpression: ts.Expression, sink: PassSink, state: State): ts.Statement[] {
    const map = castTo(valueExpression, typeReference('Map', [unknownType, unknownType]));
    const entryIdentifier = freshIdentifier(state, 'entry');
    const keyIdentifier = freshIdentifier(state, 'key');
    const valueIdentifier = freshIdentifier(state, 'value');
    const reads = [
        constStatement(keyIdentifier, undefined, elementAccess(entryIdentifier, numericLiteral(0))),
        constStatement(valueIdentifier, undefined, elementAccess(entryIdentifier, numericLiteral(1))),
    ];
    if (sink.kind === 'reject') {
        return [
            forOf(entryIdentifier, map, [
                ...reads,
                ...emitRejectInnerPass(ir.key, keyIdentifier, sink, state),
                ...emitCallbackPass(ir.value, valueIdentifier, sink, state),
            ]),
        ];
    }
    return emitChildren(sink, state, (sinkAt) => {
        const indexIdentifier = freshIdentifier(state, 'index');
        return [
            letStatement(indexIdentifier, undefined, numericLiteral(0)),
            forOf(entryIdentifier, map, [
                ...reads,
                ...emitChildren(sinkAt(indexIdentifier), state, (entrySinkAt) => [
                    ...emitCallbackPass(ir.key, keyIdentifier, entrySinkAt(numericLiteral(0)), state),
                    ...emitCallbackPass(ir.value, valueIdentifier, entrySinkAt(numericLiteral(1)), state),
                ]),
                expressionStatement(postfixIncrement(indexIdentifier)),
            ]),
        ];
    });
}

export {
    checksElementsInPass,
    declareStoredResults,
    emitCallbackPass,
    issueType,
    storedIssuesCall,
    storedResultType,
    tryCollectStoredResults,
};
