import * as p from '@paseri/paseri';

// Shares its name with a top-level function in Vite's module runner, so reading the wrong file is caught.
function cleanUrl(value: number): boolean {
    return value % 2 === 0;
}

export const GroupEven = p.number().refine((value) => cleanUrl(value), { code: 'odd' });
