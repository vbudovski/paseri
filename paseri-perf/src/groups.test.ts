import { readdir, readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import * as typescript from '@typescript/typescript6';
import fc from 'fast-check';
import { publishedChanges } from '../../bin/lib/workspace.ts';
import type { GroupName } from '../cases/_definition.ts';
import { ALL_GROUPS } from '../cases/_definition.ts';
import type { GroupPattern, Selection } from './groups.ts';
import { choiceFromSelection, parseGroupMap, selectGroups } from './groups.ts';

const rootUrl = new URL('../../', import.meta.url);

async function realPatterns(): Promise<GroupPattern[]> {
    return parseGroupMap(JSON.parse(await Deno.readTextFile(new URL('../groups.json', import.meta.url))));
}

async function publishedSources(): Promise<string[]> {
    const output = await new Deno.Command('git', { args: ['ls-files'], cwd: rootUrl }).output();
    if (!output.success) {
        throw new Error(`git ls-files failed: ${new TextDecoder().decode(output.stderr)}`);
    }
    const files = new TextDecoder()
        .decode(output.stdout)
        .split('\n')
        .filter((line) => line !== '');
    const published = await publishedChanges(rootUrl, files);

    return published.filter((path) => /^[^/]+\/src\/.+\.ts$/.test(path));
}

const SOURCE_FOLDERS = ['paseri-lib/src', 'paseri-compiler/src'] as const;

// Files that import every kind but run each only for its own schemas, so their imports don't carry their groups.
const DISPATCHERS: ReadonlyMap<string, string> = new Map([
    ['paseri-lib/src/index.ts', 'the package entry re-exports every schema'],
    ['paseri-lib/src/schemas/index.ts', 're-exports every schema kind'],
    ['paseri-lib/src/introspect/index.ts', 'hands each schema to its own kind'],
    ['paseri-compiler/src/index.ts', 'the package entry re-exports the compiler'],
    ['paseri-compiler/src/toSource.ts', 'hands each schema to its own emitter'],
]);

// Imported files that select nothing, so no group's timing depends on them.
const NOT_MEASURED_IMPORTS: ReadonlyMap<string, string> = new Map([
    ['paseri-lib/src/message.ts', 'builds issue messages, which no case times'],
]);

async function sourceFiles(): Promise<string[]> {
    const files: string[] = [];
    for (const folder of SOURCE_FOLDERS) {
        const entries = await readdir(fileURLToPath(new URL(folder, rootUrl)), { recursive: true });
        for (const entry of entries) {
            if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
                files.push(posix.join(folder, entry));
            }
        }
    }
    return files.toSorted();
}

function selection(overrides: Partial<Selection>): Selection {
    return { areaGroups: new Set(), shared: false, notMeasured: [], unmapped: [], ...overrides };
}

describe('parseGroupMap', () => {
    it('returns the entries of a valid map', () => {
        const patterns = [
            { pattern: 'a/**', selects: ['array', 'set'] },
            { pattern: 'b.ts', selects: 'shared' },
            { pattern: 'c.ts', selects: 'not-measured' },
        ];

        expect(parseGroupMap({ patterns })).toEqual(patterns);
    });

    it('throws on a non-object', () => {
        fc.assert(
            fc.property(
                fc.oneof(
                    fc.constant(null),
                    fc.constant(undefined),
                    fc.boolean(),
                    fc.double(),
                    fc.bigInt(),
                    fc.string(),
                ),
                (json) => {
                    expect(() => parseGroupMap(json)).toThrow();
                },
            ),
        );
    });

    it('throws naming the entry that has no pattern', () => {
        const json = { patterns: [{ pattern: 'a.ts', selects: 'shared' }, { selects: 'shared' }] };

        expect(() => parseGroupMap(json)).toThrow('entry 1');
    });

    it('throws on patterns that are not a list', () => {
        fc.assert(
            fc.property(
                fc.anything().filter((patterns) => !Array.isArray(patterns)),
                (patterns) => {
                    expect(() => parseGroupMap({ patterns })).toThrow(
                        'groups.json must be an object with a patterns list',
                    );
                },
            ),
        );
    });

    it('throws naming the entry and the fault for each kind of bad selects', () => {
        const knownGroup = fc.constantFrom(...ALL_GROUPS);
        const wrongType = fc
            .anything()
            .filter((selects) => !Array.isArray(selects) && selects !== 'shared' && selects !== 'not-measured')
            .map((selects) => ({ selects, message: 'must select a list of groups, "shared" or "not-measured"' }));
        const empty = fc.constant({ selects: [], message: 'must select at least one group' });
        const withUnknownGroup = fc
            .tuple(
                fc.array(knownGroup),
                fc.anything().filter((item) => !ALL_GROUPS.some((group) => group === item)),
                fc.array(knownGroup),
            )
            .map(([before, unknown, after]) => ({
                selects: [...before, unknown, ...after],
                message: `selects unknown group ${JSON.stringify(unknown)}`,
            }));
        fc.assert(
            fc.property(fc.oneof(wrongType, empty, withUnknownGroup), ({ selects, message }) => {
                const json = {
                    patterns: [
                        { pattern: 'a.ts', selects: 'shared' },
                        { pattern: 'b.ts', selects },
                    ],
                };
                expect(() => parseGroupMap(json)).toThrow(`groups.json entry 1 (b.ts) ${message}`);
            }),
        );
    });
});

describe('selectGroups', () => {
    const patterns: GroupPattern[] = [
        { pattern: 'paseri-lib/src/schemas/array.ts', selects: ['array'] },
        { pattern: 'paseri-lib/src/schemas/bounds.ts', selects: ['number'] },
        { pattern: 'paseri-lib/src/schemas/bounds.ts', selects: ['bigint'] },
        { pattern: 'paseri-lib/src/schemas/schema.ts', selects: 'shared' },
        { pattern: 'paseri-lib/src/message.ts', selects: 'not-measured' },
    ];

    it('puts an area file into its group', () => {
        expect(selectGroups(['paseri-lib/src/schemas/array.ts'], patterns)).toEqual(
            selection({ areaGroups: new Set(['array']) }),
        );
    });

    it('marks a shared file as shared', () => {
        expect(selectGroups(['paseri-lib/src/schemas/schema.ts'], patterns)).toEqual(selection({ shared: true }));
    });

    it('lists a not-measured file as not measured', () => {
        expect(selectGroups(['paseri-lib/src/message.ts'], patterns)).toEqual(
            selection({ notMeasured: ['paseri-lib/src/message.ts'] }),
        );
    });

    it('lists an unknown path as unmapped', () => {
        expect(selectGroups(['paseri-lib/src/unknown.ts'], patterns)).toEqual(
            selection({ unmapped: ['paseri-lib/src/unknown.ts'] }),
        );
    });

    it('puts a file matching two patterns into both groups', () => {
        expect(selectGroups(['paseri-lib/src/schemas/bounds.ts'], patterns)).toEqual(
            selection({ areaGroups: new Set(['number', 'bigint']) }),
        );
    });
});

describe('choiceFromSelection', () => {
    it('runs the full area groups and no representative groups for an area change', () => {
        expect(choiceFromSelection(selection({ areaGroups: new Set(['array']) }))).toEqual({
            fullGroups: new Set(['array']),
            representativeGroups: new Set(),
        });
    });

    it('runs every representative group for a shared change', () => {
        const choice = choiceFromSelection(selection({ shared: true }));

        expect(choice).toEqual({ fullGroups: new Set(), representativeGroups: new Set(ALL_GROUPS) });
        expect(choice.representativeGroups.size).toBe(16);
    });

    it('runs the full area groups and the other representative groups for both', () => {
        const choice = choiceFromSelection(selection({ areaGroups: new Set(['array']), shared: true }));

        expect(choice).toEqual({
            fullGroups: new Set(['array']),
            representativeGroups: new Set(ALL_GROUPS.filter((group) => group !== 'array')),
        });
        expect(choice.representativeGroups.size).toBe(15);
    });
});

describe('groups.json', () => {
    it('maps every published source file', async () => {
        const sources = await publishedSources();

        expect(sources.length).toBeGreaterThan(0);
        expect(selectGroups(sources, await realPatterns()).unmapped).toEqual([]);
    });

    it('selects every group except real-world', async () => {
        const selected = new Set<GroupName>();
        for (const { selects } of await realPatterns()) {
            if (typeof selects === 'string') {
                continue;
            }
            for (const group of selects) {
                selected.add(group);
            }
        }

        expect(selected).toEqual(new Set(ALL_GROUPS.filter((group) => group !== 'real-world')));
    });

    it('selects array and strip for the array schema', async () => {
        expect(selectGroups(['paseri-lib/src/schemas/array.ts'], await realPatterns())).toEqual(
            selection({ areaGroups: new Set(['array', 'strip']) }),
        );
    });

    it('selects array alone for the array introspection', async () => {
        expect(selectGroups(['paseri-lib/src/introspect/array.ts'], await realPatterns())).toEqual(
            selection({ areaGroups: new Set(['array']) }),
        );
    });

    it('selects nothing else for a not-measured file', async () => {
        const patterns = await realPatterns();
        for (const file of await publishedSources()) {
            const fileSelection = selectGroups([file], patterns);
            if (fileSelection.notMeasured.length === 0) {
                continue;
            }

            expect({ file, selection: fileSelection }).toEqual({
                file,
                selection: selection({ notMeasured: [file] }),
            });
        }
    });

    it('gives every imported file the groups of the code that imports it', async () => {
        const patterns = await realPatterns();
        const files = await sourceFiles();
        const known = new Set(files);
        const failures: string[] = [];
        for (const importer of files) {
            const from = selectGroups([importer], patterns);
            if (DISPATCHERS.has(importer) || from.unmapped.length > 0 || from.notMeasured.length > 0) {
                continue;
            }
            const source = await readFile(fileURLToPath(new URL(importer, rootUrl)), 'utf8');
            for (const { fileName } of typescript.preProcessFile(source, true, true).importedFiles) {
                const imported = posix.join(posix.dirname(importer), fileName);
                if (!fileName.startsWith('.') || NOT_MEASURED_IMPORTS.has(imported)) {
                    continue;
                }
                if (!known.has(imported)) {
                    failures.push(`${importer} imports ${fileName}, which isn't a listed source file`);
                    continue;
                }
                const to = selectGroups([imported], patterns);
                const lacking = from.shared
                    ? ['shared']
                    : [...from.areaGroups].filter((group) => !to.areaGroups.has(group));
                if (!to.shared && lacking.length > 0) {
                    failures.push(`${importer} imports ${imported}, which lacks ${lacking.join(', ')}`);
                }
            }
        }

        expect(files.length).toBeGreaterThan(0);
        expect(failures).toEqual([]);
    });

    const crossKindFiles: readonly (readonly [string, readonly GroupName[], boolean])[] = [
        ['paseri-compiler/src/emitters/object/outline.ts', ['object', 'map', 'set', 'union', 'strip'], false],
        ['paseri-compiler/src/emitters/object/shape.ts', ['object', 'map', 'set', 'union', 'strip'], false],
        ['paseri-compiler/src/emitters/object/common.ts', ['object', 'map', 'set', 'union', 'strip'], true],
        ['paseri-compiler/src/emitters/union/discriminator.ts', ['union', 'object', 'map', 'set', 'strip'], false],
        ['paseri-compiler/src/emitters/enum.ts', ['primitives', 'union', 'strip'], false],
        ['paseri-compiler/src/emitters/string.ts', ['string', 'object', 'map', 'set', 'union', 'strip'], false],
        ['paseri-compiler/src/emitters/refine/index.ts', ['refine-chain', 'object', 'map', 'set', 'union'], true],
        ['paseri-compiler/src/emitters/refine/callback.ts', ['refine-chain', 'object', 'map', 'set', 'union'], true],
        ['paseri-lib/src/schemas/object.ts', ['object', 'union', 'strip'], false],
        ['paseri-lib/src/schemas/literal.ts', ['primitives', 'union', 'strip'], false],
        ['paseri-lib/src/introspect/_callback.ts', ['refine-chain'], false],
    ];
    for (const [file, groups, shared] of crossKindFiles) {
        it(`selects the groups that import ${file}`, async () => {
            expect(selectGroups([file], await realPatterns())).toEqual(
                selection({ areaGroups: new Set(groups), shared }),
            );
        });
    }
});
