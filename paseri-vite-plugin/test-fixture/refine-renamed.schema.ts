import * as p from '@paseri/paseri';
import check from './default-callback.ts';

// Shares its name and parameter with the function `check` holds, so compiling this one in its place is caught.
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
function isEvenNumber(value: number): boolean {
    return value > 100;
}

export const RenamedEven = p.number().refine(check, { code: 'odd' });
