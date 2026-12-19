import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { extractCssAssetReferences, extractInlineHtmlStyles } from "./intelligence-github-native-tick.mjs";

function fail(code) {
  process.stderr.write(code + "\n");
  process.exitCode = 1;
}

function safeRegularFile(root, filePath) {
  if (typeof filePath !== "string" || !filePath || isAbsolute(filePath) ||
      filePath.split(/[\\/]/).some(part => !part || part === "." || part === "..")) {
    throw new Error("path_invalid");
  }
  const absolute = resolve(root, filePath);
  const rel = relative(root, absolute);
  if (!rel || rel.startsWith(".." + sep) || rel === ".." || isAbsolute(rel)) {
    throw new Error("path_outside_workspace");
  }
  let cursor = root;
  for (const part of rel.split(sep)) {
    cursor = resolve(cursor, part);
    if (lstatSync(cursor).isSymbolicLink()) throw new Error("symlink_rejected");
  }
  if (!lstatSync(absolute).isFile()) throw new Error("non_regular_file");
  if (realpathSync(absolute) !== absolute) throw new Error("realpath_mismatch");
  return absolute;
}

try {
  const [targetPath, ownerPath, referenceSource, rawIndex, rawInlineStyleIndex] = process.argv.slice(2);
  const referenceIndex = Number(rawIndex);
  const inlineStyleIndex = rawInlineStyleIndex === undefined || rawInlineStyleIndex === "" ? null : Number(rawInlineStyleIndex);
  const htmlOwner = /\.html?$/i.test(String(ownerPath || ""));
  if (!targetPath || !ownerPath || !referenceSource ||
      !Number.isSafeInteger(referenceIndex) || referenceIndex < 1 ||
      (htmlOwner
        ? !Number.isSafeInteger(inlineStyleIndex) || inlineStyleIndex < 1
        : !/\.css$/i.test(ownerPath) || inlineStyleIndex !== null) ||
      !/\.css$/i.test(targetPath) ||
      !/\.css$/i.test(referenceSource) || /[\u0000-\u0020?#%\\]/.test(referenceSource) ||
      referenceSource.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(referenceSource)) {
    throw new Error("css_import_validation_arguments_invalid");
  }
  const root = realpathSync(process.cwd());
  const targetAbsolute = safeRegularFile(root, targetPath);
  const ownerAbsolute = safeRegularFile(root, ownerPath);
  const ownerSource = readFileSync(ownerAbsolute, "utf8");
  const references = htmlOwner
    ? (() => {
        const styles = extractInlineHtmlStyles([ownerPath], () => ownerSource);
        const selected = styles.find(item => Number(/#inline-style(?:-attribute)?-(\\d+)$/.exec(item.path)?.[1] || 0) === inlineStyleIndex);
        return selected
          ? extractCssAssetReferences([selected.path], () => selected.source)
          : [];
      })()
    : extractCssAssetReferences([ownerPath], () => ownerSource);
  const exact = references.find(reference =>
    reference.referenceKind === "import" &&
    reference.index === referenceIndex &&
    reference.source === referenceSource &&
    reference.targetPath === targetPath &&
    (htmlOwner ? reference.inlineStyleIndex === inlineStyleIndex : reference.inlineStyleIndex == null)
  );
  if (!exact) throw new Error("exact_css_import_not_found");
  const css = readFileSync(targetAbsolute, "utf8");
  const normalized = css.replace(/\/\*[\s\S]*?\*\//g, "").trim();
  if (!normalized || !/[{}]/.test(normalized) ||
      !/[A-Za-z_-][\w-]*\s*:[^;{}]+/.test(normalized) ||
      /@import\b|url\s*\(/i.test(normalized)) {
    throw new Error("created_css_content_invalid");
  }
} catch (error) {
  fail("css_create_file_validation_failed:" + String(error?.message || error).slice(0, 100));
}
