import type { IR } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    assign,
    binary,
    block,
    booleanType,
    breakStatement,
    call,
    castTo,
    constStatement,
    equals,
    falseLiteral,
    functionType,
    identifier,
    ifStatement,
    labeled,
    letStatement,
    notEquals,
    nullExpression,
    recordAccess,
    returnStatement,
    stringLiteral,
    toBoolean,
    trueLiteral,
    undefinedExpression,
    unknownType,
} from '../../builders.ts';
import { declareStoredResults, emitCallbackPass, issueType, storedIssuesCall } from '../../callback-pass.ts';
import { modifies } from '../../can-modify.ts';
import { emitType } from '../../emit-type.ts';
import { successPayload } from '../../issues.ts';
import { containsCallback } from '../../reject-support.ts';
import { type AccumulateSink, freshIdentifier, type RejectSink, type State } from '../../state.ts';
import { emitValidation } from '../../toSource.ts';
import { presenceCheck } from '../object/common.ts';
import { plainObjectCondition, tryShapeStoringResults, tryShapeWithoutCallbacks } from '../object/shape.ts';
import { getOrCreateCallback } from '../refine/index.ts';

type UnionIR = Extract<IR, { kind: 'union' }>;

/**
 * The body of a validator for a union without a discriminator. The runtime tries each member in turn, running the
 * predicates in every member before the one that passes, so each member gets its own shape check, which runs the
 * predicates it reaches and keeps their results. A member that fails it runs the rest of the predicates the runtime
 * would, and its issues are built from the kept results only once every member has failed. A member this can't replay
 * gets its full validation in turn. Undefined when no member has a shape check.
 */
function tryEmitUnionMembersPass(
    ir: UnionIR,
    valueExpression: ts.Expression,
    outputType: ts.TypeNode,
    state: State,
): ts.Statement[] | undefined {
    const unionIssueIdentifier = freshIdentifier(state, 'issue');
    const plainObjectCheck = { expression: valueExpression, identifier: freshIdentifier(state, 'object'), used: false };
    const plainObjectBefore = state.plainObjectCheck;
    state.plainObjectCheck = plainObjectCheck;
    let memberStatements: ts.Statement[] | undefined;
    try {
        memberStatements = tryEmitMembers(ir, valueExpression, unionIssueIdentifier, outputType, state);
    } finally {
        state.plainObjectCheck = plainObjectBefore;
    }
    if (memberStatements === undefined) {
        return undefined;
    }
    const statements: ts.Statement[] = [letStatement(unionIssueIdentifier, issueType())];
    if (plainObjectCheck.used) {
        statements.push(
            constStatement(
                plainObjectCheck.identifier,
                undefined,
                call(identifier('isPlainObject'), [valueExpression]),
            ),
        );
    }
    statements.push(...memberStatements, returnStatement(unionIssueIdentifier));
    return statements;
}

function tryEmitMembers(
    ir: UnionIR,
    valueExpression: ts.Expression,
    unionIssueIdentifier: ts.Identifier,
    outputType: ts.TypeNode,
    state: State,
): ts.Statement[] | undefined {
    const statements: ts.Statement[] = [];
    const deferredIssues: ts.Statement[] = [];
    let anyShape = false;
    for (const member of ir.members) {
        const marksBefore = state.shapeInexactMarks;
        const shape = tryShapeWithoutCallbacks(member, valueExpression, state);
        const shapeExact = state.shapeInexactMarks === marksBefore;
        if (shape === undefined) {
            statements.push(
                block(emitMemberValidation(member, valueExpression, unionIssueIdentifier, outputType, state)),
            );
            continue;
        }
        anyShape = true;
        // Only a member that can't pass after failing its shape check can wait for the members after it.
        const replay =
            shapeExact && !modifies(member, state) ? tryEmitReplay(member, valueExpression, state) : undefined;
        const storingShape =
            replay === undefined ? undefined : tryShapeStoringResults(member, valueExpression, replay.results, state);
        if (replay === undefined || storingShape === undefined) {
            statements.push(
                ifStatement(
                    shape,
                    emitMemberPass(member, valueExpression, unionIssueIdentifier, state),
                    emitMemberValidation(member, valueExpression, unionIssueIdentifier, outputType, state),
                ),
            );
            continue;
        }
        const notRun = [...replay.results.values()]
            .map((resultIdentifier): ts.Expression => equals(resultIdentifier, undefinedExpression))
            .reduce<ts.Expression | undefined>(
                (any, condition) => (any === undefined ? condition : binary(any, ts.SyntaxKind.BarBarToken, condition)),
                undefined,
            );
        statements.push(
            ...replay.declarations,
            ifStatement(
                storingShape,
                [returnStatement(undefinedExpression)],
                notRun === undefined ? undefined : [ifStatement(notRun, replay.statements)],
            ),
        );
        deferredIssues.push(
            ...emitStoredMemberIssues(member, valueExpression, unionIssueIdentifier, replay.results, state),
        );
    }
    if (!anyShape) {
        return undefined;
    }
    return [...statements, ...deferredIssues];
}

interface Replay {
    readonly declarations: ts.Statement[];
    readonly statements: ts.Statement[];
    readonly results: ReadonlyMap<IR, ts.Identifier>;
}

/**
 * Runs the predicates the runtime runs on a member that fails, those whose own schema accepts the value, and stores
 * their results without building issues. Undefined for a member holding a predicate this can't place, such as one in
 * an array or a union.
 */
function tryEmitReplay(member: IR, valueExpression: ts.Expression, state: State): Replay | undefined {
    const results = new Map<IR, ts.Identifier>();
    const statements = tryEmitReplayStatements(member, valueExpression, results, state);
    if (statements === undefined) {
        return undefined;
    }
    return { declarations: declareStoredResults(results), statements, results };
}

function tryEmitReplayStatements(
    ir: IR,
    valueExpression: ts.Expression,
    results: Map<IR, ts.Identifier>,
    state: State,
): ts.Statement[] | undefined {
    if (!containsCallback(ir, state)) {
        return [];
    }
    switch (ir.kind) {
        case 'refine': {
            if (results.has(ir)) {
                return undefined;
            }
            const innerStatements = tryEmitReplayStatements(ir.inner, valueExpression, results, state);
            const innerAccepts =
                innerStatements === undefined
                    ? undefined
                    : tryAcceptsExpression(ir.inner, valueExpression, results, state);
            if (innerStatements === undefined || innerAccepts === undefined) {
                return undefined;
            }
            const resultIdentifier = freshIdentifier(state, 'refined');
            results.set(ir, resultIdentifier);
            const inputType = emitType(ir.inner);
            const predicateIdentifier = getOrCreateCallback(
                ir.callback,
                state,
                'refine',
                functionType(inputType, booleanType),
            );
            return [
                ...innerStatements,
                ifStatement(
                    binary(
                        equals(resultIdentifier, undefinedExpression),
                        ts.SyntaxKind.AmpersandAmpersandToken,
                        innerAccepts,
                    ),
                    [
                        assign(
                            resultIdentifier,
                            toBoolean(call(predicateIdentifier, [castTo(valueExpression, inputType)])),
                        ),
                    ],
                ),
            ];
        }
        case 'object': {
            const fieldStatements: ts.Statement[] = [];
            for (const [key, field] of Object.entries(ir.fields)) {
                const fieldIdentifier = freshIdentifier(state, 'value');
                const statements = tryEmitReplayStatements(field, fieldIdentifier, results, state);
                if (statements === undefined) {
                    return undefined;
                }
                if (statements.length === 0) {
                    continue;
                }
                fieldStatements.push(
                    ifStatement(presenceCheck(valueExpression, key), [
                        constStatement(fieldIdentifier, undefined, recordAccess(valueExpression, stringLiteral(key))),
                        ...statements,
                    ]),
                );
            }
            return [ifStatement(plainObjectCondition(valueExpression, state), fieldStatements)];
        }
        case 'optional':
        case 'nullable': {
            const statements = tryEmitReplayStatements(ir.inner, valueExpression, results, state);
            if (statements === undefined) {
                return undefined;
            }
            const skipped = ir.kind === 'optional' ? undefinedExpression : nullExpression;
            return [ifStatement(notEquals(valueExpression, skipped), statements)];
        }
        default:
            return undefined;
    }
}

/** Whether the runtime accepts `ir`, given the stored results of the predicates in it. */
function tryAcceptsExpression(
    ir: IR,
    valueExpression: ts.Expression,
    results: ReadonlyMap<IR, ts.Identifier>,
    state: State,
): ts.Expression | undefined {
    if (ir.kind === 'refine') {
        const innerAccepts = tryAcceptsExpression(ir.inner, valueExpression, results, state);
        const resultIdentifier = results.get(ir);
        if (innerAccepts === undefined || resultIdentifier === undefined) {
            return undefined;
        }
        return binary(innerAccepts, ts.SyntaxKind.AmpersandAmpersandToken, resultIdentifier);
    }
    if (containsCallback(ir, state)) {
        return undefined;
    }
    const marksBefore = state.shapeInexactMarks;
    const shape = tryShapeWithoutCallbacks(ir, valueExpression, state);
    return state.shapeInexactMarks === marksBefore ? shape : undefined;
}

function addMemberIssue(unionIssue: ts.Identifier, memberIssue: ts.Identifier): ts.Statement {
    // TypeScript does not narrow the issue after a member that always passes.
    return assign(
        unionIssue,
        call(identifier('addIssue'), [unionIssue, ts.factory.createNonNullExpression(memberIssue)]),
    );
}

function emitStoredMemberIssues(
    member: IR,
    valueExpression: ts.Expression,
    unionIssueIdentifier: ts.Identifier,
    results: ReadonlyMap<IR, ts.Identifier>,
    state: State,
): ts.Statement[] {
    const memberIssueIdentifier = freshIdentifier(state, 'memberIssue');
    return [
        constStatement(memberIssueIdentifier, undefined, storedIssuesCall(member, valueExpression, results, state)),
        ifStatement(notEquals(memberIssueIdentifier, undefinedExpression), [
            addMemberIssue(unionIssueIdentifier, memberIssueIdentifier),
        ]),
    ];
}

function emitMemberPass(
    member: IR,
    valueExpression: ts.Expression,
    unionIssueIdentifier: ts.Identifier,
    state: State,
): ts.Statement[] {
    const memberIssueIdentifier = freshIdentifier(state, 'memberIssue');
    const statements = emitCallbackPass(
        member,
        valueExpression,
        { kind: 'accumulate', issueIdentifier: memberIssueIdentifier, keyExpression: undefined },
        state,
    );
    if (statements.length === 0) {
        return [returnStatement(undefinedExpression)];
    }
    return [
        letStatement(memberIssueIdentifier, issueType()),
        ...statements,
        ifStatement(equals(memberIssueIdentifier, undefinedExpression), [returnStatement(undefinedExpression)]),
        addMemberIssue(unionIssueIdentifier, memberIssueIdentifier),
    ];
}

function emitMemberValidation(
    member: IR,
    valueExpression: ts.Expression,
    unionIssueIdentifier: ts.Identifier,
    outputType: ts.TypeNode,
    state: State,
): ts.Statement[] {
    const memberIssueIdentifier = freshIdentifier(state, 'memberIssue');
    const statements: ts.Statement[] = [letStatement(memberIssueIdentifier, issueType())];
    let sink: AccumulateSink = { kind: 'accumulate', issueIdentifier: memberIssueIdentifier, keyExpression: undefined };
    let memberValue: ts.Expression = valueExpression;
    let success: ts.Statement[] = [returnStatement(undefinedExpression)];
    if (modifies(member, state)) {
        const target = freshIdentifier(state, 'memberValue');
        const isModified = freshIdentifier(state, 'memberModified');
        statements.push(
            letStatement(target, unknownType, valueExpression),
            letStatement(isModified, undefined, falseLiteral),
        );
        sink = { ...sink, outputSlot: { target, isModified } };
        memberValue = target;
        success = [
            ifStatement(isModified, [returnStatement(successPayload(target, outputType))]),
            returnStatement(undefinedExpression),
        ];
    }
    statements.push(
        ...emitValidation(member, memberValue, sink, state),
        ifStatement(equals(memberIssueIdentifier, undefinedExpression), success),
        addMemberIssue(unionIssueIdentifier, memberIssueIdentifier),
    );
    return statements;
}

/** `tryEmitUnionMembersPass` for `is`, where each member is tried as the runtime's `is` tries it. */
function tryEmitUnionMembersRejectPass(
    ir: UnionIR,
    valueExpression: ts.Expression,
    state: State,
): ts.Statement[] | undefined {
    const statements: ts.Statement[] = [];
    let anyShape = false;
    for (const member of ir.members) {
        const labelIdentifier = freshIdentifier(state, 'member');
        const memberSink: RejectSink = { kind: 'reject', failure: breakStatement(labelIdentifier) };
        const validation = [
            ...emitValidation(member, valueExpression, memberSink, state),
            returnStatement(trueLiteral),
        ];
        const shape = tryShapeWithoutCallbacks(member, valueExpression, state);
        if (shape === undefined) {
            statements.push(labeled(labelIdentifier, block(validation)));
            continue;
        }
        anyShape = true;
        const pass = [...emitCallbackPass(member, valueExpression, memberSink, state), returnStatement(trueLiteral)];
        statements.push(labeled(labelIdentifier, block([ifStatement(shape, pass), ...validation])));
    }
    if (!anyShape) {
        return undefined;
    }
    statements.push(returnStatement(falseLiteral));
    return statements;
}

export { tryEmitUnionMembersPass, tryEmitUnionMembersRejectPass };
