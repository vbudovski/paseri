import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

interface Clone {
    readonly path: string;
    readonly remove: () => Promise<void>;
}

const runFile = promisify(execFile);

const checkout: string = fileURLToPath(new URL('../../', import.meta.url));

/** Clones the checkout into a fresh temporary folder, so a test's worktrees, lock and runs stay out of the checkout. */
async function cloneCheckout(): Promise<Clone> {
    const scratch = await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-clone-')));
    const remove = (): Promise<void> => rm(scratch, { recursive: true, force: true });
    try {
        const path = join(scratch, 'repository');
        await runFile('git', ['clone', '--quiet', '--local', '--no-hardlinks', checkout, path]);
        await runFile('git', ['remote', 'set-url', 'origin', 'git@github.com:owner/repo.git'], { cwd: path });
        return { path, remove };
    } catch (error) {
        await remove();
        throw error;
    }
}

export { type Clone, checkout, cloneCheckout };
