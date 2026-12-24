import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { unchanged } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { acceptsOnly, valueClasses } from '../value-classes.ts';

type UndefinedSpec = { readonly kind: 'undefined' };

const undefinedKind: KindModule<UndefinedSpec> = {
    specs: () => fc.constant({ kind: 'undefined' }),
    children: () => [],
    build: () => p.undefined(),
    arbitraryInput: () => fc.constant(undefined),
    acceptedClasses: () => ['undefined'],
    validInput: () => unchanged(valueClasses.undefined.sample),
    verdicts: [{ spec: { kind: 'undefined' }, verdicts: acceptsOnly(['undefined'], 'invalid_value') }],
};

export { type UndefinedSpec, undefinedKind };
