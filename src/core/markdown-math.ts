import { math } from "micromark-extension-math";
import type { Construct, State } from "micromark-util-types";

const dollar = "$".charCodeAt(0);
const backslash = "\\".charCodeAt(0);

export function isCurrencyDigit(code: number | null): boolean {
	return code !== null && code >= 48 && code <= 57;
}

// Micromark represents Markdown line endings and tabs with negative codes.
function isWhitespace(code: number | null): boolean {
	return code !== null && (code < 0 || /\s/u.test(String.fromCharCode(code)));
}

/** A `$` before a digit is currency unless the text up to the next `$` on the
 * line is clearly math: a lone number or percentage, or TeX syntax/operators
 * without prose words. `after` is the character following that closing `$`;
 * a digit or another `$` there means it does not close this span. */
export function isDigitMath(body: string, after: number | null): boolean {
	if (!body || /\s$/u.test(body) || isCurrencyDigit(after) || after === dollar) return false;
	if (/^\d(?:[\d.,]|\{,\})*[a-z]?(?:\s?\\?%)?$/u.test(body)) return true;
	if (/\\[A-Za-z]+|\{,\}|\^|_\{/u.test(body)) return true;
	return !/[A-Za-z]{3}/u.test(body) && /[\w)}%][ \t]*[-+*/=<>×÷±≤≥≈−][ \t]*[\w({\\-]/u.test(body);
}

/** Whether a single `$` may open math, ignoring the digit rule above. */
export function canOpenSingleDollarMath(previous: number | null, next: number | null): boolean {
	const followsText = previous !== null && !Number.isNaN(previous) && !isWhitespace(previous);
	const trailsText = next === null || Number.isNaN(next) || isWhitespace(next) || /[.,;:!?)}\]。！？、，）]/u.test(String.fromCharCode(next));
	// A trailing dollar on a numeric literal must not start a span that
	// consumes the next genuine math opener.
	return !followsText || !trailsText;
}

/** Keep the native math tokenizer, with one character of lookahead on a
 * single-dollar closer and a currency check on the opener. Double-dollar math uses its usual rules. */
export function currencyAwareMath(): ReturnType<typeof math> {
	const extension = math({ singleDollarTextMath: true });
	const inline = extension.text?.[dollar];
	if (!inline || Array.isArray(inline)) throw new Error("Expected one inline math tokenizer");
	const construct: Construct = {
		...inline,
		tokenize(effects, ok, nok) {
			let singleDollar = false;
			const previous = this.previous;
			const currencyOpening: Construct = {
				tokenize(probe, yes, no) {
					let body = "";
					let escaping = false;
					// Read ahead to the next unescaped dollar on this line.
					const digitSpan: State = code => {
						if (code === null || code < -2) return yes(code);
						probe.consume(code);
						if (code === dollar && !escaping) return after => isDigitMath(body, after) ? no(after) : yes(after);
						escaping = !escaping && code === backslash;
						body += code < 0 ? " " : String.fromCodePoint(code);
						return digitSpan;
					};
					return code => {
						probe.consume(code);
						return next => {
							singleDollar = next !== dollar;
							if (!singleDollar) return no(next);
							if (isCurrencyDigit(next)) return digitSpan(next);
							return canOpenSingleDollarMath(previous, next) ? no(next) : yes(next);
						};
					};
				},
			};
			const startMath = inline.tokenize.call(this, effects, next => singleDollar && isCurrencyDigit(next) ? nok(next) : ok(next), nok);
			return effects.check(currencyOpening, nok, startMath);
		},
	};
	return { ...extension, text: { ...extension.text, [dollar]: construct } };
}
