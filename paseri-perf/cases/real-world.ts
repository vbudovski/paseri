import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const validOrder = {
    id: '123e4567-e89b-42d3-a456-426614174000',
    customer: { name: 'Ada Lovelace', email: 'ada@example.com' },
    items: [
        { sku: 'KB-100', quantity: 2, price: 49.5 },
        { sku: 'MS-200', quantity: 1, price: 19 },
        { sku: 'CB-300', quantity: 4, price: 5.25 },
    ],
    status: 'paid',
    placedAt: '2026-12-17T09:30:00Z',
    note: 'Leave at the front desk',
};

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'real-world',
        name: 'order',
        matrix: 'extra-keys',
        schema: () =>
            p
                .object({
                    id: p.string().uuid(),
                    customer: p.object({ name: p.string(), email: p.string().email() }).strip(),
                    items: p.array(
                        p.object({ sku: p.string(), quantity: p.number().int().gte(1), price: p.number() }).strip(),
                    ),
                    status: p.union(p.literal('pending'), p.literal('paid'), p.literal('shipped')),
                    placedAt: p.string().datetime(),
                    note: p.string().optional(),
                })
                .strip(),
        inputs: {
            valid: validOrder,
            extraKeys: {
                id: '123e4567-e89b-42d3-a456-426614174000',
                customer: { name: 'Ada Lovelace', email: 'ada@example.com' },
                items: [
                    { sku: 'KB-100', quantity: 2, price: 49.5 },
                    { sku: 'MS-200', quantity: 1, price: 19 },
                    { sku: 'CB-300', quantity: 4, price: 5.25 },
                ],
                status: 'paid',
                placedAt: '2026-12-17T09:30:00Z',
                note: 'Leave at the front desk',
                trackingId: 'TRK-0001',
            },
            invalid: {
                id: '123e4567-e89b-42d3-a456-426614174000',
                customer: { name: 'Ada Lovelace', email: 'ada@example.com' },
                items: [
                    { sku: 'KB-100', quantity: 2, price: 49.5 },
                    { sku: 'MS-200', quantity: 1, price: 19 },
                    { sku: 'CB-300', quantity: 4, price: 5.25 },
                ],
                status: 'paid',
                placedAt: '2026-12-17T09:30:00Z',
                note: 42,
            },
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
];

export { definitions };
