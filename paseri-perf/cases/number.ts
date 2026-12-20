import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'number',
        name: 'finite',
        matrix: 'validator',
        schema: () => p.number().finite(),
        inputs: {
            valid: 1234.5,
            invalid: Number.POSITIVE_INFINITY,
        },
    },
    {
        group: 'number',
        name: 'gt',
        matrix: 'validator',
        schema: () => p.number().gt(0),
        inputs: {
            valid: 49.5,
            invalid: 0,
        },
    },
    {
        group: 'number',
        name: 'gte',
        matrix: 'validator',
        schema: () => p.number().gte(1),
        inputs: {
            valid: 1,
            invalid: 0,
        },
    },
    {
        group: 'number',
        name: 'int',
        matrix: 'validator',
        schema: () => p.number().int(),
        inputs: {
            valid: 42,
            invalid: 42.5,
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
    {
        group: 'number',
        name: 'lt',
        matrix: 'validator',
        schema: () => p.number().lt(100),
        inputs: {
            valid: 99.5,
            invalid: 100,
        },
    },
    {
        group: 'number',
        name: 'lte',
        matrix: 'validator',
        schema: () => p.number().lte(100),
        inputs: {
            valid: 100,
            invalid: 100.5,
        },
    },
    {
        group: 'number',
        name: 'safe',
        matrix: 'validator',
        schema: () => p.number().safe(),
        inputs: {
            valid: 9_007_199_254_740_991,
            invalid: 9_007_199_254_740_992,
        },
    },
];

export { definitions };
