import * as p from '@paseri/paseri';
import { lengthOf } from './helpers.ts';

export const Length = p.string().chain(p.number(), (value) => p.ok(lengthOf(value)));
