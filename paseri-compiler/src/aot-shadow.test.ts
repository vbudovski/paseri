import * as p from '@paseri/paseri';
import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import './aot-shadow.ts';

// Each pair builds IR that JSON encodes the same way, so a shared compiled module would make the patched entry throw
// a parity divergence on the second schema of the pair.
it('keeps apart schemas that differ only in a non-finite number or -0', () => {
    expect(p.number().gt(Number.NEGATIVE_INFINITY).safeParse(0).ok).toBe(true);
    expect(p.number().gt(Number.POSITIVE_INFINITY).safeParse(0).ok).toBe(false);

    expect(p.literal(Number.POSITIVE_INFINITY as never).is(Number.POSITIVE_INFINITY)).toBe(true);
    expect(p.literal(Number.NaN as never).is(Number.NaN)).toBe(true);

    const zero = p.number().optional().default(0).safeParse(undefined);
    const negativeZero = p.number().optional().default(-0).safeParse(undefined);
    expect(zero.ok && Object.is(zero.value, 0)).toBe(true);
    expect(negativeZero.ok && Object.is(negativeZero.value, -0)).toBe(true);
});

it('keeps apart schemas with defaults that have the same text', () => {
    const milliseconds = Temporal.Duration.from({ milliseconds: 1000 });
    const seconds = Temporal.Duration.from({ seconds: 1 });
    expect(p.duration().optional().default(milliseconds).safeParse(undefined).ok).toBe(true);
    expect(p.duration().optional().default(seconds).safeParse(undefined).ok).toBe(true);

    const date = new Date(0);
    expect(p.unknown().optional().default(date).safeParse(undefined).ok).toBe(true);
    expect(p.unknown().optional().default(date.toISOString()).safeParse(undefined).ok).toBe(true);
});

it('compares dates and Temporal values by content', () => {
    // The runtime and the compiled code each call the transformer once, so they get different values.
    const randomDate = p.number().chain(p.date(), (value) => p.ok(new Date(value * Math.random())));
    const randomInstant = p
        .number()
        .chain(p.instant(), (value) => p.ok(Temporal.Instant.fromEpochMilliseconds(Math.floor(value * Math.random()))));

    expect(() => randomDate.safeParse(1e12)).toThrow('parity divergence');
    expect(() => randomInstant.safeParse(1e12)).toThrow('parity divergence');
});

it('tells apart values that differ in type, key names or duration units', () => {
    // The runtime and the compiled code each call the transformer once, so they get different values.
    const takesNext = p.array(p.unknown()).chain(p.unknown(), (values) => p.ok(values.shift()));
    const instant = Temporal.Instant.fromEpochMilliseconds(0);

    expect(() => takesNext.safeParse([instant, {}])).toThrow('parity divergence');
    expect(() => takesNext.safeParse([{}, instant])).toThrow('parity divergence');
    expect(() => takesNext.safeParse([{ a: undefined }, { b: undefined }])).toThrow('parity divergence');
    // Both durations have the text `PT1S`.
    const milliseconds = Temporal.Duration.from({ milliseconds: 1000 });
    expect(() => takesNext.safeParse([milliseconds, Temporal.Duration.from({ seconds: 1 })])).toThrow(
        'parity divergence',
    );
    expect(takesNext.safeParse([milliseconds, Temporal.Duration.from({ milliseconds: 1000 })]).ok).toBe(true);
    expect(takesNext.safeParse([{ a: undefined }, { a: undefined }]).ok).toBe(true);
});
