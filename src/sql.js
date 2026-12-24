/** Strings, quoted names, comments, words, and everything else one character at a time. */
export const TOKEN = /[eE]'(?:\\[^]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([A-Za-z_]\w*)?\$[^]*?\$\1\$|--[^\n]*|\/\*[^]*?\*\/|[A-Za-z_][\w$]*|\d+(?:\.\d+)?|[^]/g;

/** An action is made of single statements that read or change rows. Anything else is refused, however it is dressed up. */
export function onlyOne(sql) {
  let first = null, ended = false;
  for (const [t] of String(sql).matchAll(TOKEN)) {
    if (/^(\s|--|\/\*)/.test(t)) continue;
    if (ended) throw new Error('One statement at a time, please.');
    if (t === ';') { ended = first !== null; continue; }
    if (first === null && t !== '(') {
      first = t;
      if (!/^(select|insert|replace|update|delete|merge|with|values|table)$/i.test(t)) throw new Error(`Not allowed inside an action: ${t.toUpperCase()}. Use retcon.migrate() for schema changes.`);
    }
  }
}
