import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { IR, IRContext, IRGraph } from '../introspect/ir.ts';
import type { CustomIssueCode, TreeNode } from '../issue.ts';
import type { Translations } from '../message.ts';
import type { InternalParseResult, ParseResult, StopEarlyResult } from '../result.ts';
import { isParseSuccess, ParseErrorResult, PaseriError } from '../result.ts';
import { deepClone, deepFreeze } from '../utils.ts';

const DEFAULT_MAX_DEPTH = 1000;

// Props for schemas whose cache object can't be written to; see `_standardProps`.
const nonExtensibleStandardProps = new WeakMap<object, StandardSchemaV1.Props<unknown, unknown>>();

/** @internal */
interface ParseOptions {
    /** Caps the nesting depth of recursive input. Defaults to 1000. */
    maxDepth?: number;
}

interface EntryFunctions<OutputType> {
    parse: (value: unknown, options?: ParseOptions) => OutputType;
    safeParse: (value: unknown, options?: ParseOptions) => ParseResult<OutputType>;
}

interface SchemaFlags {
    canChangeInput?: boolean;
    containsCallback?: boolean;
    containsLazy?: boolean;
}

interface EntryCache<OutputType> extends Partial<EntryFunctions<OutputType>>, SchemaFlags {
    standardProps?: StandardSchemaV1.Props<unknown, OutputType>;
    is?: (value: unknown, options?: ParseOptions) => boolean;
}

// Entry functions for schemas whose cache object can't be written to; see `_entryFunctions`.
const nonExtensibleEntryFunctions = new WeakMap<object, EntryFunctions<unknown>>();

// Same for `is`, which has its own slot so that `parse` and `safeParse` keep their cache untouched.
const nonExtensibleIsFunctions = new WeakMap<object, (value: unknown, options?: ParseOptions) => boolean>();

// Flag answers for schemas whose cache object can't be written to; see `_flagHolder`.
const nonExtensibleFlags = new WeakMap<object, SchemaFlags>();

// Returned when `parse` or `safeParse` is read from something other than a schema with its own cache: the prototype
// (when tooling spies on or patches `Schema.prototype`) or a spy library's descriptor, so they take `this` at call
// time. Kept apart from the bound copies in `_entryFunctions`: a helper shared by both measured slower on Node.
function unboundParse(this: Schema<unknown>, value: unknown, options?: ParseOptions): unknown {
    const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
    if (!Number.isInteger(maxDepth) || maxDepth < 1) {
        throw new Error('maxDepth must be a positive integer.');
    }
    const issueOrSuccess = this._parse(value, 0, maxDepth);
    if (issueOrSuccess === undefined) {
        return value;
    }
    if (isParseSuccess(issueOrSuccess)) {
        return issueOrSuccess.value;
    }
    throw new PaseriError(issueOrSuccess);
}

function unboundSafeParse(this: Schema<unknown>, value: unknown, options?: ParseOptions): ParseResult<unknown> {
    const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
    if (!Number.isInteger(maxDepth) || maxDepth < 1) {
        throw new Error('maxDepth must be a positive integer.');
    }
    const issueOrSuccess = this._parse(value, 0, maxDepth);
    if (issueOrSuccess === undefined) {
        return { ok: true, value };
    }
    if (isParseSuccess(issueOrSuccess)) {
        return issueOrSuccess;
    }
    return new ParseErrorResult(issueOrSuccess);
}

function unboundIs(this: Schema<unknown>, value: unknown, options?: ParseOptions): boolean {
    const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
    if (!Number.isInteger(maxDepth) || maxDepth < 1) {
        throw new Error('maxDepth must be a positive integer.');
    }
    return this._is(value, 0, maxDepth);
}

/**
 * The abstract base class for all schemas, containing the [common](https://paseri.dev/reference/schema/common/)
 * interface.
 */
abstract class Schema<OutputType> implements StandardSchemaV1<unknown, OutputType> {
    // Holds `parse`, `safeParse` and the `~standard` props once built, since consumers read them per call. It exists
    // from construction so the schema's own layout never changes: caching on the schema itself made nested schemas of
    // one class differ in layout, which measured slower per call. A shallow freeze of the schema leaves it writable.
    private readonly _entryCache: EntryCache<OutputType> = {};

    /**
     * The [Standard Schema](https://standardschema.dev) interface, letting Paseri schemas be consumed by any
     * Standard Schema-compatible tool.
     */
    get '~standard'(): StandardSchemaV1.Props<unknown, OutputType> {
        const entryCache = this._entryCache;
        if (entryCache !== undefined) {
            const cached = entryCache.standardProps;
            if (cached !== undefined) {
                return cached;
            }
        }
        return this._standardProps();
    }
    // Built and stored like `_entryFunctions`: bound to this instance, never stored for a prototype.
    /** @internal */
    private _standardProps(): StandardSchemaV1.Props<unknown, OutputType> {
        const entryCache = this._entryCache;
        const canStore = entryCache !== undefined && Object.isExtensible(entryCache);
        if (!canStore) {
            const cached = nonExtensibleStandardProps.get(this);
            if (cached !== undefined) {
                return cached as StandardSchemaV1.Props<unknown, OutputType>;
            }
        }

        // The alias is deliberate: an arrow property reading `this` instead measured much slower per validate call.
        // deno-lint-ignore no-this-alias
        const self = this;

        const props: StandardSchemaV1.Props<unknown, OutputType> = {
            version: 1,
            vendor: 'paseri',
            validate(
                value: unknown,
                options?: StandardSchemaV1.Options | undefined,
            ): StandardSchemaV1.Result<OutputType> {
                // Calls _parse directly (mirroring safeParse) so a success builds the spec's result object
                // straight away instead of wrapping an intermediate ParseResult.
                const issueOrSuccess = self._parse(value, 0, DEFAULT_MAX_DEPTH);
                if (issueOrSuccess === undefined) {
                    return { value: value as OutputType };
                }
                if (isParseSuccess(issueOrSuccess)) {
                    return { value: issueOrSuccess.value };
                }

                return {
                    issues: new ParseErrorResult(issueOrSuccess).messages(
                        options?.libraryOptions?.locale as Translations | undefined,
                    ),
                };
            },
        };
        // Frozen so one consumer patching the shared object (e.g. wrapping `validate`) fails loudly
        // instead of silently rewiring every other consumer of this schema.
        const frozenProps = Object.freeze(props);
        if (entryCache === undefined) {
            return frozenProps;
        }
        if (canStore) {
            entryCache.standardProps = frozenProps;
        } else {
            nonExtensibleStandardProps.set(this, frozenProps);
        }

        return frozenProps;
    }

    /** @internal */
    declare _emit: (context: IRContext) => IR;
    /**
     * Produces the {@link IRGraph} for this schema — the input consumed by paseri-compiler. Populated at runtime by
     * the `./introspect` side-effect subpath; calling it before importing that subpath fails with
     * `toIR is not a function`.
     */
    declare toIR: () => IRGraph;

    /** @internal */
    protected abstract _clone(): Schema<OutputType>;
    /** @internal */
    public abstract _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<OutputType>;
    /** @internal */
    public _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        const result = this._parse(value, _depth, _maxDepth);
        return result === undefined || isParseSuccess(result);
    }
    // The containers override this method and stop at the first failure. A schema that cannot change the value uses
    // `_is`, which was faster than `_parse` in measurements. All other schemas use `_parse`.
    /** @internal */
    public _parseStopEarly(value: unknown, _depth: number, _maxDepth: number): StopEarlyResult<OutputType> {
        if (!this._canChangeInput()) {
            return this._is(value, _depth, _maxDepth) ? undefined : false;
        }
        const result = this._parse(value, _depth, _maxDepth);
        if (result === undefined || isParseSuccess(result)) {
            return result;
        }

        return false;
    }
    // Whether `_parse` can return a value other than its input. Unknown subclasses answer yes: a wrong no would make
    // `is` check the wrong value, while a wrong yes only costs speed. Inside a loop of lazy schemas an answer can still
    // be missing parts, so a nested call stores its answer only when no lazy schema sits below it. Storing nested
    // answers keeps a child reused at every level from being walked once per path to it.
    /** @internal */
    public _canChangeInput(visiting?: Set<Schema<unknown>>): boolean {
        const stored = this._entryCache.canChangeInput ?? nonExtensibleFlags.get(this)?.canChangeInput;
        if (stored !== undefined) {
            return stored;
        }
        const answer = this._computeCanChangeInput(visiting ?? new Set());
        if (visiting === undefined || !this._containsLazy()) {
            this._flagHolder().canChangeInput = answer;
        }

        return answer;
    }
    /** @internal */
    protected _computeCanChangeInput(_visiting: Set<Schema<unknown>>): boolean {
        return true;
    }
    // Whether a refine predicate or chain transformer can run inside. Stored like `_canChangeInput`; unknown
    // subclasses answer yes, since a wrong no could run a callback twice.
    /** @internal */
    public _containsCallback(visiting?: Set<Schema<unknown>>): boolean {
        const stored = this._entryCache.containsCallback ?? nonExtensibleFlags.get(this)?.containsCallback;
        if (stored !== undefined) {
            return stored;
        }
        const answer = this._computeContainsCallback(visiting ?? new Set());
        if (visiting === undefined || !this._containsLazy()) {
            this._flagHolder().containsCallback = answer;
        }

        return answer;
    }
    /** @internal */
    protected _computeContainsCallback(_visiting: Set<Schema<unknown>>): boolean {
        return true;
    }
    // Whether a lazy schema can run inside. Stored like `_canChangeInput`; a lazy schema answers yes without looking
    // inside, so no loop needs tracking and every answer can be stored. Unknown subclasses answer no, since a wrong
    // answer either way only costs speed.
    /** @internal */
    public _containsLazy(): boolean {
        const stored = this._entryCache.containsLazy ?? nonExtensibleFlags.get(this)?.containsLazy;
        if (stored !== undefined) {
            return stored;
        }
        const answer = this._computeContainsLazy();
        this._flagHolder().containsLazy = answer;

        return answer;
    }
    /** @internal */
    protected _computeContainsLazy(): boolean {
        return false;
    }
    /** @internal */
    private _flagHolder(): SchemaFlags {
        const entryCache = this._entryCache;
        if (Object.isExtensible(entryCache)) {
            return entryCache;
        }
        let flags = nonExtensibleFlags.get(this);
        if (flags === undefined) {
            flags = {};
            nonExtensibleFlags.set(this, flags);
        }

        return flags;
    }
    // This is to allow optional and nullable to be used together in any order.
    /** @internal */
    public _isOptional(): boolean {
        return false;
    }
    // Whether a default fires for undefined input. Nullable/refine delegate (like _isOptional); chain is
    // deliberately a semantic boundary for wrapper traits and does not.
    /** @internal */
    public _hasDefault(): boolean {
        return false;
    }
    /** @internal */
    public _unwrapOptional(): Schema<unknown> {
        return this;
    }
    // Strip refine layers to reach the wrapped schema (self for non-refine). Refine preserves the value space,
    // so a refined object is still discriminable as that object; unlike optional/nullable, which do not.
    /** @internal */
    public _unwrapRefine(): Schema<unknown> {
        return this;
    }
    /**
     * Validate a value and return the typed output, throwing {@link PaseriError} if validation fails. Takes the value
     * and optional parsing options, where `maxDepth` caps the nesting depth of recursive input (default 1000). Bound
     * to this schema, so it also works when passed on its own, as in `promise.then(schema.parse)`.
     */
    get parse(): (value: unknown, options?: ParseOptions) => OutputType {
        const entryCache = this._entryCache;
        if (entryCache === undefined) {
            return unboundParse as (value: unknown, options?: ParseOptions) => OutputType;
        }
        const cached = entryCache.parse;
        if (cached !== undefined) {
            return cached;
        }
        return this._entryFunctions().parse;
    }
    // Lets a mock be assigned: the value becomes a plain property on that object, in place of the accessor.
    set parse(value: (value: unknown, options?: ParseOptions) => OutputType) {
        Object.defineProperty(this, 'parse', { value, writable: true, enumerable: true, configurable: true });
    }
    /**
     * Validate a value and return a result object instead of throwing: `{ ok: true, value }` on success, or
     * `{ ok: false }` carrying the issue and a `messages()` accessor on failure. Takes the value and optional parsing
     * options, where `maxDepth` caps the nesting depth of recursive input (default 1000). Bound to this schema, so it
     * also works when passed on its own.
     */
    get safeParse(): (value: unknown, options?: ParseOptions) => ParseResult<OutputType> {
        const entryCache = this._entryCache;
        if (entryCache === undefined) {
            return unboundSafeParse as (value: unknown, options?: ParseOptions) => ParseResult<OutputType>;
        }
        const cached = entryCache.safeParse;
        if (cached !== undefined) {
            return cached;
        }
        return this._entryFunctions().safeParse;
    }
    set safeParse(value: (value: unknown, options?: ParseOptions) => ParseResult<OutputType>) {
        Object.defineProperty(this, 'safeParse', { value, writable: true, enumerable: true, configurable: true });
    }
    // Built on first access and bound to this instance. A deep-frozen schema keeps its functions in the WeakMap
    // instead. Plain assignment: `Object.defineProperty` here measured much slower on the first call.
    /** @internal */
    private _entryFunctions(): EntryFunctions<OutputType> {
        const entryCache = this._entryCache;
        const canStore = entryCache !== undefined && Object.isExtensible(entryCache);
        if (!canStore) {
            const cached = nonExtensibleEntryFunctions.get(this);
            if (cached !== undefined) {
                return cached as EntryFunctions<OutputType>;
            }
        }

        // The alias is deliberate, as in `~standard`: an arrow function reading `this` measured slower per call.
        // deno-lint-ignore no-this-alias
        const self = this;

        const functions: EntryFunctions<OutputType> = {
            parse(value: unknown, options?: ParseOptions): OutputType {
                const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
                if (!Number.isInteger(maxDepth) || maxDepth < 1) {
                    throw new Error('maxDepth must be a positive integer.');
                }
                const issueOrSuccess = self._parse(value, 0, maxDepth);
                if (issueOrSuccess === undefined) {
                    return value as OutputType;
                }
                if (isParseSuccess(issueOrSuccess)) {
                    return issueOrSuccess.value;
                }
                throw new PaseriError(issueOrSuccess);
            },
            safeParse(value: unknown, options?: ParseOptions): ParseResult<OutputType> {
                const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
                if (!Number.isInteger(maxDepth) || maxDepth < 1) {
                    throw new Error('maxDepth must be a positive integer.');
                }
                const issueOrSuccess = self._parse(value, 0, maxDepth);
                if (issueOrSuccess === undefined) {
                    // We're dealing with a primitive value, and no issue was found, so just assert type and pass it
                    // through.
                    return { ok: true, value: value as OutputType };
                }

                if (isParseSuccess(issueOrSuccess)) {
                    return issueOrSuccess;
                }

                return new ParseErrorResult(issueOrSuccess);
            },
        };

        if (entryCache === undefined) {
            return functions;
        }
        if (canStore) {
            entryCache.parse = functions.parse;
            entryCache.safeParse = functions.safeParse;
        } else {
            nonExtensibleEntryFunctions.set(this, functions);
        }

        return functions;
    }
    /**
     * Check whether `value` is valid. Returns the same answer as `safeParse(value).ok`, and the result is a plain
     * `boolean` that does not narrow the type.
     */
    get is(): (value: unknown, options?: ParseOptions) => boolean {
        const entryCache = this._entryCache;
        if (entryCache === undefined) {
            return unboundIs;
        }
        const cached = entryCache.is;
        if (cached !== undefined) {
            return cached;
        }
        return this._isFunction();
    }
    set is(value: (value: unknown, options?: ParseOptions) => boolean) {
        Object.defineProperty(this, 'is', { value, writable: true, enumerable: true, configurable: true });
    }
    // Built like `_entryFunctions`, in its own slot.
    /** @internal */
    private _isFunction(): (value: unknown, options?: ParseOptions) => boolean {
        const entryCache = this._entryCache;
        const canStore = entryCache !== undefined && Object.isExtensible(entryCache);
        if (!canStore) {
            const cached = nonExtensibleIsFunctions.get(this);
            if (cached !== undefined) {
                return cached;
            }
        }

        // The alias is deliberate, as in `_entryFunctions`: an arrow function reading `this` measured slower per call.
        // deno-lint-ignore no-this-alias
        const self = this;

        const functions = {
            is(value: unknown, options?: ParseOptions): boolean {
                const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
                if (!Number.isInteger(maxDepth) || maxDepth < 1) {
                    throw new Error('maxDepth must be a positive integer.');
                }
                return self._is(value, 0, maxDepth);
            },
        };
        const isFunction = functions.is;

        if (entryCache === undefined) {
            return isFunction;
        }
        if (canStore) {
            entryCache.is = isFunction;
        } else {
            nonExtensibleIsFunctions.set(this, isFunction);
        }

        return isFunction;
    }
    /**
     * Returns a new schema that also accepts `undefined`. The returned schema also provides a `.default(value)`
     * method that substitutes `value` when the input is `undefined`.
     */
    optional(): OptionalSchema<OutputType, this> {
        return new OptionalSchema<OutputType, this>(this);
    }
    /** Returns a new schema that also accepts `null`. */
    nullable(): NullableSchema<OutputType, this> {
        return new NullableSchema<OutputType, this>(this);
    }
    /**
     * Transform this schema's output and validate the result against `schema`, producing a schema for the
     * transformed value.
     * @param schema The schema validating the transformed value.
     * @param transformer Maps this schema's output to a result for `schema`.
     */
    chain<ToOutputType>(
        schema: Schema<ToOutputType>,
        transformer: (value: OutputType) => ParseResult<ToOutputType>,
    ): Schema<ToOutputType> {
        return new ChainSchema(this, schema, transformer);
    }
    /**
     * Add a custom validation check. When `predicate` returns `false`, parsing fails with the given issue `code`.
     * @param predicate Returns `true` when the value is valid.
     * @param options The issue `code`, plus optional `path` and `params` describing the failure.
     */
    refine(
        predicate: (value: OutputType) => boolean,
        options: { code: string; path?: (string | number)[]; params?: Record<string, unknown> },
    ): RefineSchema<OutputType, this> {
        return new RefineSchema<OutputType, this>(this, predicate, options);
    }
}

// The inner schema type parameter preserves the concrete subclass through `.optional()`, so `.required()`
// (and any other unwrap) recovers it instead of the abstract base — mirrors `NullableSchema`.
/** @internal */
class OptionalSchema<OutputType, InnerSchemaType extends Schema<OutputType> = Schema<OutputType>> extends Schema<
    OutputType | undefined
> {
    private readonly _schema: InnerSchemaType;

    constructor(schema: InnerSchemaType) {
        super();

        this._schema = schema;
    }
    protected _clone(): OptionalSchema<OutputType, InnerSchemaType> {
        return new OptionalSchema<OutputType, InnerSchemaType>(this._schema);
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<OutputType | undefined> {
        if (value === undefined) {
            return undefined;
        }

        return this._schema._parse(value, _depth, _maxDepth);
    }
    override _parseStopEarly(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): StopEarlyResult<OutputType | undefined> {
        if (value === undefined) {
            return undefined;
        }

        return this._schema._parseStopEarly(value, _depth, _maxDepth);
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (value === undefined) {
            return true;
        }

        return this._schema._is(value, _depth, _maxDepth);
    }
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        return this._schema._canChangeInput(visiting);
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        return this._schema._containsCallback(visiting);
    }
    protected override _computeContainsLazy(): boolean {
        return this._schema._containsLazy();
    }
    override _isOptional(): boolean {
        return true;
    }
    override _unwrapOptional(): Schema<unknown> {
        return this._schema._unwrapOptional();
    }
    default(value: OutputType): DefaultSchema<OutputType> {
        return new DefaultSchema(this._schema, value);
    }
}

// The inner schema type parameter lets `Infer` see through nullable to an OptionalSchema underneath,
// mirroring the runtime's `_isOptional` delegation (optional and nullable compose in any order).
/** @internal */
class NullableSchema<
    OutputType,
    InnerSchemaType extends Schema<OutputType> = Schema<OutputType>,
> extends Schema<OutputType | null> {
    private readonly _schema: InnerSchemaType;

    constructor(schema: InnerSchemaType) {
        super();

        this._schema = schema;
    }
    protected _clone(): NullableSchema<OutputType, InnerSchemaType> {
        return new NullableSchema<OutputType, InnerSchemaType>(this._schema);
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<OutputType | null> {
        if (value === null) {
            return undefined;
        }

        return this._schema._parse(value, _depth, _maxDepth);
    }
    override _parseStopEarly(value: unknown, _depth: number, _maxDepth: number): StopEarlyResult<OutputType | null> {
        if (value === null) {
            return undefined;
        }

        return this._schema._parseStopEarly(value, _depth, _maxDepth);
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (value === null) {
            return true;
        }

        return this._schema._is(value, _depth, _maxDepth);
    }
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        return this._schema._canChangeInput(visiting);
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        return this._schema._containsCallback(visiting);
    }
    protected override _computeContainsLazy(): boolean {
        return this._schema._containsLazy();
    }
    override _isOptional(): boolean {
        return this._schema._isOptional();
    }
    override _hasDefault(): boolean {
        return this._schema._hasDefault();
    }
    // Strip the optional layer from within, rebuilding nullable around the unwrapped inner so `.required()`
    // drops optionality but keeps nullable (matches TS `Required`).
    override _unwrapOptional(): Schema<unknown> {
        return new NullableSchema(this._schema._unwrapOptional());
    }
}

class ChainSchema<FromOutputType, ToOutputType> extends Schema<ToOutputType> {
    private readonly _fromSchema: Schema<FromOutputType>;
    private readonly _toSchema: Schema<ToOutputType>;
    private readonly _transformer: (value: FromOutputType) => ParseResult<ToOutputType>;

    /**
     * Populated by the `./introspect` side-effect subpath when it wraps `Schema.prototype.chain`. Stays `undefined`
     * for callers who never import introspect.
     */
    declare _callSiteFile?: string | undefined;

    constructor(
        fromSchema: Schema<FromOutputType>,
        toSchema: Schema<ToOutputType>,
        transformer: (value: FromOutputType) => ParseResult<ToOutputType>,
    ) {
        super();

        this._fromSchema = fromSchema;
        this._toSchema = toSchema;
        this._transformer = transformer;
    }
    protected _clone(): ChainSchema<FromOutputType, ToOutputType> {
        return this;
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<ToOutputType> {
        const issueOrSuccessFrom = this._fromSchema._parse(value, _depth, _maxDepth);

        // Invoke through a local so the transformer runs with `this` undefined rather than bound to this schema
        // instance (see the matching note in RefineSchema): a plain callback must not depend on a receiver.
        const transformer = this._transformer;
        let transformedResult: ParseResult<ToOutputType>;
        if (issueOrSuccessFrom === undefined) {
            transformedResult = transformer(value as FromOutputType);
        } else if (isParseSuccess(issueOrSuccessFrom)) {
            transformedResult = transformer(issueOrSuccessFrom.value);
        } else {
            return issueOrSuccessFrom;
        }

        if (!transformedResult.ok) {
            return transformedResult.issue;
        }

        const issueOrSuccessTo = this._toSchema._parse(transformedResult.value, _depth, _maxDepth);
        if (issueOrSuccessTo === undefined) {
            return { ok: true, value: transformedResult.value };
        }

        return issueOrSuccessTo;
    }
    override _parseStopEarly(value: unknown, _depth: number, _maxDepth: number): StopEarlyResult<ToOutputType> {
        const fromResult = this._fromSchema._parseStopEarly(value, _depth, _maxDepth);
        if (fromResult === false) {
            return false;
        }

        const transformer = this._transformer;
        const transformedResult = transformer(fromResult === undefined ? (value as FromOutputType) : fromResult.value);
        if (!transformedResult.ok) {
            return false;
        }

        const toResult = this._toSchema._parseStopEarly(transformedResult.value, _depth, _maxDepth);
        if (toResult === undefined) {
            return { ok: true, value: transformedResult.value };
        }

        return toResult;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        const fromSchema = this._fromSchema;
        const canChangeInput = fromSchema._canChangeInput();
        // When the value can change, the stop-early parse answers alone. A check before it would walk the value, and run
        // its callbacks, twice.
        if (!canChangeInput && !fromSchema._is(value, _depth, _maxDepth)) {
            return false;
        }

        let fromValue = value;
        if (canChangeInput) {
            const fromResult = fromSchema._parseStopEarly(value, _depth, _maxDepth);
            if (fromResult === false) {
                return false;
            }
            if (fromResult !== undefined) {
                fromValue = fromResult.value;
            }
        }

        const transformer = this._transformer;
        const transformedResult = transformer(fromValue as FromOutputType);
        if (!transformedResult.ok) {
            return false;
        }

        return this._toSchema._is(transformedResult.value, _depth, _maxDepth);
    }
    override _canChangeInput(): boolean {
        return true;
    }
    override _containsCallback(): boolean {
        return true;
    }
    protected override _computeContainsLazy(): boolean {
        return this._fromSchema._containsLazy() || this._toSchema._containsLazy();
    }
}

/** @internal */
class DefaultSchema<OutputType> extends Schema<OutputType> {
    private readonly _schema: Schema<OutputType>;
    private readonly _default: OutputType;

    constructor(schema: Schema<OutputType>, value: OutputType) {
        super();

        this._schema = schema;
        // Clone detaches from the caller's reference and freeze blocks mutation of parsed results (so a property
        // added to a shared instance can't leak across parses). deepClone also enforces the default contract,
        // throwing at construction for a value it can't faithfully store.
        this._default = deepFreeze(deepClone(value));
    }
    protected _clone(): DefaultSchema<OutputType> {
        return new DefaultSchema(this._schema, this._default);
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<OutputType> {
        if (value === undefined) {
            return { ok: true, value: this._default };
        }

        return this._schema._parse(value, _depth, _maxDepth);
    }
    override _parseStopEarly(value: unknown, _depth: number, _maxDepth: number): StopEarlyResult<OutputType> {
        if (value === undefined) {
            return { ok: true, value: this._default };
        }

        return this._schema._parseStopEarly(value, _depth, _maxDepth);
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (value === undefined) {
            return true;
        }

        return this._schema._is(value, _depth, _maxDepth);
    }
    override _canChangeInput(): boolean {
        return true;
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        return this._schema._containsCallback(visiting);
    }
    protected override _computeContainsLazy(): boolean {
        return this._schema._containsLazy();
    }
    _getDefault(): OutputType {
        return this._default;
    }
    /** @internal */
    _changesOnlyUndefined(): boolean {
        return !this._schema._canChangeInput();
    }
    // A set or map holds undefined at most once. As a result, it can only duplicate a default that is already there.
    /** @internal */
    _fillDuplicates(input: ReadonlySet<unknown> | ReadonlyMap<unknown, unknown>): boolean {
        return this._default !== undefined && input.has(undefined) && input.has(this._default);
    }
    override _hasDefault(): boolean {
        return true;
    }
}

// The inner schema type parameter preserves the concrete base subclass through `.refine()`, and lets `Infer`
// recurse for key optionality — mirroring the runtime's `_isOptional`/`_hasDefault` delegation below.
/** @internal */
class RefineSchema<
    OutputType,
    InnerSchemaType extends Schema<OutputType> = Schema<OutputType>,
> extends Schema<OutputType> {
    private readonly _base: InnerSchemaType;
    // Stored widened to `unknown`: a function field referencing OutputType is contravariant, which would make
    // RefineSchema (now exposed via `refine()`) invariant and break `Schema<T>` ⊆ `Schema<unknown>`. Sound —
    // the closure only ever sees a parsed OutputType (see `_parse`); the constructor param keeps callers precise.
    private readonly _predicate: (value: unknown) => boolean;
    private readonly _code: CustomIssueCode;
    private readonly _path: readonly (string | number)[];
    private readonly _params: Record<string, unknown> | undefined;

    /**
     * Populated by the `./introspect` side-effect subpath when it wraps `Schema.prototype.refine`. Stays `undefined`
     * for callers who never import introspect.
     */
    declare _callSiteFile?: string | undefined;

    constructor(
        base: InnerSchemaType,
        predicate: (value: OutputType) => boolean,
        options: { code: string; path?: (string | number)[]; params?: Record<string, unknown> },
    ) {
        super();

        this._base = base;
        this._predicate = predicate as (value: unknown) => boolean;
        this._code = options.code as CustomIssueCode;
        this._path = options.path ?? [];
        this._params = options.params;
    }
    protected _clone(): RefineSchema<OutputType, InnerSchemaType> {
        return this;
    }
    override _isOptional(): boolean {
        return this._base._isOptional();
    }
    override _hasDefault(): boolean {
        return this._base._hasDefault();
    }
    override _unwrapRefine(): Schema<unknown> {
        return this._base._unwrapRefine();
    }
    // Strip the optional layer from within, rebuilding refine around the unwrapped base so `.required()`
    // drops optionality but keeps the refinement (matches TS `Required`). Constructing directly bypasses the
    // introspect wrapper that records `_callSiteFile`, so carry it over to keep AOT compilation working.
    override _unwrapOptional(): Schema<unknown> {
        const unwrapped = new RefineSchema(this._base._unwrapOptional(), this._predicate, {
            code: this._code,
            path: [...this._path],
            ...(this._params !== undefined && { params: this._params }),
        });
        unwrapped._callSiteFile = this._callSiteFile;

        return unwrapped;
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<OutputType> {
        const baseResult = this._base._parse(value, _depth, _maxDepth);

        if (baseResult !== undefined && !isParseSuccess(baseResult)) {
            return baseResult;
        }

        const parsed = baseResult === undefined ? (value as OutputType) : baseResult.value;

        // Invoke through a local so the predicate runs with `this` undefined rather than bound to this schema
        // instance. A predicate is a plain callback that must not depend on a receiver; binding it here only ever
        // exposed our private internals, which was never a supported contract.
        const predicate = this._predicate;
        if (predicate(parsed)) {
            return baseResult;
        }

        let issue: TreeNode = {
            type: 'leaf',
            code: this._code,
            ...(this._params !== undefined && { params: this._params }),
        };
        for (let i = this._path.length - 1; i >= 0; i--) {
            issue = { type: 'nest', key: this._path[i], child: issue };
        }
        return issue;
    }
    override _parseStopEarly(value: unknown, _depth: number, _maxDepth: number): StopEarlyResult<OutputType> {
        const baseResult = this._base._parseStopEarly(value, _depth, _maxDepth);
        if (baseResult === false) {
            return false;
        }

        const predicate = this._predicate;
        if (predicate(baseResult === undefined ? (value as OutputType) : baseResult.value)) {
            return baseResult;
        }

        return false;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        const base = this._base;
        const canChangeInput = base._canChangeInput();
        // When the value can change, the stop-early parse answers alone. A check before it would walk the value, and run
        // its callbacks, twice.
        if (!canChangeInput && !base._is(value, _depth, _maxDepth)) {
            return false;
        }

        let parsed = value;
        if (canChangeInput) {
            const baseResult = base._parseStopEarly(value, _depth, _maxDepth);
            if (baseResult === false) {
                return false;
            }
            if (baseResult !== undefined) {
                parsed = baseResult.value;
            }
        }

        const predicate = this._predicate;
        if (predicate(parsed)) {
            return true;
        }

        return false;
    }
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        return this._base._canChangeInput(visiting);
    }
    override _containsCallback(): boolean {
        return true;
    }
    protected override _computeContainsLazy(): boolean {
        return this._base._containsLazy();
    }
}

/** @internal */
type AnySchemaType = Schema<unknown>;

export type { AnySchemaType, ParseOptions };
export { ChainSchema, DefaultSchema, NullableSchema, OptionalSchema, RefineSchema, Schema };
