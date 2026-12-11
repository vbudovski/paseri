import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import ts from '@typescript/typescript6';
import fc from 'fast-check';
import { recordCallbackSources } from './record.ts';

const SOURCE_KEY = Symbol.for('paseri.callbackSource');
const FILE_KEY = Symbol.for('paseri.callbackFile');
const FILE = 'file:///app/a.ts';

// Evaluates a transformed module body against stand-ins for the schema bindings it uses and returns its `schema`.
function evaluate(code: string, bindings: Record<string, unknown>): unknown {
    const names = Object.keys(bindings);
    return new Function(...names, `${code}\nreturn schema;`)(...names.map((name) => bindings[name]));
}

// Imports a transformed module, for code with `export` declarations.
async function importModule(code: string): Promise<Record<string, unknown>> {
    return await import(`data:text/javascript,${encodeURIComponent(code)}`);
}

function labels(value: unknown): { source: unknown; file: unknown } {
    return { source: Reflect.get(value as object, SOURCE_KEY), file: Reflect.get(value as object, FILE_KEY) };
}

function recordJavaScript(code: string): string | undefined {
    return recordCallbackSources(FILE, code, { typescript: false });
}

const passThrough = { refine: (callback: unknown) => callback, chain: (_: unknown, callback: unknown) => callback };

describe('recordCallbackSources', () => {
    it('leaves a module without inline callbacks or top-level functions alone', () => {
        expect(recordJavaScript('const schema = s.refine(isEven, { code: "odd" });')).toBeUndefined();
    });

    it('attaches the source text to inline refine and chain callbacks', () => {
        const refine = recordJavaScript('const schema = s.refine((value) => isEven(value));');
        const chain = recordJavaScript('const schema = s.chain(t, function (value) { return ok(value); });');
        expect(Reflect.get(evaluate(refine ?? '', { s: passThrough }) as object, SOURCE_KEY)).toBe(
            '(value) => isEven(value)',
        );
        expect(Reflect.get(evaluate(chain ?? '', { s: passThrough, t: null }) as object, SOURCE_KEY)).toBe(
            'function (value) { return ok(value); }',
        );
    });

    it('attaches the file to inline callbacks', () => {
        const code = recordJavaScript('const schema = s.refine((value) => isEven(value));');
        expect(labels(evaluate(code ?? '', { s: passThrough })).file).toBe(FILE);
    });

    it('labels a top-level function declaration with its text and file', () => {
        const code = recordJavaScript('function isEven(value) { return value % 2 === 0; }\nconst schema = isEven;');
        expect(labels(evaluate(code ?? '', {}))).toEqual({
            source: 'function isEven(value) { return value % 2 === 0; }',
            file: FILE,
        });
    });

    it('labels only the last declaration of a repeated function name, which is the one the name holds', () => {
        const code = recordJavaScript(
            'function check(value) { return value > 0; }\n' +
                'function check(value) { return value > 1; }\n' +
                'const schema = check;',
        );
        expect(labels(evaluate(code ?? '', {})).source).toBe('function check(value) { return value > 1; }');
    });

    it('keeps every line of the module on the line it was, so stack traces point at the right one', () => {
        const code =
            'function first(value) {\n    return value > 0;\n}\n' +
            'const second = (value) => value > 1;\n' +
            'const schema = s.refine((value) => {\n    return first(value);\n});\n' +
            "throw new Error('last line');";
        const lines = (recordJavaScript(code) ?? '').split('\n');
        expect([lines.length, lines.at(-1)]).toEqual([code.split('\n').length, "throw new Error('last line');"]);
    });

    it('labels functions held by top-level variables, keeping their names', () => {
        const code = recordJavaScript(
            'const isEven = ((value) => value % 2 === 0), isOdd = function (value) { return value % 2 === 1; };\n' +
                'let isZero = (value) => value === 0;\nconst schema = [isEven, isOdd, isZero];',
        );
        const functions = evaluate(code ?? '', {}) as Array<(value: number) => boolean>;
        expect(functions.map((callback) => [callback.name, labels(callback)])).toEqual([
            ['isEven', { source: '(value) => value % 2 === 0', file: FILE }],
            ['isOdd', { source: 'function (value) { return value % 2 === 1; }', file: FILE }],
            ['isZero', { source: '(value) => value === 0', file: FILE }],
        ]);
    });

    it('labels exported functions', async () => {
        const code = recordJavaScript(
            'export function isEven(value) { return value % 2 === 0; }\n' +
                'export const isOdd = (value) => value % 2 === 1;\n' +
                'export async function isPositive(value) { return value > 0; }\n' +
                'export default function isZero(value) { return value === 0; }',
        );
        const exports = await importModule(code ?? '');
        expect([
            labels(exports.isEven),
            labels(exports.isOdd),
            labels(exports.isPositive),
            labels(exports.default),
        ]).toEqual([
            { source: 'function isEven(value) { return value % 2 === 0; }', file: FILE },
            { source: '(value) => value % 2 === 1', file: FILE },
            { source: 'async function isPositive(value) { return value > 0; }', file: FILE },
            { source: 'function isZero(value) { return value === 0; }', file: FILE },
        ]);
    });

    it('labels callbacks in a module that declares its own Object and Symbol', async () => {
        const code = recordJavaScript(
            "const Object = { description: 'not the built-in' };\n" +
                "const Symbol = { description: 'not the built-in' };\n" +
                'const s = { refine: (callback) => callback };\n' +
                'export function isEven(value) { return value % 2 === 0; }\n' +
                'export const inline = s.refine((value) => isEven(value));',
        );
        const exports = await importModule(code ?? '');
        expect([labels(exports.isEven), labels(exports.inline)]).toEqual([
            { source: 'function isEven(value) { return value % 2 === 0; }', file: FILE },
            { source: '(value) => isEven(value)', file: FILE },
        ]);
    });

    it('leaves functions below top level unlabelled', () => {
        const original = 'const schema = (() => { function inner(value) { return value; } return inner; })();';
        const code = recordJavaScript(original) ?? original;
        expect(labels(evaluate(code, {}))).toEqual({ source: undefined, file: undefined });
    });

    it('attaches the source text to a callback wrapped in parentheses', () => {
        const code = recordJavaScript('const schema = s.refine(((value) => isEven(value)));');
        expect(Reflect.get(evaluate(code ?? '', { s: passThrough }) as object, SOURCE_KEY)).toBe(
            '(value) => isEven(value)',
        );
    });

    it('records a nested callback as part of the outer one', () => {
        const code = recordJavaScript('const schema = s.refine((value) => s.refine((n) => n > 0)(value));');
        const callback = evaluate(code ?? '', { s: passThrough }) as (value: number) => boolean;
        expect(Reflect.get(callback, SOURCE_KEY)).toBe('(value) => s.refine((n) => n > 0)(value)');
        expect(callback(1)).toBe(true);
    });

    it('records the exact text whatever characters precede or fill the callback', () => {
        fc.assert(
            fc.property(fc.string({ unit: 'binary' }), fc.string({ unit: 'binary' }), (label, compared) => {
                const callback = `(v) => v !== ${JSON.stringify(compared)}`;
                const code = recordJavaScript(
                    `const label = ${JSON.stringify(label)};\nconst schema = s.refine(${callback});`,
                );
                expect(Reflect.get(evaluate(code ?? '', { s: passThrough }) as object, SOURCE_KEY)).toBe(callback);
            }),
        );
    });

    describe('in TypeScript', () => {
        const TYPESCRIPT_FILE = 'file:///app/a.ts';

        function recordTypeScript(code: string): string | undefined {
            return recordCallbackSources(TYPESCRIPT_FILE, code, { typescript: true });
        }

        async function importTypeScript(code: string): Promise<Record<string, unknown>> {
            return await import(`data:application/typescript,${encodeURIComponent(code)}`);
        }

        // Runs a label's text as JavaScript, which fails on any type syntax left in it.
        function runLabel(value: unknown, argument: unknown, bindings: Record<string, unknown> = {}): unknown {
            const names = Object.keys(bindings);
            const callback = new Function(...names, `return ${String(labels(value).source)};`)(
                ...names.map((name) => bindings[name]),
            );
            return callback(argument);
        }

        it('labels inline callbacks and top-level functions with their text without types', async () => {
            const code = recordTypeScript(
                'const s = { refine: <T,>(callback: T): T => callback };\n' +
                    'export function isEven(value: number): boolean { return value % 2 === 0; }\n' +
                    'export const isOdd = (value: number): boolean => value % 2 === 1;\n' +
                    'export const inline = s.refine((value: number): boolean => isEven(value));',
            );
            const exports = await importTypeScript(code ?? '');
            expect([
                runLabel(exports.isEven, 2),
                runLabel(exports.isOdd, 3),
                runLabel(exports.inline, 2, { isEven: exports.isEven }),
            ]).toEqual([true, true, true]);
            expect([labels(exports.isEven).file, labels(exports.isOdd).file, labels(exports.inline).file]).toEqual([
                TYPESCRIPT_FILE,
                TYPESCRIPT_FILE,
                TYPESCRIPT_FILE,
            ]);
        });

        it('labels callbacks behind as and satisfies', async () => {
            const code = recordTypeScript(
                'type Check = (value: number) => boolean;\n' +
                    'const s = { refine: <T,>(callback: T): T => callback };\n' +
                    'export const cast = s.refine(((value: number) => value > 0) as Check);\n' +
                    'export const checked = ((value: number) => value > 0) satisfies Check;',
            );
            const exports = await importTypeScript(code ?? '');
            expect([runLabel(exports.cast, 1), runLabel(exports.checked, 1)]).toEqual([true, true]);
        });

        it('labels an overloaded function once, with the declaration that has its body', async () => {
            const code = recordTypeScript(
                'export function isShort(value: string): boolean;\n' +
                    'export function isShort(value: unknown): boolean {\n' +
                    "    return typeof value === 'string' && value.length < 3;\n" +
                    '}',
            );
            const exports = await importTypeScript(code ?? '');
            expect([runLabel(exports.isShort, 'ab'), runLabel(exports.isShort, 'abcd')]).toEqual([true, false]);
        });

        it('leaves a function holding syntax that types can not simply be removed from unlabelled', () => {
            const declared =
                'function isFirst(value: number): boolean {\n    enum Kind { First }\n    return value === Kind.First;\n}';
            const inline =
                'const schema = s.refine((value: number) => {\n    enum Kind { First }\n    return value === Kind.First;\n});';
            expect([recordTypeScript(declared), recordTypeScript(inline)]).toEqual([undefined, undefined]);
        });
    });

    describe('positions', () => {
        const POSITION_KEY = Symbol.for('paseri.callbackPosition');

        function position(value: unknown): unknown {
            return Reflect.get(value as object, POSITION_KEY);
        }

        // The line and column, both from 1, where `needle` first starts in `code`.
        function positionOf(code: string, needle: string): { line: number; column: number } {
            const lines = code.slice(0, code.indexOf(needle)).split('\n');
            return { line: lines.length, column: (lines.at(-1) ?? '').length + 1 };
        }

        // TypeScript's own transpiler stands in for a loader that strips types and reformats the module, leaving a
        // source map.
        function transpile(code: string, fileName: string, inlineSourceMap: boolean): { code: string; map: string } {
            const output = ts.transpileModule(code, {
                compilerOptions: {
                    target: ts.ScriptTarget.ES2022,
                    module: ts.ModuleKind.ESNext,
                    inlineSourceMap,
                    sourceMap: !inlineSourceMap,
                },
                fileName,
            });
            return { code: output.outputText, map: output.sourceMapText ?? '' };
        }

        it('labels each function with the line and column of its first name that is not a type', async () => {
            const code =
                'type Limit = number;\n' +
                'const s = { refine: <T,>(callback: T): T => callback };\n' +
                'export function isSmall(value: Limit): boolean {\n    return value < 3;\n}\n' +
                'export const isLarge = function (this: void, large: Limit): boolean {\n    return large > 9;\n};\n' +
                'export const inline = s.refine(<T,>(given: T): boolean => given !== undefined);\n' +
                'export const always = s.refine((): boolean => true);';
            const labelled = recordCallbackSources(FILE, code, { typescript: true }) ?? '';
            const exports = await import(`data:application/typescript,${encodeURIComponent(labelled)}`);
            expect([
                position(exports.isSmall),
                position(exports.isLarge),
                position(exports.inline),
                position(exports.always),
            ]).toEqual([
                positionOf(code, 'isSmall'),
                positionOf(code, 'large:'),
                positionOf(code, 'given:'),
                undefined,
            ]);
        });

        it('maps each position back to the file through the inline source map a loader left in the module', async () => {
            const filler = fc.constantFrom(
                '',
                '// A comment.',
                '/* A comment\n   over two lines. */',
                'type Name = string;',
                'interface Shape {\n    readonly name: string;\n}',
                '(1 satisfies number);',
            );
            const annotation = fc.constantFrom('', ': number', ': number | undefined');
            await fc.assert(
                fc.asyncProperty(
                    fc.array(filler, { maxLength: 8 }),
                    annotation,
                    annotation,
                    async (lines, first, second) => {
                        const code =
                            `${lines.join('\n')}\n` +
                            'const s = { refine: <T,>(callback: T): T => callback };\n' +
                            `export function isSmall(value${first}): boolean {\n    return (value as number) < 3;\n}\n` +
                            `export const inline = s.refine(\n    (given${second}) =>\n        given !== undefined,\n);`;
                        const exports = await importModule(recordJavaScript(transpile(code, 'a.ts', true).code) ?? '');
                        expect([position(exports.isSmall), position(exports.inline)]).toEqual([
                            positionOf(code, 'isSmall'),
                            positionOf(code, 'given'),
                        ]);
                    },
                ),
            );
        });

        it('maps each position back through a source map handed over with the module', async () => {
            const code =
                'const s = { refine: <T,>(callback: T): T => callback };\n\n' +
                'export const inline = s.refine((given: number): boolean => given > 0);';
            const { code: output, map } = transpile(code, 'a.ts', false);
            const labelled = recordCallbackSources(FILE, output, { typescript: false, sourceMap: () => map });
            const exports = await importModule(labelled ?? '');
            expect(position(exports.inline)).toEqual(positionOf(code, 'given'));
        });

        it('records no position when the source map is for another file', async () => {
            const code =
                'const s = { refine: <T,>(callback: T): T => callback };\n' +
                'export const inline = s.refine((given: number): boolean => given > 0);';
            const exports = await importModule(recordJavaScript(transpile(code, 'other.ts', true).code) ?? '');
            expect([labels(exports.inline).file, position(exports.inline)]).toEqual([FILE, undefined]);
        });

        it('records no position when the module points at a source map it cannot read', async () => {
            const code =
                'const s = { refine: (callback) => callback };\n' +
                'export const inline = s.refine((given) => given > 0);\n' +
                '//# sourceMappingURL=a.js.map';
            const exports = await importModule(recordJavaScript(code) ?? '');
            expect([labels(exports.inline).file, position(exports.inline)]).toEqual([FILE, undefined]);
        });
    });
});
