import type { Infer } from '../infer.ts';
import { addIssue, issueCodes, type LeafNode, type TreeNode } from '../issue.ts';
import { type InternalParseResult, isParseSuccess, type StopEarlyResult } from '../result.ts';
import { defineProtoProperty, isPlainObject } from '../utils.ts';
import { type AnySchemaType, Schema } from './schema.ts';

class RecordSchema<ElementSchemaType extends AnySchemaType> extends Schema<Infer<Record<string, ElementSchemaType>>> {
    private readonly _element: ElementSchemaType;

    private readonly issues = {
        INVALID_TYPE: { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'Record' },
    } as const satisfies Record<string, LeafNode>;

    constructor(element: ElementSchemaType) {
        super();

        this._element = element;
    }
    protected _clone(): RecordSchema<ElementSchemaType> {
        return new RecordSchema(this._element);
    }
    _parse(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): InternalParseResult<Infer<Record<string, ElementSchemaType>>> {
        if (!isPlainObject(value)) {
            return this.issues.INVALID_TYPE;
        }

        const schema = this._element;

        let issue: TreeNode | undefined;
        let modifiedValues: Record<PropertyKey, unknown> | undefined;
        for (const key in value) {
            const childValue = value[key];
            const issueOrSuccess = schema._parse(childValue, _depth, _maxDepth);
            if (issueOrSuccess === undefined) {
                continue;
            }

            if (isParseSuccess(issueOrSuccess)) {
                if (!modifiedValues) {
                    modifiedValues = {};
                }
                if (key === '__proto__') {
                    defineProtoProperty(modifiedValues, issueOrSuccess.value);
                } else {
                    modifiedValues[key] = issueOrSuccess.value;
                }
            } else {
                issue = addIssue(issue, { type: 'nest', key, child: issueOrSuccess });
            }
        }

        if (issue) {
            return issue;
        }

        if (modifiedValues) {
            return {
                ok: true,
                value: { ...value, ...modifiedValues } as Infer<Record<string, ElementSchemaType>>,
            };
        }

        return undefined;
    }
    override _parseStopEarly(
        value: unknown,
        _depth: number,
        _maxDepth: number,
    ): StopEarlyResult<Infer<Record<string, ElementSchemaType>>> {
        if (!isPlainObject(value)) {
            return false;
        }

        const schema = this._element;

        if (!schema._canChangeInput()) {
            for (const key in value) {
                if (!schema._is(value[key], _depth, _maxDepth)) {
                    return false;
                }
            }

            return undefined;
        }

        let modifiedValues: Record<PropertyKey, unknown> | undefined;
        for (const key in value) {
            const result = schema._parseStopEarly(value[key], _depth, _maxDepth);
            if (result === undefined) {
                continue;
            }
            if (result === false) {
                return false;
            }

            if (!modifiedValues) {
                modifiedValues = {};
            }
            if (key === '__proto__') {
                defineProtoProperty(modifiedValues, result.value);
            } else {
                modifiedValues[key] = result.value;
            }
        }

        if (modifiedValues) {
            return {
                ok: true,
                value: { ...value, ...modifiedValues } as Infer<Record<string, ElementSchemaType>>,
            };
        }

        return undefined;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (!isPlainObject(value)) {
            return false;
        }

        const schema = this._element;

        for (const key in value) {
            if (!schema._is(value[key], _depth, _maxDepth)) {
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
}

/**
 * [Record](https://paseri.dev/reference/schema/collections/record/) schema.
 */
const record = /* @__PURE__ */ <ElementSchemaType extends AnySchemaType>(
    ...args: ConstructorParameters<typeof RecordSchema<ElementSchemaType>>
): RecordSchema<ElementSchemaType> => new RecordSchema(...args);

export { RecordSchema, record };
