import type { IR, IRGraph as LibIRGraph } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    binary,
    block,
    booleanType,
    call,
    castTo,
    constStatement,
    equals,
    falseLiteral,
    identifier,
    ifStatement,
    letStatement,
    newExpression,
    not,
    notEquals,
    numericLiteral,
    objectLiteral,
    property,
    returnStatement,
    stringLiteral,
    trueLiteral,
    typeReference,
    typeUnion,
    undefinedExpression,
    undefinedType,
    unknownType,
} from './builders.ts';
import { declareStoredResults, emitCallbackPass, tryCollectStoredResults } from './callback-pass.ts';
import { computeNamedCanModify, modifies } from './can-modify.ts';
import { emitNamedTypeAliases, emitType } from './emit-type.ts';
import { emitArray } from './emitters/array.ts';
import { emitBigInt } from './emitters/bigint.ts';
import { emitBoolean } from './emitters/boolean.ts';
import { emitChain } from './emitters/chain.ts';
import { emitDate } from './emitters/date.ts';
import { emitDefault } from './emitters/default.ts';
import { emitDuration } from './emitters/duration.ts';
import { emitEnum } from './emitters/enum.ts';
import { emitInstant } from './emitters/instant.ts';
import { emitLiteral } from './emitters/literal.ts';
import { emitMap } from './emitters/map.ts';
import { emitNever } from './emitters/never.ts';
import { emitNull } from './emitters/null.ts';
import { emitNullable } from './emitters/nullable.ts';
import { emitNumber } from './emitters/number.ts';
import { SHAPE_ENTRY_ELIGIBLE_KINDS } from './emitters/object/common.ts';
import { emitObject, emitObjectInline, tryEmitShapeEntryBody } from './emitters/object/index.ts';
import { subtreeHasRef } from './emitters/object/outline.ts';
import { tryShapeStoringResults, tryShapeWithoutCallbacks } from './emitters/object/shape.ts';
import { emitOptional } from './emitters/optional.ts';
import { emitPlainDate } from './emitters/plainDate.ts';
import { emitPlainDateTime } from './emitters/plainDateTime.ts';
import { emitPlainMonthDay } from './emitters/plainMonthDay.ts';
import { emitPlainTime } from './emitters/plainTime.ts';
import { emitPlainYearMonth } from './emitters/plainYearMonth.ts';
import { emitRecord } from './emitters/record.ts';
import { emitRef, rejectFunctionName, stopFunctionName } from './emitters/ref.ts';
import { emitRefine } from './emitters/refine/index.ts';
import { emitSet } from './emitters/set.ts';
import { emitString } from './emitters/string.ts';
import { emitSymbol } from './emitters/symbol.ts';
import { emitTuple } from './emitters/tuple.ts';
import { emitUndefined } from './emitters/undefined.ts';
import { findDiscriminator } from './emitters/union/discriminator.ts';
import { emitUnion } from './emitters/union/index.ts';
import { tryEmitUnionMembersPass, tryEmitUnionMembersRejectPass } from './emitters/union/members-pass.ts';
import { emitUnknown } from './emitters/unknown.ts';
import { emitZonedDateTime } from './emitters/zonedDateTime.ts';
import {
    emitSuccessRouting,
    failurePayload,
    leafExpression,
    successBoxType,
    successPayload,
    successProbe,
} from './issues.ts';
import { containsCallback } from './reject-support.ts';
import { ResolutionError } from './resolver.ts';
import { RUNTIME_SOURCE } from './runtime.gen.ts';
import { shareLocals } from './share-locals.ts';
import { simplifyUnions } from './simplify-unions.ts';
import {
    type AccumulateSink,
    defaultNeedsFreeze,
    freshIdentifier,
    makeState,
    type RejectSink,
    type Sink,
    type State,
} from './state.ts';

// `toSource` is public, so a direct reference to paseri-lib's IRGraph would leak as a private-type-ref in deno doc.
// Keep this local @internal alias rather than inlining it.
/** @internal */
type IRGraph = LibIRGraph;

const { factory } = ts;

/**
 * Options controlling how {@linkcode toSource} names and resolves the generated module.
 */
interface ToSourceOptions {
    /**
     * Name of the exported object. The compiled module exports a single `const ${name}` mirroring the runtime
     * schema's surface (`.safeParse`, `.parse`, `.is`, `['~standard']`), so it is a drop-in for a runtime schema of the
     * same name — `name: 'Greeting'` exports a `Greeting` usable as `Greeting.safeParse(...)` or `someLib(Greeting)`.
     */
    readonly name: string;
    /**
     * Packages that `refine` and `chain` callbacks may import from. The compiled module repeats these imports, so each
     * package must be installed wherever it runs. A callback that imports from any other package, directly or through a
     * helper, fails to compile. Imports from your own files need no listing, and `@paseri/paseri` is always allowed,
     * including its subpaths and its `jsr:` and `npm:` forms.
     */
    readonly trustedBareSpecifiers?: readonly string[];
}

// Helpers spliced into compiled validators. `RUNTIME_SOURCE` is the verbatim text of `runtime.ts`, embedded by
// `deno task generate_runtime` so it travels with the module (a disk read off `import.meta.url` breaks when the
// package is loaded from a remote JSR URL). Parsed once at module load; `selectRuntimeStatements()` filters to
// those each schema needs.
const RUNTIME_AST = ts.createSourceFile('runtime.ts', RUNTIME_SOURCE, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);

function statementName(statement: ts.Statement): string | undefined {
    if (ts.isTypeAliasDeclaration(statement)) {
        return statement.name.text;
    }
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
        return statement.name.text;
    }
    if (ts.isClassDeclaration(statement) && statement.name !== undefined) {
        return statement.name.text;
    }
    return undefined;
}

function selectRuntimeStatements(needs: ReadonlySet<string>): ts.Statement[] {
    const result: ts.Statement[] = [];
    for (const statement of RUNTIME_AST.statements) {
        const name = statementName(statement);
        if (name !== undefined && needs.has(name)) {
            result.push(statement);
        }
    }
    return result;
}

/**
 * Walks the IR graph to determine which inlined utilities (`isPlainObject`, `deepFreeze`) to splice and whether
 * `addIssue` is imported. The result/issue/message contract is always imported from `@paseri/paseri/internal`.
 */
function analyzeNeeds(graph: IRGraph): Set<string> {
    const needs = new Set<string>();
    const seen = new WeakSet<IR>();
    function walk(node: IR): void {
        if (seen.has(node)) {
            return;
        }
        seen.add(node);
        switch (node.kind) {
            case 'object':
                needs.add('isPlainObject');
                needs.add('addIssue');
                for (const field of Object.values(node.fields)) {
                    walk(field);
                }
                return;
            case 'record':
                needs.add('isPlainObject');
                needs.add('addIssue');
                walk(node.element);
                return;
            case 'array':
            case 'set':
                needs.add('addIssue');
                walk(node.element);
                return;
            case 'map':
                needs.add('addIssue');
                walk(node.key);
                walk(node.value);
                return;
            case 'tuple':
                needs.add('addIssue');
                for (const element of node.elements) {
                    walk(element);
                }
                return;
            case 'union':
                needs.add('addIssue');
                for (const member of node.members) {
                    walk(member);
                }
                return;
            case 'optional':
            case 'nullable':
                walk(node.inner);
                return;
            case 'default':
                // Object defaults are wrapped in `deepFreeze(...)` (see registerDefault); primitives are emitted
                // directly and need no helper.
                if (defaultNeedsFreeze(node.value)) {
                    needs.add('deepFreeze');
                }
                walk(node.inner);
                return;
            case 'refine':
                // Accumulate-sink branch routes failures via addIssue.
                needs.add('addIssue');
                walk(node.inner);
                return;
            case 'chain':
                // Chain validates from/to with an internal accumulator and routes the final outcome through addIssue.
                needs.add('addIssue');
                walk(node.from);
                walk(node.to);
                return;
            default:
                return;
        }
    }
    walk(graph.entry);
    for (const named of Object.values(graph.named)) {
        walk(named);
    }
    return needs;
}

/**
 * Builds the generated module's import of the result/message contract from the internal subpath. `addIssue` is
 * included only when a container accumulates issues; the rest are always imported (unused imports are harmless —
 * `noUnusedLocals` is off — and every non-trivial schema uses them).
 */
function internalImportStatement(needs: ReadonlySet<string>): string {
    const values = needs.has('addIssue')
        ? ['addIssue', 'isParseSuccess', 'issueCodes', 'ParseErrorResult', 'PaseriError']
        : ['isParseSuccess', 'issueCodes', 'ParseErrorResult', 'PaseriError'];
    const types = [
        'type CustomIssueCode',
        'type InternalParseResult',
        'type ParseResult',
        'type StandardSchemaV1',
        'type Translations',
        'type TreeNode',
    ];
    return `import { ${[...values, ...types].join(', ')} } from '@paseri/paseri/internal';`;
}

/**
 * Routes an IR node to its kind-specific emitter and returns the statements to splice into the caller. Throws
 * `ResolutionError` when the node itself is an `unsupported` marker that paseri-lib's introspect couldn't serialise
 * (children recurse through their own emitters).
 */
function emitValidation(ir: IR, valueExpression: ts.Expression, sink: Sink, state: State): ts.Statement[] {
    // Under an exit, a subtree that cannot change the value needs only a yes/no check.
    if (
        sink.kind === 'accumulate' &&
        sink.exit !== undefined &&
        sink.outputSlot === undefined &&
        !modifies(ir, state)
    ) {
        return emitValidation(ir, valueExpression, { kind: 'reject', failure: sink.exit }, state);
    }
    switch (ir.kind) {
        case 'string':
            return emitString(ir, valueExpression, sink, state);
        case 'number':
            return emitNumber(ir, valueExpression, sink, state);
        case 'bigint':
            return emitBigInt(ir, valueExpression, sink, state);
        case 'boolean':
            return emitBoolean(valueExpression, sink);
        case 'symbol':
            return emitSymbol(valueExpression, sink);
        case 'null':
            return emitNull(valueExpression, sink);
        case 'undefined':
            return emitUndefined(valueExpression, sink);
        case 'never':
            return emitNever(valueExpression, sink);
        case 'unknown':
            return emitUnknown(valueExpression, sink);
        case 'literal':
            return emitLiteral(ir, valueExpression, sink);
        case 'enum':
            return emitEnum(ir, valueExpression, sink, state);
        case 'array':
            return emitArray(ir, valueExpression, sink, state);
        case 'tuple':
            return emitTuple(ir, valueExpression, sink, state);
        case 'set':
            return emitSet(ir, valueExpression, sink, state);
        case 'map':
            return emitMap(ir, valueExpression, sink, state);
        case 'record':
            return emitRecord(ir, valueExpression, sink, state);
        case 'object':
            return emitObject(ir, valueExpression, sink, state);
        case 'union':
            return emitUnion(ir, valueExpression, sink, state);
        case 'optional':
            return emitOptional(ir, valueExpression, sink, state);
        case 'nullable':
            return emitNullable(ir, valueExpression, sink, state);
        case 'default':
            return emitDefault(ir, valueExpression, sink, state);
        case 'date':
            return emitDate(ir, valueExpression, sink, state);
        case 'duration':
            return emitDuration(valueExpression, sink);
        case 'instant':
            return emitInstant(ir, valueExpression, sink, state);
        case 'plainDate':
            return emitPlainDate(ir, valueExpression, sink, state);
        case 'plainDateTime':
            return emitPlainDateTime(ir, valueExpression, sink, state);
        case 'plainMonthDay':
            return emitPlainMonthDay(valueExpression, sink);
        case 'plainTime':
            return emitPlainTime(ir, valueExpression, sink, state);
        case 'plainYearMonth':
            return emitPlainYearMonth(ir, valueExpression, sink, state);
        case 'zonedDateTime':
            return emitZonedDateTime(ir, valueExpression, sink, state);
        case 'ref':
            return emitRef(ir, valueExpression, sink, state);
        case 'refine':
            return emitRefine(ir, valueExpression, sink, state);
        case 'chain':
            return emitChain(ir, valueExpression, sink, state);
        case 'unsupported':
            throw new ResolutionError(`Cannot compile an unsupported IR node (${ir.schema}): ${ir.reason}`);
    }
}

const DEFAULT_MAX_DEPTH = 1000;
const numberType = factory.createKeywordTypeNode(ts.SyntaxKind.NumberKeyword);

interface EntryParameters {
    readonly valueParameter: ts.Identifier;
    readonly optionsParameter: ts.Identifier;
    readonly setupStatements: ts.Statement[];
    readonly parameters: ts.ParameterDeclaration[];
}

/**
 * Builds the optional `options?: { maxDepth?: number }` parameter shared by the validator and its `safeParse` /
 * `parse` wrappers, so every generated entry point exposes an identical signature.
 */
function buildOptionsParameter(optionsParameter: ts.Identifier): ts.ParameterDeclaration {
    const optionsType = factory.createTypeLiteralNode([
        factory.createPropertySignature(
            undefined,
            'maxDepth',
            factory.createToken(ts.SyntaxKind.QuestionToken),
            numberType,
        ),
    ]);
    return factory.createParameterDeclaration(
        undefined,
        undefined,
        optionsParameter,
        factory.createToken(ts.SyntaxKind.QuestionToken),
        optionsType,
    );
}

/**
 * Builds the `(value, options?)` parameter list and `maxDepth` setup for an entry function, and — as a side effect —
 * points `state.currentDepth` / `state.maxDepthIdentifier` at the new scope so nested `ref` emits thread depth
 * correctly. Always emitted: a non-recursive schema never reads `maxDepth` for depth (the identifiers just go unread
 * without refs) but must still validate it, which the guard below does.
 */
function buildEntryParameters(state: State): EntryParameters {
    const valueParameter = identifier('value');
    const optionsParameter = identifier('options');
    const parameters: ts.ParameterDeclaration[] = [
        factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
        buildOptionsParameter(optionsParameter),
    ];

    const maxDepthIdentifier = identifier('maxDepth');
    const optionsMaxDepth = factory.createPropertyAccessChain(
        optionsParameter,
        factory.createToken(ts.SyntaxKind.QuestionDotToken),
        'maxDepth',
    );
    const maxDepthExpression = factory.createBinaryExpression(
        optionsMaxDepth,
        ts.SyntaxKind.QuestionQuestionToken,
        numericLiteral(DEFAULT_MAX_DEPTH),
    );
    const setupStatements: ts.Statement[] = [constStatement(maxDepthIdentifier, numberType, maxDepthExpression)];
    // Mirror the runtime's safeParse/parse guard so the generated validator rejects an invalid maxDepth
    // identically (rather than silently accepting NaN/Infinity/0/1.5 — NaN would otherwise disable the depth cap
    // and let cyclic/deep input recurse unbounded).
    setupStatements.push(
        ifStatement(
            binary(
                not(call(property(identifier('Number'), 'isInteger'), [maxDepthIdentifier])),
                ts.SyntaxKind.BarBarToken,
                binary(maxDepthIdentifier, ts.SyntaxKind.LessThanToken, numericLiteral(1)),
            ),
            [
                factory.createThrowStatement(
                    newExpression(identifier('Error'), undefined, [
                        stringLiteral('maxDepth must be a positive integer.'),
                    ]),
                ),
            ],
        ),
    );

    state.currentDepth = numericLiteral(0);
    state.maxDepthIdentifier = maxDepthIdentifier;

    return { valueParameter, optionsParameter, setupStatements, parameters };
}

function buildEntryFunction(
    name: string,
    parameters: readonly ts.ParameterDeclaration[],
    bodyStatements: readonly ts.Statement[],
    outputType: ts.TypeNode,
): ts.FunctionDeclaration {
    // Always internal — the only export is the `${name}` object (`export { _schema as ${name} }`).
    return factory.createFunctionDeclaration(
        undefined,
        undefined,
        name,
        undefined,
        parameters,
        typeReference('InternalParseResult', [outputType]),
        block(bodyStatements),
    );
}

/**
 * Emits the internal throwing `parse${Name}` wrapper: delegates to `safeParse${Name}`, returning the bare value on
 * success and throwing `PaseriError` on failure (mirroring paseri-lib's runtime `parse`). Aliased onto `${Name}` as
 * its `parse` method.
 */
function buildThrowingWrapper(
    parseName: string,
    safeParseName: string,
    outputType: ts.TypeNode,
    fastParseName: string | undefined,
    slowParseName: string,
    slowValidatorName: string | undefined,
): ts.FunctionDeclaration[] {
    const valueParameter = identifier('value');
    const optionsParameter = identifier('options');
    const parameters: ts.ParameterDeclaration[] = [
        factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
        buildOptionsParameter(optionsParameter),
    ];
    const safeParseArguments: ts.Expression[] = [valueParameter, optionsParameter];
    const slowBody = (value: ts.Identifier, options: ts.Identifier): ts.Statement[] => {
        const resultIdentifier = identifier('result');
        return [
            constStatement(resultIdentifier, undefined, call(identifier(safeParseName), [value, options])),
            ifStatement(property(resultIdentifier, 'ok'), [returnStatement(property(resultIdentifier, 'value'))]),
            factory.createThrowStatement(
                newExpression(identifier('PaseriError'), undefined, [property(resultIdentifier, 'issue')]),
            ),
        ];
    };
    if (fastParseName === undefined) {
        return [
            factory.createFunctionDeclaration(
                undefined,
                undefined,
                parseName,
                undefined,
                parameters,
                outputType,
                block(slowBody(valueParameter, optionsParameter)),
            ),
        ];
    }
    const slowValueParameter = identifier('value');
    const slowOptionsParameter = identifier('options');
    const slowParameters: ts.ParameterDeclaration[] = [
        factory.createParameterDeclaration(undefined, undefined, slowValueParameter, undefined, unknownType),
        buildOptionsParameter(slowOptionsParameter),
    ];
    // After the direct parse gives up, the split's slow validator finishes the job, as the runtime's `parse` does.
    // Going through `safeParse` would run the fast path, and any callback in it, a second time.
    const slowResultIdentifier = identifier('result');
    const slowValidatorBody: ts.Statement[] =
        slowValidatorName === undefined
            ? slowBody(slowValueParameter, slowOptionsParameter)
            : [
                  constStatement(
                      slowResultIdentifier,
                      undefined,
                      call(identifier(slowValidatorName), [slowValueParameter, slowOptionsParameter]),
                  ),
                  ifStatement(equals(slowResultIdentifier, undefinedExpression), [
                      returnStatement(castTo(slowValueParameter, outputType)),
                  ]),
                  ifStatement(call(identifier('isParseSuccess'), [slowResultIdentifier]), [
                      returnStatement(property(slowResultIdentifier, 'value')),
                  ]),
                  factory.createThrowStatement(
                      newExpression(identifier('PaseriError'), undefined, [slowResultIdentifier]),
                  ),
              ];
    const slowFunction = factory.createFunctionDeclaration(
        undefined,
        undefined,
        slowParseName,
        undefined,
        slowParameters,
        outputType,
        block(slowValidatorBody),
    );
    const directIdentifier = identifier('direct');
    const directStatements: ts.Statement[] = [
        constStatement(directIdentifier, undefined, call(identifier(fastParseName), safeParseArguments)),
        ifStatement(notEquals(directIdentifier, undefinedExpression), [returnStatement(directIdentifier)]),
        returnStatement(call(identifier(slowParseName), safeParseArguments)),
    ];
    const parseFunction = factory.createFunctionDeclaration(
        undefined,
        undefined,
        parseName,
        undefined,
        parameters,
        outputType,
        block(directStatements),
    );
    return [parseFunction, slowFunction];
}

/**
 * Emits the `safeParse${Name}` wrapper: calls the shared `_validate${Name}` and resolves its `InternalParseResult`
 * to a `ParseResult` (mirroring paseri-lib's runtime `safeParse`) — `undefined` → success with the untouched input,
 * a success box passes through, a raw `TreeNode` becomes a `ParseErrorResult`. Aliased onto `${Name}` as its
 * `safeParse` method.
 */
function buildSafeParseWrapper(
    safeParseName: string,
    validateName: string,
    outputType: ts.TypeNode,
): ts.FunctionDeclaration {
    const valueParameter = identifier('value');
    const optionsParameter = identifier('options');
    const parameters: ts.ParameterDeclaration[] = [
        factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
        buildOptionsParameter(optionsParameter),
    ];
    const validateArguments: ts.Expression[] = [valueParameter, optionsParameter];
    const resultIdentifier = identifier('result');
    const statements: ts.Statement[] = [
        constStatement(resultIdentifier, undefined, call(identifier(validateName), validateArguments)),
        ifStatement(equals(resultIdentifier, undefinedExpression), [
            returnStatement(successPayload(valueParameter, outputType)),
        ]),
        ifStatement(call(identifier('isParseSuccess'), [resultIdentifier]), [returnStatement(resultIdentifier)]),
        returnStatement(failurePayload(resultIdentifier)),
    ];
    return factory.createFunctionDeclaration(
        undefined,
        undefined,
        safeParseName,
        undefined,
        parameters,
        typeReference('ParseResult', [outputType]),
        block(statements),
    );
}

/**
 * Emits the internal `_is${Name}` function(s): whether the value is valid, the same answer as
 * `safeParse${Name}(...).ok` (mirroring paseri-lib's runtime `is`). `_is${Name}` is aliased onto `${Name}` as its `is`
 * method. It stops at the first failed check. When the validator splits, `_is${Name}` runs the same shape check, or
 * the validator calls `_is${Name}` for it (see `buildIsBackedSplit`). If that check is exact, a failed check returns
 * `false` and nothing else is emitted. If it is not exact, `_is${Name}` calls `_isSlow${Name}`. An unsplit validator
 * gets one reject entry. `_isSlow${Name}` and the reject entry call a `_is_${name}` for each cyclic named entry.
 */
function buildIsFunctions(
    isName: string,
    isSlowName: string,
    graph: IRGraph,
    validatorSplit: SplitFunctions | undefined,
    state: State,
): ts.FunctionDeclaration[] {
    if (validatorSplit?.isEntry !== undefined) {
        return [validatorSplit.isEntry];
    }
    // Known from the validator's shape check, so reject functions an exact entry never calls are not emitted at all.
    if (validatorSplit?.shapeExact === true) {
        const exactEntry = tryEmitIsEntry(isName, graph.entry, () => returnStatement(falseLiteral), state);
        if (exactEntry?.shapeExact === true) {
            return [exactEntry.entryFunction];
        }
    }
    const functions: ts.FunctionDeclaration[] = [];
    for (const [name, ir] of Object.entries(graph.named)) {
        if (state.cyclicNames.has(name)) {
            functions.push(emitNamedRejectFunction(name, ir, state));
        }
    }
    const isSlowCall = (entry: EntryParameters): ts.Statement =>
        returnStatement(call(identifier(isSlowName), [entry.valueParameter, entry.optionsParameter]));
    if (containsCallback(graph.entry, state)) {
        const callbackPass = tryEmitCallbackPassIs(isName, isSlowName, graph.entry, state);
        functions.push(...(callbackPass ?? [buildRejectIsEntry(isName, graph.entry, state)]));
        return functions;
    }
    const splitEntry =
        validatorSplit === undefined ? undefined : tryEmitIsEntry(isName, graph.entry, isSlowCall, state);
    if (splitEntry === undefined) {
        functions.push(buildRejectIsEntry(isName, graph.entry, state));
        return functions;
    }
    functions.push(buildRejectIsEntry(isSlowName, graph.entry, state), splitEntry.entryFunction);
    return functions;
}

/**
 * The statements of a reject function's body. An object root is the body itself, as in `_validate${Name}`; any
 * object nested in it outlines into a boolean helper (see `emitObject`).
 */
function emitRejectBody(ir: IR, valueExpression: ts.Expression, sink: RejectSink, state: State): ts.Statement[] {
    if (ir.kind === 'object') {
        return emitObjectInline(ir, valueExpression, sink, state);
    }
    return emitValidation(ir, valueExpression, sink, state);
}

/** The body followed by `return true`, unless it already ends in a return. */
function withTrailingAccept(body: readonly ts.Statement[]): ts.Statement[] {
    if (endsWithReturn(body)) {
        return [...body];
    }
    return [...body, returnStatement(trueLiteral)];
}

/**
 * Emits a reject function with the entry's `(value, options?)` parameters that checks the value under a reject sink,
 * building no issue or output: the first failed check returns `false`, and reaching the end returns `true`. Shares the
 * validator's `maxDepth` setup, so an invalid `maxDepth` throws the same error.
 */
function buildRejectIsEntry(isName: string, ir: IR, state: State): ts.FunctionDeclaration {
    const entry = buildEntryParameters(state);
    const sink: RejectSink = { kind: 'reject', failure: returnStatement(falseLiteral) };
    const body = emitRejectBody(ir, entry.valueParameter, sink, state);
    return factory.createFunctionDeclaration(
        undefined,
        undefined,
        isName,
        undefined,
        entry.parameters,
        booleanType,
        block([...entry.setupStatements, ...withTrailingAccept(body)]),
    );
}

/**
 * A `_is${Name}` running the validator's shape check, which returns `true` on a match and runs `slowCall` wherever
 * the check fails, and whether that check is exact (see `State.shapeInexactMarks`). Undefined when the IR isn't
 * shape-checkable.
 */
function tryEmitIsEntry(
    isName: string,
    ir: IR,
    slowCall: (entry: EntryParameters) => ts.Statement,
    state: State,
): { readonly entryFunction: ts.FunctionDeclaration; readonly shapeExact: boolean } | undefined {
    const entry = buildEntryParameters(state);
    const marksBefore = state.shapeInexactMarks;
    const shapeEntryBody = tryEmitShapeEntryBody(ir, entry.valueParameter, slowCall(entry), 'boolean', state);
    if (shapeEntryBody === undefined) {
        return undefined;
    }
    const entryFunction = factory.createFunctionDeclaration(
        undefined,
        undefined,
        isName,
        undefined,
        entry.parameters,
        booleanType,
        block([...entry.setupStatements, ...shapeEntryBody]),
    );
    return { entryFunction, shapeExact: state.shapeInexactMarks === marksBefore };
}

/**
 * Emits `_is_${name}(value, depth, maxDepth): boolean`, the reject form of a cyclic named entry. Mirrors
 * `emitNamedFunction`'s depth accounting: `false` once `depth >= maxDepth`, and refs inside pass `depth + 1`.
 */
function emitNamedRejectFunction(name: string, ir: IR, state: State): ts.FunctionDeclaration {
    const valueParameter = identifier('value');
    const depthParameter = identifier('depth');
    const maxDepthParameter = identifier('maxDepth');

    state.currentDepth = binary(depthParameter, ts.SyntaxKind.PlusToken, numericLiteral(1));
    state.maxDepthIdentifier = maxDepthParameter;

    const failure = returnStatement(falseLiteral);
    const sink: RejectSink = { kind: 'reject', failure };
    const tooDeepCheck = ifStatement(binary(depthParameter, ts.SyntaxKind.GreaterThanEqualsToken, maxDepthParameter), [
        failure,
    ]);
    const body = emitRejectBody(ir, valueParameter, sink, state);
    return factory.createFunctionDeclaration(
        undefined,
        undefined,
        rejectFunctionName(name),
        undefined,
        [
            factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
            factory.createParameterDeclaration(undefined, undefined, depthParameter, undefined, numberType),
            factory.createParameterDeclaration(undefined, undefined, maxDepthParameter, undefined, numberType),
        ],
        booleanType,
        block([tooDeepCheck, ...withTrailingAccept(body)]),
    );
}

/**
 * Emits the module's sole export: the `${name}` object. `safeParse`/`parse`/`is` alias the internal entry functions;
 * `~standard` implements the Standard Schema spec over the internal validator directly: a success returns the
 * spec's `{ value }` without the intermediate ParseResult, a failure maps `messages(locale)` to `issues`. The
 * props object is frozen so a consumer patching the shared surface fails loudly; the freeze call's explicit
 * type argument keeps `validate`'s params contextually typed. The `typeof` intersection gives the value an
 * explicit type for `isolatedDeclarations`.
 *
 * Bound internally as `_schema` and surfaced via `export { _schema as ${name} }` rather than `export const
 * ${name}`: an export alias creates no module-scope binding, so a schema named after a global the validator body
 * uses (`Set`, `Map`, `Date`, …) can't shadow it and break the body.
 */
function buildStandardSchemaObject(
    name: string,
    validateName: string,
    safeParseName: string,
    parseName: string,
    isName: string,
    outputType: ts.TypeNode,
): ts.Statement[] {
    const valueParameter = identifier('value');
    const optionsParameter = identifier('options');
    const resultIdentifier = identifier('result');

    const resultStatement = constStatement(
        resultIdentifier,
        undefined,
        call(identifier(validateName), [valueParameter]),
    );
    const undefinedReturn = ifStatement(equals(resultIdentifier, undefinedExpression), [
        returnStatement(objectLiteral({ value: castTo(valueParameter, outputType) })),
    ]);
    const boxReturn = ifStatement(successProbe(resultIdentifier), [
        returnStatement(
            objectLiteral({ value: property(castTo(resultIdentifier, successBoxType(outputType)), 'value') }),
        ),
    ]);
    // options?.libraryOptions?.locale as Translations | undefined
    const localeAccess = factory.createPropertyAccessChain(
        factory.createPropertyAccessChain(
            optionsParameter,
            factory.createToken(ts.SyntaxKind.QuestionDotToken),
            'libraryOptions',
        ),
        factory.createToken(ts.SyntaxKind.QuestionDotToken),
        'locale',
    );
    const localeCast = castTo(localeAccess, typeUnion([typeReference('Translations'), undefinedType]));
    const issuesReturn = returnStatement(
        objectLiteral({
            issues: call(property(failurePayload(castTo(resultIdentifier, typeReference('TreeNode'))), 'messages'), [
                localeCast,
            ]),
        }),
    );

    const validateMethod = factory.createMethodDeclaration(
        undefined,
        undefined,
        'validate',
        undefined,
        undefined,
        [
            factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, undefined),
            factory.createParameterDeclaration(
                undefined,
                undefined,
                optionsParameter,
                factory.createToken(ts.SyntaxKind.QuestionToken),
                undefined,
            ),
        ],
        undefined,
        block([resultStatement, undefinedReturn, boxReturn, issuesReturn]),
    );

    // The explicit type argument keeps the literal (and so validate's params) contextually typed;
    // bare Object.freeze would infer from the literal and leave the params implicitly any.
    const standardProps = factory.createCallExpression(
        property(identifier('Object'), 'freeze'),
        [typeReference('StandardSchemaV1.Props', [unknownType, outputType])],
        [
            factory.createObjectLiteralExpression(
                [
                    factory.createPropertyAssignment('version', numericLiteral(1)),
                    factory.createPropertyAssignment('vendor', stringLiteral('paseri')),
                    validateMethod,
                ],
                true,
            ),
        ],
    );

    const objectExpression = factory.createObjectLiteralExpression(
        [
            factory.createPropertyAssignment(stringLiteral('~standard'), standardProps),
            factory.createPropertyAssignment('safeParse', identifier(safeParseName)),
            factory.createPropertyAssignment('parse', identifier(parseName)),
            factory.createPropertyAssignment('is', identifier(isName)),
        ],
        true,
    );

    const annotation = factory.createIntersectionTypeNode([
        typeReference('StandardSchemaV1', [unknownType, outputType]),
        factory.createTypeLiteralNode([
            factory.createPropertySignature(
                undefined,
                'safeParse',
                undefined,
                factory.createTypeQueryNode(identifier(safeParseName)),
            ),
            factory.createPropertySignature(
                undefined,
                'parse',
                undefined,
                factory.createTypeQueryNode(identifier(parseName)),
            ),
            factory.createPropertySignature(
                undefined,
                'is',
                undefined,
                factory.createTypeQueryNode(identifier(isName)),
            ),
        ]),
    ]);

    const localName = '_schema';
    const objectDeclaration = factory.createVariableStatement(
        undefined,
        factory.createVariableDeclarationList(
            [factory.createVariableDeclaration(identifier(localName), undefined, annotation, objectExpression)],
            ts.NodeFlags.Const,
        ),
    );
    const exportDeclaration = factory.createExportDeclaration(
        undefined,
        false,
        factory.createNamedExports([factory.createExportSpecifier(false, localName, name)]),
    );
    return [objectDeclaration, exportDeclaration];
}

/**
 * Whether the emitted body already ends in an unconditional `return` — appending the trailing success return after
 * one would emit unreachable dead code (and, for large schemas, duplicate the full inline output type).
 */
function endsWithReturn(statements: readonly ts.Statement[]): boolean {
    const last = statements[statements.length - 1];
    return last !== undefined && ts.isReturnStatement(last);
}

/** Assembles a top-level `(value [, options]) => InternalParseResult<Infer>` validator from an IR. */
/**
 * The full validator. With `storedResults`, it also takes the results its caller's shape check stored, one optional
 * parameter each, and reads them in place of running those predicates again.
 */
function buildValidatorFunction(
    name: string,
    ir: IR,
    state: State,
    storedResults?: ReadonlyMap<IR, ts.Identifier>,
): ts.FunctionDeclaration {
    const entry = buildEntryParameters(state);
    const parameters = [...entry.parameters];
    const parameterResults = new Map<IR, ts.Identifier>();
    for (const refine of storedResults?.keys() ?? []) {
        const resultParameter = freshIdentifier(state, 'refined');
        parameterResults.set(refine, resultParameter);
        parameters.push(
            factory.createParameterDeclaration(
                undefined,
                undefined,
                resultParameter,
                factory.createToken(ts.SyntaxKind.QuestionToken),
                booleanType,
            ),
        );
    }
    const sink: Sink = { kind: 'return', valueExpression: entry.valueParameter, outputType: emitType(ir) };
    const savedResults = state.storedPredicateResults;
    state.storedPredicateResults = storedResults === undefined ? savedResults : parameterResults;
    let body: ts.Statement[];
    try {
        body = emitValidation(ir, entry.valueParameter, sink, state);
    } finally {
        state.storedPredicateResults = savedResults;
    }
    const trailingSuccess = emitSuccessRouting(sink);
    const statements: ts.Statement[] = [...entry.setupStatements, ...body];
    if (trailingSuccess !== undefined && !endsWithReturn(body)) {
        statements.push(trailingSuccess);
    }
    return buildEntryFunction(name, parameters, statements, emitType(ir));
}

/** The validator's split pair, and whether its shape check is exact (see `State.shapeInexactMarks`). */
interface SplitFunctions {
    readonly functions: ts.FunctionDeclaration[];
    readonly shapeExact: boolean;
    /** The `is` entry, when the validator calls it for its shape check. */
    readonly isEntry?: ts.FunctionDeclaration;
}

/**
 * Tries to emit a split pair (tiny shape-check entry + cold `_slow` validator) for object-typed entries whose
 * structure can be expressed as a pure boolean shape check. Both are internal validators returning
 * `InternalParseResult`. Returns undefined when the IR isn't shape-checkable; the caller falls back to a single
 * emitted validator.
 */
/**
 * Emits the direct strip parse entry: returns the rebuilt clone on shape success or `undefined` on any mismatch, so
 * `parse` skips the `safeParse` result box on success and hands a mismatch to the slow validator.
 */
function tryEmitDirectStripParseFunction(name: string, ir: IR, state: State): ts.FunctionDeclaration | undefined {
    const entry = buildEntryParameters(state);
    const shapeEntryBody = tryEmitShapeEntryBody(
        ir,
        entry.valueParameter,
        returnStatement(undefinedExpression),
        'value',
        state,
    );
    if (shapeEntryBody === undefined) {
        return undefined;
    }
    return factory.createFunctionDeclaration(
        undefined,
        undefined,
        name,
        undefined,
        entry.parameters,
        typeUnion([emitType(ir), undefinedType]),
        block([...entry.setupStatements, ...shapeEntryBody]),
    );
}

/**
 * The split for a schema holding a refine: a shape check that leaves the predicates out, then, inline, the predicates
 * alone, each run once. A value the check fails goes to the slow validator, which runs each one once itself. A union
 * without a discriminator gets a shape check per member instead. Undefined when the root can't be shaped.
 */
function tryEmitCallbackPassFunctions(
    validateName: string,
    slowName: string,
    ir: IR,
    state: State,
): SplitFunctions | undefined {
    if (ir.kind === 'union' && findDiscriminator(ir) === undefined) {
        const entry = buildEntryParameters(state);
        const body = tryEmitUnionMembersPass(ir, entry.valueParameter, emitType(ir), state);
        if (body === undefined) {
            return undefined;
        }
        const unionEntry = buildEntryFunction(
            validateName,
            entry.parameters,
            [...entry.setupStatements, ...body],
            emitType(ir),
        );
        return { functions: [unionEntry], shapeExact: false };
    }
    const storing = tryEmitStoringCallbackPassFunctions(validateName, slowName, ir, state);
    if (storing !== undefined) {
        return storing;
    }
    const pass = tryBuildCallbackPass(ir, state);
    if (pass === undefined) {
        return undefined;
    }
    const issueIdentifier = freshIdentifier(state, 'issue');
    const passStatements = [
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
        ...emitCallbackPass(
            ir,
            pass.entry.valueParameter,
            { kind: 'accumulate', issueIdentifier, keyExpression: undefined },
            state,
        ),
        returnStatement(issueIdentifier),
    ];
    const entryFunction = buildEntryFunction(
        validateName,
        pass.entry.parameters,
        [
            ...pass.entry.setupStatements,
            ifStatement(pass.shape, passStatements),
            returnStatement(call(identifier(slowName), pass.callArguments)),
        ],
        emitType(ir),
    );
    return { functions: [buildValidatorFunction(slowName, ir, state), entryFunction], shapeExact: false };
}

/**
 * The split for a schema whose predicates all sit at fixed places: a shape check that runs the predicates it reaches
 * and stores their results, which a value it fails hands to the slow validator.
 */
function tryEmitStoringCallbackPassFunctions(
    validateName: string,
    slowName: string,
    ir: IR,
    state: State,
): SplitFunctions | undefined {
    if (!SHAPE_ENTRY_ELIGIBLE_KINDS.has(ir.kind) || ir.kind === 'union') {
        return undefined;
    }
    const results = tryCollectStoredResults(ir, state);
    if (results === undefined || results.size === 0) {
        return undefined;
    }
    const entry = buildEntryParameters(state);
    const shape = tryShapeStoringResults(ir, entry.valueParameter, results, state);
    if (shape === undefined) {
        return undefined;
    }
    const entryFunction = buildEntryFunction(
        validateName,
        entry.parameters,
        [
            ...entry.setupStatements,
            ...declareStoredResults(results),
            ifStatement(shape, [returnStatement(undefinedExpression)]),
            returnStatement(
                call(identifier(slowName), [entry.valueParameter, entry.optionsParameter, ...results.values()]),
            ),
        ],
        emitType(ir),
    );
    return { functions: [buildValidatorFunction(slowName, ir, state, results), entryFunction], shapeExact: false };
}

/** `tryEmitCallbackPassFunctions` for `is`, with reject functions on both sides of the shape check. */
function tryEmitCallbackPassIs(
    isName: string,
    isSlowName: string,
    ir: IR,
    state: State,
): ts.FunctionDeclaration[] | undefined {
    if (ir.kind === 'union' && findDiscriminator(ir) === undefined) {
        const entry = buildEntryParameters(state);
        const body = tryEmitUnionMembersRejectPass(ir, entry.valueParameter, state);
        if (body === undefined) {
            return undefined;
        }
        return [
            factory.createFunctionDeclaration(
                undefined,
                undefined,
                isName,
                undefined,
                entry.parameters,
                booleanType,
                block([...entry.setupStatements, ...body]),
            ),
        ];
    }
    const pass = tryBuildCallbackPass(ir, state);
    if (pass === undefined) {
        return undefined;
    }
    const sink: RejectSink = { kind: 'reject', failure: returnStatement(falseLiteral) };
    const passStatements = withTrailingAccept(emitCallbackPass(ir, pass.entry.valueParameter, sink, state));
    const entryFunction = factory.createFunctionDeclaration(
        undefined,
        undefined,
        isName,
        undefined,
        pass.entry.parameters,
        booleanType,
        block([
            ...pass.entry.setupStatements,
            ifStatement(pass.shape, passStatements),
            returnStatement(call(identifier(isSlowName), pass.callArguments)),
        ]),
    );
    return [buildRejectIsEntry(isSlowName, ir, state), entryFunction];
}

interface CallbackPass {
    readonly entry: EntryParameters;
    readonly shape: ts.Expression;
    readonly callArguments: ts.Expression[];
}

function tryBuildCallbackPass(ir: IR, state: State): CallbackPass | undefined {
    // The pass validates a union whole, so a shape check in front of one would only add work.
    if (!SHAPE_ENTRY_ELIGIBLE_KINDS.has(ir.kind) || ir.kind === 'union') {
        return undefined;
    }
    const entry = buildEntryParameters(state);
    const shape = tryShapeWithoutCallbacks(ir, entry.valueParameter, state);
    if (shape === undefined) {
        return undefined;
    }
    return { entry, shape, callArguments: [entry.valueParameter, entry.optionsParameter] };
}

/**
 * The split for an object that parsing does not change and that has an exact shape check. `_validate${Name}` calls
 * `_is${Name}`. If the value fails, it then calls the slow validator. V8 does not inline a function with more than 460
 * bytes of bytecode. A validator that contains the checks itself exceeds that limit at about ten fields.
 */
function buildIsBackedSplit(
    validateName: string,
    slowName: string,
    isName: string,
    ir: IR,
    isEntry: ts.FunctionDeclaration,
    state: State,
): SplitFunctions {
    const slowFunction = buildValidatorFunction(slowName, ir, state);
    const valueParameter = identifier('value');
    const optionsParameter = identifier('options');
    const callArguments = [valueParameter, optionsParameter];
    const validateFunction = buildEntryFunction(
        validateName,
        [
            factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
            buildOptionsParameter(optionsParameter),
        ],
        [
            returnStatement(
                factory.createConditionalExpression(
                    call(identifier(isName), callArguments),
                    undefined,
                    undefinedExpression,
                    undefined,
                    call(identifier(slowName), callArguments),
                ),
            ),
        ],
        emitType(ir),
    );
    return { functions: [slowFunction, validateFunction], shapeExact: true, isEntry };
}

function tryEmitSplitFunctions(
    validateName: string,
    slowName: string,
    isName: string,
    ir: IR,
    state: State,
): SplitFunctions | undefined {
    if (ir.kind === 'object' && !modifies(ir, state)) {
        const isEntry = tryEmitIsEntry(isName, ir, () => returnStatement(falseLiteral), state);
        if (isEntry === undefined) {
            return undefined;
        }
        if (isEntry.shapeExact) {
            return buildIsBackedSplit(validateName, slowName, isName, ir, isEntry.entryFunction, state);
        }
    }
    const entry = buildEntryParameters(state);
    const slowCallArguments: ts.Expression[] = [entry.valueParameter, entry.optionsParameter];
    const slowCall = factory.createReturnStatement(
        factory.createCallExpression(identifier(slowName), undefined, slowCallArguments),
    );
    const marksBefore = state.shapeInexactMarks;
    const shapeEntryBody = tryEmitShapeEntryBody(ir, entry.valueParameter, slowCall, 'parseResult', state);
    if (shapeEntryBody === undefined) {
        return undefined;
    }
    const shapeExact = state.shapeInexactMarks === marksBefore;
    // Build the slow function only once the split is confirmed — emitting it before the shape-entry check would leak
    // its hoisted constants (e.g. regexes) into the module even when we bail back to a single emitted function.
    const slowFunction = buildValidatorFunction(slowName, ir, state);
    // The setup statements matter on the fast path too: recursive shape helpers read `maxDepth`, and an invalid
    // `maxDepth` must throw even when the shape check would otherwise accept the value outright.
    const entryFunction = buildEntryFunction(
        validateName,
        entry.parameters,
        [...entry.setupStatements, ...shapeEntryBody],
        emitType(ir),
    );
    return { functions: [slowFunction, entryFunction], shapeExact };
}

/**
 * Emits a recursive-ref entry point with depth threading. The generated function has the signature
 * `(value, depth, maxDepth) => InternalParseResult<unknown>` and short-circuits with a raw `too_deep` `TreeNode`
 * before recursing further when `depth >= maxDepth`.
 */
function emitNamedFunction(name: string, ir: IR, state: State): ts.FunctionDeclaration {
    const valueParameter = identifier('value');
    const depthParameter = identifier('depth');
    const maxDepthParameter = identifier('maxDepth');

    state.currentDepth = binary(depthParameter, ts.SyntaxKind.PlusToken, numericLiteral(1));
    state.maxDepthIdentifier = maxDepthParameter;

    const sink: Sink = { kind: 'return', valueExpression: valueParameter, outputType: emitType(ir) };
    const body = emitValidation(ir, valueParameter, sink, state);
    const trailingSuccess = emitSuccessRouting(sink);

    const tooDeepCheck = ifStatement(binary(depthParameter, ts.SyntaxKind.GreaterThanEqualsToken, maxDepthParameter), [
        returnStatement(leafExpression('too_deep')),
    ]);
    const statements: ts.Statement[] = [tooDeepCheck, ...body];
    if (trailingSuccess !== undefined && !endsWithReturn(body)) {
        statements.push(trailingSuccess);
    }

    return buildEntryFunction(
        name,
        [
            factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
            factory.createParameterDeclaration(undefined, undefined, depthParameter, undefined, numberType),
            factory.createParameterDeclaration(undefined, undefined, maxDepthParameter, undefined, numberType),
        ],
        statements,
        emitType(ir),
    );
}

/** Emits a `_stop_${name}` function for each cyclic entry that a ref under an exit calls. */
function emitRequestedStopFunctions(graph: IRGraph, state: State): ts.FunctionDeclaration[] {
    const depthBefore = state.currentDepth;
    const maxDepthBefore = state.maxDepthIdentifier;
    const functions: ts.FunctionDeclaration[] = [];
    // A stop function can add names to this Set. The iterator also visits the names that the loop adds.
    for (const name of state.stopNames) {
        const ir = graph.named[name];
        if (ir !== undefined) {
            functions.push(emitNamedStopFunction(name, ir, state));
        }
    }
    state.currentDepth = depthBefore;
    state.maxDepthIdentifier = maxDepthBefore;
    return functions;
}

/**
 * Emits `_stop_${name}(value, depth, maxDepth)`, which a ref to a cyclic named entry calls under an exit. It builds the
 * same changed value as the function from `emitNamedFunction`, but returns at the first failure, with a placeholder
 * issue that the caller does not read.
 */
function emitNamedStopFunction(name: string, ir: IR, state: State): ts.FunctionDeclaration {
    const valueParameter = identifier('value');
    const depthParameter = identifier('depth');
    const maxDepthParameter = identifier('maxDepth');

    state.currentDepth = binary(depthParameter, ts.SyntaxKind.PlusToken, numericLiteral(1));
    state.maxDepthIdentifier = maxDepthParameter;

    const failure = returnStatement(leafExpression('custom'));
    const issueIdentifier = identifier('issue');
    const changedIdentifier = identifier('changed');
    const modifiedIdentifier = identifier('modified');
    const sink: AccumulateSink = {
        kind: 'accumulate',
        issueIdentifier,
        keyExpression: undefined,
        outputSlot: { target: changedIdentifier, isModified: modifiedIdentifier },
        exit: failure,
    };
    const tooDeepCheck = ifStatement(binary(depthParameter, ts.SyntaxKind.GreaterThanEqualsToken, maxDepthParameter), [
        failure,
    ]);
    const outputType = emitType(ir);
    const statements: ts.Statement[] = [
        tooDeepCheck,
        letStatement(issueIdentifier, typeUnion([typeReference('TreeNode'), undefinedType])),
        letStatement(changedIdentifier, unknownType, valueParameter),
        letStatement(modifiedIdentifier, undefined, falseLiteral),
        ...emitValidation(ir, changedIdentifier, sink, state),
        ifStatement(modifiedIdentifier, [returnStatement(successPayload(changedIdentifier, outputType))]),
        returnStatement(undefinedExpression),
    ];

    return buildEntryFunction(
        stopFunctionName(name),
        [
            factory.createParameterDeclaration(undefined, undefined, valueParameter, undefined, unknownType),
            factory.createParameterDeclaration(undefined, undefined, depthParameter, undefined, numberType),
            factory.createParameterDeclaration(undefined, undefined, maxDepthParameter, undefined, numberType),
        ],
        statements,
        outputType,
    );
}

/**
 * The name of an unexported top-level function, which the pass drops when nothing reaches it; undefined for any other
 * statement, which is always kept.
 */
function droppableFunctionName(statement: ts.Statement): string | undefined {
    if (!ts.isFunctionDeclaration(statement) || statement.name === undefined) {
        return undefined;
    }
    const exported = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    return exported ? undefined : statement.name.text;
}

/**
 * The top-level functions no other statement reaches, directly or through other functions. A function that only
 * calls itself is unreached. A text hoist counts as reaching every name it mentions.
 */
function unreachedFunctions(statements: readonly ts.Statement[], textHoists: readonly string[]): Set<ts.Statement> {
    const functions = new Map<string, ts.FunctionDeclaration>();
    for (const statement of statements) {
        const name = droppableFunctionName(statement);
        if (name !== undefined && ts.isFunctionDeclaration(statement)) {
            functions.set(name, statement);
        }
    }
    const reached = new Set<ts.Statement>();
    const pending: ts.FunctionDeclaration[] = [];
    const reach = (name: string): void => {
        const declaration = functions.get(name);
        if (declaration !== undefined && !reached.has(declaration)) {
            reached.add(declaration);
            pending.push(declaration);
        }
    };
    const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) {
            reach(node.text);
        }
        ts.forEachChild(node, visit);
    };
    for (const statement of statements) {
        if (droppableFunctionName(statement) === undefined) {
            visit(statement);
        }
    }
    for (const text of textHoists) {
        for (const name of text.match(/[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*/gu) ?? []) {
            reach(name);
        }
    }
    let declaration = pending.pop();
    while (declaration !== undefined) {
        declaration.parameters.forEach(visit);
        if (declaration.body !== undefined) {
            visit(declaration.body);
        }
        declaration = pending.pop();
    }
    return new Set([...functions.values()].filter((statement) => !reached.has(statement)));
}

/**
 * Compiles an IR graph into a TypeScript module that exports a single `const ${options.name}` object mirroring
 * paseri-lib's runtime schema surface (`.safeParse`, `.parse`, `.is`, and the Standard Schema `['~standard']`), so it
 * is a drop-in for a runtime schema of the same name. The returned source is a complete module: it imports the
 * result/issue/message contract from `@paseri/paseri/internal` and inlines the rest, ready to write to disk or
 * evaluate in place.
 *
 * @example
 * ```ts
 * import * as p from '@paseri/paseri';
 * import '@paseri/paseri/introspect';
 * import { toSource } from '@paseri/compiler';
 *
 * const schema = p.object({ hello: p.string() });
 * const source = toSource(schema.toIR(), { name: 'Greeting' });
 * // `source` exports `Greeting`, a drop-in for `schema`: `Greeting.safeParse(input)`,
 * // `Greeting.parse(input)`, or handed to any Standard Schema consumer.
 * ```
 */
function toSource(sourceGraph: IRGraph, options: ToSourceOptions): string {
    const graph = simplifyUnions(sourceGraph);
    const state = makeState(new Set(options.trustedBareSpecifiers ?? []));
    state.namedCanModify = computeNamedCanModify(graph);
    state.namedIRs = graph.named;
    state.cyclicNames = new Set(graph.cycles);
    // `_validate${Name}` (+ `_slow${Name}`) is the shared validator returning an `InternalParseResult`; the thin
    // `safeParse${Name}` / `parse${Name}` wrappers resolve it to a `ParseResult` / value, `_is${Name}` (+
    // `_isSlow${Name}`) answers yes or no without it, and the `_schema` object aliases them.
    const validateName = `_validate${options.name}`;
    const slowName = `_slow${options.name}`;
    const safeParseName = `safeParse${options.name}`;
    const throwingName = `parse${options.name}`;
    const directParseName = `_directParse${options.name}`;
    const slowParseName = `_parseSlow${options.name}`;
    const isName = `_is${options.name}`;
    const isSlowName = `_isSlow${options.name}`;
    // Names the generated module binds; the resolver rejects a refine/chain callback that captures a colliding free
    // identifier rather than emitting it (see `reservedIdentifiers` on State). The runtime-contract import and helpers
    // are fixed; the validator/wrapper/is functions and named (lazy) entries derive from this graph.
    state.reservedIdentifiers = new Set<string>([
        'addIssue',
        'issueCodes',
        'ParseErrorResult',
        'isParseSuccess',
        'isPlainObject',
        'deepFreeze',
        'structuredClone',
        'PaseriError',
        // `_schema` is the internal binding for the exported `${name}` object (surfaced via `export … as`; see
        // buildStandardSchemaObject) — reserve it.
        '_schema',
        validateName,
        safeParseName,
        throwingName,
        directParseName,
        slowParseName,
        isName,
        slowName,
        isSlowName,
        ...Object.keys(graph.named),
        ...Object.keys(graph.named).map(rejectFunctionName),
        ...Object.keys(graph.named).map(stopFunctionName),
    ]);

    const namedFunctions: ts.Statement[] = [];
    for (const [name, ir] of Object.entries(graph.named)) {
        // Acyclic targets are inlined at their ref sites (see emitInlinedRef); only true cycles need a function.
        if (!state.cyclicNames.has(name)) {
            continue;
        }
        namedFunctions.push(emitNamedFunction(name, ir, state));
    }
    // A shape check calls the refine callbacks it reaches, and a failed one falls back to a full check that calls them
    // again, so a schema holding a callback runs them in a pass after a shape check that leaves them out.
    const holdsCallback = containsCallback(graph.entry, state);
    const splitFunctions = holdsCallback
        ? tryEmitCallbackPassFunctions(validateName, slowName, graph.entry, state)
        : tryEmitSplitFunctions(validateName, slowName, isName, graph.entry, state);
    const entryFunctions: ts.Statement[] = splitFunctions?.functions ?? [
        buildValidatorFunction(validateName, graph.entry, state),
    ];
    // Thin wrappers over the shared validator (see above); the `${name}` object aliases them, and `~standard`
    // implements the spec over the validator directly.
    const directParseFunction = holdsCallback
        ? undefined
        : tryEmitDirectStripParseFunction(directParseName, graph.entry, state);
    if (directParseFunction !== undefined) {
        entryFunctions.push(directParseFunction);
    }
    entryFunctions.push(buildSafeParseWrapper(safeParseName, validateName, emitType(graph.entry)));
    entryFunctions.push(
        ...buildThrowingWrapper(
            throwingName,
            safeParseName,
            emitType(graph.entry),
            directParseFunction === undefined ? undefined : directParseName,
            slowParseName,
            splitFunctions === undefined ? undefined : slowName,
        ),
    );
    entryFunctions.push(
        ...buildIsFunctions(isName, isSlowName, graph, holdsCallback ? undefined : splitFunctions, state),
        ...emitRequestedStopFunctions(graph, state),
    );
    entryFunctions.push(
        ...buildStandardSchemaObject(
            options.name,
            validateName,
            safeParseName,
            throwingName,
            isName,
            emitType(graph.entry),
        ),
    );

    const needs = analyzeNeeds(graph);
    const runtimeStatements = selectRuntimeStatements(needs);
    state.importHoists.push(internalImportStatement(needs));
    // Recursive `type <name>Type` aliases for named (lazy) entries, so `ref` output types resolve.
    const namedTypeAliases = emitNamedTypeAliases(graph);
    const emittedHead = [...runtimeStatements, ...namedTypeAliases, ...state.hoistedDeclarations];
    const emittedTail = [...namedFunctions, ...entryFunctions];
    // Emitters build some functions before they know whether anything will call them.
    const unreached = unreachedFunctions([...emittedHead, ...emittedTail], state.textHoists);
    const emittedForSchema = [...state.hoistedDeclarations, ...emittedTail];
    const rewritten = shareLocals(
        emittedForSchema.filter((statement) => !unreached.has(statement)),
        state,
    );
    const finish = (statements: readonly ts.Statement[]) =>
        statements
            .filter((statement) => !unreached.has(statement))
            .map((statement) => rewritten.get(statement) ?? statement);
    const head = finish(emittedHead);
    const tail = finish(emittedTail);

    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    const parts: string[] = ['// Auto-generated by paseri-compiler. Do not edit.'];
    // ES `import` declarations must appear before any other top-level statement.
    parts.push(...state.importHoists);
    for (const statement of head) {
        parts.push(printer.printNode(ts.EmitHint.Unspecified, statement, RUNTIME_AST));
    }
    // Text hoists go between runtime helpers and entry functions — they may reference runtime helpers and the entry
    // functions need them in scope.
    parts.push(...state.textHoists);
    for (const statement of tail) {
        parts.push(printer.printNode(ts.EmitHint.Unspecified, statement, RUNTIME_AST));
    }
    return `${parts.join('\n\n')}\n`;
}

export {
    emitValidation,
    subtreeHasRef,
    type ToSourceOptions,
    toSource,
    tryShapeStoringResults,
    tryShapeWithoutCallbacks,
};
