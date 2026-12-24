import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { nestedMessages, objectWith, unchanged } from '../built.ts';
import type { KindModule, Spec } from '../kind.ts';
import { objectInput } from '../object-input.ts';
import { acceptsOnly } from '../value-classes.ts';

type RecordSpec = { readonly kind: 'record'; readonly element: Spec };

const recordKeys = ['x', 'y', '__proto__'];

const recordKind: KindModule<RecordSpec> = {
    specs: (children) => children.withObjects.map((element) => ({ kind: 'record', element })),
    children: ({ element }) => [element],
    build: ({ element }, nested) => p.record(nested.build(element)),
    arbitraryInput: ({ element }, nested, style) =>
        objectInput(
            recordKeys.map((key) => [key, nested.arbitraryInput(element)]),
            style,
        ),
    acceptedClasses: () => ['plainObject', 'nullPrototypeObject'],
    validInput: ({ element }, nested) => {
        const value = nested.validInput(element);
        if (value === undefined) {
            return unchanged(fc.constant({}));
        }
        return fc.tuple(fc.subarray(recordKeys), fc.tuple(value, value, value)).map(([keys, values]) => ({
            input: objectWith(keys.map((key, index) => [key, values[index].input])),
            output: objectWith(keys.map((key, index) => [key, values[index].output])),
        }));
    },
    faultyInput: ({ element }, nested) => {
        const valid = nested.validInput(element) ?? fc.constant(undefined);
        return nested.faultyInput(element)?.chain((fault) =>
            fc
                .tuple(fc.shuffledSubarray(recordKeys, { minLength: 1 }), valid)
                .map(([[faulty, ...others], sibling]) => ({
                    input: objectWith([
                        ...(sibling === undefined ? [] : others.map((key): [string, unknown] => [key, sibling.input])),
                        [faulty, fault.input],
                    ]),
                    messages: nestedMessages(fault, faulty),
                })),
        );
    },
    // An instance of a class, or an object that hides its constructor, is not a plain object.
    verdicts: [
        {
            spec: { kind: 'record', element: { kind: 'unknown' } },
            verdicts: acceptsOnly(['plainObject', 'nullPrototypeObject']),
        },
    ],
};

export { type RecordSpec, recordKind };
