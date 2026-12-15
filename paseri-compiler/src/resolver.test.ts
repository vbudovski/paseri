import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as p from '@paseri/paseri';
import { en } from '@paseri/paseri/locales';
import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import ts from '@typescript/typescript6';
import fc from 'fast-check';
import * as callbacks from './_callback-fixtures.ts';
import wide, {
    hasLength,
    aliasedLength as lengthCheck,
    minimumLength,
    shadowedLength as shadowCheck,
    isUpperCase as upperCaseCheck,
} from './_callback-fixtures.ts';
import longish from './_default-callback-fixtures.ts';
import * as helpers from './_import-fixtures.ts';
import isPositive, { isNonEmpty as check, isNonEmpty, isUpper as upperCheck } from './_import-fixtures.ts';
import { compileSync } from './aot-shadow.ts';
import { requireCallbackDefinedIn, resolveBindings } from './resolver.ts';
import { toSource } from './toSource.ts';

// Helpers live at top level so the resolver finds them when it scans this file as the refine call site. Each exercises
// a way the resolver can mis-resolve a callback's free identifiers and emit a validator that diverges from the runtime.

// H7: the matched helper is one declarator of a multi-declarator `const` whose sibling references another top-level
// binding. The whole statement is hoisted, so the sibling's dependency must be resolved too.
const H7_NEEDED = 7;
// biome-ignore lint/correctness/noUnusedVariables: the sibling must reference H7_NEEDED without being referenced by h7Helper, to exercise the multi-declarator resolver gap.
const h7Sibling = H7_NEEDED,
    h7Helper = (value: number): boolean => value > 0;

// H8: a helper whose parameter destructures with a default referencing a top-level binding.
const H8_FALLBACK = 3;
const h8Helper = ({ limit = H8_FALLBACK }: { limit?: number }): boolean => limit > 0;

// H9: a captured binding whose name collides with one the generated module reserves (the `addIssue` runtime import).
const addIssue = 5;

// Named like the compiled is functions of the schemas in the test that uses them: `_isSlow<Name>` for a schema whose
// validator splits, `_is_<lazy name>` for a recursive one.
const _isSlowReserved = 5;
const _is__lazy_0 = 5;

// A const whose initializer isn't a reproducible constant: re-evaluating `Date.now()` in the generated module
// binds a different value than the one the runtime predicate closed over.
const DYNAMIC_THRESHOLD = Date.now();

// Shares its name with the helper the callbacks in _callback-fixtures.ts use, so compiling one of them against this
// file's names is caught.
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
function isLong(_value: string): boolean {
    return false;
}

const hasText = (value: string): boolean => isNonEmpty(value);

// Two functions named `isShort`: the top-level one and the object property. A callback named `isShort` could be
// either, so the compiler can't tell which one to use.
const SHORT_LIMIT = 3;
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
function isShort(value: string): boolean {
    return value.length < 10;
}
const shortRules = { isShort: (value: string): boolean => value.length < SHORT_LIMIT };

// Each shares its name with a callback from _callback-fixtures.ts that this file reaches another way (an aliased
// import, a namespace member, a default import), so the compiler must not take the top-level binding for it.
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
const shadowedLength = (value: string): boolean => value.length < SHORT_LIMIT;
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
const shadowedMember = (value: string): boolean => value.length < SHORT_LIMIT;
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
function isWide(text: string): boolean {
    return text.length < SHORT_LIMIT;
}
// Shares its name and parameter with the callback default-imported from _default-callback-fixtures.ts, but doesn't
// use `isLong`, which that callback does.
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
function isLongish(value: string): boolean {
    return value.length > SHORT_LIMIT;
}

// Shares its name with the constant that the callback made by _callback-fixtures.ts's `narrowerThanWidth` uses.
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being used.
const WIDTH = 3;

// Shares its name with the callback of _callback-fixtures.ts's `minimumLength`, which a schema here is composed with.
const MAXIMUM = 5;
function isValid(value: string): boolean {
    return value.length <= MAXIMUM;
}

function isShortish(text: string): boolean;
function isShortish(value: unknown): boolean {
    return typeof value === 'string' && value.length < SHORT_LIMIT;
}

class LengthRules {
    isTiny = (value: string): boolean => value.length < SHORT_LIMIT;
}

// Each named after an imported function that this file only calls, so the callback can't be the imported one.
function isTrimmed(value: string): boolean {
    return helpers.isTrimmed(value);
}
function isUpper(value: string): boolean {
    return upperCheck(value);
}

// A copy of the imported `isLower` whose `lowered` differs. This file also holds the imported one as a value, so a
// callback named `isLower` could be either.
function lowered(value: string): string {
    return value.toUpperCase();
}
function isLower(value: string): boolean {
    return lowered(value) === value;
}
const lowerCheck = callbacks.isLower;

// The same, for an import renamed by this file.
function uppered(value: string): string {
    return value.toLowerCase();
}
function isUpperCase(value: string): boolean {
    return uppered(value) === value;
}

// The same, for a copy held as an object property rather than at top level.
function trimmed(value: string): string {
    return value;
}
const paddingRules = { isPadded: (value: string): boolean => trimmed(value) !== value };

// Named after a helper the generated module declares.
function isPlainObject(value: string): boolean {
    return value.length > SHORT_LIMIT;
}

it('resolves a free identifier from a sibling declarator of a multi-declarator const', () => {
    const schema = p.number().refine((value) => h7Helper(value), { code: 'h7' });
    const result = schema.safeParse(5);
    if (result.ok) {
        expect(result.value).toBe(5);
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('resolves a destructuring-default identifier in a hoisted helper', () => {
    const schema = p.number().refine(() => h8Helper({}), { code: 'h8' });
    const result = schema.safeParse(5);
    if (result.ok) {
        expect(result.value).toBe(5);
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('does not emit broken code when a captured identifier collides with a reserved name', () => {
    const schema = p.number().refine((value) => value > addIssue, { code: 'h9' });
    const result = schema.safeParse(6);
    if (result.ok) {
        expect(result.value).toBe(6);
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('refuses a callback that captures the name of a compiled is function', () => {
    const split = p.object({ a: p.number().refine((value) => value > _isSlowReserved, { code: 'big' }) });
    expect(() => toSource(split.toIR(), { name: 'Reserved' })).toThrow(
        /'_isSlowReserved'.* collides with a name the generated module reserves/,
    );
    type Node = { size: number; next?: Node | undefined };
    const recursive: p.Schema<Node> = p.lazy(() =>
        p.object({
            size: p.number().refine((value) => value > _is__lazy_0, { code: 'big' }),
            next: recursive.optional(),
        }),
    );
    expect(() => toSource(recursive.toIR(), { name: 'Recursive' })).toThrow(
        /'_is__lazy_0'.* collides with a name the generated module reserves/,
    );
});

it("compiles a refine calling a helper named like the schema's is entry", () => {
    const schema = p.number().refine((value) => isPositive(value), { code: 'positive' });
    const source = toSource(schema.toIR(), { name: 'Positive' });
    expect(source).toMatch(/^import isPositive from /m);
    expect(source).toContain('is: _isPositive');
});

it('resolves a predicate written as a named function rather than an arrow', () => {
    const schema = p.number().refine(
        function positivePredicate(value) {
            return value > 0;
        },
        { code: 'positive' },
    );
    const result = schema.safeParse(5);
    if (result.ok) {
        expect(result.value).toBe(5);
    } else {
        expect(result.ok).toBeTruthy();
    }
});

// When a predicate references an imported binding, the compiler reproduces the user's import in the generated
// module. One test per import kind exercises the resolver's `formatImport` branches (parity checks the binding
// actually resolves to the same helper at runtime and AOT).
it('reproduces a default import referenced by a predicate', () => {
    const schema = p.number().refine((value) => isPositive(value), { code: 'positive' });
    const result = schema.safeParse(5);
    if (result.ok) {
        expect(result.value).toBe(5);
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('reproduces a named import referenced by a predicate', () => {
    const schema = p.string().refine((value) => isNonEmpty(value), { code: 'non_empty' });
    const result = schema.safeParse('a');
    if (result.ok) {
        expect(result.value).toBe('a');
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('reproduces an aliased named import referenced by a predicate', () => {
    const schema = p.string().refine((value) => check(value), { code: 'non_empty' });
    const result = schema.safeParse('a');
    if (result.ok) {
        expect(result.value).toBe('a');
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('reproduces a namespace import referenced by a predicate', () => {
    const schema = p.string().refine((value) => helpers.isNonEmpty(value), { code: 'non_empty' });
    const result = schema.safeParse('a');
    if (result.ok) {
        expect(result.value).toBe('a');
    } else {
        expect(result.ok).toBeTruthy();
    }
});

it('reproduces an import of @paseri/paseri without it being listed as trusted', () => {
    const schema = p.string().chain(p.number(), (value) => p.ok(value.length));
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : compiled('abc')).toEqual({ ok: true, value: 3 });
});

it('reproduces an import of a @paseri/paseri subpath without it being listed as trusted', () => {
    const schema = p.string().refine((value) => Object.hasOwn(en, value), { code: 'unknown_code' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : compiled('too_short')).toEqual({ ok: true, value: 'too_short' });
});

// Resolves a namespace import of `specifier` written into its own file, so the parse cache never serves another run.
function resolveNamespaceImport(directory: string, index: number, specifier: string): readonly string[] {
    const file = join(directory, `schema${index}.ts`);
    writeFileSync(file, `import * as p from '${specifier}';\n`);
    return resolveBindings(pathToFileURL(file).href, ['p'], () => false, new Set(), new Set()).imports;
}

it('writes jsr: and npm: imports of @paseri/paseri as the bare package name', () => {
    const directory = mkdtempSync(join(tmpdir(), 'paseri-resolver-'));
    let index = 0;
    try {
        fc.assert(
            fc.property(
                fc.constantFrom('jsr:', 'npm:'),
                fc.stringMatching(/^(@[\^~]?\d{1,2}(\.\d{1,2}){0,2})?$/),
                fc.stringMatching(/^(\/[a-z][a-z-]{0,8}){0,2}$/),
                (registry, version, subpath) => {
                    index++;
                    expect(
                        resolveNamespaceImport(directory, index, `${registry}@paseri/paseri${version}${subpath}`),
                    ).toEqual([`import * as p from "@paseri/paseri${subpath}";`]);
                },
            ),
        );
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

it('refuses jsr: and npm: imports of packages whose names only start with @paseri/paseri', () => {
    const directory = mkdtempSync(join(tmpdir(), 'paseri-resolver-'));
    try {
        for (const [index, specifier] of ['jsr:@paseri/paseri-extra', 'npm:@paseri/paserix@1.0.0'].entries()) {
            expect(() => resolveNamespaceImport(directory, index, specifier)).toThrow('cannot be replicated');
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

it('refuses a callback imported under its own name when no file was recorded as defining it', () => {
    const schema = p.string().refine(hasLength, { code: 'short' });
    expect(compileSync(schema)).toBeNull();
});

it('compiles a callback against the file recorded as defining it', () => {
    const schema = p.string().refine(callbacks.recordedLength, { code: 'short' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : compiled('abcd')).toEqual({ ok: true, value: 'abcd' });
});

it('compiles callbacks passed by name from two files that share a name', () => {
    const schema = p.object({ short: minimumLength, long: p.string().refine(isValid, { code: 'long' }) });
    const compiled = compileSync(schema);
    const accepted = (value: unknown) => (compiled === null ? 'not compiled' : compiled(value).ok);
    expect([
        accepted({ short: 'abc', long: 'abc' }),
        accepted({ short: 'ab', long: 'abc' }),
        accepted({ short: 'abc', long: 'abcdef' }),
    ]).toEqual([true, false, false]);
});

it('compiles a callback passed by name whose overloads name its parameter differently', () => {
    const schema = p.string().refine(isShortish, { code: 'long' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : compiled('ab')).toEqual({ ok: true, value: 'ab' });
});

it('compiles a callback that calls an overloaded helper', () => {
    const schema = p.string().refine((value) => isShortish(value), { code: 'long' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : [compiled('ab').ok, compiled('abcd').ok]).toEqual([true, false]);
});

it('compiles a function-valued class field passed as a callback', () => {
    const schema = p.string().refine(new LengthRules().isTiny, { code: 'long' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : compiled('ab')).toEqual({ ok: true, value: 'ab' });
});

it('compiles a callback passed by name that shares its name with a generated helper', () => {
    const schema = p.string().refine(isPlainObject, { code: 'short' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : compiled('abcd')).toEqual({ ok: true, value: 'abcd' });
});

it('compiles a callback passed by name from its text rather than copying its declaration', () => {
    const source = toSource(p.string().refine(hasText, { code: 'empty' }).toIR(), { name: 'Text' });
    expect(source).not.toContain('hasText');
});

it('compiles a callback passed by name that uses an import', () => {
    const schema = p.string().refine(hasText, { code: 'empty' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : compiled('a')).toEqual({ ok: true, value: 'a' });
});

it('compiles a callback named after a namespace member it calls', () => {
    const schema = p.string().refine(isTrimmed, { code: 'untrimmed' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : [compiled('ab').ok, compiled(' ab').ok]).toEqual([true, false]);
});

it('compiles a callback named after a renamed import it calls', () => {
    const schema = p.string().refine(isUpper, { code: 'lower' });
    const compiled = compileSync(schema);
    expect(compiled === null ? 'not compiled' : [compiled('AB').ok, compiled('ab').ok]).toEqual([true, false]);
});

it('refuses a callback named after an imported function the file also holds as a value', () => {
    expect([
        compileSync(p.string().refine(isLower, { code: 'upper' })),
        compileSync(p.string().refine(lowerCheck, { code: 'upper' })),
    ]).toEqual([null, null]);
});

it('refuses a callback named after a renamed import the file also holds as a value', () => {
    expect([
        compileSync(p.string().refine(isUpperCase, { code: 'lower' })),
        compileSync(p.string().refine(upperCaseCheck, { code: 'lower' })),
    ]).toEqual([null, null]);
});

it('refuses a callback named after an imported function the file also has as an object property', () => {
    expect([
        compileSync(p.string().refine(paddingRules.isPadded, { code: 'trimmed' })),
        compileSync(p.string().refine(callbacks.isPadded, { code: 'trimmed' })),
    ]).toEqual([null, null]);
});

it('says the callback may be the imported function when that is what makes it ambiguous', () => {
    expect(() => toSource(p.string().refine(lowerCheck, { code: 'upper' }).toIR(), { name: 'Lower' })).toThrow(
        "also uses an imported function named 'isLower'",
    );
});

it('refuses a callback from another module imported under a different name', () => {
    const schema = p.string().refine(lengthCheck, { code: 'short' });
    expect(compileSync(schema)).toBeNull();
});

it('refuses a callback made by a function in another module', () => {
    const schema = p.string().refine(callbacks.narrowerThanWidth(), { code: 'wide' });
    expect(() => toSource(schema.toIR(), { name: 'Narrow' })).toThrow(
        "Cannot compile refine/chain callback: the compiler can't find it in",
    );
});

it('refuses a callback reached through a namespace import', () => {
    const schema = p.string().refine(callbacks.namespacedLength, { code: 'short' });
    expect(compileSync(schema)).toBeNull();
});

it('refuses a callback whose name matches more than one function in its file', () => {
    const schema = p.string().refine(shortRules.isShort, { code: 'long' });
    expect(compileSync(schema)).toBeNull();
});

it('refuses a callback imported under another name when the file declares that name too', () => {
    const schema = p.string().refine(shadowCheck, { code: 'short' });
    expect(compileSync(schema)).toBeNull();
});

it('refuses a namespace member when the file declares a binding of the same name', () => {
    const schema = p.string().refine(callbacks.shadowedMember, { code: 'short' });
    expect(compileSync(schema)).toBeNull();
});

it('refuses a callback whose parameters differ from the same-named function in its file', () => {
    const schema = p.string().refine(wide, { code: 'narrow' });
    expect(compileSync(schema)).toBeNull();
});

it('refuses a callback when the same-named function in its file does not use the names it uses', () => {
    const schema = p.string().refine(longish, { code: 'short' });
    expect(compileSync(schema)).toBeNull();
});

it('refuses an inline callback that uses a name the function around it declares again', () => {
    expect(compileSync(callbacks.limited.inline)).toBeNull();
});

it('refuses a callback defined inside a function that uses a name the function declares again', () => {
    expect(compileSync(callbacks.limited.named)).toBeNull();
});

it('refuses a labelled callback that uses a name the function around it declares again', () => {
    expect(compileSync(callbacks.limited.labelled)).toBeNull();
});

it('compiles a top-level callback passed by name though a function in its file declares a name it uses', () => {
    const compiled = compileSync(callbacks.limited.topLevel);
    expect(compiled === null ? 'not compiled' : compiled(7)).toEqual({ ok: true, value: 7 });
});

it('names the name it cannot place when a function in the file declares it again', () => {
    expect(() => toSource(callbacks.limited.inline.toIR(), { name: 'Limited' })).toThrow(
        "declares another 'LIMIT' in a function or block that may hold the callback",
    );
});

it('refuses a callback only where a function that could be it sits in the scope of a name it uses declared again', () => {
    const directory = mkdtempSync(join(tmpdir(), 'paseri-shadow-'));
    try {
        const callback = '(value) => value < LIMIT';
        const refused = (template: string, index: number): boolean => {
            const file = join(directory, `case-${index}.ts`);
            writeFileSync(file, template.replace('CALLBACK', callback));
            try {
                requireCallbackDefinedIn(pathToFileURL(file).href, '', ['value'], ['LIMIT']);
                return false;
            } catch (error) {
                return error instanceof Error && error.message.includes("declares another 'LIMIT'");
            }
        };
        const shadowed = [
            'function f(LIMIT) {\n    return CALLBACK;\n}',
            'const f = ({ LIMIT }) => CALLBACK;',
            'const f = ([LIMIT]) => CALLBACK;',
            'for (const LIMIT of []) {\n    use(CALLBACK);\n}',
            'for (let LIMIT = 0; LIMIT < 1; LIMIT++) {\n    use(CALLBACK);\n}',
            'try {\n} catch (LIMIT) {\n    use(CALLBACK);\n}',
            '{\n    const LIMIT = 1;\n    use(CALLBACK);\n}',
            'function outer() {\n    use(CALLBACK);\n    if (ready) {\n        var LIMIT = 1;\n    }\n}',
            'function outer() {\n    function LIMIT() {}\n    return CALLBACK;\n}',
            'function outer() {\n    class LIMIT {}\n    return CALLBACK;\n}',
            'class C {\n    m(LIMIT) {\n        return CALLBACK;\n    }\n}',
            'class C {\n    constructor(private LIMIT: number) {\n        use(CALLBACK);\n    }\n}',
            'const f = function LIMIT() {\n    return CALLBACK;\n};',
            'const C = class LIMIT {\n    m() {\n        return CALLBACK;\n    }\n};',
        ];
        const unshadowed = [
            'const LIMIT = 1;\nuse(CALLBACK);',
            'const LIMIT = 1,\n    check = CALLBACK;',
            'function f(LIMIT) {}\nuse(CALLBACK);',
            'function f(LIMIT) {\n    return (other) => other < LIMIT;\n}\nuse(CALLBACK);',
            'type F = (LIMIT: number) => void;\nuse(CALLBACK);',
            'interface I {\n    m(LIMIT: number): void;\n}\nuse(CALLBACK);',
            'function f(LIMIT: number): void;\nfunction f(limit: number): void {\n    use(CALLBACK);\n}',
            'const o = { LIMIT: 1 };\no.LIMIT;\nuse(CALLBACK);',
            'class C {\n    LIMIT = 1;\n    m() {\n        return CALLBACK;\n    }\n}',
            'LIMIT: for (;;) {\n    use(CALLBACK);\n    break LIMIT;\n}',
        ];
        const templates = [...shadowed, ...unshadowed];
        expect(templates.map((template, index) => refused(template, index))).toEqual(
            templates.map((template) => shadowed.includes(template)),
        );
    } finally {
        rmSync(directory, { recursive: true });
    }
});

// Gives `callback` the labels @paseri/compiler/register and @paseri/vite-plugin give a callback defined in `file`.
function labelledCallback(
    callback: (value: number) => boolean,
    source: string,
    file: string,
    position: { line: number; column: number } | undefined,
): (value: number) => boolean {
    Object.defineProperties(callback, {
        [Symbol.for('paseri.callbackSource')]: { value: source },
        [Symbol.for('paseri.callbackFile')]: { value: file },
        ...(position === undefined ? {} : { [Symbol.for('paseri.callbackPosition')]: { value: position } }),
    });
    return callback;
}

// The line and column, both from 1, of `offset` in `text`.
function positionAt(text: string, offset: number): { line: number; column: number } {
    const lines = text.slice(0, offset).split('\n');
    return { line: lines.length, column: (lines.at(-1) ?? '').length + 1 };
}

function withTemporaryFile<T>(text: string, use: (file: string) => T): T {
    const directory = mkdtempSync(join(tmpdir(), 'paseri-position-'));
    try {
        const file = join(directory, 'limits.ts');
        writeFileSync(file, text);
        return use(pathToFileURL(file).href);
    } finally {
        rmSync(directory, { recursive: true });
    }
}

it('checks only the scopes around a labelled callback at its recorded position, else every function like it', () => {
    const text =
        'const LIMIT = 10;\n' +
        'use((value) => value < LIMIT);\n' +
        'function within(LIMIT) {\n    return use((value) => value < LIMIT);\n}\n' +
        'function other(value) {\n    return value;\n}\n';
    const topLevel = text.indexOf('value');
    const positions = [
        positionAt(text, topLevel),
        positionAt(text, text.indexOf('value', text.indexOf('within'))),
        undefined,
        positionAt(text, text.indexOf('LIMIT', topLevel)),
        positionAt(text, text.indexOf('other')),
        { line: 99, column: 1 },
        { line: 1, column: 99 },
    ];
    const outcomes = withTemporaryFile(text, (file) =>
        positions.map((position) => {
            const callback = labelledCallback((value) => value < 10, '(value) => value < LIMIT', file, position);
            const compiled = compileSync(p.number().refine(callback, { code: 'big' }));
            return compiled === null ? 'not compiled' : compiled(7);
        }),
    );
    expect(outcomes).toEqual([
        { ok: true, value: 7 },
        'not compiled',
        'not compiled',
        'not compiled',
        'not compiled',
        'not compiled',
        'not compiled',
    ]);
});

it('names the name a labelled callback uses from a function around it at its recorded position', () => {
    const text = 'const LIMIT = 10;\nfunction within(LIMIT) {\n    return use((value) => value < LIMIT);\n}\n';
    withTemporaryFile(text, (file) => {
        const position = positionAt(text, text.indexOf('value'));
        const callback = labelledCallback((value) => value < 10, '(value) => value < LIMIT', file, position);
        expect(() => toSource(p.number().refine(callback, { code: 'big' }).toIR(), { name: 'Limited' })).toThrow(
            `it uses 'LIMIT' from a function or block around it in ${file}:3:17,`,
        );
    });
});

it('names the path it tried when a file:// call site cannot be read', () => {
    const read = (callSiteFile: string) => () =>
        resolveBindings(callSiteFile, ['helper'], () => false, new Set<string>(), new Set<string>());
    expect(read('file:///no/such/pct%41x/a.ts')).toThrow(
        "Cannot read source file /no/such/pctAx/a.ts (decoded from 'file:///no/such/pct%41x/a.ts')",
    );
    expect(read('https://example.com/a.ts')).toThrow('Only file:// URLs are supported.');
});

it('refuses to compile a predicate capturing a const with a non-reproducible initializer', () => {
    const schema = p.number().refine((value) => value > DYNAMIC_THRESHOLD, { code: 'threshold' });
    // The resolver refuses to compile this rather than emit a validator that diverges from the runtime.
    expect(compileSync(schema)).toBeNull();
});

it('re-reads a source file after it changes on disk', () => {
    // A vite dev/watch rebuild resolves against the edited file; the process-lifetime cache must not serve a
    // stale parse.
    const dir = mkdtempSync(join(tmpdir(), 'paseri-resolver-'));
    try {
        const file = join(dir, 'binding.ts');
        const url = pathToFileURL(file).href;
        const noGlobals = () => false;

        writeFileSync(file, 'const HELPER = (value) => value > 3;\n');
        const first = resolveBindings(url, ['HELPER'], noGlobals, new Set(), new Set());
        expect(first.hoists.join('\n')).toContain('value > 3');

        writeFileSync(file, 'const HELPER = (value) => value > 5;\n');
        // A real edit lands seconds later; force a distinct mtime so the change is unambiguous.
        const later = new Date(Date.now() + 2000);
        utimesSync(file, later, later);
        const second = resolveBindings(url, ['HELPER'], noGlobals, new Set(), new Set());
        expect(second.hoists.join('\n')).toContain('value > 5');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

it('emits a valid import when the resolved specifier contains an apostrophe', () => {
    // A file path may contain an apostrophe (o'brien); it survives URL resolution, so the specifier must be
    // escaped when spliced into the generated import or the emitted module has a SyntaxError.
    const dir = mkdtempSync(join(tmpdir(), 'paseri-resolver-'));
    try {
        writeFileSync(join(dir, "o'brien.ts"), 'export const isOk = (value) => value > 0;\n');
        const bindingFile = join(dir, 'binding.ts');
        writeFileSync(bindingFile, 'import { isOk } from "./o\'brien.ts";\nconst HELPER = (value) => isOk(value);\n');

        const { imports } = resolveBindings(
            pathToFileURL(bindingFile).href,
            ['HELPER'],
            () => false,
            new Set(),
            new Set(),
        );

        expect(imports.length).toBe(1);
        // Oracle: the emitted import parses as valid JS (spec), not "contains an escaped quote" (mirrors the fix).
        const parsed = ts.createSourceFile('gen.ts', imports[0], ts.ScriptTarget.Latest, false) as ts.SourceFile & {
            parseDiagnostics: readonly ts.Diagnostic[];
        };
        expect(parsed.parseDiagnostics.length).toBe(0);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
