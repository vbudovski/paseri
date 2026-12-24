import * as p from '@paseri/paseri';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCalls, type Spy, spy } from '@std/testing/mock';
import '@paseri/paseri/introspect';
import { compileIsSync, compileSync, compileThrowingSync } from './aot-shadow.ts';

// The compiler cannot compile a spy, so the predicate calls the spy in its input. The runtime gives each expected
// count: a refine runs once for each value that its inner schema accepts, and `is` calls no callback after a failure.
type Tracked = { track: () => boolean };
type Track = Spy<unknown, [], boolean>;

function tracked(): p.Schema<unknown> {
    return p.object({ track: p.unknown() }).refine((value) => (value as Tracked).track(), { code: 'custom' });
}

function changing(shape: Record<string, p.Schema<unknown>>): p.Schema<unknown> {
    return p.object({ ...shape, d: p.number().optional().default(0) });
}

interface CallCase {
    readonly name: string;
    readonly schema: () => p.Schema<unknown>;
    readonly input: (track: Track) => unknown;
    readonly predicateAnswer?: boolean;
    readonly calls: { readonly is: number; readonly safeParse: number; readonly parse: number };
}

const cases: readonly CallCase[] = [
    {
        name: 'a set element that needs no change, whose refines fail',
        schema: () => p.set(changing({ a: tracked(), b: tracked() })),
        input: (track) => new Set([{ a: { track }, b: { track }, d: 1 }]),
        predicateAnswer: false,
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a map key that needs no change, whose refines fail',
        schema: () => p.map(changing({ a: tracked(), b: tracked() }), p.number()),
        input: (track) => new Map([[{ a: { track }, b: { track }, d: 1 }, 1]]),
        predicateAnswer: false,
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a set of arrays that need no change, whose refines fail',
        schema: () => p.set(p.array(changing({ a: tracked(), b: tracked() }))),
        input: (track) => new Set([[{ a: { track }, b: { track }, d: 1 }]]),
        predicateAnswer: false,
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a valid object',
        schema: () => p.object({ a: tracked(), b: p.number() }),
        input: (track) => ({ a: { track }, b: 1 }),
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'an object whose field after the refine is invalid',
        schema: () => p.object({ a: tracked(), b: p.number() }),
        input: (track) => ({ a: { track }, b: 'no' }),
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'an object whose field before the refine is invalid',
        schema: () => p.object({ b: p.number(), a: tracked() }),
        input: (track) => ({ b: 'no', a: { track } }),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'an object whose refines fail',
        schema: () => p.object({ a: tracked(), b: tracked() }),
        input: (track) => ({ a: { track }, b: { track } }),
        predicateAnswer: false,
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'an object holding a NaN literal',
        schema: () => p.object({ a: tracked(), b: p.literal(Number.NaN as never) }),
        input: (track) => ({ a: { track }, b: Number.NaN }),
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'array elements missing a defaulted field',
        schema: () => p.array(p.object({ a: tracked(), count: p.number().optional().default(0) })),
        input: (track) => [{ a: { track }, count: 1 }, { a: { track } }],
        calls: { is: 2, safeParse: 2, parse: 2 },
    },
    {
        name: 'an array whose later element is invalid after its refine',
        schema: () => p.array(p.object({ a: tracked(), b: p.number() })),
        input: (track) => [
            { a: { track }, b: 1 },
            { a: { track }, b: 'no' },
        ],
        calls: { is: 2, safeParse: 2, parse: 2 },
    },
    {
        name: 'an array whose first element is invalid before its refine',
        schema: () => p.array(p.object({ b: p.number(), a: tracked() })),
        input: (track) => [
            { b: 'no', a: { track } },
            { b: 1, a: { track } },
        ],
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'an array whose element refines fail',
        schema: () => p.array(tracked()),
        input: (track) => [{ track }, { track }],
        predicateAnswer: false,
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refined array of refined elements',
        schema: () => p.array(tracked()).refine((value) => (value[0] as Tracked).track(), { code: 'custom' }),
        input: (track) => [{ track }, { track }],
        calls: { is: 3, safeParse: 3, parse: 3 },
    },
    {
        name: 'a refined array with an invalid element',
        schema: () =>
            p
                .array(p.object({ a: tracked(), b: p.number() }))
                .refine((value) => (value[0] as { a: Tracked }).a.track(), { code: 'custom' }),
        input: (track) => [
            { a: { track }, b: 1 },
            { a: { track }, b: 'no' },
        ],
        calls: { is: 2, safeParse: 2, parse: 2 },
    },
    {
        name: 'an object holding an array whose later element is invalid',
        schema: () => p.object({ items: p.array(p.object({ a: tracked(), b: p.number() })), c: p.string() }),
        input: (track) => ({
            items: [
                { a: { track }, b: 1 },
                { a: { track }, b: 'no' },
            ],
            c: 1,
        }),
        calls: { is: 2, safeParse: 2, parse: 2 },
    },
    {
        name: 'a strip object beside the refine holding an unknown key',
        schema: () => p.object({ a: tracked(), b: p.object({ x: p.number() }).strip() }),
        input: (track) => ({ a: { track }, b: { x: 1, y: 2 } }),
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'array elements that are strip objects holding an unknown key',
        schema: () => p.array(p.object({ a: tracked() }).strip()),
        input: (track) => [{ a: { track }, extra: 1 }],
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'tuple elements that are strip objects holding an unknown key',
        schema: () => p.tuple(p.object({ a: tracked() }).strip()),
        input: (track) => [{ a: { track }, extra: 1 }],
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'a union whose strict object member rejects an unknown key',
        schema: () => p.union(p.object({ a: tracked() }), p.number()),
        input: (track) => ({ a: { track }, extra: 1 }),
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'a union whose strip object member drops an unknown key',
        schema: () => p.union(p.object({ a: tracked() }).strip(), p.number()),
        input: (track) => ({ a: { track }, extra: 1 }),
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'an object holding a union whose refined member fails before a strip member',
        schema: () =>
            p.object({ u: p.union(p.object({ a: tracked(), b: p.number() }), p.object({ a: p.unknown() }).strip()) }),
        input: (track) => ({ u: { a: { track }, b: 1 } }),
        predicateAnswer: false,
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'a union whose first member accepts everything after a refine',
        schema: () => p.union(p.union(tracked(), p.unknown()).optional(), p.string()),
        input: (track) => ({ track }),
        calls: { is: 1, safeParse: 1, parse: 1 },
    },
    {
        name: 'a union whose last member matches',
        schema: () => p.union(p.object({ a: tracked(), b: p.string() }), p.object({ a: tracked(), b: p.number() })),
        input: (track) => ({ a: { track }, b: 1 }),
        calls: { is: 2, safeParse: 2, parse: 2 },
    },
    {
        name: 'a union whose members all fail',
        schema: () => p.union(p.object({ a: tracked(), b: p.string() }), p.object({ a: tracked(), b: p.number() })),
        input: (track) => ({ a: { track }, b: null }),
        calls: { is: 2, safeParse: 2, parse: 2 },
    },
    {
        name: 'a union whose refines fail',
        schema: () => p.union(p.object({ a: tracked(), b: p.string() }), p.object({ a: tracked(), b: p.number() })),
        input: (track) => ({ a: { track }, b: 'x' }),
        predicateAnswer: false,
        calls: { is: 2, safeParse: 2, parse: 2 },
    },
    {
        name: 'a union whose members refine a refine',
        schema: () =>
            p.union(
                p.object({
                    a: tracked().refine((value) => (value as Tracked).track(), { code: 'custom' }),
                    b: p.string(),
                }),
                p.object({ a: tracked(), b: p.number() }),
            ),
        input: (track) => ({ a: { track }, b: 1 }),
        calls: { is: 3, safeParse: 3, parse: 3 },
    },
    {
        name: 'a union whose member fails between its refines',
        schema: () =>
            p.union(
                p.object({ a: tracked(), b: p.string(), c: tracked() }),
                p.object({ a: tracked(), b: p.number(), c: tracked() }),
            ),
        input: (track) => ({ a: { track }, b: 1, c: { track } }),
        calls: { is: 3, safeParse: 4, parse: 4 },
    },
    {
        name: 'a union whose member fails its first refine before its second',
        schema: () => p.union(p.object({ a: tracked(), c: tracked() }), p.object({ a: tracked(), d: p.number() })),
        input: (track) => ({ a: { track }, c: { track }, d: 1 }),
        predicateAnswer: false,
        calls: { is: 2, safeParse: 3, parse: 3 },
    },
    {
        name: 'a union whose nested refine follows an invalid field',
        schema: () =>
            p.union(
                p.object({ inner: p.object({ b: p.string(), a: tracked() }) }),
                p.object({ inner: p.object({ b: p.number(), a: tracked() }) }),
            ),
        input: (track) => ({ inner: { b: 1, a: { track } } }),
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a changing object whose field fails before a refined field',
        schema: () => changing({ a: p.number(), b: tracked() }).refine(() => true, { code: 'custom' }),
        input: (track) => ({ a: 'no', b: { track } }),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a chain from a changing object whose field fails before a refined field',
        schema: () => changing({ a: p.number(), b: tracked() }).chain(p.unknown(), (value) => p.ok(value)),
        input: (track) => ({ a: 'no', b: { track } }),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a set whose changing element fails before a later refined element',
        schema: () => p.set(changing({ a: p.number(), b: tracked() })),
        input: (track) =>
            new Set([
                { a: 'no', b: { track } },
                { a: 1, b: { track } },
            ]),
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a map whose changing key fails before a later refined key',
        schema: () => p.map(changing({ a: p.number(), b: tracked() }), p.number()),
        input: (track) =>
            new Map([
                [{ a: 'no', b: { track } }, 1],
                [{ a: 1, b: { track } }, 2],
            ]),
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a set whose changed element duplicates another before a later refined element',
        schema: () => p.set(p.union(p.number().optional().default(0), tracked())),
        input: (track) => new Set<unknown>([undefined, 0, { track }]),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a refine over a set whose changed element duplicates another before a later refined element',
        schema: () =>
            p.set(p.union(p.number().optional().default(0), tracked())).refine(() => true, { code: 'custom' }),
        input: (track) => new Set<unknown>([undefined, 0, { track }]),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a map whose changed key duplicates another before a later refined key',
        schema: () => p.map(p.union(p.number().optional().default(0), tracked()), p.string()),
        input: (track) =>
            new Map<unknown, string>([
                [undefined, 'a'],
                [0, 'a'],
                [{ track }, 'a'],
            ]),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a refine over a map whose changed key duplicates another before a later refined key',
        schema: () =>
            p
                .map(p.union(p.number().optional().default(0), tracked()), p.string())
                .refine(() => true, { code: 'custom' }),
        input: (track) =>
            new Map<unknown, string>([
                [undefined, 'a'],
                [0, 'a'],
                [{ track }, 'a'],
            ]),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a map whose value fails after its changing key, before a later refined key',
        schema: () => p.map(changing({ a: p.number(), b: tracked() }), p.number()),
        input: (track) =>
            new Map<unknown, unknown>([
                [{ a: 1, b: { track } }, 'no'],
                [{ a: 1, b: { track } }, 2],
            ]),
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a changing object whose union passes on its second member',
        schema: () =>
            changing({
                u: p.union(p.object({ k: p.literal('x'), b: tracked() }), p.object({ k: p.string(), b: tracked() })),
            }).refine(() => true, { code: 'custom' }),
        input: (track) => ({ u: { k: 'y', b: { track } } }),
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a changing object whose discriminated variant fails before a refined field',
        schema: () =>
            changing({
                u: p.union(
                    p.object({ kind: p.literal('a'), n: p.number(), b: tracked() }),
                    p.object({ kind: p.literal('b'), b: tracked() }),
                ),
            }).refine(() => true, { code: 'custom' }),
        input: (track) => ({ u: { kind: 'a', n: 'no', b: { track } } }),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a refine over an array whose changing element fails before a later refined element',
        schema: () => p.array(changing({ a: p.number(), b: tracked() })).refine(() => true, { code: 'custom' }),
        input: (track) => [
            { a: 'no', b: { track } },
            { a: 1, b: { track } },
        ],
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a tuple whose changing slot fails before a later refined slot',
        schema: () =>
            p
                .tuple(changing({ a: p.number(), b: tracked() }), changing({ a: p.number(), b: tracked() }))
                .refine(() => true, { code: 'custom' }),
        input: (track) => [
            { a: 'no', b: { track } },
            { a: 1, b: { track } },
        ],
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a record whose changing value fails before a later refined value',
        schema: () => p.record(changing({ a: p.number(), b: tracked() })).refine(() => true, { code: 'custom' }),
        input: (track) => ({ x: { a: 'no', b: { track } }, y: { a: 1, b: { track } } }),
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a map whose changing value fails before a later refined value',
        schema: () =>
            p.map(p.string(), changing({ a: p.number(), b: tracked() })).refine(() => true, { code: 'custom' }),
        input: (track) =>
            new Map([
                ['x', { a: 'no', b: { track } }],
                ['y', { a: 1, b: { track } }],
            ]),
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a set whose changing element fails before a later refined element',
        schema: () => p.set(changing({ a: p.number(), b: tracked() })).refine(() => true, { code: 'custom' }),
        input: (track) =>
            new Set([
                { a: 'no', b: { track } },
                { a: 1, b: { track } },
            ]),
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a changing object whose chain fails before a later refined field',
        schema: () =>
            changing({
                c: changing({ a: p.number(), b: tracked() }).chain(p.unknown(), (value) => p.ok(value)),
                e: tracked(),
            }).refine(() => true, { code: 'custom' }),
        input: (track) => ({ c: { a: 'no', b: { track } }, e: { track } }),
        calls: { is: 0, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over a changing object whose changing union member fails before its refined field',
        schema: () =>
            changing({ u: p.union(changing({ k: p.literal('x'), b: tracked() }), p.number()) }).refine(() => true, {
                code: 'custom',
            }),
        input: (track) => ({ u: { k: 'y', b: { track } } }),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a refine over a strip object whose field fails before a refined field',
        schema: () =>
            p
                .object({ a: p.number(), b: tracked() })
                .strip()
                .refine(() => true, { code: 'custom' }),
        input: (track) => ({ a: 'no', b: { track }, extra: 1 }),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
    {
        name: 'a refine over a recursive changing schema whose child fails before its refined field',
        schema: () => {
            const node: p.Schema<unknown> = p.lazy(() =>
                changing({ a: p.number(), b: tracked(), children: p.array(node) }),
            );
            return node.refine(() => true, { code: 'custom' });
        },
        input: (track) => ({ a: 1, b: { track }, children: [{ a: 'no', b: { track }, children: [] }] }),
        calls: { is: 1, safeParse: 2, parse: 2 },
    },
    {
        name: 'a refine over an object whose changing discriminated variant fails before its refined field',
        schema: () =>
            p
                .object({
                    u: p.union(
                        changing({ kind: p.literal('a'), n: p.number(), b: tracked() }),
                        changing({ kind: p.literal('b'), b: tracked() }),
                    ),
                })
                .refine(() => true, { code: 'custom' }),
        input: (track) => ({ u: { kind: 'a', n: 'no', b: { track } } }),
        calls: { is: 0, safeParse: 1, parse: 1 },
    },
];

function compiled<T>(entry: T | null): T {
    expect(entry).not.toBe(null);
    if (entry === null) {
        throw new Error('The schema did not compile.');
    }
    return entry;
}

function expectCalls({ schema, input, calls }: CallCase, answer: boolean): void {
    // The parity harness leaves `~standard` alone, so it runs the runtime's parse by itself.
    const runtimeTrack = spy((): boolean => answer);
    schema()['~standard'].validate(input(runtimeTrack));
    assertSpyCalls(runtimeTrack, calls.safeParse);

    const isTrack = spy((): boolean => answer);
    compiled(compileIsSync(schema()))(input(isTrack));
    assertSpyCalls(isTrack, calls.is);

    const safeParseTrack = spy((): boolean => answer);
    compiled(compileSync(schema()))(input(safeParseTrack));
    assertSpyCalls(safeParseTrack, calls.safeParse);

    const parseTrack = spy((): boolean => answer);
    const parse = compiled(compileThrowingSync(schema()));
    try {
        parse(input(parseTrack));
    } catch (error) {
        expect(error).toBeInstanceOf(p.PaseriError);
    }
    assertSpyCalls(parseTrack, calls.parse);
}

describe('compiled callback calls', () => {
    for (const testCase of cases) {
        const { name, predicateAnswer = true } = testCase;
        it(`runs each refine as often as the runtime for ${name}`, () => {
            expectCalls(testCase, predicateAnswer);
        });
        if (!predicateAnswer) {
            // A JavaScript predicate can return any value, which the cast stands in for. The runtime only reads
            // whether it's truthy, so a nullish answer fails like `false`.
            for (const answer of [undefined, null]) {
                it(`runs each refine as often as the runtime for ${name}, answering ${String(answer)}`, () => {
                    expectCalls(testCase, answer as unknown as boolean);
                });
            }
        }
    }
});

describe('compiled is past maxDepth inside a set whose elements change', () => {
    it('answers false without throwing, like the runtime', () => {
        const node: p.Schema<unknown> = p.lazy(() =>
            p.object({ d: p.number().optional().default(0), children: p.set(node) }),
        );
        const input = { children: new Set([{ children: new Set([{ children: new Set() }]) }]) };
        const is = compiled(compileIsSync(node));
        expect(is(input, { maxDepth: 2 })).toBe(false);
        expect(is(input)).toBe(true);
        expect(node.is(input, { maxDepth: 2 })).toBe(false);
    });
});
