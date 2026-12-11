import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import fc from 'fast-check';
import { BUN_LOAD_FILTER, bunLoader, isLabelledFile, unsupportedRuntimeMessage } from './runtime-support.ts';

// Bun 1.4.5 reads JSX in `.js`, `.jsx` and `.tsx` files by default, and in no others.
it("gives each file Bun's default loader", () => {
    const extensions = ['js', 'jsx', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'tsx'];
    expect(extensions.map((extension) => bunLoader(`/app/src/file.${extension}`))).toEqual([
        'jsx',
        'jsx',
        'js',
        'js',
        'ts',
        'ts',
        'ts',
        'tsx',
    ]);
});

it("labels a project's own script files", () => {
    expect([
        isLabelledFile('file:///app/src/schemas.ts'),
        isLabelledFile('file:///app/src/rules.mjs'),
        isLabelledFile('file:///app/src/form.tsx'),
        isLabelledFile('file:///app/src/npm/helpers.ts'),
        isLabelledFile('file:///C:/app/src/schemas.ts'),
        isLabelledFile('file:///home/me/@acme/app@2.0.0/src/schemas.ts'),
    ]).toEqual([true, true, true, true, true, true]);
});

it('leaves files from installed packages unlabelled', () => {
    expect([
        isLabelledFile('file:///app/node_modules/package/index.js'),
        isLabelledFile('file:///app/node_modules/.deno/package@1.0.0/node_modules/package/index.js'),
        isLabelledFile(
            'file:///Users/me/Library/Caches/deno/npm/registry.npmjs.org/libphonenumber-js/1.13.18/min/exports/isValidPhoneNumber.js',
        ),
        isLabelledFile('file:///home/me/.cache/deno/npm/registry.npmjs.org/@scope/package/2.0.0/index.js'),
        isLabelledFile('file:///C:/Users/me/AppData/Local/deno/npm/registry.npmjs.org/package/1.0.0_1/index.js'),
        isLabelledFile('file:///home/me/.cache/deno/npm/npm.example.com/package/1.0.0/index.js'),
        isLabelledFile('file:///Users/me/.bun/install/cache/react@19.3.1@@@1/jsx-dev-runtime.js'),
        isLabelledFile('file:///home/me/.bun/install/cache/@scope/package@2.0.0-beta.1@@@1/index.js'),
        isLabelledFile('file:///srv/bun-cache/package@1.0.0@@@2/lib/index.mjs'),
    ]).toEqual([false, false, false, false, false, false, false, false, false]);
});

it("hands Bun a project's own script files and no others", () => {
    expect([
        BUN_LOAD_FILTER.test('/app/src/schemas.ts'),
        BUN_LOAD_FILTER.test('/home/me/@acme/app@2.0.0/src/form.tsx'),
        BUN_LOAD_FILTER.test('C:\\app\\src\\schemas.ts'),
        BUN_LOAD_FILTER.test('/app/node_modules/package/index.js'),
        BUN_LOAD_FILTER.test('C:\\app\\node_modules\\package\\index.js'),
        BUN_LOAD_FILTER.test('/Users/me/.bun/install/cache/react@19.3.1@@@1/jsx-dev-runtime.js'),
        BUN_LOAD_FILTER.test('/home/me/.bun/install/cache/@scope/package@2.0.0-beta.1@@@1/index.js'),
        BUN_LOAD_FILTER.test('C:\\Users\\me\\.bun\\install\\cache\\package@1.0.0@@@1\\index.js'),
        BUN_LOAD_FILTER.test('/app/src/data.json'),
    ]).toEqual([true, true, true, false, false, false, false, false, false]);
});

it('leaves files that are not local scripts unlabelled', () => {
    expect([
        isLabelledFile('file:///app/src/data.json'),
        isLabelledFile('https://jsr.io/@std/assert/1.0.0/equals.ts'),
    ]).toEqual([false, false]);
});

// The minimum versions the docs give.
const DOCUMENTED_MINIMUMS = { Node: [22, 18, 0], Deno: [2, 8, 3], Bun: [1, 2, 22] } as const;

// A version part equal to the minimum's or near it, so the boundary comes up often, or anywhere up to 99.
function versionPart(minimum: number): fc.Arbitrary<number> {
    return fc.oneof(fc.constant(minimum), fc.integer({ min: Math.max(0, minimum - 2), max: minimum + 2 }), fc.nat(99));
}

it('accepts a runtime from its minimum version on, and names that minimum to an older one', () => {
    const versions = fc.constantFrom('Node', 'Deno', 'Bun').chain((name) => {
        const [major, minor, patch] = DOCUMENTED_MINIMUMS[name];
        return fc.record({
            name: fc.constant(name),
            parts: fc.tuple(versionPart(major), versionPart(minor), versionPart(patch)),
            suffix: fc.constantFrom('', '-canary.3', '+build.7', '-canary.1+abc123'),
        });
    });
    fc.assert(
        fc.property(versions, ({ name, parts, suffix }) => {
            const minimum = DOCUMENTED_MINIMUMS[name];
            // Parts below 100 keep their order when weighted by powers of 100.
            const weight = ([major, minor, patch]: readonly number[]): number =>
                (major ?? 0) * 10_000 + (minor ?? 0) * 100 + (patch ?? 0);
            const version = `${parts.join('.')}${suffix}`;
            const expected =
                weight(parts) >= weight(minimum)
                    ? undefined
                    : `@paseri/compiler/register needs ${name} ${minimum.join('.')} or later, and this is ${name} ${version}.`;
            expect(unsupportedRuntimeMessage({ name, version })).toBe(expected);
        }),
        { numRuns: 1000 },
    );
});
