import fc from 'fast-check';
import * as p from '../../src/index.ts';
import { faults, unchanged } from '../built.ts';
import type { AnySchema, KindModule } from '../kind.ts';
import type { ClassName } from '../value-classes.ts';

type EnumMembers = 'strings' | 'numbers' | 'bigints' | 'booleans';
type EnumSpec = { readonly kind: 'enum'; readonly members: EnumMembers };
type EnumCase = {
    readonly schema: AnySchema;
    readonly valid: readonly unknown[];
    readonly invalid: readonly unknown[];
    readonly classes: readonly ClassName[];
};

const enums: Record<EnumMembers, EnumCase> = {
    strings: {
        schema: p.enum('a', "b'\n"),
        valid: ['a', "b'\n"],
        invalid: ['c', 'A', 'ab'],
        classes: ['nonEmptyString'],
    },
    numbers: {
        schema: p.enum(1, -2.5, Number.NEGATIVE_INFINITY),
        valid: [1, -2.5, Number.NEGATIVE_INFINITY],
        invalid: [2, 2.5, '1', 1n],
        classes: ['safeInteger', 'fraction', 'negativeInfinity'],
    },
    bigints: { schema: p.enum(1n, -2n), valid: [1n, -2n], invalid: [2n, 1, '1'], classes: ['bigint'] },
    booleans: { schema: p.enum(true), valid: [true], invalid: [false, 'true', 1], classes: ['boolean'] },
};

const enumKind: KindModule<EnumSpec> = {
    specs: () =>
        fc.constantFrom(...(Object.keys(enums) as EnumMembers[])).map((members) => ({ kind: 'enum', members })),
    children: () => [],
    build: ({ members }) => enums[members].schema,
    arbitraryInput: ({ members }) => fc.constantFrom(...enums[members].valid, ...enums[members].invalid),
    acceptedClasses: ({ members }) => enums[members].classes,
    validInput: ({ members }) => unchanged(fc.constantFrom(...enums[members].valid)),
    faultyInput: ({ members }) => faults(fc.constantFrom(...enums[members].invalid), 'invalid_enum_value'),
    rejections: () => ['invalid_enum_value'],
    verdicts: [],
};

export { type EnumSpec, enumKind };
