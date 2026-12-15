import ts from '@typescript/typescript6';
import {
    assign,
    binary,
    call,
    constStatement,
    elementAccess,
    falseLiteral,
    forIn,
    identifier,
    ifStatement,
    letStatement,
    not,
    notEquals,
    objectLiteral,
    recordAccess,
    recordType,
    returnStatement,
    stringLiteral,
    trueLiteral,
    typeReference,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from '../../builders.ts';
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
    type Sink,
    type State,
} from '../../state.ts';
import { emitValidation } from '../../toSource.ts';
import { containsDefault, isFieldOptional, knownKeyCondition, type ObjectIR, refinesAbsentOptional } from './common.ts';

/**
 * Reject-sink object check by direct field reads, building no output. Only for field names that don't shadow
 * `Object.prototype`, where `in` answers presence. Absent keys follow the slow path: an optional or `.default()` field
 * is skipped, a wrapped default validates the `undefined` an absent read yields, and any other field fails. A strict
 * object judges unknown keys by name.
 */
function emitObjectFastPathReject(
    ir: ObjectIR,
    valueExpression: ts.Expression,
    sink: RejectSink,
    state: State,
): ts.Statement[] {
    const fields = Object.entries(ir.fields);
    const bodyStatements: ts.Statement[] = [];
    for (const [fieldName, fieldIR] of fields) {
        const fieldValueIdentifier = freshIdentifier(state, 'value');
        const presence = binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, valueExpression);
        const checkStatements: ts.Statement[] = [
            constStatement(fieldValueIdentifier, undefined, recordAccess(valueExpression, stringLiteral(fieldName))),
            ...emitValidation(fieldIR, fieldValueIdentifier, sink, state),
        ];
        if (fieldIR.kind === 'default' || isFieldOptional(fieldIR)) {
            bodyStatements.push(ifStatement(presence, checkStatements));
        } else if (containsDefault(fieldIR)) {
            bodyStatements.push(...checkStatements);
        } else {
            bodyStatements.push(ifStatement(not(presence), [sink.failure]), ...checkStatements);
        }
    }
    if (ir.mode === 'strict') {
        const keyIdentifier = freshIdentifier(state, 'key');
        const fieldNames = fields.map(([fieldName]) => fieldName);
        const scanLoop = forIn(keyIdentifier, valueExpression, [
            ifStatement(not(knownKeyCondition(keyIdentifier, fieldNames)), [sink.failure]),
        ]);
        bodyStatements.push(scanLoop);
    }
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
 * Fast path: per-field direct property access + `in` check, replacing the
 * `for..in` + switch dispatch. Inline-cacheable on stable input shapes;
 * the happy path skips presence checks entirely.
 */
function emitObjectFastPath(
    ir: ObjectIR,
    valueExpression: ts.Expression,
    sink: ReturnSink | AccumulateSink,
    state: State,
): ts.Statement[] {
    const fields = Object.entries(ir.fields);
    const mode = ir.mode;
    const trackUnrecognized = mode === 'strict' || mode === 'strip';

    const issueIdentifier = freshIdentifier(state, 'issue');
    const bodyStatements: ts.Statement[] = [
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
    ];
    const hasExtrasIdentifier = mode === 'strip' ? freshIdentifier(state, 'hasExtras') : undefined;
    if (hasExtrasIdentifier !== undefined) {
        bodyStatements.push(letStatement(hasExtrasIdentifier, undefined, falseLiteral));
    }

    // Phase 1: validate present fields in schema order. For required fields
    // we accumulate issues into `_issue` directly so the tree order matches
    // the runtime (present-field issues come before missing-field issues).
    // The field-value identifiers are declared at outer scope so the strip-
    // mode sanitiser can read them after the if-block. The presence flag for
    // required fields is also cached so phase 2 can reuse it without a
    // second `in` check.
    const fieldValueIdentifiers = new Map<string, ts.Identifier>();
    const presenceIdentifiers = new Map<string, ts.Identifier>();
    for (const [fieldName, fieldIR] of fields) {
        const optional = isFieldOptional(fieldIR);
        const fieldValueIdentifier = freshIdentifier(state, 'value');
        fieldValueIdentifiers.set(fieldName, fieldValueIdentifier);
        bodyStatements.push(letStatement(fieldValueIdentifier, unknownType));

        const fieldSink: Sink = {
            kind: 'accumulate',
            issueIdentifier,
            keyExpression: stringLiteral(fieldName),
        };

        if (optional) {
            // Optional fields: just access and validate. The optional IR emit
            // handles `undefined` (missing or explicit) by skipping the inner
            // validation, which matches the runtime. A refine above the optional
            // would still run its predicate, so that field is read only when present.
            const checkStatements: ts.Statement[] = [
                assign(fieldValueIdentifier, recordAccess(valueExpression, stringLiteral(fieldName))),
                ...emitValidation(fieldIR, fieldValueIdentifier, fieldSink, state),
            ];
            if (refinesAbsentOptional(fieldIR)) {
                bodyStatements.push(
                    ifStatement(
                        binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, valueExpression),
                        checkStatements,
                    ),
                );
            } else {
                bodyStatements.push(...checkStatements);
            }
        } else {
            // Required: gate on `KEY in value` so missing keys take the
            // missing_value branch in phase 2 instead of the typecheck path
            // (which would emit invalid_type instead). Cache the result so
            // phase 2 doesn't recompute it.
            const presenceIdentifier = freshIdentifier(state, 'has');
            presenceIdentifiers.set(fieldName, presenceIdentifier);
            bodyStatements.push(
                constStatement(
                    presenceIdentifier,
                    undefined,
                    binary(stringLiteral(fieldName), ts.SyntaxKind.InKeyword, valueExpression),
                ),
            );
            const presentBranch: ts.Statement[] = [
                assign(fieldValueIdentifier, recordAccess(valueExpression, stringLiteral(fieldName))),
                ...emitValidation(fieldIR, fieldValueIdentifier, fieldSink, state),
            ];
            bodyStatements.push(ifStatement(presenceIdentifier, presentBranch));
        }
    }

    // Phase 2: emit missing_value for absent required fields, in schema order.
    for (const [fieldName, fieldIR] of fields) {
        if (isFieldOptional(fieldIR)) {
            continue;
        }
        const presenceIdentifier = presenceIdentifiers.get(fieldName);
        if (presenceIdentifier === undefined) {
            continue;
        }
        bodyStatements.push(
            ifStatement(not(presenceIdentifier), [
                assign(
                    issueIdentifier,
                    call(identifier('addIssue'), [
                        issueIdentifier,
                        nestExpression(stringLiteral(fieldName), leafExpression('missing_value')),
                    ]),
                ),
            ]),
        );
    }

    // Phase 3: unrecognised key detection (strict/strip).
    if (trackUnrecognized) {
        const keyIdentifier = freshIdentifier(state, 'key');
        const isKnown = knownKeyCondition(
            keyIdentifier,
            fields.map(([fieldName]) => fieldName),
        );
        const unrecognizedBranch: ts.Statement[] = [];
        if (hasExtrasIdentifier !== undefined) {
            unrecognizedBranch.push(assign(hasExtrasIdentifier, trueLiteral));
        }
        if (mode === 'strict') {
            unrecognizedBranch.push(
                assign(
                    issueIdentifier,
                    call(identifier('addIssue'), [
                        issueIdentifier,
                        nestExpression(keyIdentifier, leafExpression('unrecognized_key')),
                    ]),
                ),
            );
        }
        const scanLoop = forIn(keyIdentifier, valueExpression, [ifStatement(not(isKnown), unrecognizedBranch)]);
        bodyStatements.push(scanLoop);
    }

    bodyStatements.push(
        ifStatement(notEquals(issueIdentifier, undefinedExpression), [emitFailureRouting(issueIdentifier, sink)]),
    );

    if (mode === 'strip' && hasExtrasIdentifier !== undefined) {
        const sanitizedIdentifier = freshIdentifier(state, 'sanitized');
        const buildSanitized: ts.Statement[] = [constStatement(sanitizedIdentifier, recordType, objectLiteral({}))];
        for (const [name] of fields) {
            const valueIdentifier = fieldValueIdentifiers.get(name);
            if (valueIdentifier === undefined) {
                continue;
            }
            // Re-use the cached presence flag if we have one; otherwise the
            // field is optional and we test directly.
            const cachedPresence = presenceIdentifiers.get(name);
            const presenceExpression =
                cachedPresence ?? binary(stringLiteral(name), ts.SyntaxKind.InKeyword, valueExpression);
            buildSanitized.push(
                ifStatement(presenceExpression, [
                    assign(elementAccess(sanitizedIdentifier, stringLiteral(name)), valueIdentifier),
                ]),
            );
        }
        if (sink.kind === 'return') {
            bodyStatements.push(
                ifStatement(hasExtrasIdentifier, [
                    ...buildSanitized,
                    returnStatement(successPayload(sanitizedIdentifier, sink.outputType)),
                ]),
            );
            const trailingSuccess = emitSuccessRouting(sink);
            if (trailingSuccess !== undefined) {
                bodyStatements.push(trailingSuccess);
            }
        } else if (sink.outputSlot !== undefined) {
            const slot = sink.outputSlot;
            bodyStatements.push(
                ifStatement(hasExtrasIdentifier, [
                    ...buildSanitized,
                    assign(slot.target, sanitizedIdentifier),
                    assign(slot.isModified, trueLiteral),
                ]),
            );
        }
    } else if (sink.kind === 'return') {
        const trailingSuccess = emitSuccessRouting(sink);
        if (trailingSuccess !== undefined) {
            bodyStatements.push(trailingSuccess);
        }
    }

    const typeFailure = emitFailureRouting(leafExpression('invalid_type', { expected: stringLiteral('object') }), sink);
    // `isPlainObject` is always spliced for object schemas (analyzeNeeds), so call it rather than re-inlining a copy
    // that can drift from paseri-lib's predicate (the `constructor` / `Array.isArray` cases are easy to miss inline).
    const isNotPlainObject = not(call(identifier('isPlainObject'), [valueExpression]));
    if (sink.kind === 'return') {
        return [ifStatement(isNotPlainObject, [typeFailure]), ...bodyStatements];
    }
    return [ifStatement(isNotPlainObject, [typeFailure], bodyStatements)];
}

export { emitObjectFastPath, emitObjectFastPathReject };
