import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import fc from 'fast-check';
import { callerFile } from './_frame.ts';

// Node, Firefox and Safari frames can't be produced under Deno, so stacks are built from captured frame shapes.
const self = 'file:///lib/introspect/_callsite.ts';
const selfFrames = [`    at captureCallerFile (${self}:30:19)`, `    at Schema.refine (${self}:52:26)`];
const later = 'file:///app/node_modules/vite/dist/node/module-runner.js:1:2';

// URLs that differ only in percent-encoding (`[` or `%5B`) name the same file, so results are compared as paths.
function pathOf(url: string | undefined): string | undefined {
    return url === undefined ? undefined : fileURLToPath(url);
}

function v8Stack(callerFrame: string): string {
    return ['Error', ...selfFrames, callerFrame, `    at ModuleRunner.directRequest (${later})`].join('\n');
}

const segment = fc
    .string({ unit: fc.constantFrom(...'abcXYZ019 ()[]@,-_.é漢'.split('')), minLength: 1, maxLength: 8 })
    .filter((name) => name !== '.' && name !== '..');
const absolutePath = fc.array(segment, { minLength: 1, maxLength: 4 }).map((names) => `/${names.join('/')}.ts`);
const position = fc.tuple(fc.nat(9999), fc.nat(999)).map(([line, column]) => `${line + 1}:${column + 1}`);

describe('callerFile', () => {
    it('returns the file of the first frame after its own, in every runtime format', () => {
        fc.assert(
            fc.property(absolutePath, position, (path, at) => {
                const url = pathToFileURL(path).href;
                // Vite's module runner names code by its path as a URL parser writes it: spaces and non-ASCII encoded.
                const vitePath = new URL(path, 'file:///').pathname;
                const callerFrames = [
                    `    at fn (${url}:${at})`,
                    `    at ${url}:${at}`,
                    // Vite's module runner on Node.
                    `    at eval (${vitePath}:${at})`,
                    `    at ${vitePath}:${at}`,
                    // Vite's module runner on Deno.
                    `    at eval (${vitePath}, <anonymous>:${at})`,
                    // A CommonJS module on Node: the raw path.
                    `    at Object.<anonymous> (${path}:${at})`,
                ];
                for (const frame of callerFrames) {
                    expect(pathOf(callerFile(v8Stack(frame), self))).toBe(path);
                }
                const spiderMonkeyStack = [
                    `captureCallerFile@${self}:30:19`,
                    `@${url}:${at}`,
                    `directRequest@${later}`,
                ];
                expect(pathOf(callerFile(spiderMonkeyStack.join('\n'), self))).toBe(path);
            }),
        );
    });

    it('reads # and ? in a raw path as part of it, as Bun and CommonJS on Node write them', () => {
        const rawSegment = fc
            .string({ unit: fc.constantFrom(...'abc019 #?()@é'.split('')), minLength: 1, maxLength: 8 })
            .filter((name) => name !== '.' && name !== '..');
        const rawPath = fc.array(rawSegment, { minLength: 1, maxLength: 4 }).map((names) => `/${names.join('/')}.ts`);
        fc.assert(
            fc.property(rawPath, position, (path, at) => {
                for (const frame of [`    at Object.<anonymous> (${path}:${at})`, `    at ${path}:${at}`]) {
                    expect(pathOf(callerFile(v8Stack(frame), self))).toBe(path);
                }
            }),
        );
    });

    it("finds its own frames on Bun when Paseri's path holds a #", () => {
        // Bun writes frames as raw paths, and import.meta.url with `#` encoded.
        const ownPath = '/work/c#-tools/node_modules/paseri/introspect/_callsite.ts';
        const stack = ['Error', `    at captureCallerFile (${ownPath}:30:19)`, '    at /work/c#-tools/schemas.ts:5:42'];
        expect(callerFile(stack.join('\n'), pathToFileURL(ownPath).href)).toBe('file:///work/c%23-tools/schemas.ts');
    });

    it('returns a file URL for a Windows drive path', () => {
        expect(callerFile(v8Stack('    at eval (C:/Users/me/(app)/a.ts:5:42)'), self)).toBe(
            'file:///C:/Users/me/(app)/a.ts',
        );
        expect(callerFile(v8Stack('    at C:\\Users\\me\\a.ts:5:42'), self)).toBe('file:///C:/Users/me/a.ts');
    });

    it('returns undefined when the first frame after its own names no file, rather than reading a later one', () => {
        expect(callerFile(v8Stack('    at new Promise (<anonymous>)'), self)).toBeUndefined();
        expect(callerFile(v8Stack('    at node:internal/modules/run_main:1:2'), self)).toBeUndefined();
    });

    it('returns undefined for a SpiderMonkey frame in code run by eval or Function', () => {
        for (const frame of [
            'anonymous@file:///app/a.js line 2 > Function:1:2',
            '@file:///app/a.js line 7 > eval:1:5',
        ]) {
            const stack = [`captureCallerFile@${self}:30:19`, frame, `directRequest@${later}`].join('\n');
            expect(callerFile(stack, self)).toBeUndefined();
        }
    });

    it('returns undefined when no frame is its own', () => {
        expect(callerFile(['Error', '    at fn (file:///app/a.ts:1:2)'].join('\n'), self)).toBeUndefined();
    });
});
