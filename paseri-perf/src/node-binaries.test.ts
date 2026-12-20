import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { utimes } from 'node:fs/promises';
import { expect } from '@std/expect';
import { describe, it } from '@std/testing/bdd';
import { assertSpyCalls, spy } from '@std/testing/mock';
import { nvmDirectory, pruneNodeCache, resolveNodeBinary, verifyChecksum } from './node-binaries.ts';

function sha256(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
}

async function exists(path: string): Promise<boolean> {
    return await Deno.stat(path).then(
        () => true,
        () => false,
    );
}

describe('verifyChecksum', () => {
    const bytes = new TextEncoder().encode('contents');
    const checksums = `${sha256(bytes)}  node-v1.tar.gz\n${'0'.repeat(64)}  other.tar.gz\n`;

    it('accepts a matching line', () => {
        expect(() => verifyChecksum(bytes, checksums, 'node-v1.tar.gz')).not.toThrow();
    });

    it('throws on a wrong checksum', () => {
        expect(() => verifyChecksum(bytes, checksums, 'other.tar.gz')).toThrow('Checksum mismatch for other.tar.gz');
    });

    it('throws when the file has no line', () => {
        expect(() => verifyChecksum(bytes, checksums, 'missing.tar.gz')).toThrow('No checksum for missing.tar.gz');
    });
});

describe('nvmDirectory', () => {
    it('uses NVM_DIR when it is set', () => {
        expect(nvmDirectory('/opt/nvm', '/Users/someone')).toBe('/opt/nvm');
    });

    it('uses ~/.nvm when NVM_DIR is empty, as nvm does', () => {
        expect(nvmDirectory('', '/Users/someone')).toBe('/Users/someone/.nvm');
    });

    it('uses ~/.nvm when NVM_DIR is unset', () => {
        expect(nvmDirectory(undefined, '/Users/someone')).toBe('/Users/someone/.nvm');
    });
});

describe('resolveNodeBinary', () => {
    const version = 'v99.0.0';

    async function makeLocations(): Promise<{ nvmDirectory: string; cacheDirectory: string }> {
        return { nvmDirectory: await Deno.makeTempDir(), cacheDirectory: await Deno.makeTempDir() };
    }

    async function touchNode(directory: string): Promise<string> {
        await Deno.mkdir(`${directory}/bin`, { recursive: true });
        await Deno.writeTextFile(`${directory}/bin/node`, '');
        return `${directory}/bin/node`;
    }

    it('prefers the nvm copy and never downloads', async () => {
        const locations = await makeLocations();
        try {
            const log = spy((_line: string) => {});
            const expected = await touchNode(`${locations.nvmDirectory}/versions/node/${version}`);
            const download = spy(() => Promise.reject(new Error('unexpected')));
            expect(
                await resolveNodeBinary(version, { locations, download, platform: 'darwin', arch: 'arm64', log }),
            ).toBe(expected);
            assertSpyCalls(download, 0);
            assertSpyCalls(log, 0);
        } finally {
            await Deno.remove(locations.nvmDirectory, { recursive: true });
            await Deno.remove(locations.cacheDirectory, { recursive: true });
        }
    });

    it('uses the cache copy when nvm has none', async () => {
        const locations = await makeLocations();
        try {
            const log = spy((_line: string) => {});
            const expected = await touchNode(`${locations.cacheDirectory}/${version}`);
            const download = spy(() => Promise.reject(new Error('unexpected')));
            expect(
                await resolveNodeBinary(version, { locations, download, platform: 'darwin', arch: 'arm64', log }),
            ).toBe(expected);
            assertSpyCalls(download, 0);
            assertSpyCalls(log, 0);
        } finally {
            await Deno.remove(locations.nvmDirectory, { recursive: true });
            await Deno.remove(locations.cacheDirectory, { recursive: true });
        }
    });

    it('downloads, verifies and extracts when neither copy exists', async () => {
        const locations = await makeLocations();
        const source = await Deno.makeTempDir();
        try {
            const archiveName = `node-${version}-darwin-arm64.tar.gz`;
            await touchNode(`${source}/node-${version}-darwin-arm64`);
            const tar = await new Deno.Command('tar', {
                args: ['-czf', `${source}/${archiveName}`, '-C', source, `node-${version}-darwin-arm64`],
            }).output();
            expect(tar.success).toBe(true);
            const archive = await Deno.readFile(`${source}/${archiveName}`);
            const checksums = `${sha256(archive)}  ${archiveName}\n`;
            const events: string[] = [];
            const log = spy((line: string) => {
                events.push(line);
            });
            const download = spy((url: string) => {
                events.push(url);
                return Promise.resolve(url.endsWith('SHASUMS256.txt') ? new TextEncoder().encode(checksums) : archive);
            });
            const binary = await resolveNodeBinary(version, {
                locations,
                download,
                platform: 'darwin',
                arch: 'arm64',
                log,
            });
            expect(binary).toBe(`${locations.cacheDirectory}/${version}/bin/node`);
            expect((await Deno.stat(binary)).isFile).toBe(true);
            assertSpyCalls(download, 2);
            assertSpyCalls(log, 1);
            expect(events[0]).toBe(`Downloading Node ${version} (darwin-arm64)`);
        } finally {
            await Deno.remove(locations.nvmDirectory, { recursive: true });
            await Deno.remove(locations.cacheDirectory, { recursive: true });
            await Deno.remove(source, { recursive: true });
        }
    });

    it("uses another process's copy when it finished downloading the same version first", async () => {
        const locations = await makeLocations();
        const source = await Deno.makeTempDir();
        try {
            const archiveName = `node-${version}-darwin-arm64.tar.gz`;
            await touchNode(`${source}/node-${version}-darwin-arm64`);
            const tar = await new Deno.Command('tar', {
                args: ['-czf', `${source}/${archiveName}`, '-C', source, `node-${version}-darwin-arm64`],
            }).output();
            expect(tar.success).toBe(true);
            const archive = await Deno.readFile(`${source}/${archiveName}`);
            const checksums = `${sha256(archive)}  ${archiveName}\n`;
            // The other process puts its verified copy in place while this one is still downloading.
            const otherCopy = `${locations.cacheDirectory}/${version}`;
            const download = async (url: string): Promise<Uint8Array> => {
                if (url.endsWith('SHASUMS256.txt')) {
                    await touchNode(otherCopy);
                    return new TextEncoder().encode(checksums);
                }
                return archive;
            };

            const binary = await resolveNodeBinary(version, {
                locations,
                download,
                platform: 'darwin',
                arch: 'arm64',
                log: () => {},
            });

            expect(binary).toBe(`${otherCopy}/bin/node`);
            expect(await Array.fromAsync(Deno.readDir(locations.cacheDirectory), (entry) => entry.name)).toEqual([
                version,
            ]);
        } finally {
            await Deno.remove(locations.nvmDirectory, { recursive: true });
            await Deno.remove(locations.cacheDirectory, { recursive: true });
            await Deno.remove(source, { recursive: true });
        }
    });

    it('leaves no version folder when the download is killed during extraction', async () => {
        const locations = await makeLocations();
        const scratch = await Deno.makeTempDir();
        try {
            const marker = `${scratch}/tar-started`;
            await Deno.mkdir(`${scratch}/bin`);
            // Stands in for tar: says it has started, then holds the extraction open until it is killed.
            await Deno.writeTextFile(`${scratch}/bin/tar`, '#!/bin/sh\n: > "$TAR_STARTED"\nexec sleep 60\n', {
                mode: 0o755,
            });
            const archiveName = `node-${version}-darwin-arm64.tar.gz`;
            const archive = new TextEncoder().encode('archive');
            const script = `${scratch}/download.ts`;
            await Deno.writeTextFile(
                script,
                `import { resolveNodeBinary } from ${JSON.stringify(new URL('./node-binaries.ts', import.meta.url).href)};
const archive = new TextEncoder().encode('archive');
const checksums = new TextEncoder().encode(${JSON.stringify(`${sha256(archive)}  ${archiveName}\n`)});
await resolveNodeBinary(${JSON.stringify(version)}, {
    locations: ${JSON.stringify(locations)},
    download: (url) => Promise.resolve(url.endsWith('SHASUMS256.txt') ? checksums : archive),
    platform: 'darwin',
    arch: 'arm64',
    log: () => {},
});
`,
            );
            const child = spawn(Deno.execPath(), ['run', '--no-config', '-A', script], {
                detached: true,
                stdio: 'ignore',
                env: {
                    ...Deno.env.toObject(),
                    PATH: `${scratch}/bin:${Deno.env.get('PATH')}`,
                    TAR_STARTED: marker,
                },
            });
            const closed = new Promise((resolve) => child.on('close', resolve));
            const deadline = Date.now() + 30_000;
            while (!(await exists(marker))) {
                if (child.exitCode !== null) {
                    throw new Error(`tar never started (download process exit code ${child.exitCode})`);
                }
                if (child.signalCode !== null) {
                    throw new Error(`tar never started (download process killed by ${child.signalCode})`);
                }
                if (Date.now() > deadline) {
                    process.kill(-Number(child.pid), 'SIGKILL');
                    throw new Error('tar never started within 30 s');
                }
                await new Promise((resolve) => setTimeout(resolve, 50));
            }

            process.kill(-Number(child.pid), 'SIGKILL');
            await closed;

            expect(await exists(`${locations.cacheDirectory}/${version}`)).toBe(false);
        } finally {
            await Deno.remove(locations.nvmDirectory, { recursive: true });
            await Deno.remove(locations.cacheDirectory, { recursive: true });
            await Deno.remove(scratch, { recursive: true });
        }
    });

    it('leaves nothing in the cache when verification fails', async () => {
        const locations = await makeLocations();
        try {
            const archiveName = `node-${version}-darwin-arm64.tar.gz`;
            const download = spy((url: string) =>
                Promise.resolve(
                    new TextEncoder().encode(
                        url.endsWith('SHASUMS256.txt') ? `${'0'.repeat(64)}  ${archiveName}\n` : 'bytes',
                    ),
                ),
            );
            await expect(
                resolveNodeBinary(version, { locations, download, platform: 'darwin', arch: 'arm64', log: () => {} }),
            ).rejects.toThrow('Checksum mismatch');
            await expect(Deno.stat(`${locations.cacheDirectory}/${version}`)).rejects.toThrow();
        } finally {
            await Deno.remove(locations.nvmDirectory, { recursive: true });
            await Deno.remove(locations.cacheDirectory, { recursive: true });
        }
    });

    it('leaves nothing in the cache when extraction fails', async () => {
        const locations = await makeLocations();
        try {
            const archiveName = `node-${version}-darwin-arm64.tar.gz`;
            const archive = new TextEncoder().encode('not a gzip file');
            const checksums = `${sha256(archive)}  ${archiveName}\n`;
            const download = spy((url: string) =>
                Promise.resolve(url.endsWith('SHASUMS256.txt') ? new TextEncoder().encode(checksums) : archive),
            );
            await expect(
                resolveNodeBinary(version, { locations, download, platform: 'darwin', arch: 'arm64', log: () => {} }),
            ).rejects.toThrow();
            await expect(Deno.stat(`${locations.cacheDirectory}/${version}`)).rejects.toThrow();
        } finally {
            await Deno.remove(locations.nvmDirectory, { recursive: true });
            await Deno.remove(locations.cacheDirectory, { recursive: true });
        }
    });
});

describe('pruneNodeCache', () => {
    it("removes only the Node version folders that aren't this run's columns", async () => {
        const cacheDirectory = await Deno.makeTempDir();
        try {
            for (const name of ['v26.13.1', 'v26.15.1', 'v27.0.0-alpha.0.4.0', '.extract-abc', 'notes']) {
                await Deno.mkdir(`${cacheDirectory}/${name}/bin`, { recursive: true });
                await Deno.writeTextFile(`${cacheDirectory}/${name}/bin/node`, '');
            }

            await pruneNodeCache(cacheDirectory, ['v26.15.1', 'v27.0.0-alpha.0.4.0']);

            const remaining = (await Array.fromAsync(Deno.readDir(cacheDirectory))).map((entry) => entry.name);
            expect(remaining.toSorted()).toEqual(['.extract-abc', 'notes', 'v26.15.1', 'v27.0.0-alpha.0.4.0']);
        } finally {
            await Deno.remove(cacheDirectory, { recursive: true });
        }
    });

    it('removes extraction folders left more than an hour ago, and keeps newer ones', async () => {
        const cacheDirectory = await Deno.makeTempDir();
        try {
            for (const name of ['.extract-old', '.extract-new']) {
                await Deno.mkdir(`${cacheDirectory}/${name}/extracted`, { recursive: true });
            }
            const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
            await utimes(`${cacheDirectory}/.extract-old`, twoHoursAgo, twoHoursAgo);

            await pruneNodeCache(cacheDirectory, []);

            expect(await Array.fromAsync(Deno.readDir(cacheDirectory), (entry) => entry.name)).toEqual([
                '.extract-new',
            ]);
        } finally {
            await Deno.remove(cacheDirectory, { recursive: true });
        }
    });

    it('keeps pruning while other downloads add and remove their extraction folders', async () => {
        const cacheDirectory = await Deno.makeTempDir();
        let stopped = false;
        const downloads = Array.from({ length: 4 }, async (_, download) => {
            for (let round = 0; !stopped; round += 1) {
                const folder = `${cacheDirectory}/.extract-${download}-${round % 20}`;
                await Deno.mkdir(folder, { recursive: true });
                await Deno.remove(folder, { recursive: true });
            }
        });
        try {
            for (let prune = 0; prune < 200; prune += 1) {
                await pruneNodeCache(cacheDirectory, []);
            }
        } finally {
            stopped = true;
            await Promise.all(downloads);
            await Deno.remove(cacheDirectory, { recursive: true });
        }
    });

    it('does nothing when the cache folder does not exist', async () => {
        const parent = await Deno.makeTempDir();
        try {
            await pruneNodeCache(`${parent}/node`, ['v26.15.1']);
            expect(await Array.fromAsync(Deno.readDir(parent))).toEqual([]);
        } finally {
            await Deno.remove(parent, { recursive: true });
        }
    });
});
