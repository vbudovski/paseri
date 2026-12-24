import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { eitherOf, faultyList, listOf, nestedMessages, validList, wrongSizeList } from '../built.ts';
import type { Fault, KindModule, Spec } from '../kind.ts';
import { type SizeCheck, sizeCheck } from '../sizes.ts';
import { acceptsOnly } from '../value-classes.ts';

type ArraySpec = { readonly kind: 'array'; readonly element: Spec; readonly check: SizeCheck };

const arrayKind: KindModule<ArraySpec> = {
    specs: (children) => fc.record({ kind: fc.constant('array'), element: children.withObjects, check: sizeCheck }),
    children: ({ element }) => [element],
    build: ({ element, check }, nested) => {
        const schema = p.array(nested.build(element));
        switch (check) {
            case 'none':
                return schema;
            case 'min':
                return schema.min(1);
            case 'max':
                return schema.max(2);
            case 'exact':
                return schema.length(2);
        }
    },
    arbitraryInput: ({ element }, nested) => fc.array(nested.arbitraryInput(element), { maxLength: 3 }),
    acceptedClasses: () => ['array'],
    validInput: ({ element, check }, nested) => validList(nested.validInput(element), check)?.map(listOf),
    faultyInput: ({ element, check }, nested) =>
        eitherOf<Fault>(
            faultyList(nested.faultyInput(element), nested.validInput(element), check, false)?.map(
                ({ inputs, index, fault }) => ({ input: inputs, messages: nestedMessages(fault, index) }),
            ),
            wrongSizeList(nested.validInput(element), check, false)?.map(({ inputs, message }) => ({
                input: inputs,
                messages: [{ path: [], message }],
            })),
        ),
    verdicts: [
        { spec: { kind: 'array', element: { kind: 'unknown' }, check: 'none' }, verdicts: acceptsOnly(['array']) },
    ],
};

export { type ArraySpec, arrayKind };
