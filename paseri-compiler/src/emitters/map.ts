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
    nestExpression,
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

type MapIR = Extract<IR, { kind: 'map' }>;

/** `for (const [key, value] of map) { body }`, the entry loop both sink forms share. */
function entryLoop(
    keyIdentifier: ts.Identifier,
    entryValueIdentifier: ts.Identifier,
    valueExpression: ts.Expression,
    body: ts.Statement[],
): ts.Statement {
    const pairPattern = factory.createArrayBindingPattern([
        factory.createBindingElement(undefined, undefined, keyIdentifier),
        factory.createBindingElement(undefined, undefined, entryValueIdentifier),
    ]);
    return factory.createForOfStatement(
        undefined,
        factory.createVariableDeclarationList([factory.createVariableDeclaration(pairPattern)], ts.NodeFlags.Const),
        valueExpression,
        block(body),
    );
}

/**
 * Reject-sink map check: the size bounds, then each key and value under the same sink, building no output. Keys that
 * can change also need a check for duplicates, as in the runtime's `is`. When the key or value reaches a refine, chain
 * or ref each key is validated alone for the value it changes to, which must not repeat an earlier key, and each value
 * is checked once, since checking first would run their callbacks twice, or check each level of recursion once for
 * every level above it.
 */
function emitMapReject(ir: MapIR, valueExpression: ts.Expression, sink: RejectSink, state: State): ts.Statement[] {
    const bodyStatements: ts.Statement[] = ir.checks.map((check) =>
        ifStatement(not(boundCondition(check, property(valueExpression, 'size'))), [sink.failure]),
    );
    const keyModifies = modifies(ir.key, state);
    const entryReachesCallbackOrRef =
        containsCallback(ir.key, state) ||
        containsCallback(ir.value, state) ||
        subtreeHasRef(ir.key) ||
        subtreeHasRef(ir.value);
    if (keyModifies && entryReachesCallbackOrRef) {
        const keyIdentifier = freshIdentifier(state, 'key');
        const entryValueIdentifier = freshIdentifier(state, 'value');
        const seenIdentifier = freshIdentifier(state, 'seenKeys');
        const countIdentifier = freshIdentifier(state, 'count');
        const issueIdentifier = freshIdentifier(state, 'issue');
        const changedIdentifier = freshIdentifier(state, 'changedKey');
        bodyStatements.push(
            ...emitChangedValueDeclarations(seenIdentifier, countIdentifier, issueIdentifier),
            entryLoop(keyIdentifier, entryValueIdentifier, valueExpression, [
                ...emitChangedValueValidation(ir.key, keyIdentifier, changedIdentifier, issueIdentifier, sink, state),
                ...emitValidation(ir.value, entryValueIdentifier, sink, state),
                ...emitSeenCheck(seenIdentifier, countIdentifier, changedIdentifier, sink),
            ]),
        );
    } else {
        const keyIdentifier = freshIdentifier(state, 'key');
        const entryValueIdentifier = freshIdentifier(state, 'value');
        bodyStatements.push(
            entryLoop(keyIdentifier, entryValueIdentifier, valueExpression, [
                ...emitValidation(ir.key, keyIdentifier, sink, state),
                ...emitValidation(ir.value, entryValueIdentifier, sink, state),
            ]),
        );
        if (keyModifies) {
            bodyStatements.push(
                ...emitChangedDuplicateCheck(
                    ir.key,
                    valueExpression,
                    (accumulateSink) => emitMap(ir, valueExpression, accumulateSink, state),
                    sink,
                    state,
                ),
            );
        }
    }
    return [
        emitTypeCheckedBlock(
            instanceOf(valueExpression, identifier('Map')),
            leafExpression('invalid_type', { expected: stringLiteral('Map') }),
            bodyStatements,
            sink,
        ),
    ];
}

function emitMap(ir: MapIR, valueExpression: ts.Expression, sink: Sink, state: State): ts.Statement[] {
    if (sink.kind === 'reject') {
        return emitMapReject(ir, valueExpression, sink, state);
    }
    const keyCanModify = modifies(ir.key, state);
    const valueCanModify = modifies(ir.value, state);
    const entryCanModify = keyCanModify || valueCanModify;

    const issueIdentifier = freshIdentifier(state, 'issue');
    const newMapIdentifier = entryCanModify ? freshIdentifier(state, 'newMap') : undefined;
    const bodyStatements: ts.Statement[] = [
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
    ];
    if (newMapIdentifier !== undefined) {
        bodyStatements.push(
            letStatement(
                newMapIdentifier,
                typeUnion([factory.createTypeReferenceNode('Map', [unknownType, unknownType]), undefinedType]),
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
    const childKeyIdentifier = freshIdentifier(state, 'key');
    const childValueIdentifier = freshIdentifier(state, 'value');
    const childIssueIdentifier = freshIdentifier(state, 'childIssue');
    bodyStatements.push(letStatement(indexIdentifier, undefined, numericLiteral(0)));

    const modifiedKeyIdentifier = keyCanModify ? freshIdentifier(state, 'modifiedKey') : undefined;
    const keyIsModifiedIdentifier = keyCanModify ? freshIdentifier(state, 'keyModified') : undefined;
    const modifiedValueIdentifier = valueCanModify ? freshIdentifier(state, 'modifiedValue') : undefined;
    const valueIsModifiedIdentifier = valueCanModify ? freshIdentifier(state, 'valueModified') : undefined;

    const keySink: Sink = withExit(
        sink,
        keyCanModify && modifiedKeyIdentifier !== undefined && keyIsModifiedIdentifier !== undefined
            ? {
                  kind: 'accumulate',
                  issueIdentifier: childIssueIdentifier,
                  keyExpression: numericLiteral(0),
                  outputSlot: { target: modifiedKeyIdentifier, isModified: keyIsModifiedIdentifier },
              }
            : { kind: 'accumulate', issueIdentifier: childIssueIdentifier, keyExpression: numericLiteral(0) },
    );
    const valueSink: Sink = withExit(
        sink,
        valueCanModify && modifiedValueIdentifier !== undefined && valueIsModifiedIdentifier !== undefined
            ? {
                  kind: 'accumulate',
                  issueIdentifier: childIssueIdentifier,
                  keyExpression: numericLiteral(1),
                  outputSlot: { target: modifiedValueIdentifier, isModified: valueIsModifiedIdentifier },
              }
            : { kind: 'accumulate', issueIdentifier: childIssueIdentifier, keyExpression: numericLiteral(1) },
    );

    const loopBody: ts.Statement[] = [
        letStatement(childIssueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
    ];
    if (modifiedKeyIdentifier !== undefined && keyIsModifiedIdentifier !== undefined) {
        loopBody.push(
            letStatement(modifiedKeyIdentifier, unknownType, childKeyIdentifier),
            letStatement(keyIsModifiedIdentifier, undefined, falseLiteral),
        );
    }
    if (modifiedValueIdentifier !== undefined && valueIsModifiedIdentifier !== undefined) {
        loopBody.push(
            letStatement(modifiedValueIdentifier, unknownType, childValueIdentifier),
            letStatement(valueIsModifiedIdentifier, undefined, falseLiteral),
        );
    }
    // A refine over a changing key or value predicates the binding it gets, so it needs the one the change lands in.
    const keyValue =
        modifiedKeyIdentifier !== undefined && refineReadsChangedValue(ir.key, state)
            ? modifiedKeyIdentifier
            : childKeyIdentifier;
    const entryValue =
        modifiedValueIdentifier !== undefined && refineReadsChangedValue(ir.value, state)
            ? modifiedValueIdentifier
            : childValueIdentifier;
    loopBody.push(
        ...emitValidation(ir.key, keyValue, keySink, state),
        ...emitValidation(ir.value, entryValue, valueSink, state),
    );

    const childFailedBranch: ts.Statement[] = [];
    if (newMapIdentifier !== undefined) {
        // Mirror paseri-lib runtime: write to newMap even on error iterations so
        // `newMap.size === i` holds post-loop. Otherwise the duplicate-key check
        // (emitDuplicateKeyCheck) would report spurious duplicates whenever an
        // element fails validation.
        childFailedBranch.push(
            ifStatement(notEquals(newMapIdentifier, undefinedExpression), [
                expressionStatement(
                    call(property(newMapIdentifier, 'set'), [childKeyIdentifier, childValueIdentifier]),
                ),
            ]),
        );
    }
    childFailedBranch.push(
        assign(
            issueIdentifier,
            call(identifier('addIssue'), [issueIdentifier, nestExpression(indexIdentifier, childIssueIdentifier)]),
        ),
    );

    let postValidationStatement: ts.Statement;
    if (entryCanModify && newMapIdentifier !== undefined) {
        const lazyInitNewMap = (() => {
            const previousKeyIdentifier = freshIdentifier(state, 'prevKey');
            const previousValueIdentifier = freshIdentifier(state, 'prevValue');
            const previousIndexIdentifier = freshIdentifier(state, 'prevIndex');
            const prefixCopyLoop = factory.createForOfStatement(
                undefined,
                factory.createVariableDeclarationList(
                    [
                        factory.createVariableDeclaration(
                            factory.createArrayBindingPattern([
                                factory.createBindingElement(undefined, undefined, previousKeyIdentifier),
                                factory.createBindingElement(undefined, undefined, previousValueIdentifier),
                            ]),
                        ),
                    ],
                    ts.NodeFlags.Const,
                ),
                valueExpression,
                block([
                    ifStatement(
                        binary(previousIndexIdentifier, ts.SyntaxKind.GreaterThanEqualsToken, indexIdentifier),
                        [breakStatement()],
                    ),
                    expressionStatement(
                        call(property(newMapIdentifier, 'set'), [previousKeyIdentifier, previousValueIdentifier]),
                    ),
                    expressionStatement(postfixIncrement(previousIndexIdentifier)),
                ]),
            );
            return [
                assign(newMapIdentifier, newExpression(identifier('Map'), undefined, [])),
                letStatement(previousIndexIdentifier, undefined, numericLiteral(0)),
                prefixCopyLoop,
            ];
        })();

        const modifiedBranchKeyExpression =
            modifiedKeyIdentifier !== undefined ? modifiedKeyIdentifier : childKeyIdentifier;
        const modifiedBranchValueExpression =
            modifiedValueIdentifier !== undefined ? modifiedValueIdentifier : childValueIdentifier;
        const modifiedBranch: ts.Statement[] = [
            ifStatement(
                factory.createBinaryExpression(
                    newMapIdentifier,
                    ts.SyntaxKind.EqualsEqualsEqualsToken,
                    undefinedExpression,
                ),
                lazyInitNewMap,
            ),
            expressionStatement(
                call(property(newMapIdentifier, 'set'), [modifiedBranchKeyExpression, modifiedBranchValueExpression]),
            ),
        ];
        const unmodifiedBranch: ts.Statement[] = [
            ifStatement(notEquals(newMapIdentifier, undefinedExpression), [
                expressionStatement(
                    call(property(newMapIdentifier, 'set'), [childKeyIdentifier, childValueIdentifier]),
                ),
            ]),
        ];
        let entryModifiedCondition: ts.Expression | undefined;
        if (keyIsModifiedIdentifier !== undefined && valueIsModifiedIdentifier !== undefined) {
            entryModifiedCondition = factory.createBinaryExpression(
                keyIsModifiedIdentifier,
                ts.SyntaxKind.BarBarToken,
                valueIsModifiedIdentifier,
            );
        } else if (keyIsModifiedIdentifier !== undefined) {
            entryModifiedCondition = keyIsModifiedIdentifier;
        } else if (valueIsModifiedIdentifier !== undefined) {
            entryModifiedCondition = valueIsModifiedIdentifier;
        }
        if (entryModifiedCondition === undefined) {
            // Defensive: entryCanModify is true so at least one flag exists.
            throw new Error('emitMap internal: entryCanModify is true but no modified-flag was allocated.');
        }
        postValidationStatement = ifStatement(notEquals(childIssueIdentifier, undefinedExpression), childFailedBranch, [
            ifStatement(entryModifiedCondition, modifiedBranch, unmodifiedBranch),
        ]);
    } else {
        postValidationStatement = ifStatement(notEquals(childIssueIdentifier, undefinedExpression), childFailedBranch);
    }
    loopBody.push(postValidationStatement, expressionStatement(postfixIncrement(indexIdentifier)));
    // Under an exit, a duplicate key fails at once, as in the runtime. The callbacks of later entries do not run.
    const checksEachEntry = sink.kind === 'accumulate' && sink.exit !== undefined;
    if (newMapIdentifier !== undefined && checksEachEntry) {
        loopBody.push(...emitDuplicateKeyCheck(newMapIdentifier, indexIdentifier, sink));
    }

    const entryValidationLoop = entryLoop(childKeyIdentifier, childValueIdentifier, valueExpression, loopBody);
    // Mirror the runtime: a failed size bound short-circuits before entry validation, so the issue carries only the
    // single too_short/too_long leaf rather than that leaf plus a per-entry issue for every invalid entry.
    if (ir.checks.length > 0) {
        bodyStatements.push(ifStatement(equals(issueIdentifier, undefinedExpression), [entryValidationLoop]));
    } else {
        bodyStatements.push(entryValidationLoop);
    }

    const duplicateCheck =
        newMapIdentifier === undefined || checksEachEntry
            ? []
            : emitDuplicateKeyCheck(newMapIdentifier, indexIdentifier, sink);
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
        if (newMapIdentifier !== undefined) {
            bodyStatements.push(
                ifStatement(notEquals(newMapIdentifier, undefinedExpression), [
                    factory.createReturnStatement(successPayload(newMapIdentifier, sink.outputType)),
                ]),
            );
        }
        const trailingSuccess = emitSuccessRouting(sink);
        if (trailingSuccess !== undefined) {
            bodyStatements.push(trailingSuccess);
        }
    } else if (sink.outputSlot !== undefined && newMapIdentifier !== undefined) {
        const slot = sink.outputSlot;
        bodyStatements.push(
            ifStatement(notEquals(newMapIdentifier, undefinedExpression), [
                assign(slot.target, newMapIdentifier),
                assign(slot.isModified, trueLiteral),
            ]),
        );
    }

    return [
        emitTypeCheckedBlock(
            instanceOf(valueExpression, identifier('Map')),
            leafExpression('invalid_type', { expected: stringLiteral('Map') }),
            bodyStatements,
            sink,
        ),
    ];
}

export { emitMap };
