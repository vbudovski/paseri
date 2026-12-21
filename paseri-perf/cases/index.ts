import type { SchemaDefinition } from './_definition.ts';
import { definitions as array } from './array.ts';
import { definitions as bigint } from './bigint.ts';
import { definitions as lazy } from './lazy.ts';
import { definitions as map } from './map.ts';
import { definitions as number } from './number.ts';
import { definitions as object } from './object.ts';
import { definitions as primitives } from './primitives.ts';
import { definitions as realWorld } from './real-world.ts';
import { definitions as record } from './record.ts';
import { definitions as refineChain } from './refine-chain.ts';
import { definitions as set } from './set.ts';
import { definitions as string } from './string.ts';
import { definitions as strip } from './strip.ts';
import { definitions as temporal } from './temporal.ts';
import { definitions as tuple } from './tuple.ts';
import { definitions as union } from './union.ts';

const definitions: readonly SchemaDefinition[] = [
    ...object,
    ...array,
    ...tuple,
    ...record,
    ...set,
    ...map,
    ...union,
    ...lazy,
    ...strip,
    ...string,
    ...number,
    ...bigint,
    ...refineChain,
    ...primitives,
    ...temporal,
    ...realWorld,
];

export { definitions };
