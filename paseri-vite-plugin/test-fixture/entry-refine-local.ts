import { LocalEven } from './refine-local.schema.ts';

export function validate(value: unknown): unknown {
    return LocalEven.safeParse(value);
}
