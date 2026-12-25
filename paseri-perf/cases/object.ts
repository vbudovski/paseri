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
    {
        group: 'object',
        name: 'strict-nested',
        matrix: 'standard',
        schema: () =>
            p
                .object({
                    number: p.number(),
                    negativeNumber: p.number(),
                    maxNumber: p.number(),
                    string: p.string(),
                    longString: p.string(),
                    boolean: p.boolean(),
                    nested: p.object({ text: p.string(), count: p.number(), enabled: p.boolean() }).strict(),
                })
                .strict(),
        inputs: {
            valid: {
                number: 1,
                negativeNumber: -1,
                maxNumber: Number.MAX_VALUE,
                string: 'string',
                longString: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.',
                boolean: true,
                nested: { text: 'bar', count: 1, enabled: false },
            },
            invalid: {
                number: 1,
                negativeNumber: -1,
                maxNumber: Number.MAX_VALUE,
                string: 'string',
                longString: 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.',
                boolean: true,
                nested: { text: 'bar', count: 1, enabled: 'no' },
            },
        },
    },
    {
        group: 'object',
        name: 'strict-wide',
        matrix: 'standard',
        schema: () =>
            p
                .object({
                    id: p.number(),
                    firstName: p.string(),
                    lastName: p.string(),
                    email: p.string(),
                    phone: p.string(),
                    age: p.number(),
                    active: p.boolean(),
                    role: p.string(),
                    street: p.string(),
                    city: p.string(),
                    postcode: p.string(),
                    country: p.string(),
                    latitude: p.number(),
                    longitude: p.number(),
                    verified: p.boolean(),
                    loginCount: p.number(),
                    language: p.string(),
                    timezone: p.string(),
                    newsletter: p.boolean(),
                    score: p.number(),
                })
                .strict(),
        inputs: {
            valid: {
                id: 1,
                firstName: 'Ada',
                lastName: 'Lovelace',
                email: 'ada@example.com',
                phone: '555-0100',
                age: 36,
                active: true,
                role: 'admin',
                street: '12 St James Square',
                city: 'London',
                postcode: 'SW1Y 4LB',
                country: 'GB',
                latitude: 51.5,
                longitude: -0.13,
                verified: true,
                loginCount: 42,
                language: 'en',
                timezone: 'Europe/London',
                newsletter: false,
                score: 9.5,
            },
            invalid: {
                id: 1,
                firstName: 'Ada',
                lastName: 'Lovelace',
                email: 'ada@example.com',
                phone: '555-0100',
                age: 36,
                active: true,
                role: 'admin',
                street: '12 St James Square',
                city: 'London',
                postcode: 'SW1Y 4LB',
                country: 'GB',
                latitude: 51.5,
                longitude: -0.13,
                verified: true,
                loginCount: 42,
                language: 'en',
                timezone: 'Europe/London',
                newsletter: false,
                score: '9.5',
            },
        },
        includeIsAndStandard: true,
    },
];

export { definitions };
