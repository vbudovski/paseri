import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'primitives',
        name: 'notification',
        matrix: 'extra-keys',
        schema: () =>
            p
                .object({
                    type: p.literal('notification'),
                    channel: p.enum('email', 'sms', 'push'),
                    read: p.boolean(),
                    archivedAt: p.null(),
                    snoozedUntil: p.undefined(),
                    payload: p.unknown(),
                    topic: p.symbol(),
                    legacyId: p.never().optional(),
                })
                .strip(),
        inputs: {
            valid: {
                type: 'notification',
                channel: 'email',
                read: false,
                archivedAt: null,
                snoozedUntil: undefined,
                payload: { orderId: 42 },
                topic: Symbol.for('orders'),
            },
            extraKeys: {
                type: 'notification',
                channel: 'email',
                read: false,
                archivedAt: null,
                snoozedUntil: undefined,
                payload: { orderId: 42 },
                topic: Symbol.for('orders'),
                priority: 'high',
            },
            invalid: {
                type: 'notification',
                channel: 'email',
                read: false,
                archivedAt: null,
                snoozedUntil: undefined,
                payload: { orderId: 42 },
                topic: Symbol.for('orders'),
                legacyId: 'N-1001',
            },
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
];

export { definitions };
