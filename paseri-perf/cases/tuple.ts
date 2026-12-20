import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'tuple',
        name: 'row',
        matrix: 'standard',
        schema: () => p.tuple(p.number(), p.string(), p.string(), p.number(), p.boolean(), p.string()),
        inputs: {
            valid: [1, 'Ada Lovelace', 'ada@example.com', 36, true, 'admin'],
            invalid: [1, 'Ada Lovelace', 'ada@example.com', 36, true, 42],
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
];

export { definitions };
