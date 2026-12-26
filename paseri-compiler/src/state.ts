// Codegen-time state threaded through every emitter.

import type { IR, SerializedCallback } from '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import {
    bigintLiteral,
    call,
    constStatement,
    falseLiteral,
    identifier,
    literalExpression,
    newExpression,
    nullExpression,
    numericLiteral,
    objectLiteral,
    property,
    stringLiteral,
    trueLiteral,
    undefinedExpression,
    unknownType,
} from './builders.ts';

const { factory } = ts;

/**
 * Where an emitter routes its outcome. `return` means the emitter is at a function boundary and any failure should
 * `return` a `Result` directly; `accumulate` means it's inside a container and failures append to a shared issue
 * list, with modified values optionally piped back via an `OutputSlot`; `reject` means only acceptance matters, so
 * the first failure leaves through `failure` and success falls through.
 */
type Sink = ReturnSink | AccumulateSink | RejectSink;

/** Sink at a function boundary — emitter returns a `Result` whose success value is `valueExpression`. */
interface ReturnSink {
    readonly kind: 'return';
    readonly valueExpression: ts.Expression;
    /**
     * The enclosing function's output type (`emitType(ir)`). Success values are cast to it (`value as OutputType`)
     * rather than `as any`, so the runtime-validated-but-statically-wider value satisfies the typed `ParseResult`
     * return while still catching a grossly-mistyped success value.
     */
    readonly outputType: ts.TypeNode;
}

/** Channel a child uses to pass a (possibly transformed) output back up to its container parent. */
interface OutputSlot {
    /** Identifier the child writes the (possibly transformed) value to. */
    readonly target: ts.Identifier;
    /** Boolean flag the child sets to `true` after writing `target`; lets the parent skip the input value otherwise. */
    readonly isModified: ts.Identifier;
}

/** Sink inside a container — emitter appends failures to a shared issue list rather than returning. */
interface AccumulateSink {
    readonly kind: 'accumulate';
    /** Identifier of the issue node the child should attach failures under (`addIssue(issue, …)`). */
    readonly issueIdentifier: ts.Identifier;
    /** Key path the child reports under, or `undefined` when the child sits at the issue root. */
    readonly keyExpression: ts.Expression | undefined;
    /** Channel for the child to propagate a modified value back to its parent. Omitted when no transform applies. */
    readonly outputSlot?: OutputSlot;
    /**
     * Where control goes on a failure when only the answer matters, but the changed value is still necessary. This
     * occurs in `is` under a refine, chain, set or map key. A failure that leaves here adds no issue.
     */
    readonly exit?: ts.Statement;
}

/** Sink for a yes/no check: no issue or output is built. */
interface RejectSink {
    readonly kind: 'reject';
    /** Where control goes on a failed check: `return false;` at function level, `break <label>;` inside a block. */
    readonly failure: ts.Statement;
}

/** A named entry's recursive boolean shape helper, as `refShapeCache` holds it. */
interface RefShapeHelper {
    readonly identifier: ts.Identifier;
    /**
     * Whether the helper's own body leaves the shape check exact (see `State.shapeInexactMarks`), not counting the
     * helpers it calls that were still being built. Undefined while its body is being built.
     */
    exact: boolean | undefined;
    /** The named entries whose helpers its body calls. */
    readonly references: string[];
}

interface State {
    /** Monotonic suffix source for fresh identifiers (`freshIdentifier` / `hoistConstant`). */
    counter: number;
    /** Maps a `.default()` value to its hoisted identifier (by reference), so repeats reuse one declaration. */
    readonly defaults: Map<unknown, ts.Identifier>;
    /** Maps a regex's `[source, flags]` (JSON-encoded) to its hoisted identifier, so identical regexes share one `new RegExp`. */
    readonly regexCache: Map<string, ts.Identifier>;
    /**
     * Maps an enum's typed value-set to its hoisted `Set` identifier, so identical enums share one declaration —
     * across distinct fields and across the fast-path (shape) and slow-path arms of a single field.
     */
    readonly enumCache: Map<string, ts.Identifier>;
    /** Maps a temporal bound's `${kind}|${value}` to its hoisted identifier, so `.min(b).max(b)` shares one declaration. */
    readonly boundsCache: Map<string, ts.Identifier>;
    /**
     * Maps a container shape-helper's normalized body (bound locals renamed, free references preserved) to its hoisted
     * identifier, so structurally-identical helpers (e.g. two `array(string)` fields) share one declaration.
     */
    readonly shapeHelperCache: Map<string, ts.Identifier>;
    /**
     * Maps an outlined object-issues helper's normalized body to its hoisted identifier, so structurally-identical
     * nested objects share one helper (see `object/outline.ts`). Kept separate from `shapeHelperCache` because shape
     * keys participate in `refShapeSession` rollback and these never do.
     */
    readonly objectIssuesHelperCache: Map<string, ts.Identifier>;
    /**
     * Maps an outlined reject-sink object helper's normalized body to its hoisted identifier (see `object/outline.ts`).
     */
    readonly objectRejectHelperCache: Map<string, ts.Identifier>;
    /**
     * Module-scope declarations to splice ahead of the entry functions: hoisted consts (defaults, enum `Set`s,
     * temporal bounds) plus emitted shape-helper functions. Printed through the TypeScript printer, unlike `textHoists`.
     */
    readonly hoistedDeclarations: ts.Statement[];
    /**
     * Raw textual hoists. Used for content that should NOT round-trip through the TypeScript printer — e.g.,
     * refine/chain callbacks parsed from a user-supplied source, whose AST positions point into a different
     * `SourceFile` and would render as garbage when printed in this module's context. Each entry is a fully-formed
     * top-level statement string.
     */
    readonly textHoists: string[];
    /** Import declarations to splice at the very top of the generated module — ES syntax requires them first. */
    readonly importHoists: string[];
    /**
     * Bare module specifiers the caller has vouched for. Any other bare specifier the resolver encounters still
     * throws at compile time, so typos and unverified packages can't silently slip through.
     */
    readonly trustedBareSpecifiers: ReadonlySet<string>;
    /**
     * Depth to pass to any `ref` call emitted at the current position.
     * `0` at the top-level entry; `depth + 1` inside a named lazy function body.
     */
    currentDepth: ts.Expression;
    /**
     * Identifier referring to the `maxDepth` parameter in scope. `undefined`
     * when the graph has no `ref` nodes (no depth threading needed).
     */
    maxDepthIdentifier: ts.Identifier | undefined;
    /**
     * Maps a refine/chain `SerializedCallback` to its already-hoisted predicate identifier, so repeated visits to the
     * same IR node share one hoisted const declaration.
     */
    readonly callbackCache: WeakMap<SerializedCallback, ts.Identifier>;
    /**
     * Per named (lazy/recursive) graph entry, whether validating it can modify the value. Precomputed in `toSource`
     * via a fixpoint so `ref` nodes resolve to their target's actual modify-ness instead of a conservative `true`,
     * letting pure recursive schemas keep the object fast path. Empty until `toSource` populates it.
     */
    namedCanModify: ReadonlyMap<string, boolean>;
    /** The graph's named (lazy/recursive) entries keyed by emitted function name. Empty until `toSource` populates it. */
    namedIRs: Readonly<Record<string, IR>>;
    /**
     * Names from `IRGraph.cycles` — targets that actually recurse. Refs to any OTHER named entry are forward
     * references/shared subtrees and are inlined at the ref site with statically-tracked depth instead of a
     * function call. Empty until `toSource` populates it.
     */
    cyclicNames: ReadonlySet<string>;
    /** Cyclic named entries that a ref under an exit calls. Each one gets a `_stop_${name}` function. */
    stopNames: Set<string>;
    /**
     * Per named (lazy) entry, the recursive boolean shape helper, or `'failed'` when the target (or a ref it
     * transitively reaches) isn't shape-checkable, so later shape attempts bail without regenerating.
     */
    readonly refShapeCache: Map<string, RefShapeHelper | 'failed'>;
    /** The `references` of the ref-shape helper whose body is being built, if any. */
    refShapeReferences: string[] | undefined;
    /**
     * In-flight ref-shape generation transaction (see `getOrCreateRefShapeHelper` in `object/shape.ts`). Shape-helper
     * declarations buffer here, then flush on success or discard (with their `shapeHelperCache` keys) on failure —
     * a helper built under a target that proves unshapeable could reference a recursive identifier that never emits.
     */
    refShapeSession: { bufferedDeclarations: ts.Statement[]; names: string[]; shapeHelperKeys: string[] } | undefined;
    /**
     * Count of ref-shape-helper call sites emitted so far. Container shape arms snapshot it around element
     * generation to learn whether the element's expression needs depth/maxDepth threaded into the hoisted helper.
     */
    refShapeUses: number;
    /**
     * Number of places so far where a shape check can fail a value that the validator accepts. For such a value, the
     * slow path fills a default, removes extras from a strip object, or tries a later union member. If the shape check
     * of a compiled `is` adds no such place, `is` can return false immediately. A failed shape attempt restores the
     * count.
     */
    shapeInexactMarks: number;
    /**
     * Whether the shape being built is undefined, and not false, if it fails because of extras that a strip object drops.
     * False then means that the validator rejects the value, so a later union member can be tried.
     */
    tellsExtrasApart: boolean;
    /**
     * Whether the object about to be shaped sits where the strip entry rebuilds its value from validated fields. When
     * set, a reconstructable strip object suppresses its extras check (the rebuild drops unknown keys anyway).
     * `tryShape` clears it on entry and the `object` arm re-sets it only for fields it reconstructs, so it never leaks
     * into by-reference (container/strict) subtrees.
     */
    reconstructingStrip: boolean;
    /**
     * Whether the entry being shaped builds an output value from the reconstructed fields (`safeParse` and the direct
     * parse), not just an answer (`is`). Only then is a reconstructed tuple, Set or Map rebuilt as a plain one.
     */
    rebuildingStripValue: boolean;
    /** Whether a strip field's exact check is being shaped, so its extras checks set `extrasFailedFlag` when they fail. */
    noteExtrasFailure: boolean;
    /** Whether the shape being built leaves refine predicates out, for a pass after it that runs each one once. */
    shapeDefersCallbacks: boolean;
    /**
     * The results of refine predicates a union member has already run, read in place of running them again while that
     * member's issues are built.
     */
    storedPredicateResults: ReadonlyMap<IR, ts.Identifier> | undefined;
    /** The locals a union member's shape check stores its refine predicates' results in, while that check is shaped. */
    shapeStoresPredicateResults: ReadonlyMap<IR, ts.Identifier> | undefined;
    /** A value whose `isPlainObject` result a local already holds, for union members that all check the same value. */
    plainObjectCheck:
        | { readonly expression: ts.Expression; readonly identifier: ts.Identifier; used: boolean }
        | undefined;
    /** How many extras checks have been shaped to set the flag, so a field can tell whether its own check sets it. */
    notedExtrasChecks: number;
    /** The module-level flag an exact check's failed extras check sets, declared on first use. */
    extrasFailedFlag: ts.Identifier | undefined;
    /**
     * Identifiers the generated module already binds — runtime helpers, the internal import, the entry/slow functions,
     * and named (lazy) graph entries. A refine/chain callback whose resolved free identifier would clash with one of
     * these is rejected (`ResolutionError`) rather than emitted, since a clash is otherwise a duplicate-binding
     * SyntaxError or a silent function rebind. Empty until `toSource` populates it.
     */
    reservedIdentifiers: ReadonlySet<string>;
}

function makeState(trustedBareSpecifiers: ReadonlySet<string> = new Set()): State {
    return {
        counter: 0,
        defaults: new Map(),
        regexCache: new Map(),
        enumCache: new Map(),
        boundsCache: new Map(),
        shapeHelperCache: new Map(),
        objectIssuesHelperCache: new Map(),
        objectRejectHelperCache: new Map(),
        hoistedDeclarations: [],
        textHoists: [],
        importHoists: [],
        trustedBareSpecifiers,
        currentDepth: numericLiteral(0),
        maxDepthIdentifier: undefined,
        callbackCache: new WeakMap(),
        namedCanModify: new Map(),
        namedIRs: {},
        cyclicNames: new Set(),
        stopNames: new Set(),
        refShapeCache: new Map(),
        refShapeSession: undefined,
        refShapeReferences: undefined,
        refShapeUses: 0,
        shapeInexactMarks: 0,
        tellsExtrasApart: false,
        reconstructingStrip: false,
        rebuildingStripValue: false,
        noteExtrasFailure: false,
        shapeDefersCallbacks: false,
        storedPredicateResults: undefined,
        shapeStoresPredicateResults: undefined,
        plainObjectCheck: undefined,
        notedExtrasChecks: 0,
        extrasFailedFlag: undefined,
        reservedIdentifiers: new Set(),
    };
}

/** A name that no other call returns. Without the separator, `a1` with counter 2 and `a` with counter 12 are the same. */
function freshIdentifier(state: State, prefix: string): ts.Identifier {
    state.counter += 1;
    const separator = /\d$/.test(prefix) ? '_' : '';
    return identifier(`_${prefix}${separator}${state.counter}`);
}

/**
 * Hoists `const <prefix><N> = <expr>;` to module scope. Use for values built
 * once at module load and referenced repeatedly (e.g., temporal bounds).
 */
function hoistConstant(state: State, prefix: string, expression: ts.Expression): ts.Identifier {
    const result = freshIdentifier(state, prefix);
    state.hoistedDeclarations.push(constStatement(result, undefined, expression));
    return result;
}

/**
 * Hoists `const _regexN = new RegExp(source, flags)` to module scope, deduplicated by source+flags so identical
 * regexes (e.g. the same `.email()` across several fields, or the fast-path and slow-path arms of one field) share a
 * single declaration — fewer `new RegExp` compilations at module load and a smaller module. Stateless across calls
 * (callers reset `lastIndex` for global/sticky regexes), so sharing one instance is safe.
 */
function hoistRegex(state: State, source: string, flags: string): ts.Identifier {
    const key = JSON.stringify([source, flags]);
    const existing = state.regexCache.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const result = hoistConstant(
        state,
        'regex',
        newExpression(identifier('RegExp'), undefined, [stringLiteral(source), stringLiteral(flags)]),
    );
    state.regexCache.set(key, result);
    return result;
}

/**
 * Hoists `const _enumN = new Set<unknown>([...values])` to module scope, deduplicated by the typed value-set so an
 * enum reused across fields — and the fast-path (shape) and slow-path arms of a single field — share one `Set`. The
 * key is JSON over `[typeof, String(value)]` pairs, so `1` (number) and `'1'` (string) never collide and no separator
 * can appear inside a value; declaration order is part of the key, so a differently-ordered duplicate simply misses
 * the dedup (never shares the wrong set).
 */
function hoistEnum(state: State, values: readonly (string | number | bigint | boolean)[]): ts.Identifier {
    const key = JSON.stringify(values.map((value) => [typeof value, String(value)]));
    const existing = state.enumCache.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const setInit = newExpression(
        identifier('Set'),
        [unknownType],
        [
            factory.createArrayLiteralExpression(
                values.map((value) => literalExpression(value)),
                false,
            ),
        ],
    );
    const result = hoistConstant(state, 'enum', setInit);
    state.enumCache.set(key, result);
    return result;
}

/**
 * Hoists a temporal bound (`Instant`, `PlainDate`, …) as a module-scope const, deduplicated by `${kind}|${value}` so
 * `.min(b).max(b)` — or the same bound reused across fields — shares one declaration rather than reconstructing the
 * value twice at module load. Keyed by string value (not reference), so two equal-but-distinct bounds still share.
 */
function hoistTemporalBound(state: State, temporalKind: string, value: unknown): ts.Identifier {
    const key = `${temporalKind}|${String(value)}`;
    const existing = state.boundsCache.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const result = hoistConstant(state, 'bound', valueToExpression(value));
    state.boundsCache.set(key, result);
    return result;
}

/**
 * Whether a hoisted `.default()` value is frozen. Every object (plain object, array, Map, Set, Date, Temporal)
 * is frozen so the shared constant can't be mutated or gain stray properties across parses; primitives are immutable
 * and emitted directly. Mirrors the runtime, which additionally clones — the emitted literal is already fresh,
 * so no clone is needed here.
 */
function defaultNeedsFreeze(value: unknown): boolean {
    return value !== null && typeof value === 'object';
}

// `-0` and `0` are distinct default values (`Object.is`), but a `Map` keys them the same (SameValueZero), which
// would dedup them to one hoisted const and emit `-0` for both. Key `-0` by a sentinel so it reuses only other `-0`s.
const NEGATIVE_ZERO_KEY = Symbol('negativeZero');

/**
 * Hoists a `.default()` value as a module-scope constant and returns the identifier. Object values are wrapped
 * in `deepFreeze(<value>)`; primitives are emitted directly. Repeat calls with the same value (by reference)
 * reuse the declaration.
 */
function registerDefault(state: State, value: unknown): ts.Identifier {
    const key = Object.is(value, -0) ? NEGATIVE_ZERO_KEY : value;
    const existing = state.defaults.get(key);
    if (existing !== undefined) {
        return existing;
    }
    const result = identifier(`_default${state.defaults.size}`);
    state.defaults.set(key, result);
    const valueExpression = valueToExpression(value);
    const initializer = defaultNeedsFreeze(value) ? call(identifier('deepFreeze'), [valueExpression]) : valueExpression;
    state.hoistedDeclarations.push(constStatement(result, undefined, initializer));
    return result;
}

/** Emits `Temporal.<className>.from('<isoString>')` — shared shape used by the Temporal branches in `valueToExpression`. */
function temporalFromExpression(className: string, isoString: string): ts.Expression {
    return call(property(property(identifier('Temporal'), className), 'from'), [stringLiteral(isoString)]);
}

const durationUnits = [
    'years',
    'months',
    'weeks',
    'days',
    'hours',
    'minutes',
    'seconds',
    'milliseconds',
    'microseconds',
    'nanoseconds',
] as const;

/** The ISO text of a duration adds its milliseconds and smaller units to its seconds, so this writes each unit. */
function durationExpression(value: Temporal.Duration): ts.Expression {
    const units = durationUnits.filter((unit) => value[unit] !== 0);
    if (units.length === 0) {
        return temporalFromExpression('Duration', 'PT0S');
    }
    const fields = objectLiteral(Object.fromEntries(units.map((unit) => [unit, literalExpression(value[unit])])));
    return call(property(property(identifier('Temporal'), 'Duration'), 'from'), [fields]);
}

/** Converts a default value into a TypeScript expression literal. */
function valueToExpression(value: unknown): ts.Expression {
    if (value === null) {
        return nullExpression;
    }
    if (value === undefined) {
        return undefinedExpression;
    }
    if (typeof value === 'string') {
        return stringLiteral(value);
    }
    if (typeof value === 'number') {
        return literalExpression(value);
    }
    if (typeof value === 'boolean') {
        return value ? trueLiteral : falseLiteral;
    }
    if (typeof value === 'bigint') {
        return bigintLiteral(value);
    }
    if (Array.isArray(value)) {
        // `Array.map` skips holes, leaving undefined slots that crash the printer. Iterate by index and emit an
        // elision for each hole (a sparse `[1, , 3]` default).
        const elements = Array.from({ length: value.length }, (_, index) =>
            index in value ? valueToExpression(value[index]) : factory.createOmittedExpression(),
        );
        return factory.createArrayLiteralExpression(elements, false);
    }
    if (value instanceof Date) {
        return newExpression(identifier('Date'), undefined, [stringLiteral(value.toISOString())]);
    }
    if (typeof Temporal !== 'undefined') {
        if (value instanceof Temporal.Instant) {
            return temporalFromExpression('Instant', value.toString());
        }
        if (value instanceof Temporal.PlainDate) {
            return temporalFromExpression('PlainDate', value.toString());
        }
        if (value instanceof Temporal.PlainDateTime) {
            return temporalFromExpression('PlainDateTime', value.toString());
        }
        if (value instanceof Temporal.PlainMonthDay) {
            return temporalFromExpression('PlainMonthDay', value.toString());
        }
        if (value instanceof Temporal.PlainTime) {
            return temporalFromExpression('PlainTime', value.toString());
        }
        if (value instanceof Temporal.PlainYearMonth) {
            return temporalFromExpression('PlainYearMonth', value.toString());
        }
        if (value instanceof Temporal.ZonedDateTime) {
            return temporalFromExpression('ZonedDateTime', value.toString());
        }
        if (value instanceof Temporal.Duration) {
            return durationExpression(value);
        }
    }
    if (value instanceof Set) {
        return newExpression(identifier('Set'), undefined, [
            factory.createArrayLiteralExpression([...value].map(valueToExpression), false),
        ]);
    }
    if (value instanceof Map) {
        return newExpression(identifier('Map'), undefined, [
            factory.createArrayLiteralExpression(
                [...value].map(([key, inner]) =>
                    factory.createArrayLiteralExpression([valueToExpression(key), valueToExpression(inner)], false),
                ),
                false,
            ),
        ]);
    }
    if (typeof value === 'object') {
        // Only a plain object serialises faithfully via its own enumerable entries. A non-plain object (RegExp,
        // typed array, Error, class instance) keeps its data in internal slots that `Object.entries` misses, so it
        // would emit a lossy `{}`; throw instead. The runtime rejects such defaults at construction, so this is a
        // backstop rather than a reachable path.
        const prototype = Object.getPrototypeOf(value);
        if (prototype === Object.prototype || prototype === null) {
            const entries = Object.entries(value as Record<string, unknown>);
            return objectLiteral(Object.fromEntries(entries.map(([key, inner]) => [key, valueToExpression(inner)])));
        }
    }
    throw new Error(`Cannot embed value of type ${typeof value} into generated source.`);
}

export {
    type AccumulateSink,
    defaultNeedsFreeze,
    durationUnits,
    freshIdentifier,
    hoistConstant,
    hoistEnum,
    hoistRegex,
    hoistTemporalBound,
    makeState,
    type OutputSlot,
    type RefShapeHelper,
    type RejectSink,
    type ReturnSink,
    registerDefault,
    type Sink,
    type State,
    valueToExpression,
};
