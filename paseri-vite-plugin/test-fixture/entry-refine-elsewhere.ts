import { ElsewhereEven } from './refine-elsewhere.schema.ts';

export function validate(value: unknown): unknown {
    return ElsewhereEven.safeParse(value);
}
