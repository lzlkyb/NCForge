import type * as Monaco from "monaco-editor";
import { conf, language } from "monaco-editor/esm/vs/basic-languages/xml/xml.js";
import { javaPalette } from "./javaColors";
import type { Theme } from "./theme";
import { NC_XML_LANGUAGE } from "./fileFormats";

export function registerNcXml(monaco: typeof Monaco) {
  if (monaco.languages.getLanguages().some(item => item.id === NC_XML_LANGUAGE)) return;
  monaco.languages.register({ id: NC_XML_LANGUAGE, aliases: ["NC XML"] });
  monaco.languages.setLanguageConfiguration(NC_XML_LANGUAGE, conf);
  monaco.languages.setMonarchTokensProvider(NC_XML_LANGUAGE, {
    ...language,
    tokenizer: {
      ...language.tokenizer,
      root: [
        // Only a complete qualified name in a declaration slot gets the reference color.
        [/(<interface>)(\s*)([\w$]+(?:\.[\w$]+)+)(\s*)(<\/interface>)/,
          ["tag", "", "nc-reference", "", "tag"]],
        [/(<implementation>)(\s*)([\w$]+(?:\.[\w$]+)+)(\s*)(<\/implementation>)/,
          ["tag", "", "nc-reference", "", "tag"]],
        ...language.tokenizer.root,
      ],
      tag: [
        [/(fullClassName)(\s*=\s*)("[\w$]+(?:\.[\w$]+)+"|'[\w$]+(?:\.[\w$]+)+')/,
          ["attribute.name", "", "nc-reference"]],
        [/(id|mainEntity)(\s*=\s*)("[\w.-]+"|'[\w.-]+')/, ["attribute.name", "", "nc-identifier"]],
        ...language.tokenizer.tag,
      ],
    },
  });
}

export function xmlThemeRules(theme: Theme) {
  const color = javaPalette(theme);
  return [
    { token: "tag.xml", foreground: color.type },
    { token: "metatag.xml", foreground: color.keyword },
    { token: "attribute.name.xml", foreground: color.field },
    { token: "attribute.value.xml", foreground: color.string },
    { token: "delimiter.xml", foreground: color.punctuation },
    { token: "comment.xml", foreground: color.comment, fontStyle: "italic" },
    { token: "comment.content.xml", foreground: color.comment, fontStyle: "italic" },
    { token: "nc-reference.xml", foreground: color.method },
    { token: "nc-identifier.xml", foreground: color.annotation },
  ];
}
