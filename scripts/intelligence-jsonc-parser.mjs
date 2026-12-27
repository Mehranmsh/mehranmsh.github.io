/**
 * Strict JSON-with-comments parser for JSONC configuration files.
 * Removes comments and trailing commas without changing quoted string content.
 */
export function parseJsoncSource(source) {
  if (typeof source !== "string") throw new TypeError("jsonc_source_must_be_string");
  const chars = source.split("");
  const output = source.split("");
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i], next = chars[i + 1];
    if (lineComment) {
      if (ch === "\n" || ch === "\r") lineComment = false;
      else output[i] = " ";
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        output[i] = " ";
        output[i + 1] = " ";
        i += 1;
        blockComment = false;
      } else if (ch !== "\n" && ch !== "\r") output[i] = " ";
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === "/" && next === "/") {
      output[i] = " "; output[i + 1] = " "; i += 1; lineComment = true; continue;
    }
    if (ch === "/" && next === "*") {
      output[i] = " "; output[i + 1] = " "; i += 1; blockComment = true; continue;
    }
  }
  inString = false;
  escaped = false;
  for (let i = 0; i < output.length; i += 1) {
    const ch = output[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch !== ",") continue;
    let next = i + 1;
    while (next < output.length && /\s/.test(output[next])) next += 1;
    if (output[next] === "}" || output[next] === "]") output[i] = " ";
  }
  if (blockComment) throw new SyntaxError("unterminated_jsonc_block_comment");
  return JSON.parse(output.join(""));
}
