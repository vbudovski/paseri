import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { unchanged } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { acceptsOnly, valueClasses } from '../value-classes.ts';

type BooleanSpec = { readonly kind: 'boolean' };

const booleanKind: KindModule<BooleanSpec> = {
    specs: () => fc.constant({ kind: 'boolean' }),
    children: () => [],
    build: () => p.boolean(),
    arbitraryInput: () => fc.boolean(),
    acceptedClasses: () => ['boolean'],
    validInput: () => unchanged(valueClasses.boolean.sample),
    verdicts: [{ spec: { kind: 'boolean' }, verdicts: acceptsOnly(['boolean']) }],
};

export { type BooleanSpec, booleanKind };
