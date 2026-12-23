import type { Infer } from '../infer.ts';
import { addIssue, issueCodes, type LeafNode, type TreeNode } from '../issue.ts';
import { type InternalParseResult, isParseSuccess, type StopEarlyResult } from '../result.ts';
import { type AnySchemaType, Schema } from './schema.ts';

type ValidTupleSchemaType = [AnySchemaType, ...AnySchemaType[]];

class TupleSchema<TupleSchemaType extends ValidTupleSchemaType> extends Schema<Infer<TupleSchemaType>> {
    private readonly _schemas: TupleSchemaType;
    private readonly _length: number;

    private readonly issues = {
        INVALID_TYPE: { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'array' },
        TOO_LONG: { type: 'leaf', code: issueCodes.TOO_LONG },
        TOO_SHORT: { type: 'leaf', code: issueCodes.TOO_SHORT },
    } as const satisfies Record<string, LeafNode>;

    constructor(...schemas: TupleSchemaType) {
        super();

        if (schemas.length === 0) {
            throw new Error('Tuple must contain at least one element.');
        }

        this._schemas = schemas;
        this._length = schemas.length;
    }
    protected _clone(): TupleSchema<TupleSchemaType> {
        return new TupleSchema(...this._schemas);
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<Infer<TupleSchemaType>> {
        if (!Array.isArray(value)) {
            return this.issues.INVALID_TYPE;
        }

        const length = value.length;

        if (length > this._length) {
            return this.issues.TOO_LONG;
        }

        if (length < this._length) {
            return this.issues.TOO_SHORT;
        }

        let issue: TreeNode | undefined;
        let newArray: unknown[] | undefined;
        for (let i = 0; i < length; i++) {
            const schema = this._schemas[i];
            const elementValue = value[i];
            const issueOrSuccess = schema._parse(elementValue, _depth, _maxDepth);
            if (issueOrSuccess === undefined) {
                newArray?.push(elementValue);
                continue;
            }

            if (isParseSuccess(issueOrSuccess)) {
                if (!newArray) {
                    newArray = value.slice(0, i);
                }
                newArray.push(issueOrSuccess.value);
            } else {
                newArray?.push(elementValue);
                issue = addIssue(issue, { type: 'nest', key: i, child: issueOrSuccess });
            }
        }

        if (issue) {
            return issue;
        }

        if (newArray) {
            return { ok: true, value: newArray as Infer<TupleSchemaType> };
        }

        return undefined;
    }
    override _parseStopEarly(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): StopEarlyResult<Infer<TupleSchemaType>> {
        if (!Array.isArray(value)) {
            return false;
        }

        const length = value.length;

        if (length !== this._length) {
            return false;
        }

        let newArray: unknown[] | undefined;
        for (let i = 0; i < length; i++) {
            const elementValue = value[i];
            const result = this._schemas[i]._parseStopEarly(elementValue, _depth, _maxDepth);
            if (result === undefined) {
                newArray?.push(elementValue);
            } else if (result === false) {
                return false;
            } else {
                if (!newArray) {
                    newArray = value.slice(0, i);
                }
                newArray.push(result.value);
            }
        }

        if (newArray) {
            return { ok: true, value: newArray as Infer<TupleSchemaType> };
        }

        return undefined;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (!Array.isArray(value)) {
            return false;
        }

        const length = value.length;

        if (length !== this._length) {
            return false;
        }

        // Compared with true rather than negated, as in ObjectSchema._is: the element calls aren't all inlined.
        for (let i = 0; i < length; i++) {
            if (this._schemas[i]._is(value[i], _depth, _maxDepth) !== true) {
                return false;
            }
        }

        return true;
    }
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        return this._schemas.some((schema) => schema._canChangeInput(visiting));
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        return this._schemas.some((schema) => schema._containsCallback(visiting));
    }
    protected override _computeContainsLazy(): boolean {
        return this._schemas.some((schema) => schema._containsLazy());
    }
}

/**
 * [Tuple](https://paseri.dev/reference/schema/collections/tuple/) schema.
 */
const tuple = /* @__PURE__ */ <TupleSchemaType extends ValidTupleSchemaType>(
    ...args: ConstructorParameters<typeof TupleSchema<TupleSchemaType>>
): TupleSchema<TupleSchemaType> => new TupleSchema(...args);

export { TupleSchema, tuple };
