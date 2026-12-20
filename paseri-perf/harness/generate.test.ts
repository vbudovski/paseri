import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';

it('refuses to generate into a folder that already exists, and leaves its contents', async () => {
    const outputFolder = await mkdtemp(join(tmpdir(), 'paseri-perf-generate-'));
    try {
        await writeFile(join(outputFolder, 'RealWorldOrder.gen.ts'), 'left from an earlier run\n');

        const generation = await new Deno.Command(Deno.execPath(), {
            args: ['run', '--allow-read', '--allow-write', '--allow-env', 'generate.ts', outputFolder],
            cwd: fileURLToPath(new URL('.', import.meta.url)),
            stdout: 'null',
            stderr: 'piped',
        }).output();

        expect(generation.code).toBe(1);
        expect(new TextDecoder().decode(generation.stderr)).toContain('EEXIST');
        expect(await readdir(outputFolder)).toEqual(['RealWorldOrder.gen.ts']);
        expect(await readFile(join(outputFolder, 'RealWorldOrder.gen.ts'), 'utf8')).toBe('left from an earlier run\n');
    } finally {
        await rm(outputFolder, { recursive: true, force: true });
    }
});
