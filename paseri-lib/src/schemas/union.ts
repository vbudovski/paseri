import type { Primitive, TupleToUnion } from 'type-fest';
import type { Infer } from '../infer.ts';
import { addIssue, issueCodes, type LeafNode, type TreeNode } from '../issue.ts';
import type { InternalParseResult, StopEarlyResult } from '../result.ts';
import { isParseSuccess } from '../result.ts';
import { isPlainObject, primitiveToString } from '../utils.ts';
import { LiteralSchema } from './literal.ts';
import { ObjectSchema } from './object.ts';
import { type AnySchemaType, Schema } from './schema.ts';

type ValidTupleType = [AnySchemaType, AnySchemaType, ...AnySchemaType[]];

interface WithoutDiscriminatorResult {
    found: false;
}

interface WithDiscriminatorResult {
    found: true;
    key: string;
    schemas: Map<unknown, AnySchemaType>;
    options: string[];
}

type DiscriminatorResult = WithDiscriminatorResult | WithoutDiscriminatorResult;

interface LiteralSetResult {
    values: Set<unknown>;
    options: string[];
}

function findLiteralSet<TupleType extends ValidTupleType>(...elements: TupleType): LiteralSetResult | undefined {
    if (!elements.every((element) => element instanceof LiteralSchema)) {
        return undefined;
    }

    const values = new Set<unknown>();
    const options: string[] = [];
    for (const element of elements) {
        const value = (element as LiteralSchema<never>).value;
        values.add(value);
        options.push(primitiveToString(value));
    }

    return { values, options };
}

function findDiscriminator<TupleType extends ValidTupleType>(...elements: TupleType): DiscriminatorResult {
    // Unwrap refine (see `_unwrapRefine`) so refining a member doesn't drop the union off the discriminated
    // path; a member that isn't object-based after unwrapping keeps the whole union on try-each.
    const objects = elements.map((element) => element._unwrapRefine());
    if (!objects.every((object) => object instanceof ObjectSchema)) {
        return { found: false };
    }

    // Null prototype: keys come from user shapes, so __proto__/constructor must behave as plain keys.
    const counts: Record<string, number> = Object.create(null);
    for (const object of objects) {
        for (const [key, schema] of Object.entries(object.shape)) {
            if (schema instanceof LiteralSchema) {
                counts[key] = counts[key] === undefined ? 1 : counts[key] + 1;
            }
        }
    }
    const candidateKeys = Object.entries(counts)
        .filter(([, count]) => count === elements.length)
        .map(([key]) => key);

    // Try each candidate key in turn: the first whose values are all distinct discriminates. Only when
    // every candidate collides was a discriminator clearly intended but unusable, so fail loudly.
    let duplicate: { readonly key: string; readonly value: Primitive } | undefined;
    for (const key of candidateKeys) {
        const schemas = new Map<unknown, AnySchemaType>();
        const options: string[] = [];
        let collided = false;
        for (let index = 0; index < objects.length; index++) {
            const value = (objects[index].shape[key] as LiteralSchema<never>).value;

            if (schemas.has(value)) {
                collided = true;
                if (duplicate === undefined) {
                    duplicate = { key, value };
                }
                break;
            }

            // Dispatch to the original element, not the unwrapped object, so a member's refine still runs.
            schemas.set(value, elements[index]);
            options.push(primitiveToString(value));
        }
        if (!collided) {
            return { found: true, key, schemas, options };
        }
    }

    if (duplicate !== undefined) {
        throw new Error(
            `Duplicate discriminator value ${primitiveToString(duplicate.value)} for key '${duplicate.key}'.`,
        );
    }

    return { found: false };
}

// Dispatch discriminant resolved once at construction. A numeric tag keeps `_parse`'s read monomorphic and lets
// the regular path branch on a single field load instead of probing `_discriminator` then `_literalValues`.
const STRATEGY_REGULAR = 0;
const STRATEGY_DISCRIMINATED = 1;
const STRATEGY_LITERAL_SET = 2;

class UnionSchema<TupleType extends ValidTupleType> extends Schema<Infer<TupleToUnion<TupleType>>> {
    private readonly _elements: TupleType;
    private readonly _discriminator: DiscriminatorResult;
    private readonly _literalValues: Set<unknown> | undefined;
    private readonly _strategy: number;

    private readonly issues;

    constructor(...elements: TupleType) {
        super();

        if (elements.length < 2) {
            throw new Error('Union must contain at least two members.');
        }

        this._elements = elements;
        this._discriminator = findDiscriminator(...this._elements);
        // Discriminators require object members, so an all-literal union never has one — probe only when absent.
        const literalSet = this._discriminator.found ? undefined : findLiteralSet(...this._elements);
        this._literalValues = literalSet?.values;
        let strategy = STRATEGY_REGULAR;
        if (this._discriminator.found) {
            strategy = STRATEGY_DISCRIMINATED;
        } else if (literalSet !== undefined) {
            strategy = STRATEGY_LITERAL_SET;
        }
        this._strategy = strategy;
        this.issues = {
            INVALID_TYPE: { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'object' },
            INVALID_DISCRIMINATOR_VALUE: {
                type: 'leaf',
                code: issueCodes.INVALID_DISCRIMINATOR_VALUE,
                expected: this._discriminator.found ? this._discriminator.options : [],
            },
            INVALID_ENUM_VALUE: {
                type: 'leaf',
                code: issueCodes.INVALID_ENUM_VALUE,
                expected: literalSet ? literalSet.options : [],
            },
        } as const satisfies Record<string, LeafNode>;
    }
    protected _clone(): UnionSchema<TupleType> {
        return new UnionSchema(...this._elements);
    }
    _parseDiscriminated(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): InternalParseResult<Infer<TupleToUnion<TupleType>>> {
        if (!isPlainObject(value)) {
            return this.issues.INVALID_TYPE;
        }

        const discriminator = this._discriminator as WithDiscriminatorResult;
        const schema = discriminator.schemas.get(value[discriminator.key]);
        if (schema) {
            return schema._parse(value, _depth, _maxDepth) as InternalParseResult<Infer<TupleToUnion<TupleType>>>;
        }

        return this.issues.INVALID_DISCRIMINATOR_VALUE;
    }
    _parseLiteralSet(value: unknown): InternalParseResult<Infer<TupleToUnion<TupleType>>> {
        if ((this._literalValues as Set<unknown>).has(value)) {
            return undefined;
        }

        return this.issues.INVALID_ENUM_VALUE;
    }
    _parseRegular(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): InternalParseResult<Infer<TupleToUnion<TupleType>>> {
        let issue: TreeNode | undefined;
        for (let i = 0; i < this._elements.length; i++) {
            const schema = this._elements[i];
            const issueOrSuccess = schema._parse(value, _depth, _maxDepth);
            if (issueOrSuccess === undefined) {
                return undefined;
            }
            if (isParseSuccess(issueOrSuccess)) {
                return issueOrSuccess as InternalParseResult<Infer<TupleToUnion<TupleType>>>;
            }

            issue = addIssue(issue, issueOrSuccess);
        }

        return issue;
    }
    _isDiscriminated(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (!isPlainObject(value)) {
            return false;
        }

        const discriminator = this._discriminator as WithDiscriminatorResult;
        const schema = discriminator.schemas.get(value[discriminator.key]);
        if (schema) {
            return schema._is(value, _depth, _maxDepth);
        }

        return false;
    }
    _isLiteralSet(value: unknown): boolean {
        return (this._literalValues as Set<unknown>).has(value);
    }
    _isRegular(value: unknown, _depth: number, _maxDepth: number): boolean {
        for (let i = 0; i < this._elements.length; i++) {
            if (this._elements[i]._is(value, _depth, _maxDepth)) {
                return true;
            }
        }

        return false;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        const strategy = this._strategy;
        if (strategy === STRATEGY_REGULAR) {
            return this._isRegular(value, _depth, _maxDepth);
        }
        if (strategy === STRATEGY_DISCRIMINATED) {
            return this._isDiscriminated(value, _depth, _maxDepth);
        }

        return this._isLiteralSet(value);
    }
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        return this._elements.some((schema) => schema._canChangeInput(visiting));
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        return this._elements.some((schema) => schema._containsCallback(visiting));
    }
    protected override _computeContainsLazy(): boolean {
        return this._elements.some((schema) => schema._containsLazy());
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<Infer<TupleToUnion<TupleType>>> {
        const strategy = this._strategy;
        if (strategy === STRATEGY_REGULAR) {
            return this._parseRegular(value, _depth, _maxDepth);
        }
        if (strategy === STRATEGY_DISCRIMINATED) {
            return this._parseDiscriminated(value, _depth, _maxDepth);
        }

        return this._parseLiteralSet(value);
    }
    override _parseStopEarly(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): StopEarlyResult<Infer<TupleToUnion<TupleType>>> {
        const strategy = this._strategy;
        if (strategy === STRATEGY_REGULAR) {
            const elements = this._elements;
            for (let i = 0; i < elements.length; i++) {
                const result = elements[i]._parseStopEarly(value, _depth, _maxDepth);
                if (result !== false) {
                    return result as StopEarlyResult<Infer<TupleToUnion<TupleType>>>;
                }
            }

            return false;
        }
        if (strategy === STRATEGY_DISCRIMINATED) {
            if (!isPlainObject(value)) {
                return false;
            }

            const discriminator = this._discriminator as WithDiscriminatorResult;
            const schema = discriminator.schemas.get(value[discriminator.key]);
            if (schema) {
                return schema._parseStopEarly(value, _depth, _maxDepth) as StopEarlyResult<
                    Infer<TupleToUnion<TupleType>>
                >;
            }

            return false;
        }

        return (this._literalValues as Set<unknown>).has(value) ? undefined : false;
    }
}

/**
 * [Union](https://paseri.dev/reference/schema/others/union/) schema.
 */
const union = /* @__PURE__ */ <TupleType extends ValidTupleType>(
    ...args: ConstructorParameters<typeof UnionSchema<TupleType>>
): UnionSchema<TupleType> => new UnionSchema(...args);

export { findDiscriminator, UnionSchema, union };
