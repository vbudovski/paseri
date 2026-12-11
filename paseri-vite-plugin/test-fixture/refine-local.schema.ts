import * as p from '@paseri/paseri';

function isEvenLocal(value: number): boolean {
    return value % 2 === 0;
}

export const LocalEven = p.number().refine((value) => isEvenLocal(value), { code: 'odd' });
