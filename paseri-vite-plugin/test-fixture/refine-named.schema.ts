import * as p from '@paseri/paseri';
import { isEven } from './helpers.ts';

const isEvenNumber = (value: number): boolean => isEven(value);

export const NamedEven = p.number().refine(isEvenNumber, { code: 'odd' });
