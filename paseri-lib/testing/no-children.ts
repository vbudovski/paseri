import fc from 'fast-check';
import type { ChildSpecs, Spec } from './kind.ts';

const never: fc.Arbitrary<Spec> = fc.constant({ kind: 'never' });

const noChildren: ChildSpecs = { any: never, withObjects: never, withDefaults: never, flat: never };

export { noChildren };
