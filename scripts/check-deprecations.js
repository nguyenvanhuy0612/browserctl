// @ts-check
import path from "node:path";
import ts from "typescript";

const sys = ts.sys;
/** @type {ts.Diagnostic[]} */
const diagnostics = [];
/** @type {ts.FormatDiagnosticsHost} */
const formatHost = {
  getCurrentDirectory: sys.getCurrentDirectory,
  getCanonicalFileName: sys.useCaseSensitiveFileNames ? (file) => file : (file) => file.toLowerCase(),
  getNewLine: () => sys.newLine,
};
const configPath = path.resolve("jsconfig.json");
const rawConfig = ts.readConfigFile(configPath, sys.readFile);
if (rawConfig.error) diagnostics.push(rawConfig.error);
const config = rawConfig.error ? undefined : ts.parseJsonConfigFileContent(rawConfig.config, sys, path.dirname(configPath), undefined, configPath);

if (config) diagnostics.push(...config.errors);
if (config && diagnostics.length === 0) {
  // The dialog shim is shipped but not included in the ordinary type check.
  const runtimeFiles = sys.readDirectory(path.resolve("extension/runtime"), [".js"]);
  const files = [...new Set([...config.fileNames, ...runtimeFiles])];
  const service = ts.createLanguageService({
    ...sys,
    useCaseSensitiveFileNames: () => sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => config.options,
    getScriptFileNames: () => files,
    getScriptVersion: () => "0",
    getScriptSnapshot: (file) => {
      const source = sys.readFile(file);
      return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
    },
    getDefaultLibFileName: ts.getDefaultLibFilePath,
  });
  try {
    for (const file of files) {
      for (const diagnostic of service.getSuggestionDiagnostics(file)) {
        if (diagnostic.reportsDeprecated) diagnostics.push({ ...diagnostic, category: ts.DiagnosticCategory.Error });
      }
    }
  } finally {
    service.dispose();
  }
  if (diagnostics.length === 0) console.log(`No deprecated API usages in ${files.length} files.`);
}

if (diagnostics.length) {
  console.error(ts.formatDiagnostics(diagnostics, formatHost).trimEnd());
  process.exitCode = 1;
}
