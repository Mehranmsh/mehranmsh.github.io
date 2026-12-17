import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

function maskHtmlRawTextElements(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|textarea|title)\b((?:"[^"]*"|'[^']*'|[^'">])*)>[\s\S]*?(?:<\/\1\s*>|$)/gi,
      (whole, tag) => tag.toLowerCase() === "script" ? whole : " ");
}

function findAttribute(attributes, name) {
  const pattern = new RegExp(\`(?<![\\\\w:-])\${name}\\\\s*=\\\\s*(?:"([^"]*)"|'([^']*)'|([^\\\\s>]+))\`, "i");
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
      module: String(findAttribute(attributes, "type") || "").toLowerCase() === "module"
    });
  }
  return scripts;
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
