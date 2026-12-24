import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';

it('infers the output type', () => {
    expectTypeOf(p.tuple(p.number(), p.string(), p.literal(123n)).parse).returns.toEqualTypeOf<
        [number, string, 123n]
    >();
    expectTypeOf(p.tuple(p.number(), p.string(), p.literal(123n)).optional().parse).returns.toEqualTypeOf<
        [number, string, 123n] | undefined
    >();
    expectTypeOf(p.tuple(p.number(), p.string(), p.literal(123n)).nullable().parse).returns.toEqualTypeOf<
        [number, string, 123n] | null
    >();
});

it('rejects empty tuple', () => {
    // @ts-expect-error Intentionally silence the type error to validate runtime check.
    expect(() => p.tuple()).toThrow('Tuple must contain at least one element.');
});

it('keeps an Array subclass for a tuple of strip objects', () => {
    class Pair extends Array<unknown> {}
    const member = p.object({ id: p.number() }).strip();
    const field = p.object({ pair: p.tuple(member, p.string()) }).strip();
    const root = p.tuple(member, p.string());

    fc.assert(
        fc.property(fc.integer(), fc.boolean(), (id, dirty) => {
            const input = Pair.from([dirty ? { id, extra: 1 } : { id }, 'x']);

            expect(field.is({ pair: input })).toBe(true);
            expect(root.is(input)).toBe(true);
            const fromField = field.safeParse({ pair: input });
            const fromRoot = root.safeParse(input);
            if (fromField.ok && fromRoot.ok) {
                expect(fromField.value.pair).toBeInstanceOf(Pair);
                expect(fromRoot.value).toBeInstanceOf(Pair);
                expect([...fromField.value.pair]).toEqual([{ id }, 'x']);
                expect([...fromRoot.value]).toEqual([{ id }, 'x']);
            } else {
                expect([fromField.ok, fromRoot.ok]).toEqual([true, true]);
            }
        }),
    );
});
