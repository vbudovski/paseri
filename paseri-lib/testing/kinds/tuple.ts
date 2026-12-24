import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { eitherOf, listOf, nestedMessages } from '../built.ts';
import type { BuiltValue, Fault, KindModule, Members, Spec } from '../kind.ts';

type TupleSpec = { readonly kind: 'tuple'; readonly elements: readonly Spec[] };

const lengthChanges: readonly ((elements: unknown[]) => unknown[])[] = [
    (elements) => elements,
    (elements) => [...elements, 1],
    (elements) => elements.slice(0, -1),
];

/** A placeholder for a faulty element. */
const noValue: BuiltValue = { input: undefined, output: undefined };

const tupleKind: KindModule<TupleSpec> = {
    specs: (children) =>
        fc.array(children.withObjects, { minLength: 1, maxLength: 3 }).map((elements) => ({ kind: 'tuple', elements })),
    children: ({ elements }) => elements,
    build: ({ elements }, nested) => p.tuple(...(elements.map((element) => nested.build(element)) as Members)),
    arbitraryInput: ({ elements }, nested) =>
        fc
            .tuple(
                fc.tuple(...elements.map((element) => nested.arbitraryInput(element))),
                fc.constantFrom(...lengthChanges),
            )
            .map(([values, change]) => change(values)),
    acceptedClasses: () => ['array'],
    validInput: ({ elements }, nested) => {
        const values = elements.map((element) => nested.validInput(element)).filter((value) => value !== undefined);
        return values.length < elements.length ? undefined : fc.tuple(...values).map(listOf);
    },
    faultyInput: ({ elements }, nested) => {
        const all = elements.map((element) => nested.validInput(element));
        const known = all.filter((value) => value !== undefined);
        const wrongLength =
            known.length < elements.length
                ? undefined
                : fc.tuple(fc.tuple(...known), fc.boolean()).map(([values, extra]) => {
                      const inputs = values.map(({ input }) => input);
                      return {
                          input: extra ? [...inputs, 1] : inputs.slice(0, -1),
                          messages: [{ path: [], message: extra ? 'too_long' : 'too_short' }],
                      };
                  });
        const elementFaults = elements.map((element, index) => {
            const others = known.length === elements.length ? known : all.toSpliced(index, 1, fc.constant(noValue));
            const drawable = others.filter((value) => value !== undefined);
            if (drawable.length < elements.length) {
                return undefined;
            }
            return nested.faultyInput(element)?.chain((fault) =>
                fc.tuple(...drawable).map((values) => ({
                    input: values.map(({ input }) => input).toSpliced(index, 1, fault.input),
                    messages: nestedMessages(fault, index),
                })),
            );
        });
        return eitherOf<Fault>(wrongLength, ...elementFaults);
    },
    verdicts: [],
};

export { type TupleSpec, tupleKind };
