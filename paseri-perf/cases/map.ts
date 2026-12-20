import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'map',
        name: 'string-to-number',
        matrix: 'standard',
        schema: () => p.map(p.string(), p.number()),
        inputs: {
            valid: new Map([
                ['apples', 12],
                ['bananas', 6],
                ['cherries', 30],
                ['dates', 8],
                ['elderberries', 4],
                ['figs', 10],
            ]),
            invalid: new Map<string, unknown>([
                ['apples', 12],
                ['bananas', 6],
                ['cherries', 30],
                ['dates', 8],
                ['elderberries', 4],
                ['figs', '10'],
            ]),
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
];

export { definitions };
