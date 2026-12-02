"use strict";
/**
 * One lexical pass over a whole source file, with literals and comments replaced
 * by spaces.
 *
 * Every structural scan in this repository used to start from
 * `stripStringsAndComments(line, state)`, which saw one line at a time and asked
 * the caller to guess the block-comment state from `endsWith('/*')`. That works
 * while a literal never spans a line. When it does — a Kotlin raw string, a Java
 * text block — the guess is wrong for every line of the literal, and a brace
 * inside it is counted as code: a lone `{` swallows the declarations that follow,
 * a lone `}` closes the type early and its members reappear on the file facade.
 * Both were measured; see `docs/maintenance/2026-12-01-syntax-tree-cost.md`.
 *
 * What this module does instead is the smallest honest version of the fix: read
 * the file once, track the state across lines, and write a mask of exactly the
 * same length. Length is the contract — downstream code does `indexOf`, `slice`
 * and `fromColumn` arithmetic on the masked line and the raw line together, so a
 * mask that shortened anything would quietly misalign it.
 *
 * Deliberately not a parser. It knows five lexical shapes and nothing else:
 * line comment, block comment (nesting optional), string, raw/triple string,
 * character literal. It does not understand Kotlin interpolation (`${...}` sits
 * inside the literal and is masked with it) and does not try to tell a Kotlin
 * raw string from a Java text block beyond what the three quotes say. Anything
 * that needs grammar is a different job — that is what the B tier would be.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.maskSource = maskSource;
exports.maskSourceLines = maskSourceLines;
const isNewline = (char) => char === '\n' || char === '\r';
/**
 * The whole file, masked. Every character inside a literal or a comment becomes a
 * space; newlines are left alone so the result splits into the same lines as the
 * input.
 */
function maskSource(text, options = {}) {
    const nested = options.nestedBlockComments === true;
    const output = text.split('');
    const length = text.length;
    const blank = (from, to) => {
        const stop = to > length ? length : to;
        for (let index = from; index < stop; index += 1) {
            if (!isNewline(output[index]))
                output[index] = ' ';
        }
    };
    let index = 0;
    while (index < length) {
        const char = text[index];
        const following = text[index + 1];
        if (char === '/' && following === '/') {
            let stop = text.indexOf('\n', index);
            if (stop < 0)
                stop = length;
            blank(index, stop);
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
            blank(index, cursor);
            index = cursor;
            continue;
        }
        // Three quotes in a row: a Kotlin raw string, or a Java text block. Neither
        // takes a backslash escape, so the literal ends at the next three quotes.
        if (char === '"' && following === '"' && text[index + 2] === '"') {
            const close = text.indexOf('"""', index + 3);
            const stop = close < 0 ? length : close + 3;
            blank(index, stop);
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
                // An unterminated literal stops at the line end, as the compiler's
                // error recovery would: masking the rest of the file would hide real
                // declarations behind one missing quote.
                if (current === '\n')
                    break;
                cursor += 1;
            }
            blank(index, cursor);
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
            // A quote that never closes on its line is not a character literal — in
            // Kotlin a lone `'` cannot appear in code at all, so leave it in place
            // rather than mask the rest of the line.
            if (closed) {
                blank(index, cursor);
                index = cursor;
            }
            else {
                index += 1;
            }
            continue;
        }
        index += 1;
    }
    return output.join('');
}
/**
 * The masked file, split the same way callers split the raw file, so line `n` of
 * one lines up with line `n` of the other.
 */
function maskSourceLines(text, options = {}) {
    return maskSource(text, options).split(/\r?\n/);
}
