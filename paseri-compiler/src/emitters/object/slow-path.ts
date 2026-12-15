import ts from '@typescript/typescript6';
import {
    assign,
    assignOwnProperty,
    assignOwnPropertyDynamic,
    binary,
    block,
    breakStatement,
    call,
    caseClause,
    constStatement,
    continueStatement,
    defaultClause,
    equals,
    expressionStatement,
    falseLiteral,
    forIn,
    forOf,
    identifier,
    ifStatement,
    letStatement,
    newExpression,
    not,
    notEquals,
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
    typeReference,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from '../../builders.ts';
import { modifies } from '../../can-modify.ts';
import {
    emitFailureRouting,
    emitSuccessRouting,
    emitTypeCheckedBlock,
    leafExpression,
    nestExpression,
    successPayload,
} from '../../issues.ts';
import {
    type AccumulateSink,
    freshIdentifier,
    type RejectSink,
    type ReturnSink,
    registerDefault,
    type Sink,
    type State,
} from '../../state.ts';
import { emitValidation } from '../../toSource.ts';
import { containsDefault, isFieldOptional, type ObjectIR, safeIdentifier, shadowsPrototype } from './common.ts';

/**
 * Reads a field. For a prototype-shadowing name (`__proto__`, `constructor`, …), reading an absent key returns the
 * inherited value (Object.prototype, the Object constructor, …) via Annex B, not undefined, which would defeat the
 * wrapped-default `=== undefined` trigger. Requiring own presence makes an absent key read undefined (an own data
 * property shadows the inherited accessor, so a present key still reads its own value).
 */
function fieldRead(valueExpression: ts.Expression, fieldName: string): ts.Expression {
    return shadowsPrototype(fieldName)
        ? ternary(
              call(property(identifier('Object'), 'hasOwn'), [recordCast(valueExpression), stringLiteral(fieldName)]),
              recordAccess(valueExpression, stringLiteral(fieldName)),
              undefinedExpression,
          )
        : recordAccess(valueExpression, stringLiteral(fieldName));
}

/**
 * Whether a key the dispatch loop never saw is present (hidden from for...in but still readable). Plain names use `in`,
 * the presence rule the fast path also uses. Prototype-shadowing names need `Object.hasOwn`, because `in` would find
 * the inherited member.
 */
function presenceCheck(valueExpression: ts.Expression, fieldName: string): ts.Expression {
    return shadowsPrototype(fieldName)
        ? call(property(identifier('Object'), 'hasOwn'), [recordCast(valueExpression), stringLiteral(fieldName)])
        : binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, recordCast(valueExpression));
}

/**
 * Reject-sink slow path, for objects with a prototype-shadowing field name: the same `for..in` dispatch and unseen-key
 * handling as the slow path, building no output, unknown-key set or issue.
 */
function emitObjectSlowPathReject(
    ir: ObjectIR,
    valueExpression: ts.Expression,
    sink: RejectSink,
    state: State,
): ts.Statement[] {
    const fields = Object.entries(ir.fields);
    const bodyStatements: ts.Statement[] = [];
    const keyIdentifier = freshIdentifier(state, 'key');
    const clauses: ts.CaseOrDefaultClause[] = [];
    const unseenStatements: ts.Statement[] = [];
    for (const [fieldName, fieldIR] of fields) {
        const seenFieldIdentifier = freshIdentifier(state, `seen_${safeIdentifier(fieldName)}`);
        bodyStatements.push(letStatement(seenFieldIdentifier, undefined, falseLiteral));
        const fieldIdentifier = freshIdentifier(state, 'value');
        // Typed `unknown`, as in the slow path: a prototype-shadowing read infers the inherited member's type, which
        // the field's own checks then reject as never matching.
        const coreStatements: ts.Statement[] = [
            constStatement(fieldIdentifier, unknownType, fieldRead(valueExpression, fieldName)),
            ...emitValidation(fieldIR, fieldIdentifier, sink, state),
        ];
        clauses.push(
            caseClause(stringLiteral(fieldName), [
                assign(seenFieldIdentifier, trueLiteral),
                ...coreStatements,
                breakStatement(),
            ]),
        );
        const presence = presenceCheck(valueExpression, fieldName);
        let unseenBody: ts.Statement[];
        if (fieldIR.kind === 'default' || isFieldOptional(fieldIR)) {
            unseenBody = [ifStatement(presence, coreStatements)];
        } else if (containsDefault(fieldIR)) {
            unseenBody = coreStatements;
        } else {
            unseenBody = [ifStatement(presence, coreStatements, [sink.failure])];
        }
        unseenStatements.push(ifStatement(not(seenFieldIdentifier), unseenBody));
    }
    if (ir.mode === 'strict') {
        clauses.push(defaultClause([block([sink.failure])]));
    }
    bodyStatements.push(
        forIn(keyIdentifier, valueExpression, [switchStatement(keyIdentifier, clauses)]),
        ...unseenStatements,
    );
    return [
        emitTypeCheckedBlock(
            call(identifier('isPlainObject'), [valueExpression]),
            leafExpression('invalid_type', { expected: stringLiteral('object') }),
            bodyStatements,
            sink,
        ),
    ];
}

/**
 * Slow path: `for..in` loop with switch dispatch over field names. Used when
 * any field can modify its value or any field name collides with Object.prototype.
 * Handles strip/strict modes by tracking unrecognised keys in a Set, then
 * either emitting `unrecognized_key` issues (strict) or building a sanitised
 * output (strip).
 */
function emitObjectSlowPath(
    ir: ObjectIR,
    valueExpression: ts.Expression,
    sink: ReturnSink | AccumulateSink,
    state: State,
): ts.Statement[] {
    const fields = Object.entries(ir.fields);
    const mode = ir.mode;
    const trackUnrecognized = mode === 'strict' || mode === 'strip';
    // Need the modification map when any child can modify OR strip mode is active
    // (strip rebuilds when unrecognised keys are present).
    const fieldModifies = new Map<string, boolean>(fields.map(([name, fieldIR]) => [name, modifies(fieldIR, state)]));
    const mayModify = mode === 'strip' || [...fieldModifies.values()].some(Boolean);

    const issueIdentifier = freshIdentifier(state, 'issue');
    const modifiedIdentifier = mayModify ? freshIdentifier(state, 'modified') : undefined;
    const hasModifications = mayModify ? freshIdentifier(state, 'hasModification') : undefined;
    // Where modifications accumulate. Non-strip modes clone `{...value}` once and write modified fields directly
    // into it, returning it as the result — one spread instead of building a separate `modified` map and then
    // spreading `{...value, ...modified}`. Strip mode keeps an empty `{}` map: its sanitiser rebuilds the output
    // without extras and reads `modified` per-key, so it can't start from a full clone of `value`.
    const modifiedInit = (): ts.Expression =>
        mode === 'strip'
            ? objectLiteral({})
            : ts.factory.createObjectLiteralExpression(
                  [ts.factory.createSpreadAssignment(recordCast(valueExpression))],
                  false,
              );
    const finalModified = (modified: ts.Identifier): ts.Expression =>
        mode === 'strip'
            ? ts.factory.createObjectLiteralExpression(
                  [
                      ts.factory.createSpreadAssignment(recordCast(valueExpression)),
                      ts.factory.createSpreadAssignment(modified),
                  ],
                  false,
              )
            : modified;
    const unrecognizedIdentifier = trackUnrecognized ? freshIdentifier(state, 'unrecognized') : undefined;
    // Seen flags for EVERY field: a flag plus one presence test on the unseen path distinguishes absent
    // from own-but-non-enumerable exactly; static codegen makes the flags free (locals).
    // Null prototype: keyed by user field names, so __proto__ must behave as a plain key.
    const seenFieldIdentifiers: Record<string, ts.Identifier> = Object.create(null);
    for (const [fieldName] of fields) {
        seenFieldIdentifiers[fieldName] = freshIdentifier(state, `seen_${safeIdentifier(fieldName)}`);
    }

    const stateStatements: ts.Statement[] = [
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
    ];
    if (modifiedIdentifier) {
        stateStatements.push(
            letStatement(
                modifiedIdentifier,
                typeUnion([typeReference('Record', [typeReference('string'), unknownType]), undefinedType]),
            ),
        );
    }
    if (hasModifications) {
        stateStatements.push(letStatement(hasModifications, undefined, falseLiteral));
    }
    if (unrecognizedIdentifier) {
        stateStatements.push(
            letStatement(
                unrecognizedIdentifier,
                typeUnion([typeReference('Set', [typeReference('string')]), undefinedType]),
            ),
        );
    }
    for (const seenFieldIdentifier of Object.values(seenFieldIdentifiers)) {
        stateStatements.push(letStatement(seenFieldIdentifier, undefined, falseLiteral));
    }

    const keyIdentifier = freshIdentifier(state, 'key');
    const clauses: ts.CaseOrDefaultClause[] = [];
    const unseenStatements: ts.Statement[] = [];

    for (const [fieldName, fieldIR] of fields) {
        const seenFieldIdentifier = seenFieldIdentifiers[fieldName];
        const fieldIdentifier = freshIdentifier(state, 'value');
        const childCanModify = fieldModifies.get(fieldName) === true;
        const fieldIsModified = childCanModify ? freshIdentifier(state, 'fieldModified') : undefined;

        // Use the literal field name for the property access. V8 inline-caches
        // `value["fieldName"]` like a dot-access on a stable shape; the dynamic
        // `value[loopKey]` form forces a generic lookup per iteration. The local is typed `unknown` because a
        // prototype-shadowing read infers the inherited member's type, which rejects a changed value written back.
        const coreStatements: ts.Statement[] = [
            letStatement(fieldIdentifier, unknownType, fieldRead(valueExpression, fieldName)),
        ];
        if (fieldIsModified) {
            coreStatements.push(letStatement(fieldIsModified, undefined, falseLiteral));
        }

        const childSink: Sink =
            childCanModify && fieldIsModified !== undefined
                ? {
                      kind: 'accumulate',
                      issueIdentifier,
                      keyExpression: stringLiteral(fieldName),
                      outputSlot: { target: fieldIdentifier, isModified: fieldIsModified },
                  }
                : { kind: 'accumulate', issueIdentifier, keyExpression: stringLiteral(fieldName) };

        coreStatements.push(...emitValidation(fieldIR, fieldIdentifier, childSink, state));

        if (childCanModify && fieldIsModified && modifiedIdentifier && hasModifications) {
            // Collect the child's modified value into the parent's `modified` map.
            coreStatements.push(
                ifStatement(fieldIsModified, [
                    ifStatement(equals(modifiedIdentifier, undefinedExpression), [
                        assign(modifiedIdentifier, modifiedInit()),
                    ]),
                    assignOwnProperty(modifiedIdentifier, fieldName, fieldIdentifier),
                    assign(hasModifications, trueLiteral),
                ]),
            );
        }

        const caseBody: ts.Statement[] = [assign(seenFieldIdentifier, trueLiteral), ...coreStatements];
        caseBody.push(breakStatement());
        clauses.push(caseClause(stringLiteral(fieldName), caseBody));

        // After-loop handler for a key the dispatch loop never saw: own-present means hidden from
        // for...in but still readable, so validate it like an enumerated key (the core nodes are reused —
        // the case clause and this if-block are separate scopes); otherwise the key is absent.
        const hasOwnCall = presenceCheck(valueExpression, fieldName);
        let unseenBody: ts.Statement[];
        if (fieldIR.kind === 'default' && modifiedIdentifier && hasModifications) {
            const defaultIdentifier = registerDefault(state, fieldIR.value);
            unseenBody = [
                ifStatement(hasOwnCall, coreStatements, [
                    ifStatement(equals(modifiedIdentifier, undefinedExpression), [
                        assign(modifiedIdentifier, modifiedInit()),
                    ]),
                    assignOwnProperty(modifiedIdentifier, fieldName, defaultIdentifier),
                    assign(hasModifications, trueLiteral),
                ]),
            ];
        } else if (isFieldOptional(fieldIR)) {
            unseenBody = [ifStatement(hasOwnCall, coreStatements)];
        } else if (containsDefault(fieldIR)) {
            // A wrapped default: the absent-key read yields undefined, so running the regular validation
            // chain applies the default exactly as it would for explicit undefined; an own hidden key
            // takes the same statements and validates its value instead.
            unseenBody = coreStatements;
        } else {
            unseenBody = [
                ifStatement(hasOwnCall, coreStatements, [
                    assign(
                        issueIdentifier,
                        call(identifier('addIssue'), [
                            issueIdentifier,
                            nestExpression(stringLiteral(fieldName), leafExpression('missing_value')),
                        ]),
                    ),
                ]),
            ];
        }
        unseenStatements.push(ifStatement(not(seenFieldIdentifier), unseenBody));
    }

    if (trackUnrecognized && unrecognizedIdentifier) {
        clauses.push(
            defaultClause([
                ifStatement(equals(unrecognizedIdentifier, undefinedExpression), [
                    assign(unrecognizedIdentifier, newExpression(identifier('Set'), undefined, [])),
                ]),
                expressionStatement(call(property(unrecognizedIdentifier, 'add'), [keyIdentifier])),
            ]),
        );
    }

    const dispatchLoop = forIn(keyIdentifier, valueExpression, [switchStatement(keyIdentifier, clauses)]);

    let strictBlock: ts.Statement | undefined;
    if (mode === 'strict' && unrecognizedIdentifier) {
        const innerKey = freshIdentifier(state, 'unrecognizedKey');
        strictBlock = ifStatement(notEquals(unrecognizedIdentifier, undefinedExpression), [
            forOf(innerKey, unrecognizedIdentifier, [
                assign(
                    issueIdentifier,
                    call(identifier('addIssue'), [
                        issueIdentifier,
                        nestExpression(innerKey, leafExpression('unrecognized_key')),
                    ]),
                ),
            ]),
        ]);
    }

    const failureBlock = ifStatement(notEquals(issueIdentifier, undefinedExpression), [
        emitFailureRouting(issueIdentifier, sink),
    ]);

    // Compute the final output expression: sanitised for strip + unrecognised keys, spread for
    // strict/passthrough + modifications, original otherwise.
    const sanitizedIdentifier = freshIdentifier(state, 'sanitized');
    const buildSanitized = (innerKey: ts.Identifier, unrecognized: ts.Identifier): ts.Statement[] => {
        const assignment =
            hasModifications && modifiedIdentifier
                ? assignOwnPropertyDynamic(
                      sanitizedIdentifier,
                      innerKey,
                      ternary(
                          binary(
                              hasModifications,
                              ts.SyntaxKind.AmpersandAmpersandToken,
                              call(property(identifier('Object'), 'hasOwn'), [
                                  recordCast(modifiedIdentifier),
                                  innerKey,
                              ]),
                          ),
                          recordAccess(modifiedIdentifier, innerKey),
                          recordAccess(valueExpression, innerKey),
                      ),
                  )
                : assignOwnPropertyDynamic(sanitizedIdentifier, innerKey, recordAccess(valueExpression, innerKey));
        const statements: ts.Statement[] = [
            constStatement(sanitizedIdentifier, recordType, objectLiteral({})),
            forIn(innerKey, valueExpression, [
                ifStatement(call(property(unrecognized, 'has'), [innerKey]), [continueStatement()]),
                assignment,
            ]),
        ];
        if (hasModifications && modifiedIdentifier) {
            // Default fills target keys absent from the input, so the loop above never copies them.
            const modifiedKey = freshIdentifier(state, 'modifiedKey');
            statements.push(
                ifStatement(
                    binary(
                        hasModifications,
                        ts.SyntaxKind.AmpersandAmpersandToken,
                        notEquals(modifiedIdentifier, undefinedExpression),
                    ),
                    [
                        forIn(modifiedKey, modifiedIdentifier, [
                            ifStatement(
                                not(
                                    call(property(identifier('Object'), 'hasOwn'), [
                                        recordCast(valueExpression),
                                        modifiedKey,
                                    ]),
                                ),
                                [
                                    assignOwnPropertyDynamic(
                                        sanitizedIdentifier,
                                        modifiedKey,
                                        recordAccess(modifiedIdentifier, modifiedKey),
                                    ),
                                ],
                            ),
                        ]),
                    ],
                ),
            );
        }
        return statements;
    };

    const successStatements: ts.Statement[] = [];
    if (sink.kind === 'return') {
        if (mode === 'strip' && unrecognizedIdentifier) {
            const innerKey = freshIdentifier(state, 'sanitizedKey');
            successStatements.push(
                ifStatement(notEquals(unrecognizedIdentifier, undefinedExpression), [
                    ...buildSanitized(innerKey, unrecognizedIdentifier),
                    returnStatement(successPayload(sanitizedIdentifier, sink.outputType)),
                ]),
            );
        }
        const trailingSuccess = emitSuccessRouting(sink);
        if (hasModifications && modifiedIdentifier) {
            successStatements.push(
                ifStatement(
                    hasModifications,
                    [returnStatement(successPayload(finalModified(modifiedIdentifier), sink.outputType))],
                    trailingSuccess !== undefined ? [trailingSuccess] : [],
                ),
            );
        } else if (trailingSuccess !== undefined) {
            successStatements.push(trailingSuccess);
        }
    } else if (sink.outputSlot !== undefined) {
        const slot = sink.outputSlot;
        // Nested with slot: write the final value to the slot when modified.
        if (mode === 'strip' && unrecognizedIdentifier) {
            const innerKey = freshIdentifier(state, 'sanitizedKey');
            successStatements.push(
                ifStatement(notEquals(unrecognizedIdentifier, undefinedExpression), [
                    ...buildSanitized(innerKey, unrecognizedIdentifier),
                    assign(slot.target, sanitizedIdentifier),
                    assign(slot.isModified, trueLiteral),
                ]),
            );
        }
        if (hasModifications && modifiedIdentifier) {
            successStatements.push(
                ifStatement(hasModifications, [
                    assign(slot.target, finalModified(modifiedIdentifier)),
                    assign(slot.isModified, trueLiteral),
                ]),
            );
        }
    }

    const innerBody: ts.Statement[] = [...stateStatements, dispatchLoop, ...unseenStatements];
    if (strictBlock) {
        innerBody.push(strictBlock);
    }
    innerBody.push(failureBlock);
    innerBody.push(...successStatements);

    const typeFailure = emitFailureRouting(leafExpression('invalid_type', { expected: stringLiteral('object') }), sink);
    if (sink.kind === 'return') {
        return [ifStatement(not(call(identifier('isPlainObject'), [valueExpression])), [typeFailure]), ...innerBody];
    }
    return [ifStatement(not(call(identifier('isPlainObject'), [valueExpression])), [typeFailure], innerBody)];
}

export { emitObjectSlowPath, emitObjectSlowPathReject };
