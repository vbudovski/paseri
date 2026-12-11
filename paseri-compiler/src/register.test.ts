import { fileURLToPath } from 'node:url';
import { expect } from '@std/expect';
import { it } from '@std/testing/bdd';

// The hooks act on modules loaded after them, so each run is a fresh process with the module preloaded or not.
async function compileFixtures(preload: boolean): Promise<string> {
    const register = fileURLToPath(new URL('./register.ts', import.meta.url));
    const script = fileURLToPath(new URL('./_register-fixtures/compile.ts', import.meta.url));
    const { stdout, stderr, success } = await new Deno.Command(Deno.execPath(), {
        args: ['run', '-A', ...(preload ? ['--preload', register] : []), script],
    }).output();
    const output = new TextDecoder().decode(stdout);
    return success ? output : `${output}${new TextDecoder().decode(stderr)}`;
}

it('compiles callbacks however they are imported once the register module is preloaded', async () => {
    expect(await compileFixtures(true)).toBe(
        'renamed: [true,false]\ndefault: [true,false]\nnamespace: [true,false]\nbarrel: [true,false]\nlimited: not compiled\n' +
            'short: [true,false]\n',
    );
});

it('refuses those callbacks without the register module', async () => {
    expect(await compileFixtures(false)).toBe(
        'renamed: not compiled\ndefault: not compiled\nnamespace: not compiled\nbarrel: not compiled\nlimited: not compiled\n' +
            'short: not compiled\n',
    );
});
