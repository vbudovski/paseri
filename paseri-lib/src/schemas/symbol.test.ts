import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import * as p from '../index.ts';

it('infers the output type', () => {
    expectTypeOf(p.symbol().parse).returns.toEqualTypeOf<symbol>();
    expectTypeOf(p.symbol().optional().parse).returns.toEqualTypeOf<symbol | undefined>();
    expectTypeOf(p.symbol().nullable().parse).returns.toEqualTypeOf<symbol | null>();
});
