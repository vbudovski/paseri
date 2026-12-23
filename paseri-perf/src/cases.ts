import type { CaseKey, EntryPoint, GroupName, InputKind, SchemaDefinition, Target } from '../cases/_definition.ts';
import { moduleName } from '../cases/_definition.ts';

interface PerfCase {
    readonly id: string;
    readonly group: GroupName;
    readonly definitionName: string;
    readonly moduleName: string;
    readonly target: Target;
    readonly entry: EntryPoint;
    readonly input: InputKind;
    readonly representative: boolean;
}

interface CaseChoice {
    readonly fullGroups: ReadonlySet<GroupName>;
    readonly representativeGroups: ReadonlySet<GroupName>;
    readonly only?: string;
}

type EntryInput = `${EntryPoint}/${InputKind}`;

const TARGETS: readonly Target[] = ['runtime', 'compiled'];

const EXPANSION_ORDER: readonly (readonly [EntryPoint, InputKind])[] = [
    ['safeParse', 'valid'],
    ['safeParse', 'extra-keys'],
    ['safeParse', 'invalid'],
    ['parse', 'valid'],
    ['parse', 'extra-keys'],
    ['is', 'valid'],
    ['is', 'invalid-early'],
    ['is', 'invalid'],
    ['standard', 'valid'],
];

const MATRIX_KEYS: Record<SchemaDefinition['matrix'], readonly EntryInput[]> = {
    'extra-keys': ['safeParse/valid', 'safeParse/extra-keys', 'safeParse/invalid', 'parse/valid', 'parse/extra-keys'],
    standard: ['safeParse/valid', 'safeParse/invalid', 'parse/valid'],
    validator: ['safeParse/valid', 'safeParse/invalid'],
};

function includedKeys(definition: SchemaDefinition): ReadonlySet<EntryInput> {
    const keys = new Set<EntryInput>(MATRIX_KEYS[definition.matrix]);
    if (definition.includeIsAndStandard === true) {
        keys.add('is/valid');
        keys.add('is/invalid');
        keys.add('standard/valid');
    }
    if (definition.inputs.invalidEarly !== undefined) {
        keys.add('is/invalid-early');
    }

    return keys;
}

function expandDefinitions(definitions: readonly SchemaDefinition[]): PerfCase[] {
    const cases: PerfCase[] = [];
    const seen = new Set<string>();
    for (const definition of definitions) {
        const keys = includedKeys(definition);
        const representative = new Set<CaseKey>(definition.representative);
        for (const target of TARGETS) {
            for (const [entry, input] of EXPANSION_ORDER) {
                const entryInput: EntryInput = `${entry}/${input}`;
                if (!keys.has(entryInput)) {
                    continue;
                }
                const id = `${definition.group}/${definition.name}/${target}/${entryInput}`;
                if (seen.has(id)) {
                    throw new Error(`Duplicate case id ${id}`);
                }
                seen.add(id);
                const key: CaseKey = `${target}/${entryInput}`;
                cases.push({
                    id,
                    group: definition.group,
                    definitionName: definition.name,
                    moduleName: moduleName(definition),
                    target,
                    entry,
                    input,
                    representative: representative.has(key),
                });
                representative.delete(key);
            }
        }
        if (representative.size > 0) {
            const outside = [...representative].join(', ');
            const subject =
                representative.size === 1 ? `Representative key ${outside} is` : `Representative keys ${outside} are`;
            throw new Error(`${subject} outside the matrix of ${definition.group}/${definition.name}`);
        }
    }

    return cases;
}

function chooseCases(cases: readonly PerfCase[], choice: CaseChoice): PerfCase[] {
    return cases.filter((perfCase) => {
        const chosen =
            choice.fullGroups.has(perfCase.group) ||
            (choice.representativeGroups.has(perfCase.group) && perfCase.representative);
        if (!chosen) {
            return false;
        }

        return choice.only === undefined || perfCase.id.includes(choice.only);
    });
}

export { type CaseChoice, chooseCases, expandDefinitions, type PerfCase };
