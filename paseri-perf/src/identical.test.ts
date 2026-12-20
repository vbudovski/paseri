import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { expect } from '@std/expect';
import { afterEach, beforeEach, describe, it } from '@std/testing/bdd';
import * as typescript from '@typescript/typescript6';
import fc from 'fast-check';
import {
    builtJavaScriptPath,
    compiledModuleIsIdentical,
    filesWithChangedJavaScript,
    importClosure,
    internalClosureIsIdentical,
    libraryIsIdentical,
    normalizeJavaScript,
} from './identical.ts';

const LIBRARY_IMPORT = 'import * as p from "@paseri/paseri";';
const INTERNAL_IMPORT = "import { isParseSuccess } from '@paseri/paseri/internal';";

describe('normalizeJavaScript', () => {
    it('ignores comments', () => {
        expect(normalizeJavaScript('// a\nconst x = 1; /* b */', typescript)).toBe(
            normalizeJavaScript('const x = 1;', typescript),
        );
    });

    it('keeps code differences', () => {
        expect(normalizeJavaScript('const x = 1;', typescript)).not.toBe(
            normalizeJavaScript('const x = 2;', typescript),
        );
    });
});

describe('builtJavaScriptPath', () => {
    it('maps a library source file', () => {
        expect(builtJavaScriptPath('paseri-lib/src/schemas/array.ts')).toBe('dist/npm/paseri-lib/src/schemas/array.js');
    });

    it('maps a nested compiler source file', () => {
        expect(builtJavaScriptPath('paseri-compiler/src/emitters/refine/index.ts')).toBe(
            'dist/npm/paseri-compiler/src/emitters/refine/index.js',
        );
    });

    it('returns undefined for a file that is not built source', () => {
        expect(builtJavaScriptPath('paseri-lib/README.md')).toBeUndefined();
        expect(builtJavaScriptPath('paseri-lib/src/schemas/array.d.ts')).toBeUndefined();
        expect(builtJavaScriptPath('paseri-lib/bench/array.bench.ts')).toBeUndefined();
    });
});

describe('with two worktrees', () => {
    let folder: string;
    let base: string;
    let head: string;

    async function put(worktree: string, path: string, content: string): Promise<void> {
        const full = join(worktree, path);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, content);
    }

    beforeEach(async () => {
        folder = await mkdtemp(join(tmpdir(), 'paseri-perf-identical-'));
        base = join(folder, 'base');
        head = join(folder, 'head');
    });

    afterEach(async () => {
        await rm(folder, { recursive: true, force: true });
    });

    describe('filesWithChangedJavaScript', () => {
        it('drops comment-only changes and keeps code changes and head-only files', async () => {
            const dist = 'dist/npm/paseri-lib/src';
            await put(base, `${dist}/comment.js`, 'const x = 1;\n');
            await put(head, `${dist}/comment.js`, '// note\nconst x = 1; /* more */\n');
            await put(base, `${dist}/code.js`, 'const x = 1;\n');
            await put(head, `${dist}/code.js`, 'const x = 2;\n');
            await put(head, `${dist}/added.js`, 'const y = 1;\n');
            await put(base, 'paseri-lib/README.md', 'a');
            await put(head, 'paseri-lib/README.md', 'b');

            const changed = await filesWithChangedJavaScript(
                [
                    'paseri-lib/src/comment.ts',
                    'paseri-lib/src/code.ts',
                    'paseri-lib/src/added.ts',
                    'paseri-lib/README.md',
                ],
                base,
                head,
                typescript,
            );

            expect(changed).toEqual(['paseri-lib/src/code.ts', 'paseri-lib/src/added.ts']);
        });
    });

    describe('importClosure', () => {
        it('follows relative imports and re-exports only', async () => {
            await put(head, 'index.js', "import { a } from './a.js';\nexport { a };\n");
            await put(head, 'a.js', "export { b } from './b.js';\n");
            await put(head, 'b.js', 'export const b = 1;\n');
            await put(head, 'c.js', 'export const c = 1;\n');

            const closure = await importClosure(join(head, 'index.js'), typescript);

            expect(closure.map((path) => relative(head, path))).toEqual(['a.js', 'b.js', 'index.js']);
        });

        it('returns both files of an import cycle', async () => {
            await put(head, 'a.js', "import { b } from './b.js';\nexport const a = b;\n");
            await put(head, 'b.js', "import { a } from './a.js';\nexport const b = () => a;\n");

            let timer: ReturnType<typeof setTimeout> | undefined;
            const deadline = new Promise<'still running'>((resolve) => {
                timer = setTimeout(() => resolve('still running'), 5_000);
            });
            const closure = await Promise.race([importClosure(join(head, 'a.js'), typescript), deadline]);
            clearTimeout(timer);

            expect(closure === 'still running' ? closure : closure.map((path) => relative(head, path))).toEqual([
                'a.js',
                'b.js',
            ]);
        });

        it('leaves package imports out', async () => {
            await put(
                head,
                'index.js',
                "import 'pkg';\nimport { x } from 'pkg/sub.js';\nimport { a } from './a.js';\nexport { a, x };\n",
            );
            await put(head, 'a.js', 'export const a = 1;\n');
            await put(head, 'pkg/sub.js', 'export const x = 1;\n');

            const closure = await importClosure(join(head, 'index.js'), typescript);

            expect(closure.map((path) => relative(head, path))).toEqual(['a.js', 'index.js']);
        });
    });

    describe('libraryIsIdentical', () => {
        const dist = 'dist/npm/paseri-lib/src';

        beforeEach(async () => {
            for (const worktree of [base, head]) {
                await put(worktree, `${dist}/index.js`, 'export const x = 1;\n');
                await put(worktree, `${dist}/introspect/array.js`, 'export const y = 1;\n');
            }
        });

        it('is true for equal trees', async () => {
            expect(await libraryIsIdentical(base, head, typescript)).toBe(true);
        });

        it('is false when head has an extra file', async () => {
            await put(head, `${dist}/extra.js`, 'export const z = 1;\n');
            expect(await libraryIsIdentical(base, head, typescript)).toBe(false);
        });

        it('is false when only base has a file', async () => {
            await put(base, `${dist}/extra.js`, 'export const z = 1;\n');
            expect(await libraryIsIdentical(base, head, typescript)).toBe(false);
        });

        it('ignores a difference in introspect', async () => {
            await put(head, `${dist}/introspect/array.js`, 'export const y = 2;\n');
            expect(await libraryIsIdentical(base, head, typescript)).toBe(true);
        });
    });

    describe('internalClosureIsIdentical', () => {
        const dist = 'dist/npm/paseri-lib/src';

        beforeEach(async () => {
            for (const worktree of [base, head]) {
                await put(worktree, `${dist}/internal/index.js`, "export { x } from '../issue.js';\n");
                await put(worktree, `${dist}/issue.js`, 'export const x = 1;\n');
                await put(worktree, `${dist}/unrelated.js`, 'export const u = 1;\n');
            }
        });

        it('is true when the closure matches after normalising', async () => {
            await put(head, `${dist}/issue.js`, '// note\nexport const x = 1;\n');
            expect(await internalClosureIsIdentical(base, head, typescript)).toBe(true);
        });

        it('is false when a file in the closure changes', async () => {
            await put(head, `${dist}/issue.js`, 'export const x = 2;\n');
            expect(await internalClosureIsIdentical(base, head, typescript)).toBe(false);
        });

        it('ignores a change outside the closure', async () => {
            await put(head, `${dist}/unrelated.js`, 'export const u = 2;\n');
            expect(await internalClosureIsIdentical(base, head, typescript)).toBe(true);
        });

        it('is false when base has no internal entry', async () => {
            await rm(join(base, `${dist}/internal/index.js`));
            expect(await internalClosureIsIdentical(base, head, typescript)).toBe(false);
        });

        it('is false when head has no internal entry', async () => {
            await rm(join(head, `${dist}/internal/index.js`));
            expect(await internalClosureIsIdentical(base, head, typescript)).toBe(false);
        });

        it('is false when the closure differs in membership', async () => {
            await put(
                head,
                `${dist}/internal/index.js`,
                "export { x } from '../issue.js';\nexport { u } from '../unrelated.js';\n",
            );
            expect(await internalClosureIsIdentical(base, head, typescript)).toBe(false);
        });
    });
});

describe('compiledModuleIsIdentical', () => {
    it('requires the same source and identical code behind every Paseri import', () => {
        fc.assert(
            fc.property(
                fc.record({
                    importsLibrary: fc.boolean(),
                    importsInternal: fc.boolean(),
                    library: fc.boolean(),
                    internal: fc.boolean(),
                    sameSource: fc.boolean(),
                }),
                ({ importsLibrary, importsInternal, library, internal, sameSource }) => {
                    const lines = [];
                    if (importsLibrary) {
                        lines.push(LIBRARY_IMPORT);
                    }
                    if (importsInternal) {
                        lines.push(INTERNAL_IMPORT);
                    }
                    lines.push('const schema = 1;');
                    const head = lines.join('\n');
                    const base = sameSource ? head : `${head}\nconst extra = 2;`;
                    const expected = sameSource && (!importsLibrary || library) && (!importsInternal || internal);

                    expect(compiledModuleIsIdentical(base, head, { library, internal }, typescript)).toBe(expected);
                },
            ),
        );
    });

    it('is false when base has no such module', () => {
        expect(
            compiledModuleIsIdentical(undefined, INTERNAL_IMPORT, { library: true, internal: true }, typescript),
        ).toBe(false);
    });

    it('is false when the module imports anything else', () => {
        const source = `${INTERNAL_IMPORT}\nimport { helper } from './helper.ts';`;
        expect(compiledModuleIsIdentical(source, source, { library: true, internal: true }, typescript)).toBe(false);
    });
});
