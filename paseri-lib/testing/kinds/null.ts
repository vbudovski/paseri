import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { unchanged } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { acceptsOnly, valueClasses } from '../value-classes.ts';

type NullSpec = { readonly kind: 'null' };

const nullKind: KindModule<NullSpec> = {
    specs: () => fc.constant({ kind: 'null' }),
    children: () => [],
    build: () => p.null(),
    arbitraryInput: () => fc.constant(null),
    acceptedClasses: () => ['null'],
    validInput: () => unchanged(valueClasses.null.sample),
    verdicts: [{ spec: { kind: 'null' }, verdicts: acceptsOnly(['null'], 'invalid_value') }],
};

export { type NullSpec, nullKind };
