import * as p from '@paseri/paseri';
import { isEven as even } from './helpers.ts';
import isPositive from './is-positive.ts';

export const PositiveEven = p.number().refine(
    function positiveEven(value: number) {
        return even(value) && isPositive(value);
    },
    { code: 'not_positive_even' },
);
