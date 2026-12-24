import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';
import { findDiscriminator } from './union.ts';

it('accepts valid types', () => {
    const schema = p.union(p.string(), p.number(), p.literal(123n));

    fc.assert(
        fc.property(fc.oneof(fc.string(), fc.float({ noNaN: true }), fc.constant(123n)), (data) => {
            const result = schema.safeParse(data);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<string | number | 123n>();
                expect(result.value).toEqual(data);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects invalid types', () => {
    const schema = p.union(p.string(), p.number(), p.literal(123n));

    fc.assert(
        fc.property(
            fc
                .anything()
                .filter((value) => !(typeof value === 'string' || typeof value === 'number' || value === 123n)),
            (data) => {
                const result = schema.safeParse(data);
                if (!result.ok) {
                    expect(result.messages()).toEqual([
                        { path: [], message: 'invalid_type' },
                        { path: [], message: 'invalid_type' },
                        { path: [], message: 'invalid_value' },
                    ]);
                } else {
                    expect(result.ok).toBeFalsy();
                }
            },
        ),
    );
});

it('returns modified value from transforming union member', () => {
    const schema = p.union(p.object({ foo: p.string() }).strip(), p.number());
    const data = { foo: 'bar', extra: 'strip me' };

    const result = schema.safeParse(data);
    if (result.ok) {
        expect(result.value).toEqual({ foo: 'bar' });
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('accepts optional values', () => {
    const schema = p.union(p.string(), p.number(), p.literal(123n)).optional();

    fc.assert(
        fc.property(
            fc.option(fc.oneof(fc.string(), fc.float({ noNaN: true }), fc.constant(123n)), { nil: undefined }),
            (data) => {
                const result = schema.safeParse(data);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<string | number | 123n | undefined>();
                    expect(result.value).toEqual(data);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('accepts nullable values', () => {
    const schema = p.union(p.string(), p.number(), p.literal(123n)).nullable();

    fc.assert(
        fc.property(
            fc.option(fc.oneof(fc.string(), fc.float({ noNaN: true }), fc.constant(123n)), { nil: null }),
            (data) => {
                const result = schema.safeParse(data);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<string | number | 123n | null>();
                    expect(result.value).toEqual(data);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('accepts valid discriminated union values', () => {
    const schema = p.union(
        p.object({ shape: p.literal('circle'), radius: p.number() }),
        p.object({ shape: p.literal('rectangle'), width: p.number(), height: p.number() }),
    );

    fc.assert(
        fc.property(
            fc.oneof(
                fc.record({ shape: fc.constant('circle'), radius: fc.float({ noNaN: true }) }),
                fc.record({
                    shape: fc.constant('rectangle'),
                    width: fc.float({ noNaN: true }),
                    height: fc.float({ noNaN: true }),
                }),
            ),
            (data) => {
                const result = schema.safeParse(data);
                if (result.ok) {
                    expectTypeOf(result.value).toEqualTypeOf<
                        { shape: 'circle'; radius: number } | { shape: 'rectangle'; width: number; height: number }
                    >();
                    expect(result.value).toEqual(data);
                } else {
                    expect(result.ok).toBeTruthy();
                }
            },
        ),
    );
});

it('discriminates on a later shared literal key when the first collides', () => {
    // `version` is the first shared literal key but its values collide; `kind` discriminates. The union
    // must construct and dispatch on `kind` rather than throwing at construction.
    const schema = p.union(
        p.object({ version: p.literal(1), kind: p.literal('a') }),
        p.object({ version: p.literal(1), kind: p.literal('b'), extra: p.number() }),
    );

    const first = schema.safeParse({ version: 1, kind: 'a' });
    if (first.ok) {
        expect(first.value).toEqual({ version: 1, kind: 'a' });
    } else {
        expect(first.ok).toBeTruthy();
    }

    // Dispatch reaches the second member: its missing field is reported, proving `kind: 'b'` selected it.
    const second = schema.safeParse({ version: 1, kind: 'b' });
    if (!second.ok) {
        expect(second.messages()).toEqual([{ path: ['extra'], message: 'missing_value' }]);
    } else {
        expect(second.ok).toBeFalsy();
    }
});

it('rejects invalid discriminator values', () => {
    const schema = p.union(
        p.object({ shape: p.literal('circle'), radius: p.number() }),
        p.object({ shape: p.literal('rectangle'), width: p.number(), height: p.number() }),
    );

    const result = schema.safeParse({});
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [], message: 'invalid_discriminator_value' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it('discriminates a union whose member is wrapped in refine', () => {
    const schema = p.union(
        p.object({ kind: p.literal('a'), value: p.string() }).refine(() => true, { code: 'custom' }),
        p.object({ kind: p.literal('b'), value: p.number() }),
    );

    // A refine on one member must not demote the union to try-each: an unknown tag still yields the single
    // discriminator error rather than aggregated per-member issues.
    const result = schema.safeParse({ kind: 'c', value: 'x' });
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: [], message: 'invalid_discriminator_value' }]);
    } else {
        expect(result.ok).toBeFalsy();
    }
});

it("runs a refined member's predicate after discriminator dispatch", () => {
    const schema = p.union(
        p.object({ kind: p.literal('a'), value: p.string() }).refine((data) => data.value === 'ok', {
            code: 'must_be_ok',
        }),
        p.object({ kind: p.literal('b'), value: p.number() }),
    );

    // Dispatch selects member 'a' by tag; its predicate then fails, and there is no fallback to member 'b'.
    const refineFail = schema.safeParse({ kind: 'a', value: 'nope' });
    if (!refineFail.ok) {
        expect(refineFail.messages()).toEqual([{ path: [], message: 'must_be_ok' }]);
    } else {
        expect(refineFail.ok).toBeFalsy();
    }

    expect(schema.safeParse({ kind: 'a', value: 'ok' }).ok).toBe(true);
});

it('rejects non-object input to discriminated union', () => {
    const schema = p.union(
        p.object({ shape: p.literal('circle'), radius: p.number() }),
        p.object({ shape: p.literal('rectangle'), width: p.number(), height: p.number() }),
    );

    fc.assert(
        fc.property(
            fc.anything().filter((value) => !(typeof value === 'object' && value !== null)),
            (data) => {
                const result = schema.safeParse(data);
                if (!result.ok) {
                    expect(result.messages()).toEqual([{ path: [], message: 'invalid_type' }]);
                } else {
                    expect(result.ok).toBeFalsy();
                }
            },
        ),
    );
});

it("applies an earlier member's default rather than matching a later member", () => {
    // First-match semantics: member one matches `{}` by applying its default, so the union must return the
    // defaulted value even though member two would accept the input unmodified.
    const schema = p.union(p.object({ a: p.number().optional().default(1) }), p.object({ b: p.number().optional() }));
    const result = schema.safeParse({});
    expect(result.ok).toBe(true);
    if (result.ok) {
        expect(result.value).toEqual({ a: 1 });
    }
});

it('strips inside the first matching container when a later one also accepts the unrecognised keys', () => {
    const union = p.union(p.array(p.object({ foo: p.number() }).strip()), p.array(p.record(p.number())));
    const cases = [
        [[{ foo: 1, bar: 2 }], [{ foo: 1 }]],
        [
            [{ foo: 1 }, { foo: 1, bar: 2 }],
            [{ foo: 1 }, { foo: 1 }],
        ],
        [[{ bar: 2 }], [{ bar: 2 }]],
        [
            [{ foo: 1, bar: 2 }, { bar: 2 }],
            [{ foo: 1, bar: 2 }, { bar: 2 }],
        ],
    ];
    for (const [input, expected] of cases) {
        const result = union.safeParse(input);
        expect(result.ok && result.value).toEqual(expected);
        const nested = p.object({ field: union }).safeParse({ field: input });
        expect(nested.ok && nested.value).toEqual({ field: expected });
    }
});

it('strips with a later member when an earlier strict one rejects the unknown keys', () => {
    const strict = p.object({ a: p.number(), nested: p.object({ b: p.number() }) });
    const strip = p.object({ a: p.number() }).strip();
    const schema = p.object({ item: p.union(strict, strip) }).strip();

    for (const [item, expected] of [
        [
            { a: 1, nested: { b: 1 } },
            { a: 1, nested: { b: 1 } },
        ],
        [{ a: 1, nested: { b: 1 }, x: 1 }, { a: 1 }],
        [{ a: 1, nested: { b: 1, x: 1 } }, { a: 1 }],
    ]) {
        const result = schema.safeParse({ item, y: 1 });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value).toStrictEqual({ item: expected });
        }
    }
});

describe('strip object inside a container, before a member of another kind that also matches', () => {
    const inner = p.object({ a: p.number() }).strip();
    const extras = { a: 1, x: 1 };
    const stripped = { a: 1 };

    for (const [name, first, later, input, expected] of [
        ['record', p.record(inner), p.object({ k: p.unknown() }), { k: extras }, { k: stripped }],
        ['tuple', p.tuple(inner), p.array(p.unknown()), [extras], [stripped]],
        ['array', p.array(inner), p.tuple(p.unknown()), [extras], [stripped]],
        ['array before unknown', p.array(inner), p.unknown(), [extras], [stripped]],
        ['union before unknown', p.union(inner, p.string()), p.unknown(), extras, stripped],
    ] as const) {
        it(`strips the unknown keys: ${name}`, () => {
            const schema = p.union(first, later);
            for (const [wrapped, value, output] of [
                [schema, input, expected],
                [p.object({ item: schema }), { item: input }, { item: expected }],
                [p.object({ item: schema }).strip(), { item: input }, { item: expected }],
            ] as const) {
                const result = wrapped.safeParse(value);
                expect(result.ok).toBe(true);
                if (result.ok) {
                    expect(result.value).toStrictEqual(output);
                }
            }
        });
    }
});

describe('strip member before one the input matches exactly', () => {
    const exact = p.object({ b: p.number() });
    const extras = { a: 1, x: 1 };
    const stripped = { a: 1 };
    const inner = p.object({ a: p.number() }).strip();
    // Each first member matches after it removes the unknown keys, so the union uses it and not `exact`.
    const cases: [string, p.Schema<unknown>, unknown, unknown][] = [
        ['at its own level', p.object({ a: p.number().optional() }).strip(), { b: 1 }, {}],
        ['in an object field', p.object({ b: p.number(), c: inner }), { b: 1, c: extras }, { b: 1, c: stripped }],
        [
            'in an optional field',
            p.object({ b: p.number(), c: inner.optional() }),
            { b: 1, c: extras },
            { b: 1, c: stripped },
        ],
        ['in an array', p.object({ b: p.number(), c: p.array(inner) }), { b: 1, c: [extras] }, { b: 1, c: [stripped] }],
        [
            'beside a NaN literal',
            p.object({ a: p.literal(Number.NaN as never) }).strip(),
            { a: Number.NaN, b: 1 },
            { a: Number.NaN },
        ],
        [
            'under a refine that reads the stripped value',
            p
                .object({ a: p.number().optional() })
                .strip()
                .refine((value) => !('b' in value), { code: 'extra' }),
            { b: 1 },
            {},
        ],
    ];

    for (const [name, member, input, expected] of cases) {
        it(`strips unknown keys ${name}`, () => {
            const union = p.union(member, exact.passthrough());
            for (const [schema, wrap] of [
                [union, (value: unknown) => value],
                [p.object({ item: union }), (value: unknown) => ({ item: value })],
                [p.object({ item: union }).strip(), (value: unknown) => ({ item: value })],
                [p.array(union), (value: unknown) => [value]],
            ] as const) {
                const result = schema.safeParse(wrap(input));
                expect(result.ok).toBe(true);
                if (result.ok) {
                    expect(result.value).toStrictEqual(wrap(expected));
                }
            }
        });
    }
});

describe('strip member that accepts a container subclass, before one that drops a field', () => {
    class TaggedSet<T> extends Set<T> {}
    class TaggedMap<K, V> extends Map<K, V> {}
    class TaggedArray<T> extends Array<T> {}
    const inner = p.object({ x: p.string() }).strip();
    const cases: [string, p.Schema<unknown>, unknown][] = [
        ['set', p.set(inner), new TaggedSet([{ x: 'a' }])],
        ['map', p.map(p.string(), inner), new TaggedMap([['key', { x: 'a' }]])],
        ['tuple', p.tuple(inner), TaggedArray.of({ x: 'a' })],
    ];

    for (const [name, container, input] of cases) {
        it(`keeps the fields of the first member: ${name}`, () => {
            const first = p.object({ items: container, count: p.number() }).strip();
            const later = p.object({ items: p.unknown() }).strip();
            for (const union of [p.union(first, later), p.union(first, later, p.object({ other: p.number() }))]) {
                const result = p
                    .object({ field: union })
                    .strip()
                    .safeParse({ field: { items: input, count: 1 } });
                expect(result.ok).toBe(true);
                if (result.ok) {
                    expect(result.value.field).toHaveProperty('count', 1);
                }
            }
        });
    }
});

it('keeps a non-enumerable field when a member after a nested union matches', () => {
    const nested = p.union(p.object({ radius: p.number() }).strip(), p.object({ side: p.number() }).strip());
    const label = p.object({ text: p.unknown().optional(), note: p.null().optional() }).strip();
    const schema = p.object({ item: p.union(nested, label) }).strip();
    const item = Object.defineProperty({ note: null }, 'text', { value: 'a', enumerable: false });

    const result = schema.safeParse({ item });
    expect(result.ok).toBe(true);
    if (result.ok) {
        expect(result.value.item).toHaveProperty('text', 'a');
    }
});

it('rejects undersized union', () => {
    // @ts-expect-error Intentionally silence the type error to validate runtime check.
    expect(() => p.union()).toThrow('Union must contain at least two members.');
    // @ts-expect-error Intentionally silence the type error to validate runtime check.
    expect(() => p.union(p.string())).toThrow('Union must contain at least two members.');
});

it('accepts every value of an all-literal union', () => {
    const schema = p.union(p.literal('a'), p.literal(1), p.literal(99n), p.literal(true));

    fc.assert(
        fc.property(fc.constantFrom('a', 1, 99n, true), (data) => {
            const result = schema.safeParse(data);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<'a' | 1 | 99n | true>();
                expect(result.value).toEqual(data);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects a value outside an all-literal union with a single invalid_enum_value', () => {
    const schema = p.union(p.literal('a'), p.literal(1), p.literal(99n), p.literal(true));

    fc.assert(
        fc.property(
            fc.anything().filter((value) => !(value === 'a' || value === 1 || value === 99n || value === true)),
            (data) => {
                const result = schema.safeParse(data);
                if (!result.ok) {
                    expect(result.messages()).toEqual([{ path: [], message: 'invalid_enum_value' }]);
                } else {
                    expect(result.ok).toBeFalsy();
                }
            },
        ),
    );
});

it('keeps the regular per-branch path when a non-literal member is present', () => {
    // One non-literal member disables the literal-set optimization, so an invalid value must surface a
    // per-branch failure tree rather than a single invalid_enum_value.
    const schema = p.union(p.literal('a'), p.number());

    const valid = schema.safeParse(42);
    expect(valid.ok).toBe(true);

    const invalid = schema.safeParse('nope');
    if (!invalid.ok) {
        expect(invalid.messages()).toEqual([
            { path: [], message: 'invalid_value' },
            { path: [], message: 'invalid_type' },
        ]);
    } else {
        expect(invalid.ok).toBeFalsy();
    }
});

it('keeps a number distinct from its string equivalent in an all-literal union', () => {
    // The literal-set path stores values in a Set, so `1` and `'1'` stay distinct (Set keys, not object keys).
    const schema = p.union(p.literal(1), p.literal('1'));

    expect(schema.safeParse(1).ok).toBe(true);
    expect(schema.safeParse('1').ok).toBe(true);
    expect(schema.safeParse(2).ok).toBe(false);
});

describe('findDiscriminator', () => {
    it('returns false when no objects are present', () => {
        const elements = [p.number(), p.string()] as const;
        const discriminators = findDiscriminator(...elements);
        expect(discriminators).toEqual({ found: false });
    });

    it('returns false when no common keys exist', () => {
        const elements = [p.object({ foo: p.literal('foo') }), p.object({ bar: p.literal('bar') })] as const;
        const discriminators = findDiscriminator(...elements);
        expect(discriminators).toEqual({ found: false });
    });

    it('finds discriminator with one common key', () => {
        const elements = [
            p.object({ foo: p.literal('foo'), bar: p.literal('bar1') }),
            p.object({ bar: p.literal('bar2'), baz: p.literal('baz') }),
        ] as const;
        const discriminators = findDiscriminator(...elements);
        expect(discriminators).toEqual({
            found: true,
            key: 'bar',
            schemas: new Map<string, unknown>([
                ['bar1', elements[0]],
                ['bar2', elements[1]],
            ]),
            options: ["'bar1'", "'bar2'"],
        });
    });

    it('returns false when common key is not a literal', () => {
        const elements = [
            p.object({ foo: p.literal('foo'), bar: p.literal('bar1') }),
            p.object({ bar: p.string(), baz: p.literal('baz') }),
        ] as const;
        const discriminators = findDiscriminator(...elements);
        expect(discriminators).toEqual({ found: false });
    });

    it('falls back to the next common key on duplicate values', () => {
        const elements = [
            p.object({ version: p.literal(1), kind: p.literal('a') }),
            p.object({ version: p.literal(1), kind: p.literal('b') }),
        ] as const;
        const discriminators = findDiscriminator(...elements);
        expect(discriminators).toEqual({
            found: true,
            key: 'kind',
            schemas: new Map<string, unknown>([
                ['a', elements[0]],
                ['b', elements[1]],
            ]),
            options: ["'a'", "'b'"],
        });
    });

    it('throws on duplicate discriminator values', () => {
        const elements = [
            p.object({ type: p.literal('dog'), name: p.string() }),
            p.object({ type: p.literal('dog'), bark: p.boolean() }),
            p.object({ type: p.literal('cat'), purrs: p.boolean() }),
        ] as const;
        expect(() => findDiscriminator(...elements)).toThrow();
    });

    it('finds discriminator with two common keys', () => {
        const elements = [
            p.object({ foo: p.literal('foo1'), bar: p.literal('bar1') }),
            p.object({ bar: p.literal('bar2'), baz: p.literal('baz'), foo: p.literal('foo2') }),
        ] as const;
        const discriminators = findDiscriminator(...elements);
        expect(discriminators).toEqual({
            found: true,
            key: 'foo',
            schemas: new Map<string, unknown>([
                ['foo1', elements[0]],
                ['foo2', elements[1]],
            ]),
            options: ["'foo1'", "'foo2'"],
        });
    });
});

it('takes the first matching member when it fills a default, inside a strip object', () => {
    const schema = p
        .object({
            choice: p.union(
                p.object({ a: p.string(), b: p.string().optional().default('x') }).strip(),
                p.object({ a: p.string() }).strip(),
            ),
        })
        .strip();

    fc.assert(
        fc.property(fc.string(), (a) => {
            const result = schema.safeParse({ choice: { a } });
            if (result.ok) {
                expect(result.value).toEqual({ choice: { a, b: 'x' } });
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

describe('a union whose members hold refines', () => {
    const named = () => p.string().refine((value) => value.length > 0, { code: 'custom' });
    const schema = p.union(
        p.object({ name: named(), value: p.string() }),
        p.object({ name: named(), value: p.number() }),
    );

    it('accepts a value a later member matches', () => {
        const result = schema.safeParse({ name: 'x', value: 1 });
        if (result.ok) {
            expect(result.value).toEqual({ name: 'x', value: 1 });
        } else {
            expect(result.ok).toBeTruthy();
        }
    });

    it("reports a failed refine in a member whose other field doesn't match", () => {
        const result = schema.safeParse({ name: '', value: 1 });
        if (!result.ok) {
            const messages = result.messages();
            expect(messages).toHaveLength(3);
            expect(messages).toEqual(
                expect.arrayContaining([
                    { path: ['name'], message: 'custom' },
                    { path: ['value'], message: 'invalid_type' },
                    { path: ['name'], message: 'custom' },
                ]),
            );
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('reports only the unmatched fields when every refine passes', () => {
        const result = schema.safeParse({ name: 'x', value: true });
        if (!result.ok) {
            expect(result.messages()).toEqual([
                { path: ['value'], message: 'invalid_type' },
                { path: ['value'], message: 'invalid_type' },
            ]);
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('skips the refine of an absent optional field', () => {
        const withOptional = p.union(
            p.object({ name: named().optional(), value: p.string() }),
            p.object({ name: named(), value: p.number() }),
        );
        const result = withOptional.safeParse({ value: true });
        if (!result.ok) {
            const messages = result.messages();
            expect(messages).toHaveLength(3);
            expect(messages).toEqual(
                expect.arrayContaining([
                    { path: ['value'], message: 'invalid_type' },
                    { path: ['name'], message: 'missing_value' },
                    { path: ['value'], message: 'invalid_type' },
                ]),
            );
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('counts the lazy fields of a failed member against maxDepth', () => {
        const leaf = p.lazy(() => p.object({ inner: p.lazy(() => p.object({ n: p.number() })) }));
        const withLeaf = p.union(
            p.object({ name: named(), leaf, value: p.string() }),
            p.object({ name: named(), value: p.number() }),
        );
        const result = withLeaf.safeParse({ name: 'x', leaf: { inner: { n: 1 } }, value: true }, { maxDepth: 1 });
        if (!result.ok) {
            const messages = result.messages();
            expect(messages).toHaveLength(4);
            expect(messages).toEqual(
                expect.arrayContaining([
                    { path: ['leaf', 'inner'], message: 'too_deep' },
                    { path: ['value'], message: 'invalid_type' },
                    { path: ['leaf'], message: 'unrecognized_key' },
                    { path: ['value'], message: 'invalid_type' },
                ]),
            );
        } else {
            expect(result.ok).toBeFalsy();
        }
    });
});

describe('a union whose refined member comes before a strip member', () => {
    const union = () =>
        p.union(
            p.object({ x: p.string().refine((value) => value.length > 3, { code: 'custom' }), y: p.number() }),
            p.object({ x: p.string() }).strip(),
        );

    it('keeps the refined member when its refine passes', () => {
        const result = union().safeParse({ x: 'abcd', y: 1 });
        if (result.ok) {
            expect(result.value).toEqual({ x: 'abcd', y: 1 });
        } else {
            expect(result.ok).toBeTruthy();
        }
    });

    it('strips the value the strip member matches', () => {
        const result = union().safeParse({ x: 'a', y: 1 });
        if (result.ok) {
            expect(result.value).toEqual({ x: 'a' });
        } else {
            expect(result.ok).toBeTruthy();
        }
    });

    it('strips it inside an object', () => {
        const result = p.object({ u: union() }).safeParse({ u: { x: 'a', y: 1 } });
        if (result.ok) {
            expect(result.value).toEqual({ u: { x: 'a' } });
        } else {
            expect(result.ok).toBeTruthy();
        }
    });

    it('strips it inside an array', () => {
        const result = p.array(union()).safeParse([{ x: 'a', y: 1 }]);
        if (result.ok) {
            expect(result.value).toEqual([{ x: 'a' }]);
        } else {
            expect(result.ok).toBeTruthy();
        }
    });

    it('strips it inside a member of an outer union', () => {
        const result = p.union(p.object({ u: union() }), p.number()).safeParse({ u: { x: 'a', y: 1 } });
        if (result.ok) {
            expect(result.value).toEqual({ u: { x: 'a' } });
        } else {
            expect(result.ok).toBeTruthy();
        }
    });
});
