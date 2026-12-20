// PTC compiles the program before the sandbox starts. Never run user macros
// here, fold the host environment into the program, or discard its last value.
const compiler = new Bun.Transpiler({
  loader: "ts",
  macro: false,
  deadCodeElimination: false,
  treeShaking: false,
  inline: false,
  trimUnusedImports: false,
  define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
});

const prefix = "async function __dsh_program__() {\n";
const suffix = "\n}";
// Older transpilers drop strict directives unless preceded by an empty statement.
// Newer ones preserve directives but print strings after that statement as templates.
const directiveGuard = compiler.transformSync('"use strict";').trim() ? "" : ";";

// Bun lowers some TS constructs that the provider's strip-only API rejects.
// Mark candidates with a token invalid in code and let Bun distinguish real
// syntax from comments, strings, regular expressions and template text.
const gap = String.raw`(?:\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/|\/\/.*(?=$|[\r\n\u2028\u2029]))*`;
const name = String.raw`[$_\p{ID_Start}][$\p{ID_Continue}]*`;
const modifier = String.raw`(?:public|private|protected|readonly|override)\b`;
const transforms = new RegExp([
  String.raw`\b(?:enum|namespace|module)\b(?=${gap}(?!in\b)${name}${gap}[\{.])`,
  String.raw`\bimport\b(?=${gap}(?:type\b${gap})?${name}${gap}=)`,
  String.raw`\bexport\b(?=${gap}=)`,
  String.raw`([,(]${gap})${modifier}(?=${gap}(?:${modifier}|${name}${gap}[?:,)=]))`,
  "@",
].join("|"), "gu");

export function stripTypeScriptTypes(source) {
  const wrapped = source.startsWith(prefix) && source.endsWith(suffix);
  const input = wrapped ? prefix + directiveGuard + source.slice(prefix.length) : directiveGuard + source;
  const output = compiler.transformSync(input).trimEnd();
  const marked = input.replace(transforms, "$1\x00");
  if (marked !== input) {
    try {
      compiler.scan(marked);
    } catch {
      throw new SyntaxError("DeepSeek PTC 仅支持可擦除的 TypeScript 语法");
    }
  }
  if (!wrapped) return output;
  // Per-call mode slices the generated body at fixed offsets.
  if (output === "async function __dsh_program__() {}") return prefix + suffix;
  if (!output.startsWith(prefix) || !output.endsWith(suffix)) throw new SyntaxError("DeepSeek PTC 程序包装无效");
  return output;
}
