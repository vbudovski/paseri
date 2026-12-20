import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCall, assertSpyCalls, returnsNext, spy } from '@std/testing/mock';
import { measureCall } from './measure.ts';

describe('measureCall', () => {
    it('reports nanoseconds per call for a trivial call', () => {
        const measurement = measureCall(2, (value) => Math.sqrt(value));
        expect(measurement.samples).toBeGreaterThan(0);
        expect(measurement.minimum).toBeGreaterThan(0.1);
        expect(measurement.minimum).toBeLessThanOrEqual(measurement.percentile75);
        expect(measurement.percentile75).toBeLessThanOrEqual(measurement.maximum);
        expect(measurement.mean).toBeGreaterThanOrEqual(measurement.minimum);
        expect(measurement.mean).toBeLessThanOrEqual(measurement.maximum);
        expect(measurement.mean).toBeLessThan(1_000);
    });

    it('passes the input to the call', () => {
        const call = spy(returnsNext<number>([42, new Error('stop')]));
        expect(() => measureCall(21, call)).toThrow('stop');
        assertSpyCall(call, 0, { args: [21], returned: 42 });
        assertSpyCall(call, 1, { args: [21] });
        assertSpyCalls(call, 2);
    });
});
