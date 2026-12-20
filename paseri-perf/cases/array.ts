import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'array',
        name: 'numbers',
        matrix: 'standard',
        schema: () => p.array(p.number()),
        inputs: {
            valid: Array.from({ length: 10_000 }, (_, index) => index),
            invalid: Array.from({ length: 10_000 }, (_, index) => (index === 9_999 ? '9999' : index)),
            invalidEarly: Array.from({ length: 10_000 }, (_, index) => (index === 0 ? '0' : index)),
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
    {
        group: 'array',
        name: 'objects',
        matrix: 'standard',
        schema: () =>
            p.array(
                p.object({
                    sku: p.string(),
                    name: p.string(),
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
];

export { definitions };
