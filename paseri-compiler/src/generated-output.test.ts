import * as p from '@paseri/paseri';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import fc from 'fast-check';
import '@paseri/paseri/introspect';
import ts from '@typescript/typescript6';
import { compileIsSync, compileSync, compileThrowingSync } from './aot-shadow.ts';
import { toSource } from './toSource.ts';

// These assert properties of the generated output that the parity harness can't: it transpiles types away (so it
// can't see a bad type annotation), and it calls the runtime before the AOT validator (so it can't see the AOT's
// maxDepth handling — the runtime throws first).

it('emits parameterised Set/Map type annotations so generated modules type-check', () => {
    const setSource = toSource(p.set(p.string().optional().default('x')).toIR(), { name: 'SetWithDefault' });
    expect(setSource.includes('Set<unknown>')).toBe(true);
    expect(/:\s*Set\s*\|/.test(setSource)).toBe(false);

    const mapSource = toSource(p.map(p.string(), p.number().optional().default(0)).toIR(), { name: 'MapWithDefault' });
    expect(mapSource.includes('Map<unknown, unknown>')).toBe(true);
    expect(/:\s*Map\s*\|/.test(mapSource)).toBe(false);
});

it('record-casts the fast-path default-fill clone so generated modules type-check', () => {
    // The fast path clones the value to fill in absent defaults: `const _out = { ...value }`. Spreading the
    // `object`-narrowed value infers type `{}`, so the fill assignment `_out["count"] = ...` is an implicit-any
    // index error (TS7053) in the generated module. The slow path already record-casts its clone; the fast path
    // must too, so the clone is typed `Record<PropertyKey, unknown>` and indexed assignment is valid.
    const source = toSource(p.object({ hello: p.string(), count: p.number().optional().default(0) }).toIR(), {
        name: 'DefaultFill',
    });
    expect(/const _out\d+ = \{ \.\.\.value as Record<PropertyKey, unknown> \}/.test(source)).toBe(true);
});

it('types the hoisted refine predicate const so generated modules type-check', () => {
    // The predicate is hoisted verbatim; without a type annotation on the const, its `(value) =>` param would be an
    // implicit any (TS7006) in the generated module. The annotation gives it the inner output type contextually.
    const source = toSource(
        p
            .number()
            .refine((value) => value > 0, { code: 'x' })
            .toIR(),
        { name: 'R' },
    );
    expect(/const _refine\d+: \(value: number\) => boolean =/.test(source)).toBe(true);
});

it('types the refine before-snapshot const so generated modules type-check', () => {
    // Inside a container element loop, the snapshot const participates in the loop back-edge's narrowing of the
    // issue accumulator it compares against (`_refineBeforeN === _issueM`), so its inferred type is circular —
    // TS7022 in the generated module. An explicit `TreeNode | undefined` annotation breaks the cycle.
    const source = toSource(
        p.object({ tags: p.array(p.string().refine((value) => !value.includes(' '), { code: 'has_space' })) }).toIR(),
        { name: 'ElementRefine' },
    );
    expect(/const _refineBefore\d+: TreeNode \| undefined =/.test(source)).toBe(true);
    expect(/const _refineBefore\d+ =/.test(source)).toBe(false);
});

it('inlines acyclic lazy targets instead of emitting named functions', () => {
    // A forward-reference lazy never recurses, so its target is inlined at the ref site with a statically-known
    // depth — no `_lazy_0` function, no per-call result allocation. The cyclic case below keeps its function.
    const userSchema = p.object({ name: p.string() });
    const acyclicSource = toSource(p.object({ author: p.lazy(() => userSchema) }).toIR(), { name: 'Acyclic' });
    expect(/function _lazy_\d+\(/.test(acyclicSource)).toBe(false);
    expect(acyclicSource.includes('_slowAcyclic')).toBe(true);

    type Node = { next?: Node | undefined };
    const cyclicSchema: p.Schema<Node> = p.lazy(() => p.object({ next: cyclicSchema.optional() }));
    const cyclicSource = toSource(cyclicSchema.toIR(), { name: 'Cyclic' });
    expect(/function _lazy_\d+\(value: unknown, depth: number, maxDepth: number\)/.test(cyclicSource)).toBe(true);
});

it('emits a constant depth boundary check for nested acyclic lazy targets', () => {
    const inner = p.object({ value: p.string() });
    const schema = p.lazy(() => p.object({ child: p.lazy(() => inner) }));
    const source = toSource(schema.toIR(), { name: 'Nested' });
    // The outer boundary is depth 0 (statically dead, omitted); the inner is depth 1.
    expect(source.includes('1 >= maxDepth')).toBe(true);
    expect(source.includes('0 >= maxDepth')).toBe(false);
});

// Not a parity test: the runtime has less stack to spare at this depth.
it('parses a refined recursive object nested almost to the default maxDepth', () => {
    const node: p.Schema<unknown> = p.lazy(() =>
        p
            .object({ child: node.nullable(), a: p.array(node), b: p.array(node), c: p.array(node), d: p.array(node) })
            .strip()
            .refine(() => true, { code: 'never' }),
    );
    let input: unknown = null;
    for (let level = 0; level < 950; level++) {
        input = { child: input, a: [], b: [], c: [], d: [], extra: true };
    }

    expect(compileSync(node)?.(input).ok).toBe(true);
    expect(compileIsSync(node)?.(input)).toBe(true);
});

it('keeps refine params that have the names of generated variables', () => {
    const names = ['_hasModification', '_seen_child', '_seen_id'].flatMap((name) =>
        Array.from({ length: 20 }, (_, index) => `${name}${index}`),
    );
    const params = Object.fromEntries(names.map((name) => [name, 1]));
    const node: p.Schema<unknown> = p.lazy(() =>
        p
            .object({
                id: p.string().refine((id) => id !== 'bad', { code: 'bad_id', params }),
                child: p.array(node),
            })
            .strip(),
    );
    const safeParse = compileSync(node);

    expect(safeParse?.({ id: 'good', child: [{ id: 'good', child: [] }] }).ok).toBe(true);
    expect(safeParse?.({ id: 'good', child: [{ id: 'bad', child: [] }] }).ok).toBe(false);
});

// The generator draws few members and elements, so it does not reach checks of this length.
it('compiles a long literal union and a long tuple in a recursive object', () => {
    const length = 1600;
    const [first, second, ...others] = Array.from({ length }, (_, index) => p.literal(`icon${index}` as never));
    const node: p.Schema<unknown> = p.lazy(() =>
        p.object({
            icon: p.union(first, second, ...others),
            row: p.tuple(p.number(), ...Array.from({ length: length - 1 }, () => p.number())),
            child: node.nullable(),
        }),
    );
    const row = Array.from({ length }, (_, index) => index);
    const safeParse = compileSync(node);

    expect(safeParse?.({ icon: `icon${length - 1}`, row, child: { icon: 'icon0', row, child: null } }).ok).toBe(true);
    expect(safeParse?.({ icon: `icon${length}`, row, child: null }).ok).toBe(false);
    expect(safeParse?.({ icon: 'icon0', row: [...row.slice(1), 'x'], child: null }).ok).toBe(false);
});

it('rejects a missing field in a recursive object if another field has the same name plus a digit', () => {
    // The generated names end in a counter, so a clash depends on the number of fields between the two.
    for (let between = 0; between < 25; between++) {
        const names = ['a1', ...Array.from({ length: between }, (_, index) => `other${index}x`), 'a'];
        const node: p.Schema<unknown> = p.lazy(() =>
            p
                .object({
                    ...Object.fromEntries(names.map((name) => [name, p.string()])),
                    child: node.nullable(),
                })
                .strip(),
        );
        const validate = compileSync(node);
        const input = { ...Object.fromEntries(names.map((name) => [name, 'value'])), child: null };
        const { a: _a, ...withoutA } = { a: undefined, ...input };
        const { a1: _a1, ...withoutA1 } = { a1: undefined, ...input };

        expect(validate?.(input).ok).toBe(true);
        expect(validate?.(withoutA).ok).toBe(false);
        expect(validate?.(withoutA1).ok).toBe(false);
    }
});

describe('a recursive object with many fields', () => {
    const fields = <Value>(count: number, value: () => Value): Record<string, Value> =>
        Object.fromEntries(Array.from({ length: count }, (_, index) => [`field${index}`, value()]));
    const kinds: Record<string, readonly [(node: p.Schema<unknown>) => p.Schema<unknown>, () => unknown]> = {
        array: [(node) => p.array(node), () => []],
        chain: [() => p.string().chain(p.string(), (value) => p.ok(value)), () => 'value'],
        date: [() => p.date().min(new Date(0)), () => new Date(1)],
        map: [(node) => p.map(p.string(), node), () => new Map()],
        nullable: [(node) => node.nullable(), () => null],
        object: [() => p.object({ id: p.number() }).strip(), () => ({ id: 1, extra: true })],
        optional: [() => p.string().optional(), () => 'value'],
        plainDate: [
            () => p.plainDate().min(Temporal.PlainDate.from('2020-01-01')),
            () => Temporal.PlainDate.from('2021-01-01'),
        ],
        record: [(node) => p.record(node), () => ({})],
        set: [(node) => p.set(node), () => new Set()],
        tuple: [(node) => p.tuple(node.nullable(), p.number()), () => [null, 1]],
        union: [() => p.union(p.object({ id: p.number() }).strip(), p.string()), () => ({ id: 1, extra: true })],
    };
    /** The number of variables in the recursive function that has the most. */
    const countLocals = (source: string): number => {
        const count = (node: ts.Node): number => {
            let total = ts.isVariableDeclaration(node) ? 1 : 0;
            ts.forEachChild(node, (child) => {
                total += count(child);
            });
            return total;
        };
        const { statements } = ts.createSourceFile('generated.ts', source, ts.ScriptTarget.Latest);
        const recursive = statements.filter(
            (statement) => ts.isFunctionDeclaration(statement) && /_lazy_|_shapeUnion/.test(statement.name?.text ?? ''),
        );
        expect(recursive.length).toBeGreaterThan(0);
        return Math.max(...recursive.map(count));
    };

    for (const mode of ['strip', 'strict']) {
        for (const [kind, [fieldSchema, fieldValue]] of Object.entries(kinds)) {
            const build = (count: number): p.Schema<unknown> => {
                const node: p.Schema<unknown> = p.lazy(() => {
                    const object = p.object({ ...fields(count, () => fieldSchema(node)), child: node.nullable() });
                    return mode === 'strip' ? object.strip() : object;
                });
                return node;
            };

            it(`parses and rejects a deep ${mode} object with ${kind} fields`, () => {
                const siblings = { ...fields(50, fieldValue), ...(mode === 'strip' && { extra: true }) };
                const nest = (innermost: unknown): unknown => {
                    let input = innermost;
                    for (let level = 0; level < 700; level++) {
                        input = { ...siblings, child: input };
                    }
                    return input;
                };
                const node = build(50);

                expect(compileSync(node)?.(nest(null)).ok).toBe(true);
                expect(compileSync(node)?.(nest('invalid')).ok).toBe(false);
                expect(compileIsSync(node)?.(nest(null))).toBe(true);
                expect(compileIsSync(node)?.(nest('invalid'))).toBe(false);
            });

            // Reads the generated code, because a program cannot measure its own stack. V8 reserves stack space for
            // every variable at each level of recursion.
            it(`adds one variable for 30 flags, not for each field, in a ${mode} object with ${kind} fields`, () => {
                const few = countLocals(toSource(build(10).toIR(), { name: 'Few' }));
                const many = countLocals(toSource(build(100).toIR(), { name: 'Many' }));

                expect(many - few).toBeLessThanOrEqual(Math.ceil(100 / 30));
            });
        }

        it(`adds one variable for 30 flags, not for each item, in a ${mode} object with a long tuple`, () => {
            const build = (length: number): p.Schema<unknown> => {
                const node: p.Schema<unknown> = p.lazy(() => {
                    const items = Array.from({ length: length - 1 }, () => node.nullable());
                    const object = p.object({ items: p.tuple(node.nullable(), ...items), child: node.nullable() });
                    return mode === 'strip' ? object.strip() : object;
                });
                return node;
            };
            const few = countLocals(toSource(build(10).toIR(), { name: 'Few' }));
            const many = countLocals(toSource(build(100).toIR(), { name: 'Many' }));

            expect(many - few).toBeLessThanOrEqual(Math.ceil(100 / 30));
        });
    }

    it('adds no variable for each member of a union in the object', () => {
        const build = (length: number): p.Schema<unknown> => {
            const member = (index: number) =>
                p.object({ [`only${index}`]: p.array(p.object({ id: p.number() }).strip()), child: node.nullable() });
            const node: p.Schema<unknown> = p.lazy(() => {
                const others = Array.from({ length: length - 2 }, (_, index) => member(index + 2));
                return p.object({ value: p.union(member(0), member(1), ...others) }).strip();
            });
            return node;
        };
        const few = countLocals(toSource(build(10).toIR(), { name: 'Few' }));
        const many = countLocals(toSource(build(100).toIR(), { name: 'Many' }));

        expect(many).toBe(few);
    });
});

it('emits a recursive shape fast path for lazy schemas', () => {
    type Comment = { body: string; reply?: Comment | undefined };
    const schema: p.Schema<Comment> = p.lazy(() => p.object({ body: p.string(), reply: schema.optional() }));
    const source = toSource(p.object({ pinned: schema }).toIR(), { name: 'Thread' });
    expect(/function _shapeLazy\d+\(value: unknown, depth: number, maxDepth: number\): boolean/.test(source)).toBe(
        true,
    );
    expect(source.includes('_slowThread')).toBe(true);
});

it('emits a shape fast path for containers of strict objects', () => {
    // The element object's strict-extras level can't aggregate into the entry's statement-form count pass, so it
    // folds into the element shape as a hoisted key-count helper instead of bailing the whole fast path.
    const source = toSource(p.object({ items: p.array(p.object({ id: p.number() })) }).toIR(), { name: 'List' });
    expect(/function _extrasOk\d+/.test(source)).toBe(true);
    expect(source.includes('_slowList')).toBe(true);
});

it('discards ref shape helpers when the lazy target is unshapeable', () => {
    // The chain inside the recursive target has no shape form, so the ref helper's generation fails midway. The
    // partially built helpers must be discarded — a leftover declaration could reference a recursive identifier
    // that is never emitted — and the schema must still compile via the accumulate path.
    type Node = { id: number; child?: Node | undefined };
    // Capture-free chain callback (no closed-over identifiers), so the schema still compiles via the accumulate path.
    const schema: p.Schema<Node> = p.lazy(() =>
        p.object({
            id: p.string().chain(p.number(), (value) => ({ ok: true, value: Number(value) })),
            child: schema.optional(),
        }),
    );
    const source = toSource(p.object({ root: schema }).toIR(), { name: 'Unshapeable' });
    expect(source.includes('_shapeLazy')).toBe(false);
    const validator = compileSync(schema as p.Schema<unknown>);
    expect(validator).not.toBe(null);
    if (validator === null) {
        return;
    }
    const result = validator({ id: '3', child: { id: '4' } });
    expect(result.ok).toBe(true);
});

it('emits no dead shape helpers when the entry is unshapeable', () => {
    // The chain field makes the whole entry unshapeable, so the attempt bails AFTER the array field's shape walk
    // would have hoisted its element helper; the transactional rollback must discard it rather than leave a dead
    // module-scope function.
    const schema = p.object({
        items: p.array(p.string()),
        id: p.string().chain(p.number(), (value) => ({ ok: true, value: Number(value) })),
    });
    const source = toSource(schema.toIR(), { name: 'Bailed' });
    expect(source.includes('_shapeArray')).toBe(false);
});

it('emits a boolean pre-check ahead of the union try-each so clean matches skip the issue machinery', () => {
    // The chain field keeps the object off the shape fast path, so the union runs in accumulate form — which
    // previously allocated per-member issue nodes even when a later member matched. A mixed literal/primitive
    // union (not all-literal, so it stays off the Set.has path) exercises the pre-check.
    const schema = p.object({
        role: p.union(p.literal('admin'), p.number()),
        id: p.string().chain(p.number(), (value) => ({ ok: true, value: Number(value) })),
    });
    const source = toSource(schema.toIR(), { name: 'Pre' });
    expect(
        /if \(!\(_value\d+ === "admin" \|\| typeof _value\d+ === "number" && !\(Number\.isNaN\(_value\d+\)\)\)\)/.test(
            source,
        ),
    ).toBe(true);
});

it('emits an enum-style Set.has membership test for an all-literal union, converging with the runtime', () => {
    // Every member is a bare literal, so the union reduces to the same `Set.has` check the runtime takes — a single
    // `invalid_enum_value` leaf instead of the try-each form's per-member `invalid_value` tree.
    const schema = p.union(p.literal('admin'), p.literal('user'), p.literal('guest'));
    const source = toSource(schema.toIR(), { name: 'Roles' });
    expect(source.includes('new Set<unknown>(["admin", "user", "guest"])')).toBe(true);
    expect(/\.has\(value\)/.test(source)).toBe(true);
    expect(source.includes('INVALID_ENUM_VALUE')).toBe(true);
    // The try-each member-scan machinery must not be emitted.
    expect(source.includes('_success')).toBe(false);
});

it('boxes success once — in the safeParse wrapper, not the shared validator (undefined sentinel)', () => {
    // The shared `_validate`/`_slow` return `undefined` on passthrough success (the InternalParseResult sentinel);
    // only the thin `safeParse` wrapper builds the `{ ok, value }` box. A non-transform schema therefore boxes once.
    const source = toSource(p.object({ hello: p.string() }).toIR(), { name: 'Single' });
    const successBoxes = source.match(/return \{ ok: true as const/g) ?? [];
    expect(successBoxes.length).toBe(1);
});

it('throws on an invalid maxDepth, matching the runtime', () => {
    type Node = { children: Node[] };
    const schema: p.Schema<Node> = p.lazy(() => p.object({ children: p.array(schema) }));
    const validator = compileSync(schema as p.Schema<unknown>);
    expect(validator).not.toBe(null);
    if (validator === null) {
        return;
    }
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => validator({ children: [] }, { maxDepth: bad })).toThrow('maxDepth must be a positive integer.');
    }
    const result = validator({ children: [] }, { maxDepth: 5 });
    expect(result.ok).toBe(true);
});

it('throws on an invalid maxDepth for a non-recursive schema too, matching the runtime', () => {
    // A non-recursive schema never reads maxDepth for depth, but the runtime safeParse/parse still validates the
    // option, so the generated surface must reject it identically rather than silently accepting it.
    const validator = compileSync(p.string() as p.Schema<unknown>);
    expect(validator).not.toBe(null);
    if (validator === null) {
        return;
    }
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => validator('x', { maxDepth: bad })).toThrow('maxDepth must be a positive integer.');
    }
    expect(validator('x', { maxDepth: 5 }).ok).toBe(true);
});

describe('an object that parses to its input', () => {
    const shape = { id: p.number(), tags: p.array(p.string()), nested: p.object({ name: p.string() }).strict() };
    // A second copy of the checks does not change the results. Only the generated code shows it.
    const delegate = 'return _isObj(value, options) ? undefined : _slowObj(value, options);';

    for (const mode of ['strict', 'passthrough'] as const) {
        const schema = p.object(shape)[mode]();

        it(`checks the shape once, in is, for ${mode}`, () => {
            expect(toSource(schema.toIR(), { name: 'Obj' })).toContain(delegate);
        });

        it(`throws on an invalid maxDepth for ${mode}`, () => {
            const validator = compileSync(schema);
            expect(validator).not.toBe(null);
            if (validator === null) {
                return;
            }
            const valid = { id: 1, tags: ['a'], nested: { name: 'b' } };
            for (const input of [valid, { ...valid, id: 'no' }]) {
                for (const maxDepth of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5]) {
                    expect(() => validator(input, { maxDepth })).toThrow('maxDepth must be a positive integer.');
                }
            }
        });
    }

    it('keeps its own check when parsing changes the value', () => {
        const stripped = p.object({ id: p.number() }).strip();
        expect(toSource(stripped.toIR(), { name: 'Obj' })).not.toContain(delegate);
        expect(compileSync(stripped)?.({ id: 1, extra: 2 })).toEqual({ ok: true, value: { id: 1 } });
    });
});

it('exposes is on the compiled object', () => {
    const source = toSource(p.object({ a: p.string() }).toIR(), { name: 'X' });
    expect(source).toContain('function _isX(');
    expect(source).toContain('is: _isX');
});

it('emits a fail-fast is entry for a leaf schema', () => {
    const source = toSource(p.string().min(2).toIR(), { name: 'X' });
    expect(source).toContain('function _isX(');
    // `_isX` is the last function: `_schema` follows it and its `~standard` calls `_validateX`, so the slice ends at
    // the function's own closing brace rather than at the next `function `.
    const start = source.indexOf('function _isX(');
    const isEntry = source.slice(start, source.indexOf('\n}\n', start));
    expect(isEntry).toContain('return false');
    expect(isEntry).not.toContain('addIssue');
    expect(isEntry).not.toContain('_validateX');
});

it('emits a fail-fast is entry through a refine', () => {
    const source = toSource(
        p
            .array(p.number())
            .refine((items) => items.length > 0, { code: 'empty' })
            .toIR(),
        { name: 'X' },
    );
    expect(source).toContain('function _isX(');
    const start = source.indexOf('function _isX(');
    const isEntry = source.slice(start, source.indexOf('\n}\n', start));
    expect(isEntry).toContain('return false');
    expect(isEntry).not.toContain('addIssue');
    expect(isEntry).not.toContain('_validateX');
});

it('throws on an invalid maxDepth from the compiled is, matching the runtime', () => {
    const compiledIs = compileIsSync(p.string() as p.Schema<unknown>);
    expect(compiledIs).not.toBe(null);
    if (compiledIs === null) {
        return;
    }
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => compiledIs('x', { maxDepth: bad })).toThrow('maxDepth must be a positive integer.');
    }
    expect(compiledIs('x', { maxDepth: 5 })).toBe(true);
});

it('emits a throwing `parse` entry mirroring the runtime: bare value on success, PaseriError on failure', () => {
    const schema = p.object({ hello: p.string() });
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    // Success returns the bare value, not a `ParseResult` wrapper.
    expect(parse({ hello: 'world' })).toEqual({ hello: 'world' });

    // Failure throws, and the thrown error must match what the runtime's own throwing `parse` produces — the oracle
    // is the runtime contract, not the generated code. (`schema.parse` calls `_parse` directly, so it isn't routed
    // through the parity-patched `safeParse`.)
    let generatedError: unknown;
    try {
        parse({ hello: 123 });
    } catch (error) {
        generatedError = error;
    }
    let runtimeError: unknown;
    try {
        schema.parse({ hello: 123 });
    } catch (error) {
        runtimeError = error;
    }
    expect(generatedError).toBeInstanceOf(p.PaseriError);
    expect((generatedError as p.PaseriError).messages()).toEqual((runtimeError as p.PaseriError).messages());
});

it('emits a direct strip parse entry and preserves parse errors through the slow fallback', () => {
    const schema = p
        .object({
            hello: p.string(),
            tags: p.array(p.string()),
            note: p.string().optional(),
            nested: p.object({ count: p.number(), label: p.string() }).strip(),
        })
        .strip();
    const source = toSource(schema.toIR(), { name: 'StripDirect' });
    expect(source).toContain('function _directParseStripDirect(');
    expect(source).toContain('const direct = _directParseStripDirect(value, options);');

    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    const input = { hello: 'world', tags: ['a'], note: 'n', nested: { count: 1, label: 'l', extra: 2 }, extra: 3 };
    const parsed = parse(input);
    expect(parsed).toEqual({ hello: 'world', tags: ['a'], note: 'n', nested: { count: 1, label: 'l' } });
    expect(parsed).not.toBe(input);
    expect(parse({ hello: 'world', tags: ['a'], nested: { count: 1, label: 'l' } })).toEqual({
        hello: 'world',
        tags: ['a'],
        nested: { count: 1, label: 'l' },
    });

    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => parse(input, { maxDepth: bad })).toThrow('maxDepth must be a positive integer.');
    }

    let generatedError: unknown;
    try {
        parse({ hello: 123, tags: ['a'], nested: { count: 1, label: 'l' } });
    } catch (error) {
        generatedError = error;
    }
    let runtimeError: unknown;
    try {
        schema.parse({ hello: 123, tags: ['a'], nested: { count: 1, label: 'l' } });
    } catch (error) {
        runtimeError = error;
    }
    expect(generatedError).toBeInstanceOf(p.PaseriError);
    expect((generatedError as p.PaseriError).messages()).toEqual((runtimeError as p.PaseriError).messages());
});

it('applies strip defaults on the direct parse path', () => {
    const schema = p.object({ id: p.number(), label: p.string().optional().default('x') }).strip();
    const source = toSource(schema.toIR(), { name: 'StripDefault' });
    expect(source).toContain('function _directParseStripDefault(');
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    expect(parse({ id: 1, extra: true })).toEqual({ id: 1, label: 'x' });
    expect(parse({ id: 1, label: 'y' })).toEqual({ id: 1, label: 'y' });
    expect(() => parse({ id: 'x' })).toThrow(p.PaseriError);
});

it('emits direct parse through strip arrays and drops nested extras', () => {
    const schema = p.object({ items: p.array(p.object({ id: p.number(), label: p.string() }).strip()) }).strip();
    const source = toSource(schema.toIR(), { name: 'StripArray' });
    expect(source).toContain('function _directParseStripArray(');

    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    const input = { items: [{ id: 1, label: 'a', extra: 2 }], extra: 3 };
    expect(parse(input)).toEqual({ items: [{ id: 1, label: 'a' }] });
    expect(parse(input)).not.toBe(input);
    expect(() => parse({ items: [{ id: 'x', label: 'a' }] })).toThrow(p.PaseriError);
});

it('emits direct parse through strip tuples and drops nested extras', () => {
    const schema = p
        .object({
            pair: p.tuple(
                p.object({ id: p.number(), label: p.string() }).strip(),
                p.object({ code: p.string() }).strip(),
            ),
        })
        .strip();
    const source = toSource(schema.toIR(), { name: 'StripTuple' });
    expect(source).toContain('function _directParseStripTuple(');

    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    const input = {
        pair: [
            { id: 1, label: 'a', extra: 2 },
            { code: 'c', extra: 3 },
        ],
        extra: 4,
    };
    expect(parse(input)).toEqual({ pair: [{ id: 1, label: 'a' }, { code: 'c' }] });
    expect(parse(input)).not.toBe(input);
    expect(() => parse({ pair: [{ id: 'x', label: 'a' }, { code: 'c' }] })).toThrow(p.PaseriError);
});

it('emits direct parse through strip records, drops nested extras, and preserves input', () => {
    const schema = p.object({ map: p.record(p.object({ id: p.number(), label: p.string() }).strip()) }).strip();
    const source = toSource(schema.toIR(), { name: 'StripRecord' });
    expect(source).toContain('function _directParseStripRecord(');

    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    const entry = { id: 1, label: 'a', extra: 2 };
    const map = { a: entry };
    const input = { map, extra: 3 };
    Object.freeze(entry);
    Object.freeze(map);
    Object.freeze(input);
    expect(parse(input)).toEqual({ map: { a: { id: 1, label: 'a' } } });
    expect(parse(input)).not.toBe(input);
    expect(entry).toEqual({ id: 1, label: 'a', extra: 2 });

    const protoInput = JSON.parse('{"map":{"__proto__":{"id":1,"label":"a","extra":1}}}') as Record<string, unknown>;
    const parsed = parse(protoInput) as { map: Record<string, unknown> };
    expect(Object.hasOwn(parsed.map, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(parsed.map)).toBe(Object.prototype);
    expect(() => parse({ map: { a: { id: 'x', label: 'a' } } })).toThrow(p.PaseriError);
});

it('keeps every entry of a record nested in a strip container on the direct parse path', () => {
    const schema = p.object({ groups: p.array(p.record(p.object({ id: p.number() }).strip())) }).strip();
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }

    fc.assert(
        fc.property(
            fc.array(
                fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.record({ id: fc.integer(), dirty: fc.boolean() })),
            ),
            (groups) => {
                const input = {
                    groups: groups.map((group) =>
                        Object.fromEntries(
                            Object.entries(group).map(([key, { id, dirty }]) => [
                                key,
                                dirty ? { id, extra: true } : { id },
                            ]),
                        ),
                    ),
                };
                const expected = {
                    groups: groups.map((group) =>
                        Object.fromEntries(Object.entries(group).map(([key, { id }]) => [key, { id }])),
                    ),
                };

                expect(parse(input)).toEqual(expected);
            },
        ),
    );
});

it('parses a lazy schema reached through a strip collection on the direct parse path', () => {
    type Node = { name: string; children: Node[] };
    const node: p.Schema<Node> = p.lazy(() => p.object({ name: p.string(), children: p.array(node) }).strip());
    const entry = p.object({ note: p.string().optional(), node }).strip();
    const value = { node: { name: 'a', children: [{ name: 'b', children: [] }] } };
    const item = { ...value, extra: 1 };
    const cases: [p.Schema<unknown>, unknown, (output: unknown) => unknown, unknown][] = [
        [p.object({ items: p.array(entry) }).strip(), { items: [item] }, (output) => output, { items: [value] }],
        [
            p.object({ items: p.record(entry) }).strip(),
            { items: { key: item } },
            (output) => output,
            { items: { key: value } },
        ],
        [
            p.object({ items: p.set(entry) }).strip(),
            { items: new Set([item]) },
            (output) => [...(output as { items: Set<unknown> }).items],
            [value],
        ],
        [
            p.object({ items: p.map(p.string(), entry) }).strip(),
            { items: new Map([['key', item]]) },
            (output) => [...(output as { items: Map<string, unknown> }).items],
            [['key', value]],
        ],
    ];
    for (const [schema, input, view, expected] of cases) {
        const parse = compileThrowingSync(schema);
        expect(parse).not.toBe(null);
        if (parse === null) {
            return;
        }
        expect(view(parse(input))).toEqual(expected);
    }
});

it('takes the first matching union member when it fills a default on the direct parse path', () => {
    const schema = p
        .object({
            choice: p.union(
                p.object({ a: p.string(), b: p.string().optional().default('x') }).strip(),
                p.object({ a: p.string() }).strip(),
            ),
        })
        .strip();
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    expect(parse({ choice: { a: 'hi' } })).toEqual({ choice: { a: 'hi', b: 'x' } });
});

it('runs a refine as often on the direct parse path as safeParse does', () => {
    // A spy can't be compiled, so the predicate calls one the input carries. `parse` is `safeParse` that throws, so the
    // two run the predicate the same number of times.
    type Tracked = { track: (value: unknown) => boolean };
    const track = spy((_value: unknown): boolean => false);
    const schema = p
        .object({
            refined: p.object({ track: p.unknown() }).refine((value) => (value as Tracked).track(value), {
                code: 'custom',
            }),
            note: p.string().optional().default('x'),
        })
        .strip();
    const safeParse = compileSync(schema as p.Schema<unknown>);
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(safeParse).not.toBe(null);
    expect(parse).not.toBe(null);
    if (safeParse === null || parse === null) {
        return;
    }
    const input = { refined: { track } };
    expect(safeParse(input).ok).toBe(false);
    const safeParseCalls = track.calls.length;
    expect(() => parse(input)).toThrow(p.PaseriError);
    assertSpyCalls(track, safeParseCalls * 2);
});

it('keeps the symbol keys of a stripped record on both compiled paths', () => {
    // The parity harness compares values without symbol keys, so the compiled safeParse is checked here too.
    const marker = Symbol('marker');
    const member = p.object({ id: p.number() }).strip();
    const cases: [p.Schema<unknown>, unknown][] = [
        [p.object({ rec: p.record(member) }).strip(), { rec: { a: { id: 1, extra: 1 }, [marker]: 5 } }],
        [
            p.object({ rec: p.record(p.record(member)) }).strip(),
            { rec: { group: { a: { id: 1, extra: 1 } }, [marker]: 5 } },
        ],
    ];
    for (const [schema, input] of cases) {
        const safeParse = compileSync(schema);
        const parse = compileThrowingSync(schema);
        expect(safeParse).not.toBe(null);
        expect(parse).not.toBe(null);
        if (safeParse === null || parse === null) {
            return;
        }
        const result = safeParse(input);
        expect(result.ok && Reflect.get((result.value as { rec: object }).rec, marker)).toBe(5);
        expect(Reflect.get((parse(input) as { rec: object }).rec, marker)).toBe(5);
    }
});

it('keeps an Array subclass for strip arrays and tuples on both compiled paths', () => {
    // The parity harness compares values without their prototypes, so the compiled safeParse is checked here too.
    class Items extends Array<unknown> {}
    const member = p.object({ id: p.number(), note: p.string().optional() }).strip();
    const cases: [p.Schema<unknown>, unknown, (output: unknown) => unknown][] = [
        [
            p.object({ items: p.array(member) }).strip(),
            { items: Items.from([{ id: 1, extra: 1 }]) },
            (output) => (output as { items: unknown }).items,
        ],
        [
            p.object({ pair: p.tuple(member, p.string()) }).strip(),
            { pair: Items.from([{ id: 1, extra: 1 }, 'x']) },
            (output) => (output as { pair: unknown }).pair,
        ],
        [p.tuple(member, p.string()), Items.from([{ id: 1, extra: 1 }, 'x']), (output) => output],
    ];
    for (const [schema, input, view] of cases) {
        const safeParse = compileSync(schema);
        const parse = compileThrowingSync(schema);
        expect(safeParse).not.toBe(null);
        expect(parse).not.toBe(null);
        if (safeParse === null || parse === null) {
            return;
        }
        const result = safeParse(input);
        expect(result.ok && view(result.value)).toBeInstanceOf(Items);
        expect(view(parse(input))).toBeInstanceOf(Items);
    }
});

it('returns a nested Set or Map of the runtime class on both compiled paths', () => {
    // The parity harness compares values without their prototypes, so both compiled paths are checked here.
    class Tags extends Set<unknown> {}
    class Lookup extends Map<unknown, unknown> {}
    const member = p.object({ id: p.number() }).strip();
    const cases: [p.Schema<unknown>, (entry: object) => unknown][] = [
        [p.object({ groups: p.array(p.set(member)) }).strip(), (entry) => ({ groups: [new Tags([entry])] })],
        [
            p.object({ groups: p.array(p.map(p.string(), member)) }).strip(),
            (entry) => ({ groups: [new Lookup([['a', entry]])] }),
        ],
    ];
    const container = (output: unknown): unknown => (output as { groups: unknown[] }).groups[0];
    for (const [schema, build] of cases) {
        const safeParse = compileSync(schema);
        const parse = compileThrowingSync(schema);
        expect(safeParse).not.toBe(null);
        expect(parse).not.toBe(null);
        if (safeParse === null || parse === null) {
            return;
        }
        const is = compileIsSync(schema);
        expect(is).not.toBe(null);
        for (const entry of [{ id: 1 }, { id: 1, extra: 1 }]) {
            expect(is?.(build(entry))).toBe(true);
            const expected = (container(schema.parse(build(entry))) as object).constructor;
            const result = safeParse(build(entry));
            expect(result.ok && (container(result.value) as object).constructor).toBe(expected);
            expect((container(parse(build(entry))) as object).constructor).toBe(expected);
        }
    }
});

it('emits direct parse through strip sets and maps and preserves input', () => {
    const setSchema = p.object({ values: p.set(p.object({ id: p.number(), label: p.string() }).strip()) }).strip();
    expect(toSource(setSchema.toIR(), { name: 'StripSet' })).toContain('function _directParseStripSet(');
    const parseSet = compileThrowingSync(setSchema as p.Schema<unknown>);
    expect(parseSet).not.toBe(null);
    if (parseSet === null) {
        return;
    }
    const setEntry = { id: 1, label: 'a', extra: 2 };
    const values = new Set([setEntry]);
    const setInput = { values, extra: 3 };
    Object.freeze(setEntry);
    Object.freeze(values);
    Object.freeze(setInput);
    const parsedSet = parseSet(setInput) as { values: Set<{ id: number; label: string }> };
    expect([...parsedSet.values]).toEqual([{ id: 1, label: 'a' }]);
    expect(parsedSet).not.toBe(setInput);
    expect([...values][0]).toEqual({ id: 1, label: 'a', extra: 2 });

    const mapSchema = p
        .object({ table: p.map(p.string(), p.object({ id: p.number(), label: p.string() }).strip()) })
        .strip();
    expect(toSource(mapSchema.toIR(), { name: 'StripMap' })).toContain('function _directParseStripMap(');
    const parseMap = compileThrowingSync(mapSchema as p.Schema<unknown>);
    expect(parseMap).not.toBe(null);
    if (parseMap === null) {
        return;
    }
    const mapEntry = { id: 1, label: 'x', extra: 2 };
    const table = new Map([['a', mapEntry]]);
    const mapInput = { table, extra: 3 };
    Object.freeze(mapEntry);
    Object.freeze(table);
    Object.freeze(mapInput);
    const parsedMap = parseMap(mapInput) as { table: Map<string, { id: number; label: string }> };
    expect([...parsedMap.table]).toEqual([['a', { id: 1, label: 'x' }]]);
    expect(parsedMap).not.toBe(mapInput);
    expect([...table.values()][0]).toEqual({ id: 1, label: 'x', extra: 2 });

    expect(() => parseSet({ values: new Set([{ id: 'x', label: 'a' }]) })).toThrow(p.PaseriError);
    expect(() => parseMap({ table: new Map([['a', { id: 'x', label: 'a' }]]) })).toThrow(p.PaseriError);
});

it('emits direct parse through strip unions and drops nested extras', () => {
    const schema = p
        .object({
            choice: p.union(
                p.object({ id: p.number(), label: p.string() }).strip(),
                p.object({ code: p.string(), active: p.boolean() }).strip(),
            ),
            total: p.number(),
        })
        .strip();
    expect(toSource(schema.toIR(), { name: 'StripUnion' })).toContain('function _directParseStripUnion(');
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    const firstEntry = { id: 1, label: 'a', extra: 2 };
    const firstInput = { choice: firstEntry, total: 2, extra: 3 };
    Object.freeze(firstEntry);
    Object.freeze(firstInput);
    expect(parse(firstInput)).toEqual({ choice: { id: 1, label: 'a' }, total: 2 });
    expect(parse(firstInput)).not.toBe(firstInput);
    expect(firstEntry).toEqual({ id: 1, label: 'a', extra: 2 });
    expect(parse({ choice: { code: 'c', active: true, extra: 1 }, total: 2, extra: 3 })).toEqual({
        choice: { code: 'c', active: true },
        total: 2,
    });
    expect(() => parse({ choice: { id: 'x', label: 'a' }, total: 2 })).toThrow(p.PaseriError);
});

it('emits direct parse through optional strip fields in arrays and nested objects', () => {
    const schema = p
        .object({
            items: p.array(p.object({ id: p.number(), note: p.string().optional() }).strip()),
            total: p.number(),
        })
        .strip();
    expect(toSource(schema.toIR(), { name: 'StripOptionalArray' })).toContain(
        'function _directParseStripOptionalArray(',
    );
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    const first = { id: 1, note: 'a', extra: 1 };
    const second = { id: 2, extra: 2 };
    const input = { items: [first, second], total: 3, extra: 4 };
    Object.freeze(first);
    Object.freeze(second);
    Object.freeze(input);
    expect(parse(input)).toEqual({ items: [{ id: 1, note: 'a' }, { id: 2 }], total: 3 });
    expect(parse(input)).not.toBe(input);
    expect(first).toEqual({ id: 1, note: 'a', extra: 1 });
    expect(second).toEqual({ id: 2, extra: 2 });
    expect(() => parse({ items: [{ id: 'x' }], total: 3 })).toThrow(p.PaseriError);
});

it('emits direct parse for a root strip tuple and preserves clean input', () => {
    const schema = p.tuple(
        p.object({ id: p.number(), label: p.string() }).strip(),
        p.object({ code: p.string() }).strip(),
    );
    expect(toSource(schema.toIR(), { name: 'RootStripTuple' })).toContain('function _directParseRootStripTuple(');
    const parse = compileThrowingSync(schema as p.Schema<unknown>);
    expect(parse).not.toBe(null);
    if (parse === null) {
        return;
    }
    const clean = [{ id: 1, label: 'a' }, { code: 'c' }];
    expect(parse(clean)).toBe(clean);
    const input = [
        { id: 1, label: 'a', extra: 2 },
        { code: 'c', extra: 3 },
    ];
    expect(parse(input)).toEqual([{ id: 1, label: 'a' }, { code: 'c' }]);
    expect(parse(input)).not.toBe(input);
    expect(() => parse([{ id: 'x', label: 'a' }, { code: 'c' }])).toThrow(p.PaseriError);
});

it('does not emit a direct parse entry for passthrough or strict roots', () => {
    const passthroughSource = toSource(p.object({ hello: p.string() }).toIR(), { name: 'Pass' });
    expect(passthroughSource).not.toContain('_directParsePass');
    const strictSource = toSource(p.object({ hello: p.string() }).strict().toIR(), { name: 'Strict' });
    expect(strictSource).not.toContain('_directParseStrict');
});

it('deduplicates an identical temporal bound across min and max', () => {
    const bound = Temporal.PlainDate.from('2020-01-01');
    const source = toSource(p.plainDate().min(bound).max(bound).toIR(), { name: 'Bounds' });
    const boundConsts = source.match(/const _bound\d+ =/g) ?? [];
    expect(boundConsts.length).toBe(1);
});

it('returns the same reference for the same input after a call that strips another union', () => {
    const inner = p.object({ x: p.string() }).strip();
    const other = p.object({ y: p.number() });
    const choice = p.union(p.object({ list: p.array(inner) }), p.object({ list: p.array(other) }));
    const validate = compileSync(
        p
            .object({
                entries: p.record(p.object({ choice, inner }).strip()),
                last: p.union(p.array(inner), p.array(other.strip())).nullable(),
            })
            .strip(),
    );
    if (validate === null) {
        throw new Error('expected the schema to compile');
    }
    const clean = { entries: { key: { choice: { list: [{ y: 1 }] }, inner: { x: 'a' } } }, last: null };
    const entriesAreInput = () => {
        const result = validate(clean);

        return result.ok && (result.value as typeof clean).entries === clean.entries;
    };

    const before = entriesAreInput();
    expect(validate({ ...clean, last: [{ x: 'a', extra: 1 }] }).ok).toBe(true);
    expect(entriesAreInput()).toBe(before);
});
