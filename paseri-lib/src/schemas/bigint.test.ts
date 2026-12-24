import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';

// Each bound is exercised over a generated (bound, value) pair, deriving the expected outcome from the same
// comparison the schema uses. bigint comparisons are exact, so the derived predicate never disagrees with the
// schema, and negatives fall out of the generator without separate cases.
const boundChecks: readonly {
    readonly name: 'gte' | 'gt' | 'lte' | 'lt';
    readonly apply: (schema: ReturnType<typeof p.bigint>, bound: bigint) => ReturnType<typeof p.bigint>;
    readonly accepts: (value: bigint, bound: bigint) => boolean;
    readonly code: 'too_small' | 'too_large';
}[] = [
    {
        name: 'gte',
        apply: (schema, bound) => schema.gte(bound),
        accepts: (value, bound) => value >= bound,
        code: 'too_small',
    },
    {
        name: 'gt',
        apply: (schema, bound) => schema.gt(bound),
        accepts: (value, bound) => value > bound,
        code: 'too_small',
    },
    {
        name: 'lte',
        apply: (schema, bound) => schema.lte(bound),
        accepts: (value, bound) => value <= bound,
        code: 'too_large',
    },
    {
        name: 'lt',
        apply: (schema, bound) => schema.lt(bound),
        accepts: (value, bound) => value < bound,
        code: 'too_large',
    },
];

for (const check of boundChecks) {
    describe(check.name, () => {
        it('accepts in-range and rejects out-of-range values for any bound', () => {
            fc.assert(
                fc.property(fc.bigInt(), fc.bigInt(), (bound, value) => {
                    const schema = check.apply(p.bigint(), bound);
                    const result = schema.safeParse(value);
                    if (check.accepts(value, bound)) {
                        if (result.ok) {
                            expectTypeOf(result.value).toEqualTypeOf<bigint>();
                            expect(result.value).toBe(value);
                        } else {
                            expect(result.ok).toBeTruthy();
                        }
                    } else {
                        if (!result.ok) {
                            expect(result.messages()).toEqual([{ path: [], message: check.code }]);
                        } else {
                            expect(result.ok).toBeFalsy();
                        }
                    }
                }),
            );
        });

        it('is immutable', () => {
            const original = p.bigint();
            const modified = check.apply(original, 3n);
            const outOfRange = check.accepts(2n, 3n) ? 4n : 2n;
            expect(original.safeParse(outOfRange).ok).toBe(true);
            expect(modified.safeParse(outOfRange).ok).toBe(false);
        });
    });
}

it('infers the output type', () => {
    expectTypeOf(p.bigint().parse).returns.toEqualTypeOf<bigint>();
    expectTypeOf(p.bigint().optional().parse).returns.toEqualTypeOf<bigint | undefined>();
    expectTypeOf(p.bigint().nullable().parse).returns.toEqualTypeOf<bigint | null>();
});

describe('contradictory bounds', () => {
    it('throws when the lower bound exceeds the upper bound', () => {
        expect(() => p.bigint().gte(5n).lte(3n)).toThrow('Lower bound must not exceed upper bound.');
        expect(() => p.bigint().lte(3n).gte(5n)).toThrow('Lower bound must not exceed upper bound.');
        expect(() => p.bigint().gt(5n).lt(5n)).toThrow('Lower bound must not exceed upper bound.');
        expect(() => p.bigint().gte(5n).lt(5n)).toThrow('Lower bound must not exceed upper bound.');
    });

    it('allows a single satisfiable value', () => {
        expect(() => p.bigint().gte(5n).lte(5n)).not.toThrow();
    });
});
