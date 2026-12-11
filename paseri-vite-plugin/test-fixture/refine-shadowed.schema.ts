import * as p from '@paseri/paseri';

const MAX = 5;

export function keepShort(texts: string[], MAX: number): string[] {
    return texts.filter((value) => value.length < MAX);
}

export const Short = p.string().refine((value) => value.length < MAX, { code: 'long' });
