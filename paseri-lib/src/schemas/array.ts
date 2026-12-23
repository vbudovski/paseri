import type { Infer } from '../index.ts';
import { addIssue, issueCodes, type LeafNode, type TreeNode } from '../issue.ts';
import { type InternalParseResult, isParseSuccess, type StopEarlyResult } from '../result.ts';
import { type AnySchemaType, Schema } from './schema.ts';

class ArraySchema<ElementSchemaType extends AnySchemaType> extends Schema<Infer<ElementSchemaType[]>> {
    private readonly _element: ElementSchemaType;
    private _minLength = 0;
    private _maxLength = Number.POSITIVE_INFINITY;

    private readonly issues = {
        INVALID_TYPE: { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'array' },
        TOO_LONG: { type: 'leaf', code: issueCodes.TOO_LONG },
        TOO_SHORT: { type: 'leaf', code: issueCodes.TOO_SHORT },
    } as const satisfies Record<string, LeafNode>;

    constructor(element: ElementSchemaType) {
        super();

        this._element = element;
    }
    protected _clone(): ArraySchema<ElementSchemaType> {
        const cloned = new ArraySchema(this._element);
        cloned._minLength = this._minLength;
        cloned._maxLength = this._maxLength;

        return cloned;
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<Infer<ElementSchemaType[]>> {
        if (!Array.isArray(value)) {
            return this.issues.INVALID_TYPE;
        }

        const length = value.length;
        const maxLength = this._maxLength;
        const minLength = this._minLength;

        if (length > maxLength) {
            return this.issues.TOO_LONG;
        }

        if (length < minLength) {
            return this.issues.TOO_SHORT;
        }

        const schema = this._element;

        let issue: TreeNode | undefined;
        let newArray: unknown[] | undefined;
        for (let i = 0; i < length; i++) {
            const childValue = value[i];
            const issueOrSuccess = schema._parse(childValue, _depth, _maxDepth);
            if (issueOrSuccess === undefined) {
                newArray?.push(childValue);
                continue;
            }

            if (isParseSuccess(issueOrSuccess)) {
                if (!newArray) {
                    newArray = value.slice(0, i);
                }
                newArray.push(issueOrSuccess.value);
            } else {
                newArray?.push(childValue);
                issue = addIssue(issue, { type: 'nest', key: i, child: issueOrSuccess });
            }
        }

        if (issue) {
            return issue;
        }

        if (newArray) {
            return { ok: true, value: newArray as Infer<ElementSchemaType[]> };
        }

        return undefined;
    }
    override _parseStopEarly(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): StopEarlyResult<Infer<ElementSchemaType[]>> {
        if (!Array.isArray(value)) {
            return false;
        }

        const length = value.length;

        if (length > this._maxLength || length < this._minLength) {
            return false;
        }

        const schema = this._element;

        if (!schema._canChangeInput()) {
            return this._is(value, _depth, _maxDepth) ? undefined : false;
        }

        let newArray: unknown[] | undefined;
        for (let i = 0; i < length; i++) {
            const childValue = value[i];
            const result = schema._parseStopEarly(childValue, _depth, _maxDepth);
            if (result === undefined) {
                newArray?.push(childValue);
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
            return { ok: true, value: newArray as Infer<ElementSchemaType[]> };
        }

        return undefined;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (!Array.isArray(value)) {
            return false;
        }

        const length = value.length;

        if (length > this._maxLength) {
            return false;
        }

        if (length < this._minLength) {
            return false;
        }

        const schema = this._element;

        for (let i = 0; i < length; i++) {
            if (!schema._is(value[i], _depth, _maxDepth)) {
                return false;
            }
        }

        return true;
    }
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        return this._element._canChangeInput(visiting);
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        return this._element._containsCallback(visiting);
    }
    protected override _computeContainsLazy(): boolean {
        return this._element._containsLazy();
    }
    min(length: number): ArraySchema<ElementSchemaType> {
        if (!Number.isInteger(length) || length < 0) {
            throw new Error('Length must be a non-negative integer.');
        }
        if (length > this._maxLength) {
            throw new Error('Minimum length must not exceed maximum length.');
        }

        const cloned = this._clone();
        cloned._minLength = length;

        return cloned;
    }
    max(length: number): ArraySchema<ElementSchemaType> {
        if (!Number.isInteger(length) || length < 0) {
            throw new Error('Length must be a non-negative integer.');
        }
        if (length < this._minLength) {
            throw new Error('Minimum length must not exceed maximum length.');
        }

        const cloned = this._clone();
        cloned._maxLength = length;

        return cloned;
    }
    length(length: number): ArraySchema<ElementSchemaType> {
        if (!Number.isInteger(length) || length < 0) {
            throw new Error('Length must be a non-negative integer.');
        }

        const cloned = this._clone();
        cloned._minLength = length;
        cloned._maxLength = length;

        return cloned;
    }
}

/**
 * [Array](https://paseri.dev/reference/schema/collections/array/) schema.
 */
const array = /* @__PURE__ */ <ElementSchemaType extends AnySchemaType>(
    ...args: ConstructorParameters<typeof ArraySchema<ElementSchemaType>>
): ArraySchema<ElementSchemaType> => new ArraySchema(...args);

export { ArraySchema, array };
