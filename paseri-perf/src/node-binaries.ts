import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isCode } from './guards.ts';

interface BinaryLocations {
    readonly nvmDirectory: string;
    readonly cacheDirectory: string;
}

type Downloader = (url: string) => Promise<Uint8Array>;

interface BinaryIo {
    readonly locations: BinaryLocations;
    readonly download: Downloader;
    readonly platform: string;
    readonly arch: string;
    readonly log: (line: string) => void;
}

const runFile = promisify(execFile);

const NODE_VERSION_FOLDER = /^v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;

const EXTRACTION_FOLDER_PREFIX = '.extract-';

// An extraction takes seconds, so a folder an hour old was left by a killed download; a newer one may be another run's.
const STALE_EXTRACTION_MILLISECONDS = 60 * 60 * 1000;

const CACHE_CHECKOUT: string = fileURLToPath(new URL('../../', import.meta.url));

function nvmDirectory(environmentValue: string | undefined, home: string): string {
    // nvm.sh treats an empty NVM_DIR as unset.
    return environmentValue || join(home, '.nvm');
}

const DEFAULT_LOCATIONS: BinaryLocations = {
    nvmDirectory: nvmDirectory(process.env.NVM_DIR, homedir()),
    cacheDirectory: join(CACHE_CHECKOUT, 'paseri-perf', '.work', 'node'),
};

async function exists(path: string): Promise<boolean> {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}

function verifyChecksum(bytes: Uint8Array, checksums: string, fileName: string): void {
    const line = checksums.split('\n').find((candidate) => candidate.trim().endsWith(` ${fileName}`));
    if (line === undefined) {
        throw new Error(`No checksum for ${fileName}`);
    }
    const expected = line.trim().split(/\s+/)[0];
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (expected !== actual) {
        throw new Error(`Checksum mismatch for ${fileName}`);
    }
}

async function resolveNodeBinary(version: string, io: BinaryIo): Promise<string> {
    const { locations, download, platform, arch, log } = io;
    const nvmBinary = join(locations.nvmDirectory, 'versions', 'node', version, 'bin', 'node');
    if (await exists(nvmBinary)) {
        return nvmBinary;
    }
    const cacheRoot = join(locations.cacheDirectory, version);
    const cacheBinary = join(cacheRoot, 'bin', 'node');
    if (await exists(cacheBinary)) {
        return cacheBinary;
    }
    const fileName = `node-${version}-${platform}-${arch}.tar.gz`;
    const baseUrl = `https://nodejs.org/dist/${version}`;
    log(`Downloading Node ${version} (${platform}-${arch})`);
    const archive = await download(`${baseUrl}/${fileName}`);
    const checksums = new TextDecoder().decode(await download(`${baseUrl}/SHASUMS256.txt`));
    verifyChecksum(archive, checksums, fileName);
    await mkdir(locations.cacheDirectory, { recursive: true });
    const scratch = await mkdtemp(join(locations.cacheDirectory, EXTRACTION_FOLDER_PREFIX));
    try {
        const archivePath = join(scratch, fileName);
        await writeFile(archivePath, archive);
        const extracted = join(scratch, 'extracted');
        await mkdir(extracted);
        await runFile('tar', ['-xzf', archivePath, '-C', extracted, '--strip-components=1']);
        try {
            await rename(extracted, cacheRoot);
        } catch (error) {
            // A real run and a test share the cache without sharing a lock, so the other may have finished first.
            if (await exists(cacheBinary)) {
                return cacheBinary;
            }
            throw error;
        }
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
    return cacheBinary;
}

async function isStale(path: string): Promise<boolean> {
    try {
        return Date.now() - (await stat(path)).mtimeMs > STALE_EXTRACTION_MILLISECONDS;
    } catch (error) {
        // A concurrent download removes its own folder when it finishes, which can be after the listing.
        if (isCode(error, 'ENOENT')) {
            return false;
        }
        throw error;
    }
}

async function pruneNodeCache(cacheDirectory: string, keepVersions: readonly string[]): Promise<void> {
    if (!(await exists(cacheDirectory))) {
        return;
    }
    for (const entry of await readdir(cacheDirectory, { withFileTypes: true })) {
        const path = join(cacheDirectory, entry.name);
        if (entry.isDirectory() && NODE_VERSION_FOLDER.test(entry.name) && !keepVersions.includes(entry.name)) {
            await rm(path, { recursive: true, force: true });
        }
        if (entry.isDirectory() && entry.name.startsWith(EXTRACTION_FOLDER_PREFIX) && (await isStale(path))) {
            await rm(path, { recursive: true, force: true });
        }
    }
}

async function readV8Version(binary: string): Promise<string> {
    const { stdout } = await runFile(binary, ['-p', 'process.versions.v8']);
    return stdout.trim();
}

export {
    type BinaryIo,
    type BinaryLocations,
    CACHE_CHECKOUT,
    DEFAULT_LOCATIONS,
    type Downloader,
    nvmDirectory,
    pruneNodeCache,
    readV8Version,
    resolveNodeBinary,
    verifyChecksum,
};
