import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

type Tree = { readonly left: Tree; readonly right: Tree } | { readonly value: number };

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
    {
        // The valid input matches the second member, so this measures the fast check after the first member fails.
        group: 'union',
        name: 'strip-containers',
        matrix: 'extra-keys',
        schema: () =>
            p.object({
                items: p.union(p.array(p.object({ id: p.number() }).strip()), p.array(p.string())),
            }),
        inputs: {
            valid: { items: Array.from({ length: 50 }, (_, index) => `item-${index}`) },
            extraKeys: { items: Array.from({ length: 50 }, (_, index) => ({ id: index, name: `item-${index}` })) },
            // Each member reports all the elements that it rejects, but only the last element is allowed to fail.
            invalid: { items: [null] },
        },
    },
    {
        group: 'union',
        name: 'strip-recursive',
        matrix: 'extra-keys',
        schema: () => {
            const tree: p.Schema<Tree> = p.lazy(() =>
                p.union(p.object({ left: tree, right: tree }).strip(), p.object({ value: p.number() }).strip()),
            );

            return p.object({ tree });
        },
        inputs: {
            valid: {
                tree: {
                    left: { left: { value: 1 }, right: { value: 2 } },
                    right: { left: { value: 3 }, right: { value: 4 } },
                },
            },
            extraKeys: {
                tree: {
                    left: { left: { value: 1 }, right: { value: 2 } },
                    right: { left: { value: 3 }, right: { value: 4, label: 'last' } },
                },
            },
            invalid: { tree: null },
        },
    },
    {
        group: 'union',
        name: 'strip-nested',
        matrix: 'extra-keys',
        schema: () =>
            p
                .object({
                    id: p.number(),
                    item: p.union(
                        p.union(p.object({ radius: p.number() }).strip(), p.object({ side: p.number() }).strip()),
                        p.object({ text: p.string() }).strip(),
                    ),
                })
                .strip(),
        inputs: {
            valid: { id: 1, item: { text: 'hello' } },
            extraKeys: { id: 1, item: { text: 'hello', language: 'en' } },
            invalid: { id: 1, item: null },
        },
    },
    {
        group: 'union',
        name: 'strip-result-or-error',
        matrix: 'extra-keys',
        schema: () =>
            p.object({
                response: p.union(
                    p.object({ rows: p.array(p.object({ id: p.number() }).strip()) }).strip(),
                    p.object({ error: p.string() }).strip(),
                ),
            }),
        inputs: {
            valid: { response: { error: 'not found' } },
            extraKeys: { response: { error: 'not found', status: 404 } },
            invalid: { response: null },
        },
    },
    {
        group: 'union',
        name: 'strip-before-strict',
        matrix: 'extra-keys',
        schema: () => {
            const parts = p.array(p.object({ radius: p.number() }).strip());

            return p.array(
                p.union(
                    p.object({ parts, tags: p.array(p.object({ name: p.string() })) }),
                    p.object({ parts, tags: p.array(p.object({ name: p.string(), colour: p.string() })) }),
                ),
            );
        },
        inputs: {
            valid: [
                { parts: [{ radius: 1 }], tags: [{ name: 'a', colour: 'red' }] },
                { parts: [{ radius: 2 }], tags: [{ name: 'b', colour: 'blue' }] },
            ],
            extraKeys: [
                { parts: [{ radius: 1 }], tags: [{ name: 'a', colour: 'red' }] },
                { parts: [{ radius: 2, unit: 'mm' }], tags: [{ name: 'b', colour: 'blue' }] },
            ],
            invalid: [{ parts: [{ radius: 1 }], tags: [{ name: 'a', colour: 'red' }] }, null],
        },
    },
];

export { definitions };
