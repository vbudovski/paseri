import { ImportedEven } from './refine-imported.schema.ts';

export function validate(value: unknown): unknown {
    return ImportedEven.safeParse(value);
}
