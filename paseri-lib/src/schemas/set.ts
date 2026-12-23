import type { Infer } from '../infer.ts';
import { addIssue, issueCodes, type LeafNode, type TreeNode } from '../issue.ts';
import { type InternalParseResult, isParseSuccess, type StopEarlyResult } from '../result.ts';
import type { AnySchemaType } from './schema.ts';
import { DefaultSchema, Schema } from './schema.ts';

class SetSchema<ElementSchemaType extends AnySchemaType> extends Schema<Infer<Set<ElementSchemaType>>> {
    private readonly _element: ElementSchemaType;
    private _minSize = 0;
    private _maxSize = Number.POSITIVE_INFINITY;

    private readonly issues = {
        INVALID_TYPE: { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'Set' },
        TOO_LONG: { type: 'leaf', code: issueCodes.TOO_LONG },
        TOO_SHORT: { type: 'leaf', code: issueCodes.TOO_SHORT },
        DUPLICATE_KEY: { type: 'leaf', code: issueCodes.DUPLICATE_KEY },
    } as const satisfies Record<string, LeafNode>;

    constructor(element: ElementSchemaType) {
        super();

        this._element = element;
    }
    protected _clone(): SetSchema<ElementSchemaType> {
        const cloned = new SetSchema(this._element);
        cloned._minSize = this._minSize;
        cloned._maxSize = this._maxSize;

        return cloned;
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<Infer<Set<ElementSchemaType>>> {
        if (!(value instanceof Set)) {
            return this.issues.INVALID_TYPE;
        }

        const size = value.size;
        const maxSize = this._maxSize;
        const minSize = this._minSize;

        if (size > maxSize) {
            return this.issues.TOO_LONG;
        }

        if (size < minSize) {
            return this.issues.TOO_SHORT;
        }

        const schema = this._element;

        let issue: TreeNode | undefined;
        let newSet: Set<unknown> | undefined;
        let i = 0;
        for (const childValue of value) {
            const issueOrSuccess = schema._parse(childValue, _depth, _maxDepth);
            if (issueOrSuccess === undefined) {
                newSet?.add(childValue);
            } else if (isParseSuccess(issueOrSuccess)) {
                if (!newSet) {
                    newSet = new Set<unknown>();
                    let j = 0;
                    for (const prev of value) {
                        if (j >= i) {
                            break;
                        }
                        newSet.add(prev);
                        j++;
                    }
                }
                newSet.add(issueOrSuccess.value);
            } else {
                newSet?.add(childValue);
                issue = addIssue(issue, { type: 'nest', key: i, child: issueOrSuccess });
            }
            i++;
        }

        if (issue) {
            return issue;
        }

        if (newSet) {
            if (newSet.size !== i) {
                return this.issues.DUPLICATE_KEY;
            }

            if (newSet.size < minSize) {
                return this.issues.TOO_SHORT;
            }

            return { ok: true, value: newSet as Infer<Set<ElementSchemaType>> };
        }

        return undefined;
    }
    override _parseStopEarly(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): StopEarlyResult<Infer<Set<ElementSchemaType>>> {
        if (!(value instanceof Set)) {
            return false;
        }

        const size = value.size;

        if (size > this._maxSize || size < this._minSize) {
            return false;
        }

        const schema = this._element;

        if (!schema._canChangeInput()) {
            for (const childValue of value) {
                if (!schema._is(childValue, _depth, _maxDepth)) {
                    return false;
                }
            }

            return undefined;
        }

        let newSet: Set<unknown> | undefined;
        let i = 0;
        for (const childValue of value) {
            const result = schema._parseStopEarly(childValue, _depth, _maxDepth);
            if (result === undefined) {
                newSet?.add(childValue);
            } else if (result === false) {
                return false;
            } else {
                if (!newSet) {
                    newSet = new Set<unknown>();
                    let j = 0;
                    for (const prev of value) {
                        if (j >= i) {
                            break;
                        }
                        newSet.add(prev);
                        j++;
                    }
                }
                newSet.add(result.value);
            }
            i++;
            // A changed element can duplicate another element. This check is in the loop, so the walk stops at the duplicate.
            if (newSet !== undefined && newSet.size !== i) {
                return false;
            }
        }

        if (newSet) {
            return { ok: true, value: newSet as Infer<Set<ElementSchemaType>> };
        }

        return undefined;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (!(value instanceof Set)) {
            return false;
        }

        const size = value.size;

        if (size > this._maxSize) {
            return false;
        }

        if (size < this._minSize) {
            return false;
        }

        const schema = this._element;
        const canChangeElement = schema._canChangeInput();
        // Checking and then parsing would run the callbacks inside twice, and through a lazy schema would check each
        // level of recursion once for every level above it, so parsing answers alone.
        if (canChangeElement && (schema._containsCallback() || schema._containsLazy())) {
            return this._parsesWithoutDuplicates(value, _depth, _maxDepth);
        }

        for (const childValue of value) {
            if (!schema._is(childValue, _depth, _maxDepth)) {
                return false;
            }
        }

        if (!canChangeElement) {
            return true;
        }

        if (schema instanceof DefaultSchema && schema._changesOnlyUndefined()) {
            return !schema._fillDuplicates(value);
        }

        // Changed elements can duplicate each other, which only _parse can see.
        return super._is(value, _depth, _maxDepth);
    }
    // Changed elements can duplicate each other, so each element is judged by the value parsing changes it to.
    private _parsesWithoutDuplicates(value: Set<unknown>, _depth: number, _maxDepth: number): boolean {
        const schema = this._element;
        const seen = new Set<unknown>();
        let count = 0;
        for (const childValue of value) {
            const result = schema._parseStopEarly(childValue, _depth, _maxDepth);
            if (result === false) {
                return false;
            }

            seen.add(result === undefined ? childValue : result.value);
            count++;
            if (seen.size !== count) {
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
    min(size: number): SetSchema<ElementSchemaType> {
        if (!Number.isInteger(size) || size < 0) {
            throw new Error('Size must be a non-negative integer.');
        }
        if (size > this._maxSize) {
            throw new Error('Minimum size must not exceed maximum size.');
        }

        const cloned = this._clone();
        cloned._minSize = size;

        return cloned;
    }
    max(size: number): SetSchema<ElementSchemaType> {
        if (!Number.isInteger(size) || size < 0) {
            throw new Error('Size must be a non-negative integer.');
        }
        if (size < this._minSize) {
            throw new Error('Minimum size must not exceed maximum size.');
        }

        const cloned = this._clone();
        cloned._maxSize = size;

        return cloned;
    }
    size(size: number): SetSchema<ElementSchemaType> {
        if (!Number.isInteger(size) || size < 0) {
            throw new Error('Size must be a non-negative integer.');
        }

        const cloned = this._clone();
        cloned._minSize = size;
        cloned._maxSize = size;

        return cloned;
    }
}

/**
 * [Set](https://paseri.dev/reference/schema/collections/set/) schema.
 */
const set = /* @__PURE__ */ <ElementSchemaType extends AnySchemaType>(
    ...args: ConstructorParameters<typeof SetSchema<ElementSchemaType>>
): SetSchema<ElementSchemaType> => new SetSchema(...args);

export { SetSchema, set };
