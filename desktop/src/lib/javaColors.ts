import type { Theme } from "./theme";

const palettes = {
  light: {
    keyword: "71379A", type: "20549A", field: "883E73", method: "075C73",
    string: "2B683E", annotation: "8A4C15", number: "984921", comment: "536570",
    namespace: "52637D", parameter: "415C76", variable: "273241", punctuation: "555E70",
    /**
     * 括号六档色（只给 `editorBracketHighlight` / `editorBracketPairGuide` 用，不进 token 规则）。
     * 与上面 12 个 token 色刻意错开色相，明度带贴着 `punctuation`：深色底不刺眼、浅色底够分辨。
     * 六档必须互不相同——同色会让 `bracketPairColorization` 开着也看不出嵌套层级。
     */
    bracket: ["2E7D8C", "9A6A1E", "6E4FA3", "A64B6A", "4C7A34", "55688F"],
  },
  dark: {
    keyword: "CEA5F1", type: "9EBCFF", field: "E5A1CD", method: "80CFDC",
    string: "A8D5A1", annotation: "F0C18A", number: "F0AF86", comment: "A0B2BF",
    namespace: "A6B6CD", parameter: "AFCAE1", variable: "DCE6F2", punctuation: "A7B3C2",
    bracket: ["6FC5D4", "D8A85E", "B39BE6", "E39BB3", "96C97A", "9BB0DC"],
  },
} as const;

// Java's Monarch tokenizer uses keyword.<word>.java rather than keyword.java.
const javaKeywords = `abstract assert boolean break byte case catch char class const continue default do double
  else enum extends final finally float for goto if implements import instanceof int interface long native
  new package private protected public return short static strictfp super switch synchronized this throw
  throws transient try void volatile while true false yield record sealed non-sealed permits`.split(/\s+/);

export const javaSemanticToken = (kind: string): string => `nc-java-${kind}`;
export const javaPalette = (theme: Theme) => palettes[theme];

// Monaco matches an ordered modifier string. Resolve the two visible modifiers
// together so declaration/access modifiers cannot mask either style.
export function javaStyledKind(kind: string, isStatic: boolean, isDeprecated: boolean) {
  const staticMember = isStatic && (kind === "method" || kind === "field" || kind === "constant");
  return kind + (staticMember ? "-static" : "") + (isDeprecated ? "-deprecated" : "");
}

export const javaStyleFlags = [[false, false], [true, false], [false, true], [true, true]] as const;

export function javaTokenRules(theme: Theme) {
  const color = javaPalette(theme);
  const lexical = [
    ...javaKeywords.map(word => ({ token: `keyword.${word}.java`, foreground: color.keyword })),
    ...["string", "string.escape", "string.invalid"].map(token => ({ token: `${token}.java`, foreground: color.string })),
    ...["number", "number.float", "number.hex", "number.octal", "number.binary"].map(token => ({ token: `${token}.java`, foreground: color.number })),
    { token: "annotation.java", foreground: color.annotation },
    { token: "comment.java", foreground: color.comment, fontStyle: "italic" },
    { token: "comment.doc.java", foreground: color.comment, fontStyle: "italic" },
  ];
  const semantic: [string, string, string?][] = [
    ["keyword", color.keyword], ["type", color.type], ["class", color.type],
    ["interface", color.type, "italic"], ["enum", color.type],
    ["typeParameter", color.type, "italic"], ["struct", color.type], ["field", color.field],
    ["constant", color.field, "bold"], ["method", color.method],
    ["variable", color.variable], ["parameter", color.parameter],
    ["namespace", color.namespace], ["annotation", color.annotation], ["string", color.string],
    ["number", color.number], ["operator", color.punctuation], ["comment", color.comment, "italic"],
    ["regexp", color.string], ["macro", color.annotation], ["label", color.annotation],
  ];
  return [
    ...lexical,
    ...semantic.flatMap(([kind, foreground, baseStyle]) => {
      const rules = new Map<string, { token: string; foreground: string; fontStyle: string }>();
      for (const [isStatic, isDeprecated] of javaStyleFlags) {
        const styled = javaStyledKind(kind, isStatic, isDeprecated);
        const fontStyle = [baseStyle, styled.startsWith(kind + "-static") && "italic", isDeprecated && "strikethrough"].filter(Boolean).join(" ");
        rules.set(styled, { token: javaSemanticToken(styled), foreground, fontStyle });
      }
      return [...rules.values()];
    }),
  ];
}
