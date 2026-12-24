import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { unchanged } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { validNumbers } from '../value-classes.ts';

type DefaultSpec = { readonly kind: 'default' };

const defaultKind: KindModule<DefaultSpec> = {
    specs: () => fc.constant({ kind: 'default' }),
    children: () => [],
    build: () => p.number().optional().default(0),
    arbitraryInput: () => fc.constantFrom<unknown>(undefined, 0, 1, 'a', Number.NaN),
    acceptedClasses: () => [...validNumbers, 'undefined'],
    validInput: () => fc.oneof(fc.constant({ input: undefined, output: 0 }), unchanged(fc.double({ noNaN: true }))),
    whenAbsent: () => ({ filled: true, value: 0 }),
    verdicts: [],
};

export { type DefaultSpec, defaultKind };
