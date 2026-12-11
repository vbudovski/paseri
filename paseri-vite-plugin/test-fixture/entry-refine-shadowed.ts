import { Short } from './refine-shadowed.schema.ts';

export function validate(value: unknown): unknown {
    return Short.safeParse(value);
}
