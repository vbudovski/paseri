import * as p from '@paseri/paseri';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import '@paseri/paseri/introspect';
import { propertyOptions } from '../../paseri-lib/testing/assertions.ts';
import { type AnySchema, arbitraryCase, buildSchema, type Case, type Spec } from '../../paseri-lib/testing/index.ts';
import { defineValue, type Mode } from '../../paseri-lib/testing/object-input.ts';
import { compileStandardSync } from './aot-shadow.ts';

type Outcome = { readonly threw: true } | { readonly threw: false; readonly ok: boolean };

function outcome(run: () => boolean): Outcome {
    try {
        return { threw: false, ok: run() };
    } catch {
        return { threw: true };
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
                fields: [
                    ['a', { kind: 'tree', mode: 'strip', refined: false, value: { kind: 'number', check: 'none' } }],
                ],
            },
            { kind: 'object', mode: 'passthrough', fields: [['b', { kind: 'number', check: 'none' }]] },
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

// A default field selects the default-object form. The other field is a literal that `===` never matches.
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
                ['b', { kind: 'number', check: 'none' }],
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
                ['b', { kind: 'number', check: 'none' }],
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
            { kind: 'object', mode: 'strict', fields: [['a', { kind: 'number', check: 'none' }]] },
            {
                kind: 'object',
                mode: 'strict',
                fields: [
                    ['a', { kind: 'number', check: 'none' }],
                    ['b', { kind: 'number', check: 'none' }],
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
            fc.property(arbitraryCase('exotic'), ({ spec, inputs, maxDepth }) => {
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
                ...propertyOptions(2000),
                examples: [
                    [cachedInexactHelperCase],
                    [defaultNanCase('strict')],
                    [defaultNanCase('strip')],
                    [defaultNanCase('passthrough')],
                    [defaultReadCase('strict')],
                    [defaultReadCase('strip')],
                    [defaultReadCase('passthrough')],
                    [undefinedFieldCase({ kind: 'optional', inner: { kind: 'number', check: 'none' } })],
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
