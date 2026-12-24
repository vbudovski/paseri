import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { junk } from '../junk.ts';
import type { KindModule } from '../kind.ts';
import { acceptsOnly } from '../value-classes.ts';

type NeverSpec = { readonly kind: 'never' };

const neverKind: KindModule<NeverSpec> = {
    specs: () => fc.constant({ kind: 'never' }),
    children: () => [],
    build: () => p.never(),
    arbitraryInput: () => junk,
    acceptedClasses: () => [],
    validInput: () => undefined,
    verdicts: [{ spec: { kind: 'never' }, verdicts: acceptsOnly([]) }],
};

export { type NeverSpec, neverKind };
