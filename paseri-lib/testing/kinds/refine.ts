import fc from 'fast-check';
import { eitherOf, onlyWhere } from '../built.ts';
import type { AnySchema, BuiltValue, Fault, KindModule, Spec } from '../kind.ts';

type RefineSpec = { readonly kind: 'refine'; readonly inner: Spec; readonly countsKeys?: true };

function isAllowed({ output }: BuiltValue): boolean {
    return output !== 3 && output !== 'b' && output !== null && output !== true;
}

/** Rejects an object with an even number of keys. A removed key or a filled default thus changes the result. */
function refinedByKeys(schema: AnySchema): AnySchema {
    return schema.refine(
        (value) => typeof value !== 'object' || value === null || Object.keys(value).length % 2 === 1,
        { code: 'vetoed' },
    );
}

function hasAllowedKeys({ output }: BuiltValue): boolean {
    return typeof output !== 'object' || output === null || Object.keys(output).length % 2 === 1;
}

function vetoed(
    values: fc.Arbitrary<BuiltValue> | undefined,
    passes: (value: BuiltValue) => boolean,
): fc.Arbitrary<Fault> | undefined {
    return onlyWhere(values, (value) => !passes(value))?.map(({ input }) => ({
        input,
        messages: [{ path: [], message: 'vetoed' }],
    }));
}

function ruleOf({ countsKeys }: RefineSpec): (value: BuiltValue) => boolean {
    return countsKeys ? hasAllowedKeys : isAllowed;
}

const refineKind: KindModule<RefineSpec> = {
    specs: (children) =>
        fc.oneof(
            children.withObjects.map((inner): RefineSpec => ({ kind: 'refine', inner })),
            children.withObjects.map((inner): RefineSpec => ({ kind: 'refine', inner, countsKeys: true })),
        ),
    children: ({ inner }) => [inner],
    build: ({ inner, countsKeys }, nested) => {
        const schema = nested.build(inner);
        if (countsKeys) {
            return refinedByKeys(schema);
        }
        return schema.refine((value) => value !== 3 && value !== 'b' && value !== null && value !== true, {
            code: 'vetoed',
        });
    },
    arbitraryInput: ({ inner }, nested) => nested.arbitraryInput(inner),
    acceptedClasses: ({ inner }, nested) => nested.acceptedClasses(inner),
    validInput: (spec, nested) => onlyWhere(nested.validInput(spec.inner), ruleOf(spec)),
    // A default still applies inside a wrapper, so it fills an absent key.
    whenAbsent: (spec, nested) => {
        const absent = nested.whenAbsent(spec.inner);
        if (absent?.filled && !ruleOf(spec)({ input: undefined, output: absent.value })) {
            return undefined;
        }
        return absent;
    },
    faultyInput: (spec, nested) =>
        eitherOf(nested.faultyInput(spec.inner), vetoed(nested.validInput(spec.inner), ruleOf(spec))),
    rejections: ({ inner }, name, nested) => nested.rejections(inner, name),
    verdicts: [],
};

export { hasAllowedKeys, type RefineSpec, refinedByKeys, refineKind, vetoed };
