import * as p from '@paseri/paseri';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import '@paseri/paseri/introspect';
import { compileStandardSync } from './aot-shadow.ts';

type FieldKind = 'required' | 'optional' | 'default';
type Presence = 'visible' | 'hidden' | 'absent' | 'undefined';
type ObjectMode = 'strict' | 'strip';

const fieldNames = ['f0', 'f1', 'f2'] as const;

function fieldSchema(kind: FieldKind): p.Schema<unknown> {
    switch (kind) {
        case 'required':
            return p.number();
        case 'optional':
            return p.number().optional();
        case 'default':
            return p.number().optional().default(0);
    }
}

function coreShape(kinds: readonly FieldKind[]): Record<string, p.Schema<unknown>> {
    const shape: Record<string, p.Schema<unknown>> = { sibling: p.string() };
    kinds.forEach((kind, index) => {
        shape[fieldNames[index]] = fieldSchema(kind);
    });
    return shape;
}

type Placement = {
    readonly schema: (kinds: readonly FieldKind[], mode: ObjectMode) => p.Schema<unknown>;
    readonly wrap: (data: Record<string, unknown>, kinds: readonly FieldKind[]) => unknown;
};

function objectCore(kinds: readonly FieldKind[], mode: ObjectMode): p.Schema<unknown> {
    const schema = p.object(coreShape(kinds));
    return mode === 'strip' ? schema.strip() : schema;
}

function withKind(data: Record<string, unknown>): Record<string, unknown> {
    data.kind = 'A';
    return data;
}

const recursiveSchemas = new Map<string, p.Schema<unknown>>();

function recursiveCore(kinds: readonly FieldKind[]): p.Schema<unknown> {
    const key = kinds.join();
    const cached = recursiveSchemas.get(key);
    if (cached !== undefined) {
        return cached;
    }
    const schema: p.Schema<unknown> = p.lazy(() => p.object({ ...coreShape(kinds), children: p.array(schema) }));
    recursiveSchemas.set(key, schema);
    return schema;
}

const placements: Record<string, Placement> = {
    top: { schema: objectCore, wrap: (data) => data },
    nested: {
        schema: (kinds, mode) => p.object({ outer: objectCore(kinds, mode) }),
        wrap: (data) => ({ outer: data }),
    },
    nestedOptional: {
        schema: (kinds, mode) => p.object({ outer: objectCore(kinds, mode).optional() }),
        wrap: (data) => ({ outer: data }),
    },
    array: { schema: (kinds, mode) => p.array(objectCore(kinds, mode)), wrap: (data) => [data] },
    tuple: { schema: (kinds, mode) => p.tuple(objectCore(kinds, mode)), wrap: (data) => [data] },
    set: { schema: (kinds, mode) => p.set(objectCore(kinds, mode)), wrap: (data) => new Set([data]) },
    map: {
        schema: (kinds, mode) => p.map(p.string(), objectCore(kinds, mode)),
        wrap: (data) => new Map([['key', data]]),
    },
    record: { schema: (kinds, mode) => p.record(objectCore(kinds, mode)), wrap: (data) => ({ key: data }) },
    discriminated: {
        schema: (kinds) =>
            p.union(
                p.object({ ...coreShape(kinds), kind: p.literal('A') }),
                p.object({ kind: p.literal('B'), other: p.number() }),
            ),
        wrap: withKind,
    },
    union: { schema: (kinds, mode) => p.union(objectCore(kinds, mode), p.null()), wrap: (data) => data },
    unionWithSet: { schema: (kinds, mode) => p.union(objectCore(kinds, mode), p.set(p.null())), wrap: (data) => data },
    refine: {
        schema: (kinds, mode) => objectCore(kinds, mode).refine((value) => value !== null, { code: 'custom' }),
        wrap: (data) => data,
    },
    chain: {
        schema: (kinds, mode) => objectCore(kinds, mode).chain(p.unknown(), (value) => p.ok(value)),
        wrap: (data) => data,
    },
    unionOfDiscriminatedChain: {
        schema: (kinds) =>
            p
                .union(
                    p.union(
                        p.object({ ...coreShape(kinds), kind: p.literal('A') }),
                        p.object({ kind: p.literal('B'), other: p.number() }),
                    ),
                    p.set(p.null()),
                )
                .chain(p.unknown(), (value) => p.ok(value)),
        wrap: withKind,
    },
    recursive: {
        schema: recursiveCore,
        wrap: (data, kinds) => {
            data.children = [];
            const parent: Record<string, unknown> = { sibling: 'ok', children: [data] };
            kinds.forEach((_kind, index) => {
                parent[fieldNames[index]] = 1;
            });
            return parent;
        },
    },
};

// A valid extra field on the parent object steers compiled code: an absent default must be filled, so the value takes
// the slow path, and a strict object holding an explicitly undefined optional field stays on the quick path, since that
// key is a field, not an unknown key.
type ExtraParentField = {
    readonly shape: Record<string, p.Schema<unknown>>;
    readonly data: () => Record<string, unknown>;
};

const extraParentFields: Record<string, ExtraParentField | undefined> = {
    none: undefined,
    undefinedOptional: {
        shape: { extra: p.object({ optional: p.number().optional() }) },
        data: () => ({ extra: { optional: undefined } }),
    },
    absentDefault: { shape: { filled: p.number().optional().default(0) }, data: () => ({}) },
};

function withExtraParentField(extraFieldName: string, placement: Placement): Placement {
    const extraField = extraParentFields[extraFieldName];
    if (extraField === undefined) {
        return placement;
    }
    return {
        schema: (kinds, mode) => p.object({ inner: placement.schema(kinds, mode), ...extraField.shape }),
        wrap: (data, kinds) => ({ inner: placement.wrap(data, kinds), ...extraField.data() }),
    };
}

type DrawnInput = {
    readonly kinds: readonly FieldKind[];
    readonly mode: ObjectMode;
    readonly presences: readonly Presence[];
    readonly unknownKeys: readonly string[];
    readonly hiddenUnknownKey: boolean;
    readonly siblingValid: boolean;
};

// Strip draws carry an unknown key and no default field. Otherwise compiled strip output still differs from the
// runtime's on a hidden field: it stays hidden, or is dropped beside a default.
const anyInput: fc.Arbitrary<DrawnInput> = fc
    .record({
        kinds: fc.array(fc.constantFrom<FieldKind>('required', 'optional', 'default'), { minLength: 1, maxLength: 3 }),
        mode: fc.constantFrom<ObjectMode>('strict', 'strip'),
        presences: fc.tuple(
            ...fieldNames.map(() => fc.constantFrom<Presence>('visible', 'hidden', 'absent', 'undefined')),
        ),
        unknownKeys: fc.uniqueArray(fc.constantFrom('x', 'y'), { maxLength: 2 }),
        hiddenUnknownKey: fc.boolean(),
        siblingValid: fc.boolean(),
    })
    .filter((drawn) => drawn.mode === 'strict' || (drawn.unknownKeys.length > 0 && !drawn.kinds.includes('default')));

// One enumerable unknown key per hidden field keeps the key count at what a fully visible input would have, which is
// where a count and a scan by name can disagree. Uniform draws rarely land there.
const countFillingInput: fc.Arbitrary<DrawnInput> = fc
    .array(fc.record({ kind: fc.constantFrom<FieldKind>('required', 'optional'), hidden: fc.boolean() }), {
        minLength: 1,
        maxLength: 3,
    })
    .filter((fields) => fields.some((field) => field.hidden))
    .chain((fields) =>
        fc
            .record({ hiddenUnknownKey: fc.boolean(), mode: fc.constantFrom<ObjectMode>('strict', 'strip') })
            .map(({ hiddenUnknownKey, mode }) => ({
                kinds: fields.map((field) => field.kind),
                mode,
                presences: fields.map((field): Presence => (field.hidden ? 'hidden' : 'visible')),
                unknownKeys: ['x', 'y', 'z'].slice(0, fields.filter((field) => field.hidden).length),
                hiddenUnknownKey,
                siblingValid: true,
            })),
    );

const drawnInput: fc.Arbitrary<DrawnInput> = fc.oneof(anyInput, countFillingInput);

// An absent optional field and a hidden one beside one unknown key: the input a key count can't tell from a valid one.
const hiddenFieldBesideUnknownKey: DrawnInput = {
    kinds: ['required', 'required', 'optional'],
    mode: 'strict',
    presences: ['visible', 'hidden', 'absent'],
    unknownKeys: ['x'],
    hiddenUnknownKey: false,
    siblingValid: true,
};

// In strip mode the same input must come back without the unknown key.
const strippedUnknownKeyBesideHiddenField: DrawnInput = { ...hiddenFieldBesideUnknownKey, mode: 'strip' };

function buildInput({
    kinds,
    presences,
    unknownKeys,
    hiddenUnknownKey,
    siblingValid,
}: DrawnInput): Record<string, unknown> {
    const data: Record<string, unknown> = { sibling: siblingValid ? 'ok' : 1 };
    kinds.forEach((_kind, index) => {
        const name = fieldNames[index];
        const presence = presences[index];
        if (presence === 'visible') {
            data[name] = 1;
        } else if (presence === 'undefined') {
            data[name] = undefined;
        } else if (presence === 'hidden') {
            Object.defineProperty(data, name, { value: 1, enumerable: false, writable: true, configurable: true });
        }
    });
    for (const key of unknownKeys) {
        data[key] = 1;
    }
    if (hiddenUnknownKey) {
        Object.defineProperty(data, 'hiddenUnknown', { value: 1, enumerable: false });
    }
    return data;
}

type Outcome = { readonly threw: true } | { readonly threw: false; readonly ok: boolean };

function outcome(run: () => boolean): Outcome {
    try {
        return { threw: false, ok: run() };
    } catch {
        return { threw: true };
    }
}

describe('compiled is on strict and strip objects with hidden fields', () => {
    for (const [placementName, basePlacement] of Object.entries(placements)) {
        for (const extraFieldName of Object.keys(extraParentFields)) {
            it(`equals compiled safeParse().ok: ${placementName}, extra parent field: ${extraFieldName}`, () => {
                const placement = withExtraParentField(extraFieldName, basePlacement);
                fc.assert(
                    fc.property(drawnInput, (drawn) => {
                        const compiled = compileStandardSync(placement.schema(drawn.kinds, drawn.mode));
                        if (compiled === null) {
                            throw new Error(`${placementName} did not AOT-compile`);
                        }
                        const value = placement.wrap(buildInput(drawn), drawn.kinds);
                        const isOutcome = outcome(() => compiled.is(value));
                        const safeParseOutcome = outcome(() => compiled.safeParse(value).ok);
                        expect(isOutcome).toEqual(safeParseOutcome);
                    }),
                    { numRuns: 100 },
                );
            });
        }
    }
});

describe('compiled safeParse and is against the runtime on strict and strip objects with hidden fields', () => {
    for (const [placementName, basePlacement] of Object.entries(placements)) {
        for (const extraFieldName of Object.keys(extraParentFields)) {
            it(`match the runtime: ${placementName}, extra parent field: ${extraFieldName}`, () => {
                const placement = withExtraParentField(extraFieldName, basePlacement);
                fc.assert(
                    fc.property(drawnInput, (drawn) => {
                        const schema = placement.schema(drawn.kinds, drawn.mode);
                        if (compileStandardSync(schema) === null) {
                            throw new Error(`${placementName} did not AOT-compile`);
                        }
                        const value = placement.wrap(buildInput(drawn), drawn.kinds);
                        // The aot-shadow import runs the compiled safeParse and is beside each runtime call and
                        // throws on any divergence in the result.
                        schema.safeParse(value);
                        schema.is(value);
                    }),
                    { numRuns: 100, examples: [[hiddenFieldBesideUnknownKey], [strippedUnknownKeyBesideHiddenField]] },
                );
            });
        }
    }
});

describe('compiled is with a getter that throws on every read', () => {
    // Which field is reached first is not contracted, so `is` may throw or return false. It must never return true.
    type FieldState = 'valid' | 'invalid' | 'throws' | 'absent';

    const states = fc.constantFrom<FieldState>('valid', 'invalid', 'throws', 'absent');
    const getterInput = fc.record({
        a: states,
        b: states,
        unknownKey: fc.boolean(),
        order: fc.shuffledSubarray(['a', 'b', 'x'], { minLength: 3 }),
    });
    type GetterInput = typeof getterInput extends fc.Arbitrary<infer Drawn> ? Drawn : never;

    function buildGetterInput({ a, b, unknownKey, order }: GetterInput): Record<string, unknown> {
        const data: Record<string, unknown> = {};
        const byKey: Record<string, FieldState> = { a, b, x: unknownKey ? 'valid' : 'absent' };
        for (const key of order) {
            const state = byKey[key];
            if (state === 'valid') {
                data[key] = 1;
            } else if (state === 'invalid') {
                data[key] = 'not a number';
            } else if (state === 'throws') {
                Object.defineProperty(data, key, {
                    get() {
                        throw new Error('boom');
                    },
                    enumerable: true,
                });
            }
        }
        return data;
    }

    const fields = { a: p.number(), b: p.number() };
    const getterPlacements: [string, p.Schema<unknown>, (data: unknown) => unknown][] = [
        ['strict', p.object(fields), (data) => data],
        ['strip', p.object(fields).strip(), (data) => data],
        ['passthrough', p.object(fields).passthrough(), (data) => data],
        ['nested', p.object({ outer: p.object(fields) }), (data) => ({ outer: data })],
        ['array of objects', p.array(p.object(fields)), (data) => [{ a: 1, b: 1 }, data]],
        ['union member', p.union(p.null(), p.object(fields)), (data) => data],
    ];

    for (const [name, schema, wrap] of getterPlacements) {
        it(`never returns true in ${name}`, () => {
            const compiled = compileStandardSync(schema);
            if (compiled === null) {
                throw new Error(`${name} did not AOT-compile`);
            }
            const reachable = getterInput.filter((drawn) => drawn.a === 'throws' || drawn.b === 'throws');
            fc.assert(
                fc.property(reachable, (drawn) => {
                    const input = wrap(buildGetterInput(drawn));
                    expect(outcome(() => compiled.is(input))).not.toEqual({ threw: false, ok: true });
                    expect(outcome(() => compiled.safeParse(input).ok)).not.toEqual({ threw: false, ok: true });
                }),
            );
        });
    }
});
