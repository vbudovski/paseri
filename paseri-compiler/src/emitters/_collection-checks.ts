import type { IR, LengthCheck, SizeCheck } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    binary,
    call,
    constStatement,
    expressionStatement,
    falseLiteral,
    identifier,
    ifStatement,
    letStatement,
    newExpression,
    notEquals,
    numericLiteral,
    postfixIncrement,
    property,
    typeReference,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from '../builders.ts';
import { modifies } from '../can-modify.ts';
import { emitFailureRouting, leafExpression } from '../issues.ts';
import {
    type AccumulateSink,
    freshIdentifier,
    type RejectSink,
    registerDefault,
    type Sink,
    type State,
} from '../state.ts';
import { emitValidation } from '../toSource.ts';
import { refineReadsChangedValue } from './refine/index.ts';

/**
 * Emits nested guards `if (newContainer !== undefined) { if (newContainer.size !== index) { <duplicate_key failure> } }`.
 * Used by container emitters (set, map) that build a fresh container during
 * iteration to detect duplicate keys after substitution.
 */
function emitDuplicateKeyCheck(
    newContainerIdentifier: ts.Identifier,
    indexIdentifier: ts.Identifier,
    sink: Sink,
): ts.Statement[] {
    return [
        ifStatement(notEquals(newContainerIdentifier, undefinedExpression), [
            ifStatement(
                binary(
                    property(newContainerIdentifier, 'size'),
                    ts.SyntaxKind.ExclamationEqualsEqualsToken,
                    indexIdentifier,
                ),
                [emitFailureRouting(leafExpression('duplicate_key'), sink)],
            ),
        ]),
    ];
}

/** The condition a length or size bound holds on: `count >= value` for `min`, `count <= value` for `max`. */
function boundCondition(check: LengthCheck | SizeCheck, countExpression: ts.Expression): ts.Expression {
    return check.name === 'min'
        ? binary(countExpression, ts.SyntaxKind.GreaterThanEqualsToken, numericLiteral(check.value))
        : binary(countExpression, ts.SyntaxKind.LessThanEqualsToken, numericLiteral(check.value));
}

/**
 * Under a reject sink, fails when two set elements or map keys are equal after they change. Each one already passed.
 * A set or map holds `undefined` at most once. If a default is the only change, it can only duplicate a default that
 * is already there. Any other change needs the full validation, which builds the changed values.
 */
function emitChangedDuplicateCheck(
    changing: IR,
    valueExpression: ts.Expression,
    emitAccumulated: (accumulateSink: AccumulateSink) => ts.Statement[],
    sink: RejectSink,
    state: State,
): ts.Statement[] {
    if (changing.kind === 'default' && !modifies(changing.inner, state)) {
        if (changing.value === undefined) {
            return [];
        }
        const has = (value: ts.Expression) => call(property(valueExpression, 'has'), [value]);
        return [
            ifStatement(
                binary(
                    has(undefinedExpression),
                    ts.SyntaxKind.AmpersandAmpersandToken,
                    has(registerDefault(state, changing.value)),
                ),
                [sink.failure],
            ),
        ];
    }

    const issueIdentifier = freshIdentifier(state, 'issue');
    return [
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
        ...emitAccumulated({ kind: 'accumulate', issueIdentifier, keyExpression: undefined, exit: sink.failure }),
        ifStatement(notEquals(issueIdentifier, undefinedExpression), [sink.failure]),
    ];
}

/** Declares the changed values seen so far, their count, and the issue a failing element or key reports into. */
function emitChangedValueDeclarations(
    seenIdentifier: ts.Identifier,
    countIdentifier: ts.Identifier,
    issueIdentifier: ts.Identifier,
): ts.Statement[] {
    return [
        constStatement(seenIdentifier, undefined, newExpression(identifier('Set'), undefined, [])),
        letStatement(countIdentifier, undefined, numericLiteral(0)),
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
    ];
}

/**
 * Under a reject sink, validates one set element or map key that can change into `issueIdentifier`, failing when it
 * reports an issue, and leaves the value it changes to in `changedIdentifier`.
 */
function emitChangedValueValidation(
    ir: IR,
    inputIdentifier: ts.Identifier,
    changedIdentifier: ts.Identifier,
    issueIdentifier: ts.Identifier,
    sink: RejectSink,
    state: State,
): ts.Statement[] {
    const isChangedIdentifier = freshIdentifier(state, 'isChanged');
    // A refine over a changing value predicates the binding it is handed, so it needs the one the change lands in.
    const validatedValue = refineReadsChangedValue(ir, state) ? changedIdentifier : inputIdentifier;
    const changedSink: AccumulateSink = {
        kind: 'accumulate',
        issueIdentifier,
        keyExpression: undefined,
        outputSlot: { target: changedIdentifier, isModified: isChangedIdentifier },
        exit: sink.failure,
    };
    return [
        letStatement(changedIdentifier, unknownType, inputIdentifier),
        letStatement(isChangedIdentifier, undefined, falseLiteral),
        ...emitValidation(ir, validatedValue, changedSink, state),
        ifStatement(notEquals(issueIdentifier, undefinedExpression), [sink.failure]),
    ];
}

/** Under a reject sink, records a changed value as seen and fails when it repeats an earlier one. */
function emitSeenCheck(
    seenIdentifier: ts.Identifier,
    countIdentifier: ts.Identifier,
    changedIdentifier: ts.Identifier,
    sink: RejectSink,
): ts.Statement[] {
    return [
        expressionStatement(call(property(seenIdentifier, 'add'), [changedIdentifier])),
        expressionStatement(postfixIncrement(countIdentifier)),
        ifStatement(
            binary(property(seenIdentifier, 'size'), ts.SyntaxKind.ExclamationEqualsEqualsToken, countIdentifier),
            [sink.failure],
        ),
    ];
}

export {
    boundCondition,
    emitChangedDuplicateCheck,
    emitChangedValueDeclarations,
    emitChangedValueValidation,
    emitDuplicateKeyCheck,
    emitSeenCheck,
};
