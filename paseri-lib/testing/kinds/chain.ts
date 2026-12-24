import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { faults } from '../built.ts';
import type { BuiltValue, KindModule } from '../kind.ts';
import { validNumbers } from '../value-classes.ts';

type ChainSpec = { readonly kind: 'chain' };

const converted: fc.Arbitrary<BuiltValue> = fc
    .double({ noNaN: true })
    .filter((value) => value !== 3)
    .map((value) => ({ input: value, output: String(value) }));

const chainKind: KindModule<ChainSpec> = {
    specs: () => fc.constant({ kind: 'chain' }),
    children: () => [],
    build: () => p.number().chain(p.string(), (value) => (value === 3 ? p.err('not_converted') : p.ok(String(value)))),
    arbitraryInput: () => fc.constantFrom<unknown>(0, 1, 2.5, 3, 'a', Number.NaN),
    acceptedClasses: () => validNumbers,
    validInput: () => converted,
    faultyInput: () => faults(fc.constant(3), 'not_converted'),
    verdicts: [],
};

export { type ChainSpec, chainKind };
