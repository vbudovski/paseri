import { issueCodes, type LeafNode } from '../issue.ts';
import type { InternalParseResult } from '../result.ts';
import { Schema } from './schema.ts';

class UndefinedSchema extends Schema<undefined> {
    private readonly issues = {
        INVALID_VALUE: { type: 'leaf', code: issueCodes.INVALID_VALUE, expected: 'undefined' },
    } as const satisfies Record<string, LeafNode>;

    protected _clone(): UndefinedSchema {
        return new UndefinedSchema();
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<undefined> {
        if (value !== undefined) {
            return this.issues.INVALID_VALUE;
        }

        return undefined;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (value !== undefined) {
            return false;
        }

        return true;
    }
    override _canChangeInput(): boolean {
        return false;
    }
    override _containsCallback(): boolean {
        return false;
    }
}

const singleton = /* @__PURE__ */ new UndefinedSchema();

/**
 * [Undefined](https://paseri.dev/reference/schema/primitives/undefined/) schema.
 */
// `undefined` is a reserved word.
const undefined_ = /* @__PURE__ */ (): UndefinedSchema => singleton;

export { UndefinedSchema, undefined_ };
