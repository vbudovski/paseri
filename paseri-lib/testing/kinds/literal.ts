import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { faults, unchanged } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { classify } from '../value-classes.ts';

type LiteralValue = string | number | bigint | boolean;
type LiteralSpec = { readonly kind: 'literal'; readonly value: LiteralValue };

const infinities = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY] as const;

function nearMisses(value: LiteralValue): readonly LiteralValue[] {
    const others: readonly LiteralValue[] = [String(value), 'a', 'B', 2, 2n, false];
    return others.filter((other) => other !== value);
}

const literalKind: KindModule<LiteralSpec> = {
    specs: () =>
        fc
            .constantFrom<LiteralValue>('A', 'b', 3, 0, -0, Number.NaN, 1n, true, ...infinities)
            .map((value) => ({ kind: 'literal', value })),
    children: () => [],
    // `literal` needs an argument of one literal type. A random value does not have such a type.
    build: ({ value }) => p.literal(value as never),
    arbitraryInput: ({ value }) => fc.constantFrom<unknown>(value, Number.NaN, -0, 0, 'a', true),
    // The two zeros are equal with `===`, so each literal accepts both.
    acceptedClasses: ({ value }) => (value === 0 ? ['safeInteger', 'negativeZero'] : [classify(value)]),
    validInput: ({ value }) => unchanged(fc.constant(value)),
    faultyInput: ({ value }) => faults(fc.constantFrom(...nearMisses(value)), 'invalid_value'),
    rejections: () => ['invalid_value'],
    verdicts: [],
};

export { type LiteralSpec, literalKind, nearMisses };
