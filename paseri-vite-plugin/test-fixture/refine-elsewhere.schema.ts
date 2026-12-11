import * as p from '@paseri/paseri';
import { isEvenCount } from './named-callbacks.ts';

// Shares its name with the helper isEvenCount uses, so compiling that callback against this file's names is caught.
// biome-ignore lint/correctness/noUnusedVariables: a decoy that must exist at top level without being called.
function isEven(_value: number): boolean {
    return false;
}

export const ElsewhereEven = p.number().refine(isEvenCount, { code: 'odd' });
