import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import fc from 'fast-check';
import * as p from '../index.ts';
import { issueCodes } from '../issue.ts';
import type { InternalParseResult } from '../result.ts';

// Apart from is.test.ts because the AOT parity run imports that file and can't compile a schema class Paseri doesn't
// define.

const nearMiss = fc.anything({
    withBigInt: true,
    withBoxedValues: true,
    withDate: true,
    withMap: true,
    withSet: true,
    withNullPrototype: true,
    withObjectString: true,
    withSparseArray: true,
    withTypedArray: true,
});

function agreementProperty(schema: p.Schema<unknown>, valid: fc.Arbitrary<unknown>): void {
    fc.assert(
        fc.property(valid, (value) => {
            expect(schema.is(value)).toBe(true);
        }),
    );
    fc.assert(
        fc.property(fc.oneof(valid, nearMiss), (value) => {
            expect(schema.is(value)).toBe(schema.safeParse(value).ok);
        }),
    );
}

class Probe extends p.Schema<string> {
    readonly parseSpy = spy(
        (): InternalParseResult<string> => ({ type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'string' }),
    );

    protected _clone(): Probe {
        return new Probe();
    }

    _parse(): InternalParseResult<string> {
        return this.parseSpy();
    }

    override _is(): boolean {
        return false;
    }
}

class Wrapped extends p.Schema<string> {
    readonly #inner = p.string().min(2);

    protected _clone(): Wrapped {
        return new Wrapped();
    }

    _parse(value: unknown, depth: number, maxDepth: number): InternalParseResult<string> {
        return this.#inner._parse(value, depth, maxDepth);
    }
}

class Trimmed extends p.Schema<string> {
    protected _clone(): Trimmed {
        return new Trimmed();
    }

    _parse(value: unknown): InternalParseResult<string> {
        if (typeof value !== 'string') {
            return { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'string' };
        }

        return { ok: true, value: value.trim() };
    }
}

class DepthLimited extends p.Schema<number> {
    protected _clone(): DepthLimited {
        return new DepthLimited();
    }

    _parse(value: unknown, depth: number, maxDepth: number): InternalParseResult<number> {
        if (depth > maxDepth) {
            return { type: 'leaf', code: issueCodes.TOO_DEEP };
        }
        if (typeof value !== 'number') {
            return { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'number' };
        }

        return undefined;
    }
}

describe('is', () => {
    it('agrees with safeParse for a subclass that only implements _parse', () => {
        agreementProperty(new Wrapped(), fc.string({ minLength: 2 }));
    });
});

describe('is on optional, nullable and default', () => {
    // Internal peek: whether the inner schema was parsed is not observable through is().
    it('asks the inner schema for a yes/no answer', () => {
        const probe = new Probe();
        expect(probe.optional().is('a')).toBe(false);
        assertSpyCalls(probe.parseSpy, 0);
    });

    // Internal peek: as above, for nullable.
    it('asks the inner schema of a nullable for a yes/no answer', () => {
        const probe = new Probe();
        expect(probe.nullable().is('a')).toBe(false);
        assertSpyCalls(probe.parseSpy, 0);
    });

    // Internal peek: as above, for default.
    it('asks the inner schema of a default for a yes/no answer', () => {
        const probe = new Probe();
        expect(probe.optional().default('x').is('a')).toBe(false);
        assertSpyCalls(probe.parseSpy, 0);
    });
});

describe('is on record', () => {
    // Internal peek: whether the value schema was parsed is not observable through is().
    it('asks the value schema for a yes/no answer', () => {
        const probe = new Probe();
        expect(p.record(probe).is({ a: 1 })).toBe(false);
        assertSpyCalls(probe.parseSpy, 0);
    });
});

describe('is on object', () => {
    // Internal peek: whether the field schema was parsed is not observable through is().
    it('asks the field schema for a yes/no answer', () => {
        const probe = new Probe();
        expect(p.object({ a: probe }).is({ a: 'x' })).toBe(false);
        assertSpyCalls(probe.parseSpy, 0);
    });
});

describe('is on union', () => {
    // Internal peek: whether the member was parsed is not observable through is().
    it('asks a member for a yes/no answer and stops at the first match', () => {
        const probe = new Probe();
        expect(p.union(probe, p.string()).is('x')).toBe(true);
        expect(p.union(probe, p.number()).is('x')).toBe(false);
        assertSpyCalls(probe.parseSpy, 0);
    });
});

describe('is on refine and chain', () => {
    it('treats a subclass as able to change its input', () => {
        agreementProperty(
            new Wrapped().refine((value) => value.length % 2 === 0, { code: 'odd_length' }),
            fc.string({ minLength: 1 }).map((value) => value + value),
        );
        agreementProperty(
            new Trimmed().refine((value) => value === value.trim(), { code: 'untrimmed' }),
            fc.string().map((value) => ` ${value} `),
        );
    });
});

describe('is inside schemas that change the value', () => {
    it('passes the depth limit unchanged to a subclass', () => {
        const changing = p.object({ n: new DepthLimited(), d: p.number().optional().default(0) });
        const input = { n: 1 };

        expect(changing.refine(() => true, { code: 'custom' }).is(input)).toBe(true);
        expect(changing.chain(p.unknown(), (value) => p.ok(value)).is(input)).toBe(true);
        expect(p.set(changing).is(new Set([input]))).toBe(true);
        expect(p.map(changing, p.number()).is(new Map([[input, 1]]))).toBe(true);
    });
});
