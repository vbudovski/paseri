// Publishes each package built by build-npm.ts to npm in dependency order, skipping versions already there, so a rerun
// after a partial failure publishes only what is missing. A version is only published from the commit tagged as its
// release, where JSR published it, so both registries ship the same source under the same number. Provenance is
// requested explicitly so npm fails rather than publishing without it: trusted publishing alone skips it silently when
// one of its checks fails. Pass --dry-run to have npm report what it would publish without publishing; a missing
// release tag is then a warning, so a release can be previewed before it is tagged.

import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { type NpmManifest, publishOrder } from './lib/npm-manifest.ts';
import { listPublishableMembers } from './lib/workspace.ts';

const rootUrl = new URL('../', import.meta.url);
const outputRoot = fileURLToPath(new URL('dist/npm/', rootUrl));
const execFileAsync = promisify(execFile);
const dryRun = process.argv.includes('--dry-run');

// `npm view` fails with E404 for a missing package and for a missing version of an existing one.
async function isPublished(name: string, version: string): Promise<boolean> {
    try {
        const { stdout } = await execFileAsync('npm', ['view', `${name}@${version}`, 'version']);
        return stdout.trim() === version;
    } catch (error) {
        if (error instanceof Error && 'stderr' in error && String(error.stderr).includes('E404')) {
            return false;
        }
        throw error;
    }
}

function publish(packagePath: string): Promise<void> {
    const args = ['publish', packagePath, '--provenance', ...(dryRun ? ['--dry-run'] : [])];
    return new Promise((resolve, reject) => {
        spawn('npm', args, { stdio: 'inherit' })
            .on('error', reject)
            .on('exit', (code) => {
                if (code === 0) {
                    resolve();
                    return;
                }
                reject(new Error(`\`npm ${args.join(' ')}\` exited with code ${code}.`));
            });
    });
}

async function headCommit(): Promise<string> {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD']);
    return stdout.trim();
}

// post-publish.ts tags each release on the remote right after `deno publish`. A tag missing from the remote refuses the
// publish; any other fetch failure is thrown as git reported it.
async function releaseCommit(tag: string): Promise<string | undefined> {
    try {
        await execFileAsync('git', ['fetch', '--quiet', '--force', 'origin', `refs/tags/${tag}:refs/tags/${tag}`]);
    } catch (error) {
        if (error instanceof Error && 'stderr' in error && String(error.stderr).includes("couldn't find remote ref")) {
            return undefined;
        }
        throw error;
    }
    const { stdout } = await execFileAsync('git', ['rev-parse', `refs/tags/${tag}^{commit}`]);
    return stdout.trim();
}

async function main(): Promise<void> {
    const packages = await Promise.all(
        (await listPublishableMembers(rootUrl)).map(async (member) => {
            const path = join(outputRoot, member.dir);
            const manifest = JSON.parse(await readFile(join(path, 'package.json'), 'utf8')) as NpmManifest;
            return { path, manifest };
        }),
    );
    for (const { path: packagePath, manifest } of publishOrder(packages)) {
        const { name, version } = manifest;
        if (await isPublished(name, version)) {
            console.log(`${name}@${version} is already on npm; skipping.`);
            continue;
        }
        const tag = `${name}@${version}`;
        const [released, head] = await Promise.all([releaseCommit(tag), headCommit()]);
        if (released !== head) {
            const message =
                `${tag} is tagged at ${released ?? 'no commit'}, but this is ${head}. npm publishes a version only ` +
                'from its release commit, where JSR published it.';
            if (!dryRun) {
                throw new Error(message);
            }
            console.warn(`${message} A real run would stop here.`);
        }
        await publish(packagePath);
    }
}

await main();
