import fc from 'fast-check';
import * as p from '../../src/index.ts';
import {
    distinctOf,
    eitherOf,
    faultyList,
    hasDistinct,
    nestedMessages,
    validDistinctList,
    wrongSizeList,
} from '../built.ts';
import type { BuiltValue, Fault, KindModule, Spec } from '../kind.ts';
import { type SizeCheck, sizeCheck } from '../sizes.ts';
import { acceptsOnly } from '../value-classes.ts';

type MapSpec = { readonly kind: 'map'; readonly key: Spec; readonly value: Spec; readonly check: SizeCheck };

const mapKind: KindModule<MapSpec> = {
    specs: (children) =>
        fc.record({
            kind: fc.constant('map'),
            key: children.withDefaults,
            value: children.withObjects,
            check: sizeCheck,
        }),
    children: ({ key, value }) => [key, value],
    build: ({ key, value, check }, nested) => {
        const schema = p.map(nested.build(key), nested.build(value));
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
    arbitraryInput: ({ key, value }, nested) =>
        fc
            .array(fc.tuple(nested.arbitraryInput(key), nested.arbitraryInput(value)), { maxLength: 3 })
            .map((entries) => new Map(entries)),
    acceptedClasses: () => ['map'],
    validInput: ({ key, value, check }, nested) => {
        const values = nested.validInput(value);
        const keys = validDistinctList(values === undefined ? undefined : nested.validInput(key), check);
        if (keys === undefined) {
            return undefined;
        }
        const entryValues = fc.array(values ?? fc.constant({ input: undefined, output: undefined }), {
            minLength: 3,
            maxLength: 3,
        });
        return fc.tuple(keys, entryValues).map(([drawnKeys, drawnValues]) => ({
            input: new Map(drawnKeys.map((drawnKey, index) => [drawnKey.input, drawnValues[index].input])),
            output: new Map(drawnKeys.map((drawnKey, index) => [drawnKey.output, drawnValues[index].output])),
        }));
    },
    faultyInput: ({ key, value, check }, nested) => {
        const keys = nested.validInput(key);
        const values = nested.validInput(value);
        const absent = nested.whenAbsent(key);
        const drawnValues = values && fc.tuple(values, values, values);
        const entries = (inputs: readonly unknown[], drawn: readonly BuiltValue[]) =>
            new Map(inputs.map((input, index) => [input, drawn[index].input]));
        const keyFaults = faultyList(nested.faultyInput(key), keys, check, true);
        const sizeFaults = wrongSizeList(keys, check, true);
        const valueFaults = faultyList(nested.faultyInput(value), values, check, false);
        return eitherOf<Fault>(
            drawnValues &&
                keyFaults &&
                fc.tuple(keyFaults, drawnValues).map(([{ inputs, index, fault }, drawn]) => ({
                    input: entries(inputs, drawn),
                    messages: nestedMessages(fault, index, 0),
                })),
            keys && hasDistinct(keys, 3) && valueFaults
                ? fc.tuple(valueFaults, distinctOf(keys, 3)).map(([{ inputs, index, fault }, drawnKeys]) => ({
                      input: new Map(inputs.map((input, position) => [drawnKeys[position].input, input])),
                      messages: nestedMessages(fault, index, 1),
                  }))
                : undefined,
            drawnValues &&
                sizeFaults &&
                fc.tuple(sizeFaults, drawnValues).map(([{ inputs, message }, drawn]) => ({
                    input: entries(inputs, drawn),
                    messages: [{ path: [], message }],
                })),
            drawnValues && absent?.filled
                ? drawnValues.map((drawn) => ({
                      input: entries([undefined, absent.value], drawn),
                      messages: [{ path: [], message: 'duplicate_key' }],
                  }))
                : undefined,
        );
    },
    verdicts: [
        {
            spec: { kind: 'map', key: { kind: 'unknown' }, value: { kind: 'unknown' }, check: 'none' },
            verdicts: acceptsOnly(['map']),
        },
    ],
};

export { type MapSpec, mapKind };
