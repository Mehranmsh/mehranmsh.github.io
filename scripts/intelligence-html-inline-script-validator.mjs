import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

function maskHtmlRawTextElements(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<!--[\s\S]*?-->/g, whole => " ".repeat(whole.length))
      (whole, tag) => tag.toLowerCase() === "script" ? whole : " ");
      (whole, tag) => tag.toLowerCase() === "script" ? whole : " ".repeat(whole.length));

function findAttribute(attributes, name) {
  const pattern = new RegExp(String.raw`(?<![\w:-])${name}\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))`, "i");
  const found = pattern.exec(String(attributes || ""));
  return found ? String(found[1] ?? found[2] ?? found[3] ?? "").trim() : null;
}

export function extractInlineHtmlScripts(html) {
  const scripts = [];
  const source = maskHtmlRawTextElements(html);
  for (const match of source.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attributes = match[1] || "";
    const body = match[2] || "";
    if (findAttribute(attributes, "src") !== null || !body.trim()) continue;
    scripts.push({
      source: body,
      start: match.index + match[0].indexOf(body),
      end: match.index + match[0].indexOf(body) + body.length,
      module: String(findAttribute(attributes, "type") || "").toLowerCase() === "module"
    });
  }
  return scripts;
}

export function validateInlineHtmlScriptPatch(beforeHtml, afterHtml, scriptIndex, expectedModule, expectedSourceSha256) {
  if (!/^[a-f0-9]{64}$/.test(String(expectedSourceSha256 || ""))) {
    return { ok: false, code: "invalid_original_inline_script_hash" };
  }
  const before = extractInlineHtmlScripts(beforeHtml);
  const after = extractInlineHtmlScripts(afterHtml);
  const original = before[scriptIndex - 1];
  const repaired = after[scriptIndex - 1];
  if (!original || !repaired || before.length !== after.length) {
    return { ok: false, code: "inline_script_inventory_changed" };
  }
  const originalHash = createHash("sha256").update(original.source).digest("hex");
  if (originalHash !== expectedSourceSha256) {
    return { ok: false, code: "original_inline_script_hash_mismatch" };
  }
  if (original.module !== expectedModule || repaired.module !== expectedModule) {
    return { ok: false, code: "inline_script_type_changed" };
  }
  for (let index = 0; index < before.length; index++) {
    if (index !== scriptIndex - 1 &&
        (before[index].source !== after[index].source || before[index].module !== after[index].module)) {
      return { ok: false, code: "unrelated_inline_script_changed" };
    }
  }
  if (beforeHtml.slice(0, original.start) !== afterHtml.slice(0, repaired.start) ||
      beforeHtml.slice(original.end) !== afterHtml.slice(repaired.end)) {
    return { ok: false, code: "changes_outside_target_inline_script" };
  }
  const syntax = validateInlineHtmlScript(afterHtml, scriptIndex, expectedModule);
  return syntax.ok ? { ok: true, scriptIndex, module: expectedModule } : syntax;
}
export function validateInlineHtmlScript(html, scriptIndex, expectedModule) {
  if (!Number.isSafeInteger(scriptIndex) || scriptIndex < 1) {
    return { ok: false, code: "invalid_inline_script_index" };
  }
  const scripts = extractInlineHtmlScripts(html);
  const target = scripts[scriptIndex - 1];
  if (!target) return { ok: false, code: "inline_script_target_missing" };
  if (typeof expectedModule === "boolean" && target.module !== expectedModule) {
    return { ok: false, code: "inline_script_type_changed" };
  }
  try {
    if (target.module) new vm.SourceTextModule(target.source, { identifier: "inline-html-script-" + scriptIndex });
    else new vm.Script(target.source, { filename: "inline-html-script-" + scriptIndex });
  } catch (error) {
    return {
      ok: false,
      code: "inline_script_syntax_invalid",
      detail: String(error?.message || error).replace(/\s+/g, " ").slice(0, 180)
    };
  }
  return { ok: true, scriptIndex, module: target.module };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const path = process.argv[2];
  const rawIndex = process.argv[3] || "";
  const index = Number(rawIndex);
  const rawModule = process.argv[4];
  const expectedModule = rawModule === "1" ? true : rawModule === "0" ? false : null;
  if (!path || !/^\d+$/.test(rawIndex) || expectedModule === null) {
    process.stderr.write("invalid_validator_arguments\n");
    process.exitCode = 2;
  } else {
    try {
      const result = validateInlineHtmlScript(readFileSync(path, "utf8"), index, expectedModule);
      process.stdout.write(JSON.stringify(result) + "\n");
      if (!result.ok) process.exitCode = 1;
    } catch (error) {
      process.stderr.write(String(error?.message || error).slice(0, 180) + "\n");
      process.exitCode = 2;
    }
  }
}
