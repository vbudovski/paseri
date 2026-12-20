import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'string',
        name: 'cidr',
        matrix: 'validator',
        schema: () => p.string().cidr(),
        inputs: {
            valid: '2001:db8:85a3::8a2e:370:7334/64',
            invalid: '2001:db8:85a3::8a2e:370:7334/129',
        },
    },
    {
        group: 'string',
        name: 'date',
        matrix: 'validator',
        schema: () => p.string().date(),
        inputs: {
            valid: '2026-12-17',
            invalid: '2026-12-32',
        },
    },
    {
        group: 'string',
        name: 'datetime',
        matrix: 'validator',
        schema: () => p.string().datetime(),
        inputs: {
            valid: '2026-12-17T09:30:00.123Z',
            invalid: '2026-12-17T09:30:00.123',
        },
    },
    {
        group: 'string',
        name: 'email',
        matrix: 'validator',
        schema: () => p.string().email(),
        inputs: {
            valid: 'ada.lovelace@example.com',
            invalid: 'ada.lovelace@example.c',
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
    {
        group: 'string',
        name: 'emoji',
        matrix: 'validator',
        schema: () => p.string().emoji(),
        inputs: {
            valid: '👋🌏🎉',
            invalid: '👋🌏🎉!',
        },
    },
    {
        group: 'string',
        name: 'ends-with',
        matrix: 'validator',
        schema: () => p.string().endsWith('.csv'),
        inputs: {
            valid: 'orders-2026-12.csv',
            invalid: 'orders-2026-12.css',
        },
    },
    {
        group: 'string',
        name: 'includes',
        matrix: 'validator',
        schema: () => p.string().includes('unsubscribe'),
        inputs: {
            valid: 'Manage your email preferences or unsubscribe',
            invalid: 'Manage your email preferences before unsubscribing',
        },
    },
    {
        group: 'string',
        name: 'ip',
        matrix: 'validator',
        schema: () => p.string().ip(),
        inputs: {
            valid: '2001:db8:85a3::8a2e:370:7334',
            invalid: '2001:db8:85a3:0:0:8a2e:370:7334:1',
        },
    },
    {
        group: 'string',
        name: 'length',
        matrix: 'validator',
        schema: () => p.string().length(4),
        inputs: {
            valid: '2000',
            invalid: '200',
        },
    },
    {
        group: 'string',
        name: 'max',
        matrix: 'validator',
        schema: () => p.string().max(16),
        inputs: {
            valid: 'ada_lovelace',
            invalid: 'ada_lovelace_1815',
        },
    },
    {
        group: 'string',
        name: 'min',
        matrix: 'validator',
        schema: () => p.string().min(8),
        inputs: {
            valid: 'correct horse battery staple',
            invalid: 'hunter2',
        },
    },
    {
        group: 'string',
        name: 'nanoid',
        matrix: 'validator',
        schema: () => p.string().nanoid(),
        inputs: {
            valid: 'V1StGXR8_Z5jdHi6B-myT',
            invalid: 'V1StGXR8_Z5jdHi6B-my$',
        },
    },
    {
        group: 'string',
        name: 'regex',
        matrix: 'validator',
        schema: () => p.string().regex(/^[A-Z]{3}-\d{4}$/),
        inputs: {
            valid: 'KBD-2026',
            invalid: 'KBD-202X',
        },
    },
    {
        group: 'string',
        name: 'starts-with',
        matrix: 'validator',
        schema: () => p.string().startsWith('ORD-'),
        inputs: {
            valid: 'ORD-2026-00042',
            invalid: 'ORD_2026-00042',
        },
    },
    {
        group: 'string',
        name: 'time',
        matrix: 'validator',
        schema: () => p.string().time(),
        inputs: {
            valid: '09:30:00.123Z',
            invalid: '09:30:00.123z',
        },
    },
    {
        group: 'string',
        name: 'url',
        matrix: 'validator',
        schema: () => p.string().url(),
        inputs: {
            valid: 'https://example.com/orders?id=42',
            invalid: 'https://example.com:65536/orders',
        },
    },
    {
        group: 'string',
        name: 'uuid',
        matrix: 'validator',
        schema: () => p.string().uuid(),
        inputs: {
            valid: '123e4567-e89b-42d3-a456-426614174000',
            invalid: '123e4567-e89b-42d3-a456-4266141740000',
        },
    },
];

export { definitions };
