import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'refine-chain',
        name: 'chain',
        matrix: 'standard',
        schema: () =>
            p.string().chain(p.bigint(), (value) => {
                try {
                    return p.ok(BigInt(value));
                } catch {
                    return p.err('invalid_bigint');
                }
            }),
        inputs: {
            valid: '9007199254740992',
            invalid: 'BAD',
        },
        representative: ['runtime/safeParse/valid'],
    },
    {
        group: 'refine-chain',
        name: 'refine',
        matrix: 'standard',
        schema: () => p.string().refine((value) => value.length > 0, { code: 'must_be_non_empty' }),
        inputs: {
            valid: 'hello',
            invalid: '',
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
    },
    {
        group: 'refine-chain',
        name: 'refine-over-strip',
        matrix: 'extra-keys',
        schema: () =>
            p
                .object({ values: p.array(p.number()) })
                .strip()
                .refine((value) => value.values.length > 0, { code: 'empty' }),
        inputs: {
            valid: { values: Array.from({ length: 10_000 }, (_, index) => index) },
            extraKeys: { values: Array.from({ length: 10_000 }, (_, index) => index), source: 'nightly-import' },
            invalid: { values: Array.from({ length: 10_000 }, (_, index) => (index === 9_999 ? '9999' : index)) },
            invalidEarly: { values: Array.from({ length: 10_000 }, (_, index) => String(index)) },
        },
        includeIsAndStandard: true,
    },
    {
        group: 'refine-chain',
        name: 'refine-over-defaulted-callback',
        matrix: 'standard',
        schema: () =>
            p
                .object({
                    id: p.number(),
                    tags: p.array(p.string().refine((value) => value.length > 0, { code: 'blank' })),
                    status: p.string().optional().default('active'),
                })
                .refine((value) => value.tags.length > 0, { code: 'untagged' }),
        inputs: {
            valid: { id: 1, tags: Array.from({ length: 1_000 }, (_, index) => `tag-${index}`) },
            invalid: {
                id: 1,
                tags: Array.from({ length: 1_000 }, (_, index) => (index === 999 ? '' : `tag-${index}`)),
            },
            invalidEarly: { id: '1', tags: Array.from({ length: 1_000 }, (_, index) => `tag-${index}`) },
        },
        includeIsAndStandard: true,
    },
    {
        group: 'refine-chain',
        name: 'refine-in-object',
        matrix: 'standard',
        schema: () =>
            p.object({
                username: p.string().refine((value) => value.trim().length > 0, { code: 'blank' }),
                email: p.string(),
                age: p.number(),
                password: p.string().refine((value) => value.length >= 8, { code: 'too_short' }),
                newsletter: p.boolean(),
                country: p.string(),
            }),
        inputs: {
            valid: {
                username: 'ada',
                email: 'ada@example.com',
                age: 36,
                password: 'correct-horse',
                newsletter: true,
                country: 'AU',
            },
            invalid: {
                username: 'ada',
                email: 'ada@example.com',
                age: 36,
                password: 'correct-horse',
                newsletter: true,
                country: 42,
            },
        },
    },
    {
        group: 'refine-chain',
        name: 'refine-in-array',
        matrix: 'standard',
        schema: () =>
            p.array(
                p.object({
                    sku: p.string().refine((value) => value.length === 6, { code: 'bad_sku' }),
                    name: p.string().refine((value) => value.trim().length > 0, { code: 'blank' }),
                    quantity: p.number(),
                    price: p.number(),
                    inStock: p.boolean(),
                    warehouse: p.string(),
                }),
            ),
        inputs: {
            valid: [
                { sku: 'KB-100', name: 'Keyboard', quantity: 2, price: 49.5, inStock: true, warehouse: 'Sydney' },
                { sku: 'MS-200', name: 'Mouse', quantity: 1, price: 19, inStock: true, warehouse: 'Melbourne' },
                { sku: 'CB-300', name: 'Cable', quantity: 4, price: 5.25, inStock: true, warehouse: 'Brisbane' },
                { sku: 'MN-400', name: 'Monitor', quantity: 1, price: 299, inStock: false, warehouse: 'Perth' },
                { sku: 'HS-500', name: 'Headset', quantity: 3, price: 89.95, inStock: true, warehouse: 'Adelaide' },
                { sku: 'WC-600', name: 'Webcam', quantity: 2, price: 64, inStock: true, warehouse: 'Hobart' },
            ],
            invalid: [
                { sku: 'KB-100', name: 'Keyboard', quantity: 2, price: 49.5, inStock: true, warehouse: 'Sydney' },
                { sku: 'MS-200', name: 'Mouse', quantity: 1, price: 19, inStock: true, warehouse: 'Melbourne' },
                { sku: 'CB-300', name: 'Cable', quantity: 4, price: 5.25, inStock: true, warehouse: 'Brisbane' },
                { sku: 'MN-400', name: 'Monitor', quantity: 1, price: 299, inStock: false, warehouse: 'Perth' },
                { sku: 'HS-500', name: 'Headset', quantity: 3, price: 89.95, inStock: true, warehouse: 'Adelaide' },
                { sku: 'WC-600', name: 'Webcam', quantity: 2, price: 64, inStock: true, warehouse: 42 },
            ],
        },
    },
    {
        group: 'refine-chain',
        name: 'refine-in-union',
        matrix: 'standard',
        schema: () =>
            p.union(
                p.object({
                    key: p.string().refine((value) => value.trim().length > 0, { code: 'blank' }),
                    label: p.string(),
                    description: p.string(),
                    editable: p.boolean(),
                    updatedAt: p.string(),
                    value: p.string(),
                }),
                p.object({
                    key: p.string().refine((value) => value.trim().length > 0, { code: 'blank' }),
                    label: p.string(),
                    description: p.string(),
                    editable: p.boolean(),
                    updatedAt: p.string(),
                    value: p.number(),
                }),
                p.object({
                    key: p.string().refine((value) => value.trim().length > 0, { code: 'blank' }),
                    label: p.string(),
                    description: p.string(),
                    editable: p.boolean(),
                    updatedAt: p.string(),
                    value: p.boolean(),
                }),
            ),
        inputs: {
            valid: {
                key: 'notifications',
                label: 'Notifications',
                description: 'Send email when an order ships',
                editable: true,
                updatedAt: '2026-12-17T09:30:00Z',
                value: true,
            },
            invalid: {
                key: 'notifications',
                label: 'Notifications',
                description: 'Send email when an order ships',
                editable: true,
                updatedAt: '2026-12-17T09:30:00Z',
                value: null,
            },
        },
    },
];

export { definitions };
