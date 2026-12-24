import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { eitherOf, faults, faultyList, nestedMessages, validDistinctList, wrongSizeList } from '../built.ts';
import type { Fault, KindModule, Spec } from '../kind.ts';
import { type SizeCheck, sizeCheck } from '../sizes.ts';
import { acceptsOnly } from '../value-classes.ts';

type SetSpec = { readonly kind: 'set'; readonly element: Spec; readonly check: SizeCheck };

const setKind: KindModule<SetSpec> = {
    specs: (children) => fc.record({ kind: fc.constant('set'), element: children.withDefaults, check: sizeCheck }),
    children: ({ element }) => [element],
    build: ({ element, check }, nested) => {
        const schema = p.set(nested.build(element));
        switch (check) {
            case 'none':
                return schema;
            case 'min':
                return schema.min(1);
            case 'max':
                return schema.max(2);
            case 'exact':
                return schema.size(2);
        }
    },
    arbitraryInput: ({ element }, nested) =>
        fc.array(nested.arbitraryInput(element), { maxLength: 3 }).map((elements) => new Set(elements)),
    acceptedClasses: () => ['set'],
    validInput: ({ element, check }, nested) =>
        validDistinctList(nested.validInput(element), check)?.map((elements) => ({
            input: new Set(elements.map(({ input }) => input)),
            output: new Set(elements.map(({ output }) => output)),
        })),
    faultyInput: ({ element, check }, nested) => {
        const absent = nested.whenAbsent(element);
        return eitherOf<Fault>(
            faultyList(nested.faultyInput(element), nested.validInput(element), check, true)?.map(
                ({ inputs, index, fault }) => ({ input: new Set(inputs), messages: nestedMessages(fault, index) }),
            ),
            wrongSizeList(nested.validInput(element), check, true)?.map(({ inputs, message }) => ({
                input: new Set(inputs),
                messages: [{ path: [], message }],
            })),
            absent?.filled ? faults(fc.constant(new Set([undefined, absent.value])), 'duplicate_key') : undefined,
        );
    },
    verdicts: [{ spec: { kind: 'set', element: { kind: 'unknown' }, check: 'none' }, verdicts: acceptsOnly(['set']) }],
};

export { type SetSpec, setKind };
