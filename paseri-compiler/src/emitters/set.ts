import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    assign,
    binary,
    block,
    breakStatement,
    call,
    equals,
    expressionStatement,
    falseLiteral,
    forOf,
    identifier,
    ifStatement,
    instanceOf,
    letStatement,
    newExpression,
    not,
    notEquals,
    numericLiteral,
    postfixIncrement,
    property,
    stringLiteral,
    trueLiteral,
    typeReference,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from '../builders.ts';
import { modifies } from '../can-modify.ts';
import {
    emitContainerIssue,
    emitFailureRouting,
    emitSuccessRouting,
    emitTypeCheckedBlock,
    leafExpression,
    successPayload,
    withExit,
} from '../issues.ts';
import { containsCallback } from '../reject-support.ts';
import { freshIdentifier, type RejectSink, type Sink, type State } from '../state.ts';
import { emitValidation } from '../toSource.ts';
import {
    boundCondition,
    emitChangedDuplicateCheck,
    emitChangedValueDeclarations,
    emitChangedValueValidation,
    emitDuplicateKeyCheck,
    emitSeenCheck,
} from './_collection-checks.ts';
import { subtreeHasRef } from './object/outline.ts';
import { refineReadsChangedValue } from './refine/index.ts';

const { factory } = ts;

type SetIR = Extract<IR, { kind: 'set' }>;

/**
 * Reject-sink set check: the size bounds, then each element under the same sink, building no output. Elements that
 * can change also need a check for duplicates, as in the runtime's `is`. When they reach a refine, chain or ref each
 * element is validated alone for the value it changes to, which must not repeat an earlier one, since checking first
 * would run their callbacks twice, or check each level of recursion once for every level above it.
 */
function emitSetReject(ir: SetIR, valueExpression: ts.Expression, sink: RejectSink, state: State): ts.Statement[] {
    const bodyStatements: ts.Statement[] = ir.checks.map((check) =>
        ifStatement(not(boundCondition(check, property(valueExpression, 'size'))), [sink.failure]),
    );
    const elementModifies = modifies(ir.element, state);
    if (elementModifies && (containsCallback(ir.element, state) || subtreeHasRef(ir.element))) {
        const elementIdentifier = freshIdentifier(state, 'element');
        const seenIdentifier = freshIdentifier(state, 'seen');
        const countIdentifier = freshIdentifier(state, 'count');
        const issueIdentifier = freshIdentifier(state, 'issue');
        const changedIdentifier = freshIdentifier(state, 'changedElement');
        bodyStatements.push(
            ...emitChangedValueDeclarations(seenIdentifier, countIdentifier, issueIdentifier),
            forOf(elementIdentifier, valueExpression, [
                ...emitChangedValueValidation(
                    ir.element,
                    elementIdentifier,
                    changedIdentifier,
                    issueIdentifier,
                    sink,
                    state,
                ),
                ...emitSeenCheck(seenIdentifier, countIdentifier, changedIdentifier, sink),
            ]),
        );
    } else {
        const elementIdentifier = freshIdentifier(state, 'element');
        bodyStatements.push(
            forOf(elementIdentifier, valueExpression, emitValidation(ir.element, elementIdentifier, sink, state)),
        );
        if (elementModifies) {
            bodyStatements.push(
                ...emitChangedDuplicateCheck(
                    ir.element,
                    valueExpression,
                    (accumulateSink) => emitSet(ir, valueExpression, accumulateSink, state),
                    sink,
                    state,
                ),
            );
        }
    }
    return [
        emitTypeCheckedBlock(
            instanceOf(valueExpression, identifier('Set')),
            leafExpression('invalid_type', { expected: stringLiteral('Set') }),
            bodyStatements,
            sink,
        ),
    ];
}

function emitSet(ir: SetIR, valueExpression: ts.Expression, sink: Sink, state: State): ts.Statement[] {
    if (sink.kind === 'reject') {
        return emitSetReject(ir, valueExpression, sink, state);
    }
    const elementCanModify = modifies(ir.element, state);

    const issueIdentifier = freshIdentifier(state, 'issue');
    const newSetIdentifier = elementCanModify ? freshIdentifier(state, 'newSet') : undefined;
    const bodyStatements: ts.Statement[] = [
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
    ];
    if (newSetIdentifier !== undefined) {
        bodyStatements.push(
            letStatement(
                newSetIdentifier,
                typeUnion([factory.createTypeReferenceNode('Set', [unknownType]), undefinedType]),
            ),
        );
    }

    for (const check of ir.checks) {
        const condition = boundCondition(check, property(valueExpression, 'size'));
        const code = check.name === 'min' ? 'too_short' : 'too_long';
        bodyStatements.push(
            ifStatement(not(condition), [emitContainerIssue(issueIdentifier, leafExpression(code), sink)]),
        );
    }

    const indexIdentifier = freshIdentifier(state, 'index');
    const elementIdentifier = freshIdentifier(state, 'element');
    bodyStatements.push(letStatement(indexIdentifier, undefined, numericLiteral(0)));

    const modifiedElementIdentifier = elementCanModify ? freshIdentifier(state, 'modifiedElement') : undefined;
    const elementIsModifiedIdentifier = elementCanModify ? freshIdentifier(state, 'elementModified') : undefined;

    const elementSink: Sink = withExit(
        sink,
        elementCanModify && modifiedElementIdentifier !== undefined && elementIsModifiedIdentifier !== undefined
            ? {
                  kind: 'accumulate',
                  issueIdentifier,
                  keyExpression: indexIdentifier,
                  outputSlot: { target: modifiedElementIdentifier, isModified: elementIsModifiedIdentifier },
              }
            : { kind: 'accumulate', issueIdentifier, keyExpression: indexIdentifier },
    );

    const loopBody: ts.Statement[] = [];
    if (modifiedElementIdentifier !== undefined && elementIsModifiedIdentifier !== undefined) {
        loopBody.push(
            letStatement(modifiedElementIdentifier, unknownType, elementIdentifier),
            letStatement(elementIsModifiedIdentifier, undefined, falseLiteral),
        );
    }
    // The element sink shares issueIdentifier with the outer accumulator, so
    // snapshot before validation to detect this iteration's contribution.
    const issueSnapshotIdentifier = elementCanModify ? freshIdentifier(state, 'beforeIssue') : undefined;
    if (issueSnapshotIdentifier !== undefined) {
        loopBody.push(
            letStatement(
                issueSnapshotIdentifier,
                typeUnion([typeReference('TreeNode'), undefinedType]),
                issueIdentifier,
            ),
        );
    }
    // A refine over a changing element predicates the binding it is handed, so it needs the one the change lands in.
    const elementValue =
        modifiedElementIdentifier !== undefined && refineReadsChangedValue(ir.element, state)
            ? modifiedElementIdentifier
            : elementIdentifier;
    loopBody.push(...emitValidation(ir.element, elementValue, elementSink, state));

    if (
        elementCanModify &&
        newSetIdentifier !== undefined &&
        elementIsModifiedIdentifier !== undefined &&
        issueSnapshotIdentifier !== undefined
    ) {
        const lazyInitNewSet = (() => {
            const previousElementIdentifier = freshIdentifier(state, 'prev');
            const previousIndexIdentifier = freshIdentifier(state, 'prevIndex');
            const prefixCopyLoop = factory.createForOfStatement(
                undefined,
                factory.createVariableDeclarationList(
                    [factory.createVariableDeclaration(previousElementIdentifier)],
                    ts.NodeFlags.Const,
                ),
                valueExpression,
                block([
                    ifStatement(
                        binary(previousIndexIdentifier, ts.SyntaxKind.GreaterThanEqualsToken, indexIdentifier),
                        [breakStatement()],
                    ),
                    expressionStatement(call(property(newSetIdentifier, 'add'), [previousElementIdentifier])),
                    expressionStatement(postfixIncrement(previousIndexIdentifier)),
                ]),
            );
            return [
                assign(newSetIdentifier, newExpression(identifier('Set'), undefined, [])),
                letStatement(previousIndexIdentifier, undefined, numericLiteral(0)),
                prefixCopyLoop,
            ];
        })();

        const failedBranch = [
            ifStatement(notEquals(newSetIdentifier, undefinedExpression), [
                expressionStatement(call(property(newSetIdentifier, 'add'), [elementIdentifier])),
            ]),
        ];
        const modifiedSuccessBranch = [
            ifStatement(
                factory.createBinaryExpression(
                    newSetIdentifier,
                    ts.SyntaxKind.EqualsEqualsEqualsToken,
                    undefinedExpression,
                ),
                lazyInitNewSet,
            ),
            expressionStatement(
                call(property(newSetIdentifier, 'add'), [modifiedElementIdentifier ?? elementIdentifier]),
            ),
        ];
        const unmodifiedSuccessBranch = [
            ifStatement(notEquals(newSetIdentifier, undefinedExpression), [
                expressionStatement(call(property(newSetIdentifier, 'add'), [elementIdentifier])),
            ]),
        ];
        loopBody.push(
            ifStatement(
                factory.createBinaryExpression(
                    issueSnapshotIdentifier,
                    ts.SyntaxKind.ExclamationEqualsEqualsToken,
                    issueIdentifier,
                ),
                failedBranch,
                [ifStatement(elementIsModifiedIdentifier, modifiedSuccessBranch, unmodifiedSuccessBranch)],
            ),
        );
    }
    loopBody.push(expressionStatement(postfixIncrement(indexIdentifier)));
    // Under an exit, a duplicate fails at once, as in the runtime. The callbacks of later elements do not run.
    const checksEachElement = sink.kind === 'accumulate' && sink.exit !== undefined;
    if (newSetIdentifier !== undefined && checksEachElement) {
        loopBody.push(...emitDuplicateKeyCheck(newSetIdentifier, indexIdentifier, sink));
    }

    const elementLoop = factory.createForOfStatement(
        undefined,
        factory.createVariableDeclarationList(
            [factory.createVariableDeclaration(elementIdentifier)],
            ts.NodeFlags.Const,
        ),
        valueExpression,
        block(loopBody),
    );
    // Mirror the runtime: a failed size bound short-circuits before element validation, so the issue carries only the
    // single too_short/too_long leaf rather than that leaf plus a per-element issue for every invalid element.
    if (ir.checks.length > 0) {
        bodyStatements.push(ifStatement(equals(issueIdentifier, undefinedExpression), [elementLoop]));
    } else {
        bodyStatements.push(elementLoop);
    }

    const duplicateCheck =
        newSetIdentifier === undefined || checksEachElement
            ? []
            : emitDuplicateKeyCheck(newSetIdentifier, indexIdentifier, sink);
    // Only a return sink leaves the function after a failure. Other sinks need the duplicate check in the else branch.
    const checksInElse = sink.kind !== 'return' && duplicateCheck.length > 0;
    bodyStatements.push(
        ifStatement(
            notEquals(issueIdentifier, undefinedExpression),
            [emitFailureRouting(issueIdentifier, sink)],
            checksInElse ? duplicateCheck : undefined,
        ),
        ...(checksInElse ? [] : duplicateCheck),
    );

    if (sink.kind === 'return') {
        if (newSetIdentifier !== undefined) {
            bodyStatements.push(
                ifStatement(notEquals(newSetIdentifier, undefinedExpression), [
                    factory.createReturnStatement(successPayload(newSetIdentifier, sink.outputType)),
                ]),
            );
        }
        const trailingSuccess = emitSuccessRouting(sink);
        if (trailingSuccess !== undefined) {
            bodyStatements.push(trailingSuccess);
        }
    } else if (sink.outputSlot !== undefined && newSetIdentifier !== undefined) {
        const slot = sink.outputSlot;
        bodyStatements.push(
            ifStatement(notEquals(newSetIdentifier, undefinedExpression), [
                assign(slot.target, newSetIdentifier),
                assign(slot.isModified, trueLiteral),
            ]),
        );
    }

    return [
        emitTypeCheckedBlock(
            instanceOf(valueExpression, identifier('Set')),
            leafExpression('invalid_type', { expected: stringLiteral('Set') }),
            bodyStatements,
            sink,
        ),
    ];
}

export { emitSet };
