import * as p from '@paseri/paseri';
import { isEven } from './helpers.ts';

export const ImportedEven = p.number().refine((value) => isEven(value), { code: 'odd' });
