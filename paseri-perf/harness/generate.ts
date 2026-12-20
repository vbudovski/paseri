import '@paseri/paseri/introspect';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { toSource } from '@paseri/compiler';
import type { Schema } from '@paseri/paseri';
import { moduleName } from '../cases/_definition.ts';
import { definitions } from '../cases/index.ts';

interface Failure {
    readonly name: string;
    readonly stage: 'construct' | 'compile';
    readonly message: string;
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function generate(outputFolder: string): Promise<void> {
    await mkdir(outputFolder);
    const generated: string[] = [];
    const failed: Failure[] = [];
    for (const definition of definitions) {
        const name = moduleName(definition);
        let schema: Schema<unknown>;
        try {
            schema = definition.schema();
        } catch (error) {
            failed.push({ name, stage: 'construct', message: messageOf(error) });
            continue;
        }
        let source: string;
        try {
            source = toSource(schema.toIR(), { name });
        } catch (error) {
            failed.push({ name, stage: 'compile', message: messageOf(error) });
            continue;
        }
        await writeFile(join(outputFolder, `${name}.gen.ts`), source);
        generated.push(name);
    }
    await writeFile(join(outputFolder, 'manifest.json'), `${JSON.stringify({ generated, failed }, null, 4)}\n`);
}

const outputFolder = process.argv[2];
try {
    if (outputFolder === undefined) {
        throw new Error('Usage: generate.ts <output folder>');
    }
    await generate(outputFolder);
} catch (error) {
    console.error(error);
    process.exitCode = 1;
}
