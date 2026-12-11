import { Length } from './chain-imported.schema.ts';

export function validate(value: unknown): unknown {
    return Length.safeParse(value);
}
