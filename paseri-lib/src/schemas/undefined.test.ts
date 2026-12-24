import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import * as p from '../index.ts';

it('infers the output type', () => {
    expectTypeOf(p.undefined().parse).returns.toEqualTypeOf<undefined>();
    expectTypeOf(p.undefined().optional().parse).returns.toEqualTypeOf<undefined>();
    expectTypeOf(p.undefined().nullable().parse).returns.toEqualTypeOf<undefined | null>();
});
