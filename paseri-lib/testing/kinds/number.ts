import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { faults, unchanged } from '../built.ts';
import type { AnySchema, Fault, KindModule } from '../kind.ts';
import { acceptsOnly, validNumbers } from '../value-classes.ts';

type Comparison = 'gt' | 'gte' | 'lt' | 'lte';
type OtherCheck = 'none' | 'gte0Int' | 'finite' | 'safe';
type NumberSpec =
    | { readonly kind: 'number'; readonly check: OtherCheck }
    | { readonly kind: 'number'; readonly check: Comparison; readonly bound: number };

type NumberCheck = {
    readonly schema: AnySchema;
    readonly valid: fc.Arbitrary<number>;
    readonly faulty?: fc.Arbitrary<Fault>;
};

const checks: Record<OtherCheck, NumberCheck> = {
    none: { schema: p.number(), valid: fc.double({ noNaN: true }) },
    gte0Int: {
        schema: p.number().gte(0).int(),
        valid: fc.maxSafeNat(),
        faulty: fc.oneof(
            faults(fc.integer({ max: -1 }), 'too_small'),
            faults(
                fc.nat().map((value) => value + 0.5),
                'invalid_integer',
            ),
        ),
    },
    finite: {
        schema: p.number().finite(),
        valid: fc.double({ noNaN: true, noDefaultInfinity: true }),
        faulty: faults(fc.constantFrom(Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY), 'invalid_finite'),
    },
    safe: {
        schema: p.number().safe(),
        valid: fc.maxSafeInteger(),
        faulty: faults(fc.constantFrom(2 ** 53, -(2 ** 53), 0.5), 'invalid_safe_integer'),
    },
};

const comparisons: Record<
    Comparison,
    {
        readonly schema: (bound: number) => AnySchema;
        readonly accepts: (value: number, bound: number) => boolean;
        readonly code: string;
    }
> = {
    gt: { schema: (bound) => p.number().gt(bound), accepts: (value, bound) => value > bound, code: 'too_small' },
    gte: { schema: (bound) => p.number().gte(bound), accepts: (value, bound) => value >= bound, code: 'too_small' },
    lt: { schema: (bound) => p.number().lt(bound), accepts: (value, bound) => value < bound, code: 'too_large' },
    lte: { schema: (bound) => p.number().lte(bound), accepts: (value, bound) => value <= bound, code: 'too_large' },
};

/** A wrong comparison or a changed bound shows only on or near the bound. */
function around(bound: number): fc.Arbitrary<number> {
    return fc.oneof(
        fc.constantFrom(bound, bound - 0.25, bound + 0.25),
        fc.double({ noNaN: true, max: bound }),
        fc.double({ noNaN: true, min: bound }),
    );
}

function checkOf(spec: NumberSpec): NumberCheck {
    if (!('bound' in spec)) {
        return checks[spec.check];
    }
    const { schema, accepts, code } = comparisons[spec.check];
    const { bound } = spec;
    return {
        schema: schema(bound),
        valid: around(bound).filter((value) => accepts(value, bound)),
        faulty: faults(
            around(bound).filter((value) => !accepts(value, bound)),
            code,
        ),
    };
}

const bounds = fc.oneof(
    fc.integer({ min: -100, max: 100 }).map((value) => value / 4),
    fc.double({ noNaN: true, noDefaultInfinity: true }),
);

const numberKind: KindModule<NumberSpec> = {
    specs: () =>
        fc.oneof(
            fc
                .constantFrom(...(Object.keys(checks) as OtherCheck[]))
                .map((check): NumberSpec => ({ kind: 'number', check })),
            fc.record({
                kind: fc.constant('number' as const),
                check: fc.constantFrom(...(Object.keys(comparisons) as Comparison[])),
                bound: bounds,
            }),
        ),
    children: () => [],
    build: (spec) => checkOf(spec).schema,
    arbitraryInput: () => fc.constantFrom(0, -0, 1, -1, 2.5, 3, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY),
    acceptedClasses: () => validNumbers,
    validInput: (spec) => unchanged(checkOf(spec).valid),
    faultyInput: (spec) => checkOf(spec).faulty,
    // Both infinities are numbers. `finite()` rejects them.
    verdicts: [{ spec: { kind: 'number', check: 'none' }, verdicts: acceptsOnly(validNumbers) }],
};

export { type NumberSpec, numberKind };
