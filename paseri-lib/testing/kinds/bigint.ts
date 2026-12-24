import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { faults, unchanged } from '../built.ts';
import type { AnySchema, KindModule } from '../kind.ts';
import { acceptsOnly } from '../value-classes.ts';

type Comparison = 'gt' | 'gte' | 'lt' | 'lte';
type BigintSpec =
    | { readonly kind: 'bigint'; readonly check: 'none' }
    | { readonly kind: 'bigint'; readonly check: Comparison; readonly bound: bigint };

const comparisons: Record<
    Comparison,
    {
        readonly schema: (bound: bigint) => AnySchema;
        readonly accepts: (value: bigint, bound: bigint) => boolean;
        readonly code: string;
    }
> = {
    gt: { schema: (bound) => p.bigint().gt(bound), accepts: (value, bound) => value > bound, code: 'too_small' },
    gte: { schema: (bound) => p.bigint().gte(bound), accepts: (value, bound) => value >= bound, code: 'too_small' },
    lt: { schema: (bound) => p.bigint().lt(bound), accepts: (value, bound) => value < bound, code: 'too_large' },
    lte: { schema: (bound) => p.bigint().lte(bound), accepts: (value, bound) => value <= bound, code: 'too_large' },
};

/** A wrong comparison shows only on the bound, and a random bigint is almost never there. */
function around(bound: bigint): fc.Arbitrary<bigint> {
    return fc.oneof(
        fc.constantFrom(bound, bound - 1n, bound + 1n),
        fc.bigInt({ max: bound }),
        fc.bigInt({ min: bound }),
    );
}

const bigintKind: KindModule<BigintSpec> = {
    specs: () =>
        fc.oneof(
            { weight: 1, arbitrary: fc.constant<BigintSpec>({ kind: 'bigint', check: 'none' }) },
            {
                weight: 4,
                arbitrary: fc.record({
                    kind: fc.constant('bigint' as const),
                    check: fc.constantFrom(...(Object.keys(comparisons) as Comparison[])),
                    bound: fc.bigInt(),
                }),
            },
        ),
    children: () => [],
    build: (spec) => (spec.check === 'none' ? p.bigint() : comparisons[spec.check].schema(spec.bound)),
    arbitraryInput: () => fc.constantFrom(0n, 1n, -1n),
    acceptedClasses: () => ['bigint'],
    validInput: (spec) =>
        unchanged(
            spec.check === 'none'
                ? fc.bigInt()
                : around(spec.bound).filter((value) => comparisons[spec.check].accepts(value, spec.bound)),
        ),
    faultyInput: (spec) =>
        spec.check === 'none'
            ? undefined
            : faults(
                  around(spec.bound).filter((value) => !comparisons[spec.check].accepts(value, spec.bound)),
                  comparisons[spec.check].code,
              ),
    verdicts: [{ spec: { kind: 'bigint', check: 'none' }, verdicts: acceptsOnly(['bigint']) }],
};

export { type BigintSpec, bigintKind };
