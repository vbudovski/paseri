import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { type Bounded, type Bounds, bounded, dateTexts, dateTimeTexts, timeTexts, unbounded } from '../bounded.ts';
import type { KindModule } from '../kind.ts';
import { acceptsOnly, type TemporalClass } from '../value-classes.ts';

type TemporalSpec = { readonly kind: 'temporal'; readonly type: TemporalClass } & Bounds;

type Unit =
    | 'years'
    | 'months'
    | 'days'
    | 'hours'
    | 'minutes'
    | 'seconds'
    | 'milliseconds'
    | 'microseconds'
    | 'nanoseconds';
type Movable<T> = { add(duration: Temporal.DurationLike): T; subtract(duration: Temporal.DurationLike): T };

const dateUnits: readonly Unit[] = ['years', 'months', 'days'];
const timeUnits: readonly Unit[] = ['hours', 'minutes', 'seconds', 'milliseconds', 'microseconds', 'nanoseconds'];

/** For each unit, one step away from the bound. Also with a step back in the next unit, for the order of the units. */
function stepsFrom<T extends Movable<T>>(bound: T, units: readonly Unit[]): T[] {
    return units.flatMap((unit, index) => {
        const later = bound.add({ [unit]: 1 });
        const earlier = bound.subtract({ [unit]: 1 });
        if (index === units.length - 1) {
            return [later, earlier];
        }
        const next = { [units[index + 1]]: 1 };
        return [later, earlier, later.subtract(next), earlier.add(next)];
    });
}

function inCalendars(texts: fc.Arbitrary<string>, calendar: string): fc.Arbitrary<string> {
    return fc.tuple(texts, fc.constantFrom('', '', `[u-ca=${calendar}]`)).map((parts) => parts.join(''));
}

function alsoInCalendars<T extends { withCalendar(calendar: string): T }>(values: readonly T[]): T[] {
    return values.flatMap((value) => [value.withCalendar('iso8601'), value.withCalendar('hebrew')]);
}

const temporalTypes: Record<TemporalClass, Bounded> = {
    plainDate: bounded({
        schema: p.plainDate(),
        texts: inCalendars(dateTexts, 'hebrew'),
        parse: Temporal.PlainDate.from,
        compare: Temporal.PlainDate.compare,
        neighbours: (bound) => alsoInCalendars(stepsFrom(bound.withCalendar('iso8601'), dateUnits)),
    }),
    plainTime: bounded({
        schema: p.plainTime(),
        texts: timeTexts,
        parse: Temporal.PlainTime.from,
        compare: Temporal.PlainTime.compare,
        neighbours: (bound) => stepsFrom(bound, timeUnits),
    }),
    instant: bounded({
        schema: p.instant(),
        texts: dateTimeTexts.map((text) => `${text}Z`),
        parse: Temporal.Instant.from,
        compare: Temporal.Instant.compare,
        neighbours: (bound) => stepsFrom(bound, timeUnits),
    }),
    // A neighbour in another time zone can have an earlier clock time and be a later instant.
    zonedDateTime: bounded({
        schema: p.zonedDateTime(),
        texts: fc
            .tuple(dateTimeTexts, fc.constantFrom('+00:00[UTC]', '+10:00[+10:00]', '-08:00[-08:00]'))
            .map((parts) => parts.join('')),
        parse: Temporal.ZonedDateTime.from,
        compare: Temporal.ZonedDateTime.compare,
        neighbours: (bound) =>
            stepsFrom(bound, [...dateUnits, ...timeUnits]).flatMap((value) => [
                value.withTimeZone('+10:00'),
                value.withTimeZone('-08:00'),
            ]),
    }),
    plainYearMonth: bounded({
        schema: p.plainYearMonth(),
        texts: inCalendars(
            dateTexts.map((text) => `${text.slice(0, 7)}-01`),
            'gregory',
        ),
        parse: Temporal.PlainYearMonth.from,
        compare: Temporal.PlainYearMonth.compare,
        neighbours: (bound) => stepsFrom(bound, ['years', 'months']),
    }),
    plainDateTime: bounded({
        schema: p.plainDateTime(),
        texts: inCalendars(dateTimeTexts, 'hebrew'),
        parse: Temporal.PlainDateTime.from,
        compare: Temporal.PlainDateTime.compare,
        neighbours: (bound) => alsoInCalendars(stepsFrom(bound.withCalendar('iso8601'), [...dateUnits, ...timeUnits])),
    }),
    duration: unbounded(p.duration(), Temporal.Duration.from('PT1H')),
    plainMonthDay: unbounded(p.plainMonthDay(), Temporal.PlainMonthDay.from('01-01')),
};

const typeNames = Object.keys(temporalTypes) as TemporalClass[];

const temporalKind: KindModule<TemporalSpec> = {
    specs: () =>
        fc
            .constantFrom(...typeNames)
            .chain((type) => temporalTypes[type].bounds.map((bounds) => ({ kind: 'temporal', type, ...bounds }))),
    children: () => [],
    build: (spec) => temporalTypes[spec.type].build(spec),
    arbitraryInput: (spec) =>
        fc.oneof(
            { weight: typeNames.length, arbitrary: temporalTypes[spec.type].arbitraryInput(spec) },
            ...typeNames.map((name) => ({ weight: 1, arbitrary: temporalTypes[name].arbitraryInput({}) })),
        ),
    acceptedClasses: ({ type }) => [type],
    validInput: (spec) => temporalTypes[spec.type].validInput(spec),
    faultyInput: (spec) => temporalTypes[spec.type].faultyInput(spec),
    rejections: () => ['invalid_type'],
    verdicts: typeNames.map((type) => ({ spec: { kind: 'temporal', type }, verdicts: acceptsOnly([type]) })),
};

export { type TemporalSpec, temporalKind };
