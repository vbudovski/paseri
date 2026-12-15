import * as v from '@badrap/valita';
import { z } from 'zod';
import * as p from '../src/index.ts';

const { bench } = Deno;

const paseriNumbers = p.array(p.number());
const zodNumbers = z.array(z.number());
const valitaNumbers = v.array(v.number());

const paseriStrict = p.object({ id: p.number(), name: p.string(), active: p.boolean() });
const zodStrict = z.strictObject({ id: z.number(), name: z.string(), active: z.boolean() });
const valitaStrict = v.object({ id: v.number(), name: v.string(), active: v.boolean() });

const numbersValid = Array.from({ length: 10_000 }, (_, index) => index);
const numbersInvalidFirst = ['0', ...numbersValid.slice(1)];
const numbersInvalidEverywhere = numbersValid.map((value) => String(value));
const strictWithUnknownKeys = { id: 1, name: 'Ada', active: true, extra: 'unknown' };

bench('Paseri is', { group: 'is valid', baseline: true }, () => {
    paseriNumbers.is(numbersValid);
});

bench('Paseri safeParse', { group: 'is valid' }, () => {
    paseriNumbers.safeParse(numbersValid).ok;
});

bench('Zod', { group: 'is valid' }, () => {
    zodNumbers.safeParse(numbersValid).success;
});

bench('Valita', { group: 'is valid' }, () => {
    valitaNumbers.try(numbersValid).ok;
});

bench('Paseri is', { group: 'is invalid first element', baseline: true }, () => {
    paseriNumbers.is(numbersInvalidFirst);
});

bench('Paseri safeParse', { group: 'is invalid first element' }, () => {
    paseriNumbers.safeParse(numbersInvalidFirst).ok;
});

bench('Zod', { group: 'is invalid first element' }, () => {
    zodNumbers.safeParse(numbersInvalidFirst).success;
});

bench('Valita', { group: 'is invalid first element' }, () => {
    valitaNumbers.try(numbersInvalidFirst).ok;
});

bench('Paseri is', { group: 'is invalid everywhere', baseline: true }, () => {
    paseriNumbers.is(numbersInvalidEverywhere);
});

bench('Paseri safeParse', { group: 'is invalid everywhere' }, () => {
    paseriNumbers.safeParse(numbersInvalidEverywhere).ok;
});

bench('Zod', { group: 'is invalid everywhere' }, () => {
    zodNumbers.safeParse(numbersInvalidEverywhere).success;
});

bench('Valita', { group: 'is invalid everywhere' }, () => {
    valitaNumbers.try(numbersInvalidEverywhere).ok;
});

bench('Paseri is', { group: 'is strict with unknown keys', baseline: true }, () => {
    paseriStrict.is(strictWithUnknownKeys);
});

bench('Paseri safeParse', { group: 'is strict with unknown keys' }, () => {
    paseriStrict.safeParse(strictWithUnknownKeys).ok;
});

bench('Zod', { group: 'is strict with unknown keys' }, () => {
    zodStrict.safeParse(strictWithUnknownKeys).success;
});

bench('Valita', { group: 'is strict with unknown keys' }, () => {
    valitaStrict.try(strictWithUnknownKeys).ok;
});
