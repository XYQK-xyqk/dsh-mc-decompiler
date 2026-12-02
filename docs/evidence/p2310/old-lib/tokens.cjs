"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isCodeToken = isCodeToken;
exports.tokenizeSource = tokenizeSource;
exports.maskFromTokens = maskFromTokens;
exports.maskViaTokens = maskViaTokens;
/** The three kinds that are text rather than code. */
const TEXTUAL = new Set(['comment', 'string', 'char']);
/** True for a token the scanners may read as code. */
function isCodeToken(token) {
    return token.kind !== 'space' && !TEXTUAL.has(token.kind);
}
const isNewline = (char) => char === '\n' || char === '\r';
const isDigit = (char) => char !== undefined && char >= '0' && char <= '9';
const isWordStart = (char) => char !== undefined && (/[A-Za-z_$]/.test(char) || char > '\u007f');
const isWordPart = (char) => char !== undefined && (/[A-Za-z0-9_$]/.test(char) || char > '\u007f');
/**
 * One pass over the file. Every character lands in exactly one token, so the
 * concatenation is the input.
 */
function tokenizeSource(text, options = {}) {
    const nested = options.nestedBlockComments === true;
    const tokens = [];
    const length = text.length;
    let index = 0;
    let line = 1;
    let lineStart = 0;
    const push = (kind, from, to) => {
        tokens.push({ kind, text: text.slice(from, to), line, column: from - lineStart });
        // Advance the line counter over whatever the token held, so the next token's
        // position is computed from the raw file rather than from a running guess.
        for (let cursor = from; cursor < to; cursor += 1) {
            if (text[cursor] === '\n') {
                line += 1;
                lineStart = cursor + 1;
            }
        }
    };
    while (index < length) {
        const char = text[index];
        const following = text[index + 1];
        if (char === '\n' || char === '\r') {
            let stop = index + 1;
            while (stop < length && isNewline(text[stop]))
                stop += 1;
            push('space', index, stop);
            index = stop;
            continue;
        }
        if (char === ' ' || char === '\t') {
            let stop = index + 1;
            while (stop < length && (text[stop] === ' ' || text[stop] === '\t'))
                stop += 1;
            push('space', index, stop);
            index = stop;
            continue;
        }
        if (char === '/' && following === '/') {
            let stop = text.indexOf('\n', index);
            if (stop < 0)
                stop = length;
            push('comment', index, stop);
            index = stop;
            continue;
        }
        if (char === '/' && following === '*') {
            let depth = 1;
            let cursor = index + 2;
            while (cursor < length) {
                if (nested && text[cursor] === '/' && text[cursor + 1] === '*') {
                    depth += 1;
                    cursor += 2;
                    continue;
                }
                if (text[cursor] === '*' && text[cursor + 1] === '/') {
                    depth -= 1;
                    cursor += 2;
                    if (depth === 0)
                        break;
                    continue;
                }
                cursor += 1;
            }
            push('comment', index, cursor);
            index = cursor;
            continue;
        }
        // Three quotes: a Kotlin raw string or a Java text block. Neither honours a
        // backslash escape, so the literal ends at the next three quotes.
        if (char === '"' && following === '"' && text[index + 2] === '"') {
            const close = text.indexOf('"""', index + 3);
            const stop = close < 0 ? length : close + 3;
            push('string', index, stop);
            index = stop;
            continue;
        }
        if (char === '"') {
            let cursor = index + 1;
            while (cursor < length) {
                const current = text[cursor];
                if (current === '\\') {
                    cursor += 2;
                    continue;
                }
                if (current === '"') {
                    cursor += 1;
                    break;
                }
                // An unterminated literal stops at the line end, as the compiler's error
                // recovery would: reading the rest of the file as a string would hide
                // real declarations behind one missing quote.
                if (current === '\n')
                    break;
                cursor += 1;
            }
            push('string', index, cursor);
            index = cursor;
            continue;
        }
        if (char === "'") {
            let cursor = index + 1;
            let closed = false;
            while (cursor < length) {
                const current = text[cursor];
                if (current === '\\') {
                    cursor += 2;
                    continue;
                }
                if (current === "'") {
                    cursor += 1;
                    closed = true;
                    break;
                }
                if (current === '\n')
                    break;
                cursor += 1;
            }
            // A quote that never closes on its line is not a character literal. It
            // stays a single `punct` token, which is what the mask does with it.
            if (closed) {
                push('char', index, cursor);
                index = cursor;
            }
            else {
                push('punct', index, index + 1);
                index += 1;
            }
            continue;
        }
        if (isWordStart(char)) {
            let stop = index + 1;
            while (stop < length && isWordPart(text[stop]))
                stop += 1;
            push('word', index, stop);
            index = stop;
            continue;
        }
        if (isDigit(char)) {
            let stop = index + 1;
            while (stop < length) {
                const current = text[stop];
                if (current === '.' && isDigit(text[stop + 1])) {
                    stop += 2;
                    continue;
                }
                if (!/[0-9A-Za-z_]/.test(current))
                    break;
                stop += 1;
            }
            push('number', index, stop);
            index = stop;
            continue;
        }
        push('punct', index, index + 1);
        index += 1;
    }
    return tokens;
}
/**
 * The same mask `maskSource` produces, built from tokens. Exists so the two can
 * be compared: if they ever disagree, one of them has an opinion about a string
 * the other does not, and every scanner downstream inherits the difference.
 */
function maskFromTokens(tokens, text) {
    let built = '';
    for (const token of tokens) {
        if (isCodeToken(token)) {
            built += token.text;
            continue;
        }
        // Blank the non-newline characters, as `maskSource` does, so line counts and
        // column offsets stay true.
        built += token.text.replace(/[^\n\r]/g, ' ');
    }
    if (built.length !== text.length) {
        throw new Error(`mask built from tokens is ${built.length} chars, source is ${text.length}`);
    }
    return built;
}
/** Convenience for callers that only want the mask. */
function maskViaTokens(text, options = {}) {
    return maskFromTokens(tokenizeSource(text, options), text);
}
