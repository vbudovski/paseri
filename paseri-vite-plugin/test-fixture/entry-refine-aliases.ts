import { PositiveEven } from './refine-aliases.schema.ts';

export function validate(value: unknown): unknown {
    return PositiveEven.safeParse(value);
}
