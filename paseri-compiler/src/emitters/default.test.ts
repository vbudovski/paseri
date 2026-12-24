import { duration, object, string } from '@paseri/paseri';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import '@paseri/paseri/introspect';
import { compileSync } from '../aot-shadow.ts';
import { toSource } from '../toSource.ts';

describe('emitDefault', () => {
    it('emits return-sink default substitution', () => {
        const source = toSource(string().optional().default('fallback').toIR(), { name: 'Test' });
        expect(source).toContain('value === undefined');
        expect(source).toContain('_default0');
        expect(source).toContain('"fallback"');
    });

    it('emits return-sink default with object-typed default', () => {
        const source = toSource(object({ a: string() }).optional().default({ a: 'preset' }).toIR(), { name: 'Test' });
        expect(source).toContain('value === undefined');
        expect(source).toContain('_default0');
        expect(source).toContain('a: "preset"');
    });

    it('keeps each unit of a duration default', () => {
        const unitsOf = (value: Temporal.Duration) => [
            value.years,
            value.months,
            value.weeks,
            value.days,
            value.hours,
            value.minutes,
            value.seconds,
            value.milliseconds,
            value.microseconds,
            value.nanoseconds,
        ];
        const units = fc.array(fc.oneof(fc.constant(0), fc.nat({ max: 5000 })), { minLength: 10, maxLength: 10 });
        fc.assert(
            fc.property(units, fc.constantFrom(1, -1), (drawn, sign) => {
                const value = new Temporal.Duration(...drawn.map((unit) => unit * sign));
                const result = compileSync(duration().optional().default(value))?.(undefined);
                expect(result?.ok && unitsOf(result.value as Temporal.Duration)).toEqual(unitsOf(value));
            }),
        );
    });
});
