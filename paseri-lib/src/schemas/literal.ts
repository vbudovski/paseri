import type { IsLiteral, IsUnion } from 'type-fest';
import { issueCodes, type LeafNode } from '../issue.ts';
import type { InternalParseResult } from '../result.ts';
import { primitiveToString } from '../utils.ts';
import { Schema } from './schema.ts';

type LiteralType = string | number | bigint | boolean;

// `IsLiteral` is also true for a union of literals, such as a whole enum, but the schema holds one runtime value.
type SingleLiteral<T> = IsLiteral<T> extends true ? (IsUnion<T> extends true ? never : T) : never;

class LiteralSchema<OutputType extends LiteralType> extends Schema<OutputType> {
    private readonly _value: OutputType;

    private readonly issues;

    constructor(value: SingleLiteral<OutputType>) {
        super();

        this._value = value;

        this.issues = {
            INVALID_VALUE: {
                type: 'leaf',
                code: issueCodes.INVALID_VALUE,
                expected: primitiveToString(value),
            },
        } as const satisfies Record<string, LeafNode>;
    }
    protected _clone(): LiteralSchema<OutputType> {
        return new LiteralSchema(this._value as SingleLiteral<OutputType>);
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<OutputType> {
        if (value === this._value) {
            return undefined;
        }
        if (typeof this._value === 'number' && Number.isNaN(this._value) && Number.isNaN(value)) {
            return undefined;
        }
        return this.issues.INVALID_VALUE;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (value === this._value) {
            return true;
        }
        if (typeof this._value === 'number' && Number.isNaN(this._value) && Number.isNaN(value)) {
            return true;
        }
        return false;
    }
    override _canChangeInput(): boolean {
        return false;
    }
    override _containsCallback(): boolean {
        return false;
    }
    get value(): OutputType {
        return this._value;
    }
}

/**
 * [Literal](https://paseri.dev/reference/schema/others/literal/) schema.
 */
const literal = /* @__PURE__ */ <OutputType extends LiteralType>(
    ...args: ConstructorParameters<typeof LiteralSchema<OutputType>>
): LiteralSchema<OutputType> => new LiteralSchema(...args);

export { LiteralSchema, literal };
