import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'set',
        name: 'strings',
        matrix: 'standard',
        schema: () => p.set(p.string()),
        inputs: {
            valid: new Set(['admin', 'billing', 'editor', 'reports', 'support', 'viewer']),
            invalid: new Set(['admin', 'billing', 'editor', 'reports', 'support', 42]),
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
];

export { definitions };
