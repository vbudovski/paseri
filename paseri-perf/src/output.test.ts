import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';
import { closeTerminalWhenReady } from '../test/terminal.ts';

async function nodeOnPath(): Promise<string> {
    for (const directory of (Deno.env.get('PATH') ?? '').split(':')) {
        const candidate = join(directory, 'node');
        if (
            await stat(candidate)
                .then((found) => found.isFile())
                .catch(() => false)
        ) {
            return candidate;
        }
    }
    throw new Error('No node on PATH');
}

it({
    name: 'tolerateClosedOutput lets a process write to its closed terminal and carry on',
    ignore: Deno.env.get('PASERI_PERF_INTEGRATION') !== '1',
    fn: async () => {
        const folder = await realpath(await mkdtemp(join(tmpdir(), 'paseri-perf-output-')));
        try {
            const ready = join(folder, 'ready.txt');
            const script = join(folder, 'script.mjs');
            const output = pathToFileURL(join(import.meta.dirname ?? '', 'output.ts')).href;
            await writeFile(
                script,
                `import { appendFileSync } from 'node:fs';
import { tolerateClosedOutput } from ${JSON.stringify(output)};
tolerateClosedOutput();
process.on('SIGHUP', () => {
    setTimeout(() => {
        console.log('written after the terminal closed');
        console.error('written after the terminal closed');
        setTimeout(() => process.exit(129), 100);
    }, 100);
});
appendFileSync(${JSON.stringify(ready)}, 'ready\\n');
setInterval(() => {}, 1000);
`,
            );

            expect(await closeTerminalWhenReady(ready, 1, [await nodeOnPath(), script])).toBe('129');
        } finally {
            await rm(folder, { recursive: true, force: true });
        }
    },
});
