import { it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import * as p from '../index.ts';

it('infers the output type', () => {
    expectTypeOf(p.boolean().parse).returns.toEqualTypeOf<boolean>();
    expectTypeOf(p.boolean().optional().parse).returns.toEqualTypeOf<boolean | undefined>();
    expectTypeOf(p.boolean().nullable().parse).returns.toEqualTypeOf<boolean | null>();
});
