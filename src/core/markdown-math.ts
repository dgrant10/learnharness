import { math } from "micromark-extension-math";
import type { Construct } from "micromark-util-types";

const dollar = "$".charCodeAt(0);

export function isCurrencyDigit(code: number | null): boolean {
	return code !== null && code >= 48 && code <= 57;
}

// Micromark represents Markdown line endings and tabs with negative codes.
function isWhitespace(code: number | null): boolean {
	return code !== null && (code < 0 || /\s/u.test(String.fromCharCode(code)));
}

export function canOpenSingleDollarMath(previous: number | null, next: number | null): boolean {
	if (isCurrencyDigit(next)) return false;
	const followsText = previous !== null && !Number.isNaN(previous) && !isWhitespace(previous);
	const trailsText = next === null || Number.isNaN(next) || isWhitespace(next) || /[.,;:!?)}\]。！？、，）]/u.test(String.fromCharCode(next));
	// A trailing dollar on a numeric literal must not start a span that
	// consumes the next genuine math opener.
	return !followsText || !trailsText;
}

/** Keep the native math tokenizer, with one character of lookahead on a
 * single-dollar opener and closer. Double-dollar math uses its usual rules. */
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
					return code => {
						probe.consume(code);
						return next => {
							singleDollar = next !== dollar;
							return singleDollar && !canOpenSingleDollarMath(previous, next) ? yes(next) : no(next);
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
