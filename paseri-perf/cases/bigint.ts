import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'bigint',
        name: 'gt',
        matrix: 'validator',
        schema: () => p.bigint().gt(0n),
        inputs: {
            valid: 9_007_199_254_740_993n,
            invalid: 0n,
        },
    },
    {
        group: 'bigint',
        name: 'gte',
        matrix: 'validator',
        schema: () => p.bigint().gte(-9_223_372_036_854_775_808n),
        inputs: {
            valid: -9_223_372_036_854_775_808n,
            invalid: -9_223_372_036_854_775_809n,
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
    {
        group: 'bigint',
        name: 'lt',
        matrix: 'validator',
        schema: () => p.bigint().lt(9_223_372_036_854_775_808n),
        inputs: {
            valid: 9_223_372_036_854_775_807n,
            invalid: 9_223_372_036_854_775_808n,
        },
    },
    {
        group: 'bigint',
        name: 'lte',
        matrix: 'validator',
        schema: () => p.bigint().lte(9_223_372_036_854_775_807n),
        inputs: {
            valid: 9_223_372_036_854_775_807n,
            invalid: 9_223_372_036_854_775_808n,
        },
    },
];

export { definitions };
