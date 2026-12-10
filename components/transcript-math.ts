import { createMathPlugin } from "@streamdown/math";
import { mathFromMarkdown } from "mdast-util-math";
import { currencyAwareMath } from "@/src/core";
import type { Element, Root } from "hast";
import type { Plugin, Transformer } from "unified";

const math = createMathPlugin();

const remarkCurrencyAwareMath: Plugin = function () {
	const data = this.data() as {
		micromarkExtensions?: ReturnType<typeof currencyAwareMath>[];
		fromMarkdownExtensions?: ReturnType<typeof mathFromMarkdown>[];
	};
	(data.micromarkExtensions ??= []).push(currencyAwareMath());
	(data.fromMarkdownExtensions ??= []).push(mathFromMarkdown());
};
type KatexOptions = { output?: "html"; errorColor?: string };
type File = Parameters<Transformer<Root>>[1];
type RenderKatex = (this: ThisParameterType<Plugin>, options: KatexOptions) => (tree: Root, file: File) => void;
// @streamdown/math supplies a [rehype-katex, options] tuple. Keep its
// parsing, error recovery and defaults, changing only the output format.
const [renderKatex, options] = math.rehypePlugin as [RenderKatex, KatexOptions];

function hasClass(node: Element, name: string): boolean {
	const classes = node.properties.className;
	return Array.isArray(classes) && classes.includes(name);
}

const htmlWithSource: Plugin<[], Root> = function () {
	const render = renderKatex.call(this, { ...options, output: "html" });
	return (tree, file) => {
		const sources: { parent: Root | Element; index: number; tex: string }[] = [];
		const collect = (parent: Root | Element) => {
			parent.children.forEach((node, index) => {
				// TeX digit grouping written in plain prose (`$700{,}000`).
				if (node.type === "text") node.value = node.value.replace(/(?<=\d)\{,\}(?=\d{3})/g, ",");
				if (node.type !== "element") return;
				// Display math is <pre><code class=language-math>; rehype-katex
				// swaps the whole <pre>. Inline math replaces just its own node.
				const token = node.tagName === "pre"
					? node.children.find((child): child is Element => child.type === "element" && child.tagName === "code" && hasClass(child, "language-math"))
					: node;
				if (token && (hasClass(token, "language-math") || hasClass(token, "math-inline") || hasClass(token, "math-display"))) {
					// Models write `9%` inside math; TeX would read that `%` as a
					// comment and silently drop the rest of the formula.
					for (const child of token.children) if (child.type === "text") child.value = child.value.replace(/(?<=\d)%/g, "\\%");
					const tex = token.children.map((child) => child.type === "text" ? child.value : "").join("");
					sources.push({ parent, index, tex });
				} else if (node.tagName !== "code" && node.tagName !== "pre") collect(node);
			});
		};
		collect(tree);
		// rehype-katex replaces each token with a single span in place. Reuse
		// that span rather than keeping a second tree just to recover the TeX.
		render(tree, file);
		for (const { parent, index, tex } of sources) {
			const result = parent.children[index];
			if (result?.type !== "element") continue;
			const formula = hasClass(result, "katex-display")
				? result.children.find((child): child is Element => child.type === "element" && hasClass(child, "katex"))
				: result;
			if (formula && hasClass(formula, "katex")) formula.properties.dataTex = tex;
		}
	};
};

export const transcriptMath = { ...math, remarkPlugin: remarkCurrencyAwareMath, rehypePlugin: htmlWithSource };
