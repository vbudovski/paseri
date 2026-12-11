import { GroupEven } from './(group)/refine-group.schema.ts';

export function validate(value: unknown): unknown {
    return GroupEven.safeParse(value);
}
