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
    {
        group: 'map',
        name: 'refine-over-defaulted-keys',
        matrix: 'standard',
        schema: () =>
            p.map(p.number().optional().default(0), p.string()).refine((value) => value.size > 0, { code: 'empty' }),
        inputs: {
            valid: new Map(Array.from({ length: 1_000 }, (_, index) => [defaultedNumber(index, 999), 'item'])),
            invalid: new Map(Array.from({ length: 1_000 }, (_, index) => [defaultedNumber(index, 'x'), 'item'])),
        },
        includeIsAndStandard: true,
    },
    {
        group: 'map',
        name: 'defaulted-keys',
        matrix: 'standard',
        schema: () => p.map(p.number().optional().default(0), p.string()),
        inputs: {
            valid: new Map(Array.from({ length: 1_000 }, (_, index) => [defaultedNumber(index, 999), 'item'])),
            invalid: new Map(Array.from({ length: 1_000 }, (_, index) => [defaultedNumber(index, 'x'), 'item'])),
        },
        includeIsAndStandard: true,
    },
    {
        group: 'map',
        name: 'refine-over-unchanging-items',
        matrix: 'extra-keys',
        schema: () =>
            p
                .object({ items: p.map(p.string(), p.number()) })
                .strip()
                .refine((value) => value.items.size > 0, { code: 'empty' }),
        inputs: {
            valid: { items: new Map(Array.from({ length: 1_000 }, (_, index) => [`item-${index}`, index])) },
            extraKeys: {
                items: new Map(Array.from({ length: 1_000 }, (_, index) => [`item-${index}`, index])),
                source: 'nightly-import',
            },
            invalid: {
                items: new Map(
                    Array.from({ length: 1_000 }, (_, index) => [`item-${index}`, index === 999 ? '999' : index]),
                ),
            },
        },
        includeIsAndStandard: true,
    },
];

export { definitions };
