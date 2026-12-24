import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import * as p from '../index.ts';

it('infers the output type', () => {
    expectTypeOf(p.null().parse).returns.toEqualTypeOf<null>();
    expectTypeOf(p.null().optional().parse).returns.toEqualTypeOf<null | undefined>();
    expectTypeOf(p.null().nullable().parse).returns.toEqualTypeOf<null>();
});
