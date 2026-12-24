import fc from 'fast-check';
import { alsoAccepting, onlyWhere } from '../built.ts';
import type { KindModule, Spec } from '../kind.ts';

type NullableSpec = { readonly kind: 'nullable'; readonly inner: Spec };

const nullableKind: KindModule<NullableSpec> = {
    specs: (children) => children.withObjects.map((inner) => ({ kind: 'nullable', inner })),
    children: ({ inner }) => [inner],
    build: ({ inner }, nested) => nested.build(inner).nullable(),
    arbitraryInput: ({ inner }, nested) => fc.oneof(fc.constant(null), nested.arbitraryInput(inner)),
    acceptedClasses: ({ inner }, nested) => [...nested.acceptedClasses(inner), 'null'],
    validInput: ({ inner }, nested) => alsoAccepting(null, nested.validInput(inner)),
    whenAbsent: ({ inner }, nested) => nested.whenAbsent(inner),
    faultyInput: ({ inner }, nested) => onlyWhere(nested.faultyInput(inner), ({ input }) => input !== null),
    rejections: ({ inner }, name, nested) => nested.rejections(inner, name),
    verdicts: [],
};

export { type NullableSpec, nullableKind };
