import fc from 'fast-check';
import type { Expected, Message } from './assertions.ts';
import { eitherOf, nestedMessages, objectWith } from './built.ts';
import { junk } from './junk.ts';
import type { AnySchema, ChildSpecs, Fault, InputStyle, KindModule, Nested, Spec, VerdictRow } from './kind.ts';
import { arrayKind } from './kinds/array.ts';
import { bigintKind } from './kinds/bigint.ts';
import { booleanKind } from './kinds/boolean.ts';
import { chainKind } from './kinds/chain.ts';
import { dateKind } from './kinds/date.ts';
import { defaultKind } from './kinds/default.ts';
import { enumKind } from './kinds/enum.ts';
import { lazyChainKind, lazyKind, selfUnionKind, treeKind } from './kinds/lazy.ts';
import { literalKind } from './kinds/literal.ts';
import { mapKind } from './kinds/map.ts';
import { neverKind } from './kinds/never.ts';
import { nullKind } from './kinds/null.ts';
import { nullableKind } from './kinds/nullable.ts';
import { numberKind } from './kinds/number.ts';
import { type ObjectSpec, objectKind } from './kinds/object.ts';
import { optionalKind } from './kinds/optional.ts';
import { recordKind } from './kinds/record.ts';
import { refineKind } from './kinds/refine.ts';
import { setKind } from './kinds/set.ts';
import { stringKind } from './kinds/string.ts';
import { symbolKind } from './kinds/symbol.ts';
import { temporalKind } from './kinds/temporal.ts';
import { tupleKind } from './kinds/tuple.ts';
import { undefinedKind } from './kinds/undefined.ts';
import { taggedKind, unionKind } from './kinds/union.ts';
import { unknownKind } from './kinds/unknown.ts';
import { noChildren } from './no-children.ts';
import { type ObjectSchema, objectSchema } from './object-schema.ts';
import { type ClassName, classNames, valueClasses } from './value-classes.ts';

type KindName = Spec['kind'];

const kinds: { readonly [Name in KindName]: KindModule<Extract<Spec, { kind: Name }>> } = {
    array: arrayKind,
    bigint: bigintKind,
    boolean: booleanKind,
    chain: chainKind,
    date: dateKind,
    default: defaultKind,
    enum: enumKind,
    lazy: lazyKind,
    lazyChain: lazyChainKind,
    literal: literalKind,
    map: mapKind,
    never: neverKind,
    null: nullKind,
    nullable: nullableKind,
    number: numberKind,
    object: objectKind,
    optional: optionalKind,
    record: recordKind,
    refine: refineKind,
    selfUnion: selfUnionKind,
    set: setKind,
    string: stringKind,
    symbol: symbolKind,
    tagged: taggedKind,
    temporal: temporalKind,
    tree: treeKind,
    tuple: tupleKind,
    undefined: undefinedKind,
    union: unionKind,
    unknown: unknownKind,
};

const kindNames = Object.keys(kinds) as KindName[];

// TypeScript cannot know that `kinds[spec.kind]` accepts the type of `spec`.
function kindOf(spec: Spec): KindModule<Spec> {
    return kinds[spec.kind] as KindModule<Spec>;
}

function rejectionsOf(spec: Spec, name: ClassName, nested: Nested): readonly string[] {
    const kind = kindOf(spec);
    if (kind.rejections !== undefined) {
        return kind.rejections(spec, name, nested);
    }
    const verdict = kind.verdicts[0]?.verdicts[name];
    if (verdict === 'accept') {
        throw new Error(`${spec.kind} accepts ${name}`);
    }
    return [verdict ?? 'invalid_type'];
}

function wrongTypes(spec: Spec, nested: Nested): fc.Arbitrary<Fault> | undefined {
    const accepted = nested.acceptedClasses(spec);
    const rejected = classNames.filter((name) => !accepted.includes(name));
    if (rejected.length === 0) {
        return undefined;
    }
    return fc.constantFrom(...rejected).chain((name) =>
        valueClasses[name].sample.map((input) => ({
            input,
            messages: rejectionsOf(spec, name, nested).map((message) => ({ path: [], message })),
        })),
    );
}

function nestedFor(style: InputStyle): Nested {
    const nested: Nested = {
        build: (spec) => kindOf(spec).build(spec, nested),
        arbitraryInput: (spec) =>
            fc.oneof(
                { weight: 7, arbitrary: kindOf(spec).arbitraryInput(spec, nested, style) },
                { weight: 1, arbitrary: junk },
            ),
        acceptedClasses: (spec) => kindOf(spec).acceptedClasses(spec, nested),
        validInput: (spec) => kindOf(spec).validInput(spec, nested),
        faultyInput: (spec) => {
            const wrongType = wrongTypes(spec, nested);
            const brokenRule = kindOf(spec).faultyInput?.(spec, nested);
            // After a wrong type, Paseri does not look deeper. Most faults thus break a rule or a deeper value.
            return wrongType === undefined || brokenRule === undefined
                ? (wrongType ?? brokenRule)
                : fc.oneof({ weight: 1, arbitrary: wrongType }, { weight: 5, arbitrary: brokenRule });
        },
        rejections: (spec, name) => rejectionsOf(spec, name, nested),
        whenAbsent: (spec) => kindOf(spec).whenAbsent?.(spec, nested),
    };
    return nested;
}

const nestedByStyle: Record<InputStyle, Nested> = { ordinary: nestedFor('ordinary'), exotic: nestedFor('exotic') };

/** Values with the shape of the schema input, and with some wrong values at every level. */
function inputFor(spec: Spec, style: InputStyle): fc.Arbitrary<unknown> {
    return nestedByStyle[style].arbitraryInput(spec);
}

/** Undefined for a union with the same tag value in two members, which Paseri rejects. */
function buildSchema(spec: Spec): AnySchema | undefined {
    try {
        return nestedByStyle.ordinary.build(spec);
    } catch (error) {
        if (error instanceof Error && error.message.startsWith('Duplicate discriminator value')) {
            return undefined;
        }
        throw error;
    }
}

function childrenOf(spec: Spec): readonly Spec[] {
    return kindOf(spec).children(spec);
}

function containsKind(spec: Spec, name: KindName): boolean {
    return spec.kind === name || childrenOf(spec).some((child) => containsKind(child, name));
}

const verdictRows: readonly VerdictRow<Spec>[] = Object.values(kinds).flatMap(
    (kind) => kind.verdicts as readonly VerdictRow<Spec>[],
);

type Weights = Partial<Record<KindName, number>>;

function weighted(weights: Weights, children: ChildSpecs): fc.Arbitrary<Spec> {
    return fc.oneof(
        ...(Object.entries(weights) as [KindName, number][]).map(([name, weight]) => ({
            weight,
            arbitrary: kinds[name].specs(children) as fc.Arbitrary<Spec>,
        })),
    );
}

// A kind with several checks has the weight of several kinds. Literals have the most, because they are union tags.
const leafWeights: Weights = {
    string: 84,
    number: 42,
    temporal: 72,
    bigint: 30,
    boolean: 6,
    null: 6,
    undefined: 6,
    symbol: 6,
    unknown: 6,
    never: 6,
    date: 18,
    chain: 6,
    literal: 204,
    enum: 68,
    default: 34,
};

const nestedWeights: Weights = {
    optional: 3,
    nullable: 3,
    refine: 3,
    lazy: 3,
    array: 4,
    set: 4,
    record: 4,
    map: 6,
    tuple: 6,
    union: 12,
    tagged: 6,
    object: 18,
    tree: 6,
    lazyChain: 6,
    selfUnion: 2,
};

const rootWeights: Weights = {
    object: 6,
    union: 9,
    tagged: 3,
    array: 2,
    set: 2,
    record: 2,
    tuple: 3,
    map: 3,
    tree: 3,
    lazyChain: 3,
};

/** Schemas of up to three levels. Objects and unions of objects are frequent, because they use the most code paths. */
function weightedSpecs(): {
    readonly any: fc.Arbitrary<Spec>;
    readonly object: fc.Arbitrary<ObjectSpec>;
} {
    const leaf = weighted(leafWeights, noChildren);
    const flat = fc.oneof(leaf, kinds.object.specs({ any: leaf, withObjects: leaf, withDefaults: leaf, flat: leaf }));
    const childrenAt = (depth: number): ChildSpecs => {
        const any = depth === 0 ? leaf : specAt(depth);
        const object = kinds.object.specs({ any, withObjects: any, withDefaults: any, flat });
        const withObjects = fc.oneof(object, any);
        const withDefaults = fc.oneof(
            { weight: 1, arbitrary: kinds.default.specs(noChildren) },
            { weight: 3, arbitrary: withObjects },
        );
        return { any, withObjects, withDefaults, flat };
    };
    const specAt = (depth: number): fc.Arbitrary<Spec> =>
        fc.oneof(
            { weight: 4, arbitrary: leaf },
            { weight: 14, arbitrary: weighted(nestedWeights, childrenAt(depth - 1)) },
        );
    const rootChildren = childrenAt(1);
    const any = fc.oneof(
        { weight: 12, arbitrary: weighted(rootWeights, rootChildren) },
        { weight: 1, arbitrary: specAt(2) },
    );
    return { any, object: kinds.object.specs(rootChildren) };
}

const drawnSpecs = weightedSpecs();
const specArbitrary: fc.Arbitrary<Spec> = drawnSpecs.any;

const objectSpec: fc.Arbitrary<ObjectSpec> = drawnSpecs.object.filter((spec) => buildSchema(spec) !== undefined);

function buildObject({ fields, mode }: ObjectSpec): ObjectSchema {
    return objectSchema(fields, mode, nestedByStyle.ordinary);
}

/** A schema and inputs without a known result, to compare two implementations. */
type Case = { readonly spec: Spec; readonly inputs: readonly unknown[]; readonly maxDepth: number | undefined };

function arbitraryCase(style: InputStyle): fc.Arbitrary<Case> {
    return specArbitrary.chain((spec) =>
        fc.record({
            spec: fc.constant(spec),
            inputs: fc.array(inputFor(spec, style), { minLength: 1, maxLength: 6 }),
            // For a chain of lazy schemas, the limit is sometimes sufficient and sometimes too small.
            maxDepth: containsKind(spec, 'lazyChain')
                ? fc.integer({ min: 1, max: 3 })
                : fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
        }),
    );
}

type BuiltCase = { readonly spec: Spec; readonly input: unknown; readonly expected: Expected };

const validCase: fc.Arbitrary<BuiltCase> = specArbitrary
    .filter((spec) => nestedByStyle.ordinary.validInput(spec) !== undefined)
    .chain((spec) => {
        const values = nestedByStyle.ordinary.validInput(spec) ?? fc.constant({ input: undefined, output: undefined });
        return values.map(({ input, output }) => ({ spec, input, expected: { ok: true, value: output } }));
    });

type FaultySpec = { readonly spec: Spec; readonly fault: Fault };

const faultySpec: fc.Arbitrary<FaultySpec> = specArbitrary
    .filter((spec) => nestedByStyle.ordinary.faultyInput(spec) !== undefined)
    .chain((spec) => {
        const faulty = nestedByStyle.ordinary.faultyInput(spec) ?? fc.constant({ input: undefined, messages: [] });
        return faulty.map((fault) => ({ spec, fault }));
    });

const faultCase: fc.Arbitrary<BuiltCase> = faultySpec.map(({ spec, fault }) => ({
    spec,
    input: fault.input,
    expected: { ok: false, messages: fault.messages },
}));

function builtCaseFor(spec: ObjectSpec): fc.Arbitrary<BuiltCase> {
    const valid = nestedByStyle.ordinary.validInput(spec);
    const faulty = nestedByStyle.ordinary.faultyInput(spec);
    const cases = eitherOf<BuiltCase>(
        valid?.map(({ input, output }) => ({ spec, input, expected: { ok: true, value: output } })),
        faulty?.map(({ input, messages }) => ({ spec, input, expected: { ok: false, messages } })),
    );
    if (cases === undefined) {
        throw new Error('An object always rejects some input.');
    }
    return cases;
}

/**
 * An object with one number, bigint, string, date or Temporal field. In a larger schema, few inputs are near the bound
 * of a rule.
 */
const ruleCase: fc.Arbitrary<BuiltCase> = fc
    .oneof<fc.Arbitrary<Spec>[]>(
        kinds.number.specs(noChildren),
        kinds.bigint.specs(noChildren),
        kinds.string.specs(noChildren),
        kinds.date.specs(noChildren),
        kinds.temporal.specs(noChildren),
    )
    .chain((spec) => builtCaseFor({ kind: 'object', mode: 'strict', fields: [['a', spec]] }));

const siblingNames = ['a', 'b', 'c'];

function siblingCase(spec: Spec, input: unknown, messages: readonly Message[]): BuiltCase {
    return { spec, input, expected: { ok: false, messages } };
}

/** An object or tuple in which every child has a fault or is a missing required field. */
const mixedFaultCase: fc.Arbitrary<BuiltCase> = fc
    .array(fc.tuple(faultySpec, fc.nat({ max: 3 })), { minLength: 2, maxLength: 3 })
    .chain((drawn) => {
        const faulty = drawn.map(([entry, chance], index) => ({
            ...entry,
            name: siblingNames[index],
            leftOut: chance === 0 && nestedByStyle.ordinary.whenAbsent(entry.spec) === undefined,
        }));
        return fc.constantFrom(
            siblingCase(
                { kind: 'object', mode: 'strict', fields: faulty.map(({ name, spec }) => [name, spec] as const) },
                objectWith(faulty.filter(({ leftOut }) => !leftOut).map(({ name, fault }) => [name, fault.input])),
                faulty.flatMap(({ name, fault, leftOut }) =>
                    leftOut ? [{ path: [name], message: 'missing_value' }] : nestedMessages(fault, name),
                ),
            ),
            siblingCase(
                { kind: 'tuple', elements: faulty.map(({ spec }) => spec) },
                faulty.map(({ fault }) => fault.input),
                faulty.flatMap(({ fault }, index) => nestedMessages(fault, index)),
            ),
        );
    });

const elementFaultCase: fc.Arbitrary<BuiltCase> = faultySpec.chain(({ spec, fault }) => {
    const faulty = nestedByStyle.ordinary.faultyInput(spec) ?? fc.constant(fault);
    const distinctFaults = fc.uniqueArray(faulty, {
        minLength: 1,
        maxLength: 3,
        selector: ({ input }) => input,
        comparator: 'SameValueZero',
    });
    return distinctFaults.chain((faults) => {
        const inputs = faults.map(({ input }) => input);
        const atIndex = faults.flatMap((each, index) => nestedMessages(each, index));
        return fc.constantFrom(
            siblingCase({ kind: 'array', element: spec, check: 'none' }, inputs, atIndex),
            siblingCase({ kind: 'set', element: spec, check: 'none' }, new Set(inputs), atIndex),
            siblingCase(
                { kind: 'map', key: spec, value: spec, check: 'none' },
                new Map(inputs.map((input) => [input, input])),
                faults.flatMap((each, index) => [...nestedMessages(each, index, 0), ...nestedMessages(each, index, 1)]),
            ),
            siblingCase(
                { kind: 'record', element: spec },
                objectWith(inputs.map((input, index) => [siblingNames[index], input])),
                faults.flatMap((each, index) => nestedMessages(each, siblingNames[index])),
            ),
        );
    });
});

const siblingFaultCase: fc.Arbitrary<BuiltCase> = fc.oneof(mixedFaultCase, elementFaultCase);

export {
    type AnySchema,
    arbitraryCase,
    type BuiltCase,
    buildObject,
    buildSchema,
    builtCaseFor,
    type Case,
    childrenOf,
    faultCase,
    inputFor,
    type KindName,
    kindNames,
    objectSpec,
    ruleCase,
    type Spec,
    siblingFaultCase,
    validCase,
    verdictRows,
};
