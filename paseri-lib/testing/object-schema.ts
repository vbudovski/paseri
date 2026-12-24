import * as p from '../src/index.ts';
import type { AnySchema, Nested } from './kind.ts';
import type { Field, Mode } from './object-input.ts';

type ObjectSchema = ReturnType<typeof p.object<Record<string, AnySchema>>>;

function withMode(schema: ObjectSchema, mode: Mode): ObjectSchema {
    switch (mode) {
        case 'strict':
            return schema;
        case 'strip':
            return schema.strip();
        case 'passthrough':
            return schema.passthrough();
    }
}

function objectSchema(fields: readonly Field[], mode: Mode, nested: Nested): ObjectSchema {
    return withMode(p.object(Object.fromEntries(fields.map(([name, spec]) => [name, nested.build(spec)]))), mode);
}

export { type ObjectSchema, objectSchema, withMode };
