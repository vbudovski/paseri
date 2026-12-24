import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import * as p from '../index.ts';

it('infers the output type', () => {
    expectTypeOf(p.plainMonthDay().parse).returns.toEqualTypeOf<Temporal.PlainMonthDay>();
    expectTypeOf(p.plainMonthDay().optional().parse).returns.toEqualTypeOf<Temporal.PlainMonthDay | undefined>();
    expectTypeOf(p.plainMonthDay().nullable().parse).returns.toEqualTypeOf<Temporal.PlainMonthDay | null>();
});
