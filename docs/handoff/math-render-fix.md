# Numbers in transcripts render again

PR #7 made every single `$` followed by a digit literal, so model output like
`$40\%$` or `$558{,}033$` showed raw dollars and backslashes. Everything here
is display-only; stored chats are not rewritten.

- A `$<digit>…$` span on one line is math when it is a lone number or
  percentage, or has TeX syntax or operators without prose words
  (`isDigitMath` in `src/core/markdown-math.ts`). The closing `$` must not
  follow a space or precede a digit, so currency stays literal.
- A `%` right after a digit inside math is escaped before KaTeX, which would
  otherwise read it as a comment and drop the rest of the formula.
- `\\$40` (escaped twice) loses one backslash outside code.
- `700{,}000` in plain prose shows as `700,000`.

The tutor formatting prompt is unchanged.
