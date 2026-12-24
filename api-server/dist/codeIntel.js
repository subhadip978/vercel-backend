"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.analyzeProjectFiles = analyzeProjectFiles;
exports.buildRepoMap = buildRepoMap;
exports.findSymbolInFiles = findSymbolInFiles;
exports.getRelatedFiles = getRelatedFiles;
const typescript_1 = __importDefault(require("typescript"));
const path_1 = __importDefault(require("path"));
function getScriptKind(filePath) {
    const ext = path_1.default.posix.extname(filePath).toLowerCase();
    if (ext === '.tsx')
        return typescript_1.default.ScriptKind.TSX;
    if (ext === '.jsx')
        return typescript_1.default.ScriptKind.JSX;
    if (ext === '.js' || ext === '.mjs')
        return typescript_1.default.ScriptKind.JS;
    return typescript_1.default.ScriptKind.TS;
}
function isCodeFile(filePath) {
    return /\.(tsx?|jsx?|mjs)$/i.test(filePath);
}
function resolveRelativeImport(fromFile, specifier, allPaths) {
    if (!specifier.startsWith('.'))
        return null;
    const dir = path_1.default.posix.dirname(fromFile);
    const base = path_1.default.posix.normalize(path_1.default.posix.join(dir, specifier));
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
        if (allPaths.has(c))
            return c;
    }
    return null;
}
function declarationName(node) {
    if (typescript_1.default.isFunctionDeclaration(node) ||
        typescript_1.default.isClassDeclaration(node) ||
        typescript_1.default.isInterfaceDeclaration(node) ||
        typescript_1.default.isTypeAliasDeclaration(node) ||
        typescript_1.default.isEnumDeclaration(node)) {
        if (!node.name)
            return null;
        const kind = typescript_1.default.isFunctionDeclaration(node)
            ? 'function'
            : typescript_1.default.isClassDeclaration(node)
                ? 'class'
                : typescript_1.default.isInterfaceDeclaration(node)
                    ? 'interface'
                    : typescript_1.default.isTypeAliasDeclaration(node)
                        ? 'type'
                        : 'enum';
        return { name: node.name.text, kind };
    }
    if (typescript_1.default.isVariableDeclaration(node) && typescript_1.default.isIdentifier(node.name)) {
        return { name: node.name.text, kind: 'variable' };
    }
    if ((typescript_1.default.isMethodDeclaration(node) ||
        typescript_1.default.isPropertyDeclaration(node) ||
        typescript_1.default.isGetAccessorDeclaration(node) ||
        typescript_1.default.isSetAccessorDeclaration(node)) &&
        (typescript_1.default.isIdentifier(node.name) || typescript_1.default.isStringLiteral(node.name) || typescript_1.default.isNumericLiteral(node.name))) {
        const kind = typescript_1.default.isMethodDeclaration(node)
            ? 'method'
            : typescript_1.default.isGetAccessorDeclaration(node)
                ? 'getter'
                : typescript_1.default.isSetAccessorDeclaration(node)
                    ? 'setter'
                    : 'property';
        return { name: node.name.text, kind };
    }
    return null;
}
function analyzeOneFile(file, allPaths) {
    const intel = {
        path: file.path,
        definitions: [],
        imports: [],
        resolvedImports: [],
        references: new Map(),
        importBindings: {},
    };
    if (!isCodeFile(file.path))
        return intel;
    const sf = typescript_1.default.createSourceFile(file.path, file.content, typescript_1.default.ScriptTarget.Latest, true, getScriptKind(file.path));
    const addReference = (name, pos) => {
        const line = sf.getLineAndCharacterOfPosition(pos).line + 1;
        const lines = intel.references.get(name) ?? [];
        lines.push(line);
        intel.references.set(name, lines);
    };
    const visit = (node, parentQualified) => {
        if (typescript_1.default.isImportDeclaration(node) && typescript_1.default.isStringLiteral(node.moduleSpecifier)) {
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
                    if (typescript_1.default.isNamespaceImport(clause.namedBindings)) {
                        intel.importBindings[clause.namedBindings.name.text] = clause.namedBindings.name.text;
                    }
                    else if (typescript_1.default.isNamedImports(clause.namedBindings)) {
                        for (const element of clause.namedBindings.elements) {
                            const original = element.propertyName ? element.propertyName.text : element.name.text;
                            intel.importBindings[element.name.text] = original;
                        }
                    }
                }
            }
            return;
        }
        if (typescript_1.default.isExportDeclaration(node)) {
            if (node.moduleSpecifier && typescript_1.default.isStringLiteral(node.moduleSpecifier)) {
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
                if (child !== node.name)
                    visit(child, qualified);
            });
            return;
        }
        if (typescript_1.default.isIdentifier(node)) {
            addReference(node.text, node.getStart(sf));
            return;
        }
        node.forEachChild((child) => visit(child, parentQualified));
    };
    visit(sf, '');
    return intel;
}
function analyzeProjectFiles(files) {
    const allPaths = new Set(files.map((f) => f.path));
    const intelMap = new Map();
    for (const file of files) {
        intelMap.set(file.path, analyzeOneFile(file, allPaths));
    }
    return intelMap;
}
// Reference counts by original name: local import aliases count toward the
// name they were imported as, so renamed imports still rank/link correctly.
function effectiveRefCounts(info) {
    const counts = new Map();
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
function buildRepoMap(files, maxChars = 6000, query = '', intelMap) {
    const intel = intelMap ?? analyzeProjectFiles(files);
    const indegree = new Map();
    for (const info of intel.values()) {
        for (const target of info.resolvedImports) {
            indegree.set(target, (indegree.get(target) ?? 0) + 1);
        }
    }
    const queryTokens = query.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
    const ranked = [];
    for (const info of intel.values()) {
        for (const def of info.definitions) {
            let score = (indegree.get(info.path) ?? 0) * 0.5;
            for (const other of intel.values()) {
                if (other.path === info.path)
                    continue;
                const count = effectiveRefCounts(other).get(def.name) ?? 0;
                if (count)
                    score += Math.sqrt(count);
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
    const render = (selected) => {
        const grouped = new Map();
        for (const item of selected) {
            const group = grouped.get(item.path) ?? [];
            group.push(item);
            grouped.set(item.path, group);
        }
        const lines = [];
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
            if (!grouped.has(filePath))
                lines.push(filePath);
        }
        return lines.join('\n');
    };
    const selected = [];
    for (const item of ranked) {
        selected.push(item);
        if (render(selected).length > maxChars) {
            selected.pop();
            break;
        }
    }
    return render(selected);
}
function findSymbolInFiles(files, symbol, intelMap) {
    const target = symbol.trim();
    if (!target)
        return 'Empty symbol name.';
    const simpleTarget = target.split('.').pop() ?? target;
    const intel = intelMap ?? analyzeProjectFiles(files);
    const definedIn = [];
    const referencedIn = [];
    for (const file of files) {
        const info = intel.get(file.path);
        if (!info)
            continue;
        const isDefined = info.definitions.some((d) => d.name === simpleTarget || d.qualified === target || d.qualified.endsWith(`.${simpleTarget}`));
        if (isDefined && !definedIn.includes(file.path)) {
            definedIn.push(file.path);
        }
        const lineNumbers = new Set();
        for (const lines of [info.references.get(simpleTarget) ?? [], info.references.get(target) ?? []]) {
            for (const line of lines)
                lineNumbers.add(line);
        }
        for (const [alias, original] of Object.entries(info.importBindings)) {
            if (original === simpleTarget) {
                for (const line of info.references.get(alias) ?? [])
                    lineNumbers.add(line);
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
function getRelatedFiles(files, targetPath, intelMap) {
    const intel = intelMap ?? analyzeProjectFiles(files);
    const target = intel.get(targetPath);
    if (!target)
        return `File not found in project: ${targetPath}`;
    const importedBy = [];
    for (const [p, info] of intel) {
        if (p !== targetPath && info.resolvedImports.includes(targetPath)) {
            importedBy.push(p);
        }
    }
    const scores = new Map();
    const shared = new Map();
    const bump = (otherPath, symbol, weight) => {
        if (otherPath === targetPath)
            return;
        scores.set(otherPath, (scores.get(otherPath) ?? 0) + weight);
        const names = shared.get(otherPath) ?? new Set();
        names.add(symbol);
        shared.set(otherPath, names);
    };
    const targetDefNames = new Set(target.definitions.map((d) => d.name));
    for (const [otherPath, info] of intel) {
        if (otherPath === targetPath)
            continue;
        const otherCounts = effectiveRefCounts(info);
        for (const name of targetDefNames) {
            const count = otherCounts.get(name) ?? 0;
            if (count)
                bump(otherPath, name, Math.sqrt(count));
        }
        const targetCounts = effectiveRefCounts(target);
        for (const def of info.definitions) {
            const count = targetCounts.get(def.name) ?? 0;
            if (count)
                bump(otherPath, def.name, Math.sqrt(count));
        }
    }
    for (const otherPath of target.resolvedImports) {
        scores.set(otherPath, (scores.get(otherPath) ?? 0) + 5);
        const names = shared.get(otherPath) ?? new Set();
        names.add('(imports)');
        shared.set(otherPath, names);
    }
    for (const otherPath of importedBy) {
        scores.set(otherPath, (scores.get(otherPath) ?? 0) + 5);
        const names = shared.get(otherPath) ?? new Set();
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
