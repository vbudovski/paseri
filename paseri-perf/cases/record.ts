import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'record',
        name: 'numbers',
        matrix: 'standard',
        schema: () => p.record(p.number()),
        inputs: {
            valid: { apples: 12, bananas: 6, cherries: 30, dates: 8, elderberries: 4, figs: 10 },
            invalid: { apples: 12, bananas: 6, cherries: 30, dates: 8, elderberries: 4, figs: '10' },
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
];

export { definitions };
