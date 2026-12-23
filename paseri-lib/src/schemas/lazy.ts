import { issueCodes, type LeafNode } from '../issue.ts';
import type { InternalParseResult, StopEarlyResult } from '../result.ts';
import { Schema } from './schema.ts';

class LazySchema<OutputType> extends Schema<OutputType> {
    private readonly _lazy: () => Schema<OutputType>;
    private _schema: Schema<OutputType> | undefined;

    private readonly issues = {
        TOO_DEEP: { type: 'leaf', code: issueCodes.TOO_DEEP },
    } as const satisfies Record<string, LeafNode>;

    constructor(lazy: () => Schema<OutputType>) {
        super();

        this._lazy = lazy;
    }
    protected _clone(): LazySchema<OutputType> {
        return this;
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<OutputType> {
        // Evaluate the schema only once for the entire recursive structure.
        if (this._schema === undefined) {
            this._schema = this._lazy();
        }

        if (_depth >= _maxDepth) {
            return this.issues.TOO_DEEP;
        }

        return this._schema._parse(value, _depth + 1, _maxDepth);
    }
    override _parseStopEarly(value: unknown, _depth: number, _maxDepth: number): StopEarlyResult<OutputType> {
        if (this._schema === undefined) {
            this._schema = this._lazy();
        }

        if (_depth >= _maxDepth) {
            return false;
        }

        return this._schema._parseStopEarly(value, _depth + 1, _maxDepth);
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (this._schema === undefined) {
            this._schema = this._lazy();
        }

        if (_depth >= _maxDepth) {
            return false;
        }

        return this._schema._is(value, _depth + 1, _maxDepth);
    }
    // A loop back to a lazy schema already being checked adds no new parts, so it answers no there; the outermost
    // call still reaches every part.
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        if (visiting.has(this)) {
            return false;
        }
        visiting.add(this);
        if (this._schema === undefined) {
            this._schema = this._lazy();
        }

        return this._schema._canChangeInput(visiting);
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        if (visiting.has(this)) {
            return false;
        }
        visiting.add(this);
        if (this._schema === undefined) {
            this._schema = this._lazy();
        }

        return this._schema._containsCallback(visiting);
    }
    protected override _computeContainsLazy(): boolean {
        return true;
    }
}

/**
 * [Lazy](https://paseri.dev/reference/schema/others/lazy/) schema.
 *
 * Recursion depth is capped by the `maxDepth` option on `safeParse` / `parse` (default `1000`).
 */
const lazy = /* @__PURE__ */ <OutputType>(
    ...args: ConstructorParameters<typeof LazySchema<OutputType>>
): LazySchema<OutputType> => new LazySchema(...args);

export { LazySchema, lazy };
