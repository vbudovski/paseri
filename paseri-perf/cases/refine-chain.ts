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
];

export { definitions };
