import fc from 'fast-check';
import { alsoAccepting, onlyWhere } from '../built.ts';
import type { KindModule, Spec } from '../kind.ts';

type OptionalSpec = { readonly kind: 'optional'; readonly inner: Spec };

const optionalKind: KindModule<OptionalSpec> = {
    specs: (children) => children.withObjects.map((inner) => ({ kind: 'optional', inner })),
    children: ({ inner }) => [inner],
    build: ({ inner }, nested) => nested.build(inner).optional(),
    arbitraryInput: ({ inner }, nested) => fc.oneof(fc.constant(undefined), nested.arbitraryInput(inner)),
    acceptedClasses: ({ inner }, nested) => [...nested.acceptedClasses(inner), 'undefined'],
    validInput: ({ inner }, nested) => alsoAccepting(undefined, nested.validInput(inner)),
    whenAbsent: () => ({ filled: false }),
    faultyInput: ({ inner }, nested) => onlyWhere(nested.faultyInput(inner), ({ input }) => input !== undefined),
    rejections: ({ inner }, name, nested) => nested.rejections(inner, name),
    verdicts: [],
};

export { type OptionalSpec, optionalKind };
