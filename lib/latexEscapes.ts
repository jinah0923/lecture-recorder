// LaTeX commands the JSON round trip ate.
//
// The note comes back from Gemini as a JSON string. When the model writes a
// formula's backslash single (`"$\rightarrow$"`) instead of JSON-escaped
// (`"$\\rightarrow$"`), it is still valid JSON — `\r` is the carriage-return
// escape — so JSON.parse quietly turns `\rightarrow` into CR + "ightarrow".
// The CR then also stops `$…$` from being recognised as a formula (no space
// allowed just inside the `$`), and the note showed "$ ightarrow$". Same
// trap for `\t` (\theta, \times, \text), `\b` (\beta, \bar), `\f` (\frac)
// and `\n` (\neq, \nu, \nabla).
//
// The repair is applied where a result is parsed (lib/analysisPipeline.ts,
// app/api/expand-note) and again when rendering (lib/inlineMath.ts), so notes
// saved before this fix display correctly too.

// LaTeX macros that start with "n" — a literal `\n` followed by one of these
// is a command, not a newline (see fixEscapedNewlines). \ne and \ni are left
// out: one letter is too likely to be an ordinary word after a line break.
const N_MACROS =
  "abla|eq|eg|u|ot|exists|subseteq|supseteq|subset|supset|leq|geq|mid|parallel|ewline|leftarrow|rightarrow|Leftarrow|Rightarrow|leftrightarrow|less|gtr|sim|cong|prec|succ|vdash|atural|orm|ormalsize";
const N_MACRO_AFTER = new RegExp(`^(?:${N_MACROS})(?![A-Za-z])`);

// Control characters that, followed by a letter, were a LaTeX command's
// backslash + first letter. CR/BS/FF never belong in note text at all; a
// tab directly followed by a lowercase letter doesn't occur in these notes
// (indentation is spaces, and a tab before a word would be invisible anyway).
const CONTROL_BEFORE_LETTER = /[\r\x08\f\t](?=[a-z])/g;
const CONTROL_LETTER: Record<string, string> = { "\r": "r", "\x08": "b", "\f": "f", "\t": "t" };

// A real newline inside an inline `$…$` formula, followed by an n-macro:
// `$a \neq b$` parsed as "$a " + newline + "eq b$".
const NEWLINE_IN_FORMULA = new RegExp(`(\\$[^$\\n]*)\\n(?=(?:${N_MACROS})(?![A-Za-z])[^$\\n]*\\$)`, "g");

// The CR already gone (trimmed, or turned into a space somewhere): a bare
// "ightarrow" can only be \rightarrow with its first two characters lost.
const ORPHANED_RIGHT = /(?<![\\A-Za-z])(ight(?:arrow|leftharpoons|harpoonup|harpoondown|leftarrows|arrowtail))(?![A-Za-z])/g;

export function repairLatexEscapes(text: string): string {
  if (!/[\r\x08\f\t\n]|ight/.test(text)) return text;
  return text
    .replace(CONTROL_BEFORE_LETTER, (control) => `\\${CONTROL_LETTER[control]}`)
    .replace(NEWLINE_IN_FORMULA, "$1\\n")
    // "$ ightarrow$": the space is where the CR was — dropped too, or the
    // "$" wouldn't open a formula.
    .replace(/(?<=\$)[ \t](?=ight)/g, "")
    .replace(ORPHANED_RIGHT, "\\r$1");
}

// Occasionally the model double-escapes newlines inside a JSON string value
// (literal backslash+n instead of a real line break) — those become real
// newlines. Except where the backslash-n is a LaTeX command (`\neq`, `\nu`,
// `\nabla`, …): turning that into a line break was destroying the formula.
export function fixEscapedNewlines(text: string): string {
  return text.replace(/\\n/g, (match, offset: number, whole: string) =>
    whole[offset - 1] !== "\\" && N_MACRO_AFTER.test(whole.slice(offset + 2)) ? match : "\n",
  );
}

// Ion charges typed as a plain "+": `$NAD+$`, `$2H+$`, `$Fe3+ \rightarrow$`.
// KaTeX draws that as an addition sign hanging at the end. A chemical-looking
// token (capital letter first, not a macro) directly followed by an optional
// digit and "+", where nothing follows but a space, the end, a comma, a
// closing bracket or another command, is a charge: NAD^{+}, Fe^{3+}. "x+y",
// "a + b" and anything already written with ^ are left alone.
const PLAIN_CHARGE = /(?<![\\A-Za-z^_{])([A-Z][A-Za-z]*)(\d?)\+(?=$|[\s,)\]}]|\\)/g;

export function fixPlainCharges(tex: string): string {
  if (!tex.includes("+")) return tex;
  return tex.replace(PLAIN_CHARGE, (_match, species: string, digit: string) =>
    digit ? `${species}^{${digit}+}` : `${species}^+`,
  );
}
