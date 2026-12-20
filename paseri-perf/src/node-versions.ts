import { readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import * as semver from 'semver';
import { ExpectedFailure, errorReason, HttpStatusError } from './failure.ts';
import { isCode, isRecord } from './guards.ts';
import type { BinaryIo } from './node-binaries.ts';
import { pruneNodeCache, resolveNodeBinary } from './node-binaries.ts';

const INDEX_URL = 'https://nodejs.org/dist/index.json';

interface NodeRelease {
    readonly version: string;
    readonly files: readonly string[];
}

interface ColumnVersions {
    readonly newestLine: string;
    readonly newestStable: string;
}

type ColumnLabel = 'newest line' | 'newest stable';

interface ResolvedColumn {
    readonly label: ColumnLabel;
    readonly version: string;
    readonly binary: string;
    readonly v8: string;
}

/** Why the columns came from nvm: nodejs.org didn't answer, or its release index couldn't be read. */
type VersionCheckSkip = 'unanswered' | 'unreadable';

interface ColumnResolution {
    readonly columns: readonly ResolvedColumn[];
    readonly versionCheckSkip: VersionCheckSkip | undefined;
}

interface SkippedCheck {
    readonly skipped: VersionCheckSkip;
    readonly reason: string;
}

type IndexVersions = { readonly versions: readonly string[] } | SkippedCheck;

const OFFLINE_ADVICE: Record<VersionCheckSkip, string> = {
    unanswered: 'Connect to the internet, or install one with nvm.',
    unreadable: "Install one with nvm, or try again once nodejs.org's release index can be read.",
};

interface PruneScope {
    readonly cacheDirectory: string;
    readonly cacheCheckout: string;
    readonly comparedRepository: string;
}

interface ColumnIo extends BinaryIo {
    readonly fetchText: (url: string) => Promise<string>;
    readonly readV8Version: (binary: string) => Promise<string>;
}

function isRelease(value: unknown): value is NodeRelease {
    return (
        isRecord(value) &&
        typeof value.version === 'string' &&
        Array.isArray(value.files) &&
        value.files.every((file) => typeof file === 'string')
    );
}

function parseReleaseIndex(json: unknown): NodeRelease[] {
    if (!Array.isArray(json)) {
        throw new Error('The Node release index is not an array');
    }
    return json.map((entry: unknown, index) => {
        if (!isRelease(entry)) {
            const version = isRecord(entry) && typeof entry.version === 'string' ? entry.version : 'no version';
            throw new Error(`Node release index entry ${index} (${version}) lacks a version or files`);
        }
        return { version: entry.version, files: entry.files };
    });
}

function platformFile(platform: string, arch: string): string {
    const key = `${platform}/${arch}`;
    switch (key) {
        case 'darwin/arm64':
            return 'osx-arm64-tar';
        case 'darwin/x64':
            return 'osx-x64-tar';
        case 'linux/x64':
            return 'linux-x64';
        case 'linux/arm64':
            return 'linux-arm64';
        default:
            throw new Error(`Unsupported platform ${key}`);
    }
}

function selectColumns(versions: readonly string[]): ColumnVersions {
    const sorted = [...versions].sort(semver.rcompare);
    const newestLine = sorted[0];
    const newestStable = sorted.find((version) => semver.prerelease(version) === null);
    if (newestLine === undefined || newestStable === undefined) {
        throw new Error('No stable Node release found');
    }
    return { newestLine, newestStable };
}

async function installedVersions(nvmDirectory: string): Promise<string[]> {
    let names: string[];
    try {
        names = await readdir(join(nvmDirectory, 'versions', 'node'));
    } catch (error) {
        if (isCode(error, 'ENOENT')) {
            return [];
        }
        throw error;
    }
    return names.filter((name) => semver.valid(name) !== null);
}

async function offlineVersions(nvmDirectory: string, check: SkippedCheck): Promise<string[]> {
    const versions = await installedVersions(nvmDirectory);
    if (!versions.some((version) => semver.prerelease(version) === null)) {
        throw new ExpectedFailure(
            `Node version check skipped (${check.reason}), and nvm has no stable Node version in ${nvmDirectory}. ` +
                OFFLINE_ADVICE[check.skipped],
        );
    }
    return versions;
}

function unreadableIndex(error: unknown): SkippedCheck {
    return { skipped: 'unreadable', reason: `nodejs.org's release index couldn't be read: ${errorReason(error)}` };
}

async function indexVersions(io: ColumnIo, file: string): Promise<IndexVersions> {
    let indexText: string;
    try {
        indexText = await io.fetchText(INDEX_URL);
    } catch (error) {
        // A status means nodejs.org answered, so connecting won't help; the index itself is what failed.
        return error instanceof HttpStatusError
            ? unreadableIndex(error)
            : { skipped: 'unanswered', reason: errorReason(error) };
    }
    try {
        const releases = parseReleaseIndex(JSON.parse(indexText));
        return {
            versions: releases.filter((release) => release.files.includes(file)).map((release) => release.version),
        };
    } catch (error) {
        return unreadableIndex(error);
    }
}

async function resolveColumns(io: ColumnIo): Promise<ColumnResolution> {
    const file = platformFile(io.platform, io.arch);
    const index = await indexVersions(io, file);
    const versions = 'versions' in index ? index.versions : await offlineVersions(io.locations.nvmDirectory, index);
    if ('skipped' in index) {
        io.log(`Node version check skipped (${index.reason}): using the newest versions installed with nvm.`);
    }
    const { newestLine, newestStable } = selectColumns(versions);
    const wanted: { label: ResolvedColumn['label']; version: string }[] =
        newestLine === newestStable
            ? [{ label: 'newest stable', version: newestStable }]
            : [
                  { label: 'newest line', version: newestLine },
                  { label: 'newest stable', version: newestStable },
              ];
    const columns: ResolvedColumn[] = [];
    for (const { label, version } of wanted) {
        const binary = await resolveNodeBinary(version, io);
        columns.push({ label, version, binary, v8: await io.readV8Version(binary) });
    }
    return { columns, versionCheckSkip: 'skipped' in index ? index.skipped : undefined };
}

// Without a version check, the columns come from nvm and say nothing about which downloads the next run needs. A
// test that compares a clone holds only the clone's lock, so it must leave the checkout's cache alone.
async function pruneDownloads(scope: PruneScope, resolution: ColumnResolution): Promise<void> {
    if (resolution.versionCheckSkip !== undefined) {
        return;
    }
    if ((await realpath(scope.cacheCheckout)) !== (await realpath(scope.comparedRepository))) {
        return;
    }
    await pruneNodeCache(
        scope.cacheDirectory,
        resolution.columns.map((column) => column.version),
    );
}

export {
    type ColumnIo,
    type ColumnLabel,
    type ColumnResolution,
    type ColumnVersions,
    type NodeRelease,
    type PruneScope,
    parseReleaseIndex,
    platformFile,
    pruneDownloads,
    type ResolvedColumn,
    resolveColumns,
    selectColumns,
    type VersionCheckSkip,
};
