import fc from 'fast-check';
import { eitherOf, faults, unchanged } from './built.ts';
import type { AnySchema, BuiltValue, Fault } from './kind.ts';

/** The bounds as text, for a failure that you can read and write by hand. */
type Bounds = { readonly low?: string; readonly high?: string };
type BoundedSchema<T> = AnySchema & { min(value: T): BoundedSchema<T>; max(value: T): BoundedSchema<T> };

type Bounded = {
    readonly bounds: fc.Arbitrary<Bounds>;
    build(bounds: Bounds): AnySchema;
    arbitraryInput(bounds: Bounds): fc.Arbitrary<unknown>;
    validInput(bounds: Bounds): fc.Arbitrary<BuiltValue>;
    faultyInput(bounds: Bounds): fc.Arbitrary<Fault> | undefined;
};

type BoundedType<T> = {
    readonly schema: BoundedSchema<T>;
    readonly texts: fc.Arbitrary<string>;
    readonly parse: (text: string) => T;
    readonly compare: (left: T, right: T) => number;
    /** Values close to a bound, on both sides. A wrong comparison shows only there. */
    readonly neighbours: (bound: T) => readonly T[];
};

function bounded<T>({ schema, texts, parse, compare, neighbours }: BoundedType<T>): Bounded {
    const parsed = ({ low, high }: Bounds) => ({
        low: low === undefined ? undefined : parse(low),
        high: high === undefined ? undefined : parse(high),
    });
    const around = (...bounds: readonly (T | undefined)[]): fc.Arbitrary<T> => {
        const near = bounds.flatMap((bound) => (bound === undefined ? [] : [bound, ...neighbours(bound)]));
        const anywhere = texts.map(parse);
        return near.length === 0 ? anywhere : fc.oneof(fc.constantFrom(...near), anywhere);
    };
    return {
        bounds: fc.oneof(
            fc.constant({}),
            texts.map((low) => ({ low })),
            texts.map((high) => ({ high })),
            fc.tuple(texts, texts).map(([left, right]) => {
                const inOrder = compare(parse(left), parse(right)) <= 0;
                return inOrder ? { low: left, high: right } : { low: right, high: left };
            }),
        ),
        build: (bounds) => {
            const { low, high } = parsed(bounds);
            const withMin = low === undefined ? schema : schema.min(low);
            return high === undefined ? withMin : withMin.max(high);
        },
        arbitraryInput: (bounds) => {
            const { low, high } = parsed(bounds);
            return around(low, high);
        },
        validInput: (bounds) => {
            const { low, high } = parsed(bounds);
            return unchanged(
                around(low, high).filter(
                    (value) =>
                        (low === undefined || compare(value, low) >= 0) &&
                        (high === undefined || compare(value, high) <= 0),
                ),
            );
        },
        faultyInput: (bounds) => {
            const { low, high } = parsed(bounds);
            return eitherOf(
                low === undefined
                    ? undefined
                    : faults(
                          around(low).filter((value) => compare(value, low) < 0),
                          'too_dated',
                      ),
                high === undefined
                    ? undefined
                    : faults(
                          around(high).filter((value) => compare(value, high) > 0),
                          'too_recent',
                      ),
            );
        },
    };
}

function unbounded(schema: AnySchema, value: unknown): Bounded {
    return {
        bounds: fc.constant({}),
        build: () => schema,
        arbitraryInput: () => fc.constant(value),
        validInput: () => unchanged(fc.constant(value)),
        faultyInput: () => undefined,
    };
}

function padded(max: number, length: number, min = 0): fc.Arbitrary<string> {
    return fc.integer({ min, max }).map((value) => String(value).padStart(length, '0'));
}

// Each month has a day 28. Without the first and last hour, there is always an earlier and a later time.
const dateTexts: fc.Arbitrary<string> = fc
    .tuple(padded(2099, 4, 1900), padded(12, 2, 1), padded(28, 2, 1))
    .map((parts) => parts.join('-'));
const timeTexts: fc.Arbitrary<string> = fc
    .tuple(padded(22, 2, 1), padded(59, 2), padded(59, 2), padded(999_999_999, 9))
    .map(([hour, minute, second, fraction]) => `${hour}:${minute}:${second}.${fraction}`);
const dateTimeTexts: fc.Arbitrary<string> = fc.tuple(dateTexts, timeTexts).map((parts) => parts.join('T'));

export { type Bounded, type Bounds, bounded, dateTexts, dateTimeTexts, timeTexts, unbounded };
