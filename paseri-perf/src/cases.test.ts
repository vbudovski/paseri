import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import type { CaseKey, GroupName, SchemaDefinition } from '../cases/_definition.ts';
import { ALL_GROUPS, findDefinition, moduleName } from '../cases/_definition.ts';
import { definitions } from '../cases/index.ts';
import { chooseCases, expandDefinitions } from './cases.ts';

const schema: SchemaDefinition['schema'] = () => {
    throw new Error('not used');
};

function extraKeysDefinition(
    overrides: Partial<Extract<SchemaDefinition, { matrix: 'extra-keys' }>> = {},
): SchemaDefinition {
    return {
        group: 'object',
        name: 'flat',
        matrix: 'extra-keys',
        schema,
        inputs: { valid: {}, extraKeys: {}, invalid: {} },
        ...overrides,
    };
}

function standardDefinition(
    overrides: Partial<Exclude<SchemaDefinition, { matrix: 'extra-keys' }>> = {},
): SchemaDefinition {
    return {
        group: 'array',
        name: 'list',
        matrix: 'standard',
        schema,
        inputs: { valid: [], invalid: 1 },
        ...overrides,
    };
}

function validatorDefinition(
    overrides: Partial<Exclude<SchemaDefinition, { matrix: 'extra-keys' }>> = {},
): SchemaDefinition {
    return {
        group: 'string',
        name: 'email',
        matrix: 'validator',
        schema,
        inputs: { valid: 'a', invalid: 1 },
        ...overrides,
    };
}

function ids(definitionList: readonly SchemaDefinition[]): string[] {
    return expandDefinitions(definitionList).map((perfCase) => perfCase.id);
}

describe('expandDefinitions', () => {
    it('expands an extra-keys definition to ten ids in order', () => {
        expect(ids([extraKeysDefinition()])).toEqual([
            'object/flat/runtime/safeParse/valid',
            'object/flat/runtime/safeParse/extra-keys',
            'object/flat/runtime/safeParse/invalid',
            'object/flat/runtime/parse/valid',
            'object/flat/runtime/parse/extra-keys',
            'object/flat/compiled/safeParse/valid',
            'object/flat/compiled/safeParse/extra-keys',
            'object/flat/compiled/safeParse/invalid',
            'object/flat/compiled/parse/valid',
            'object/flat/compiled/parse/extra-keys',
        ]);
    });
    it('gives six ids for a standard definition and four for a validator definition', () => {
        expect(ids([standardDefinition()])).toEqual([
            'array/list/runtime/safeParse/valid',
            'array/list/runtime/safeParse/invalid',
            'array/list/runtime/parse/valid',
            'array/list/compiled/safeParse/valid',
            'array/list/compiled/safeParse/invalid',
            'array/list/compiled/parse/valid',
        ]);
        expect(ids([validatorDefinition()])).toEqual([
            'string/email/runtime/safeParse/valid',
            'string/email/runtime/safeParse/invalid',
            'string/email/compiled/safeParse/valid',
            'string/email/compiled/safeParse/invalid',
        ]);
    });
    it('adds is/valid, is/invalid and standard/valid on both targets for includeIsAndStandard', () => {
        expect(ids([validatorDefinition({ includeIsAndStandard: true })])).toEqual([
            'string/email/runtime/safeParse/valid',
            'string/email/runtime/safeParse/invalid',
            'string/email/runtime/is/valid',
            'string/email/runtime/is/invalid',
            'string/email/runtime/standard/valid',
            'string/email/compiled/safeParse/valid',
            'string/email/compiled/safeParse/invalid',
            'string/email/compiled/is/valid',
            'string/email/compiled/is/invalid',
            'string/email/compiled/standard/valid',
        ]);
    });
    it('adds is/invalid-early after is/valid only when inputs.invalidEarly is set', () => {
        const withEarly = ids([
            validatorDefinition({
                includeIsAndStandard: true,
                inputs: { valid: 'a', invalid: 1, invalidEarly: 2 },
            }),
        ]);
        expect(withEarly).toContain('string/email/runtime/is/invalid-early');
        expect(withEarly).toContain('string/email/compiled/is/invalid-early');
        expect(withEarly.indexOf('string/email/runtime/is/invalid-early')).toBe(
            withEarly.indexOf('string/email/runtime/is/valid') + 1,
        );
        expect(withEarly.indexOf('string/email/compiled/is/invalid-early')).toBe(
            withEarly.indexOf('string/email/compiled/is/valid') + 1,
        );
        expect(ids([validatorDefinition()]).some((id) => id.includes('invalid-early'))).toBe(false);
    });
    it('adds is/invalid-early whatever the matrix', () => {
        const expanded = ids([validatorDefinition({ inputs: { valid: 'a', invalid: 1, invalidEarly: 2 } })]);
        expect(expanded).toHaveLength(6);
        expect(expanded).toContain('string/email/runtime/is/invalid-early');
    });
    it('flags only the listed representative keys', () => {
        const representative: CaseKey[] = ['runtime/safeParse/valid', 'compiled/parse/valid'];
        const flagged = expandDefinitions([standardDefinition({ representative })])
            .filter((perfCase) => perfCase.representative)
            .map((perfCase) => perfCase.id);
        expect(flagged).toEqual(['array/list/runtime/safeParse/valid', 'array/list/compiled/parse/valid']);
    });
    it('fills in the case fields from the definition', () => {
        const [first] = expandDefinitions([extraKeysDefinition({ group: 'real-world', name: 'order' })]);
        expect(first).toEqual({
            id: 'real-world/order/runtime/safeParse/valid',
            group: 'real-world',
            definitionName: 'order',
            moduleName: 'RealWorldOrder',
            target: 'runtime',
            entry: 'safeParse',
            input: 'valid',
            representative: false,
        });
    });
    it('throws, naming the key, when a representative key is outside the matrix', () => {
        const definition = standardDefinition({ representative: ['runtime/parse/invalid'] });
        expect(() => expandDefinitions([definition])).toThrow(
            'Representative key runtime/parse/invalid is outside the matrix of array/list',
        );
    });
    it('names every representative key outside the matrix', () => {
        const definition = standardDefinition({ representative: ['runtime/parse/invalid', 'compiled/is/valid'] });
        expect(() => expandDefinitions([definition])).toThrow(
            'Representative keys runtime/parse/invalid, compiled/is/valid are outside the matrix of array/list',
        );
    });
    it('throws, naming the id, on duplicate ids', () => {
        expect(() => expandDefinitions([validatorDefinition(), validatorDefinition()])).toThrow(
            'string/email/runtime/safeParse/valid',
        );
    });
});

describe('chooseCases', () => {
    const cases = expandDefinitions([
        extraKeysDefinition({ group: 'object', name: 'flat', representative: ['runtime/safeParse/valid'] }),
        standardDefinition({ group: 'array', name: 'list', representative: ['compiled/safeParse/valid'] }),
        validatorDefinition({ group: 'string', name: 'email' }),
    ]);

    function choice(full: GroupName[], representative: GroupName[], only?: string) {
        return {
            fullGroups: new Set(full),
            representativeGroups: new Set(representative),
            ...(only === undefined ? {} : { only }),
        };
    }

    it('keeps every case of a full group', () => {
        const chosen = chooseCases(cases, choice(['object'], []));
        expect(chosen).toHaveLength(10);
        expect(chosen.every((perfCase) => perfCase.group === 'object')).toBe(true);
    });
    it('keeps only the flagged cases of a representative group', () => {
        expect(chooseCases(cases, choice([], ['object', 'array'])).map((perfCase) => perfCase.id)).toEqual([
            'object/flat/runtime/safeParse/valid',
            'array/list/compiled/safeParse/valid',
        ]);
    });
    it('drops a group in neither set', () => {
        expect(chooseCases(cases, choice([], []))).toEqual([]);
        expect(chooseCases(cases, choice(['object'], [])).some((perfCase) => perfCase.group === 'string')).toBe(false);
    });
    it('narrows the chosen cases to ids containing the only substring, case-sensitively', () => {
        const chosen = chooseCases(cases, choice(['object', 'string'], [], 'email'));
        expect(chosen.map((perfCase) => perfCase.id)).toEqual([
            'string/email/runtime/safeParse/valid',
            'string/email/runtime/safeParse/invalid',
            'string/email/compiled/safeParse/valid',
            'string/email/compiled/safeParse/invalid',
        ]);
        expect(chooseCases(cases, choice(['string'], [], 'Email'))).toEqual([]);
    });
});

describe('moduleName', () => {
    it('is the PascalCase of group and name', () => {
        expect(moduleName({ group: 'real-world', name: 'order' })).toBe('RealWorldOrder');
        expect(moduleName({ group: 'refine-chain', name: 'chain-two-steps' })).toBe('RefineChainChainTwoSteps');
    });
});

describe('findDefinition', () => {
    it('returns the matching definition and throws otherwise', () => {
        const definition = validatorDefinition();
        expect(findDefinition([definition], 'string', 'email')).toBe(definition);
        expect(() => findDefinition([definition], 'string', 'url')).toThrow('No case definition string/url');
    });
});

describe('ALL_GROUPS', () => {
    it('lists the sixteen groups in order', () => {
        expect(ALL_GROUPS).toEqual([
            'object',
            'array',
            'tuple',
            'record',
            'set',
            'map',
            'union',
            'lazy',
            'strip',
            'string',
            'number',
            'bigint',
            'refine-chain',
            'primitives',
            'temporal',
            'real-world',
        ]);
    });
});

describe('real-world order', () => {
    const order = findDefinition(definitions, 'real-world', 'order');

    it('uses the extra-keys matrix and the listed representative keys', () => {
        expect(order.matrix).toBe('extra-keys');
        expect(order.representative).toEqual(['runtime/safeParse/valid', 'compiled/safeParse/valid']);
        expect(order.includeIsAndStandard).toBe(true);
    });
    it('accepts its valid and extraKeys inputs and rejects its invalid input', () => {
        if (order.matrix !== 'extra-keys') {
            throw new Error('order must use the extra-keys matrix');
        }
        const schemaInstance = order.schema();
        expect(schemaInstance.safeParse(order.inputs.valid).ok).toBe(true);
        expect(schemaInstance.safeParse(order.inputs.extraKeys).ok).toBe(true);
        expect(schemaInstance.safeParse(order.inputs.invalid).ok).toBe(false);
    });

    function fields(value: unknown): Record<string, unknown> {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            throw new Error('expected a plain object');
        }
        const record: Record<string, unknown> = { ...value };
        return record;
    }

    it('adds exactly one key to the valid input for its extraKeys input', () => {
        if (order.matrix !== 'extra-keys') {
            throw new Error('order must use the extra-keys matrix');
        }
        const valid = fields(order.inputs.valid);
        const extraKeys = fields(order.inputs.extraKeys);
        const added = Object.keys(extraKeys).filter((key) => !Object.hasOwn(valid, key));
        expect(added).toHaveLength(1);
        expect(Object.fromEntries(Object.entries(extraKeys).filter(([key]) => !added.includes(key)))).toEqual(valid);
    });

    it('differs from the valid input only at note in its invalid input', () => {
        const { note: validNote, ...validRest } = fields(order.inputs.valid);
        const { note: invalidNote, ...invalidRest } = fields(order.inputs.invalid);
        expect(invalidRest).toEqual(validRest);
        expect(invalidNote).not.toEqual(validNote);
    });
});
