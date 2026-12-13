import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';

// Spans the full Instant range so bounds checks see pre-epoch values and sub-millisecond differences;
// zone and calendar vary but are not part of the ordering.
const zonedDateTimeArb = fc
    .tuple(
        fc.bigInt({ min: -8_640_000_000_000_000_000_000n, max: 8_640_000_000_000_000_000_000n }),
        fc.constantFrom('UTC', 'America/New_York', 'Asia/Kolkata', 'Australia/Eucla', 'Pacific/Kiritimati'),
        fc.constantFrom('iso8601', 'hebrew', 'japanese', 'islamic-umalqura'),
    )
    .map(([epochNanoseconds, timeZone, calendar]) =>
        Temporal.Instant.fromEpochNanoseconds(epochNanoseconds).toZonedDateTimeISO(timeZone).withCalendar(calendar),
    );

it('accepts valid types', () => {
    const schema = p.zonedDateTime();

    fc.assert(
        fc.property(zonedDateTimeArb, (data) => {
            const result = schema.safeParse(data);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Temporal.ZonedDateTime>();
                expect(result.value).toBe(data);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects invalid types', () => {
    const schema = p.zonedDateTime();

    fc.assert(
        fc.property(fc.anything(), (data) => {
            const result = schema.safeParse(data);
            if (!result.ok) {
                expect(result.messages()).toEqual([{ path: [], message: 'invalid_type' }]);
            } else {
                expect(result.ok).toBeFalsy();
            }
        }),
    );
});

describe('min', () => {
    const boundary = Temporal.ZonedDateTime.from('2020-01-01T00:00:00Z[UTC]');

    it('accepts at-or-after the bound, rejects before it as too_dated', () => {
        fc.assert(
            fc.property(zonedDateTimeArb, zonedDateTimeArb, (bound, value) => {
                const result = p.zonedDateTime().min(bound).safeParse(value);
                if (Temporal.ZonedDateTime.compare(value, bound) >= 0) {
                    if (result.ok) {
                        expectTypeOf(result.value).toEqualTypeOf<Temporal.ZonedDateTime>();
                        expect(result.value).toBe(value);
                    } else {
                        expect(result.ok).toBeTruthy();
                    }
                } else {
                    if (!result.ok) {
                        expect(result.messages()).toEqual([{ path: [], message: 'too_dated' }]);
                    } else {
                        expect(result.ok).toBeFalsy();
                    }
                }
            }),
            // Seed the exact boundary instant — the single input that distinguishes an inclusive bound (`>= 0`) from an
            // exclusive one. Every strictly-greater/lesser value passes under either, so fast-check, sampling
            // millisecond instants across a ~130-year span, never lands on it. Reaching it from a different time zone
            // and calendar than the bound's also pins that ordering is epoch-ns-only — compare ties at 0 regardless.
            {
                examples: [
                    [boundary, boundary.toInstant().toZonedDateTimeISO('Asia/Kolkata').withCalendar('japanese')],
                ],
            },
        );
    });

    it('is immutable', () => {
        const original = p.zonedDateTime();
        const modified = original.min(boundary);
        const branched = modified.max(Temporal.ZonedDateTime.from('2025-01-01T00:00:00Z[UTC]'));
        const rejectedByModified = Temporal.ZonedDateTime.from('2019-01-01T00:00:00Z[UTC]');
        const rejectedByBranched = Temporal.ZonedDateTime.from('2026-01-01T00:00:00Z[UTC]');
        expect(original.safeParse(rejectedByModified).ok).toBe(true);
        expect(modified.safeParse(rejectedByModified).ok).toBe(false);
        expect(modified.safeParse(rejectedByBranched).ok).toBe(true);
        expect(branched.safeParse(rejectedByBranched).ok).toBe(false);
    });
});

describe('max', () => {
    const boundary = Temporal.ZonedDateTime.from('2020-01-01T00:00:00Z[UTC]');

    it('accepts at-or-before the bound, rejects after it as too_recent', () => {
        fc.assert(
            fc.property(zonedDateTimeArb, zonedDateTimeArb, (bound, value) => {
                const result = p.zonedDateTime().max(bound).safeParse(value);
                if (Temporal.ZonedDateTime.compare(value, bound) <= 0) {
                    if (result.ok) {
                        expectTypeOf(result.value).toEqualTypeOf<Temporal.ZonedDateTime>();
                        expect(result.value).toBe(value);
                    } else {
                        expect(result.ok).toBeTruthy();
                    }
                } else {
                    if (!result.ok) {
                        expect(result.messages()).toEqual([{ path: [], message: 'too_recent' }]);
                    } else {
                        expect(result.ok).toBeFalsy();
                    }
                }
            }),
            {
                examples: [
                    [boundary, boundary.toInstant().toZonedDateTimeISO('Asia/Kolkata').withCalendar('japanese')],
                ],
            },
        );
    });

    it('is immutable', () => {
        const original = p.zonedDateTime();
        const modified = original.max(boundary);
        const branched = modified.min(Temporal.ZonedDateTime.from('2010-01-01T00:00:00Z[UTC]'));
        const rejectedByModified = Temporal.ZonedDateTime.from('2021-01-01T00:00:00Z[UTC]');
        const rejectedByBranched = Temporal.ZonedDateTime.from('2009-01-01T00:00:00Z[UTC]');
        expect(original.safeParse(rejectedByModified).ok).toBe(true);
        expect(modified.safeParse(rejectedByModified).ok).toBe(false);
        expect(modified.safeParse(rejectedByBranched).ok).toBe(true);
        expect(branched.safeParse(rejectedByBranched).ok).toBe(false);
    });
});

describe('contradictory bounds', () => {
    const lower = Temporal.ZonedDateTime.from('2020-01-01T00:00:00Z[UTC]');
    const upper = Temporal.ZonedDateTime.from('2019-01-01T00:00:00Z[UTC]');

    it('throws when the minimum exceeds the maximum', () => {
        expect(() => p.zonedDateTime().min(lower).max(upper)).toThrow('Minimum must not exceed maximum.');
        expect(() => p.zonedDateTime().max(upper).min(lower)).toThrow('Minimum must not exceed maximum.');
    });

    it('allows equal minimum and maximum', () => {
        expect(() => p.zonedDateTime().min(lower).max(lower)).not.toThrow();
    });
});

it('accepts optional values', () => {
    const schema = p.zonedDateTime().optional();

    fc.assert(
        fc.property(fc.option(zonedDateTimeArb, { nil: undefined }), (data) => {
            const result = schema.safeParse(data);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Temporal.ZonedDateTime | undefined>();
                expect(result.value).toEqual(data);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('accepts nullable values', () => {
    const schema = p.zonedDateTime().nullable();

    fc.assert(
        fc.property(fc.option(zonedDateTimeArb, { nil: null }), (data) => {
            const result = schema.safeParse(data);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<Temporal.ZonedDateTime | null>();
                expect(result.value).toEqual(data);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});
