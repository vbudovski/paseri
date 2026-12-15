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
