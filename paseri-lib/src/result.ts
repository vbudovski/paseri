import type { CustomIssueCode, Message, TreeNode } from './issue.ts';
import { messageList, type Translations } from './message.ts';

/** @internal */
interface ParseSuccessResult<OutputType> {
    readonly ok: true;
    readonly value: OutputType;
}

interface ParseErrorResultInterface {
    readonly ok: false;
    readonly issue: TreeNode;
    readonly messages: (locale?: Translations) => readonly Message[];
}

/** @internal */
class ParseErrorResult implements ParseErrorResultInterface {
    readonly ok = false as const;
    private readonly _issue: TreeNode;

    constructor(issue: TreeNode) {
        this._issue = issue;
    }
    get issue(): TreeNode {
        return this._issue;
    }
    messages(locale?: Translations): readonly Message[] {
        return messageList(this._issue, locale);
    }
}

/**
 * `PaseriError` is thrown from `parse` when the data being validated does not adhere to the expected schema.
 */
class PaseriError extends Error {
    private readonly _issue: TreeNode;

    /** @internal */
    constructor(issue: TreeNode) {
        super('Failed to parse. See `e.messages()` for details.');

        this._issue = issue;
    }

    /**
     * Retrieve the error messages for a parsing failure.
     * @param locale The locale to use for error messages.
     */
    messages(locale?: Translations): readonly Message[] {
        return messageList(this._issue, locale);
    }
}

/** @internal */
type ParseResult<OutputType> = ParseSuccessResult<OutputType> | ParseErrorResultInterface;

/**
 * Indicates a successful parse result.
 * @param value The result of the successful parsing.
 */
function ok<OutputType>(value: OutputType): ParseSuccessResult<OutputType> {
    return { ok: true, value };
}

/**
 * Indicates an error parse result.
 * @param code The error code indicating the specific parsing failure.
 * @param params Optional placeholders forwarded to the locale entry for templated messages.
 */
function err(code: string, params?: Record<string, unknown>): ParseErrorResult {
    return new ParseErrorResult({
        type: 'leaf',
        code: code as CustomIssueCode,
        ...(params !== undefined && { params }),
    });
}

// To avoid creating intermediate objects, we return `undefined` when the input value does not need to be sanitised.
// Primitive values can just be passed straight through in the `parse` and `safeParse` functions, and `undefined`
// signals this.
/** @internal */
type InternalParseResult<OutputType> = ParseSuccessResult<OutputType> | TreeNode | undefined;

// The changed value, undefined when nothing changes, or false at the first failure. A failure has no issue.
/** @internal */
type StopEarlyResult<OutputType> = ParseSuccessResult<OutputType> | false | undefined;

/** @internal */
// biome-ignore lint/suspicious/noExplicitAny: Needed to be able to assert Record is ParseSuccessResult.
function isParseSuccess<OutputType>(value: Record<string, any>): value is ParseSuccessResult<OutputType> {
    return value.ok === true;
}

// biome-ignore lint/suspicious/noExplicitAny: Needed to be able to assert Record is TreeNode.
function isIssue(value: Record<string, any>): value is TreeNode {
    return typeof value.type === 'string';
}

export type { InternalParseResult, ParseResult, StopEarlyResult };
export { err, isIssue, isParseSuccess, ok, ParseErrorResult, PaseriError };
