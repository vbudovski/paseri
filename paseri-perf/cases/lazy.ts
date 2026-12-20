import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

type Tree = string | Tree[];

interface Category {
    readonly id: number;
    readonly name: string;
    readonly slug: string;
    readonly visible: boolean;
    readonly position: number;
    readonly children: Category[];
}

const TREE_DEPTH = 200;

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'lazy',
        name: 'deep-tree',
        matrix: 'standard',
        schema: () => {
            const tree: p.Schema<Tree> = p.lazy(() => p.union(p.string(), p.array(tree)));

            return tree;
        },
        inputs: {
            valid: JSON.parse(`${'['.repeat(TREE_DEPTH)}"leaf"${']'.repeat(TREE_DEPTH)}`),
            invalid: JSON.parse(`${'['.repeat(TREE_DEPTH)}42${']'.repeat(TREE_DEPTH)}`),
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
    {
        group: 'lazy',
        name: 'category-tree',
        matrix: 'standard',
        schema: () => {
            const category: p.Schema<Category> = p.lazy(() =>
                p.object({
                    id: p.number(),
                    name: p.string(),
                    slug: p.string(),
                    visible: p.boolean(),
                    position: p.number(),
                    children: p.array(category),
                }),
            );

            return category;
        },
        inputs: {
            valid: {
                id: 1,
                name: 'Hardware',
                slug: 'hardware',
                visible: true,
                position: 0,
                children: [
                    { id: 2, name: 'Keyboards', slug: 'keyboards', visible: true, position: 0, children: [] },
                    { id: 3, name: 'Mice', slug: 'mice', visible: true, position: 1, children: [] },
                    {
                        id: 4,
                        name: 'Cables',
                        slug: 'cables',
                        visible: true,
                        position: 2,
                        children: [
                            { id: 5, name: 'USB', slug: 'usb', visible: true, position: 0, children: [] },
                            { id: 6, name: 'HDMI', slug: 'hdmi', visible: false, position: 1, children: [] },
                        ],
                    },
                ],
            },
            invalid: {
                id: 1,
                name: 'Hardware',
                slug: 'hardware',
                visible: true,
                position: 0,
                children: [
                    { id: 2, name: 'Keyboards', slug: 'keyboards', visible: true, position: 0, children: [] },
                    { id: 3, name: 'Mice', slug: 'mice', visible: true, position: 1, children: [] },
                    {
                        id: 4,
                        name: 'Cables',
                        slug: 'cables',
                        visible: true,
                        position: 2,
                        children: [
                            { id: 5, name: 'USB', slug: 'usb', visible: true, position: 0, children: [] },
                            { id: 6, name: 'HDMI', slug: 'hdmi', visible: false, position: 1, children: null },
                        ],
                    },
                ],
            },
        },
    },
];

export { definitions };
