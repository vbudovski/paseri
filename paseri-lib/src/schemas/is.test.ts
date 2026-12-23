import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import emoji from '../emoji.json' with { type: 'json' };
import * as p from '../index.ts';
import { nanoidRegex } from './string.ts';

const nearMiss = fc.anything({
    withBigInt: true,
    withBoxedValues: true,
    withDate: true,
    withMap: true,
    withSet: true,
    withNullPrototype: true,
    withObjectString: true,
    withSparseArray: true,
    withTypedArray: true,
});

function agreementProperty(
    schema: p.Schema<unknown>,
    valid: fc.Arbitrary<unknown>,
    examples: readonly unknown[] = [],
): void {
    fc.assert(
        fc.property(valid, (value) => {
            expect(schema.is(value)).toBe(true);
        }),
    );
    fc.assert(
        fc.property(fc.oneof(valid, nearMiss), (value) => {
            expect(schema.is(value)).toBe(schema.safeParse(value).ok);
        }),
        { examples: examples.map((value): [unknown] => [value]) },
    );
}

function callsUnder(callback: { calls: { args: unknown[] }[] }, action: () => unknown): unknown[][] {
    const before = callback.calls.length;
    action();
    return callback.calls.slice(before).map((call) => call.args);
}

interface ReadCounter {
    reads: number;
}

// Nests `levels` nodes whose `children` getter counts its reads, each holding the next through `childrenOf`.
function readCountedChain(
    counter: ReadCounter,
    levels: number,
    childrenOf: (child: unknown) => unknown,
    leafChildren: unknown,
): unknown {
    function countedNode(children: unknown): unknown {
        return {
            get children(): unknown {
                counter.reads++;
                return children;
            },
        };
    }
    let node = countedNode(leafChildren);
    for (let level = 1; level < levels; level++) {
        node = countedNode(childrenOf(node));
    }
    return node;
}

function readsDuring(counter: ReadCounter, action: () => unknown): number {
    const before = counter.reads;
    action();
    return counter.reads - before;
}

// A callback calls the spy its input carries, so a compiled build's calls reach the spy too: a spy can't be compiled.
type Tracked = { track: (argument?: unknown) => boolean };

describe('is', () => {
    it('returns the same answer as safeParse', () => {
        agreementProperty(p.string().min(2), fc.string({ minLength: 2 }));
    });

    it('returns a boolean', () => {
        expectTypeOf(p.string().is).returns.toEqualTypeOf<boolean>();
    });

    it('rejects an invalid maxDepth like parse', () => {
        const schema = p.string();
        for (const maxDepth of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
            expect(() => schema.is('a', { maxDepth })).toThrow('maxDepth must be a positive integer.');
        }
    });

    it('works when called detached', () => {
        const { is } = p.string().min(2);
        expect(is('ab')).toBe(true);
        expect(is('a')).toBe(false);
    });

    it('returns the same function on every access, bound to its own schema', () => {
        const base = p.string().max(5);
        expect(base.is).toBe(base.is);
        const derived = base.min(3);
        const { is: baseIs } = base;
        const { is: derivedIs } = derived;
        expect(baseIs('ab')).toBe(true);
        expect(derivedIs('ab')).toBe(false);
    });

    it('works on a frozen, sealed or non-extensible schema', () => {
        const frozen = Object.freeze(p.string().min(1));
        const sealed = Object.seal(p.string().min(1));
        const nonExtensible = Object.preventExtensions(p.string().min(1));
        for (const schema of [frozen, sealed, nonExtensible]) {
            const { is } = schema;
            expect(is('a')).toBe(true);
            expect(is('')).toBe(false);
            expect(schema.is).toBe(schema.is);
        }
    });

    it('keeps working after the method is read from the class prototype', () => {
        void p.Schema.prototype.is;
        expect(p.string().min(1).is('')).toBe(false);
    });

    it('can be spied on through the base class prototype', () => {
        const prototypeSpy = spy(p.Schema.prototype, 'is');
        try {
            const schema = p.string().min(1);
            expect(schema.is('a')).toBe(true);
            expect(schema.is('')).toBe(false);
            assertSpyCalls(prototypeSpy, 2);
        } finally {
            prototypeSpy.restore();
        }
        const { is } = p.string().min(1);
        expect(is('')).toBe(false);
    });

    it('can be called on a schema through the base class prototype', () => {
        const schema = p.string().min(1);
        expect(p.Schema.prototype.is.call(schema, 'a')).toBe(true);
        expect(p.Schema.prototype.is.call(schema, '')).toBe(false);
    });

    it('can be replaced on a schema by assignment', () => {
        const schema = p.string().min(1);
        const replacement = spy(() => true);
        schema.is = replacement;
        expect(schema.is('')).toBe(true);
        assertSpyCalls(replacement, 1);
        expect(p.string().min(1).is('')).toBe(false);
    });

    it('gives a working function to a spy library that reads it the way Vitest does', () => {
        const descriptor = Object.getOwnPropertyDescriptor(p.Schema.prototype, 'is');
        if (descriptor === undefined) {
            throw new Error('Expected is on the base class prototype');
        }
        const is: typeof p.Schema.prototype.is =
            descriptor.get === undefined ? descriptor.value : descriptor.get.call(descriptor);
        expect(is.call(p.string().min(1), 'a')).toBe(true);
        expect(is.call(p.string().min(1), '')).toBe(false);
    });
});

function agreesWithSafeParse(
    schema: p.Schema<unknown>,
    inputs: fc.Arbitrary<unknown>,
    examples: readonly unknown[] = [],
): void {
    fc.assert(
        fc.property(inputs, (value) => {
            expect(schema.is(value)).toBe(schema.safeParse(value).ok);
        }),
        { examples: examples.map((value): [unknown] => [value]) },
    );
}

const isoDate = fc.date({ min: new Date(0, 0, 1), max: new Date(9999, 11, 31), noInvalidDate: true });

describe('is on string', () => {
    const lengthBound = fc.integer({ min: 0, max: 20 });

    it('agrees for min', () => {
        fc.assert(
            fc.property(lengthBound, (bound) => {
                agreesWithSafeParse(p.string().min(bound), fc.oneof(fc.string({ maxLength: 40 }), nearMiss));
            }),
            { numRuns: 20 },
        );
        agreementProperty(p.string().min(3), fc.string({ minLength: 3 }));
    });

    it('agrees for max', () => {
        fc.assert(
            fc.property(lengthBound, (bound) => {
                agreesWithSafeParse(p.string().max(bound), fc.oneof(fc.string({ maxLength: 40 }), nearMiss));
            }),
            { numRuns: 20 },
        );
        agreementProperty(p.string().max(5), fc.string({ maxLength: 5 }));
    });

    it('agrees for length', () => {
        fc.assert(
            fc.property(lengthBound, (bound) => {
                agreesWithSafeParse(p.string().length(bound), fc.oneof(fc.string({ maxLength: 40 }), nearMiss));
            }),
            { numRuns: 20 },
        );
        agreementProperty(p.string().length(4), fc.string({ minLength: 4, maxLength: 4 }));
    });

    it('agrees for email', () => {
        agreementProperty(p.string().email(), fc.emailAddress());
        agreesWithSafeParse(p.string().email(), fc.oneof(fc.emailAddress(), fc.string()));
    });

    it('agrees for emoji', () => {
        agreementProperty(p.string().emoji(), fc.constantFrom(...emoji));
        agreesWithSafeParse(p.string().emoji(), fc.oneof(fc.constantFrom(...emoji), fc.string()));
    });

    it('agrees for uuid', () => {
        agreementProperty(p.string().uuid(), fc.uuid());
        agreesWithSafeParse(p.string().uuid(), fc.oneof(fc.uuid(), fc.string()));
    });

    it('agrees for nanoid', () => {
        // fast-check does not generate from case-insensitive regexes.
        const valid = fc.stringMatching(new RegExp(nanoidRegex().source));
        agreementProperty(p.string().nanoid(), valid);
        agreesWithSafeParse(p.string().nanoid(), fc.oneof(valid, fc.string()));
    });

    it('agrees for cidr', () => {
        const valid = fc.oneof(
            fc.tuple(fc.ipV4(), fc.integer({ min: 1, max: 32 })).map(([ip, bits]) => `${ip}/${bits}`),
            fc.tuple(fc.ipV6(), fc.integer({ min: 1, max: 128 })).map(([ip, bits]) => `${ip}/${bits}`),
        );
        agreementProperty(p.string().cidr(), valid);
        agreesWithSafeParse(p.string().cidr(), fc.oneof(valid, fc.oneof(fc.ipV4(), fc.ipV6()), fc.string()));
    });

    it('agrees for ip', () => {
        const valid = fc.oneof(fc.ipV4(), fc.ipV6());
        agreementProperty(p.string().ip(), valid);
        agreesWithSafeParse(p.string().ip({ version: 4 }), fc.oneof(valid, fc.string()));
        agreesWithSafeParse(p.string().ip({ version: 6 }), fc.oneof(valid, fc.string()));
    });

    it('agrees for url', () => {
        const valid = fc.webUrl({ withQueryParameters: true, withFragments: true });
        agreementProperty(p.string().url(), valid);
        agreesWithSafeParse(
            p.string().url(),
            fc.oneof(valid, fc.string(), fc.constantFrom('mailto:a@b.c', 'ws://x:99999')),
        );
    });

    it('agrees for date', () => {
        const valid = isoDate.map((value) => value.toISOString().slice(0, 10));
        agreementProperty(p.string().date(), valid);
        agreesWithSafeParse(
            p.string().date(),
            fc.oneof(
                valid,
                fc.string(),
                isoDate.map((value) => value.toISOString()),
            ),
        );
    });

    it('agrees for datetime', () => {
        const valid = isoDate.map((value) => value.toISOString());
        agreementProperty(p.string().datetime(), valid);
        agreesWithSafeParse(
            p.string().datetime({ offset: true, local: true, precision: 3 }),
            fc.oneof(
                valid,
                valid.map((value) => value.replace('Z', '+10:00')),
                fc.string(),
            ),
        );
    });

    it('agrees for time', () => {
        const valid = isoDate.map((value) => value.toISOString().slice(11, 19));
        agreementProperty(p.string().time(), valid);
        agreesWithSafeParse(
            p.string().time({ offset: true, local: true, precision: 0 }),
            fc.oneof(
                valid,
                valid.map((value) => `${value}Z`),
                fc.string(),
            ),
        );
    });

    it('agrees for regex, including a global regex whose lastIndex persists', () => {
        const regex = /^a+$/g;
        const schema = p.string().regex(regex);
        agreementProperty(schema, fc.string({ minLength: 1, unit: fc.constantFrom('a') }));
        agreesWithSafeParse(schema, fc.oneof(fc.string({ unit: fc.constantFrom('a', 'b') }), nearMiss));
    });

    it('agrees for includes', () => {
        agreementProperty(
            p.string().includes('ab'),
            fc.tuple(fc.string(), fc.string()).map(([head, tail]) => `${head}ab${tail}`),
        );
        agreesWithSafeParse(p.string().includes('ab'), fc.string({ unit: fc.constantFrom('a', 'b') }));
    });

    it('agrees for startsWith', () => {
        agreementProperty(
            p.string().startsWith('ab'),
            fc.string().map((tail) => `ab${tail}`),
        );
        agreesWithSafeParse(p.string().startsWith('ab'), fc.string({ unit: fc.constantFrom('a', 'b') }));
    });

    it('agrees for endsWith', () => {
        agreementProperty(
            p.string().endsWith('ab'),
            fc.string().map((head) => `${head}ab`),
        );
        agreesWithSafeParse(p.string().endsWith('ab'), fc.string({ unit: fc.constantFrom('a', 'b') }));
    });

    it('agrees for chained checks', () => {
        agreesWithSafeParse(
            p.string().min(2).max(6).startsWith('a').includes('b'),
            fc.oneof(fc.string({ maxLength: 8, unit: fc.constantFrom('a', 'b', 'c') }), nearMiss),
        );
    });
});

describe('is on number', () => {
    const edges = fc.constantFrom(Number.NaN, -0, 0, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
    const inputs = fc.oneof(fc.double(), fc.integer(), edges, nearMiss);
    const bound = fc.oneof(
        fc.double({ noNaN: true }),
        fc.integer({ min: -5, max: 5 }),
        fc.constantFrom(-0, 0, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY),
    );

    it('agrees for the plain schema', () => {
        agreementProperty(p.number(), fc.oneof(fc.double({ noNaN: true }), fc.constantFrom(-0, 0)));
        agreesWithSafeParse(p.number(), inputs);
    });

    for (const method of ['gt', 'gte', 'lt', 'lte'] as const) {
        it(`agrees for ${method}`, () => {
            fc.assert(
                fc.property(bound, (limit) => {
                    agreesWithSafeParse(p.number()[method](limit), inputs);
                }),
                { numRuns: 50 },
            );
        });
    }

    for (const method of ['int', 'finite', 'safe'] as const) {
        it(`agrees for ${method}`, () => {
            agreesWithSafeParse(p.number()[method](), inputs);
        });
    }

    it('agrees for chained checks', () => {
        agreementProperty(p.number().int().gte(-5).lt(5), fc.integer({ min: -5, max: 4 }));
        agreesWithSafeParse(p.number().int().gte(-5).lt(5).finite().safe(), inputs);
    });
});

describe('is on bigint', () => {
    const inputs = fc.oneof(fc.bigInt(), fc.integer(), fc.constantFrom(1, 1n, 0, 0n, -0), nearMiss);

    it('agrees for the plain schema', () => {
        agreementProperty(p.bigint(), fc.bigInt());
        agreesWithSafeParse(p.bigint(), inputs);
    });

    for (const method of ['gt', 'gte', 'lt', 'lte'] as const) {
        it(`agrees for ${method}`, () => {
            fc.assert(
                fc.property(fc.bigInt({ min: -5n, max: 5n }), (limit) => {
                    agreesWithSafeParse(p.bigint()[method](limit), fc.oneof(fc.bigInt({ min: -8n, max: 8n }), inputs));
                }),
            );
        });
    }
});

describe('is on boolean', () => {
    it('agrees with safeParse', () => {
        agreementProperty(p.boolean(), fc.boolean());
    });
});

describe('is on symbol', () => {
    it('agrees with safeParse', () => {
        agreementProperty(
            p.symbol(),
            fc.string().map((description) => Symbol(description)),
        );
    });
});

describe('is on null', () => {
    it('agrees with safeParse', () => {
        agreementProperty(p.null(), fc.constant(null));
    });
});

describe('is on undefined', () => {
    it('agrees with safeParse', () => {
        agreementProperty(p.undefined(), fc.constant(undefined));
    });
});

describe('is on unknown', () => {
    it('agrees with safeParse', () => {
        agreementProperty(p.unknown(), nearMiss);
    });
});

describe('is on never', () => {
    it('agrees with safeParse', () => {
        agreesWithSafeParse(p.never(), nearMiss);
    });

    it('returns exactly false for every input', () => {
        fc.assert(
            fc.property(nearMiss, (value) => {
                expect(p.never().is(value)).toBe(false);
            }),
            { examples: [[undefined]] },
        );
    });
});

describe('is on literal', () => {
    const members = fc.constantFrom<string | number | bigint | boolean>(
        'a',
        '',
        0,
        -0,
        1,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        0n,
        1n,
        true,
        false,
    );
    const inputs = fc.oneof(
        members,
        fc.constantFrom('1', '0', Number.NEGATIVE_INFINITY, Number.NaN, -0, 0, null, undefined),
        nearMiss,
    );

    const sameValueZero = (left: unknown, right: unknown): boolean =>
        left === right || (Number.isNaN(left) && Number.isNaN(right));

    // NaN is not a literal type according to TypeScript, so literal(member) needs a cast to `never`.
    it('accepts exactly the inputs equal to the literal', () => {
        fc.assert(
            fc.property(members, inputs, (member, input) => {
                const schema = p.literal(member as never);
                expect(schema.is(member)).toBe(true);
                expect(schema.is(input)).toBe(sameValueZero(member, input));
                expect(schema.safeParse(input).ok).toBe(sameValueZero(member, input));
            }),
            { numRuns: 1000 },
        );
    });

    it('accepts exactly the members of a two-literal union', () => {
        fc.assert(
            fc.property(members, members, inputs, (first, second, input) => {
                const schema = p.union(p.literal(first as never), p.literal(second as never));
                const expected = sameValueZero(first, input) || sameValueZero(second, input);
                expect(schema.is(input)).toBe(expected);
                expect(schema.safeParse(input).ok).toBe(expected);
            }),
        );
    });

    it('agrees for string, number and boolean literals', () => {
        agreementProperty(p.literal('a'), fc.constant('a'));
        agreementProperty(p.literal(7), fc.constant(7));
        agreementProperty(p.literal(true), fc.constant(true));
        agreementProperty(p.literal(false), fc.constant(false));
    });
});

describe('is on enum', () => {
    const members = fc.constantFrom(Number.NaN, -0, 0, 1, 2, Number.POSITIVE_INFINITY);
    const inputs = fc.oneof(members, fc.constantFrom('0', '1', 3, Number.NEGATIVE_INFINITY), nearMiss);

    it('accepts exactly the inputs equal to a member', () => {
        const sameValueZero = (left: unknown, right: unknown): boolean =>
            left === right || (Number.isNaN(left) && Number.isNaN(right));
        fc.assert(
            fc.property(fc.uniqueArray(members, { minLength: 1, maxLength: 6 }), inputs, (values, input) => {
                const schema = p.enum(...(values as [number, ...number[]]));
                for (const value of values) {
                    expect(schema.is(value)).toBe(true);
                }
                const expected = values.some((value) => sameValueZero(value, input));
                expect(schema.is(input)).toBe(expected);
                expect(schema.safeParse(input).ok).toBe(expected);
            }),
            { numRuns: 1000 },
        );
    });

    it('agrees for string members', () => {
        agreementProperty(p.enum('a', 'b', 'c'), fc.constantFrom('a', 'b', 'c'));
    });
});

const calendars = [
    'iso8601',
    'gregory',
    'hebrew',
    'islamic-umalqura',
    'indian',
    'persian',
    'buddhist',
    'japanese',
    'chinese',
    'coptic',
    'ethiopic',
    'roc',
    'dangi',
];
const calendar = fc.constantFrom(...calendars);
const instantNanoseconds = fc.bigInt({ min: -8_640_000_000_000_000_000_000n, max: 8_640_000_000_000_000_000_000n });
const plainDateArb = fc
    .record({
        year: fc.integer({ min: -5000, max: 9999 }),
        month: fc.integer({ min: 1, max: 12 }),
        day: fc.integer({ min: 1, max: 28 }),
        calendar,
    })
    .map((fields) => Temporal.PlainDate.from(fields).withCalendar(fields.calendar));
const plainDateTimeArb = fc
    .record({
        year: fc.integer({ min: -5000, max: 9999 }),
        month: fc.integer({ min: 1, max: 12 }),
        day: fc.integer({ min: 1, max: 28 }),
        hour: fc.integer({ min: 0, max: 23 }),
        minute: fc.integer({ min: 0, max: 59 }),
        second: fc.integer({ min: 0, max: 59 }),
        millisecond: fc.integer({ min: 0, max: 999 }),
        microsecond: fc.integer({ min: 0, max: 999 }),
        nanosecond: fc.integer({ min: 0, max: 999 }),
        calendar,
    })
    .map(({ calendar: calendarId, ...parts }) => Temporal.PlainDateTime.from(parts).withCalendar(calendarId));
const plainTimeArb = fc
    .record({
        hour: fc.integer({ min: 0, max: 23 }),
        minute: fc.integer({ min: 0, max: 59 }),
        second: fc.integer({ min: 0, max: 59 }),
        millisecond: fc.integer({ min: 0, max: 999 }),
        microsecond: fc.integer({ min: 0, max: 999 }),
        nanosecond: fc.integer({ min: 0, max: 999 }),
    })
    .map((fields) => Temporal.PlainTime.from(fields));
const plainYearMonthArb = fc
    .record({
        year: fc.integer({ min: -5000, max: 9999 }),
        month: fc.integer({ min: 1, max: 12 }),
        calendar,
    })
    .map(({ year, month, calendar: calendarId }) =>
        Temporal.PlainDate.from({ year, month, day: 1 }).withCalendar(calendarId).toPlainYearMonth(),
    );
const plainMonthDayArb = fc
    .record({ month: fc.integer({ min: 1, max: 12 }), day: fc.integer({ min: 1, max: 28 }) })
    .map((fields) => Temporal.PlainMonthDay.from(fields));
const durationArb = fc
    .record({
        hours: fc.integer({ min: 0, max: 1000 }),
        minutes: fc.integer({ min: 0, max: 59 }),
        seconds: fc.integer({ min: 0, max: 59 }),
    })
    .map((fields) => Temporal.Duration.from(fields));
const instantArb = instantNanoseconds.map((epochNanoseconds) =>
    Temporal.Instant.fromEpochNanoseconds(epochNanoseconds),
);
const zonedDateTimeArb = fc
    .tuple(
        instantNanoseconds,
        fc.constantFrom('UTC', 'America/New_York', 'Asia/Kolkata', 'Australia/Eucla', 'Pacific/Kiritimati'),
        fc.constantFrom('iso8601', 'hebrew', 'japanese', 'islamic-umalqura'),
    )
    .map(([epochNanoseconds, timeZone, calendarId]) =>
        Temporal.Instant.fromEpochNanoseconds(epochNanoseconds).toZonedDateTimeISO(timeZone).withCalendar(calendarId),
    );

function boundedAgreement<T>(
    arbitrary: fc.Arbitrary<T>,
    compare: (left: T, right: T) => number,
    withMin: (bound: T) => p.Schema<unknown>,
    withMax: (bound: T) => p.Schema<unknown>,
    withBoth: (lower: T, upper: T) => p.Schema<unknown>,
): void {
    fc.assert(
        fc.property(arbitrary, arbitrary, arbitrary, (first, second, value) => {
            const [lower, upper] = compare(first, second) <= 0 ? [first, second] : [second, first];
            for (const schema of [withMin(first), withMax(first), withBoth(lower, upper)]) {
                expect(schema.is(value)).toBe(schema.safeParse(value).ok);
                expect(schema.is(first)).toBe(schema.safeParse(first).ok);
            }
            expect(withBoth(lower, upper).is(lower)).toBe(true);
            expect(withBoth(lower, upper).is(upper)).toBe(true);
        }),
    );
}

describe('is on date', () => {
    const dateArb = fc.date({ noInvalidDate: true });

    it('agrees without bounds', () => {
        agreementProperty(p.date(), dateArb, [new Date(Number.NaN)]);
    });

    it('agrees with bounds', () => {
        boundedAgreement(
            dateArb,
            (left, right) => left.getTime() - right.getTime(),
            (bound) => p.date().min(bound),
            (bound) => p.date().max(bound),
            (lower, upper) => p.date().min(lower).max(upper),
        );
    });
});

describe('is on duration', () => {
    it('agrees', () => {
        agreementProperty(p.duration(), durationArb);
    });
});

describe('is on instant', () => {
    it('agrees without bounds', () => {
        agreementProperty(p.instant(), instantArb);
    });

    it('agrees with bounds', () => {
        boundedAgreement(
            instantArb,
            Temporal.Instant.compare,
            (bound) => p.instant().min(bound),
            (bound) => p.instant().max(bound),
            (lower, upper) => p.instant().min(lower).max(upper),
        );
    });
});

describe('is on plainDate', () => {
    it('agrees without bounds', () => {
        agreementProperty(p.plainDate(), plainDateArb);
    });

    it('agrees with bounds', () => {
        boundedAgreement(
            plainDateArb,
            Temporal.PlainDate.compare,
            (bound) => p.plainDate().min(bound),
            (bound) => p.plainDate().max(bound),
            (lower, upper) => p.plainDate().min(lower).max(upper),
        );
    });
});

describe('is on plainDateTime', () => {
    it('agrees without bounds', () => {
        agreementProperty(p.plainDateTime(), plainDateTimeArb);
    });

    it('agrees with bounds', () => {
        boundedAgreement(
            plainDateTimeArb,
            Temporal.PlainDateTime.compare,
            (bound) => p.plainDateTime().min(bound),
            (bound) => p.plainDateTime().max(bound),
            (lower, upper) => p.plainDateTime().min(lower).max(upper),
        );
    });
});

describe('is on plainMonthDay', () => {
    it('agrees', () => {
        agreementProperty(p.plainMonthDay(), plainMonthDayArb);
    });
});

describe('is on plainTime', () => {
    it('agrees without bounds', () => {
        agreementProperty(p.plainTime(), plainTimeArb);
    });

    it('agrees with bounds', () => {
        boundedAgreement(
            plainTimeArb,
            Temporal.PlainTime.compare,
            (bound) => p.plainTime().min(bound),
            (bound) => p.plainTime().max(bound),
            (lower, upper) => p.plainTime().min(lower).max(upper),
        );
    });
});

describe('is on plainYearMonth', () => {
    it('agrees without bounds', () => {
        agreementProperty(p.plainYearMonth(), plainYearMonthArb);
    });

    it('agrees with bounds', () => {
        boundedAgreement(
            plainYearMonthArb,
            Temporal.PlainYearMonth.compare,
            (bound) => p.plainYearMonth().min(bound),
            (bound) => p.plainYearMonth().max(bound),
            (lower, upper) => p.plainYearMonth().min(lower).max(upper),
        );
    });
});

describe('is on zonedDateTime', () => {
    it('agrees without bounds', () => {
        agreementProperty(p.zonedDateTime(), zonedDateTimeArb);
    });

    it('agrees with bounds', () => {
        boundedAgreement(
            zonedDateTimeArb,
            Temporal.ZonedDateTime.compare,
            (bound) => p.zonedDateTime().min(bound),
            (bound) => p.zonedDateTime().max(bound),
            (lower, upper) => p.zonedDateTime().min(lower).max(upper),
        );
    });
});

describe('is on optional, nullable and default', () => {
    it('agrees for optional', () => {
        agreementProperty(p.string().optional(), fc.option(fc.string(), { nil: undefined }));
    });

    it('agrees for nullable', () => {
        agreementProperty(p.string().nullable(), fc.option(fc.string(), { nil: null }));
    });

    it('agrees for optional then nullable', () => {
        agreementProperty(p.string().optional().nullable(), fc.constantFrom(undefined, null, 'a'));
    });

    it('agrees for nullable then optional', () => {
        agreementProperty(p.string().nullable().optional(), fc.constantFrom(undefined, null, 'a'));
    });

    it('agrees for default', () => {
        agreementProperty(p.string().optional().default('x'), fc.option(fc.string(), { nil: undefined }));
    });

    it('agrees for default over a number', () => {
        agreementProperty(p.number().optional().default(0), fc.option(fc.double({ noNaN: true }), { nil: undefined }));
    });
});

describe('is on array', () => {
    it('agrees without bounds', () => {
        agreementProperty(p.array(p.number()), fc.array(fc.double({ noNaN: true })));
    });

    it('agrees with min, max and length', () => {
        agreementProperty(p.array(p.number()).min(2), fc.array(fc.double({ noNaN: true }), { minLength: 2 }));
        agreementProperty(p.array(p.number()).max(3), fc.array(fc.double({ noNaN: true }), { maxLength: 3 }));
        agreementProperty(
            p.array(p.number()).length(2),
            fc.array(fc.double({ noNaN: true }), { minLength: 2, maxLength: 2 }),
        );
        agreesWithSafeParse(p.array(p.number()).length(2), fc.array(fc.double({ noNaN: true }), { maxLength: 4 }));
    });

    it('agrees with an optional element', () => {
        agreementProperty(p.array(p.number().optional()), fc.array(fc.option(fc.integer(), { nil: undefined })));
    });

    it('agrees with a default element', () => {
        agreementProperty(
            p.array(p.number().optional().default(0)),
            fc.array(fc.option(fc.integer(), { nil: undefined })),
        );
    });

    it('agrees with safeParse on sparse and array-like inputs', () => {
        agreesWithSafeParse(p.array(p.number()), fc.sparseArray(fc.integer()), [
            Object.assign([1, 2], { extra: 'x' }),
            new Int32Array([1]),
            { length: 1, 0: 1 },
        ]);
    });

    it('stops at the first failing element', () => {
        const elementSpy = spy((): boolean => true);
        expect(p.array(p.number().refine(elementSpy, { code: 'custom' })).is(['x', 1, 2])).toBe(false);
        assertSpyCalls(elementSpy, 0);
    });
});

describe('is on tuple', () => {
    it('agrees', () => {
        agreementProperty(p.tuple(p.string(), p.number()), fc.tuple(fc.string(), fc.double({ noNaN: true })));
    });

    it('agrees with optional and default elements', () => {
        agreementProperty(
            p.tuple(p.string().optional(), p.number().optional().default(0)),
            fc.tuple(fc.option(fc.string(), { nil: undefined }), fc.option(fc.integer(), { nil: undefined })),
        );
    });

    it('agrees with safeParse on sparse and array-like inputs', () => {
        agreesWithSafeParse(p.tuple(p.number(), p.number()), fc.sparseArray(fc.integer(), { maxLength: 3 }), [
            Object.assign([1, 2], { extra: 'x' }),
            new Int32Array([1, 2]),
            { length: 2, 0: 1, 1: 2 },
        ]);
    });

    it('stops at the first failing element', () => {
        const elementSpy = spy((): boolean => true);
        expect(p.tuple(p.number(), p.number().refine(elementSpy, { code: 'custom' })).is(['x', 1])).toBe(false);
        assertSpyCalls(elementSpy, 0);
    });
});

describe('is on set', () => {
    it('agrees without bounds', () => {
        agreementProperty(
            p.set(p.number()),
            fc.array(fc.double({ noNaN: true })).map((values) => new Set(values)),
        );
    });

    it('agrees with min, max and size', () => {
        const sets = fc.array(fc.integer({ min: 0, max: 20 }), { maxLength: 6 }).map((values) => new Set(values));
        agreesWithSafeParse(p.set(p.number()).min(2), sets);
        agreesWithSafeParse(p.set(p.number()).max(3), sets);
        agreesWithSafeParse(p.set(p.number()).size(2), sets);
        const sized = (minSize: number, maxSize: number): fc.Arbitrary<Set<number>> =>
            fc.uniqueArray(fc.integer(), { minLength: minSize, maxLength: maxSize }).map((values) => new Set(values));
        agreementProperty(p.set(p.number()).min(2), sized(2, 6));
        agreementProperty(p.set(p.number()).max(3), sized(0, 3));
        agreementProperty(p.set(p.number()).size(2), sized(2, 2));
    });

    it('agrees with optional and default elements', () => {
        const sets = fc
            .array(fc.option(fc.constantFrom('x', 'y', 'z'), { nil: undefined }))
            .map((values) => new Set(values));
        agreementProperty(p.set(p.string().optional()), sets);
        agreesWithSafeParse(p.set(p.string().optional().default('x')), sets);
    });

    it('stops at the first failing element', () => {
        const elementSpy = spy((): boolean => true);
        expect(p.set(p.number().refine(elementSpy, { code: 'custom' })).is(new Set(['x', 1]))).toBe(false);
        assertSpyCalls(elementSpy, 0);
    });

    it('calls element callbacks like safeParse on valid input', () => {
        const elementSpy = spy((_value: string): boolean => true);
        const schema = p.set(p.string().refine(elementSpy, { code: 'custom' }));
        const input = new Set(['a', 'b', 'c']);
        expect(callsUnder(elementSpy, () => schema.is(input))).toEqual(
            callsUnder(elementSpy, () => schema.safeParse(input)),
        );
    });

    it('calls element callbacks like safeParse, changing or not, through a spy the input carries', () => {
        const track = spy((): boolean => true);
        const plainSet = p.set(
            p.object({ track: p.unknown() }).refine((value) => (value as Tracked).track(), { code: 'custom' }),
        );
        const plainInput = new Set([{ track }, { track }, { track }]);
        const cases: [p.Schema<unknown>, unknown][] = [
            [plainSet, plainInput],
            // An optional root keeps compiled is off its shape check, so the element-by-element check runs.
            [plainSet.optional(), plainInput],
            [
                p.set(
                    p
                        .object({ track: p.unknown(), label: p.string().optional().default('x') })
                        .refine((value) => (value as Tracked).track(), { code: 'custom' }),
                ),
                new Set([{ track }, { track, label: 'y' }]),
            ],
        ];
        for (const [schema, input] of cases) {
            expect(schema.is(input)).toBe(true);
            expect(callsUnder(track, () => schema.is(input))).toEqual(callsUnder(track, () => schema.safeParse(input)));
        }
    });

    it('calls callbacks in changing elements like safeParse, and stops at the first repeat', () => {
        const elementSpy = spy((_value: string): boolean => true);
        const schema = p.set(p.string().optional().default('x').refine(elementSpy, { code: 'custom' }));
        const accepted = new Set([undefined, 'y']);
        expect(schema.is(accepted)).toBe(true);
        expect(callsUnder(elementSpy, () => schema.is(accepted))).toEqual(
            callsUnder(elementSpy, () => schema.safeParse(accepted)),
        );
        for (const rejected of [new Set([undefined, 'x']), new Set([undefined, 'x', 'z'])]) {
            expect(schema.is(rejected)).toBe(false);
            expect(schema.safeParse(rejected).ok).toBe(false);
            expect(callsUnder(elementSpy, () => schema.is(rejected)).length).toBeLessThanOrEqual(
                callsUnder(elementSpy, () => schema.safeParse(rejected)).length,
            );
        }
        expect(callsUnder(elementSpy, () => schema.is(new Set([undefined, 'x', 'z'])))).toEqual([['x'], ['x']]);
    });

    it('checks no element after the first repeat', () => {
        // Throwing past the repeat makes a later check observable in a compiled build, where a spy can't be compiled.
        const schema = p.set(
            p
                .string()
                .optional()
                .default('x')
                .refine(
                    (value) => {
                        if (value === 'later') {
                            throw new Error('checked an element after the repeat');
                        }
                        return true;
                    },
                    { code: 'custom' },
                ),
        );
        expect(schema.is(new Set([undefined, 'x', 'later']))).toBe(false);
    });
});

describe('is on map', () => {
    it('agrees without bounds', () => {
        agreementProperty(
            p.map(p.string(), p.number()),
            fc.array(fc.tuple(fc.string(), fc.double({ noNaN: true }))).map((entries) => new Map(entries)),
        );
    });

    it('agrees with min, max and size', () => {
        const maps = fc.array(fc.tuple(fc.string(), fc.integer()), { maxLength: 6 }).map((entries) => new Map(entries));
        agreesWithSafeParse(p.map(p.string(), p.number()).min(2), maps);
        agreesWithSafeParse(p.map(p.string(), p.number()).max(3), maps);
        agreesWithSafeParse(p.map(p.string(), p.number()).size(2), maps);
        const sized = (minSize: number, maxSize: number): fc.Arbitrary<Map<string, number>> =>
            fc
                .uniqueArray(fc.tuple(fc.string(), fc.integer()), {
                    minLength: minSize,
                    maxLength: maxSize,
                    selector: ([key]) => key,
                })
                .map((entries) => new Map(entries));
        agreementProperty(p.map(p.string(), p.number()).min(2), sized(2, 6));
        agreementProperty(p.map(p.string(), p.number()).max(3), sized(0, 3));
        agreementProperty(p.map(p.string(), p.number()).size(2), sized(2, 2));
    });

    it('agrees with optional and default keys and values', () => {
        const maps = fc
            .array(
                fc.tuple(
                    fc.option(fc.constantFrom('x', 'y', 'z'), { nil: undefined }),
                    fc.option(fc.integer(), { nil: undefined }),
                ),
            )
            .map((entries) => new Map(entries));
        agreementProperty(p.map(p.string().optional(), p.number().optional()), maps);
        agreesWithSafeParse(p.map(p.string().optional().default('x'), p.number().optional().default(0)), maps);
    });

    it('stops at the first failing key', () => {
        const keySpy = spy((): boolean => true);
        const map = new Map<unknown, number>([
            ['x', 1],
            [1, 2],
        ]);
        expect(p.map(p.number().refine(keySpy, { code: 'custom' }), p.number()).is(map)).toBe(false);
        assertSpyCalls(keySpy, 0);
    });

    it('calls value callbacks like safeParse on valid input', () => {
        const valueSpy = spy((_value: number): boolean => true);
        for (const [schema, input] of [
            [
                p.map(p.string(), p.number().refine(valueSpy, { code: 'custom' })),
                new Map<unknown, unknown>([
                    ['a', 1],
                    ['b', 2],
                ]),
            ],
            [
                p.map(p.string().optional().default('x'), p.number().refine(valueSpy, { code: 'custom' })),
                new Map<unknown, unknown>([
                    [undefined, 1],
                    ['y', 2],
                ]),
            ],
        ] as const) {
            expect(schema.is(input)).toBe(true);
            expect(callsUnder(valueSpy, () => schema.is(input))).toEqual(
                callsUnder(valueSpy, () => schema.safeParse(input)),
            );
        }
    });

    it('calls key and value callbacks like safeParse, through a spy the input carries', () => {
        const track = spy((): boolean => true);
        const tracked = p
            .object({ track: p.unknown() })
            .refine((value) => (value as Tracked).track(), { code: 'custom' });
        const changingTracked = p
            .object({ track: p.unknown(), label: p.string().optional().default('x') })
            .refine((value) => (value as Tracked).track(), { code: 'custom' });
        const plainMap = p.map(p.string(), tracked);
        const plainInput = new Map([
            ['a', { track }],
            ['b', { track }],
        ]);
        const cases: [p.Schema<unknown>, unknown][] = [
            [plainMap, plainInput],
            // An optional root keeps compiled is off its shape check, so the entry-by-entry check runs.
            [plainMap.optional(), plainInput],
            [p.map(changingTracked, p.number()), new Map([[{ track }, 1]])],
            [p.map(changingTracked, tracked), new Map([[{ track }, { track }]])],
            [
                p.map(p.string().optional().default('x'), tracked),
                new Map<unknown, unknown>([
                    [undefined, { track }],
                    ['y', { track }],
                ]),
            ],
        ];
        for (const [schema, input] of cases) {
            expect(schema.is(input)).toBe(true);
            expect(callsUnder(track, () => schema.is(input))).toEqual(callsUnder(track, () => schema.safeParse(input)));
        }
    });

    it('calls callbacks in changing keys like safeParse, and stops at the first repeat', () => {
        const keySpy = spy((_value: string): boolean => true);
        const schema = p.map(p.string().optional().default('x').refine(keySpy, { code: 'custom' }), p.number());
        const accepted = new Map<unknown, number>([
            [undefined, 1],
            ['y', 2],
        ]);
        expect(schema.is(accepted)).toBe(true);
        expect(callsUnder(keySpy, () => schema.is(accepted))).toEqual(
            callsUnder(keySpy, () => schema.safeParse(accepted)),
        );
        const repeatLast = new Map<unknown, number>([
            [undefined, 1],
            ['x', 2],
        ]);
        const repeatMiddle = new Map<unknown, number>([
            [undefined, 1],
            ['x', 2],
            ['z', 3],
        ]);
        for (const rejected of [repeatLast, repeatMiddle]) {
            expect(schema.is(rejected)).toBe(false);
            expect(schema.safeParse(rejected).ok).toBe(false);
            expect(callsUnder(keySpy, () => schema.is(rejected)).length).toBeLessThanOrEqual(
                callsUnder(keySpy, () => schema.safeParse(rejected)).length,
            );
        }
        expect(callsUnder(keySpy, () => schema.is(repeatMiddle))).toEqual([['x'], ['x']]);
    });

    it('checks no key after the first repeat', () => {
        // Throwing past the repeat makes a later check observable in a compiled build, where a spy can't be compiled.
        const key = p
            .string()
            .optional()
            .default('x')
            .refine(
                (value) => {
                    if (value === 'later') {
                        throw new Error('checked a key after the repeat');
                    }
                    return true;
                },
                { code: 'custom' },
            );
        const input = new Map<unknown, number>([
            [undefined, 1],
            ['x', 2],
            ['later', 3],
        ]);
        expect(p.map(key, p.number()).is(input)).toBe(false);
    });
});

describe('is on record', () => {
    it('agrees', () => {
        const ownProtoKey = JSON.parse('{"__proto__": 1}');
        agreementProperty(p.record(p.number()), fc.dictionary(fc.string(), fc.double({ noNaN: true })), [ownProtoKey]);
        agreementProperty(p.record(p.string()), fc.dictionary(fc.string(), fc.string()), [ownProtoKey]);
    });

    it('agrees with optional and default values', () => {
        const values = fc.dictionary(fc.string(), fc.option(fc.integer(), { nil: undefined }));
        agreementProperty(p.record(p.number().optional()), values);
        agreementProperty(p.record(p.number().optional().default(0)), values);
    });
});

function deepFreeze(value: unknown): unknown {
    if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) {
            deepFreeze(child);
        }
    }
    return value;
}

describe('is on object', () => {
    const fields = fc.record(
        {
            a: fc.double({ noNaN: true }),
            b: fc.string(),
            c: fc.record({ d: fc.integer() }),
            e: fc.option(fc.boolean(), { nil: undefined }),
        },
        { requiredKeys: ['a', 'b', 'c'] },
    );
    // An extra `e` would stand in for the optional field when `known` leaves it out.
    const extraKey = fc.string().filter((key) => key !== 'e');
    const withExtras = fc.tuple(fields, fc.dictionary(extraKey, fc.anything())).map(([known, extra]) => ({
        ...extra,
        ...known,
    }));
    const shape = {
        a: p.number(),
        b: p.string(),
        c: p.object({ d: p.number() }),
        e: p.boolean().optional(),
    };
    const modes = [
        ['strict', p.object(shape).strict()],
        ['strip', p.object(shape).strip()],
        ['passthrough', p.object(shape).passthrough()],
    ] as const;

    for (const [mode, schema] of modes) {
        const valid = mode === 'strict' ? fields : withExtras;

        it(`agrees in ${mode} mode`, () => {
            agreementProperty(schema, valid);
            agreesWithSafeParse(schema, fc.oneof(fields, withExtras));
        });

        it(`agrees on frozen inputs in ${mode} mode`, () => {
            agreementProperty(schema, valid.map(deepFreeze));
            agreesWithSafeParse(schema, fc.oneof(fields, withExtras).map(deepFreeze));
        });
    }

    it('agrees with a default field', () => {
        const schema = p.object({ a: p.number(), b: p.string().optional().default('x') });
        agreementProperty(
            schema,
            fc.record({ a: fc.double({ noNaN: true }), b: fc.string() }, { requiredKeys: ['a'] }),
        );
        const nullableDefault = p.object({ a: p.number(), b: p.string().nullable().optional().default('x') });
        agreementProperty(
            nullableDefault,
            fc.record({ a: fc.double({ noNaN: true }), b: fc.option(fc.string()) }, { requiredKeys: ['a'] }),
        );
    });

    it('agrees with an optional field', () => {
        const schema = p.object({ a: p.number(), b: p.string().optional() });
        agreementProperty(
            schema,
            fc.record(
                { a: fc.double({ noNaN: true }), b: fc.option(fc.string(), { nil: undefined }) },
                { requiredKeys: ['a'] },
            ),
        );
    });

    it('agrees with a missing field whose default is refined', () => {
        const shape = {
            a: p.number(),
            f: p
                .string()
                .optional()
                .default('x')
                .refine((value) => value === 'y', { code: 'not_y' }),
        };
        const schemas = [p.object(shape).strict(), p.object(shape).strip(), p.object(shape).passthrough()];
        const absent = Symbol('absent');
        const field = fc.option(fc.oneof(fc.constantFrom('x', 'y', undefined, null), fc.string()), { nil: absent });
        fc.assert(
            fc.property(fc.constantFrom(...schemas), field, (schema, f) => {
                const input = f === absent ? { a: 1 } : { a: 1, f };
                expect(schema.is(input)).toBe(f === 'y');
                expect(schema.safeParse(input).ok).toBe(f === 'y');
            }),
        );
        const predicate = spy((value: string): boolean => value === 'y');
        const spied = p.object({
            a: p.number(),
            f: p.string().optional().default('x').refine(predicate, { code: 'not_y' }),
        });
        expect(callsUnder(predicate, () => spied.is({ a: 1 }))).toEqual(
            callsUnder(predicate, () => spied.safeParse({ a: 1 })),
        );
    });

    it('requires a nullable field to be present', () => {
        const shape = { a: p.number().nullable() };
        const schemas = [p.object(shape).strict(), p.object(shape).strip(), p.object(shape).passthrough()];
        const absent = Symbol('absent');
        const field = fc.option(fc.oneof(fc.constantFrom(undefined, null), fc.double(), fc.anything()), {
            nil: absent,
        });
        fc.assert(
            fc.property(fc.constantFrom(...schemas), field, (schema, a) => {
                const input = a === absent ? {} : { a };
                const expected = a === null || (typeof a === 'number' && !Number.isNaN(a));
                expect(schema.is(input)).toBe(expected);
                expect(schema.safeParse(input).ok).toBe(expected);
            }),
        );
    });

    describe('derived shapes', () => {
        const base = p.object({ a: p.number(), b: p.string(), c: p.boolean().optional() });
        const other = p.object({ d: p.number(), b: p.number() });
        const derived = [
            base.pick('a', 'b'),
            base.omit('a'),
            base.merge(other),
            base.partial(),
            base.partial('a'),
            base.required(),
            base.strict().pick('a'),
            base.passthrough().omit('c'),
        ];
        const loose = fc.record(
            {
                a: fc.oneof(fc.double({ noNaN: true }), fc.string()),
                b: fc.oneof(fc.string(), fc.double({ noNaN: true })),
                c: fc.option(fc.boolean(), { nil: undefined }),
                d: fc.double({ noNaN: true }),
                z: fc.integer(),
            },
            { requiredKeys: [] },
        );
        for (const [index, schema] of derived.entries()) {
            it(`agrees on derived shape ${index}`, () => {
                agreesWithSafeParse(schema, loose);
                agreesWithSafeParse(schema, fc.oneof(loose, nearMiss));
            });
        }
    });

    describe('exotic inputs', () => {
        class Point {
            a = 1;
        }
        const exotic = (): unknown[] => {
            const symbolKeyed = { a: 1, [Symbol('s')]: 2 };
            const hidden = { a: 1 };
            Object.defineProperty(hidden, 'extra', { value: 1, enumerable: false });
            const hiddenField = {};
            Object.defineProperty(hiddenField, 'a', { value: 1, enumerable: false });
            const hiddenWrong = {};
            Object.defineProperty(hiddenWrong, 'a', { value: 'x', enumerable: false });
            const nullProto = Object.create(null) as Record<string, unknown>;
            nullProto.a = 1;
            const nullProtoWrong = Object.create(null) as Record<string, unknown>;
            nullProtoWrong.a = 'x';
            return [
                symbolKeyed,
                hidden,
                hiddenField,
                hiddenWrong,
                nullProto,
                nullProtoWrong,
                new Point(),
                [],
                [1],
                new String('x'),
                {},
                { a: 1, b: 2 },
                { a: 'x' },
                null,
                'x',
            ];
        };

        for (const [mode, schema] of [
            ['strict', p.object({ a: p.number() }).strict()],
            ['strip', p.object({ a: p.number() }).strip()],
            ['passthrough', p.object({ a: p.number() }).passthrough()],
            ['strict derived', p.object({ a: p.number(), b: p.string() }).pick('a').strict()],
        ] as const) {
            it(`agrees in ${mode} mode`, () => {
                agreesWithSafeParse(schema, nearMiss, exotic());
            });
        }
    });

    describe('strict key scan', () => {
        const shape = { a: p.number(), b: p.string(), c: p.boolean() };
        const fieldValues: Record<string, unknown> = { a: 1, b: 'x', c: true };
        const keyOrder = fc.shuffledSubarray(['a', 'b', 'c'], { minLength: 3, maxLength: 3 });
        const build = (order: readonly string[], hiddenKey: string | undefined, unknownKey: boolean): object => {
            const input: Record<string, unknown> = {};
            for (const key of order) {
                Object.defineProperty(input, key, {
                    value: fieldValues[key],
                    enumerable: key !== hiddenKey,
                    writable: true,
                    configurable: true,
                });
            }
            if (unknownKey) {
                input.z = 1;
            }
            return input;
        };

        // In the compiled parity run, a refine root and an unknown key both take the reject path's key scan.
        for (const [label, schema] of [
            ['refine over strict', p.object(shape).refine(() => true, { code: 'never' })],
            ['strict', p.object(shape)],
        ] as const) {
            it(`accepts declared keys in any order and rejects an unknown key (${label})`, () => {
                fc.assert(
                    fc.property(keyOrder, fc.boolean(), (order, unknownKey) => {
                        const input = build(order, undefined, unknownKey);
                        expect(schema.is(input)).toBe(!unknownKey);
                        expect(schema.safeParse(input).ok).toBe(!unknownKey);
                    }),
                );
            });

            it(`accepts a non-enumerable required field in any key order (${label})`, () => {
                fc.assert(
                    fc.property(keyOrder, fc.constantFrom('a', 'b', 'c'), (order, hiddenKey) => {
                        const input = build(order, hiddenKey, false);
                        expect(schema.is(input)).toBe(true);
                        expect(schema.safeParse(input).ok).toBe(true);
                    }),
                );
            });
        }
    });

    it('treats an own __proto__ key as an unknown key', () => {
        const parsed = JSON.parse('{"__proto__": {"a": 1}, "a": 1}');
        for (const [schema, expected] of [
            [p.object({ a: p.number() }).strict(), false],
            [p.object({ a: p.number() }).strip(), true],
            [p.object({ a: p.number() }).passthrough(), true],
        ] as const) {
            expect(schema.is(parsed)).toBe(expected);
            expect(schema.safeParse(parsed).ok).toBe(expected);
        }
    });

    it('agrees on a __proto__ field', () => {
        const parsed = JSON.parse('{"__proto__": 1}');
        const schema = p.object({ ['__proto__']: p.number() });
        expect(schema.is(parsed)).toBe(schema.safeParse(parsed).ok);
    });

    describe('fields named after Object.prototype members', () => {
        const shape = {
            constructor: p.string(),
            toString: p.string().optional(),
            valueOf: p.number().optional().default(0),
        };
        const schemas = [
            ['strict', p.object(shape).strict()],
            ['strip', p.object(shape).strip()],
            ['passthrough', p.object(shape).passthrough()],
        ] as const;
        const absent = Symbol('absent');
        const field = (right: fc.Arbitrary<unknown>, wrong: fc.Arbitrary<unknown>): fc.Arbitrary<unknown> =>
            fc.oneof(fc.constant(absent), fc.constant(undefined), right, wrong);
        const build = (entries: [string, unknown][], nullPrototype: boolean): object => {
            const target = nullPrototype ? Object.create(null) : {};
            for (const [key, value] of entries) {
                if (value !== absent) {
                    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
                }
            }
            return target;
        };

        it('reads only own fields, in every mode', () => {
            fc.assert(
                fc.property(
                    fc.constantFrom(...schemas),
                    field(fc.string(), fc.integer()),
                    field(fc.string(), fc.integer()),
                    field(fc.double({ noNaN: true }), fc.oneof(fc.string(), fc.constant(Number.NaN))),
                    fc.constantFrom(absent, 'extra', '__proto__'),
                    fc.boolean(),
                    ([mode, schema], constructorValue, toStringValue, valueOfValue, unknownKey, nullPrototype) => {
                        const input = build(
                            [
                                ['constructor', constructorValue],
                                ['toString', toStringValue],
                                ['valueOf', valueOfValue],
                                [String(unknownKey), unknownKey === absent ? absent : {}],
                            ],
                            nullPrototype,
                        );
                        const expected =
                            typeof constructorValue === 'string' &&
                            (toStringValue === absent ||
                                toStringValue === undefined ||
                                typeof toStringValue === 'string') &&
                            (valueOfValue === absent ||
                                valueOfValue === undefined ||
                                (typeof valueOfValue === 'number' && !Number.isNaN(valueOfValue))) &&
                            (mode !== 'strict' || unknownKey === absent);
                        expect(schema.is(input)).toBe(expected);
                        expect(schema.safeParse(input).ok).toBe(expected);
                    },
                ),
                { numRuns: 1000 },
            );
        });
    });

    it('throws like safeParse when a getter throws', () => {
        const input = {
            get a(): number {
                throw new Error('boom');
            },
        };
        const schema = p.object({ a: p.number() });
        expect(() => schema.is(input)).toThrow();
        expect(() => schema.safeParse(input)).toThrow();
    });
});

describe('is on union', () => {
    it('agrees on a regular union of mixed kinds', () => {
        agreementProperty(
            p.union(p.string().min(2), p.number().int(), p.array(p.boolean()), p.object({ a: p.string() })),
            fc.oneof(fc.string({ minLength: 2 }), fc.integer(), fc.array(fc.boolean()), fc.record({ a: fc.string() })),
        );
    });

    it('accepts an input whose keys match one strict member exactly', () => {
        const memberKeys = fc.subarray(['a', 'b', 'c'], { minLength: 1 });
        const strictObjectOf = (keys: readonly string[]): p.Schema<unknown> =>
            p.object(Object.fromEntries(keys.map((key) => [key, p.number()]))).strict();
        fc.assert(
            fc.property(memberKeys, memberKeys, fc.subarray(['a', 'b', 'c']), (firstKeys, secondKeys, inputKeys) => {
                const schema = p.union(strictObjectOf(firstKeys), strictObjectOf(secondKeys));
                const input = Object.fromEntries(inputKeys.map((key) => [key, 1]));
                const sameKeys = (keys: readonly string[]): boolean =>
                    keys.length === inputKeys.length && keys.every((key) => inputKeys.includes(key));
                const expected = sameKeys(firstKeys) || sameKeys(secondKeys);
                expect(schema.is(input)).toBe(expected);
                expect(schema.safeParse(input).ok).toBe(expected);
            }),
        );
    });

    it('agrees on a discriminated union, including a missing and an unknown discriminator', () => {
        const schema = p.union(
            p.object({ kind: p.literal('a'), value: p.string() }),
            p.object({ kind: p.literal('b'), value: p.number() }),
        );
        agreementProperty(
            schema,
            fc.oneof(
                fc.record({ kind: fc.constant('a'), value: fc.string() }),
                fc.record({ kind: fc.constant('b'), value: fc.double({ noNaN: true }) }),
            ),
        );
        agreesWithSafeParse(
            schema,
            fc.oneof(
                fc.record({ value: fc.string() }),
                fc.record({ kind: fc.string(), value: fc.string() }),
                fc.record({ kind: fc.constantFrom('a', 'b'), value: fc.anything() }),
            ),
        );
    });

    it('agrees on a literal-set union, including NaN and negative zero', () => {
        const schema = p.union(p.literal('a'), p.literal(1), p.literal(Number.NaN as never), p.literal(0));
        agreementProperty(schema, fc.constantFrom<unknown>('a', 1, Number.NaN, 0, -0));
        agreesWithSafeParse(schema, fc.constantFrom<unknown>('b', 2, -0, 0, Number.NaN, undefined, null));
    });

    it('accepts through a later member after the first fails deep inside', () => {
        const schema = p.union(
            p.object({ a: p.object({ b: p.array(p.number()) }) }),
            p.object({ a: p.object({ b: p.array(p.string()) }) }),
        );
        agreementProperty(schema, fc.record({ a: fc.record({ b: fc.array(fc.string(), { minLength: 1 }) }) }));
        agreesWithSafeParse(
            schema,
            fc.record({ a: fc.record({ b: fc.array(fc.oneof(fc.string(), fc.double(), fc.boolean())) }) }),
        );
    });

    // An optional root keeps compiled `is` off its shape check, so these unions run member by member.
    it('accepts through a later member after the first fails deep inside an optional union', () => {
        const schema = p
            .union(
                p.object({ a: p.object({ b: p.array(p.number()) }) }),
                p.object({ a: p.object({ b: p.array(p.string()) }) }),
            )
            .optional();
        agreementProperty(schema, fc.record({ a: fc.record({ b: fc.array(fc.string(), { minLength: 1 }) }) }));
        agreesWithSafeParse(
            schema,
            fc.record({ a: fc.record({ b: fc.array(fc.oneof(fc.string(), fc.double(), fc.boolean())) }) }),
        );
    });

    it('accepts through a later member after a union inside the first fails', () => {
        const first = p.union(p.number(), p.boolean());
        const second = p.union(p.string(), p.array(p.string()));
        const direct = p.union(first, second).optional();
        const wrapped = p.union(p.object({ value: first }), p.object({ value: second })).optional();
        const value = fc.oneof(fc.double({ noNaN: true }), fc.boolean(), fc.string(), fc.array(fc.string()));
        const nearValue = fc.oneof(fc.array(fc.oneof(fc.string(), fc.integer())), fc.constant(null));
        agreementProperty(direct, value);
        agreesWithSafeParse(direct, nearValue);
        agreementProperty(wrapped, fc.record({ value }));
        agreesWithSafeParse(wrapped, fc.record({ value: nearValue }));
    });

    it('accepts through a later member after a discriminated union inside the first fails', () => {
        const shapeOf = (size: p.Schema<unknown>) =>
            p.union(p.object({ kind: p.literal('circle'), size }), p.object({ kind: p.literal('square'), size }));
        const direct = p.union(shapeOf(p.number()), shapeOf(p.string())).optional();
        const wrapped = p
            .union(p.object({ shape: shapeOf(p.number()) }), p.object({ shape: shapeOf(p.string()) }))
            .optional();
        const kind = fc.constantFrom('circle', 'square');
        const shape = fc.record({ kind, size: fc.oneof(fc.double({ noNaN: true }), fc.string()) });
        const nearShape = fc.record({ kind: fc.oneof(kind, fc.string()), size: fc.oneof(fc.boolean(), fc.string()) });
        agreementProperty(direct, shape);
        agreesWithSafeParse(direct, nearShape);
        agreementProperty(wrapped, fc.record({ shape }));
        agreesWithSafeParse(wrapped, fc.record({ shape: nearShape }));
    });

    it('rejects an unknown discriminator value', () => {
        const schema = p.union(
            p.object({ kind: p.literal('a'), value: p.string() }),
            p.object({ kind: p.literal('b'), value: p.number() }),
        );
        const unknownKind = fc.oneof(
            fc.string().filter((kind) => kind !== 'a' && kind !== 'b'),
            fc.double(),
            fc.constantFrom(null, undefined, true),
        );
        fc.assert(
            fc.property(unknownKind, fc.oneof(fc.string(), fc.double()), (kind, value) => {
                expect(schema.is({ kind, value })).toBe(false);
                expect(schema.safeParse({ kind, value }).ok).toBe(false);
            }),
        );
    });
});

describe('is on lazy', () => {
    it('agrees for a non-recursive lazy', () => {
        agreementProperty(
            p.lazy(() => p.string().min(2)),
            fc.string({ minLength: 2 }),
        );
    });

    interface Tree {
        value: number;
        children: Tree[];
    }

    const treeSchema: p.Schema<Tree> = p.lazy(() => p.object({ value: p.number(), children: p.array(treeSchema) }));

    it('agrees on a recursive tree', () => {
        const { tree } = fc.letrec<{ tree: Tree }>((tie) => ({
            tree: fc.oneof(
                { depthSize: 'small', maxDepth: 4 },
                fc.record({ value: fc.double({ noNaN: true }), children: fc.constant<Tree[]>([]) }),
                fc.record({
                    value: fc.double({ noNaN: true }),
                    children: fc.array(tie('tree'), { maxLength: 3 }),
                }),
            ),
        }));
        agreementProperty(treeSchema, tree);
    });

    it('returns false like safeParse when nested too deep', () => {
        interface List {
            next: List | null;
        }
        const listSchema: p.Schema<List> = p.lazy(() => p.object({ next: listSchema.nullable() }));
        let value: List = { next: null };
        for (let index = 0; index < 50; index++) {
            value = { next: value };
        }
        expect(listSchema.is(value, { maxDepth: 10 })).toBe(false);
        expect(listSchema.safeParse(value, { maxDepth: 10 }).ok).toBe(false);
        expect(listSchema.is(value)).toBe(true);
    });

    function chainOf(levels: number, leafValue: unknown): unknown {
        let node: unknown = { value: leafValue, children: [] };
        for (let level = 1; level < levels; level++) {
            node = { value: level, children: [node] };
        }
        return node;
    }

    it('accepts nesting up to maxDepth and rejects it past maxDepth', () => {
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max: 40 }), (levels, maxDepth) => {
                const value = chainOf(levels, 0);
                expect(treeSchema.is(value, { maxDepth })).toBe(levels <= maxDepth);
                expect(treeSchema.safeParse(value, { maxDepth }).ok).toBe(levels <= maxDepth);
            }),
        );
    });

    it('rejects a tree with a bad value deep inside', () => {
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 40 }), fc.oneof(fc.string(), fc.boolean()), (levels, leafValue) => {
                const value = chainOf(levels, leafValue);
                expect(treeSchema.is(value)).toBe(false);
                expect(treeSchema.safeParse(value).ok).toBe(false);
            }),
        );
    });

    it('agrees on a union with a recursive member', () => {
        type Nested = string | Nested[];
        const nestedSchema: p.Schema<Nested> = p.lazy(() => p.union(p.string(), p.array(nestedSchema)));
        const { nested } = fc.letrec<{ nested: Nested }>((tie) => ({
            nested: fc.oneof(
                { depthSize: 'small', maxDepth: 4 },
                fc.string(),
                fc.array(tie('nested'), { maxLength: 3 }),
            ),
        }));
        agreementProperty(nestedSchema, nested);

        const treeOrText = p.union(treeSchema, p.string());
        agreementProperty(
            treeOrText,
            fc.oneof(
                fc.string(),
                fc.integer({ min: 1, max: 10 }).map((levels) => chainOf(levels, 0)),
            ),
        );
        agreesWithSafeParse(
            treeOrText,
            fc.integer({ min: 1, max: 10 }).map((levels) => chainOf(levels, 'x')),
        );
    });

    it('accepts through a later member after a recursive member fails deep inside', () => {
        const anyChain = p.object({ value: p.unknown(), children: p.array(p.unknown()) });
        const schema = p.union(treeSchema, anyChain).optional();
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 40 }), fc.oneof(fc.string(), fc.boolean()), (levels, leafValue) => {
                const value = chainOf(levels, leafValue);
                expect(schema.is(value)).toBe(true);
                expect(schema.safeParse(value).ok).toBe(true);
            }),
        );
    });

    it('agrees on a recursive schema whose sets can change their elements, at any maxDepth', () => {
        interface TaggedNode {
            tags: Set<string | undefined>;
            children: Set<TaggedNode>;
        }
        const taggedSchema: p.Schema<unknown> = p.lazy(() =>
            p.object({ tags: p.set(p.string().optional().default('x')), children: p.set(taggedSchema) }),
        );
        const tags = (allowDuplicateDefault: boolean) =>
            fc
                .uniqueArray(allowDuplicateDefault ? fc.constantFrom(undefined, 'x', 'y') : fc.string(), {
                    maxLength: 3,
                })
                .map((items) => new Set<string | undefined>(items));
        const nodes = (allowDuplicateDefault: boolean) =>
            fc.letrec<{ node: TaggedNode }>((tie) => ({
                node: fc.record({
                    tags: tags(allowDuplicateDefault),
                    children: fc
                        .oneof(
                            { depthSize: 'small', maxDepth: 3 },
                            fc.constant([]),
                            fc.array(tie('node'), { maxLength: 2 }),
                        )
                        .map((items) => new Set(items)),
                }),
            })).node;
        agreementProperty(taggedSchema, nodes(false));
        fc.assert(
            fc.property(nodes(true), fc.integer({ min: 1, max: 5 }), (value, maxDepth) => {
                expect(taggedSchema.is(value, { maxDepth })).toBe(taggedSchema.safeParse(value, { maxDepth }).ok);
            }),
        );
    });

    it('reads a deep recursive set or map about as often as safeParse does', () => {
        const counter: ReadCounter = { reads: 0 };
        // Each node leaves out its defaulted label, so every level changes and needs the full parse.
        const chain = (levels: number, childrenOf: (child: unknown) => unknown, leafChildren: unknown): unknown =>
            readCountedChain(counter, levels, childrenOf, leafChildren);
        const label = p.string().optional().default('x');
        const setNode: p.Schema<unknown> = p.lazy(() => p.object({ label, children: p.set(setNode) }));
        const mapKeyNode: p.Schema<unknown> = p.lazy(() =>
            p.object({ label, children: p.map(mapKeyNode, p.number()) }),
        );
        const mapValueNode: p.Schema<unknown> = p.lazy(() => p.object({ label, children: p.map(label, mapValueNode) }));
        const shapes = [
            { name: 'set', schema: setNode, value: chain(200, (child) => new Set([child]), new Set()) },
            { name: 'map key', schema: mapKeyNode, value: chain(200, (child) => new Map([[child, 1]]), new Map()) },
            {
                name: 'map value',
                schema: mapValueNode,
                value: chain(200, (child) => new Map([[undefined, child]]), new Map()),
            },
        ];
        const tooManyReads: string[] = [];
        for (const { name, schema, value } of shapes) {
            const isReads = readsDuring(counter, () => expect(schema.is(value)).toBe(true));
            const parseReads = readsDuring(counter, () => expect(schema.safeParse(value).ok).toBe(true));
            if (isReads > 2 * parseReads) {
                tooManyReads.push(`${name}: is read ${isReads} times, safeParse ${parseReads}`);
            }
        }
        expect(tooManyReads).toEqual([]);
    });

    it('works through a frozen set whose lazy elements can change', () => {
        const element = p.lazy(() => p.object({ a: p.literal('x').optional().default('x') }));
        const schema = p.set(element);
        // Parsing resolves the lazy schema, which can't store it once frozen, without storing any `is` answer.
        expect(element.safeParse({}).ok).toBe(true);
        deepFreeze(schema);
        for (let round = 0; round < 2; round++) {
            expect(schema.is(new Set([{}, { a: 'x' }]))).toBe(true);
            for (const input of [new Set([{ a: 'y' }]), new Set([{}, { a: 1 }]), new Set(), [{}]]) {
                expect(schema.is(input)).toBe(schema.safeParse(input).ok);
            }
        }
    });

    it('counts a shared non-recursive lazy boundary against maxDepth', () => {
        const address = p.lazy(() => p.object({ city: p.string() }));
        const schema = p.object({ home: address, work: address });
        agreementProperty(
            schema,
            fc.record({ home: fc.record({ city: fc.string() }), work: fc.record({ city: fc.string() }) }),
        );
        const value = { home: { city: 'Lisboa' }, work: { city: 'Tokyo' } };
        const nestedBoundary = p.lazy(() => p.object({ child: address }));
        const nestedValue = { child: { city: 'Lisboa' } };
        fc.assert(
            fc.property(fc.integer({ min: 1, max: 4 }), (maxDepth) => {
                expect(schema.is(value, { maxDepth })).toBe(maxDepth >= 1);
                expect(schema.safeParse(value, { maxDepth }).ok).toBe(maxDepth >= 1);
                expect(nestedBoundary.is(nestedValue, { maxDepth })).toBe(maxDepth >= 2);
                expect(nestedBoundary.safeParse(nestedValue, { maxDepth }).ok).toBe(maxDepth >= 2);
            }),
        );
    });
});

describe('is on refine and chain', () => {
    const stringToInteger = p.string().chain(p.number().int(), (value) => {
        const parsed = Number(value);
        return Number.isNaN(parsed) ? p.err('not_a_number') : p.ok(parsed);
    });

    it('agrees for a refine over a leaf', () => {
        agreementProperty(
            p.string().refine((value) => value.length % 2 === 0, { code: 'odd_length' }),
            fc.string().map((value) => value + value),
        );
    });

    it('agrees for a refine over a strict object', () => {
        const schema = p
            .object({ a: p.number(), b: p.string() })
            .strict()
            .refine((value) => value.b.length <= 3, { code: 'too_long' });
        agreementProperty(schema, fc.record({ a: fc.double({ noNaN: true }), b: fc.string({ maxLength: 3 }) }));
        agreesWithSafeParse(schema, fc.record({ a: fc.double({ noNaN: true }), b: fc.string({ maxLength: 6 }) }));
    });

    it('agrees for a refine over a strict object with a default field and unknown keys', () => {
        const schema = p
            .object({ a: p.number(), d: p.number().optional().default(0) })
            .strict()
            .refine((value) => value.d === 0, { code: 'not_default' });
        const known = fc.record(
            { a: fc.oneof(fc.double({ noNaN: true }), fc.string()), d: fc.option(fc.integer(), { nil: undefined }) },
            { requiredKeys: [] },
        );
        const extra = fc.dictionary(fc.string(), fc.anything(), { maxKeys: 2 });
        agreesWithSafeParse(
            schema,
            fc.oneof(
                known,
                fc.tuple(extra, known).map(([unknownKeys, knownKeys]) => ({ ...unknownKeys, ...knownKeys })),
                fc.tuple(known, extra).map(([knownKeys, unknownKeys]) => ({ ...knownKeys, ...unknownKeys })),
            ),
            [{ extra: 1, a: 1 }, { a: 1, extra: 1 }, { a: 1 }, { a: 1, d: 1 }],
        );
    });

    it('agrees for a refine over a strip object with extra keys', () => {
        const schema = p
            .object({ a: p.number() })
            .strip()
            .refine((value) => Object.keys(value).length === 1, { code: 'extra_keys' });
        agreementProperty(
            schema,
            fc
                .tuple(fc.double({ noNaN: true }), fc.dictionary(fc.string(), fc.anything()))
                .map(([a, extra]) => ({ ...extra, a })),
        );
    });

    it('agrees for a refine over an array with a default element', () => {
        agreementProperty(
            p
                .array(p.number().optional().default(0))
                .refine((value) => value.every((element) => typeof element === 'number'), { code: 'not_filled' }),
            fc.array(fc.option(fc.integer(), { nil: undefined })),
        );
    });

    it('agrees for a refine that rejects some valid inner values', () => {
        const schema = p.number().refine((value) => value >= 0, { code: 'negative' });
        agreementProperty(schema, fc.double({ min: 0, noNaN: true }));
        agreesWithSafeParse(schema, fc.double({ noNaN: true }));
    });

    it('agrees for a chain whose transformer can fail', () => {
        const schema = p.number().chain(p.number(), (value) => (value >= 0 ? p.ok(value) : p.err('negative')));
        agreementProperty(schema, fc.double({ min: 0, noNaN: true }));
        agreesWithSafeParse(schema, fc.double({ noNaN: true }));
    });

    it('agrees for a chain from string to number', () => {
        agreementProperty(stringToInteger, fc.integer().map(String));
        agreesWithSafeParse(stringToInteger, fc.oneof(fc.string(), fc.double().map(String)));
    });

    it('agrees for a refine of a chain', () => {
        const schema = stringToInteger.refine((value) => value >= 0, { code: 'negative' });
        agreementProperty(schema, fc.nat().map(String));
        agreesWithSafeParse(schema, fc.oneof(fc.integer().map(String), fc.string()));
    });

    it('agrees for a chain of an optional', () => {
        const schema = p
            .string()
            .optional()
            .chain(p.string().min(1), (value) => p.ok(value ?? 'none'));
        agreementProperty(schema, fc.option(fc.string({ minLength: 1 }), { nil: undefined }));
        agreesWithSafeParse(schema, fc.option(fc.string(), { nil: undefined }));
    });

    it('gives refine the same value as safeParse', () => {
        const predicate = spy((value: { a: number }): boolean => !('extra' in value));
        const schema = p.object({ a: p.number() }).strip().refine(predicate, { code: 'extra' });
        const input = { a: 1, extra: 1 };
        expect(schema.is(input)).toBe(true);
        expect(schema.safeParse(input).ok).toBe(true);
        expect(callsUnder(predicate, () => schema.is(input))).toEqual(
            callsUnder(predicate, () => schema.safeParse(input)),
        );
    });

    it('gives a chain transformer the same value as safeParse', () => {
        const transformer = spy((value: { a: number }) => p.ok(value));
        const schema = p
            .object({ a: p.number() })
            .strip()
            .chain(p.object({ a: p.number() }).strict(), transformer);
        const input = { a: 1, extra: 1 };
        expect(schema.is(input)).toBe(true);
        expect(schema.safeParse(input).ok).toBe(true);
        expect(callsUnder(transformer, () => schema.is(input))).toEqual(
            callsUnder(transformer, () => schema.safeParse(input)),
        );
    });

    it('returns a boolean when a predicate returns another truthy or falsy value', () => {
        const results = fc.oneof(
            fc.constantFrom(0, -0, 0n, Number.NaN, '', null, undefined),
            fc.anything({ withBigInt: true, withBoxedValues: true }),
        );
        fc.assert(
            fc.property(results, (result) => {
                const predicate = (() => result) as unknown as (value: string) => boolean;
                const refined = p.string().refine(predicate, { code: 'custom' });
                const chained = p.string().chain(refined, (value) => p.ok(value));
                for (const schema of [refined, chained]) {
                    expect(schema.is('a')).toBe(Boolean(result));
                    expect(schema.safeParse('a').ok).toBe(Boolean(result));
                }
            }),
        );
    });

    it('stops before the predicate when the inner schema fails', () => {
        const elementSpy = spy((_value: number): boolean => true);
        const outerSpy = spy((_value: number[]): boolean => true);
        const schema = p.array(p.number().refine(elementSpy, { code: 'element' })).refine(outerSpy, { code: 'outer' });
        expect(schema.is(['x', 1])).toBe(false);
        assertSpyCalls(elementSpy, 0);
        assertSpyCalls(outerSpy, 0);
    });

    it('calls callbacks like safeParse on the accepted path', () => {
        const elementSpy = spy((_value: number): boolean => true);
        const outerSpy = spy((_value: number[]): boolean => true);
        const schema = p.array(p.number().refine(elementSpy, { code: 'element' })).refine(outerSpy, { code: 'outer' });
        const input = [1, 2, 3];
        expect(schema.is(input)).toBe(true);
        for (const callback of [elementSpy, outerSpy]) {
            expect(callsUnder(callback, () => schema.is(input))).toEqual(
                callsUnder(callback, () => schema.safeParse(input)),
            );
        }
    });

    it('runs a callback inside a changing inner schema once', () => {
        const innerSpy = spy((_value: number): boolean => true);
        const outerSpy = spy((_value: unknown): boolean => true);
        const transformer = spy((value: unknown) => p.ok(value));
        const object = p.object({
            a: p.number().refine(innerSpy, { code: 'inner' }),
            b: p.number().optional().default(0),
        });
        const input = { a: 1 };
        for (const schema of [object.refine(outerSpy, { code: 'outer' }), object.chain(p.unknown(), transformer)]) {
            expect(schema.is(input)).toBe(true);
            for (const callback of [innerSpy, outerSpy, transformer]) {
                expect(callsUnder(callback, () => schema.is(input))).toEqual(
                    callsUnder(callback, () => schema.safeParse(input)),
                );
            }
        }
    });

    it('calls callbacks like safeParse on the accepted path, through a spy the input carries', () => {
        const track = spy((_label?: unknown): boolean => true);
        const schema = p
            .array(
                p
                    .object({ track: p.unknown() })
                    .refine((value) => (value as Tracked).track('element'), { code: 'element' }),
            )
            .refine((items) => (items[0] as Tracked).track('outer'), { code: 'outer' });
        const input = [{ track }, { track }, { track }];
        expect(schema.is(input)).toBe(true);
        expect(callsUnder(track, () => schema.is(input))).toEqual(callsUnder(track, () => schema.safeParse(input)));
    });

    it('gives a chain transformer the stripped and defaulted value, through a spy the input carries', () => {
        const track = spy((_value?: unknown): boolean => true);
        const schemas = [
            p
                .object({ a: p.number(), track: p.unknown(), count: p.number().optional().default(0) })
                .strip()
                .chain(p.unknown(), (value) => p.ok((value as Tracked).track(value))),
            p
                .object({
                    a: p.number().refine((value) => value > 0, { code: 'positive' }),
                    track: p.unknown(),
                    count: p.number().optional().default(0),
                })
                .strip()
                .chain(p.unknown(), (value) => p.ok((value as Tracked).track(value))),
        ];
        const input = { a: 1, track, extra: 1 };
        for (const schema of schemas) {
            expect(schema.is(input)).toBe(true);
            const isCalls = callsUnder(track, () => schema.is(input));
            expect(isCalls).toEqual(callsUnder(track, () => schema.safeParse(input)));
            expect(isCalls.length).toBeGreaterThan(0);
            for (const callArguments of isCalls) {
                expect(callArguments).toEqual([{ a: 1, track, count: 0 }]);
            }
        }
    });

    it('runs a callback inside a changing inner schema once, through a spy the input carries', () => {
        const track = spy((): boolean => true);
        const object = p.object({
            inner: p.object({ track: p.unknown() }).refine((value) => (value as Tracked).track(), { code: 'inner' }),
            track: p.unknown(),
            count: p.number().optional().default(0),
        });
        const schemas = [
            object.refine((value) => (value as Tracked).track(), { code: 'outer' }),
            object.chain(p.unknown(), (value) => p.ok((value as Tracked).track())),
        ];
        const input = { inner: { track }, track };
        for (const schema of schemas) {
            expect(schema.is(input)).toBe(true);
            expect(callsUnder(track, () => schema.is(input))).toEqual(callsUnder(track, () => schema.safeParse(input)));
        }
    });

    it('reads a deep recursive refine or chain about as often as safeParse does', () => {
        const counter: ReadCounter = { reads: 0 };
        // Each node leaves out its defaulted tag, so every level changes. Inside the loop, the callback is reachable
        // from its own inner schema.
        const tag = p.string().optional().default('x');
        const refinedLoop: p.Schema<unknown> = p.lazy(() =>
            p.object({ tag, children: p.array(refinedLoop) }).refine(() => true, { code: 'never_fires' }),
        );
        const chainedLoop: p.Schema<unknown> = p.lazy(() =>
            p.object({ tag, children: p.array(chainedLoop) }).chain(p.unknown(), (value) => p.ok(value)),
        );
        const plainLoop: p.Schema<unknown> = p.lazy(() => p.object({ tag, children: p.array(plainLoop) }));
        const shapes = [
            { name: 'refine inside the loop', schema: refinedLoop },
            { name: 'chain inside the loop', schema: chainedLoop },
            { name: 'refine outside the loop', schema: plainLoop.refine(() => true, { code: 'never_fires' }) },
            { name: 'chain outside the loop', schema: plainLoop.chain(p.unknown(), (value) => p.ok(value)) },
        ];
        const value = readCountedChain(counter, 200, (child) => [child], []);
        const tooManyReads: string[] = [];
        for (const { name, schema } of shapes) {
            const isReads = readsDuring(counter, () => expect(schema.is(value)).toBe(true));
            const parseReads = readsDuring(counter, () => expect(schema.safeParse(value).ok).toBe(true));
            if (isReads > 2 * parseReads) {
                tooManyReads.push(`${name}: is read ${isReads} times, safeParse ${parseReads}`);
            }
        }
        expect(tooManyReads).toEqual([]);
    });

    it('agrees for a refine over a recursive lazy schema', () => {
        type Node = { value: number; children: Node[] };
        const nodeSchema: p.Schema<Node> = p.lazy(() =>
            p.object({ value: p.number().optional().default(0), children: p.array(nodeSchema) }),
        );
        const schema = nodeSchema.refine((node) => node.children.every((child) => Object.hasOwn(child, 'value')), {
            code: 'unfilled',
        });
        const { tree } = fc.letrec<{ tree: unknown }>((tie) => ({
            tree: fc.record(
                {
                    value: fc.double({ noNaN: true }),
                    children: fc.oneof(
                        { depthSize: 'small', maxDepth: 3 },
                        fc.constant([]),
                        fc.array(tie('tree'), { maxLength: 3 }),
                    ),
                },
                { requiredKeys: ['children'] },
            ),
        }));
        agreementProperty(schema, tree);
    });

    it('agrees for a refine that reads the whole value each container builds', () => {
        const readsWholeValue = (value: unknown): boolean => {
            const text = (item: unknown): string => {
                if (item instanceof Map) {
                    return `map(${[...item]
                        .map(([key, entry]) => `${text(key)}=${text(entry)}`)
                        .sort()
                        .join(',')})`;
                }
                if (item instanceof Set) {
                    return `set(${[...item]
                        .map((entry) => text(entry))
                        .sort()
                        .join(',')})`;
                }
                if (Array.isArray(item)) {
                    return `array(${item.map((entry) => text(entry)).join(',')})`;
                }
                if (typeof item === 'object' && item !== null) {
                    const parts = Reflect.ownKeys(item).map((key) => {
                        const hidden = Object.prototype.propertyIsEnumerable.call(item, key) ? '' : 'hidden ';
                        return `${hidden}${String(key)}:${text(Reflect.get(item, key))}`;
                    });
                    return `object(${parts.sort().join(',')})`;
                }
                return String(item);
            };
            let hash = 0x811c9dc5;
            for (const character of text(value)) {
                hash = Math.imul(hash ^ character.charCodeAt(0), 0x01000193);
            }
            return ((hash >>> 15) & 1) === 0;
        };
        const filled = p.number().optional().default(0);
        const element = fc.constantFrom(undefined, 0, 1, 'x');
        const ownKeys = (entries: [string, unknown][]): object => {
            const target = {};
            for (const [key, entry] of entries) {
                Object.defineProperty(target, key, {
                    value: entry,
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
            }
            return target;
        };
        const cases: [p.Schema<unknown>, fc.Arbitrary<unknown>][] = [
            [p.array(filled), fc.array(element, { maxLength: 4 })],
            [p.tuple(filled, filled, filled), fc.tuple(element, element, element)],
            [
                p.record(filled),
                fc
                    .array(fc.tuple(fc.constantFrom('a', 'b', '__proto__'), element), { maxLength: 3 })
                    .map((entries) => ownKeys(entries)),
            ],
            [
                p.map(filled, p.string()),
                fc
                    .array(fc.tuple(fc.constantFrom(undefined, 0, 1), fc.constantFrom('a', 'b')), { maxLength: 3 })
                    .map((entries) => new Map(entries)),
            ],
            [
                p.map(p.string(), filled),
                fc
                    .array(fc.tuple(fc.constantFrom('a', 'b'), element), { maxLength: 3 })
                    .map((entries) => new Map(entries)),
            ],
            [
                p.set(filled),
                fc.array(fc.constantFrom(undefined, 0, 1), { maxLength: 4 }).map((entries) => new Set(entries)),
            ],
            [
                p.union(
                    p.object({ kind: p.literal('a'), value: filled }),
                    p.object({ kind: p.literal('b'), other: filled }),
                ),
                fc.record(
                    { kind: fc.constantFrom('a', 'b', 'c'), value: element, other: element },
                    { requiredKeys: ['kind'] },
                ),
            ],
            [
                p.object({ ['__proto__']: filled, value: filled }),
                fc
                    .array(fc.tuple(fc.constantFrom('__proto__', 'value'), element), { maxLength: 2 })
                    .map((entries) => ownKeys(entries)),
            ],
        ];
        for (const [inner, inputs] of cases) {
            agreesWithSafeParse(inner.refine(readsWholeValue, { code: 'whole' }), inputs);
        }
    });

    it('works through a refine over a frozen schema', () => {
        // A literal field, unlike a number or string factory field, shares no object with a factory singleton.
        const base = p.object({ a: p.literal('x') }).strip();
        deepFreeze(base);
        expect(Object.isFrozen(p.literal('x'))).toBe(false);
        expect(Object.isFrozen(p.number())).toBe(false);
        const schema = base.refine((value) => Object.keys(value).length === 1, { code: 'extra_keys' });
        for (let round = 0; round < 2; round++) {
            expect(schema.is({ a: 'x', extra: 1 })).toBe(true);
            for (const input of [{ a: 'x', extra: 1 }, { a: 1 }, { a: 'x' }, {}]) {
                expect(schema.is(input)).toBe(schema.safeParse(input).ok);
            }
        }
    });

    it("doesn't store a partial answer for a schema inside a loop", () => {
        type A = { child?: B | undefined; count: number };
        type B = { inner?: A | undefined };
        // Entered at lazyA, with child checked before count: b's only route to a part that changes its input is
        // then the loop back to lazyA, so b's answer is incomplete until the outer call finishes.
        const lazyA: p.Schema<A> = p.lazy(() => a);
        const a: p.Schema<A> = p.object({
            child: p.lazy(() => b).optional(),
            count: p.number().optional().default(0),
        });
        const b: p.Schema<B> = p.object({ inner: lazyA.optional() });
        expect(lazyA.refine(() => true, { code: 'never_fires' }).is({})).toBe(true);
        const refined = b.refine((value) => value.inner === undefined || value.inner.count === 0, {
            code: 'not_zero',
        });
        expect(refined.is({ inner: {} })).toBe(true);
        expect(refined.safeParse({ inner: {} }).ok).toBe(true);
    });

    it("doesn't store a partial callback answer for a schema inside a loop", () => {
        type A = { child?: B | undefined; tracker: unknown; count: number };
        type B = { inner?: A | undefined };
        const tracker = spy((): boolean => true);
        // Entered at lazyA, with child checked before tracker: b's only route to a callback is then the loop back to
        // lazyA, so b's answer is incomplete until the outer call finishes.
        const lazyA: p.Schema<A> = p.lazy(() => a);
        const a: p.Schema<A> = p.object({
            child: p.lazy(() => b).optional(),
            tracker: p.unknown().refine((value) => (value as typeof tracker)(), { code: 'untracked' }),
            count: p.number().optional().default(0),
        });
        const b: p.Schema<B> = p.object({ inner: lazyA.optional() });
        expect(lazyA.refine(() => true, { code: 'never_fires' }).is({ tracker })).toBe(true);
        const refined = b.refine(() => true, { code: 'never_fires' });
        const input = { inner: { tracker } };
        expect(refined.is(input)).toBe(true);
        expect(refined.safeParse(input).ok).toBe(true);
        const isCalls = callsUnder(tracker, () => refined.is(input));
        expect(isCalls).toEqual(callsUnder(tracker, () => refined.safeParse(input)));
        expect(isCalls.length).toBeGreaterThan(0);
    });

    it('never changes its input', () => {
        const value = fc.oneof(fc.double({ noNaN: true }), fc.string(), fc.constant(undefined));
        const fields: fc.Arbitrary<unknown> = fc.record({ a: value, b: value, extra: value }, { requiredKeys: [] });
        const cases: [p.Schema<unknown>, fc.Arbitrary<unknown>][] = [
            [p.object({ a: p.number() }).strip(), fields],
            [p.object({ a: p.number(), b: p.number().optional().default(0) }), fields],
            [p.array(p.number().optional().default(0)), fc.array(value)],
            [p.object({ a: p.number().optional().default(0) }).chain(p.unknown(), (input) => p.ok(input)), fields],
            [
                p.object({
                    outer: p.object({ a: p.number().optional(), b: p.number().optional().default(0) }).strip(),
                }),
                fc.record({ outer: fields }),
            ],
        ];
        const pairs = cases.flatMap(([schema, inputs]) =>
            [schema, schema.refine(() => true, { code: 'never_fires' })].map((checked) =>
                inputs.map((input) => ({ checked, input })),
            ),
        );
        fc.assert(
            fc.property(fc.oneof(...pairs), ({ checked, input }) => {
                const before = structuredClone(input);
                const answer = checked.is(input);
                expect(input).toStrictEqual(before);
                expect(answer).toBe(checked.safeParse(input).ok);
                const frozen = deepFreeze(structuredClone(input));
                expect(() => checked.is(frozen)).not.toThrow();
                expect(checked.is(frozen)).toBe(answer);
            }),
            { numRuns: 1000 },
        );
    });
});

describe('is on a strip or strict object that may be absent', () => {
    type Mode = 'strip' | 'strict';
    type ModeCase = { readonly mode: Mode; readonly schema: p.Schema<unknown> };

    const partial = p.object({ c: p.number() }).partial();
    const nestedByMode = { strip: partial.strip(), strict: partial.strict() };
    const modes: readonly Mode[] = ['strip', 'strict'];
    const present = fc.record({ c: fc.double({ noNaN: true }), extra: fc.constant(1) }, { requiredKeys: [] });

    function casesFor(build: (nested: typeof partial) => p.Schema<unknown>): fc.Arbitrary<ModeCase> {
        return fc.constantFrom(...modes.map((mode) => ({ mode, schema: build(nestedByMode[mode]) })));
    }

    function expectAnswer({ mode, schema }: ModeCase, input: unknown, nested: unknown): void {
        const expected = mode === 'strip' || typeof nested !== 'object' || nested === null || !('extra' in nested);
        expect(schema.safeParse(input).ok).toBe(expected);
        expect(schema.is(input)).toBe(expected);
    }

    it('agrees for an optional field inside a strict, strip or passthrough object', () => {
        const cases = fc.oneof(
            casesFor((nested) => p.object({ x: nested.optional() })),
            casesFor((nested) => p.object({ x: nested.optional() }).strip()),
            casesFor((nested) => p.object({ x: nested.optional() }).passthrough()),
        );
        fc.assert(
            fc.property(cases, fc.option(present, { nil: undefined }), fc.boolean(), (modeCase, nested, omit) => {
                expectAnswer(modeCase, omit && nested === undefined ? {} : { x: nested }, nested);
            }),
        );
    });

    it('agrees for an object nested inside a nullable field', () => {
        const cases = casesFor((nested) => p.object({ x: p.object({ y: nested }).nullable() }));
        fc.assert(
            fc.property(cases, fc.option(present, { nil: null }), (modeCase, nested) => {
                expectAnswer(modeCase, { x: nested === null ? null : { y: nested } }, nested);
            }),
        );
    });

    it('agrees for a nullable tuple element', () => {
        const cases = casesFor((nested) => p.tuple(nested.nullable(), p.unknown()));
        fc.assert(
            fc.property(cases, fc.option(present, { nil: null }), (modeCase, nested) => {
                expectAnswer(modeCase, [nested, 1], nested);
            }),
        );
    });

    it('agrees for an optional field of a set element', () => {
        const cases = casesFor((nested) => p.set(p.object({ b: nested }).passthrough().partial()));
        fc.assert(
            fc.property(cases, fc.option(present, { nil: undefined }), fc.boolean(), (modeCase, nested, omit) => {
                expectAnswer(modeCase, new Set([omit && nested === undefined ? {} : { b: nested }]), nested);
            }),
        );
    });

    it('agrees for a nullable map key', () => {
        const cases = casesFor((nested) => p.map(nested.nullable(), p.unknown()));
        fc.assert(
            fc.property(cases, fc.option(present, { nil: null }), (modeCase, nested) => {
                expectAnswer(modeCase, new Map([[nested, 1]]), nested);
            }),
        );
    });

    it('agrees for an optional field of a discriminated union member', () => {
        const cases = casesFor((nested) =>
            p.union(
                p.object({ type: p.literal('A'), x: nested.optional() }),
                p.object({ type: p.literal('B'), y: p.number() }),
            ),
        );
        fc.assert(
            fc.property(cases, fc.option(present, { nil: undefined }), fc.boolean(), (modeCase, nested, omit) => {
                expectAnswer(modeCase, omit && nested === undefined ? { type: 'A' } : { type: 'A', x: nested }, nested);
            }),
        );
    });
});

describe('is on a schema that reuses a child', () => {
    // Every level holds the level below twice, so a walk that forgets the answers below the top visits the leaf
    // 2^depth times. Timing that would flake, so the tests count how often the leaf works its answer out, through the
    // protected method that does the work.
    type AnswerWork = {
        _computeCanChangeInput(visiting: Set<p.Schema<unknown>>): boolean;
        _computeContainsCallback(visiting: Set<p.Schema<unknown>>): boolean;
    };
    function nest(leaf: p.Schema<unknown>): p.Schema<unknown> {
        let node = leaf;
        for (let level = 0; level < 3; level++) {
            node = p.object({ left: node, right: node });
        }
        return node;
    }

    it('works out once whether a reused child can change its input', () => {
        const leaf = p.object({ value: p.number() });
        const work = spy(leaf as unknown as AnswerWork, '_computeCanChangeInput');
        expect(p.set(nest(leaf)).is(new Set())).toBe(true);
        assertSpyCalls(work, 1);
    });

    it('works out once whether a reused child holds a callback', () => {
        // A strip leaf can change its input, so the set goes on to ask about callbacks.
        const leaf = p.object({ value: p.number() }).strip();
        const work = spy(leaf as unknown as AnswerWork, '_computeContainsCallback');
        expect(p.set(nest(leaf)).is(new Set())).toBe(true);
        assertSpyCalls(work, 1);
    });

    it('still finds what a lazy loop reaches from a schema inside the loop', () => {
        interface Loop {
            inner: { next?: Loop | undefined };
            label: string;
            name: string;
        }
        const loop: p.Schema<Loop> = p.lazy(() => outer);
        const inner = p.object({ next: loop.optional() });
        const outer = p.object({
            inner,
            label: p.string().optional().default('x'),
            name: p.string().refine(() => true, { code: 'x' }),
        });
        // Walking from the loop, `inner` meets the lazy schema already being checked, so the answer it works out
        // there misses the default and the refine. Its own check must not reuse that answer.
        expect(p.set(loop).is(new Set())).toBe(true);
        expect(inner._canChangeInput()).toBe(true);
        expect(inner._containsCallback()).toBe(true);
    });
});
