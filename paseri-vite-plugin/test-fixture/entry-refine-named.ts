import { NamedEven } from './refine-named.schema.ts';

export function validate(value: unknown): unknown {
    return NamedEven.safeParse(value);
}
