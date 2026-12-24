import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import * as p from '../index.ts';

it('infers the output type', () => {
    expectTypeOf(p.duration().parse).returns.toEqualTypeOf<Temporal.Duration>();
    expectTypeOf(p.duration().optional().parse).returns.toEqualTypeOf<Temporal.Duration | undefined>();
    expectTypeOf(p.duration().nullable().parse).returns.toEqualTypeOf<Temporal.Duration | null>();
});
