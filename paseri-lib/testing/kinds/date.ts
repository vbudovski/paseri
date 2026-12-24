import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { type Bounds, bounded, dateTimeTexts } from '../bounded.ts';
import { unchanged } from '../built.ts';
import type { KindModule } from '../kind.ts';
import { acceptsOnly, valueClasses } from '../value-classes.ts';

type DateSpec = { readonly kind: 'date' } & Bounds;

const dates = bounded({
    schema: p.date(),
    texts: dateTimeTexts.map((text) => `${text.slice(0, 23)}Z`),
    parse: (text) => new Date(text),
    compare: (left, right) => left.getTime() - right.getTime(),
    neighbours: (bound) => [-1000, -1, 1, 1000].map((step) => new Date(bound.getTime() + step)),
});

const dateKind: KindModule<DateSpec> = {
    specs: () => dates.bounds.map((bounds) => ({ kind: 'date', ...bounds })),
    children: () => [],
    build: (spec) => dates.build(spec),
    arbitraryInput: (spec) => fc.oneof(dates.arbitraryInput(spec), fc.constant(new Date(Number.NaN))),
    acceptedClasses: () => ['validDate'],
    validInput: (spec) =>
        spec.low === undefined && spec.high === undefined
            ? unchanged(valueClasses.validDate.sample)
            : dates.validInput(spec),
    faultyInput: (spec) => dates.faultyInput(spec),
    verdicts: [{ spec: { kind: 'date' }, verdicts: { ...acceptsOnly(['validDate']), invalidDate: 'invalid_date' } }],
};

export { type DateSpec, dateKind };
