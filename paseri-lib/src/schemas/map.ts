import type { Infer } from '../infer.ts';
import { addIssue, issueCodes, type LeafNode, type TreeNode } from '../issue.ts';
import { type InternalParseResult, isParseSuccess, type StopEarlyResult } from '../result.ts';
import type { AnySchemaType } from './schema.ts';
import { DefaultSchema, Schema } from './schema.ts';

class MapSchema<
    ElementKeySchemaType extends AnySchemaType,
    ElementValueSchemaType extends AnySchemaType,
> extends Schema<Infer<Map<ElementKeySchemaType, ElementValueSchemaType>>> {
    private readonly _element: [ElementKeySchemaType, ElementValueSchemaType];
    private _minSize = 0;
    private _maxSize = Number.POSITIVE_INFINITY;

    private readonly issues = {
        INVALID_TYPE: { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'Map' },
        TOO_LONG: { type: 'leaf', code: issueCodes.TOO_LONG },
        TOO_SHORT: { type: 'leaf', code: issueCodes.TOO_SHORT },
        DUPLICATE_KEY: { type: 'leaf', code: issueCodes.DUPLICATE_KEY },
    } as const satisfies Record<string, LeafNode>;

    constructor(...element: [ElementKeySchemaType, ElementValueSchemaType]) {
        super();

        this._element = element;
    }
    protected _clone(): MapSchema<ElementKeySchemaType, ElementValueSchemaType> {
        const cloned = new MapSchema(...this._element);
        cloned._minSize = this._minSize;
        cloned._maxSize = this._maxSize;

        return cloned;
    }
    _parse(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): InternalParseResult<Infer<Map<ElementKeySchemaType, ElementValueSchemaType>>> {
        if (!(value instanceof Map)) {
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

        const [elementKeySchema, elementValueSchema] = this._element;

        let issue: TreeNode | undefined;
        let newMap: Map<unknown, unknown> | undefined;
        let i = 0;
        for (const [childKey, childValue] of value) {
            let childIssue: TreeNode | undefined;
            let modifiedKey: unknown = childKey;
            let modifiedValue: unknown = childValue;
            let entryModified = false;

            let issueOrSuccess = elementKeySchema._parse(childKey, _depth, _maxDepth);
            if (issueOrSuccess === undefined) {
                // Key unmodified.
            } else if (isParseSuccess(issueOrSuccess)) {
                entryModified = true;
                modifiedKey = issueOrSuccess.value;
            } else {
                childIssue = addIssue(childIssue, { type: 'nest', key: 0, child: issueOrSuccess });
            }

            issueOrSuccess = elementValueSchema._parse(childValue, _depth, _maxDepth);
            if (issueOrSuccess === undefined) {
                // Value unmodified.
            } else if (isParseSuccess(issueOrSuccess)) {
                entryModified = true;
                modifiedValue = issueOrSuccess.value;
            } else {
                childIssue = addIssue(childIssue, { type: 'nest', key: 1, child: issueOrSuccess });
            }

            if (childIssue !== undefined) {
                newMap?.set(childKey, childValue);
                issue = addIssue(issue, { type: 'nest', key: i, child: childIssue });
            } else if (entryModified) {
                if (!newMap) {
                    newMap = new Map<unknown, unknown>();
                    let j = 0;
                    for (const [prevKey, prevValue] of value) {
                        if (j >= i) {
                            break;
                        }
                        newMap.set(prevKey, prevValue);
                        j++;
                    }
                }
                newMap.set(modifiedKey, modifiedValue);
            } else {
                newMap?.set(childKey, childValue);
            }

            i++;
        }

        if (issue) {
            return issue;
        }

        if (newMap) {
            if (newMap.size !== i) {
                return this.issues.DUPLICATE_KEY;
            }

            if (newMap.size < minSize) {
                return this.issues.TOO_SHORT;
            }

            return { ok: true, value: newMap as Infer<Map<ElementKeySchemaType, ElementValueSchemaType>> };
        }

        return undefined;
    }
    override _parseStopEarly(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): StopEarlyResult<Infer<Map<ElementKeySchemaType, ElementValueSchemaType>>> {
        if (!this._canChangeInput()) {
            return this._is(value, _depth, _maxDepth) ? undefined : false;
        }

        if (!(value instanceof Map)) {
            return false;
        }

        const size = value.size;

        if (size > this._maxSize || size < this._minSize) {
            return false;
        }

        const [elementKeySchema, elementValueSchema] = this._element;

        let newMap: Map<unknown, unknown> | undefined;
        let i = 0;
        for (const [childKey, childValue] of value) {
            const keyResult = elementKeySchema._parseStopEarly(childKey, _depth, _maxDepth);
            if (keyResult === false) {
                return false;
            }
            const valueResult = elementValueSchema._parseStopEarly(childValue, _depth, _maxDepth);
            if (valueResult === false) {
                return false;
            }

            if (keyResult === undefined && valueResult === undefined) {
                newMap?.set(childKey, childValue);
            } else {
                if (!newMap) {
                    newMap = new Map<unknown, unknown>();
                    let j = 0;
                    for (const [prevKey, prevValue] of value) {
                        if (j >= i) {
                            break;
                        }
                        newMap.set(prevKey, prevValue);
                        j++;
                    }
                }
                newMap.set(
                    keyResult === undefined ? childKey : keyResult.value,
                    valueResult === undefined ? childValue : valueResult.value,
                );
            }
            i++;
            // A changed key can duplicate another key. This check is in the loop, so the walk stops at the duplicate.
            if (newMap !== undefined && newMap.size !== i) {
                return false;
            }
        }

        if (newMap) {
            return { ok: true, value: newMap as Infer<Map<ElementKeySchemaType, ElementValueSchemaType>> };
        }

        return undefined;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (!(value instanceof Map)) {
            return false;
        }

        const size = value.size;

        if (size > this._maxSize) {
            return false;
        }

        if (size < this._minSize) {
            return false;
        }

        const [elementKeySchema, elementValueSchema] = this._element;
        const canChangeKey = elementKeySchema._canChangeInput();
        // Checking and then parsing would run the callbacks inside twice, and through a lazy schema would check each
        // level of recursion once for every level above it, so parsing answers alone.
        if (canChangeKey && (this._containsCallback() || this._containsLazy())) {
            return this._parsesWithoutDuplicateKeys(value, _depth, _maxDepth);
        }

        for (const [childKey, childValue] of value) {
            if (!elementKeySchema._is(childKey, _depth, _maxDepth)) {
                return false;
            }

            if (!elementValueSchema._is(childValue, _depth, _maxDepth)) {
                return false;
            }
        }

        if (!canChangeKey) {
            return true;
        }

        if (elementKeySchema instanceof DefaultSchema && elementKeySchema._changesOnlyUndefined()) {
            return !elementKeySchema._fillDuplicates(value);
        }

        // Changed keys can duplicate each other, which only _parse can see.
        return super._is(value, _depth, _maxDepth);
    }
    // Changed keys can duplicate each other, so each key is judged by the value parsing changes it to.
    private _parsesWithoutDuplicateKeys(value: Map<unknown, unknown>, _depth: number, _maxDepth: number): boolean {
        const [elementKeySchema, elementValueSchema] = this._element;
        const seenKeys = new Set<unknown>();
        let count = 0;
        for (const [childKey, childValue] of value) {
            const keyResult = elementKeySchema._parseStopEarly(childKey, _depth, _maxDepth);
            if (keyResult === false) {
                return false;
            }

            if (!elementValueSchema._is(childValue, _depth, _maxDepth)) {
                return false;
            }

            seenKeys.add(keyResult === undefined ? childKey : keyResult.value);
            count++;
            if (seenKeys.size !== count) {
                return false;
            }
        }

        return true;
    }
    protected override _computeCanChangeInput(visiting: Set<Schema<unknown>>): boolean {
        const [elementKeySchema, elementValueSchema] = this._element;

        return elementKeySchema._canChangeInput(visiting) || elementValueSchema._canChangeInput(visiting);
    }
    protected override _computeContainsCallback(visiting: Set<Schema<unknown>>): boolean {
        const [elementKeySchema, elementValueSchema] = this._element;

        return elementKeySchema._containsCallback(visiting) || elementValueSchema._containsCallback(visiting);
    }
    protected override _computeContainsLazy(): boolean {
        const [elementKeySchema, elementValueSchema] = this._element;

        return elementKeySchema._containsLazy() || elementValueSchema._containsLazy();
    }
    min(size: number): MapSchema<ElementKeySchemaType, ElementValueSchemaType> {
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
    max(size: number): MapSchema<ElementKeySchemaType, ElementValueSchemaType> {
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
    size(size: number): MapSchema<ElementKeySchemaType, ElementValueSchemaType> {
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
 * [Map](https://paseri.dev/reference/schema/collections/map/) schema.
 */
const map = /* @__PURE__ */ <ElementKeySchemaType extends AnySchemaType, ElementValueSchemaType extends AnySchemaType>(
    ...args: ConstructorParameters<typeof MapSchema<ElementKeySchemaType, ElementValueSchemaType>>
): MapSchema<ElementKeySchemaType, ElementValueSchemaType> => new MapSchema(...args);

export { MapSchema, map };
