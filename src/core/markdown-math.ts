import { math } from "micromark-extension-math";
import type { Construct } from "micromark-util-types";

const dollar = "$".charCodeAt(0);

export function isCurrencyDigit(code: number | null): boolean {
	return code !== null && code >= 48 && code <= 57;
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
			const currencyOpening: Construct = {
				tokenize(probe, yes, no) {
					return code => {
						probe.consume(code);
						return next => {
							singleDollar = next !== dollar;
							return isCurrencyDigit(next) ? yes(next) : no(next);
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
