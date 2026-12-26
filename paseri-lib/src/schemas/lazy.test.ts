import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { expectTypeOf } from 'expect-type';
import fc from 'fast-check';
import * as p from '../index.ts';
import type { Message } from '../issue.ts';

type Node = { children: Node[] };

function buildChain(depth: number): Node {
    let node: Node = { children: [] };
    for (let i = 0; i < depth - 1; i++) {
        node = { children: [node] };
    }
    return node;
}

it('accepts valid types', () => {
    type T = string | T[];
    const schema: p.Schema<T> = p.lazy(() => p.union(p.string(), p.array(schema)));

    const { tree } = fc.letrec((tie) => ({
        tree: fc.oneof({ depthSize: 'small', withCrossShrink: true }, tie('leaf'), tie('node')),
        node: fc.array(tie('tree')),
        leaf: fc.string(),
    }));

    fc.assert(
        fc.property(tree, (data) => {
            const result = schema.safeParse(data);
            if (result.ok) {
                expectTypeOf(result.value).toEqualTypeOf<T>();
                expect(result.value).toBe(data);
            } else {
                expect(result.ok).toBeTruthy();
            }
        }),
    );
});

it('rejects invalid types', () => {
    type T = string | T[];
    const schema: p.Schema<T> = p.lazy(() => p.union(p.string(), p.array(schema)));

    const { tree } = fc.letrec((tie) => ({
        tree: fc.oneof({ depthSize: 'small', withCrossShrink: true }, tie('leaf'), tie('node')),
        node: fc.array(tie('tree'), { minLength: 1 }),
        leaf: fc.anything().filter((value) => !(typeof value === 'string' || Array.isArray(value))),
    }));

    fc.assert(
        fc.property(tree, (data) => {
            const result = schema.safeParse(data);

            function makeExpectedMessages(d: unknown, path: number[] = []): Message[] {
                if (Array.isArray(d)) {
                    return [
                        { path, message: 'invalid_type' },
                        ...d.flatMap((di, i) => makeExpectedMessages(di, [...path, i])),
                    ];
                }

                return [
                    { path, message: 'invalid_type' },
                    { path, message: 'invalid_type' },
                ];
            }

            if (!result.ok) {
                expect(result.messages()).toEqual(makeExpectedMessages(data));
            } else {
                expect(result.ok).toBeFalsy();
            }
        }),
    );
});

it('rejects unknown keys in recursive nodes', () => {
    type Comment = { body: string; reply?: Comment | undefined };
    const schema: p.Schema<Comment> = p.lazy(() => p.object({ body: p.string(), reply: schema.optional() }));

    expect(schema.safeParse({ body: 'a', reply: { body: 'b' } }).ok).toBe(true);

    const result = schema.safeParse({ body: 'a', reply: { body: 'b', extra: 1 } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
        expect(result.messages()).toEqual([{ path: ['reply', 'extra'], message: 'unrecognized_key' }]);
    }
});

describe('acyclic lazy (forward reference)', () => {
    it('validates exactly like the referenced schema', () => {
        const userSchema = p.object({ name: p.string().min(1), age: p.number().int() });
        const schema = p.object({ author: p.lazy(() => userSchema) });

        expect(schema.safeParse({ author: { name: 'Mei', age: 34 } }).ok).toBe(true);

        const result = schema.safeParse({ author: { name: '', age: 34.5 } });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            const messages = result.messages();
            // Sibling order is uncontracted; assert the set.
            expect(messages.length).toBe(2);
            expect(messages.map((entry) => entry.path)).toContainEqual(['author', 'name']);
            expect(messages.map((entry) => entry.path)).toContainEqual(['author', 'age']);
        }
    });

    it('counts each acyclic lazy boundary against maxDepth, like the runtime chain', () => {
        // Two nested boundaries: the outer crossing is depth 0 -> 1, the inner 1 -> 2; the inner check fires
        // exactly when maxDepth is 1.
        const inner = p.object({ value: p.string() });
        const schema = p.lazy(() => p.object({ child: p.lazy(() => inner) }));
        const input = { child: { value: 'x' } };

        expect(schema.safeParse(input, { maxDepth: 2 }).ok).toBe(true);

        const rejected = schema.safeParse(input, { maxDepth: 1 });
        expect(rejected.ok).toBe(false);
        if (!rejected.ok) {
            const messages = rejected.messages();
            expect(messages.length).toBe(1);
            expect(messages[0].message).toBe('too_deep');
            expect(messages[0].path).toEqual(['child']);
        }
    });

    it('counts a lazy boundary inside a refined array element against maxDepth', () => {
        const leaf = p.lazy(() => p.object({ n: p.number() }));
        const element = p.object({ a: p.string().refine((value) => value.length > 0, { code: 'blank' }), leaf });
        const schema = p.object({ items: p.lazy(() => p.array(element)) });
        const input = { items: [{ a: 'x', leaf: { n: 1 } }] };

        expect(schema.safeParse(input, { maxDepth: 2 }).ok).toBe(true);

        const rejected = schema.safeParse(input, { maxDepth: 1 });
        expect(rejected.ok).toBe(false);
        if (!rejected.ok) {
            expect(rejected.messages()).toEqual([{ path: ['items', 0, 'leaf'], message: 'too_deep' }]);
        }
    });

    it('validates a shared forward reference at every use site', () => {
        const addressSchema = p.object({ city: p.string() });
        const shared = p.lazy(() => addressSchema);
        const schema = p.object({ home: shared, work: shared });

        expect(schema.safeParse({ home: { city: 'Lisboa' }, work: { city: 'Tokyo' } }).ok).toBe(true);

        const result = schema.safeParse({ home: { city: 'Lisboa' }, work: { city: 7 } });
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.messages()).toEqual([{ path: ['work', 'city'], message: 'invalid_type' }]);
        }
    });
});

describe('maxDepth', () => {
    it('rejects data deeper than the default maxDepth', () => {
        const schema: p.Schema<Node> = p.lazy(() => p.object({ children: p.array(schema) }));

        const result = schema.safeParse(buildChain(1001));
        if (!result.ok) {
            const messages = result.messages();
            expect(messages.length).toBe(1);
            expect(messages[0].message).toBe('too_deep');
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('honours a custom maxDepth passed to safeParse', () => {
        const schema: p.Schema<Node> = p.lazy(() => p.object({ children: p.array(schema) }));

        const input = buildChain(5);
        const accepted = schema.safeParse(input, { maxDepth: 5 });
        if (accepted.ok) {
            expect(accepted.value).toBe(input);
        } else {
            expect(accepted.ok).toBeTruthy();
        }

        const result = schema.safeParse(buildChain(6), { maxDepth: 5 });
        if (!result.ok) {
            const messages = result.messages();
            expect(messages.length).toBe(1);
            expect(messages[0].message).toBe('too_deep');
        } else {
            expect(result.ok).toBeFalsy();
        }
    });

    it('lets the same schema use different maxDepth values across calls', () => {
        const schema: p.Schema<Node> = p.lazy(() => p.object({ children: p.array(schema) }));

        const rejected = schema.safeParse(buildChain(11), { maxDepth: 10 });
        if (!rejected.ok) {
            const messages = rejected.messages();
            expect(messages.length).toBe(1);
            expect(messages[0].message).toBe('too_deep');
        } else {
            expect(rejected.ok).toBeFalsy();
        }

        const input = buildChain(11);
        const accepted = schema.safeParse(input, { maxDepth: 11 });
        if (accepted.ok) {
            expect(accepted.value).toBe(input);
        } else {
            expect(accepted.ok).toBeTruthy();
        }
    });

    it('reaches the default maxDepth in a union that contains itself', () => {
        const self: p.Schema<unknown> = p.lazy(() =>
            p.union(
                p.union(self, p.number()),
                p.object({ b: p.object({ a: self }).strip(), c: p.union(self, self, p.string()) }).strip(),
            ),
        );
        const schema = p.object({ a: self }).strip();

        const result = schema.safeParse({ a: 'x' });
        if (!result.ok) {
            expect(result.messages()).toContainEqual({ path: ['a'], message: 'too_deep' });
        } else {
            expect(result.ok).toBeFalsy();
        }
        expect(schema.safeParse({ a: 1 }).ok).toBe(true);
    });

    it('validates deep data in a union of many recursive objects', () => {
        const variant = (tag: number) =>
            p
                .object({
                    type: p.literal(`t${tag}` as never),
                    [`name${tag}`]: p.string(),
                    child: expression.nullable(),
                    rest: p.array(expression),
                })
                .strip();
        const expression: p.Schema<unknown> = p.lazy(() =>
            p.union(variant(0), variant(1), ...Array.from({ length: 30 }, (_, index) => variant(index + 2))),
        );

        let input: unknown = null;
        let output: unknown = null;
        for (let level = 0; level < 400; level++) {
            input = { type: 't31', name31: 'x', child: input, rest: [], extra: true };
            output = { type: 't31', name31: 'x', child: output, rest: [] };
        }
        const result = expression.safeParse(input);
        if (result.ok) {
            expect(result.value).toEqual(output);
        } else {
            expect(result.ok).toBeTruthy();
        }
    });

    it('limits depth, not width', () => {
        type Pair = { left: Pair[]; right: Pair[] };
        const schema: p.Schema<Pair> = p.lazy(() => p.object({ left: p.array(schema), right: p.array(schema) }));

        function buildPair(depth: number): Pair {
            let node: Pair = { left: [], right: [] };
            for (let i = 0; i < depth - 1; i++) {
                node = { left: [node], right: [node] };
            }
            return node;
        }

        const input = buildPair(5);
        const result = schema.safeParse(input, { maxDepth: 5 });
        if (result.ok) {
            expect(result.value).toBe(input);
        } else {
            expect(result.ok).toBeTruthy();
        }
    });

    it('rejects invalid values', () => {
        const schema: p.Schema<Node> = p.lazy(() => p.object({ children: p.array(schema) }));

        expect(() => schema.safeParse({ children: [] }, { maxDepth: Number.NaN })).toThrow();
        expect(() => schema.safeParse({ children: [] }, { maxDepth: -1 })).toThrow();
        expect(() => schema.safeParse({ children: [] }, { maxDepth: 1.5 })).toThrow();
        expect(() => schema.safeParse({ children: [] }, { maxDepth: Number.POSITIVE_INFINITY })).toThrow();
        expect(() => schema.safeParse({ children: [] }, { maxDepth: 0 })).toThrow();
        expect(() => schema.safeParse({ children: [] }, { maxDepth: 1 })).not.toThrow();

        // `parse` validates maxDepth through the same guard as `safeParse`.
        expect(() => schema.parse({ children: [] }, { maxDepth: Number.NaN })).toThrow();
        expect(() => schema.parse({ children: [] }, { maxDepth: 0 })).toThrow();
        expect(() => schema.parse({ children: [] }, { maxDepth: 1 })).not.toThrow();
    });
});

it('parses a lazy schema reached through a strip collection', () => {
    type Node = { name: string; children: Node[] };
    const node: p.Schema<Node> = p.lazy(() => p.object({ name: p.string(), children: p.array(node) }).strip());
    const entry = p.object({ note: p.string().optional(), node }).strip();
    const arraySchema = p.object({ items: p.array(entry) }).strip();
    const recordSchema = p.object({ items: p.record(entry) }).strip();
    const setSchema = p.object({ items: p.set(entry) }).strip();
    const mapSchema = p.object({ items: p.map(p.string(), entry) }).strip();

    fc.assert(
        fc.property(fc.string(), fc.boolean(), (name, dirty) => {
            const value = { node: { name, children: [{ name, children: [] }] } };
            const item = dirty ? { ...value, extra: 1 } : value;

            const fromArray = arraySchema.safeParse({ items: [item] });
            const fromRecord = recordSchema.safeParse({ items: { key: item } });
            const fromSet = setSchema.safeParse({ items: new Set([item]) });
            const fromMap = mapSchema.safeParse({ items: new Map([['key', item]]) });
            if (fromArray.ok && fromRecord.ok && fromSet.ok && fromMap.ok) {
                expect(fromArray.value.items).toEqual([value]);
                expect(fromRecord.value.items).toEqual({ key: value });
                expect([...fromSet.value.items]).toEqual([value]);
                expect([...fromMap.value.items]).toEqual([['key', value]]);
            } else {
                expect([fromArray.ok, fromRecord.ok, fromSet.ok, fromMap.ok]).toEqual([true, true, true, true]);
            }
        }),
    );
});
