import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCall, assertSpyCalls, spy } from '@std/testing/mock';
import { ExpectedFailure, HttpStatusError } from './failure.ts';
import type { ColumnIo, ResolvedColumn } from './node-versions.ts';
import { parseReleaseIndex, platformFile, pruneDownloads, resolveColumns, selectColumns } from './node-versions.ts';

const fixtureText = await Deno.readTextFile(new URL('./__fixtures__/node-index.json', import.meta.url));

async function nvmFolder(versions: readonly string[]): Promise<string> {
    const directory = await Deno.makeTempDir();
    for (const version of versions) {
        const binDirectory = `${directory}/versions/node/${version}/bin`;
        await Deno.mkdir(binDirectory, { recursive: true });
        await Deno.writeTextFile(`${binDirectory}/node`, '');
    }
    return directory;
}

function makeIo(overrides: Partial<ColumnIo>): ColumnIo {
    return {
        fetchText: () => Promise.resolve(fixtureText),
        locations: { nvmDirectory: '/nonexistent', cacheDirectory: '/nonexistent' },
        platform: 'darwin',
        arch: 'arm64',
        download: () => Promise.reject(new Error('unexpected download')),
        readV8Version: () => Promise.resolve('15.0.0.0'),
        log: () => {},
        ...overrides,
    };
}

describe('platformFile', () => {
    it('maps the supported platforms', () => {
        expect(platformFile('darwin', 'arm64')).toBe('osx-arm64-tar');
        expect(platformFile('darwin', 'x64')).toBe('osx-x64-tar');
        expect(platformFile('linux', 'x64')).toBe('linux-x64');
        expect(platformFile('linux', 'arm64')).toBe('linux-arm64');
    });

    it('throws for an unsupported platform', () => {
        expect(() => platformFile('win32', 'x64')).toThrow();
    });
});

describe('parseReleaseIndex', () => {
    it('reads the version and files of each entry', () => {
        const releases = parseReleaseIndex(JSON.parse(fixtureText));
        expect(releases[0]?.version).toBe('v28.0.0-alpha.0.0.0');
        expect(releases.map((release) => release.version)).toContain('v24.24.0');
    });

    it('throws naming an entry without files', () => {
        expect(() => parseReleaseIndex([{ version: 'v2.0.0', files: [] }, { version: 'v1.0.0' }])).toThrow(
            'Node release index entry 1 (v1.0.0) lacks a version or files',
        );
    });

    it('throws naming an entry without a version', () => {
        expect(() => parseReleaseIndex([{ files: [] }])).toThrow(
            'Node release index entry 0 (no version) lacks a version or files',
        );
    });

    it('throws when the index is not an array', () => {
        expect(() => parseReleaseIndex({})).toThrow();
    });
});

describe('selectColumns', () => {
    it('picks the newest line and the newest stable release', () => {
        expect(selectColumns(['v24.24.0', 'v26.15.0', 'v27.0.0-alpha.0.3.0'])).toEqual({
            newestLine: 'v27.0.0-alpha.0.3.0',
            newestStable: 'v26.15.0',
        });
    });
});

describe('resolveColumns', () => {
    it('resolves the newest line and newest stable from the index', async () => {
        const nvmDirectory = await nvmFolder(['v27.0.0-alpha.0.3.0', 'v26.15.0']);
        try {
            const readV8Version = spy((binary: string) => Promise.resolve(`v8 of ${binary}`));
            const result = await resolveColumns(
                makeIo({ locations: { nvmDirectory, cacheDirectory: '/nonexistent' }, readV8Version }),
            );
            expect(result.versionCheckSkip).toBeUndefined();
            expect(result.columns.map((column) => [column.label, column.version])).toEqual([
                ['newest line', 'v27.0.0-alpha.0.3.0'],
                ['newest stable', 'v26.15.0'],
            ]);
            expect(result.columns[0]?.binary).toBe(`${nvmDirectory}/versions/node/v27.0.0-alpha.0.3.0/bin/node`);
            expect(result.columns[1]?.v8).toBe(`v8 of ${nvmDirectory}/versions/node/v26.15.0/bin/node`);
            assertSpyCalls(readV8Version, 2);
        } finally {
            await Deno.remove(nvmDirectory, { recursive: true });
        }
    });

    it('returns one column when the newest line is stable', async () => {
        const stableOnly = JSON.stringify(
            parseReleaseIndex(JSON.parse(fixtureText)).filter((release) => !release.version.includes('-')),
        );
        const nvmDirectory = await nvmFolder(['v26.15.0']);
        try {
            const result = await resolveColumns(
                makeIo({
                    fetchText: () => Promise.resolve(stableOnly),
                    locations: { nvmDirectory, cacheDirectory: '/nonexistent' },
                }),
            );
            expect(result.columns.map((column) => [column.label, column.version])).toEqual([
                ['newest stable', 'v26.15.0'],
            ]);
        } finally {
            await Deno.remove(nvmDirectory, { recursive: true });
        }
    });

    describe('with a release index it cannot read', () => {
        function jsonError(text: string): string {
            try {
                JSON.parse(text);
            } catch (error) {
                return error instanceof Error ? error.message : String(error);
            }
            throw new Error('expected text that is not JSON');
        }

        async function expectNvmFallback(indexText: string, reason: string): Promise<void> {
            const nvmDirectory = await nvmFolder(['v24.16.0', 'v26.13.1']);
            try {
                const log = spy((_line: string) => {});
                const result = await resolveColumns(
                    makeIo({
                        fetchText: () => Promise.resolve(indexText),
                        locations: { nvmDirectory, cacheDirectory: '/nonexistent' },
                        log,
                    }),
                );
                assertSpyCall(log, 0, {
                    args: [
                        `Node version check skipped (nodejs.org's release index couldn't be read: ${reason}): using the newest versions installed with nvm.`,
                    ],
                });
                assertSpyCalls(log, 1);
                expect(result.versionCheckSkip).toBe('unreadable');
                expect(result.columns.map((column) => [column.label, column.version])).toEqual([
                    ['newest stable', 'v26.13.1'],
                ]);
            } finally {
                await Deno.remove(nvmDirectory, { recursive: true });
            }
        }

        it('falls back to nvm, naming the entry that lacks its files', async () => {
            const index = JSON.stringify([{ version: 'v27.0.0', files: ['osx-arm64-tar'] }, { version: 'v26.1.0' }]);
            await expectNvmFallback(index, 'Node release index entry 1 (v26.1.0) lacks a version or files');
        });

        it('falls back to nvm when the index is not JSON', async () => {
            const page = '<html><body>Service unavailable</body></html>';
            await expectNvmFallback(page, jsonError(page));
        });
    });

    describe('offline with no usable nvm version', () => {
        async function offlineFailure(nvmDirectory: string, overrides: Partial<ColumnIo> = {}): Promise<unknown> {
            const offline = makeIo({
                fetchText: () => Promise.reject(new Error('offline')),
                locations: { nvmDirectory, cacheDirectory: '/nonexistent' },
                ...overrides,
            });
            return await resolveColumns(offline).then(
                () => undefined,
                (error: unknown) => error,
            );
        }

        interface OfflineCause {
            readonly name: string;
            readonly fetchText: ColumnIo['fetchText'];
            readonly reason: string;
            readonly advice: string;
        }

        const offlineCauses: readonly OfflineCause[] = [
            {
                name: "nodejs.org didn't answer",
                fetchText: () => Promise.reject(new Error('offline')),
                reason: 'offline',
                advice: 'Connect to the internet, or install one with nvm.',
            },
            {
                name: 'nodejs.org answered with an error status',
                fetchText: () => Promise.reject(new HttpStatusError('https://nodejs.org/dist/index.json answered 503')),
                reason: "nodejs.org's release index couldn't be read: https://nodejs.org/dist/index.json answered 503",
                advice: "Install one with nvm, or try again once nodejs.org's release index can be read.",
            },
            {
                name: "the release index couldn't be read",
                fetchText: () => Promise.resolve('[{}]'),
                reason: "nodejs.org's release index couldn't be read: Node release index entry 0 (no version) lacks a version or files",
                advice: "Install one with nvm, or try again once nodejs.org's release index can be read.",
            },
        ];

        function expectedMessage(nvmDirectory: string, cause: OfflineCause): string {
            return `Node version check skipped (${cause.reason}), and nvm has no stable Node version in ${nvmDirectory}. ${cause.advice}`;
        }

        for (const cause of offlineCauses) {
            it(`logs nothing and names the reason and its advice when ${cause.name}`, async () => {
                const nvmDirectory = await nvmFolder(['v27.0.0-alpha.0']);
                try {
                    const log = spy((_line: string) => {});
                    const error = await offlineFailure(nvmDirectory, { fetchText: cause.fetchText, log });
                    expect(error instanceof Error ? error.message : error).toBe(expectedMessage(nvmDirectory, cause));
                    assertSpyCalls(log, 0);
                } finally {
                    await Deno.remove(nvmDirectory, { recursive: true });
                }
            });

            it(`says what to do when there is no nvm folder and ${cause.name}`, async () => {
                const parent = await Deno.makeTempDir();
                try {
                    const nvmDirectory = `${parent}/.nvm`;
                    const error = await offlineFailure(nvmDirectory, { fetchText: cause.fetchText });
                    expect(error).toBeInstanceOf(ExpectedFailure);
                    expect(error instanceof Error ? error.message : error).toBe(expectedMessage(nvmDirectory, cause));
                } finally {
                    await Deno.remove(parent, { recursive: true });
                }
            });

            it(`says what to do when the nvm folder holds no Node version and ${cause.name}`, async () => {
                const nvmDirectory = await Deno.makeTempDir();
                try {
                    await Deno.mkdir(`${nvmDirectory}/versions/node`, { recursive: true });
                    const error = await offlineFailure(nvmDirectory, { fetchText: cause.fetchText });
                    expect(error).toBeInstanceOf(ExpectedFailure);
                    expect(error instanceof Error ? error.message : error).toBe(expectedMessage(nvmDirectory, cause));
                } finally {
                    await Deno.remove(nvmDirectory, { recursive: true });
                }
            });

            it(`says what to do when nvm holds only prereleases and ${cause.name}`, async () => {
                const nvmDirectory = await nvmFolder(['v27.0.0-alpha.0']);
                try {
                    const error = await offlineFailure(nvmDirectory, { fetchText: cause.fetchText });
                    expect(error).toBeInstanceOf(ExpectedFailure);
                    expect(error instanceof Error ? error.message : error).toBe(expectedMessage(nvmDirectory, cause));
                } finally {
                    await Deno.remove(nvmDirectory, { recursive: true });
                }
            });
        }

        it('passes on the error when the nvm versions folder is not a folder', async () => {
            const nvmDirectory = await Deno.makeTempDir();
            try {
                await Deno.mkdir(`${nvmDirectory}/versions`);
                await Deno.writeTextFile(`${nvmDirectory}/versions/node`, '');
                const error = await offlineFailure(nvmDirectory);
                expect(error).not.toBeInstanceOf(ExpectedFailure);
                expect(error instanceof Error && 'code' in error ? error.code : error).toBe('ENOTDIR');
            } finally {
                await Deno.remove(nvmDirectory, { recursive: true });
            }
        });
    });

    it('falls back to the installed versions when the index cannot be fetched, and says why', async () => {
        const nvmDirectory = await nvmFolder(['v24.16.0', 'v26.13.1']);
        try {
            const log = spy((_line: string) => {});
            const result = await resolveColumns(
                makeIo({
                    fetchText: () => Promise.reject(new Error('fetch failed\nconnect ECONNREFUSED  \n')),
                    locations: { nvmDirectory, cacheDirectory: '/nonexistent' },
                    log,
                }),
            );
            assertSpyCall(log, 0, {
                args: [
                    'Node version check skipped (fetch failed; connect ECONNREFUSED): using the newest versions installed with nvm.',
                ],
            });
            assertSpyCalls(log, 1);
            expect(result.versionCheckSkip).toBe('unanswered');
            expect(result.columns.map((column) => [column.label, column.version])).toEqual([
                ['newest stable', 'v26.13.1'],
            ]);
        } finally {
            await Deno.remove(nvmDirectory, { recursive: true });
        }
    });
});

describe('pruneDownloads', () => {
    const newestStable: ResolvedColumn = {
        label: 'newest stable',
        version: 'v26.15.1',
        binary: '/cache/v26.15.1/bin/node',
        v8: '14.6.2',
    };
    const checked = { columns: [newestStable], versionCheckSkip: undefined };

    // A checkout whose download cache holds two versions.
    async function checkoutWithCache(): Promise<{ readonly checkout: string; readonly cacheDirectory: string }> {
        const checkout = await Deno.makeTempDir();
        const cacheDirectory = `${checkout}/paseri-perf/.work/node`;
        for (const version of ['v26.13.1', 'v26.15.1']) {
            await Deno.mkdir(`${cacheDirectory}/${version}/bin`, { recursive: true });
        }
        return { checkout, cacheDirectory };
    }

    async function cachedVersions(cacheDirectory: string): Promise<string[]> {
        return (await Array.fromAsync(Deno.readDir(cacheDirectory))).map((entry) => entry.name).toSorted();
    }

    it("removes the other versions when it compares the cache's own checkout, after a version check", async () => {
        const { checkout, cacheDirectory } = await checkoutWithCache();
        const linkFolder = await Deno.makeTempDir();
        try {
            // The compared repository names the checkout through a symlink, so the two spellings differ.
            const link = `${linkFolder}/checkout`;
            await Deno.symlink(checkout, link);
            await pruneDownloads({ cacheDirectory, cacheCheckout: checkout, comparedRepository: link }, checked);
            expect(await cachedVersions(cacheDirectory)).toEqual(['v26.15.1']);
        } finally {
            await Deno.remove(linkFolder, { recursive: true });
            await Deno.remove(checkout, { recursive: true });
        }
    });

    for (const cause of ['unanswered', 'unreadable'] as const) {
        it(`keeps every download when the version check was skipped (${cause})`, async () => {
            const { checkout, cacheDirectory } = await checkoutWithCache();
            try {
                const scope = { cacheDirectory, cacheCheckout: checkout, comparedRepository: checkout };
                await pruneDownloads(scope, { ...checked, versionCheckSkip: cause });
                expect(await cachedVersions(cacheDirectory)).toEqual(['v26.13.1', 'v26.15.1']);
            } finally {
                await Deno.remove(checkout, { recursive: true });
            }
        });
    }

    it('keeps every download when it compares another repository, such as a test clone', async () => {
        const { checkout, cacheDirectory } = await checkoutWithCache();
        const clone = await Deno.makeTempDir();
        try {
            await pruneDownloads({ cacheDirectory, cacheCheckout: checkout, comparedRepository: clone }, checked);
            expect(await cachedVersions(cacheDirectory)).toEqual(['v26.13.1', 'v26.15.1']);
        } finally {
            await Deno.remove(clone, { recursive: true });
            await Deno.remove(checkout, { recursive: true });
        }
    });
});
