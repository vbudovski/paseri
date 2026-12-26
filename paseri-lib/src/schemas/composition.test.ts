import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import fc from 'fast-check';
import { expectOutcome, propertyOptions } from '../../testing/assertions.ts';
import {
    type BuiltCase,
    buildSchema,
    childrenOf,
    faultCase,
    type KindName,
    kindNames,
    ruleCase,
    type Spec,
    siblingFaultCase,
    validCase,
} from '../../testing/index.ts';
import type { Mode } from '../../testing/object-input.ts';
import type { TemporalClass } from '../../testing/value-classes.ts';

function objectOf(mode: Mode, fields: readonly (readonly [string, Spec])[]): Spec {
    return { kind: 'object', mode, fields };
}

const optionalNumber: Spec = { kind: 'optional', inner: { kind: 'number', check: 'none' } };

const filledByZero: Spec = { kind: 'default' };

const refinedTree: Spec = { kind: 'tree', mode: 'strict', value: { kind: 'null' }, refined: true };
const leaf = { value: null, children: [] };

// An object schema accepts a value whose own `constructor` is `Object`, so the first member matches each of these.
const plainBuiltIns: [Spec, object][] = [
    [
        {
            kind: 'map',
            key: { kind: 'string', check: 'none' },
            value: { kind: 'number', check: 'none' },
            check: 'none',
        },
        new Map([['b', 1]]),
    ],
    [{ kind: 'set', element: { kind: 'string', check: 'none' }, check: 'none' }, new Set(['b'])],
    [{ kind: 'date' }, new Date(0)],
    ...(
        [
            ['duration', Temporal.Duration.from('P1D')],
            ['instant', Temporal.Instant.from('2020-01-01T00:00:00Z')],
            ['plainDate', Temporal.PlainDate.from('2020-01-01')],
            ['plainDateTime', Temporal.PlainDateTime.from('2020-01-01T00:00:00')],
            ['plainMonthDay', Temporal.PlainMonthDay.from('01-01')],
            ['plainTime', Temporal.PlainTime.from('00:00:00')],
            ['plainYearMonth', Temporal.PlainYearMonth.from('2020-01')],
            ['zonedDateTime', Temporal.ZonedDateTime.from('2020-01-01T00:00:00+00:00[UTC]')],
        ] as const
    ).map(([type, value]): [Spec, object] => [{ kind: 'temporal', type }, value]),
];

const refinedItems: [Spec, object, object][] = [
    [{ kind: 'refine', inner: objectOf('strip', [['a', optionalNumber]]), countsKeys: true }, { a: 1, x: 1 }, { a: 1 }],
    [
        {
            kind: 'tagged',
            members: [
                { tag: 'A', mode: 'strip', fields: [], refined: true },
                { tag: 'B', mode: 'strict', fields: [] },
            ],
        },
        { kind: 'A', x: 1 },
        { kind: 'A' },
    ],
];

const validExamples: BuiltCase[] = [
    {
        spec: objectOf('strip', [['a', optionalNumber]]),
        input: JSON.parse('{ "a": 1, "__proto__": 2 }'),
        expected: { ok: true, value: { a: 1 } },
    },
    { spec: objectOf('strict', [['a', optionalNumber]]), input: {}, expected: { ok: true, value: {} } },
    {
        spec: objectOf('strict', [['a', optionalNumber]]),
        input: { a: undefined },
        expected: { ok: true, value: { a: undefined } },
    },
    {
        spec: { kind: 'array', element: { kind: 'number', check: 'none' }, check: 'none' },
        input: [-0],
        expected: { ok: true, value: [-0] },
    },
    // An unknown key replaces an absent optional field, so the number of keys still matches the shape.
    {
        spec: objectOf('strip', [
            ['a', { kind: 'number', check: 'none' }],
            ['b', optionalNumber],
        ]),
        input: { a: 1, x: 1 },
        expected: { ok: true, value: { a: 1 } },
    },
    // An own `__proto__` key is an unknown key. The child beside it is unchanged or stripped.
    {
        spec: objectOf('strip', [['a', { kind: 'number', check: 'none' }]]),
        input: { a: 1, ['__proto__']: { x: 1 } },
        expected: { ok: true, value: { a: 1 } },
    },
    {
        spec: objectOf('strip', [['a', objectOf('strip', [['b', optionalNumber]])]]),
        input: { a: { b: 1, x: 1 }, ['__proto__']: { x: 1 } },
        expected: { ok: true, value: { a: { b: 1 } } },
    },
    // A missing field that has its default inside another wrapper.
    {
        spec: objectOf('strict', [['a', { kind: 'nullable', inner: filledByZero }]]),
        input: {},
        expected: { ok: true, value: { a: 0 } },
    },
    // An optional field inside another wrapper can still be absent.
    ...(['nullable', 'refine'] as const).map(
        (kind): BuiltCase => ({
            spec: objectOf('strict', [['a', { kind, inner: optionalNumber }]]),
            input: {},
            expected: { ok: true, value: {} },
        }),
    ),
    // An unknown key beside a filled default, in a set.
    {
        spec: { kind: 'set', element: objectOf('strip', [['a', filledByZero]]), check: 'none' },
        input: new Set([{ x: 1 }]),
        expected: { ok: true, value: new Set([{ a: 0 }]) },
    },
    // The refine gets the item without its unknown key.
    ...refinedItems.flatMap(([item, input, value]): BuiltCase[] => [
        {
            spec: { kind: 'set', element: item, check: 'none' },
            input: new Set([input]),
            expected: { ok: true, value: new Set([value]) },
        },
        {
            spec: { kind: 'map', key: item, value: item, check: 'none' },
            input: new Map([[input, input]]),
            expected: { ok: true, value: new Map([[value, value]]) },
        },
    ]),
    // The first member matches after it removes the unknown key. The second member matches without a change.
    {
        spec: {
            kind: 'union',
            members: [objectOf('strip', [['a', optionalNumber]]), objectOf('strict', [['b', optionalNumber]])],
        },
        input: { b: 1 },
        expected: { ok: true, value: {} },
    },
    {
        spec: {
            kind: 'union',
            members: [objectOf('strip', [['a', { kind: 'literal', value: Number.NaN }]]), { kind: 'unknown' }],
        },
        input: { a: Number.NaN, x: 1 },
        expected: { ok: true, value: { a: Number.NaN } },
    },
    // The compiled `parse` has its own code for a tuple with strip objects.
    {
        spec: { kind: 'tuple', elements: [objectOf('strip', [['a', objectOf('strip', [['b', optionalNumber]])]])] },
        input: [{ a: { b: 1, x: 1 } }],
        expected: { ok: true, value: [{ a: { b: 1 } }] },
    },
    {
        spec: refinedTree,
        input: { value: null, children: [leaf] },
        expected: { ok: true, value: { value: null, children: [leaf] } },
    },
    // The first member never matches, but it has the fields of the second member.
    {
        spec: objectOf('strict', [
            [
                'a',
                {
                    kind: 'union',
                    members: [
                        objectOf('strip', [['b', { kind: 'never' }]]),
                        objectOf('strict', [['b', optionalNumber]]),
                    ],
                },
            ],
        ]),
        input: { a: { b: 1 } },
        expected: { ok: true, value: { a: { b: 1 } } },
    },
    ...plainBuiltIns.map(([member, value]): BuiltCase => {
        Object.defineProperty(value, 'constructor', { value: Object });
        return {
            spec: objectOf('strip', [
                ['a', { kind: 'union', members: [objectOf('strip', [['a', optionalNumber]]), member] }],
            ]),
            input: { a: Object.assign(value, { x: 1 }) },
            expected: { ok: true, value: { a: {} } },
        };
    }),
    // The first member accepts everything, but its own first member changes the value.
    ...(['optional', 'nullable'] as const).flatMap((kind) =>
        (
            [
                [objectOf('strict', [['a', filledByZero]]), {}, { a: 0 }],
                [objectOf('strip', [['a', optionalNumber]]), { a: 1, x: 1 }, { a: 1 }],
                [{ kind: 'chain' }, 1, '1'],
            ] as const
        ).map(([changing, input, value]): BuiltCase => {
            const first: Spec = { kind, inner: { kind: 'union', members: [changing, { kind: 'unknown' }] } };
            return {
                spec: { kind: 'union', members: [first, { kind: 'string', check: 'none' }] },
                input,
                expected: { ok: true, value },
            };
        }),
    ),
    // Both members match after they remove unknown keys. The second member has fewer fields.
    ...(['nullable', 'lazy'] as const).map((kind): BuiltCase => {
        const wide = objectOf('strip', [
            ['b', optionalNumber],
            ['c', optionalNumber],
        ]);
        const narrow = objectOf('strip', [['b', optionalNumber]]);
        return {
            spec: objectOf('strip', [['a', { kind: 'union', members: [{ kind, inner: wide }, narrow] }]]),
            input: { a: { b: 1, c: 2, x: 1 } },
            expected: { ok: true, value: { a: { b: 1, c: 2 } } },
        };
    }),
];

it('returns the expected value for generated valid input', () => {
    fc.assert(
        fc.property(validCase, ({ spec, input, expected }) => {
            const schema = buildSchema(spec);
            fc.pre(schema !== undefined);
            expectOutcome(schema, input, expected);
        }),
        { ...propertyOptions(1000), examples: validExamples.map((example): [BuiltCase] => [example]) },
    );
});

const dateUnits = ['years', 'months', 'days'];
const timeUnits = ['hours', 'minutes', 'seconds', 'milliseconds', 'microseconds', 'nanoseconds'];

type Movable = { add(duration: Temporal.DurationLike): unknown; subtract(duration: Temporal.DurationLike): unknown };

/** Paseri compares most of these types field by field. Each row differs from the bound in one unit. */
function oneUnitAway(
    type: TemporalClass,
    bound: Movable,
    units: readonly string[],
): [string, Spec, unknown, unknown][] {
    return units.flatMap((unit): [string, Spec, unknown, unknown][] => [
        ['too_dated', { kind: 'temporal', type, low: String(bound) }, bound, bound.subtract({ [unit]: 1 })],
        ['too_recent', { kind: 'temporal', type, high: String(bound) }, bound, bound.add({ [unit]: 1 })],
    ]);
}

// A run of random cases can miss a rule. Here, each rule has a value that breaks it.
const brokenRules: [string, Spec, unknown, unknown][] = [
    ['invalid_date', { kind: 'date' }, new Date(0), new Date(Number.NaN)],
    ['too_dated', { kind: 'date', low: '1970-01-01T00:00:00.001Z' }, new Date(1), new Date(0)],
    ['too_recent', { kind: 'date', high: '1970-01-01T00:00:00.001Z' }, new Date(1), new Date(2)],
    // The clock time is later than the bound, but the instant is earlier.
    [
        'too_dated',
        { kind: 'temporal', type: 'zonedDateTime', low: '2020-01-01T00:00:00+00:00[UTC]' },
        Temporal.ZonedDateTime.from('2020-01-01T01:00:00+00:00[UTC]'),
        Temporal.ZonedDateTime.from('2020-01-01T09:00:00+10:00[+10:00]'),
    ],
    ...oneUnitAway('plainDate', Temporal.PlainDate.from('2020-06-15'), dateUnits),
    ...oneUnitAway('plainTime', Temporal.PlainTime.from('12:30:30.500500500'), timeUnits),
    ...oneUnitAway('plainDateTime', Temporal.PlainDateTime.from('2020-06-15T12:30:30.500500500'), [
        ...dateUnits,
        ...timeUnits,
    ]),
    ...oneUnitAway('plainYearMonth', Temporal.PlainYearMonth.from('2020-06'), ['years', 'months']),
    ...oneUnitAway('instant', Temporal.Instant.from('2020-06-15T12:30:30.500500500Z'), ['nanoseconds']),
    ...oneUnitAway('zonedDateTime', Temporal.ZonedDateTime.from('2020-06-15T12:30:30.500500500[UTC]'), ['nanoseconds']),
    // Paseri has other code for a calendar that is not ISO 8601.
    ...oneUnitAway('plainDate', Temporal.PlainDate.from('2020-06-15[u-ca=hebrew]'), ['days']),
    ...oneUnitAway('plainDateTime', Temporal.PlainDateTime.from('2020-06-15T12:30[u-ca=hebrew]'), ['nanoseconds']),
    ...oneUnitAway('plainYearMonth', Temporal.PlainYearMonth.from('2020-06-01[u-ca=gregory]'), ['months']),
    ['not_converted', { kind: 'chain' }, 1, 3],
    ['too_small', { kind: 'number', check: 'gt', bound: 0 }, 1, 0],
    ['too_large', { kind: 'number', check: 'lt', bound: 3 }, 2, 3],
    ['too_small', { kind: 'number', check: 'gte', bound: -5 }, -5, -6],
    ['too_large', { kind: 'number', check: 'lt', bound: -5 }, -6, -5],
    ['invalid_integer', { kind: 'number', check: 'gte0Int' }, 1, 1.5],
    ['invalid_finite', { kind: 'number', check: 'finite' }, 1, Number.POSITIVE_INFINITY],
    ['invalid_safe_integer', { kind: 'number', check: 'safe' }, 1, 2 ** 53],
    ['does_not_match_regex', { kind: 'string', check: 'pattern' }, 'ab', 'abc'],
    ['invalid_url', { kind: 'string', check: 'url' }, 'https://example.com', 'example'],
    ['does_not_include', { kind: 'string', check: 'includes', needle: 'a' }, 'bab', 'bbb'],
    ['does_not_start_with', { kind: 'string', check: 'startsWith', needle: 'a' }, 'ab', 'ba'],
    ['does_not_end_with', { kind: 'string', check: 'endsWith', needle: 'b' }, 'ab', 'ba'],
    ['invalid_email', { kind: 'string', check: 'email' }, 'a@example.com', 'a'],
    ['invalid_emoji', { kind: 'string', check: 'emoji' }, '🎉', 'a'],
    ['invalid_uuid', { kind: 'string', check: 'uuid' }, '123e4567-e89b-42d3-a456-426614174000', '123e4567'],
    ['invalid_nanoid', { kind: 'string', check: 'nanoid' }, 'V1StGXR8_Z5jdHi6B-myT', 'V1StGXR8'],
    ['invalid_date_string', { kind: 'string', check: 'date' }, '2020-02-29', '2021-02-29'],
    ['invalid_time_string', { kind: 'string', check: 'time' }, '01:02:03', '01:02:03+02:30'],
    ['invalid_date_time_string', { kind: 'string', check: 'datetime' }, '2020-01-02T01:02:03Z', '2020-01-02'],
    ['invalid_ip_address', { kind: 'string', check: 'ip' }, '::1', '256.0.0.1'],
    ['invalid_ip_address_range', { kind: 'string', check: 'cidr' }, '::1/128', '127.0.0.1'],
];

const faultExamples: BuiltCase[] = [
    ...brokenRules.map(
        ([message, element, valid, invalid]): BuiltCase => ({
            spec: objectOf('strip', [['a', { kind: 'array', element, check: 'none' }]]),
            input: { a: [valid, invalid] },
            expected: { ok: false, messages: [{ path: ['a', 1], message }] },
        }),
    ),
    {
        spec: { kind: 'set', element: filledByZero, check: 'none' },
        input: new Set([undefined, 0]),
        expected: { ok: false, messages: [{ path: [], message: 'duplicate_key' }] },
    },
    {
        spec: { kind: 'map', key: filledByZero, value: { kind: 'boolean' }, check: 'none' },
        input: new Map([
            [undefined, true],
            [0, true],
        ]),
        expected: { ok: false, messages: [{ path: [], message: 'duplicate_key' }] },
    },
    // The other two elements become duplicates. This matters only if every element is valid.
    {
        spec: { kind: 'set', element: filledByZero, check: 'none' },
        input: new Set(['a', undefined, 0]),
        expected: { ok: false, messages: [{ path: [0], message: 'invalid_type' }] },
    },
    {
        spec: { kind: 'map', key: filledByZero, value: { kind: 'boolean' }, check: 'none' },
        input: new Map<unknown, unknown>([
            [undefined, true],
            [0, true],
            [1, 'a'],
        ]),
        expected: { ok: false, messages: [{ path: [2, 1], message: 'invalid_type' }] },
    },
    {
        spec: { kind: 'array', element: { kind: 'refine', inner: filledByZero }, check: 'none' },
        input: [undefined, 3],
        expected: { ok: false, messages: [{ path: [1], message: 'vetoed' }] },
    },
    {
        spec: objectOf('strict', [
            ['a', { kind: 'number', check: 'none' }],
            ['b', optionalNumber],
        ]),
        input: { a: 1, x: 1 },
        expected: { ok: false, messages: [{ path: ['x'], message: 'unrecognized_key' }] },
    },
    // An unknown key in a nested strict object, beside a filled default.
    {
        spec: objectOf('strip', [
            ['a', filledByZero],
            ['b', objectOf('strict', [['c', optionalNumber]])],
        ]),
        input: { b: { c: 1, x: 1 } },
        expected: { ok: false, messages: [{ path: ['b', 'x'], message: 'unrecognized_key' }] },
    },
    {
        spec: { kind: 'tuple', elements: [objectOf('strip', [['a', objectOf('strict', [['b', optionalNumber]])]])] },
        input: [{ a: { b: 1, x: 1 } }],
        expected: { ok: false, messages: [{ path: [0, 'a', 'x'], message: 'unrecognized_key' }] },
    },
    {
        spec: refinedTree,
        input: { value: null, children: [{ value: null, children: [leaf, leaf, leaf] }] },
        expected: { ok: false, messages: [{ path: ['children', 0], message: 'vetoed' }] },
    },
    // An optional member that accepts everything does not make the field optional.
    ...(['strict', 'strip'] as const).map(
        (mode): BuiltCase => ({
            spec: objectOf(mode, [
                ['a', { kind: 'union', members: [{ kind: 'optional', inner: { kind: 'unknown' } }, { kind: 'null' }] }],
            ]),
            input: {},
            expected: { ok: false, messages: [{ path: ['a'], message: 'missing_value' }] },
        }),
    ),
    // A nested union of literals or tagged objects reports its own issue, not one issue for each member.
    {
        spec: {
            kind: 'union',
            members: [
                {
                    kind: 'union',
                    members: [
                        { kind: 'literal', value: 'A' },
                        { kind: 'literal', value: 'B' },
                    ],
                },
                { kind: 'number', check: 'none' },
            ],
        },
        input: 'C',
        expected: {
            ok: false,
            messages: [
                { path: [], message: 'invalid_enum_value' },
                { path: [], message: 'invalid_type' },
            ],
        },
    },
    {
        spec: {
            kind: 'union',
            members: [
                {
                    kind: 'tagged',
                    members: [
                        { tag: 'A', mode: 'strip', fields: [] },
                        { tag: 'B', mode: 'strip', fields: [] },
                    ],
                },
                { kind: 'number', check: 'none' },
            ],
        },
        input: { kind: 'C' },
        expected: {
            ok: false,
            messages: [
                { path: [], message: 'invalid_discriminator_value' },
                { path: [], message: 'invalid_type' },
            ],
        },
    },
];

it('reports the expected issue for one fault at any depth', () => {
    fc.assert(
        fc.property(faultCase, ({ spec, input, expected }) => {
            const schema = buildSchema(spec);
            fc.pre(schema !== undefined);
            expectOutcome(schema, input, expected);
        }),
        { ...propertyOptions(1000), examples: faultExamples.map((example): [BuiltCase] => [example]) },
    );
});

it('applies any bound or search text to a field', () => {
    fc.assert(
        fc.property(ruleCase, ({ spec, input, expected }) => {
            const schema = buildSchema(spec);
            fc.pre(schema !== undefined);
            expectOutcome(schema, input, expected);
        }),
        propertyOptions(1000),
    );
});

it('reports every fault in sibling values', () => {
    fc.assert(
        fc.property(siblingFaultCase, ({ spec, input, expected }) => {
            const schema = buildSchema(spec);
            fc.pre(schema !== undefined);
            expectOutcome(schema, input, expected);
        }),
        propertyOptions(300),
    );
});

it('gives the same outcome under a refine that always passes', () => {
    const builtCase = fc.oneof(validCase, faultCase, siblingFaultCase);
    fc.assert(
        fc.property(builtCase, ({ spec, input, expected }) => {
            const schema = buildSchema(spec);
            fc.pre(schema !== undefined);
            expectOutcome(
                schema.refine(() => true, { code: 'never_reported' }),
                input,
                expected,
            );
        }),
        {
            ...propertyOptions(1000),
            examples: [...validExamples, ...faultExamples].map((example): [BuiltCase] => [example]),
        },
    );
});

it('generates every kind in every container', () => {
    const containers: KindName[] = ['array', 'set', 'record', 'map', 'tuple', 'object', 'union'];
    const seen = new Set<string>();
    const visit = (spec: Spec): void => {
        for (const child of childrenOf(spec)) {
            seen.add(`${spec.kind} > ${child.kind}`);
            visit(child);
        }
    };
    for (const { spec } of fc.sample(validCase, { numRuns: 20_000, seed: 1 })) {
        visit(spec);
    }
    const missing = containers.flatMap((container) =>
        kindNames.map((kind) => `${container} > ${kind}`).filter((pair) => !seen.has(pair)),
    );
    expect(missing).toEqual([]);
});

it('accepts in a union that contains itself only what its other member accepts', () => {
    fc.assert(
        fc.property(ruleCase, ({ spec, input, expected }) => {
            const result = buildSchema({ kind: 'selfUnion', inner: spec })?.safeParse(input);

            expect(result?.ok).toBe(expected.ok);
        }),
        propertyOptions(100),
    );
});
