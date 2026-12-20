import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const FLAT_SHAPE = {
    id: p.number(),
    name: p.string(),
    email: p.string(),
    age: p.number(),
    active: p.boolean(),
    role: p.string(),
};

const FLAT_VALID_INPUT = {
    id: 1,
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    age: 36,
    active: true,
    role: 'admin',
};

const FLAT_INVALID_INPUT = { id: 1, name: 'Ada Lovelace', email: 'ada@example.com', age: 36, active: true, role: 42 };

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'object',
        name: 'strict-flat',
        matrix: 'standard',
        schema: () => p.object(FLAT_SHAPE).strict(),
        inputs: {
            valid: FLAT_VALID_INPUT,
            invalid: FLAT_INVALID_INPUT,
            invalidEarly: {
                extra: 'unknown',
                id: 1,
                name: 'Ada Lovelace',
                email: 'ada@example.com',
                age: 36,
                active: true,
                role: 'admin',
            },
        },
        includeIsAndStandard: true,
    },
    {
        group: 'object',
        name: 'strip-flat',
        matrix: 'extra-keys',
        schema: () => p.object(FLAT_SHAPE).strip(),
        inputs: {
            valid: FLAT_VALID_INPUT,
            extraKeys: {
                id: 1,
                name: 'Ada Lovelace',
                email: 'ada@example.com',
                age: 36,
                active: true,
                role: 'admin',
                nickname: 'Ada',
            },
            invalid: FLAT_INVALID_INPUT,
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid', 'runtime/safeParse/invalid'],
    },
    {
        group: 'object',
        name: 'passthrough-flat',
        matrix: 'extra-keys',
        schema: () => p.object(FLAT_SHAPE).passthrough(),
        inputs: {
            valid: FLAT_VALID_INPUT,
            extraKeys: {
                id: 1,
                name: 'Ada Lovelace',
                email: 'ada@example.com',
                age: 36,
                active: true,
                role: 'admin',
                nickname: 'Ada',
            },
            invalid: FLAT_INVALID_INPUT,
        },
    },
    {
        group: 'object',
        name: 'strict-derived',
        matrix: 'standard',
        schema: () =>
            p
                .object({
                    string1: p.string(),
                    string2: p.string(),
                    number1: p.number(),
                    number2: p.number(),
                    boolean1: p.boolean(),
                    string3: p.string(),
                    number3: p.number(),
                    boolean2: p.boolean(),
                    string4: p.string(),
                    number4: p.number(),
                })
                .strict()
                .pick('string1', 'string2', 'number1', 'number2', 'boolean1', 'string3', 'number3'),
        inputs: {
            valid: {
                string1: 'hello',
                string2: 'world',
                number1: 1,
                number2: 2,
                boolean1: true,
                string3: 'lorem',
                number3: 3,
            },
            invalid: {
                string1: 'hello',
                string2: 'world',
                number1: 1,
                number2: 2,
                boolean1: true,
                string3: 'lorem',
                number3: '3',
            },
        },
    },
];

export { definitions };
