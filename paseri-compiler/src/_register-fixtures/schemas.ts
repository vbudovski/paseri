// Test fixture: callbacks passed by name and imported in ways the compiler can't trace from this file alone.
import * as p from '@paseri/paseri';
import { isEvenCount as fromBarrel } from './barrel.ts';
import isEvenNumber, * as checks from './checks.ts';
import { isEvenCount as renamed } from './checks.ts';

// Shares its name with the helper the callbacks in checks.ts use, but rejects everything.
function helper(_value: number): boolean {
    return false;
}

// The callback uses `LIMIT`, which the function building the schema declares again.
const LIMIT = 10;
function limitedSchema(): p.Schema<number> {
    const LIMIT = 3;
    return p.number().refine((value) => value < LIMIT, { code: 'big' });
}

// A function like the `short` callback sits where `MAX` is declared again, so only its position tells them apart.
const MAX = 3;
function below(values: number[], MAX: number): number[] {
    return values.filter((value) => value < MAX);
}

const schemas: Readonly<Record<string, p.Schema<number>>> = {
    renamed: p.number().refine(renamed, { code: 'odd' }),
    default: p.number().refine(isEvenNumber, { code: 'odd' }),
    namespace: p.number().refine(checks.isEvenCount, { code: 'odd' }),
    barrel: p.number().refine(fromBarrel, { code: 'odd' }),
    limited: limitedSchema(),
    short: p.number().refine((value) => value < MAX, { code: 'big' }),
};

export { below, helper, LIMIT, schemas };
