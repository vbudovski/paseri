import type { Schema } from '@paseri/paseri';

type GroupName =
    | 'object'
    | 'array'
    | 'tuple'
    | 'record'
    | 'set'
    | 'map'
    | 'union'
    | 'lazy'
    | 'strip'
    | 'string'
    | 'number'
    | 'bigint'
    | 'refine-chain'
    | 'primitives'
    | 'temporal'
    | 'real-world';

const ALL_GROUPS: readonly GroupName[] = [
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
];

const MATRICES = ['extra-keys', 'standard', 'validator'] as const;

type Matrix = (typeof MATRICES)[number];
type Target = 'runtime' | 'compiled';
type EntryPoint = 'safeParse' | 'parse' | 'is' | 'standard';
type InputKind = 'valid' | 'extra-keys' | 'invalid' | 'invalid-early';
type CaseKey = `${Target}/${EntryPoint}/${InputKind}`;

interface DefinitionBase {
    readonly group: GroupName;
    readonly name: string;
    readonly schema: () => Schema<unknown>;
    readonly representative?: readonly CaseKey[];
    readonly includeIsAndStandard?: true;
}

interface ExtraKeysDefinition extends DefinitionBase {
    readonly matrix: Extract<Matrix, 'extra-keys'>;
    readonly inputs: {
        readonly valid: unknown;
        readonly extraKeys: unknown;
        readonly invalid: unknown;
        readonly invalidEarly?: unknown;
    };
}

interface PlainDefinition extends DefinitionBase {
    readonly matrix: Exclude<Matrix, 'extra-keys'>;
    readonly inputs: {
        readonly valid: unknown;
        readonly invalid: unknown;
        readonly invalidEarly?: unknown;
    };
}

type SchemaDefinition = ExtraKeysDefinition | PlainDefinition;

function moduleName(definition: Pick<SchemaDefinition, 'group' | 'name'>): string {
    return `${definition.group}-${definition.name}`
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join('');
}

function findDefinition(definitions: readonly SchemaDefinition[], group: GroupName, name: string): SchemaDefinition {
    const found = definitions.find((definition) => definition.group === group && definition.name === name);
    if (found === undefined) {
        throw new Error(`No case definition ${group}/${name}`);
    }

    return found;
}

export {
    ALL_GROUPS,
    type CaseKey,
    type EntryPoint,
    findDefinition,
    type GroupName,
    type InputKind,
    MATRICES,
    type Matrix,
    moduleName,
    type SchemaDefinition,
    type Target,
};
