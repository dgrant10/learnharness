import React from "react";
(globalThis as { React?: typeof React }).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { readContentSpans } from "../src/core/content-reader.ts";

const render = (element: React.ReactElement) => {
	const { document } = parseHTML(`<html><body>${renderToStaticMarkup(element)}</body></html>`);
	const formulas = [...document.querySelectorAll(".katex")];
	const tex = formulas.map(node => node.getAttribute("data-tex"));
	const errors = document.querySelectorAll(".katex-error").length;
	for (const node of document.querySelectorAll(".katex")) node.remove();
	return { tex, errors, prose: document.body.textContent?.trim() };
};
const surfaces = {
	message: (source: string) => <MessageResponse>{source}</MessageResponse>,
	streaming: (source: string) => <MessageResponse streaming>{source}</MessageResponse>,
	tool: (source: string) => <ToolContentResponse>{source}</ToolContentResponse>,
};

// [source, formulas rendered, prose left outside them]
const cases: [string, string[], string][] = [
	[String.raw`$40%$`, [String.raw`40\%`], ""],
	[String.raw`$40\%$`, [String.raw`40\%`], ""],
	[String.raw`$1.5\%$`, [String.raw`1.5\%`], ""],
	[String.raw`$r_E = 9\%$`, [String.raw`r_E = 9\%`], ""],
	[String.raw`$r = 9%$`, [String.raw`r = 9\%`], ""],
	[String.raw`\(25\%\)`, [String.raw`25\%`], ""],
	[String.raw`\(x\)`, ["x"], ""],
	[String.raw`$$PV = \frac{C}{r}$$`, [String.raw`PV = \frac{C}{r}`], ""],
	[String.raw`$558{,}033$`, [String.raw`558{,}033`], ""],
	["$700,000$", ["700,000"], ""],
	[String.raw`$141{,}967 / 2 = 70{,}983.50$`, [String.raw`141{,}967 / 2 = 70{,}983.50`], ""],
	["$6 \\times 5 = 30$", [String.raw`6 \times 5 = 30`], ""],
	["$42/7 = 6$", ["42/7 = 6"], ""],
	["rate $8\\%$, then $4.00$.", [String.raw`8\%`, "4.00"], "rate , then ."],
	["costs $5 and $10", [], "costs $5 and $10"],
	["price $1,051.54 at 8%", [], "price $1,051.54 at 8%"],
	["pay $45.45 or $1,051.54", [], "pay $45.45 or $1,051.54"],
	["$5-$10, ($5)/($10)", [], "$5-$10, ($5)/($10)"],
	["$5 million (US$) at 8%", [], "$5 million (US$) at 8%"],
	[String.raw`costs $5 at $40\%$`, [String.raw`40\%`], "costs $5 at"],
	[String.raw`a $700{,}000, two-year note`, [], "a $700,000, two-year note"],
	[String.raw`only $\\$1{,}320$ and \(S = \\$40\)`, [String.raw`\text{\textdollar}1{,}320`, String.raw`S = \$40`], "only  and"],
	[String.raw`pays \\$1{,}320 now`, [], "pays $1,320 now"],
];

for (const [surface, element] of Object.entries(surfaces)) describe(`numbers and math: ${surface}`, () => {
	for (const [source, tex, prose] of cases) it(source, () => {
		assert.deepEqual(render(element(source)), { tex, errors: 0, prose });
	});
});

describe("literal code and the content reader", () => {
	it("leaves code untouched", () => {
		const source = String.raw`${"`"}\\$40 {,} $40%$${"`"}`;
		assert.equal(render(<MessageResponse>{source}</MessageResponse>).prose, source.slice(1, -1));
		assert.equal(render(<MessageResponse>{"`700{,}000`"}</MessageResponse>).prose, "700{,}000");
	});
	it("agrees with the renderer on digit-first math", () => {
		for (const source of [String.raw`$40\%$`, "$40%$", String.raw`$558{,}033$`])
			assert.deepEqual(readContentSpans(source).map(span => span.kind), ["math"], source);
		for (const source of ["costs $5 and $10", "$5-$10", "$5 million (US$)"])
			assert.deepEqual(readContentSpans(source).map(span => span.kind), ["prose"], source);
	});
});
