import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'union',
        name: 'discriminated',
        matrix: 'standard',
        schema: () =>
            p.union(
                p.object({
                    type: p.literal('card'),
                    holder: p.string(),
                    number: p.string(),
                    expiryMonth: p.number(),
                    expiryYear: p.number(),
                    verified: p.boolean(),
                }),
                p.object({
                    type: p.literal('bank'),
                    holder: p.string(),
                    branchCode: p.string(),
                    accountNumber: p.string(),
                    accountName: p.string(),
                    verified: p.boolean(),
                }),
                p.object({
                    type: p.literal('wallet'),
                    holder: p.string(),
                    provider: p.string(),
                    email: p.string(),
                    phone: p.string(),
                    verified: p.boolean(),
                }),
            ),
        inputs: {
            valid: {
                type: 'wallet',
                holder: 'Ada Lovelace',
                provider: 'Example Pay',
                email: 'ada@example.com',
                phone: '+61 400 000 000',
                verified: true,
            },
            invalid: {
                type: 'wallet',
                holder: 'Ada Lovelace',
                provider: 'Example Pay',
                email: 'ada@example.com',
                phone: '+61 400 000 000',
                verified: 'yes',
            },
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
    {
        group: 'union',
        name: 'regular',
        matrix: 'standard',
        schema: () =>
            p.union(
                p.object({
                    key: p.string(),
                    label: p.string(),
                    description: p.string(),
                    editable: p.boolean(),
                    updatedAt: p.string(),
                    value: p.string(),
                }),
                p.object({
                    key: p.string(),
                    label: p.string(),
                    description: p.string(),
                    editable: p.boolean(),
                    updatedAt: p.string(),
                    value: p.number(),
                }),
                p.object({
                    key: p.string(),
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
        representative: ['runtime/safeParse/invalid'],
    },
    {
        group: 'union',
        name: 'literal-set',
        matrix: 'standard',
        schema: () =>
            p.union(
                p.literal('AUD'),
                p.literal('USD'),
                p.literal('EUR'),
                p.literal('GBP'),
                p.literal('JPY'),
                p.literal('CHF'),
                p.literal('CAD'),
                p.literal('NZD'),
                p.literal('SEK'),
                p.literal('NOK'),
            ),
        inputs: {
            valid: 'NOK',
            invalid: 'XYZ',
        },
    },
];

export { definitions };
