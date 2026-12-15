import { issueCodes, type LeafNode, type TreeNode } from '../issue.ts';
import type { InternalParseResult } from '../result.ts';
import {
    dateRegex,
    datetimeRegex,
    emailRegex,
    emojiRegex,
    ipCidrRegex,
    ipRegex,
    nanoidRegex,
    timeRegex,
    urlRegex,
    uuidRegex,
} from './regex.gen.ts';
import { Schema } from './schema.ts';

const TAG_MIN = 0;
const TAG_MAX = 1;
const TAG_REGEX = 2;
const TAG_INCLUDES = 3;
const TAG_STARTS_WITH = 4;
const TAG_ENDS_WITH = 5;
const TAG_URL = 6;

type StringCheck =
    | { tag: typeof TAG_MIN | typeof TAG_MAX; param: number; issue: TreeNode }
    | { tag: typeof TAG_REGEX | typeof TAG_URL; param: RegExp; issue: TreeNode }
    | { tag: typeof TAG_INCLUDES | typeof TAG_STARTS_WITH | typeof TAG_ENDS_WITH; param: string; issue: TreeNode };

class StringSchema extends Schema<string> {
    private _checks: StringCheck[] | undefined = undefined;

    private readonly issues = {
        INVALID_TYPE: { type: 'leaf', code: issueCodes.INVALID_TYPE, expected: 'string' },
        TOO_SHORT: { type: 'leaf', code: issueCodes.TOO_SHORT },
        TOO_LONG: { type: 'leaf', code: issueCodes.TOO_LONG },
        INVALID_EMAIL: { type: 'leaf', code: issueCodes.INVALID_EMAIL },
        INVALID_EMOJI: { type: 'leaf', code: issueCodes.INVALID_EMOJI },
        INVALID_UUID: { type: 'leaf', code: issueCodes.INVALID_UUID },
        INVALID_NANOID: { type: 'leaf', code: issueCodes.INVALID_NANOID },
        DOES_NOT_INCLUDE: { type: 'leaf', code: issueCodes.DOES_NOT_INCLUDE },
        DOES_NOT_START_WITH: { type: 'leaf', code: issueCodes.DOES_NOT_START_WITH },
        DOES_NOT_END_WITH: { type: 'leaf', code: issueCodes.DOES_NOT_END_WITH },
        INVALID_DATE_STRING: { type: 'leaf', code: issueCodes.INVALID_DATE_STRING },
        INVALID_TIME_STRING: { type: 'leaf', code: issueCodes.INVALID_TIME_STRING },
        INVALID_DATE_TIME_STRING: { type: 'leaf', code: issueCodes.INVALID_DATE_TIME_STRING },
        INVALID_IP_ADDRESS: { type: 'leaf', code: issueCodes.INVALID_IP_ADDRESS },
        INVALID_IP_ADDRESS_RANGE: { type: 'leaf', code: issueCodes.INVALID_IP_ADDRESS_RANGE },
        INVALID_URL: { type: 'leaf', code: issueCodes.INVALID_URL },
        DOES_NOT_MATCH_REGEX: { type: 'leaf', code: issueCodes.DOES_NOT_MATCH_REGEX },
    } as const satisfies Record<string, LeafNode>;

    protected _clone(): StringSchema {
        const cloned = new StringSchema();
        cloned._checks = this._checks?.slice();

        return cloned;
    }
    _parse(value: unknown, _depth: number, _maxDepth: number): InternalParseResult<string> {
        if (typeof value !== 'string') {
            return this.issues.INVALID_TYPE;
        }

        if (this._checks !== undefined) {
            const checks = this._checks;
            for (let i = 0; i < checks.length; i++) {
                const check = checks[i];
                switch (check.tag) {
                    case TAG_MIN:
                        if (value.length < check.param) {
                            return check.issue;
                        }
                        break;
                    case TAG_MAX:
                        if (value.length > check.param) {
                            return check.issue;
                        }
                        break;
                    case TAG_REGEX:
                        check.param.lastIndex = 0;
                        if (!check.param.test(value)) {
                            return check.issue;
                        }
                        break;
                    case TAG_INCLUDES:
                        if (!value.includes(check.param)) {
                            return check.issue;
                        }
                        break;
                    case TAG_STARTS_WITH:
                        if (!value.startsWith(check.param)) {
                            return check.issue;
                        }
                        break;
                    case TAG_ENDS_WITH:
                        if (!value.endsWith(check.param)) {
                            return check.issue;
                        }
                        break;
                    case TAG_URL:
                        check.param.lastIndex = 0;
                        if (!check.param.test(value) && !URL.canParse(value)) {
                            return check.issue;
                        }
                        break;
                }
            }
        }

        return undefined;
    }
    override _is(value: unknown, _depth: number, _maxDepth: number): boolean {
        if (typeof value !== 'string') {
            return false;
        }

        if (this._checks !== undefined) {
            const checks = this._checks;
            for (let i = 0; i < checks.length; i++) {
                const check = checks[i];
                switch (check.tag) {
                    case TAG_MIN:
                        if (value.length < check.param) {
                            return false;
                        }
                        break;
                    case TAG_MAX:
                        if (value.length > check.param) {
                            return false;
                        }
                        break;
                    case TAG_REGEX:
                        check.param.lastIndex = 0;
                        if (!check.param.test(value)) {
                            return false;
                        }
                        break;
                    case TAG_INCLUDES:
                        if (!value.includes(check.param)) {
                            return false;
                        }
                        break;
                    case TAG_STARTS_WITH:
                        if (!value.startsWith(check.param)) {
                            return false;
                        }
                        break;
                    case TAG_ENDS_WITH:
                        if (!value.endsWith(check.param)) {
                            return false;
                        }
                        break;
                    case TAG_URL:
                        check.param.lastIndex = 0;
                        if (!check.param.test(value) && !URL.canParse(value)) {
                            return false;
                        }
                        break;
                }
            }
        }

        return true;
    }
    override _canChangeInput(): boolean {
        return false;
    }
    override _containsCallback(): boolean {
        return false;
    }
    min(length: number): StringSchema {
        if (!Number.isInteger(length) || length < 0) {
            throw new Error('Length must be a non-negative integer.');
        }
        if (length > this._effectiveMaxLength()) {
            throw new Error('Minimum length must not exceed maximum length.');
        }

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_MIN, param: length, issue: this.issues.TOO_SHORT });

        return cloned;
    }
    max(length: number): StringSchema {
        if (!Number.isInteger(length) || length < 0) {
            throw new Error('Length must be a non-negative integer.');
        }
        if (length < this._effectiveMinLength()) {
            throw new Error('Minimum length must not exceed maximum length.');
        }

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_MAX, param: length, issue: this.issues.TOO_LONG });

        return cloned;
    }
    // Binding length bounds across any repeated min/max calls: the largest minimum and the smallest maximum.
    private _effectiveMinLength(): number {
        let min = 0;
        if (this._checks !== undefined) {
            for (const check of this._checks) {
                if (check.tag === TAG_MIN && check.param > min) {
                    min = check.param;
                }
            }
        }

        return min;
    }
    private _effectiveMaxLength(): number {
        let max = Number.POSITIVE_INFINITY;
        if (this._checks !== undefined) {
            for (const check of this._checks) {
                if (check.tag === TAG_MAX && check.param < max) {
                    max = check.param;
                }
            }
        }

        return max;
    }
    length(length: number): StringSchema {
        if (!Number.isInteger(length) || length < 0) {
            throw new Error('Length must be a non-negative integer.');
        }
        // A fixed length pins both bounds, so it contradicts any existing bound that excludes it — guard the same
        // way min()/max() do, rather than silently stacking checks that reject every input.
        if (length < this._effectiveMinLength() || length > this._effectiveMaxLength()) {
            throw new Error('Minimum length must not exceed maximum length.');
        }

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_MAX, param: length, issue: this.issues.TOO_LONG });
        cloned._checks.push({ tag: TAG_MIN, param: length, issue: this.issues.TOO_SHORT });

        return cloned;
    }
    email(): StringSchema {
        const regex = emailRegex();

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_EMAIL });

        return cloned;
    }
    emoji(): StringSchema {
        const regex = emojiRegex();

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_EMOJI });

        return cloned;
    }
    uuid(): StringSchema {
        const regex = uuidRegex();

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_UUID });

        return cloned;
    }
    nanoid(): StringSchema {
        const regex = nanoidRegex();

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_NANOID });

        return cloned;
    }
    includes(searchString: string): StringSchema {
        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_INCLUDES, param: searchString, issue: this.issues.DOES_NOT_INCLUDE });

        return cloned;
    }
    startsWith(searchString: string): StringSchema {
        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_STARTS_WITH, param: searchString, issue: this.issues.DOES_NOT_START_WITH });

        return cloned;
    }
    endsWith(searchString: string): StringSchema {
        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_ENDS_WITH, param: searchString, issue: this.issues.DOES_NOT_END_WITH });

        return cloned;
    }
    date(): StringSchema {
        const regex = dateRegex();

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_DATE_STRING });

        return cloned;
    }
    time(options: { precision?: number; offset?: boolean; local?: boolean } = {}): StringSchema {
        if (options.precision !== undefined && (!Number.isInteger(options.precision) || options.precision < 0)) {
            throw new Error('Precision must be a non-negative integer.');
        }

        const regex = timeRegex(options.precision, options.offset, options.local);

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_TIME_STRING });

        return cloned;
    }
    datetime(options: { precision?: number; offset?: boolean; local?: boolean } = {}): StringSchema {
        if (options.precision !== undefined && (!Number.isInteger(options.precision) || options.precision < 0)) {
            throw new Error('Precision must be a non-negative integer.');
        }

        const regex = datetimeRegex(options.precision, options.offset, options.local);

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_DATE_TIME_STRING });

        return cloned;
    }
    ip(options: { version?: 4 | 6 } = {}): StringSchema {
        const regex = ipRegex(options.version);

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_IP_ADDRESS });

        return cloned;
    }
    cidr(options: { version?: 4 | 6 } = {}): StringSchema {
        const regex = ipCidrRegex(options.version);

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.INVALID_IP_ADDRESS_RANGE });

        return cloned;
    }
    url(): StringSchema {
        const regex = urlRegex();

        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_URL, param: regex, issue: this.issues.INVALID_URL });

        return cloned;
    }
    regex(regex: RegExp): StringSchema {
        const cloned = this._clone();
        cloned._checks = cloned._checks || [];
        cloned._checks.push({ tag: TAG_REGEX, param: regex, issue: this.issues.DOES_NOT_MATCH_REGEX });

        return cloned;
    }
}

const singleton = /* @__PURE__ */ new StringSchema();

/**
 * [String](https://paseri.dev/reference/schema/primitives/string/) schema.
 */
const string = /* @__PURE__ */ (): StringSchema => singleton;

export {
    dateRegex,
    datetimeRegex,
    emailRegex,
    emojiRegex,
    ipCidrRegex,
    ipRegex,
    nanoidRegex,
    StringSchema,
    string,
    timeRegex,
    urlRegex,
    uuidRegex,
};
