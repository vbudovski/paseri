import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const PERSON_SHAPE = {
    id: p.number(),
    name: p.string(),
    email: p.string(),
    age: p.number(),
    active: p.boolean(),
    role: p.string(),
};

const ADA = { id: 1, name: 'Ada Lovelace', email: 'ada@example.com', age: 36, active: true, role: 'admin' };
const GRACE = { id: 2, name: 'Grace Hopper', email: 'grace@example.com', age: 85, active: true, role: 'editor' };
const ALAN = { id: 3, name: 'Alan Turing', email: 'alan@example.com', age: 41, active: false, role: 'viewer' };
const KATHERINE = {
    id: 4,
    name: 'Katherine Johnson',
    email: 'katherine@example.com',
    age: 101,
    active: true,
    role: 'editor',
};
const EDSGER = { id: 5, name: 'Edsger Dijkstra', email: 'edsger@example.com', age: 72, active: false, role: 'viewer' };
const BARBARA = { id: 6, name: 'Barbara Liskov', email: 'barbara@example.com', age: 86, active: true, role: 'admin' };
const BARBARA_EXTRA_KEY = {
    id: 6,
    name: 'Barbara Liskov',
    email: 'barbara@example.com',
    age: 86,
    active: true,
    role: 'admin',
    nickname: 'Barbara',
};
const BARBARA_INVALID = {
    id: 6,
    name: 'Barbara Liskov',
    email: 'barbara@example.com',
    age: 86,
    active: true,
    role: 42,
};

const LINE_SHAPE = {
    sku: p.string(),
    name: p.string(),
    quantity: p.number(),
    price: p.number(),
    inStock: p.boolean(),
    warehouse: p.string(),
};

const KEYBOARD = { sku: 'KB-100', name: 'Keyboard', quantity: 2, price: 49.5, inStock: true, warehouse: 'Sydney' };
const MOUSE = { sku: 'MS-200', name: 'Mouse', quantity: 1, price: 19, inStock: true, warehouse: 'Melbourne' };
const CABLE = { sku: 'CB-300', name: 'Cable', quantity: 4, price: 5.25, inStock: true, warehouse: 'Brisbane' };
const MONITOR = { sku: 'MN-400', name: 'Monitor', quantity: 1, price: 299, inStock: false, warehouse: 'Perth' };
const HEADSET = { sku: 'HS-500', name: 'Headset', quantity: 3, price: 89.95, inStock: true, warehouse: 'Adelaide' };
const WEBCAM = { sku: 'WC-600', name: 'Webcam', quantity: 2, price: 64, inStock: true, warehouse: 'Hobart' };
const WEBCAM_EXTRA_KEY = {
    sku: 'WC-600',
    name: 'Webcam',
    quantity: 2,
    price: 64,
    inStock: true,
    warehouse: 'Hobart',
    colour: 'black',
};
const WEBCAM_INVALID = { sku: 'WC-600', name: 'Webcam', quantity: 2, price: 64, inStock: true, warehouse: 42 };

const ADDRESS_SHAPE = {
    line1: p.string(),
    line2: p.string(),
    city: p.string(),
    region: p.string(),
    postcode: p.string(),
    country: p.string(),
};

const BILLING = {
    line1: 'Level 4',
    line2: '100 George Street',
    city: 'Sydney',
    region: 'NSW',
    postcode: '2000',
    country: 'AU',
};
const SHIPPING = {
    line1: 'Unit 2',
    line2: '15 Smith Street',
    city: 'Fitzroy',
    region: 'VIC',
    postcode: '3065',
    country: 'AU',
};
const SHIPPING_EXTRA_KEY = {
    line1: 'Unit 2',
    line2: '15 Smith Street',
    city: 'Fitzroy',
    region: 'VIC',
    postcode: '3065',
    country: 'AU',
    instructions: 'Leave at the door',
};
const SHIPPING_INVALID = {
    line1: 'Unit 2',
    line2: '15 Smith Street',
    city: 'Fitzroy',
    region: 'VIC',
    postcode: '3065',
    country: 61,
};

interface Category {
    readonly id: number;
    readonly name: string;
    readonly slug: string;
    readonly visible: boolean;
    readonly position: number;
    readonly children: Category[];
}

function stripOrder(contents: p.Schema<unknown>): p.Schema<unknown> {
    return p
        .object({
            id: p.number(),
            reference: p.string(),
            currency: p.string(),
            total: p.number(),
            paid: p.boolean(),
            contents,
        })
        .strip();
}

function setting<OutputType>(value: p.Schema<OutputType>) {
    return p.object({
        key: p.string(),
        label: p.string(),
        description: p.string(),
        editable: p.boolean(),
        updatedAt: p.string(),
        value,
    });
}

function stripSetting(value: p.Schema<unknown>): p.Schema<unknown> {
    return setting(value).strip();
}

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'strip',
        name: 'array',
        matrix: 'extra-keys',
        schema: () => stripOrder(p.array(p.object(LINE_SHAPE).strip())),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [KEYBOARD, MOUSE, CABLE, MONITOR, HEADSET, WEBCAM],
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [KEYBOARD, MOUSE, CABLE, MONITOR, HEADSET, WEBCAM_EXTRA_KEY],
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [KEYBOARD, MOUSE, CABLE, MONITOR, HEADSET, WEBCAM_INVALID],
            },
        },
        representative: ['runtime/safeParse/extra-keys', 'compiled/safeParse/extra-keys'],
        includeIsAndStandard: true,
    },
    {
        group: 'strip',
        name: 'optional-fields',
        matrix: 'extra-keys',
        schema: () =>
            stripOrder(
                p.array(
                    p
                        .object({
                            sku: p.string(),
                            name: p.string(),
                            quantity: p.number(),
                            price: p.number(),
                            note: p.string().optional(),
                            giftWrap: p.boolean().optional(),
                        })
                        .strip(),
                ),
            ),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { sku: 'KB-100', name: 'Keyboard', quantity: 2, price: 49.5, note: 'Wireless', giftWrap: false },
                    { sku: 'MS-200', name: 'Mouse', quantity: 1, price: 19 },
                    { sku: 'CB-300', name: 'Cable', quantity: 4, price: 5.25, note: 'Two metres' },
                    { sku: 'MN-400', name: 'Monitor', quantity: 1, price: 299, giftWrap: true },
                    { sku: 'HS-500', name: 'Headset', quantity: 3, price: 89.95 },
                    { sku: 'WC-600', name: 'Webcam', quantity: 2, price: 64, note: 'Spare', giftWrap: true },
                ],
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { sku: 'KB-100', name: 'Keyboard', quantity: 2, price: 49.5, note: 'Wireless', giftWrap: false },
                    { sku: 'MS-200', name: 'Mouse', quantity: 1, price: 19 },
                    { sku: 'CB-300', name: 'Cable', quantity: 4, price: 5.25, note: 'Two metres' },
                    { sku: 'MN-400', name: 'Monitor', quantity: 1, price: 299, giftWrap: true },
                    { sku: 'HS-500', name: 'Headset', quantity: 3, price: 89.95 },
                    {
                        sku: 'WC-600',
                        name: 'Webcam',
                        quantity: 2,
                        price: 64,
                        note: 'Spare',
                        giftWrap: true,
                        colour: 'black',
                    },
                ],
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { sku: 'KB-100', name: 'Keyboard', quantity: 2, price: 49.5, note: 'Wireless', giftWrap: false },
                    { sku: 'MS-200', name: 'Mouse', quantity: 1, price: 19 },
                    { sku: 'CB-300', name: 'Cable', quantity: 4, price: 5.25, note: 'Two metres' },
                    { sku: 'MN-400', name: 'Monitor', quantity: 1, price: 299, giftWrap: true },
                    { sku: 'HS-500', name: 'Headset', quantity: 3, price: 89.95 },
                    { sku: 'WC-600', name: 'Webcam', quantity: 2, price: 64, note: 'Spare', giftWrap: 'yes' },
                ],
            },
        },
    },
    {
        group: 'strip',
        name: 'tuple',
        matrix: 'extra-keys',
        schema: () => stripOrder(p.tuple(p.object(ADDRESS_SHAPE).strip(), p.object(ADDRESS_SHAPE).strip())),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [BILLING, SHIPPING],
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [BILLING, SHIPPING_EXTRA_KEY],
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [BILLING, SHIPPING_INVALID],
            },
        },
    },
    {
        group: 'strip',
        name: 'root-tuple',
        matrix: 'extra-keys',
        schema: () => p.tuple(p.object(ADDRESS_SHAPE).strip(), p.object(ADDRESS_SHAPE).strip()),
        inputs: {
            valid: [BILLING, SHIPPING],
            extraKeys: [BILLING, SHIPPING_EXTRA_KEY],
            invalid: [BILLING, SHIPPING_INVALID],
        },
    },
    {
        group: 'strip',
        name: 'record',
        matrix: 'extra-keys',
        schema: () => stripOrder(p.record(p.object(LINE_SHAPE).strip())),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    'KB-100': KEYBOARD,
                    'MS-200': MOUSE,
                    'CB-300': CABLE,
                    'MN-400': MONITOR,
                    'HS-500': HEADSET,
                    'WC-600': WEBCAM,
                },
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    'KB-100': KEYBOARD,
                    'MS-200': MOUSE,
                    'CB-300': CABLE,
                    'MN-400': MONITOR,
                    'HS-500': HEADSET,
                    'WC-600': WEBCAM_EXTRA_KEY,
                },
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    'KB-100': KEYBOARD,
                    'MS-200': MOUSE,
                    'CB-300': CABLE,
                    'MN-400': MONITOR,
                    'HS-500': HEADSET,
                    'WC-600': WEBCAM_INVALID,
                },
            },
        },
    },
    {
        group: 'strip',
        name: 'array-of-records',
        matrix: 'extra-keys',
        schema: () => stripOrder(p.array(p.record(p.object(LINE_SHAPE).strip()))),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { 'KB-100': KEYBOARD, 'MS-200': MOUSE, 'CB-300': CABLE },
                    { 'MN-400': MONITOR, 'HS-500': HEADSET, 'WC-600': WEBCAM },
                ],
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { 'KB-100': KEYBOARD, 'MS-200': MOUSE, 'CB-300': CABLE },
                    { 'MN-400': MONITOR, 'HS-500': HEADSET, 'WC-600': WEBCAM_EXTRA_KEY },
                ],
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { 'KB-100': KEYBOARD, 'MS-200': MOUSE, 'CB-300': CABLE },
                    { 'MN-400': MONITOR, 'HS-500': HEADSET, 'WC-600': WEBCAM_INVALID },
                ],
            },
        },
    },
    {
        group: 'strip',
        name: 'nested-record',
        matrix: 'extra-keys',
        schema: () =>
            stripOrder(
                p
                    .object({
                        revision: p.number(),
                        updatedBy: p.string(),
                        members: p.record(p.object(PERSON_SHAPE).strip()),
                    })
                    .strip(),
            ),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    revision: 7,
                    updatedBy: 'grace@example.com',
                    members: {
                        ada: ADA,
                        grace: GRACE,
                        alan: ALAN,
                        katherine: KATHERINE,
                        edsger: EDSGER,
                        barbara: BARBARA,
                    },
                },
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    revision: 7,
                    updatedBy: 'grace@example.com',
                    members: {
                        ada: ADA,
                        grace: GRACE,
                        alan: ALAN,
                        katherine: KATHERINE,
                        edsger: EDSGER,
                        barbara: BARBARA_EXTRA_KEY,
                    },
                },
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    revision: 7,
                    updatedBy: 'grace@example.com',
                    members: {
                        ada: ADA,
                        grace: GRACE,
                        alan: ALAN,
                        katherine: KATHERINE,
                        edsger: EDSGER,
                        barbara: BARBARA_INVALID,
                    },
                },
            },
        },
    },
    {
        group: 'strip',
        name: 'set',
        matrix: 'extra-keys',
        schema: () => stripOrder(p.set(p.object(LINE_SHAPE).strip())),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: new Set([KEYBOARD, MOUSE, CABLE, MONITOR, HEADSET, WEBCAM]),
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: new Set([KEYBOARD, MOUSE, CABLE, MONITOR, HEADSET, WEBCAM_EXTRA_KEY]),
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: new Set([KEYBOARD, MOUSE, CABLE, MONITOR, HEADSET, WEBCAM_INVALID]),
            },
        },
    },
    {
        group: 'strip',
        name: 'map',
        matrix: 'extra-keys',
        schema: () => stripOrder(p.map(p.string(), p.object(LINE_SHAPE).strip())),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: new Map<string, object>([
                    ['KB-100', KEYBOARD],
                    ['MS-200', MOUSE],
                    ['CB-300', CABLE],
                    ['MN-400', MONITOR],
                    ['HS-500', HEADSET],
                    ['WC-600', WEBCAM],
                ]),
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: new Map<string, object>([
                    ['KB-100', KEYBOARD],
                    ['MS-200', MOUSE],
                    ['CB-300', CABLE],
                    ['MN-400', MONITOR],
                    ['HS-500', HEADSET],
                    ['WC-600', WEBCAM_EXTRA_KEY],
                ]),
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: new Map<string, object>([
                    ['KB-100', KEYBOARD],
                    ['MS-200', MOUSE],
                    ['CB-300', CABLE],
                    ['MN-400', MONITOR],
                    ['HS-500', HEADSET],
                    ['WC-600', WEBCAM_INVALID],
                ]),
            },
        },
    },
    {
        group: 'strip',
        name: 'union',
        matrix: 'extra-keys',
        schema: () =>
            stripOrder(p.union(stripSetting(p.string()), stripSetting(p.number()), stripSetting(p.boolean()))),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    key: 'notifications',
                    label: 'Notifications',
                    description: 'Send email when an order ships',
                    editable: true,
                    updatedAt: '2026-12-17T09:30:00Z',
                    value: true,
                },
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    key: 'notifications',
                    label: 'Notifications',
                    description: 'Send email when an order ships',
                    editable: true,
                    updatedAt: '2026-12-17T09:30:00Z',
                    value: true,
                    channel: 'email',
                },
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    key: 'notifications',
                    label: 'Notifications',
                    description: 'Send email when an order ships',
                    editable: true,
                    updatedAt: '2026-12-17T09:30:00Z',
                    value: null,
                },
            },
        },
    },
    {
        group: 'strip',
        name: 'mixed-union',
        matrix: 'extra-keys',
        schema: () => stripOrder(p.union(stripSetting(p.boolean()), setting(p.string()))),
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    key: 'notifications',
                    label: 'Notifications',
                    description: 'Send email when an order ships',
                    editable: true,
                    updatedAt: '2026-12-17T09:30:00Z',
                    value: true,
                },
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    key: 'notifications',
                    label: 'Notifications',
                    description: 'Send email when an order ships',
                    editable: true,
                    updatedAt: '2026-12-17T09:30:00Z',
                    value: true,
                    channel: 'email',
                },
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: {
                    key: 'notifications',
                    label: 'Notifications',
                    description: 'Send email when an order ships',
                    editable: true,
                    updatedAt: '2026-12-17T09:30:00Z',
                    value: null,
                },
            },
        },
    },
    {
        group: 'strip',
        name: 'array-or-string',
        matrix: 'extra-keys',
        schema: () =>
            p.object({ id: p.number(), contents: p.union(p.array(p.object(PERSON_SHAPE).strip()), p.string()) }),
        inputs: {
            valid: { id: 1042, contents: 'Send email when an order ships' },
            extraKeys: { id: 1042, contents: [ADA, GRACE, ALAN, KATHERINE, EDSGER, BARBARA_EXTRA_KEY] },
            invalid: { id: 1042, contents: null },
        },
    },
    {
        group: 'strip',
        name: 'lazy-array',
        matrix: 'extra-keys',
        schema: () => {
            const category: p.Schema<Category> = p.lazy(() =>
                p
                    .object({
                        id: p.number(),
                        name: p.string(),
                        slug: p.string(),
                        visible: p.boolean(),
                        position: p.number(),
                        children: p.array(category),
                    })
                    .strip(),
            );

            return stripOrder(p.array(category));
        },
        inputs: {
            valid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { id: 1, name: 'Audio', slug: 'audio', visible: true, position: 1, children: [] },
                    {
                        id: 2,
                        name: 'Input',
                        slug: 'input',
                        visible: true,
                        position: 2,
                        children: [
                            { id: 3, name: 'Keyboards', slug: 'keyboards', visible: true, position: 1, children: [] },
                        ],
                    },
                    {
                        id: 4,
                        name: 'Video',
                        slug: 'video',
                        visible: true,
                        position: 3,
                        children: [
                            { id: 5, name: 'Monitors', slug: 'monitors', visible: true, position: 1, children: [] },
                            { id: 6, name: 'Webcams', slug: 'webcams', visible: false, position: 2, children: [] },
                        ],
                    },
                ],
            },
            extraKeys: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { id: 1, name: 'Audio', slug: 'audio', visible: true, position: 1, children: [] },
                    {
                        id: 2,
                        name: 'Input',
                        slug: 'input',
                        visible: true,
                        position: 2,
                        children: [
                            { id: 3, name: 'Keyboards', slug: 'keyboards', visible: true, position: 1, children: [] },
                        ],
                    },
                    {
                        id: 4,
                        name: 'Video',
                        slug: 'video',
                        visible: true,
                        position: 3,
                        children: [
                            { id: 5, name: 'Monitors', slug: 'monitors', visible: true, position: 1, children: [] },
                            {
                                id: 6,
                                name: 'Webcams',
                                slug: 'webcams',
                                visible: false,
                                position: 2,
                                children: [],
                                icon: 'camera',
                            },
                        ],
                    },
                ],
            },
            invalid: {
                id: 1042,
                reference: 'ORD-1042',
                currency: 'AUD',
                total: 821.15,
                paid: true,
                contents: [
                    { id: 1, name: 'Audio', slug: 'audio', visible: true, position: 1, children: [] },
                    {
                        id: 2,
                        name: 'Input',
                        slug: 'input',
                        visible: true,
                        position: 2,
                        children: [
                            { id: 3, name: 'Keyboards', slug: 'keyboards', visible: true, position: 1, children: [] },
                        ],
                    },
                    {
                        id: 4,
                        name: 'Video',
                        slug: 'video',
                        visible: true,
                        position: 3,
                        children: [
                            { id: 5, name: 'Monitors', slug: 'monitors', visible: true, position: 1, children: [] },
                            { id: 6, name: 'Webcams', slug: 'webcams', visible: false, position: 2, children: null },
                        ],
                    },
                ],
            },
        },
    },
];

export { definitions };
