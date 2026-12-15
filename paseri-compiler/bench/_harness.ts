import type { Schema } from '@paseri/paseri';
import '@paseri/paseri/introspect';
import { toSource } from '../src/index.ts';

interface CompiledResult {
    readonly ok: boolean;
}

type CompiledValidator = (value: unknown) => CompiledResult;

interface CompiledSchema {
    readonly safeParse: CompiledValidator;
    readonly is: (value: unknown) => boolean;
}

async function compileSchema<OutputType>(schema: Schema<OutputType>, name: string): Promise<CompiledSchema> {
    const source = toSource(schema.toIR(), { name });
    const dataUrl = `data:application/typescript,${encodeURIComponent(source)}`;
    const module = (await import(dataUrl)) as Record<string, CompiledSchema>;
    return module[name];
}

async function compile<OutputType>(schema: Schema<OutputType>, name: string): Promise<CompiledValidator> {
    return (await compileSchema(schema, name)).safeParse;
}

export { type CompiledSchema, type CompiledValidator, compile, compileSchema };
