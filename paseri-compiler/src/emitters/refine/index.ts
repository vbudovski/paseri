import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    booleanType,
    call,
    castTo,
    constStatement,
    equals,
    falseLiteral,
    functionType,
    ifStatement,
    letStatement,
    not,
    notEquals,
    numericLiteral,
    returnStatement,
    stringLiteral,
    typeReference,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from '../../builders.ts';
import { modifies } from '../../can-modify.ts';
import { emitType } from '../../emit-type.ts';
import { emitFailureRouting, leafExpression, nestExpression, successPayload } from '../../issues.ts';
import {
    type AccumulateSink,
    freshIdentifier,
    type RejectSink,
    type Sink,
    type State,
    valueToExpression,
} from '../../state.ts';
import { emitValidation } from '../../toSource.ts';
import { getOrCreateCallback } from './callback.ts';

const { factory } = ts;

type RefineIR = Extract<IR, { kind: 'refine' }>;

function buildRefineIssue(ir: RefineIR): ts.Expression {
    const leafFields: Record<string, ts.Expression> = {};
    if (ir.params !== undefined) {
        leafFields.params = valueToExpression(ir.params);
    }
    let issue: ts.Expression = leafExpression(ir.code, leafFields);
    for (let index = ir.path.length - 1; index >= 0; index--) {
        const key = ir.path[index];
        const keyExpression = typeof key === 'number' ? numericLiteral(key) : stringLiteral(key);
        issue = nestExpression(keyExpression, issue);
    }
    return issue;
}

interface CallbackInput {
    readonly statements: ts.Statement[];
    readonly value: ts.Expression;
}

/**
 * Under a reject sink, checks the schema under a refine or chain and gives the value its callback receives, as the
 * runtime's `is` does: the input itself when the schema can't change it, else the value its validation builds.
 */
function emitRejectCallbackInput(
    inner: IR,
    valueExpression: ts.Expression,
    sink: RejectSink,
    state: State,
): CallbackInput {
    if (!modifies(inner, state)) {
        return { statements: emitValidation(inner, valueExpression, sink, state), value: valueExpression };
    }
    // When the value can change, the stop-early validation answers alone. A check before it would walk the value, and
    // run its callbacks, twice.
    const statements: ts.Statement[] = [];
    const issueIdentifier = freshIdentifier(state, 'innerIssue');
    const innerValueIdentifier = freshIdentifier(state, 'innerValue');
    const modifiedIdentifier = freshIdentifier(state, 'innerModified');
    const innerSink: AccumulateSink = {
        kind: 'accumulate',
        issueIdentifier,
        keyExpression: undefined,
        outputSlot: { target: innerValueIdentifier, isModified: modifiedIdentifier },
        exit: sink.failure,
    };
    statements.push(
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
        letStatement(innerValueIdentifier, unknownType, valueExpression),
        letStatement(modifiedIdentifier, undefined, falseLiteral),
        ...emitValidation(inner, innerValueIdentifier, innerSink, state),
        ifStatement(notEquals(issueIdentifier, undefinedExpression), [sink.failure]),
    );
    return { statements, value: innerValueIdentifier };
}

function emitRefineReject(
    ir: RefineIR,
    valueExpression: ts.Expression,
    sink: RejectSink,
    state: State,
): ts.Statement[] {
    const inputType = emitType(ir.inner);
    const predicateIdentifier = getOrCreateCallback(ir.callback, state, 'refine', functionType(inputType, booleanType));
    const input = emitRejectCallbackInput(ir.inner, valueExpression, sink, state);
    return [
        ...input.statements,
        ifStatement(not(call(predicateIdentifier, [castTo(input.value, inputType)])), [sink.failure]),
    ];
}

/**
 * Whether a refine at the top of `ir`, under optional, nullable or default wrappers or an inlined ref, predicates a
 * value its inner schema can change. Under an accumulate sink it reads the value binding it was handed, so a container
 * must hand it the binding the change is written to.
 */
function refineReadsChangedValue(ir: IR, state: State): boolean {
    switch (ir.kind) {
        case 'refine':
            return modifies(ir.inner, state);
        case 'optional':
        case 'nullable':
        case 'default':
            return refineReadsChangedValue(ir.inner, state);
        case 'union':
            return (
                ir.discriminator !== undefined && ir.members.some((member) => refineReadsChangedValue(member, state))
            );
        case 'ref':
            return (
                !state.cyclicNames.has(ir.name) &&
                Object.hasOwn(state.namedIRs, ir.name) &&
                refineReadsChangedValue(state.namedIRs[ir.name], state)
            );
        default:
            return false;
    }
}

function emitRefine(ir: RefineIR, valueExpression: ts.Expression, sink: Sink, state: State): ts.Statement[] {
    if (sink.kind === 'reject') {
        return emitRefineReject(ir, valueExpression, sink, state);
    }
    // The predicate receives the inner schema's output. Type the hoisted predicate const with it (so its parameter
    // isn't an implicit `any`), and cast the validated value to it at each call (statically it's `unknown` here, but
    // the inner validation has confirmed it).
    const inputType = emitType(ir.inner);
    const predicateIdentifier = getOrCreateCallback(ir.callback, state, 'refine', functionType(inputType, booleanType));
    const issueExpression = buildRefineIssue(ir);
    const storedResult = state.storedPredicateResults?.get(ir);
    const predicatePasses = (value: ts.Expression): ts.Expression => {
        const predicateCall = call(predicateIdentifier, [castTo(value, inputType)]);
        return storedResult === undefined
            ? predicateCall
            : factory.createBinaryExpression(storedResult, ts.SyntaxKind.QuestionQuestionToken, predicateCall);
    };

    // Return sink: validate the inner through a local accumulator that captures the (possibly transformed) value, then
    // run the predicate against it. A naive "emit inner, append the guard" only holds for primitive inners — a
    // container (or `.default()`) inner emits its own trailing `return successPayload(...)` on a return sink, so a
    // guard appended after it would be unreachable and the predicate would silently never run. Routing every
    // return-sink refine through the accumulator keeps the predicate reachable and matches the runtime, which always
    // predicates the base's output. The accumulate-sink path below stays correct as-is: the container threads the
    // same mutable binding as both value and output slot, so an in-place transform is already visible to the guard.
    if (sink.kind === 'return') {
        const innerIssueIdentifier = freshIdentifier(state, 'refineIssue');
        const valueIdentifier = freshIdentifier(state, 'refineValue');
        const modifiedIdentifier = freshIdentifier(state, 'refineModified');
        const innerSink: Sink = {
            kind: 'accumulate',
            issueIdentifier: innerIssueIdentifier,
            keyExpression: undefined,
            outputSlot: { target: valueIdentifier, isModified: modifiedIdentifier },
        };
        return [
            letStatement(innerIssueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
            letStatement(valueIdentifier, unknownType, valueExpression),
            letStatement(modifiedIdentifier, undefined, falseLiteral),
            ...emitValidation(ir.inner, valueIdentifier, innerSink, state),
            ifStatement(
                notEquals(innerIssueIdentifier, undefinedExpression),
                [emitFailureRouting(innerIssueIdentifier, sink)],
                [
                    ifStatement(not(predicatePasses(valueIdentifier)), [emitFailureRouting(issueExpression, sink)]),
                    ifStatement(modifiedIdentifier, [
                        returnStatement(successPayload(valueIdentifier, sink.outputType)),
                    ]),
                    returnStatement(undefinedExpression),
                ],
            ),
        ];
    }

    const innerStatements = emitValidation(ir.inner, valueExpression, sink, state);
    const guard = ifStatement(not(predicatePasses(valueExpression)), [emitFailureRouting(issueExpression, sink)]);
    // Accumulate sink: the inner check may push an issue and keep going, but
    // we must skip the predicate if it did — the runtime bails on base failure.
    // The snapshot const needs an explicit annotation: inside a container element loop its inferred type is
    // circular through the back-edge narrowing of the issue accumulator it compares against (TS7022).
    const snapshotIdentifier = freshIdentifier(state, 'refineBefore');
    return [
        constStatement(snapshotIdentifier, typeUnion([typeReference('TreeNode'), undefinedType]), sink.issueIdentifier),
        ...innerStatements,
        ifStatement(equals(snapshotIdentifier, sink.issueIdentifier), [guard]),
    ];
}

export { buildRefineIssue, emitRefine, emitRejectCallbackInput, getOrCreateCallback, refineReadsChangedValue };
