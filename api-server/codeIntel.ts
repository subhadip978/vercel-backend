import ts from 'typescript';
import path from 'path';
import type { GeneratedFile } from './aiService';

export interface DefinitionInfo {
  name: string;
  qualified: string;
  kind: string;
  line: number;
}

export interface FileIntel {
  path: string;
  definitions: DefinitionInfo[];
  imports: string[];
  resolvedImports: string[];
  references: Map<string, number[]>;
  importBindings: Record<string, string>;
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = path.posix.extname(filePath).toLowerCase();
  if (ext === '.tsx') return ts.ScriptKind.TSX;
  if (ext === '.jsx') return ts.ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs') return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isCodeFile(filePath: string): boolean {
  return /\.(tsx?|jsx?|mjs)$/i.test(filePath);
}

function resolveRelativeImport(fromFile: string, specifier: string, allPaths: Set<string>): string | null {
  if (!specifier.startsWith('.')) return null;
  const dir = path.posix.dirname(fromFile);
  const base = path.posix.normalize(path.posix.join(dir, specifier));

  const candidates = [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.jsx`,
    `${base}.js`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    `${base}/index.jsx`,
    `${base}/index.js`,
  ];

  for (const c of candidates) {
    if (allPaths.has(c)) return c;
  }
  return null;
}

function declarationName(node: ts.Node): { name: string; kind: string } | null {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node)
  ) {
    if (!node.name) return null;
    const kind = ts.isFunctionDeclaration(node)
      ? 'function'
      : ts.isClassDeclaration(node)
        ? 'class'
        : ts.isInterfaceDeclaration(node)
          ? 'interface'
          : ts.isTypeAliasDeclaration(node)
            ? 'type'
            : 'enum';
    return { name: node.name.text, kind };
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    return { name: node.name.text, kind: 'variable' };
  }
  if (
    (ts.isMethodDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNumericLiteral(node.name))
  ) {
    const kind = ts.isMethodDeclaration(node)
      ? 'method'
      : ts.isGetAccessorDeclaration(node)
        ? 'getter'
        : ts.isSetAccessorDeclaration(node)
          ? 'setter'
          : 'property';
    return { name: node.name.text, kind };
  }
  return null;
}

function analyzeOneFile(file: GeneratedFile, allPaths: Set<string>): FileIntel {
  const intel: FileIntel = {
    path: file.path,
    definitions: [],
    imports: [],
    resolvedImports: [],
    references: new Map(),
    importBindings: {},
  };
  if (!isCodeFile(file.path)) return intel;

  const sf = ts.createSourceFile(
    file.path,
    file.content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(file.path)
  );

  const addReference = (name: string, pos: number) => {
    const line = sf.getLineAndCharacterOfPosition(pos).line + 1;
    const lines = intel.references.get(name) ?? [];
    lines.push(line);
    intel.references.set(name, lines);
  };

  const visit = (node: ts.Node, parentQualified: string) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      intel.imports.push(spec);
      const resolved = resolveRelativeImport(file.path, spec, allPaths);
      if (resolved && !intel.resolvedImports.includes(resolved)) {
        intel.resolvedImports.push(resolved);
      }
      const clause = node.importClause;
      if (clause) {
        if (clause.name) {
          intel.importBindings[clause.name.text] = clause.name.text;
        }
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            intel.importBindings[clause.namedBindings.name.text] = clause.namedBindings.name.text;
          } else if (ts.isNamedImports(clause.namedBindings)) {
            for (const element of clause.namedBindings.elements) {
              const original = element.propertyName ? element.propertyName.text : element.name.text;
              intel.importBindings[element.name.text] = original;
            }
          }
        }
      }
      return;
    }

    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const spec = node.moduleSpecifier.text;
        intel.imports.push(spec);
        const resolved = resolveRelativeImport(file.path, spec, allPaths);
        if (resolved && !intel.resolvedImports.includes(resolved)) {
          intel.resolvedImports.push(resolved);
        }
      }
      return;
    }

    const decl = declarationName(node);
    if (decl) {
      const qualified = parentQualified ? `${parentQualified}.${decl.name}` : decl.name;
      intel.definitions.push({
        name: decl.name,
        qualified,
        kind: decl.kind,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      });
      node.forEachChild((child) => {
        if (child !== (node as any).name) visit(child, qualified);
      });
      return;
    }

    if (ts.isIdentifier(node)) {
      addReference(node.text, node.getStart(sf));
      return;
    }

    node.forEachChild((child) => visit(child, parentQualified));
  };

  visit(sf, '');
  return intel;
}

export function analyzeProjectFiles(files: GeneratedFile[]): Map<string, FileIntel> {
  const allPaths = new Set(files.map((f) => f.path));
  const intelMap = new Map<string, FileIntel>();
  for (const file of files) {
    intelMap.set(file.path, analyzeOneFile(file, allPaths));
  }
  return intelMap;
}

// Reference counts by original name: local import aliases count toward the
// name they were imported as, so renamed imports still rank/link correctly.
function effectiveRefCounts(info: FileIntel): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [name, lines] of info.references) {
    counts.set(name, (counts.get(name) ?? 0) + lines.length);
  }
  for (const [alias, original] of Object.entries(info.importBindings)) {
    if (alias !== original && info.references.has(alias)) {
      counts.set(original, (counts.get(original) ?? 0) + (info.references.get(alias)?.length ?? 0));
    }
  }
  return counts;
}

export function buildRepoMap(
  files: GeneratedFile[],
  maxChars = 6000,
  query = '',
  intelMap?: Map<string, FileIntel>
): string {
  const intel = intelMap ?? analyzeProjectFiles(files);
  const indegree = new Map<string, number>();
  for (const info of intel.values()) {
    for (const target of info.resolvedImports) {
      indegree.set(target, (indegree.get(target) ?? 0) + 1);
    }
  }
  const queryTokens = query.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);

  interface RankedDef {
    score: number;
    path: string;
    def: DefinitionInfo;
  }
  const ranked: RankedDef[] = [];
  for (const info of intel.values()) {
    for (const def of info.definitions) {
      let score = (indegree.get(info.path) ?? 0) * 0.5;
      for (const other of intel.values()) {
        if (other.path === info.path) continue;
        const count = effectiveRefCounts(other).get(def.name) ?? 0;
        if (count) score += Math.sqrt(count);
      }
      const loweredName = def.name.toLowerCase();
      const loweredQualified = def.qualified.toLowerCase();
      const loweredPath = info.path.toLowerCase();
      for (const token of queryTokens) {
        if (token === loweredName || loweredQualified.includes(token) || loweredPath.includes(token)) {
          score = score * 10 + 10;
          break;
        }
      }
      ranked.push({ score, path: info.path, def });
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.def.line - b.def.line);

  const render = (selected: RankedDef[]): string => {
    const grouped = new Map<string, RankedDef[]>();
    for (const item of selected) {
      const group = grouped.get(item.path) ?? [];
      group.push(item);
      grouped.set(item.path, group);
    }
    const lines: string[] = [];
    for (const [filePath, items] of grouped) {
      const info = intel.get(filePath);
      const defNames = items.map((item) => `${item.def.qualified} (${item.def.kind} L${item.def.line})`);
      const parts = [filePath, `defs: ${defNames.join(', ')}`];
      if (info && info.resolvedImports.length > 0) {
        parts.push(`imports: ${info.resolvedImports.join(', ')}`);
      }
      lines.push(parts.join(' | '));
    }
    // Files with no selected definitions still listed (path only) if budget remains.
    for (const filePath of Array.from(intel.keys()).sort()) {
      if (!grouped.has(filePath)) lines.push(filePath);
    }
    return lines.join('\n');
  };

  const selected: RankedDef[] = [];
  for (const item of ranked) {
    selected.push(item);
    if (render(selected).length > maxChars) {
      selected.pop();
      break;
    }
  }
  return render(selected);
}

export function findSymbolInFiles(
  files: GeneratedFile[],
  symbol: string,
  intelMap?: Map<string, FileIntel>
): string {
  const target = symbol.trim();
  if (!target) return 'Empty symbol name.';
  const simpleTarget = target.split('.').pop() ?? target;

  const intel = intelMap ?? analyzeProjectFiles(files);
  const definedIn: string[] = [];
  const referencedIn: string[] = [];

  for (const file of files) {
    const info = intel.get(file.path);
    if (!info) continue;

    const isDefined = info.definitions.some(
      (d) => d.name === simpleTarget || d.qualified === target || d.qualified.endsWith(`.${simpleTarget}`)
    );
    if (isDefined && !definedIn.includes(file.path)) {
      definedIn.push(file.path);
    }

    const lineNumbers = new Set<number>();
    for (const lines of [info.references.get(simpleTarget) ?? [], info.references.get(target) ?? []]) {
      for (const line of lines) lineNumbers.add(line);
    }
    for (const [alias, original] of Object.entries(info.importBindings)) {
      if (original === simpleTarget) {
        for (const line of info.references.get(alias) ?? []) lineNumbers.add(line);
      }
    }
    if (lineNumbers.size > 0) {
      const contentLines = file.content.split('\n');
      const matchingLines = Array.from(lineNumbers)
        .sort((a, b) => a - b)
        .slice(0, 5)
        .map((lineNo) => `  L${lineNo}: ${(contentLines[lineNo - 1] ?? '').trim()}`);
      referencedIn.push(`${file.path}\n${matchingLines.join('\n')}`);
    }
  }

  return [
    `Symbol: ${target}`,
    `Defined in: ${definedIn.length > 0 ? definedIn.join(', ') : '(none)'}`,
    `References:\n${referencedIn.length > 0 ? referencedIn.join('\n') : '(none)'}`,
  ].join('\n');
}

export function getRelatedFiles(
  files: GeneratedFile[],
  targetPath: string,
  intelMap?: Map<string, FileIntel>
): string {
  const intel = intelMap ?? analyzeProjectFiles(files);
  const target = intel.get(targetPath);
  if (!target) return `File not found in project: ${targetPath}`;

  const importedBy: string[] = [];
  for (const [p, info] of intel) {
    if (p !== targetPath && info.resolvedImports.includes(targetPath)) {
      importedBy.push(p);
    }
  }

  const scores = new Map<string, number>();
  const shared = new Map<string, Set<string>>();
  const bump = (otherPath: string, symbol: string, weight: number) => {
    if (otherPath === targetPath) return;
    scores.set(otherPath, (scores.get(otherPath) ?? 0) + weight);
    const names = shared.get(otherPath) ?? new Set<string>();
    names.add(symbol);
    shared.set(otherPath, names);
  };

  const targetDefNames = new Set(target.definitions.map((d) => d.name));
  for (const [otherPath, info] of intel) {
    if (otherPath === targetPath) continue;
    const otherCounts = effectiveRefCounts(info);
    for (const name of targetDefNames) {
      const count = otherCounts.get(name) ?? 0;
      if (count) bump(otherPath, name, Math.sqrt(count));
    }
    const targetCounts = effectiveRefCounts(target);
    for (const def of info.definitions) {
      const count = targetCounts.get(def.name) ?? 0;
      if (count) bump(otherPath, def.name, Math.sqrt(count));
    }
  }
  for (const otherPath of target.resolvedImports) {
    scores.set(otherPath, (scores.get(otherPath) ?? 0) + 5);
    const names = shared.get(otherPath) ?? new Set<string>();
    names.add('(imports)');
    shared.set(otherPath, names);
  }
  for (const otherPath of importedBy) {
    scores.set(otherPath, (scores.get(otherPath) ?? 0) + 5);
    const names = shared.get(otherPath) ?? new Set<string>();
    names.add('(imported-by)');
    shared.set(otherPath, names);
  }

  const ranked = Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20);
  const relatedLines = ranked.map(([otherPath]) => {
    const names = Array.from(shared.get(otherPath) ?? []).sort();
    const shown = names.slice(0, 8).join(', ') + (names.length > 8 ? `, +${names.length - 8} more` : '');
    return `  ${otherPath} (shared: ${shown})`;
  });

  return [
    `Related files for ${targetPath}:`,
    `- Imports: ${target.resolvedImports.length > 0 ? target.resolvedImports.join(', ') : '(none)'}`,
    `- Imported by: ${importedBy.length > 0 ? importedBy.join(', ') : '(none)'}`,
    `- Related:`,
    ...(relatedLines.length > 0 ? relatedLines : ['  (none)']),
  ].join('\n');
}
