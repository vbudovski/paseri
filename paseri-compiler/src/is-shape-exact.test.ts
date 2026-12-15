import * as p from '@paseri/paseri';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import '@paseri/paseri/introspect';
import { compileStandardSync } from './aot-shadow.ts';

type Mode = 'strict' | 'strip' | 'passthrough';
type Leaf =
    | 'string'
    | 'boundedString'
    | 'patternString'
    | 'url'
    | 'includesString'
    | 'startsWithString'
    | 'endsWithString'
    | 'number'
    | 'boundedNumber'
    | 'gtNumber'
    | 'ltNumber'
    | 'lteNumber'
    | 'finiteNumber'
    | 'safeNumber'
    | 'bigint'
    | 'boundedBigint'
    | 'gtBigint'
    | 'ltBigint'
    | 'lteBigint'
    | 'boolean'
    | 'null'
    | 'undefined'
    | 'symbol'
    | 'unknown'
    | 'never'
    | 'date'
    | 'plainDate'
    | 'plainTime'
    | 'duration'
    | 'instant'
    | 'zonedDateTime'
    | 'plainYearMonth'
    | 'plainMonthDay'
    | 'plainDateTime';
type SizeCheck = 'none' | 'min' | 'max' | 'length';
type Wrapper = 'optional' | 'nullable' | 'refine' | 'lazy';
type LiteralValue = string | number | bigint | boolean;
type Tag = string | number | boolean;
type Field = readonly [string, Spec];
type TaggedMember = { readonly tag: Tag; readonly mode: Mode; readonly fields: readonly Field[] };
type Spec =
    | { readonly kind: 'leaf'; readonly leaf: Leaf }
    | { readonly kind: 'literal'; readonly value: LiteralValue }
    | { readonly kind: 'enum' }
    | { readonly kind: 'default' }
    | { readonly kind: Wrapper; readonly inner: Spec }
    | { readonly kind: 'chain'; readonly length: number; readonly inner: Spec }
    | { readonly kind: 'array' | 'set' | 'record'; readonly element: Spec; readonly check: SizeCheck }
    | { readonly kind: 'map'; readonly key: Spec; readonly value: Spec; readonly check: SizeCheck }
    | { readonly kind: 'tuple'; readonly elements: readonly Spec[] }
    | { readonly kind: 'union'; readonly members: readonly Spec[] }
    | { readonly kind: 'tagged'; readonly members: readonly TaggedMember[] }
    | { readonly kind: 'object'; readonly mode: Mode; readonly fields: readonly Field[] }
    | { readonly kind: 'tree'; readonly mode: Mode; readonly value: Spec };

type AnySchema = p.Schema<unknown>;
type Members = [AnySchema, AnySchema, ...AnySchema[]];
type ObjectSchema = ReturnType<typeof p.object<Record<string, AnySchema>>>;

function leafSchema(leaf: Leaf): AnySchema {
    switch (leaf) {
        case 'string':
            return p.string();
        case 'boundedString':
            return p.string().min(1).max(3);
        case 'patternString':
            return p.string().regex(/^[ab]+$/);
        case 'url':
            return p.string().url();
        case 'includesString':
            return p.string().includes('a');
        case 'startsWithString':
            return p.string().startsWith('a');
        case 'endsWithString':
            return p.string().endsWith('b');
        case 'number':
            return p.number();
        case 'boundedNumber':
            return p.number().gte(0).int();
        case 'gtNumber':
            return p.number().gt(0);
        case 'ltNumber':
            return p.number().lt(3);
        case 'lteNumber':
            return p.number().lte(1);
        case 'finiteNumber':
            return p.number().finite();
        case 'safeNumber':
            return p.number().safe();
        case 'bigint':
            return p.bigint();
        case 'boundedBigint':
            return p.bigint().gte(0n);
        case 'gtBigint':
            return p.bigint().gt(0n);
        case 'ltBigint':
            return p.bigint().lt(1n);
        case 'lteBigint':
            return p.bigint().lte(0n);
        case 'boolean':
            return p.boolean();
        case 'null':
            return p.null();
        case 'undefined':
            return p.undefined();
        case 'symbol':
            return p.symbol();
        case 'unknown':
            return p.unknown();
        case 'never':
            return p.never();
        case 'date':
            return p.date();
        case 'plainDate':
            return p.plainDate();
        case 'plainTime':
            return p.plainTime();
        case 'duration':
            return p.duration();
        case 'instant':
            return p.instant();
        case 'zonedDateTime':
            return p.zonedDateTime();
        case 'plainYearMonth':
            return p.plainYearMonth();
        case 'plainMonthDay':
            return p.plainMonthDay();
        case 'plainDateTime':
            return p.plainDateTime();
    }
}

// Sizes that the drawn arrays, sets and maps of up to three elements both meet and miss.
function withSizeCheck<T extends { min(size: number): T; max(size: number): T }>(
    schema: T,
    check: Exclude<SizeCheck, 'length'>,
): T {
    switch (check) {
        case 'none':
            return schema;
        case 'min':
            return schema.min(1);
        case 'max':
            return schema.max(2);
    }
}

function withMode(schema: ObjectSchema, mode: Mode): AnySchema {
    switch (mode) {
        case 'strict':
            return schema;
        case 'strip':
            return schema.strip();
        case 'passthrough':
            return schema.passthrough();
    }
}

function objectSchema(fields: readonly Field[], mode: Mode): AnySchema {
    return withMode(p.object(Object.fromEntries(fields.map(([name, spec]) => [name, schemaOf(spec)]))), mode);
}

function schemaOf(spec: Spec): AnySchema {
    switch (spec.kind) {
        case 'leaf':
            return leafSchema(spec.leaf);
        case 'literal':
            // `literal` types its argument as one literal type, which a drawn value can't name.
            return p.literal(spec.value as never);
        case 'enum':
            return p.enum('a', 'b');
        case 'default':
            return p.number().optional().default(0);
        case 'optional':
            return schemaOf(spec.inner).optional();
        case 'nullable':
            return schemaOf(spec.inner).nullable();
        case 'refine':
            return schemaOf(spec.inner).refine((value) => value !== 3 && value !== 'b', { code: 'vetoed' });
        case 'lazy': {
            const inner = schemaOf(spec.inner);
            return p.lazy(() => inner);
        }
        case 'chain': {
            let schema = schemaOf(spec.inner);
            for (let link = 0; link < spec.length; link++) {
                const inner = schema;
                schema = p.lazy(() => inner);
            }
            return schema;
        }
        case 'array':
            return spec.check === 'length'
                ? p.array(schemaOf(spec.element)).length(2)
                : withSizeCheck(p.array(schemaOf(spec.element)), spec.check);
        case 'set':
            return spec.check === 'length'
                ? p.set(schemaOf(spec.element)).size(2)
                : withSizeCheck(p.set(schemaOf(spec.element)), spec.check);
        case 'record':
            return p.record(schemaOf(spec.element));
        case 'map':
            return spec.check === 'length'
                ? p.map(schemaOf(spec.key), schemaOf(spec.value)).size(2)
                : withSizeCheck(p.map(schemaOf(spec.key), schemaOf(spec.value)), spec.check);
        case 'tuple':
            return p.tuple(...(spec.elements.map(schemaOf) as Members));
        case 'union':
            return p.union(...(spec.members.map(schemaOf) as Members));
        case 'tagged':
            return p.union(
                ...(spec.members.map((member) =>
                    objectSchema([['kind', { kind: 'literal', value: member.tag }], ...member.fields], member.mode),
                ) as Members),
            );
        case 'object':
            return objectSchema(spec.fields, spec.mode);
        case 'tree': {
            const value = schemaOf(spec.value);
            const tree: AnySchema = p.lazy(() => withMode(p.object({ value, children: p.array(tree) }), spec.mode));
            return tree;
        }
    }
}

// Values that sit on the edges of the leaf checks: NaN and -0 for literals and numbers, the refine's vetoed 3 and 'b',
// and wrong types for every position.
const junk: fc.Arbitrary<unknown> = fc.constantFrom<unknown>(
    Number.NaN,
    -0,
    0,
    3,
    2.5,
    'a',
    'b',
    '',
    true,
    null,
    undefined,
    1n,
    Symbol.iterator,
    [],
    {},
);

type Presence = 'visible' | 'hidden' | 'inherited' | 'inheritedHidden' | 'absent' | 'undefined';

const presence = fc.constantFrom<Presence>(
    'visible',
    'visible',
    'visible',
    'visible',
    'visible',
    'visible',
    'hidden',
    'inherited',
    'inheritedHidden',
    'absent',
    'undefined',
);

const unknownKeyPool = ['a', 'b', 'c', 'kind', 'x', 'toString', '__proto__'];

function defineValue(target: object, key: string, value: unknown, enumerable: boolean): void {
    Object.defineProperty(target, key, { value, enumerable, writable: true, configurable: true });
}

type DrawnObject = {
    readonly presences: readonly Presence[];
    readonly values: readonly unknown[];
    readonly unknownKeys: readonly string[];
    readonly inheritedUnknownKeys: readonly string[];
    readonly hiddenUnknownKey: boolean;
};

// Inherited fields and keys sit on a prototype whose own `constructor` is `Object`, so the object stays plain.
function buildObject(names: readonly string[], drawn: DrawnObject): object {
    const inherited =
        drawn.inheritedUnknownKeys.length > 0 ||
        drawn.presences.some((entry) => entry === 'inherited' || entry === 'inheritedHidden');
    const prototype: object = {};
    defineValue(prototype, 'constructor', Object, false);
    const target: object = inherited ? Object.create(prototype) : {};
    names.forEach((name, index) => {
        const value = drawn.values[index];
        switch (drawn.presences[index]) {
            case 'visible':
                defineValue(target, name, value, true);
                break;
            case 'undefined':
                defineValue(target, name, undefined, true);
                break;
            case 'hidden':
                defineValue(target, name, value, false);
                break;
            case 'inherited':
                defineValue(prototype, name, value, true);
                break;
            case 'inheritedHidden':
                defineValue(prototype, name, value, false);
                break;
            case 'absent':
                break;
        }
    });
    for (const key of drawn.unknownKeys) {
        defineValue(target, key, 1, true);
    }
    for (const key of drawn.inheritedUnknownKeys) {
        defineValue(prototype, key, 1, true);
    }
    if (drawn.hiddenUnknownKey) {
        defineValue(target, 'hiddenUnknown', 1, false);
    }
    return target;
}

function objectValue(entries: readonly (readonly [string, fc.Arbitrary<unknown>])[]): fc.Arbitrary<unknown> {
    const names = entries.map(([name]) => name);
    const someUnknownKeys = fc.oneof(
        { weight: 3, arbitrary: fc.constant([]) },
        { weight: 1, arbitrary: fc.subarray(unknownKeyPool.filter((key) => !names.includes(key))) },
    );
    return fc
        .record({
            presences: fc.tuple(...entries.map(() => presence)),
            values: fc.tuple(...entries.map(([, value]) => value)),
            unknownKeys: someUnknownKeys,
            inheritedUnknownKeys: someUnknownKeys,
            hiddenUnknownKey: fc.boolean(),
        })
        .map((drawn) => buildObject(names, drawn));
}

function fieldValues(fields: readonly Field[]): (readonly [string, fc.Arbitrary<unknown>])[] {
    return fields.map(([name, spec]) => [name, valueArbitrary(spec)]);
}

// One value of each Temporal type, so each Temporal leaf draws its own type and the others.
const temporalValues: readonly unknown[] = [
    Temporal.PlainDate.from('2020-01-01'),
    Temporal.PlainTime.from('10:00'),
    Temporal.Duration.from('PT1H'),
    Temporal.Instant.from('2020-01-01T00:00:00Z'),
    Temporal.ZonedDateTime.from('2020-01-01T00:00:00+00:00[UTC]'),
    Temporal.PlainYearMonth.from('2020-01'),
    Temporal.PlainMonthDay.from('01-01'),
    Temporal.PlainDateTime.from('2020-01-01T10:00'),
];

function leafValue(leaf: Leaf): fc.Arbitrary<unknown> {
    switch (leaf) {
        case 'string':
        case 'boundedString':
        case 'patternString':
        case 'url':
        case 'includesString':
        case 'startsWithString':
        case 'endsWithString':
            return fc.constantFrom('', 'a', 'abcd', 'b', 'https://example.com', 'http://[::1');
        case 'number':
        case 'boundedNumber':
        case 'gtNumber':
        case 'ltNumber':
        case 'lteNumber':
        case 'finiteNumber':
        case 'safeNumber':
            return fc.constantFrom(0, -0, 1, -1, 2.5, 3, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY);
        case 'bigint':
        case 'boundedBigint':
        case 'gtBigint':
        case 'ltBigint':
        case 'lteBigint':
            return fc.constantFrom(0n, 1n, -1n);
        case 'boolean':
            return fc.boolean();
        case 'null':
            return fc.constant(null);
        case 'undefined':
            return fc.constant(undefined);
        case 'symbol':
            return fc.constant(Symbol.iterator);
        case 'unknown':
        case 'never':
            return junk;
        case 'date':
            return fc.constantFrom(new Date(0), new Date(Number.NaN));
        case 'plainDate':
            return fc.constant(Temporal.PlainDate.from('2020-01-01'));
        case 'plainTime':
            return fc.constant(Temporal.PlainTime.from('10:00'));
        case 'duration':
            return fc.constant(Temporal.Duration.from('PT1H'));
        case 'instant':
        case 'zonedDateTime':
        case 'plainYearMonth':
        case 'plainMonthDay':
        case 'plainDateTime':
            return fc.constantFrom(...temporalValues);
    }
}

function treeValue(spec: Extract<Spec, { kind: 'tree' }>, depth: number): fc.Arbitrary<unknown> {
    const children = depth === 0 ? fc.constant([]) : fc.array(treeValue(spec, depth - 1), { maxLength: 2 });
    return fc.oneof(
        {
            weight: 4,
            arbitrary: objectValue([
                ['value', valueArbitrary(spec.value)],
                ['children', children],
            ]),
        },
        { weight: 1, arbitrary: junk },
    );
}

const tupleLengthChanges: readonly ((elements: unknown[]) => unknown[])[] = [
    (elements) => elements,
    (elements) => [...elements, 1],
    (elements) => elements.slice(0, -1),
];

function shapedValue(spec: Spec): fc.Arbitrary<unknown> {
    switch (spec.kind) {
        case 'leaf':
            return leafValue(spec.leaf);
        case 'literal':
            return fc.constantFrom<unknown>(spec.value, Number.NaN, -0, 0, 'a', true);
        case 'enum':
            return fc.constantFrom('a', 'b', 'c');
        case 'default':
            return fc.constantFrom<unknown>(undefined, 0, 1, 'a', Number.NaN);
        case 'optional':
            return fc.oneof(fc.constant(undefined), valueArbitrary(spec.inner));
        case 'nullable':
            return fc.oneof(fc.constant(null), valueArbitrary(spec.inner));
        case 'refine':
        case 'lazy':
        case 'chain':
            return valueArbitrary(spec.inner);
        case 'array':
            return fc.array(valueArbitrary(spec.element), { maxLength: 3 });
        case 'set':
            return fc.array(valueArbitrary(spec.element), { maxLength: 3 }).map((elements) => new Set(elements));
        case 'record':
            return objectValue(['x', 'y', '__proto__'].map((key) => [key, valueArbitrary(spec.element)]));
        case 'map':
            return fc
                .array(fc.tuple(valueArbitrary(spec.key), valueArbitrary(spec.value)), { maxLength: 3 })
                .map((entries) => new Map(entries));
        case 'tuple':
            return fc
                .tuple(fc.tuple(...spec.elements.map(valueArbitrary)), fc.constantFrom(...tupleLengthChanges))
                .map(([elements, change]) => change(elements));
        case 'union':
            return fc.oneof(...spec.members.map(valueArbitrary));
        case 'tagged': {
            const tags = fc.constantFrom<unknown>(...spec.members.map((member) => member.tag), Number.NaN, 'a');
            return fc.oneof(
                ...spec.members.map((member) => objectValue([['kind', tags], ...fieldValues(member.fields)])),
            );
        }
        case 'object':
            return objectValue(fieldValues(spec.fields));
        case 'tree':
            return treeValue(spec, 3);
    }
}

function valueArbitrary(spec: Spec): fc.Arbitrary<unknown> {
    return fc.oneof({ weight: 7, arbitrary: shapedValue(spec) }, { weight: 1, arbitrary: junk });
}

const leafSpec: fc.Arbitrary<Spec> = fc
    .constantFrom<Leaf>(
        'string',
        'boundedString',
        'patternString',
        'url',
        'includesString',
        'startsWithString',
        'endsWithString',
        'number',
        'boundedNumber',
        'gtNumber',
        'ltNumber',
        'lteNumber',
        'finiteNumber',
        'safeNumber',
        'bigint',
        'boundedBigint',
        'gtBigint',
        'ltBigint',
        'lteBigint',
        'boolean',
        'null',
        'undefined',
        'symbol',
        'unknown',
        'never',
        'date',
        'plainDate',
        'plainTime',
        'duration',
        'instant',
        'zonedDateTime',
        'plainYearMonth',
        'plainMonthDay',
        'plainDateTime',
    )
    .map((leaf) => ({ kind: 'leaf', leaf }));

const literalSpec: fc.Arbitrary<Spec> = fc
    .constantFrom<LiteralValue>('A', 'b', 3, 0, -0, Number.NaN, Number.NaN, 1n, true)
    .map((value) => ({ kind: 'literal', value }));

const mode = fc.constantFrom<Mode>('strict', 'strip', 'passthrough');

const leafish: fc.Arbitrary<Spec> = fc.oneof(
    { weight: 6, arbitrary: leafSpec },
    { weight: 6, arbitrary: literalSpec },
    { weight: 2, arbitrary: fc.constant<Spec>({ kind: 'enum' }) },
    { weight: 1, arbitrary: fc.constant<Spec>({ kind: 'default' }) },
);

type Compounds = Record<
    'object' | 'union' | 'tagged' | 'tuple' | 'container' | 'map' | 'tree' | 'wrapper' | 'chain',
    fc.Arbitrary<Spec>
>;

// Optional and default fields, objects in containers and unions of objects sharing field names are where a shape
// check can fail valid input, so they're drawn often.
function compounds(child: fc.Arbitrary<Spec>): Compounds {
    const fieldSpec = fc.oneof(
        { weight: 6, arbitrary: child },
        { weight: 2, arbitrary: child.map((inner): Spec => ({ kind: 'optional', inner })) },
        { weight: 1, arbitrary: fc.constant<Spec>({ kind: 'default' }) },
    );
    const fields = fc.uniqueArray(fc.tuple(fc.constantFrom('a', 'b', 'c'), fieldSpec), {
        minLength: 1,
        maxLength: 3,
        selector: ([name]) => name,
    });
    const object = fc.record({ kind: fc.constant('object' as const), mode, fields });
    const objectOrChild = fc.oneof(object, child);
    const anyUnion = fc
        .array(objectOrChild, { minLength: 2, maxLength: 3 })
        .map((members): Spec => ({ kind: 'union', members }));
    // Each member adds a field to the one before, so an input for a later member has extra keys for an earlier one. A
    // wrapped member folds its own key count, so it may sit before a member that counts keys.
    const wideningUnion = fc
        .tuple(
            fc.uniqueArray(fc.tuple(fc.constantFrom('a', 'b', 'c'), child), {
                minLength: 2,
                maxLength: 3,
                selector: ([name]) => name,
            }),
            fc.array(
                fc.tuple(
                    fc.constantFrom<Mode>('strict', 'strict', 'passthrough'),
                    fc.constantFrom<Wrapper | 'none'>('none', 'none', 'optional', 'nullable', 'refine', 'lazy'),
                ),
                { minLength: 2, maxLength: 3 },
            ),
        )
        .map(
            ([entries, members]): Spec => ({
                kind: 'union',
                members: members.map(([memberMode, wrapper], index): Spec => {
                    const member: Spec = { kind: 'object', mode: memberMode, fields: entries.slice(0, index + 1) };
                    return wrapper === 'none' ? member : { kind: wrapper, inner: member };
                }),
            }),
        );
    const tagged = fc
        .uniqueArray(fc.constantFrom<Tag>('A', 'B', 0, 1, true, Number.NaN), {
            minLength: 2,
            maxLength: 3,
            comparator: 'SameValueZero',
        })
        .chain((tags) => fc.tuple(...tags.map((tag) => fc.record({ tag: fc.constant(tag), mode, fields }))))
        .map((members): Spec => ({ kind: 'tagged', members }));
    return {
        object,
        union: fc.oneof({ weight: 1, arbitrary: anyUnion }, { weight: 2, arbitrary: wideningUnion }),
        tagged,
        tuple: fc
            .array(objectOrChild, { minLength: 1, maxLength: 3 })
            .map((elements): Spec => ({ kind: 'tuple', elements })),
        container: fc.oneof(
            fc.record({
                kind: fc.constant('array' as const),
                element: objectOrChild,
                check: fc.constantFrom<SizeCheck>('none', 'none', 'min', 'max', 'length'),
            }),
            fc.record({
                kind: fc.constant('set' as const),
                element: objectOrChild,
                check: fc.constantFrom<SizeCheck>('none', 'none', 'min', 'max', 'length'),
            }),
            fc.record({ kind: fc.constant('record' as const), element: objectOrChild, check: fc.constant('none') }),
        ),
        map: fc.record({
            kind: fc.constant('map' as const),
            key: child,
            value: objectOrChild,
            check: fc.constantFrom<SizeCheck>('none', 'none', 'min', 'max', 'length'),
        }),
        tree: fc.record({ kind: fc.constant('tree' as const), mode, value: child }),
        wrapper: fc
            .tuple(
                fc.constantFrom('optional' as const, 'nullable' as const, 'refine' as const, 'lazy' as const),
                objectOrChild,
            )
            .map(([kind, inner]): Spec => ({ kind, inner })),
        chain: fc.record({
            kind: fc.constant('chain' as const),
            length: fc.integer({ min: 1, max: 4 }),
            inner: objectOrChild,
        }),
    };
}

function specAt(depth: number): fc.Arbitrary<Spec> {
    if (depth === 0) {
        return leafish;
    }
    const nested = compounds(specAt(depth - 1));
    return fc.oneof(
        { weight: 4, arbitrary: leafish },
        { weight: 2, arbitrary: nested.wrapper },
        { weight: 2, arbitrary: nested.container },
        { weight: 1, arbitrary: nested.map },
        { weight: 1, arbitrary: nested.tuple },
        { weight: 2, arbitrary: nested.union },
        { weight: 1, arbitrary: nested.tagged },
        { weight: 3, arbitrary: nested.object },
        { weight: 1, arbitrary: nested.tree },
        { weight: 1, arbitrary: nested.chain },
    );
}

const roots = compounds(specAt(1));
const rootSpec: fc.Arbitrary<Spec> = fc.oneof(
    { weight: 2, arbitrary: roots.object },
    { weight: 3, arbitrary: roots.union },
    { weight: 1, arbitrary: roots.tagged },
    { weight: 2, arbitrary: roots.container },
    { weight: 1, arbitrary: roots.tuple },
    { weight: 1, arbitrary: roots.map },
    { weight: 1, arbitrary: roots.tree },
    { weight: 1, arbitrary: roots.chain },
    { weight: 1, arbitrary: specAt(2) },
);

function containsChain(spec: Spec): boolean {
    switch (spec.kind) {
        case 'chain':
            return true;
        case 'optional':
        case 'nullable':
        case 'refine':
        case 'lazy':
            return containsChain(spec.inner);
        case 'array':
        case 'set':
        case 'record':
            return containsChain(spec.element);
        case 'map':
            return containsChain(spec.key) || containsChain(spec.value);
        case 'tuple':
            return spec.elements.some(containsChain);
        case 'union':
            return spec.members.some(containsChain);
        case 'tagged':
            return spec.members.some((member) => member.fields.some(([, field]) => containsChain(field)));
        case 'object':
            return spec.fields.some(([, field]) => containsChain(field));
        case 'tree':
            return containsChain(spec.value);
        default:
            return false;
    }
}

type Case = { readonly spec: Spec; readonly inputs: readonly unknown[]; readonly maxDepth: number | undefined };

// A lazy chain gets a `maxDepth` it both fits and overruns.
const cases: fc.Arbitrary<Case> = rootSpec.chain((spec) =>
    fc.record({
        spec: fc.constant(spec),
        inputs: fc.array(valueArbitrary(spec), { minLength: 1, maxLength: 6 }),
        maxDepth: containsChain(spec)
            ? fc.integer({ min: 1, max: 3 })
            : fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
    }),
);

type Outcome = { readonly threw: true } | { readonly threw: false; readonly ok: boolean };

function outcome(run: () => boolean): Outcome {
    try {
        return { threw: false, ok: run() };
    } catch {
        return { threw: true };
    }
}

// A union whose members share a literal key with a repeated value is a construction error, not a schema.
function buildSchema(spec: Spec): AnySchema | undefined {
    try {
        return schemaOf(spec);
    } catch {
        return undefined;
    }
}

// The union's per-member form caches the strip tree's shape helper and then gives up, so the form that follows reaches
// it through the cache, and only the cached flag knows that its key count is inexact. The extra key fails that count
// while the validator strips it.
const cachedInexactHelperCase: Case = {
    spec: {
        kind: 'union',
        members: [
            {
                kind: 'object',
                mode: 'passthrough',
                fields: [['a', { kind: 'tree', mode: 'strip', value: { kind: 'leaf', leaf: 'number' } }]],
            },
            { kind: 'object', mode: 'passthrough', fields: [['b', { kind: 'leaf', leaf: 'number' }]] },
        ],
    },
    inputs: [{ a: { value: 1, children: [], c: 1 } }, { a: { value: 1, children: [] } }, { a: { value: 'a' } }],
    maxDepth: undefined,
};

function withField(prototypeHolds: boolean, key: string, value: unknown, fields: Record<string, unknown>): object {
    const prototype = {};
    const target: Record<string, unknown> = prototypeHolds ? Object.create(prototype) : {};
    defineValue(prototypeHolds ? prototype : target, key, value, prototypeHolds);
    return Object.assign(target, fields);
}

// An object with a default field takes the default-object form. A NaN literal field fails its shape check on input
// the validator accepts.
function defaultNanCase(mode: Mode): Case {
    return {
        spec: {
            kind: 'object',
            mode,
            fields: [
                ['a', { kind: 'default' }],
                ['b', { kind: 'literal', value: Number.NaN }],
            ],
        },
        inputs: [{ b: Number.NaN }, { a: 1, b: Number.NaN, c: 1 }, { a: 'a', b: Number.NaN }],
        maxDepth: undefined,
    };
}

// The same form reads a default field with a plain property read, which also sees inherited and hidden values.
function defaultReadCase(mode: Mode): Case {
    return {
        spec: {
            kind: 'object',
            mode,
            fields: [
                ['a', { kind: 'default' }],
                ['b', { kind: 'leaf', leaf: 'number' }],
            ],
        },
        inputs: [
            withField(true, 'a', 'a', { b: 1 }),
            withField(false, 'a', 'a', { b: 1 }),
            withField(true, 'a', 1, { b: 1 }),
            withField(false, 'a', 1, { b: 1 }),
            { a: undefined, b: 1, c: 1 },
            { a: 'a', b: 1 },
        ],
        maxDepth: undefined,
    };
}

// A strict object's optional or default key holding undefined is one of its fields, not an unknown key.
function undefinedFieldCase(field: Spec): Case {
    return {
        spec: {
            kind: 'object',
            mode: 'strict',
            fields: [
                ['a', field],
                ['b', { kind: 'leaf', leaf: 'number' }],
            ],
        },
        inputs: [{ a: undefined, b: 1 }, { b: 1 }, { a: undefined, b: 1, c: 1 }],
        maxDepth: undefined,
    };
}

const nanUnionCase: Case = {
    spec: {
        kind: 'union',
        members: [
            { kind: 'literal', value: Number.NaN },
            { kind: 'literal', value: 'a' },
        ],
    },
    inputs: [Number.NaN, 'a', 'b'],
    maxDepth: undefined,
};

const laterStrictMemberCase: Case = {
    spec: {
        kind: 'union',
        members: [
            { kind: 'object', mode: 'strict', fields: [['a', { kind: 'leaf', leaf: 'number' }]] },
            {
                kind: 'object',
                mode: 'strict',
                fields: [
                    ['a', { kind: 'leaf', leaf: 'number' }],
                    ['b', { kind: 'leaf', leaf: 'number' }],
                ],
            },
        ],
    },
    inputs: [
        { a: 1, b: 2 },
        { a: 1, c: 2 },
    ],
    maxDepth: undefined,
};

describe('compiled is', () => {
    it('equals compiled safeParse().ok for generated schemas and edge inputs', () => {
        fc.assert(
            fc.property(cases, ({ spec, inputs, maxDepth }) => {
                const schema = buildSchema(spec);
                fc.pre(schema !== undefined);
                const compiled = compileStandardSync(schema);
                if (compiled === null) {
                    throw new Error('schema did not AOT-compile');
                }
                const options = maxDepth === undefined ? undefined : { maxDepth };
                for (const input of inputs) {
                    const isOutcome = outcome(() => compiled.is(input, options));
                    const safeParseOutcome = outcome(() => compiled.safeParse(input, options).ok);
                    expect(isOutcome).toEqual(safeParseOutcome);
                }
            }),
            {
                numRuns: 2000,
                examples: [
                    [cachedInexactHelperCase],
                    [defaultNanCase('strict')],
                    [defaultNanCase('strip')],
                    [defaultNanCase('passthrough')],
                    [defaultReadCase('strict')],
                    [defaultReadCase('strip')],
                    [defaultReadCase('passthrough')],
                    [undefinedFieldCase({ kind: 'optional', inner: { kind: 'leaf', leaf: 'number' } })],
                    [undefinedFieldCase({ kind: 'default' })],
                    [nanUnionCase],
                    [laterStrictMemberCase],
                ],
            },
        );
    });

    it('equals compiled safeParse().ok while Object.prototype has an enumerable key', () => {
        const tree: AnySchema = p.lazy(() => p.object({ value: p.number(), children: p.array(tree) }));
        const schemas: Record<string, AnySchema> = {
            strict: p.object({ a: p.number(), b: p.string() }),
            strictOptional: p.object({ a: p.number(), c: p.string().optional() }),
            stripRebuilt: p.object({ a: p.number(), n: p.object({ b: p.number() }).strip() }).strip(),
            passthrough: p.object({ a: p.number() }).passthrough(),
            widening: p.union(p.object({ a: p.number() }), p.object({ a: p.number(), b: p.string() })),
            tagged: p.union(
                p.object({ kind: p.literal('x'), a: p.number() }),
                p.object({ kind: p.literal('y'), b: p.string() }),
            ),
            arrayStrict: p.array(p.object({ a: p.number(), b: p.string() })),
            arrayStrip: p.array(p.object({ a: p.number() }).strip()),
            record: p.record(p.number()),
            tree,
        };
        const inputs: readonly unknown[] = [
            { a: 1, b: 'x' },
            { a: 1 },
            { b: 'x' },
            {},
            { a: 1, b: 'x', c: 'y' },
            { a: 1, n: { b: 1 } },
            { a: 1, n: { b: 1, x: 2 } },
            { kind: 'x', a: 1 },
            { kind: 'y', b: 'z' },
            { kind: 'x' },
            [{ a: 1, b: 'x' }],
            [{ a: 1, x: 1 }],
            { x: 1, y: 2 },
            { value: 1, children: [] },
            { value: 1, children: [{ value: 2, children: [] }] },
            null,
            1,
        ];
        const compiled = Object.entries(schemas).map(([name, schema]) => {
            const surface = compileStandardSync(schema);
            if (surface === null) {
                throw new Error(`${name} did not AOT-compile`);
            }
            return [name, surface] as const;
        });
        // `a`, `kind` and `value` name fields of these schemas; `polluted` names none.
        const pollutions: readonly (readonly [string, unknown])[] = [
            ['a', 1],
            ['kind', 'x'],
            ['value', 1],
            ['polluted', 1],
        ];
        const disagreements: string[] = [];
        // Synchronous from here to `finally`, so no other test runs while Object.prototype carries the key.
        try {
            for (const [key, value] of pollutions) {
                Object.defineProperty(Object.prototype, key, {
                    value,
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
                for (const [name, surface] of compiled) {
                    inputs.forEach((input, index) => {
                        const isOutcome = outcome(() => surface.is(input));
                        const safeParseOutcome = outcome(() => surface.safeParse(input).ok);
                        const agrees = isOutcome.threw
                            ? safeParseOutcome.threw
                            : !safeParseOutcome.threw && isOutcome.ok === safeParseOutcome.ok;
                        if (!agrees) {
                            disagreements.push(`${name}, input ${index}, Object.prototype.${key}`);
                        }
                    });
                }
                Reflect.deleteProperty(Object.prototype, key);
            }
        } finally {
            for (const [key] of pollutions) {
                Reflect.deleteProperty(Object.prototype, key);
            }
        }
        expect(Object.keys(Object.prototype)).toEqual([]);
        expect(disagreements).toEqual([]);
    });
});
