import type { InternalParseResult } from '../result.ts';
import { Schema } from './schema.ts';

class UnknownSchema extends Schema<unknown> {
    protected _clone(): UnknownSchema {
        return new UnknownSchema();
    }
    _parse(_value: unknown): InternalParseResult<unknown> {
        return undefined;
    }
    override _is(_value: unknown): boolean {
        return true;
    }
    override _canChangeInput(): boolean {
        return false;
    }
    override _containsCallback(): boolean {
        return false;
    }
}

const singleton = /* @__PURE__ */ new UnknownSchema();

/**
 * [Unknown](https://paseri.dev/reference/schema/others/unknown/) schema.
 */
const unknown = /* @__PURE__ */ (): UnknownSchema => singleton;

export { UnknownSchema, unknown };
