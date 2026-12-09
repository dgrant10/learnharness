# Dollar signs stay text

Single-dollar delimiters directly before a digit are treated as currency.
This includes comma-grouped amounts in prose. Double-dollar math, ordinary
single-dollar formulas such as `$x^2$`, and legacy backslash delimiters still
render as math. Use double dollars or legacy delimiters for math that starts
with a digit.

The shared tokenizer is used by the transcript and the gap-blank detector.
The content reader applies the same boundary rule when processing the
original source. Rendering tests cover currency by itself, beside formulas,
while streaming, and when loading saved text.
