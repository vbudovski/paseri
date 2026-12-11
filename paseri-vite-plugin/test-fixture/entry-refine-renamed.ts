import { RenamedEven } from './refine-renamed.schema.ts';

export function validate(value: unknown): unknown {
    return RenamedEven.safeParse(value);
}
