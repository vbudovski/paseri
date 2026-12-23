import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

// One of 1,000 numbers. The first is missing, so the default changes it. The last is `last`.
function defaultedNumber(index: number, last: unknown): unknown {
    if (index === 0) {
        return undefined;
    }
    return index === 999 ? last : index;
}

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
    {
        group: 'set',
        name: 'defaulted-objects',
        matrix: 'standard',
        schema: () =>
            p.set(
                p.object({
                    id: p.number(),
                    label: p.string().refine((value) => value.length > 0, { code: 'blank' }),
                    status: p.string().optional().default('active'),
                }),
            ),
        inputs: {
            valid: new Set(Array.from({ length: 1_000 }, (_, index) => ({ id: index, label: `item-${index}` }))),
            invalid: new Set(
                Array.from({ length: 1_000 }, (_, index) => ({
                    id: index,
                    label: index === 999 ? '' : `item-${index}`,
                })),
            ),
            invalidEarly: new Set(
                Array.from({ length: 1_000 }, (_, index) => ({
                    id: index === 0 ? '0' : index,
                    label: `item-${index}`,
                })),
            ),
        },
        includeIsAndStandard: true,
    },
    {
        group: 'set',
        name: 'refine-over-defaulted-numbers',
        matrix: 'standard',
        schema: () => p.set(p.number().optional().default(0)).refine((value) => value.size > 0, { code: 'empty' }),
        inputs: {
            valid: new Set(Array.from({ length: 1_000 }, (_, index) => defaultedNumber(index, 999))),
            invalid: new Set(Array.from({ length: 1_000 }, (_, index) => defaultedNumber(index, 'x'))),
        },
        includeIsAndStandard: true,
    },
    {
        group: 'set',
        name: 'defaulted-numbers',
        matrix: 'standard',
        schema: () => p.set(p.number().optional().default(0)),
        inputs: {
            valid: new Set(Array.from({ length: 1_000 }, (_, index) => defaultedNumber(index, 999))),
            invalid: new Set(Array.from({ length: 1_000 }, (_, index) => defaultedNumber(index, 'x'))),
        },
        includeIsAndStandard: true,
    },
    {
        group: 'set',
        name: 'refine-over-unchanging-items',
        matrix: 'extra-keys',
        schema: () =>
            p
                .object({ items: p.set(p.string()) })
                .strip()
                .refine((value) => value.items.size > 0, { code: 'empty' }),
        inputs: {
            valid: { items: new Set(Array.from({ length: 1_000 }, (_, index) => `item-${index}`)) },
            extraKeys: {
                items: new Set(Array.from({ length: 1_000 }, (_, index) => `item-${index}`)),
                source: 'nightly-import',
            },
            invalid: {
                items: new Set(Array.from({ length: 1_000 }, (_, index) => (index === 999 ? 42 : `item-${index}`))),
            },
        },
        includeIsAndStandard: true,
    },
];

export { definitions };
