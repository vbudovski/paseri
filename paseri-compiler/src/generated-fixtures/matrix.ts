// Source of truth for the committed fixtures here. `bin/generate_fixtures.ts` emits one `<name>.gen.ts` per entry
// (plus the `index.gen.ts` barrel) from `toSource`; `../generated-fixtures.test.ts` asserts the output is current and
// that every emittable IR kind is covered. Type-validity is a function of IR *structure*, not values, so one schema
// per emitter surface is complete coverage.

import * as p from '@paseri/paseri';
import '@paseri/paseri/introspect';
import { toSource } from '../toSource.ts';

interface MatrixEntry {
    readonly name: string;
    readonly schema: p.Schema<unknown>;
}

type Node = { value: string; next?: Node | undefined };
const recursive: p.Schema<Node> = p.lazy(() => p.object({ value: p.string(), next: recursive.optional() }));
const refinedRecursive: p.Schema<Node> = p.lazy(() =>
    p
        .object({ value: p.string(), next: refinedRecursive.optional() })
        .refine(({ value }) => value !== '', { code: 'blank' }),
);
// Recursive schemas whose container field holds the recursion, so a shape helper reads that field.
type TreeNode = { value: number; children: TreeNode[] };
const treeArray: p.Schema<TreeNode> = p.lazy(() => p.object({ value: p.number(), children: p.array(treeArray) }));
const treeSet: p.Schema<unknown> = p.lazy(() =>
    p.object({ label: p.string().optional().default('x'), children: p.set(treeSet) }),
);
const treeTagged: p.Schema<unknown> = p.lazy(() =>
    p.union(
        p.object({ kind: p.literal('leaf'), at: p.object({ line: p.number() }).strip() }).strip(),
        p.object({ kind: p.literal('branch'), left: treeTagged, rest: p.set(treeTagged) }).strip(),
    ),
);
const treeMapKey: p.Schema<unknown> = p.lazy(() => p.object({ children: p.map(treeMapKey, p.number()) }));
const treeTuple: p.Schema<unknown> = p.lazy(() => p.object({ children: p.tuple(treeTuple, p.string()).optional() }));
// A record whose values recurse, alone and inside a JSON-value union.
type RecordTree = number | { [key: string]: RecordTree };
const recordTree: p.Schema<RecordTree> = p.lazy(() => p.union(p.number(), p.record(recordTree)));
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
const jsonValue: p.Schema<JsonValue> = p.lazy(() =>
    p.union(p.string(), p.number(), p.boolean(), p.null(), p.array(jsonValue), p.record(jsonValue)),
);
const temporalBound = Temporal.PlainDate.from('2020-01-01');

// A typed callback passed by name that uses a constant, so the generated module must type-check without its types.
interface Person {
    readonly age: number;
}
const ADULT_AGE = 18;
const isAdult = (person: Person): boolean => person.age >= ADULT_AGE;

// An overloaded helper, so the generated module must carry the overloads and the body.
function isAdultAge(age: number): boolean;
function isAdultAge(age: unknown): boolean {
    return typeof age === 'number' && age >= ADULT_AGE;
}

// One entry per emitter surface. `next: recursive.optional()` exercises `ref`; the temporal kinds each have their own
// emitter so each appears explicitly. The drift guard in the test ties this list to the `emitters/` directory.
const MATRIX: readonly MatrixEntry[] = [
    { name: 'StringPlain', schema: p.string() },
    {
        name: 'StringConstrained',
        schema: p
            .string()
            .min(1)
            .max(10)
            .regex(/^[a-z]+$/),
    },
    { name: 'NumberConstrained', schema: p.number().gte(0).lte(100) },
    { name: 'Bigint', schema: p.bigint() },
    { name: 'Boolean', schema: p.boolean() },
    { name: 'Symbol', schema: p.symbol() },
    { name: 'Unknown', schema: p.unknown() },
    { name: 'Never', schema: p.never() },
    { name: 'Null', schema: p.null() },
    { name: 'Undefined', schema: p.undefined() },
    { name: 'Date', schema: p.date() },
    { name: 'LiteralString', schema: p.literal('x') },
    { name: 'LiteralNumber', schema: p.literal(5) },
    { name: 'LiteralBigint', schema: p.literal(5n) },
    {
        name: 'UnionNeverField',
        schema: p.object({
            field: p.union(p.object({ never: p.never(), child: p.object({ name: p.string() }) }), p.string()),
            pair: p.union(p.tuple(p.never(), p.object({ child: p.object({ name: p.string() }) })), p.string()),
        }),
    },
    {
        name: 'UnionNeverAfterField',
        schema: p.object({
            field: p.union(p.object({ child: p.object({ name: p.string() }), never: p.never() }), p.string()),
        }),
    },
    {
        name: 'ObjectNeverDefault',
        schema: p.object({ never: p.never(), label: p.string().optional().default('none') }).strip(),
    },
    {
        name: 'ObjectNeverChain',
        schema: p.object({
            never: p.never(),
            count: p.string().chain(p.number(), (value) => ({ ok: true, value: Number(value) })),
        }),
    },
    {
        name: 'TupleNeverChain',
        schema: p.tuple(
            p.never(),
            p.string().chain(p.number(), (value) => ({ ok: true, value: Number(value) })),
        ),
    },
    {
        name: 'UnionNeverChain',
        schema: p.union(
            p.object({
                never: p.never(),
                count: p.string().chain(p.number(), (value) => ({ ok: true, value: Number(value) })),
            }),
            p.number(),
        ),
    },
    {
        name: 'UnionRefineUnknown',
        schema: p.union(
            p.string().refine((value) => value.length > 0, { code: 'blank' }),
            p.unknown(),
        ),
    },
    { name: 'EnumString', schema: p.enum('a', 'b', 'c') },
    { name: 'EnumNumber', schema: p.enum(1, 2, 3) },
    { name: 'EnumInfinity', schema: p.enum(Number.NEGATIVE_INFINITY, 2, Number.POSITIVE_INFINITY) },
    { name: 'UnionLiteral', schema: p.union(p.literal('a'), p.literal('b'), p.literal('c')) },
    { name: 'UnionMixed', schema: p.union(p.string(), p.number()) },
    // A failed shape check is final here, so `is` returns false without the reject body.
    {
        name: 'UnionDiscriminatedExact',
        schema: p.union(
            p.object({ kind: p.literal('a'), id: p.number(), name: p.string() }),
            p.object({ kind: p.literal('b'), id: p.number(), tags: p.array(p.string()) }),
        ),
    },
    // The shape check matches NaN with `Number.isNaN`, so `is` needs no slow body.
    { name: 'UnionNanLiteral', schema: p.union(p.literal(Number.NaN as never), p.literal('a')) },
    {
        name: 'UnionStripContainers',
        schema: p.union(p.array(p.object({ id: p.number() }).strip()), p.array(p.string())),
    },
    {
        name: 'ObjectUnionStripContainers',
        schema: p.object({
            items: p.union(p.array(p.object({ id: p.number() }).strip()), p.array(p.string())),
        }),
    },
    {
        name: 'UnionDiscriminatedConstructor',
        schema: p.object({
            field: p.union(
                p.object({ constructor: p.literal('a') }).strip(),
                p.object({ constructor: p.literal('b') }).strip(),
            ),
        }),
    },
    {
        // A refined member must not disable discriminator dispatch; type-checks the refine-in-dispatch emit.
        name: 'UnionDiscriminatedRefine',
        schema: p.union(
            p.object({ kind: p.literal('a'), value: p.string() }).refine((data) => data.value.length > 0, {
                code: 'non_empty',
            }),
            p.object({ kind: p.literal('b'), value: p.number() }),
        ),
    },
    {
        // Members' issues are built from stored refine results in hoisted helpers, one threading depth for its lazy.
        name: 'UnionRefinedMembers',
        schema: p.union(
            p.object({
                name: p.string().refine((value) => value.length > 0, { code: 'blank' }),
                leaf: p.lazy(() => p.object({ inner: p.lazy(() => p.object({ n: p.number() })) })),
            }),
            p.object({ name: p.string().refine((value) => value.length > 0, { code: 'blank' }), n: p.number() }),
        ),
    },
    { name: 'ObjectSimple', schema: p.object({ foo: p.string() }) },
    { name: 'ObjectOptional', schema: p.object({ foo: p.string().optional() }) },
    { name: 'ObjectDefault', schema: p.object({ foo: p.string(), count: p.number().optional().default(0) }) },
    { name: 'ObjectStrict', schema: p.object({ foo: p.string() }).strict() },
    // A bounded date has no shape check. As a result, the object compiles to one unsplit validator.
    { name: 'ObjectStrictUnsplit', schema: p.object({ at: p.date().min(new Date(0)) }).strict() },
    { name: 'ObjectPassthrough', schema: p.object({ foo: p.string() }).passthrough() },
    { name: 'ObjectNested', schema: p.object({ inner: p.object({ baz: p.number() }) }) },
    {
        name: 'ObjectStripNested',
        schema: p.object({ inner: p.object({ baz: p.number() }).strip() }).strip(),
    },
    {
        name: 'ObjectStripArray',
        schema: p.object({ items: p.array(p.object({ id: p.number(), label: p.string() }).strip()) }).strip(),
    },
    {
        name: 'ObjectStripTuple',
        schema: p
            .object({
                pair: p.tuple(
                    p.object({ id: p.number(), label: p.string() }).strip(),
                    p.object({ code: p.string() }).strip(),
                ),
            })
            .strip(),
    },
    {
        name: 'RootStripTuple',
        schema: p.tuple(
            p.object({ id: p.number(), label: p.string() }).strip(),
            p.object({ code: p.string() }).strip(),
        ),
    },
    {
        name: 'ObjectStripRecord',
        schema: p
            .object({
                map: p.record(p.object({ id: p.number(), label: p.string() }).strip()),
                total: p.number(),
            })
            .strip(),
    },
    {
        name: 'ObjectStripArrayRecord',
        schema: p
            .object({ groups: p.array(p.record(p.object({ id: p.number(), label: p.string() }).strip())) })
            .strip(),
    },
    {
        name: 'ObjectStripNestedRecord',
        schema: p
            .object({
                meta: p
                    .object({ revision: p.number(), members: p.record(p.object({ id: p.number() }).strip()) })
                    .strip(),
            })
            .strip(),
    },
    {
        name: 'ObjectStripSet',
        schema: p
            .object({
                values: p.set(p.object({ id: p.number(), label: p.string() }).strip()),
                total: p.number(),
            })
            .strip(),
    },
    {
        name: 'ObjectStripMap',
        schema: p
            .object({
                table: p.map(p.string(), p.object({ id: p.number(), label: p.string() }).strip()),
                total: p.number(),
            })
            .strip(),
    },
    {
        name: 'ObjectStripUnion',
        schema: p
            .object({
                choice: p.union(
                    p.object({ id: p.number(), label: p.string() }).strip(),
                    p.object({ code: p.string(), active: p.boolean() }).strip(),
                ),
                total: p.number(),
            })
            .strip(),
    },
    {
        name: 'ObjectStripMixedUnion',
        schema: p
            .object({
                choice: p.union(
                    p.object({ id: p.number() }).strip(),
                    p.object({ code: p.string(), nested: p.object({ active: p.boolean() }) }),
                ),
            })
            .strip(),
    },
    {
        name: 'ObjectStripOptionalArray',
        schema: p
            .object({
                items: p.array(p.object({ id: p.number(), note: p.string().optional() }).strip()),
                total: p.number(),
            })
            .strip(),
    },
    {
        // Strict and strip objects an optional or nullable may leave absent: directly, deeper inside one, and as a
        // container element.
        name: 'ObjectAbsentNestedStrip',
        schema: p.object({
            direct: p.object({ c: p.number() }).strip().partial().optional(),
            deep: p.object({ inner: p.object({ c: p.number() }).strip().partial() }).nullable(),
            pair: p.tuple(p.object({ a: p.number(), b: p.number() }).partial().nullable(), p.unknown()),
        }),
    },
    {
        name: 'ObjectStripDefault',
        schema: p.object({ host: p.string(), port: p.number().optional().default(123) }).strip(),
    },
    {
        // Exercises the shape entry's inline-collection path: array/set/map/record element loops spliced inline
        // rather than calling a `_shape*` helper.
        name: 'ObjectCollectionFields',
        schema: p.object({
            tags: p.array(p.string()),
            perms: p.set(p.string()),
            flags: p.map(p.string(), p.boolean()),
            meta: p.record(p.string()),
        }),
    },
    {
        // Field names that shadow Object.prototype members take the `for..in` dispatch, in every sink.
        name: 'ObjectPrototypeFields',
        schema: p
            .object({
                constructor: p.string(),
                toString: p.string().optional(),
                valueOf: p.number().optional().default(0),
            })
            .strict(),
    },
    {
        // Fields named after Object.prototype members with checks that narrow their value, in strip, passthrough,
        // partial and discriminated positions.
        name: 'ObjectPrototypeFieldChecks',
        schema: p.object({
            stripped: p.array(
                p.tuple(
                    p
                        .object({ valueOf: p.literal(0), toString: p.string().max(3) })
                        .strip()
                        .partial(),
                ),
            ),
            passed: p
                .object({
                    valueOf: p.union(p.union(p.string().min(1), p.bigint()), p.enum('a', 'b')),
                    toString: p.union(p.undefined(), p.string().max(3).optional()),
                })
                .passthrough(),
            member: p.union(
                p
                    .object({ type: p.literal('A'), toString: p.date(), valueOf: p.boolean() })
                    .strip()
                    .partial(),
                p
                    .object({ type: p.literal('B'), toString: p.date().optional(), valueOf: p.boolean().optional() })
                    .strip(),
            ),
        }),
    },
    {
        // A refine above `.optional()` is checked only when its key is present: top-level, nested and slow-path forms.
        name: 'ObjectOptionalRefine',
        schema: p.object({
            note: p
                .string()
                .optional()
                .refine((value) => value !== undefined, { code: 'present' }),
            inner: p.object({
                note: p
                    .string()
                    .optional()
                    .refine((value) => value !== undefined, { code: 'present' }),
                count: p.number(),
            }),
        }),
    },
    {
        // Strip with a default keeps absent optional keys absent, through both branched and assigned optional fields.
        name: 'ObjectStripDefaultOptional',
        schema: p
            .object({
                id: p.number(),
                note: p.string().optional(),
                tag: p.string().optional().nullable(),
                rank: p
                    .number()
                    .optional()
                    .refine((value) => value !== 0, { code: 'zero' }),
                flag: p.boolean().optional(),
                count: p.number().optional().default(0),
            })
            .strip(),
    },
    { name: 'ArrayString', schema: p.array(p.string()) },
    { name: 'ArrayObject', schema: p.array(p.object({ id: p.number() })) },
    { name: 'Record', schema: p.record(p.number()) },
    { name: 'Map', schema: p.map(p.string(), p.number()) },
    { name: 'MapDefaultValue', schema: p.map(p.string(), p.number().optional().default(0)) },
    { name: 'Set', schema: p.set(p.string()) },
    { name: 'SetDefault', schema: p.set(p.string().optional().default('x')) },
    { name: 'Tuple', schema: p.tuple(p.string(), p.number(), p.literal(123n)) },
    { name: 'Optional', schema: p.string().optional() },
    { name: 'Nullable', schema: p.number().nullable() },
    { name: 'Default', schema: p.string().optional().default('x') },
    // The default's inner still admits `undefined` (a union with `p.undefined()`), so the output type must keep it —
    // exercises that the `default` type emit mirrors Infer instead of unconditionally excluding `undefined`.
    {
        name: 'DefaultUnionUndefined',
        schema: p.union(p.string(), p.undefined()).optional().default('x'),
    },
    // Object defaults (a Temporal instance and a plain array) are both wrapped in `deepFreeze(...)`; the
    // primitive path (emitted directly) is covered by `Default` above. The pair type-checks the object emit.
    { name: 'TemporalDefault', schema: p.plainDate().optional().default(temporalBound) },
    {
        name: 'DurationDefault',
        schema: p
            .duration()
            .optional()
            .default(Temporal.Duration.from({ milliseconds: 1000 })),
    },
    { name: 'MutableDefault', schema: p.array(p.string()).optional().default(['a']) },
    { name: 'Refine', schema: p.number().refine((value) => value > 0, { code: 'positive' }) },
    { name: 'RefineNamed', schema: p.object({ age: p.number() }).refine(isAdult, { code: 'minor' }) },
    { name: 'RefineOverloadedHelper', schema: p.number().refine((age) => isAdultAge(age), { code: 'minor' }) },
    { name: 'Chain', schema: p.string().chain(p.number(), (value) => ({ ok: true, value: Number(value) })) },
    {
        name: 'ChainToStrip',
        schema: p.object({
            item: p.string().chain(p.object({ id: p.string() }).strip(), (id) => ({ ok: true, value: { id } })),
        }),
    },
    {
        // Under a refine or chain whose inner schema changes its input, `is` takes the value from the inner validation:
        // after a check when no callback is inside, alone when one is.
        name: 'RefineChangingInner',
        schema: p.object({
            filled: p
                .object({ count: p.number().optional().default(0) })
                .refine((value) => value.count >= 0, { code: 'negative' }),
            nested: p
                .object({
                    count: p.number().refine((value) => value >= 0, { code: 'negative' }),
                    label: p.string().optional().default('x'),
                })
                .refine((value) => value.label.length > 0, { code: 'empty' }),
            parsed: p
                .string()
                .optional()
                .default('0')
                .chain(p.number(), (value) => ({ ok: true, value: Number(value) })),
        }),
    },
    {
        name: 'CollectionRefineChangingItem',
        schema: p.object({
            tags: p.set(
                p
                    .string()
                    .optional()
                    .default('x')
                    .refine((value) => value.length > 0, { code: 'empty' }),
            ),
            entries: p.map(
                p
                    .object({ id: p.number() })
                    .strip()
                    .refine((value) => value.id >= 0, { code: 'negative' }),
                p
                    .string()
                    .optional()
                    .default('x')
                    .refine((value) => value.length > 0, { code: 'empty' }),
            ),
        }),
    },
    // A refined object beside a defaulted field, under a strict and a strip outer: the default fills inline.
    {
        name: 'RefineObjectDefaultSibling',
        schema: p.object({
            refined: p
                .object({ id: p.number(), name: p.string() })
                .refine((value) => value.id >= 0, { code: 'negative' }),
            note: p.string().optional().default('x'),
        }),
    },
    {
        name: 'StripRefineObjectDefaultSibling',
        schema: p
            .object({
                refined: p
                    .object({ id: p.number(), name: p.string() })
                    .refine((value) => value.id >= 0, { code: 'negative' }),
                note: p.string().optional().default('x'),
            })
            .strip(),
    },
    { name: 'UnionUnknownFirst', schema: p.union(p.unknown(), p.object({ a: p.string() }).strip()) },
    {
        name: 'ObjectUnionUnknownMiddle',
        schema: p
            .object({
                value: p.union(p.array(p.object({ a: p.string() }).strip()), p.unknown().nullable(), p.string()),
            })
            .strict(),
    },
    {
        name: 'ObjectUnionUnknownLast',
        schema: p.object({ value: p.union(p.object({ a: p.string() }), p.unknown()) }),
    },
    {
        name: 'UnionOptionalUnion',
        schema: p
            .object({
                value: p.union(p.union(p.object({ a: p.string() }).strip(), p.number()).optional(), p.string()),
            })
            .strict(),
    },
    { name: 'LazyRecursive', schema: recursive },
    { name: 'LazyRefined', schema: refinedRecursive },
    // A nested field is read off its parent inside one shape condition, so its checks must type-check through that
    // read: container helpers, length and size bounds, tuple indexes and extras loops, in every position.
    { name: 'LazyTreeArray', schema: treeArray },
    { name: 'LazyTreeSet', schema: treeSet },
    { name: 'LazyTreeTagged', schema: treeTagged },
    { name: 'LazyTreeMapKey', schema: treeMapKey },
    { name: 'LazyTreeTuple', schema: treeTuple },
    { name: 'LazyRecordTree', schema: recordTree },
    { name: 'LazyJsonValue', schema: jsonValue },
    {
        name: 'UnionNestedObjects',
        schema: p.union(
            p.object({ a: p.object({ b: p.array(p.number()) }) }),
            p.object({ a: p.string() }).strip(),
            p.number(),
        ),
    },
    {
        name: 'ObjectNestedChecks',
        schema: p.object({
            outer: p
                .object({
                    name: p.string().min(1),
                    count: p.number().gte(0),
                    tags: p.array(p.string()).min(1),
                    pair: p.tuple(p.string(), p.number()),
                    seen: p.set(p.string()).min(1),
                    flags: p.map(p.string(), p.boolean()),
                    meta: p.record(p.string()),
                })
                .strict(),
        }),
    },
    { name: 'ArrayObjectChecks', schema: p.array(p.object({ name: p.string().min(1), pair: p.tuple(p.number()) })) },
    {
        name: 'ObjectDefaultUnionMember',
        schema: p.object({
            field: p
                .union(p.object({ id: p.number() }), p.string())
                .optional()
                .default('x'),
        }),
    },
    { name: 'Instant', schema: p.instant() },
    { name: 'Duration', schema: p.duration() },
    { name: 'PlainDate', schema: p.plainDate().min(temporalBound).max(temporalBound) },
    { name: 'PlainDateTime', schema: p.plainDateTime() },
    { name: 'PlainTime', schema: p.plainTime() },
    { name: 'PlainYearMonth', schema: p.plainYearMonth() },
    { name: 'PlainMonthDay', schema: p.plainMonthDay() },
    { name: 'ZonedDateTime', schema: p.zonedDateTime() },
];

// Shared by `bin/generate_fixtures.ts` (writes the files) and `../generated-fixtures.test.ts` (asserts they are
// current), so the two can never disagree on what the committed output should be.
function fixtureSource(entry: MatrixEntry): string {
    return toSource(entry.schema.toIR(), { name: entry.name });
}

// The barrel side-effect-imports every fixture so a single `import` of it pulls the whole set into the test's static
// module graph, where `deno check` type-checks them.
function barrelSource(): string {
    const imports = MATRIX.map((entry) => `import './${entry.name}.gen.ts';`).join('\n');
    return `// Auto-generated by \`deno task generate_fixtures\`. Do not edit by hand.\n\n${imports}\n`;
}

export { barrelSource, fixtureSource, MATRIX, type MatrixEntry };
