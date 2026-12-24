import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { sameValue } from './assertions.ts';

describe('sameValue', () => {
    it('tells -0 from 0 at any depth', () => {
        expect(sameValue(-0, 0)).toBe(false);
        expect(sameValue([{ foo: -0 }], [{ foo: 0 }])).toBe(false);
    });

    it('treats NaN as equal to itself', () => {
        expect(sameValue(Number.NaN, Number.NaN)).toBe(true);
    });

    it('tells an undefined field from an absent one', () => {
        expect(sameValue({ foo: undefined }, {})).toBe(false);
    });

    it('tells different Temporal values apart at any depth', () => {
        const [early, late] = [Temporal.PlainDate.from('2020-01-01'), Temporal.PlainDate.from('2020-01-02')];
        expect(sameValue([{ foo: early }], [{ foo: late }])).toBe(false);
        expect(sameValue(new Map([['foo', early]]), new Map([['foo', late]]))).toBe(false);
        expect(sameValue([early], [Temporal.PlainDate.from('2020-01-01')])).toBe(true);
    });

    it('compares maps and sets by content', () => {
        expect(sameValue(new Map([['foo', { bar: 1 }]]), new Map([['foo', { bar: 1 }]]))).toBe(true);
        expect(sameValue(new Set([{ foo: 1 }]), new Set([{ foo: 2 }]))).toBe(false);
    });
});
