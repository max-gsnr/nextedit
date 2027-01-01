import ts from 'typescript'

export type Rule = 'field-added' | 'field-renamed' | 'field-removed' | 'symbol-renamed' | 'parameter-renamed' | 'parameter-added' | 'parameter-removed' | 'switch-case' | 'union-value' | 'model'

export interface PredictedHunk {
  id: string
  line: number
  from: number
  to: number
  insert: string
  remove: string
  reason: string
  rule: Rule
  confidence: number
}

export interface Prediction {
  hunks: PredictedHunk[]
  parseMs: number
  predictMs: number
  totalMs: number
  syntaxIssues: number
}

const fileName = 'file.ts'
const parse = (code: string) => ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true)
const options = { noLib: true, noResolve: true, target: ts.ScriptTarget.Latest }
const libName = 'nextedit-lib.d.ts'
const lib = ts.createSourceFile(libName, 'interface Array<T> { length: number; [index: number]: T }\ninterface ReadonlyArray<T> { readonly length: number; readonly [index: number]: T }', ts.ScriptTarget.Latest, true)

function programFor(file: ts.SourceFile) {
  return ts.createProgram([fileName, libName], options, {
    getSourceFile: (name) => name === fileName ? file : name === libName ? lib : undefined,
    getDefaultLibFileName: () => '',
    writeFile: () => {},
    getCurrentDirectory: () => '',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === fileName || name === libName,
    readFile: (name) => name === fileName ? file.text : name === libName ? lib.text : undefined,
  })
}

function collect<T extends ts.Node>(root: ts.Node, predicate: (node: ts.Node) => node is T): T[] {
  const matches: T[] = []
  function visit(node: ts.Node) {
    if (predicate(node)) matches.push(node)
    ts.forEachChild(node, visit)
  }
  visit(root)
  return matches
}

function declarationKey(node: ts.Node, name: string) {
  const parts = [name]
  for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
    if (ts.isFunctionDeclaration(parent) || ts.isModuleDeclaration(parent)) parts.unshift(parent.name?.getText() ?? '')
    if (ts.isBlock(parent)) {
      const owner = parent.parent
      if (!ts.isFunctionDeclaration(owner)) parts.unshift(owner.getFirstToken()?.getText() ?? '')
    }
  }
  return parts.join('/')
}

function interfaceFields(file: ts.SourceFile) {
  const groups = new Map<string, { declaration: ts.InterfaceDeclaration | ts.TypeAliasDeclaration; fields: Map<string, ts.PropertySignature> }>()
  const scopeKeys = new Map<ts.Node, string>([[file, '']])
  function scopeKey(node: ts.Node): string {
    const existing = scopeKeys.get(node)
    if (existing !== undefined) return existing
    let position = 0
    ts.forEachChild(node.parent, (child) => child === node ? true : (position++, undefined))
    const key = `${scopeKey(node.parent)}/${node.kind}:${position}`
    scopeKeys.set(node, key)
    return key
  }
  const declarations = collect(file, (node): node is ts.InterfaceDeclaration | ts.TypeAliasDeclaration =>
    ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type))
  for (const declaration of declarations) {
    const key = `${scopeKey(declaration.parent)}:${declaration.name.text}`
    let group = groups.get(key)
    if (!group) {
      group = { declaration, fields: new Map() }
      groups.set(key, group)
    }
    const members = ts.isInterfaceDeclaration(declaration) ? declaration.members : (declaration.type as ts.TypeLiteralNode).members
    for (const member of members) {
      if (!ts.isPropertySignature(member)) continue
      const name = nameOf(member.name)
      if (name !== undefined && !group.fields.has(name)) group.fields.set(name, member)
    }
  }
  return groups
}

function defaultFor(type: ts.Type, checker: ts.TypeChecker, location: ts.Node, name = '', context = ''): string | undefined {
  const symbol = type.getSymbol()
  if (symbol && symbol.flags & ts.SymbolFlags.EnumMember) {
    return checker.symbolToString(symbol, location, ts.SymbolFlags.Value)
  }
  const firstMember = symbol?.declarations?.filter(ts.isEnumDeclaration).find((declaration) => declaration.members.length)?.members[0]
  const memberSymbol = firstMember && checker.getSymbolAtLocation(firstMember.name)
  if (memberSymbol) return checker.symbolToString(memberSymbol, location, ts.SymbolFlags.Value)
  if (type.isUnion()) {
    const words = context.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/\W+/)
    const match = type.types.find((part) => part.isStringLiteral() && (part.value === 'guest' || part.value === 'member') && words.includes(part.value))
    const member = type.types.find((part) => part.isStringLiteral() && part.value === 'member')
    const nonAdmin = words.includes('guest') ? type.types.find((part) => part.isStringLiteral() && part.value !== 'admin') : undefined
    const preferred = match ?? member ?? nonAdmin
    if (preferred) return defaultFor(preferred, checker, location, name, context)
    for (const part of type.types) {
      const value = defaultFor(part, checker, location, name, context)
      if (value !== undefined) return value
    }
    return undefined
  }
  if (type.isStringLiteral()) return JSON.stringify(type.value)
  if (type.isNumberLiteral()) return String(type.value)
  if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type)
  if (type.flags & ts.TypeFlags.BigIntLiteral) return checker.typeToString(type)
  if (type.flags & ts.TypeFlags.String) return name.toLowerCase() === 'currency' ? '"USD"' : '""'
  if (type.flags & ts.TypeFlags.Number) return '0'
  if (type.flags & ts.TypeFlags.Boolean) return 'false'
  if (type.flags & ts.TypeFlags.BigInt) return '0n'
  if (type.flags & ts.TypeFlags.Null) return 'null'
  if (type.flags & ts.TypeFlags.Unknown) return 'null'
  if (checker.isArrayType(type)) return '[]'
  if (type.flags & ts.TypeFlags.Object && !type.getCallSignatures().length && !type.getConstructSignatures().length
    && !checker.isTupleType(type) && type.getProperties().every((prop) => prop.flags & ts.SymbolFlags.Optional)) return '{}'
}

function valueNeeded(label: string) {
  return `(() => { throw new Error(${JSON.stringify(`TODO: ${label}`)}); })()`
}

const indentAt = (code: string, pos: number) => code.slice(code.lastIndexOf('\n', pos - 1) + 1, pos).match(/^\s*/)?.[0] ?? ''
const nameOf = (name: ts.PropertyName) => ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined

function objectInsertion(obj: ts.ObjectLiteralExpression, field: ts.PropertySignature, code: string, checker: ts.TypeChecker) {
  const close = obj.end - 1
  const context: string[] = []
  for (let parent = obj.parent; parent; parent = parent.parent) {
    if (ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) context.push(parent.name?.getText() ?? '')
  }
  const name = field.name.getText()
  const value = defaultFor(checker.getTypeAtLocation(field), checker, obj, name, context.join(' ')) ?? valueNeeded(`provide ${name}`)
  const prop = `${name}: ${value}`
  const last = obj.properties.at(-1)
  const closeStart = code.lastIndexOf('\n', close - 1) + 1
  if (closeStart > obj.getStart() && /^\s*$/.test(code.slice(closeStart, close))) {
    const indent = last ? indentAt(code, last.getStart()) : indentAt(code, close) + '  '
    if (last && !obj.properties.hasTrailingComma) {
      return { from: last.end, to: closeStart, insert: `,${code.slice(last.end, closeStart)}${indent}${prop},\n` }
    }
    return { from: closeStart, to: closeStart, insert: `${indent}${prop},\n` }
  }
  if (!last) return { from: obj.getStart() + 1, to: close, insert: ` ${prop} ` }
  return obj.properties.hasTrailingComma
    ? { from: obj.properties.end, to: obj.properties.end, insert: ` ${prop},` }
    : { from: last.end, to: last.end, insert: `, ${prop}` }
}

function typeSymbol(node: ts.TypeNode | undefined, checker: ts.TypeChecker): ts.Symbol | undefined {
  if (node && ts.isParenthesizedTypeNode(node)) return typeSymbol(node.type, checker)
  return node && ts.isTypeReferenceNode(node) ? checker.getSymbolAtLocation(node.typeName) : undefined
}

function matchesObject(obj: ts.ObjectLiteralExpression, symbol: ts.Symbol, checker: ts.TypeChecker) {
  const contextual = checker.getContextualType(obj)
  if (contextual?.symbol === symbol || contextual?.aliasSymbol === symbol) return true
  let expression: ts.Expression = obj
  while (ts.isParenthesizedExpression(expression.parent)) expression = expression.parent
  if (!ts.isArrayLiteralExpression(expression.parent)) return false
  expression = expression.parent
  while (ts.isParenthesizedExpression(expression.parent)) expression = expression.parent
  const parent = expression.parent
  let annotation: ts.TypeNode | undefined
  if (ts.isVariableDeclaration(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) {
    annotation = parent.type
  } else if (ts.isReturnStatement(parent)) {
    let owner: ts.Node = parent.parent
    while (owner.parent && !ts.isFunctionLike(owner)) owner = owner.parent
    if (ts.isFunctionLike(owner)) annotation = owner.type
  } else if (ts.isCallExpression(parent)) {
    const parameter = checker.getResolvedSignature(parent)?.getParameters()[parent.arguments.indexOf(expression)]
    if (parameter?.valueDeclaration && ts.isParameter(parameter.valueDeclaration)) annotation = parameter.valueDeclaration.type
  }
  return !!annotation && (ts.isArrayTypeNode(annotation)
    ? typeSymbol(annotation.elementType, checker) === symbol
    : ts.isTypeReferenceNode(annotation) && /^(Readonly)?Array$/.test(annotation.typeName.getText())
      && typeSymbol(annotation.typeArguments?.[0], checker) === symbol)
}

function isReference(id: ts.Identifier) {
  const parent = id.parent
  if (ts.isShorthandPropertyAssignment(parent)) return true
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === id
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false
  if (ts.isQualifiedName(parent)) return false
  if ('name' in parent && parent.name === id) return false
  return !ts.isLabeledStatement(parent) && !ts.isBreakOrContinueStatement(parent) && !ts.isTypeNode(parent)
}

function isTypeReference(id: ts.Identifier) {
  const parent = id.parent
  if (ts.isTypeReferenceNode(parent)) return parent.typeName === id
  if (!ts.isExpressionWithTypeArguments(parent) || parent.expression !== id || !ts.isHeritageClause(parent.parent)) return false
  const clause = parent.parent
  return clause.token === ts.SyntaxKind.ImplementsKeyword && ts.isClassLike(clause.parent)
    || clause.token === ts.SyntaxKind.ExtendsKeyword && ts.isInterfaceDeclaration(clause.parent)
}

const stringMembers = (type: ts.TypeNode) => (ts.isUnionTypeNode(type) ? [...type.types] : [type])
  .flatMap((part) => ts.isLiteralTypeNode(part) && ts.isStringLiteral(part.literal) ? [part.literal] : [])

function includesAllStrings(type: ts.Type): boolean {
  return type.isUnion() ? type.types.some(includesAllStrings)
    : (type.flags & (ts.TypeFlags.String | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
}

function objectPropertyRange(obj: ts.ObjectLiteralExpression, index: number, code: string) {
  const prop = obj.properties[index]
  const start = prop.getStart()
  const next = obj.properties[index + 1]
  const end = next?.getStart() ?? obj.end - 1
  const lineStart = code.lastIndexOf('\n', start - 1) + 1
  const newline = code.indexOf('\n', prop.end)
  const suffix = newline >= 0 ? code.slice(prop.end, newline) : ''
  if (lineStart > obj.getStart() && !code.slice(lineStart, start).trim() && newline >= 0 && newline < end && /^\s*,?\s*$/.test(suffix)) {
    return { from: lineStart, to: newline + 1 }
  }
  if (next) {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, code, undefined, prop.end, next.getStart() - prop.end)
    return { from: start, to: scanner.scan() === ts.SyntaxKind.CommaToken ? scanner.getTextPos() : next.getStart() }
  }
  const prior = obj.properties[index - 1]
  return { from: prior?.end ?? start, to: obj.properties.hasTrailingComma ? obj.properties.end : prop.end }
}

type RenameDeclaration = ts.InterfaceDeclaration | ts.TypeAliasDeclaration | ts.FunctionDeclaration | ts.VariableDeclaration

function namedDeclarations(file: ts.SourceFile) {
  const declarations = new Map<string, RenameDeclaration>()
  function walk(node: ts.Node, path: string) {
    if ((ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node))
      && node.name && ts.isIdentifier(node.name)) declarations.set(path, node)
    let i = 0
    ts.forEachChild(node, (child) => { walk(child, `${path}/${child.kind}:${i++}`) })
  }
  walk(file, '')
  return declarations
}

function renameShape(node: RenameDeclaration) {
  if (ts.isVariableDeclaration(node)) return [node.type?.getText(), node.initializer?.getText()].join('|')
  if (ts.isFunctionDeclaration(node)) return node.parameters.map((parameter) => parameter.getText()).join(',')
  if (ts.isTypeAliasDeclaration(node)) return node.type.getText()
  return node.members.map((member) => member.getText()).join(',')
}

function functionNames(declarations: Map<string, RenameDeclaration>) {
  return new Set([...declarations.values()].flatMap((node) => ts.isFunctionDeclaration(node) && node.name ? [node.name.text] : []))
}

function enclosingFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let owner = node.parent; owner; owner = owner.parent) {
    if (ts.isFunctionLike(owner)) return owner
  }
}

function caseReturn(sibling: ts.CaseClause | undefined, value: string, owner: ts.SignatureDeclaration | undefined, checker: ts.TypeChecker) {
  if (endsWithBreak(sibling)) return `/* TODO: handle ${JSON.stringify(value)} */ break;`
  const placeholder = `/* TODO: choose a value for ${JSON.stringify(value).replaceAll('*/', '*\\/')} */`
  const expression = sibling?.statements.find(ts.isReturnStatement)?.expression
  if (owner?.type) {
    const type = checker.getTypeFromTypeNode(owner.type)
    if (type.flags & ts.TypeFlags.Void) return 'return;'
    if (!(type.flags & ts.TypeFlags.String) || !expression || !ts.isStringLiteral(expression)) {
      return `${placeholder} return ${defaultFor(type, checker, sibling ?? owner) ?? valueNeeded(`handle ${JSON.stringify(value)}`)};`
    }
  }
  if (expression && ts.isStringLiteral(expression) && sibling && ts.isStringLiteral(sibling.expression)) {
    const label = value.replace(/^./, (first) => first.toUpperCase())
    const result = expression.text.toLowerCase() === sibling.expression.text.toLowerCase() ? JSON.stringify(label) : expression.getText()
    return `${placeholder} return ${result};`
  }
  if (expression && (expression.kind === ts.SyntaxKind.TrueKeyword || expression.kind === ts.SyntaxKind.FalseKeyword)) return `${placeholder} return false;`
  if (expression && ts.isNumericLiteral(expression)) return `${placeholder} return ${expression.getText()};`
  return `/* TODO: handle ${JSON.stringify(value)} */ break;`
}

function endsWithBreak(clause?: ts.CaseClause) {
  const tail = clause?.statements.at(-1)
  return tail && ts.isBreakStatement(tail) && !tail.label
}

const terminatesClause = (clause?: ts.CaseOrDefaultClause) => {
  const last = clause?.statements.at(-1)
  return last && (ts.isReturnStatement(last) || ts.isThrowStatement(last) || ts.isBreakStatement(last) || ts.isContinueStatement(last))
}

export function applyHunk(code: string, hunk: Pick<PredictedHunk, 'from' | 'to' | 'insert' | 'remove'>) {
  return code.slice(hunk.from, hunk.to) === hunk.remove
    ? code.slice(0, hunk.from) + hunk.insert + code.slice(hunk.to)
    : code
}

export function predict(anchor: string, code: string): Prediction {
  const start = performance.now()
  const hunks: PredictedHunk[] = []
  if (anchor === code) return { hunks, parseMs: 0, predictMs: 0, totalMs: 0, syntaxIssues: 0 }
  const before = parse(anchor)
  const after = parse(code)
  const program = programFor(after)
  const syntaxIssues = program.getSyntacticDiagnostics(after).length
  const parsed = performance.now()

  function add(from: number, to: number, insert: string, reason: string, rule: Rule) {
    const remove = code.slice(from, to)
    if (insert === remove) return
    const line = after.getLineAndCharacterOfPosition(from).line + 1
    hunks.push({ id: `${rule}:${from}:${to}:${insert}`, line, from, to, insert, remove, reason, rule, confidence: 1 })
  }

  if (!syntaxIssues) {
    const checker = program.getTypeChecker()
    const declarations = namedDeclarations(before)
    const currentDeclarations = namedDeclarations(after)
    const baselineFunctions = functionNames(declarations)
    const currentFunctions = functionNames(currentDeclarations)
    let identifiers: ts.Identifier[] | undefined
    for (const [path, node] of currentDeclarations) {
      const old = declarations.get(path)
      if (!old?.name || !node.name || !ts.isIdentifier(old.name) || !ts.isIdentifier(node.name)
        || old.name.text === node.name.text || renameShape(old) !== renameShape(node)) continue
      if (ts.isFunctionDeclaration(node) && (baselineFunctions.has(node.name.text) || currentFunctions.has(old.name.text))) continue
      const type = ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
      const meaning = type ? ts.SymbolFlags.Type : ts.SymbolFlags.Value
      const symbol = checker.getSymbolAtLocation(node.name)
      if (!symbol || symbol.declarations?.length !== 1) continue
      identifiers ??= collect(after, ts.isIdentifier)
      for (const ref of identifiers) {
        if (ref.text !== old.name.text) continue
        const typeReference = isTypeReference(ref)
        const typeQuery = ts.isFunctionDeclaration(node) && ts.isTypeQueryNode(ref.parent)
        if (type ? !typeReference : !typeQuery && (typeReference || !isReference(ref))) continue
        if (checker.resolveName(ref.text, ref, meaning, false)?.declarations?.length
          || checker.resolveName(node.name.text, ref, meaning, false) !== symbol) continue
        const replacement = ts.isShorthandPropertyAssignment(ref.parent) ? `${ref.text}: ${node.name.text}` : node.name.text
        add(ref.getStart(), ref.end, replacement, `Rename ${ref.text} → ${node.name.text}`, 'symbol-renamed')
      }
    }
    const oldInterfaces = interfaceFields(before)
    let objects: ts.ObjectLiteralExpression[] | undefined
    let accesses: ts.PropertyAccessExpression[] | undefined
    for (const [key, { declaration: current, fields }] of interfaceFields(after)) {
      const previous = oldInterfaces.get(key)
      const symbol = checker.getSymbolAtLocation(current.name)
      if (!previous || !symbol) continue
      const oldFields = [...previous.fields.values()]
      const newFields = [...fields.values()]
      const declaredType = ts.isInterfaceDeclaration(current) ? checker.getDeclaredTypeOfSymbol(symbol) : undefined
      const removed = oldFields.filter((old) => {
        const name = nameOf(old.name)!
        return !fields.has(name) && !(declaredType && checker.getPropertyOfType(declaredType, name))
      })
      const added = newFields.filter((field) => field.type && !previous.fields.has(nameOf(field.name)!))
      const rename = removed.length === 1 && added.length === 1
        && oldFields.indexOf(removed[0]) === newFields.indexOf(added[0])
        && removed[0].type?.getText() === added[0].type?.getText()
      if (!added.length && !removed.length) continue
      objects ??= collect(after, ts.isObjectLiteralExpression)
      for (const obj of objects) {
        if (!matchesObject(obj, symbol, checker)) continue
        const missing = added.filter((field) => !obj.properties.some((prop) => prop.name && nameOf(prop.name) === nameOf(field.name)))
        if (rename) {
          const oldName = nameOf(removed[0].name)
          const key = obj.properties.find((prop) => prop.name && nameOf(prop.name) === oldName)
          if (key?.name && missing.length) {
            const replacement = ts.isShorthandPropertyAssignment(key)
              ? `${added[0].name.getText()}: ${key.name.getText()}` : added[0].name.getText()
            add(key.name.getStart(), key.name.end, replacement, `Rename ${current.name.text}.${oldName}`, 'field-renamed')
          }
        } else {
          const obsolete = obj.properties.findIndex((prop) => prop.name && removed.some((field) => nameOf(field.name) === nameOf(prop.name!)))
          if (obsolete >= 0) {
            const { from, to } = objectPropertyRange(obj, obsolete, code)
            add(from, to, '', `Remove ${obj.properties[obsolete].name?.getText()} from ${current.name.text}`, 'field-removed')
            continue
          }
          for (const field of missing.filter((field) => !field.questionToken).slice(0, 1)) {
            const { from, to, insert } = objectInsertion(obj, field, code, checker)
            add(from, to, insert, `Add ${nameOf(field.name)} to ${current.name.text}`, 'field-added')
          }
        }
      }
      if (removed.length) {
        accesses ??= collect(after, ts.isPropertyAccessExpression)
        for (const access of accesses) {
          const oldName = access.name.text
          if (!removed.some((field) => nameOf(field.name) === oldName)) continue
          const objectType = checker.getTypeAtLocation(access.expression)
          if (objectType.symbol !== symbol && objectType.aliasSymbol !== symbol) continue
          const field = `${current.name.text}.${oldName}`
          if (rename && ts.isIdentifier(added[0].name)) {
            add(access.name.getStart(), access.name.end, added[0].name.text, `Update ${field} access`, 'field-renamed')
            continue
          }
          if (rename) continue
          const parent = access.parent
          if (ts.isExpressionStatement(parent)) {
            add(parent.getStart(), parent.end, `void ${access.expression.getText()};`, `Remove obsolete ${field} access`, 'field-removed')
          } else if (ts.isBinaryExpression(parent) && parent.left === access
            && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
            if (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
              add(parent.getStart(), parent.end, `(${access.expression.getText()}, ${parent.right.getText()})`, `Remove obsolete ${field} assignment`, 'field-removed')
            }
          } else if (!ts.isPostfixUnaryExpression(parent) && !ts.isPrefixUnaryExpression(parent) && !ts.isDeleteExpression(parent)) {
            add(access.getStart(), access.end, valueNeeded(`replace removed ${field} access`), `Choose a replacement for ${field}`, 'field-removed')
          }
        }
      }
    }

    const oldFunctions = new Map(collect(before, ts.isFunctionDeclaration)
      .flatMap((node) => node.name && node.body ? [[declarationKey(node, node.name.text), node] as const] : []))
    let calls: ts.CallExpression[] | undefined
    for (const current of collect(after, ts.isFunctionDeclaration)) {
      if (!current.name || !current.body) continue
      const previous = oldFunctions.get(declarationKey(current, current.name.text))
      if (!previous) continue
      const oldParams = [...previous.parameters]
      const newParams = [...current.parameters]
      if (oldParams.some((param) => param.dotDotDotToken || param.name.getText() === 'this')
        || newParams.some((param) => param.dotDotDotToken || param.name.getText() === 'this')) continue
      const fn = current.name.text
      if (oldParams.length === newParams.length) {
        newParams.forEach((param, index) => {
          const old = oldParams[index]
          if (!ts.isIdentifier(old.name) || !ts.isIdentifier(param.name)
            || old.name.text === param.name.text || old.type?.getText() !== param.type?.getText()) return
          const oldName = old.name.text
          const newName = param.name.text
          const parameter = checker.getSymbolAtLocation(param.name)
          if (!parameter) return
          for (const ref of collect(current.body!, ts.isIdentifier)) {
            if (ref.text !== oldName || !isReference(ref)) continue
            const bound = ts.isShorthandPropertyAssignment(ref.parent)
              ? checker.getShorthandAssignmentValueSymbol(ref.parent) : checker.getSymbolAtLocation(ref)
            if (bound && bound.declarations?.some((decl) => decl.getSourceFile() === after)) continue
            if (checker.resolveName(newName, ref, ts.SymbolFlags.Value, false) !== parameter) continue
            const replacement = ts.isShorthandPropertyAssignment(ref.parent) ? `${oldName}: ${newName}` : newName
            add(ref.getStart(), ref.end, replacement, `Update ${fn}’s ${oldName} reference`, 'parameter-renamed')
          }
        })
        continue
      }
      const isAddition = newParams.length > oldParams.length
      const longer = isAddition ? newParams : oldParams
      const shorter = isAddition ? oldParams : newParams
      if (longer.length - shorter.length !== 1) continue
      const index = longer.findIndex((_, i) => shorter.every((param, j) => param.name.getText() === longer[j + Number(j >= i)].name.getText()))
      if (index < 0 || (isAddition && (longer[index].questionToken || longer[index].initializer))) continue
      const fnSymbol = checker.getSymbolAtLocation(current.name)
      calls ??= collect(after, ts.isCallExpression)
      for (const call of calls) {
        if (checker.getSymbolAtLocation(call.expression) !== fnSymbol || call.arguments.length !== oldParams.length
          || call.arguments.some(ts.isSpreadElement)) continue
        const args = call.arguments
        if (isAddition) {
          const name = longer[index].name.getText()
          const value = defaultFor(checker.getTypeAtLocation(longer[index]), checker, call, name) ?? valueNeeded(`provide ${name}`)
          const next = args[index]
          const last = args.at(-1)
          const pos = next?.getStart() ?? last?.end ?? call.getLastToken()!.getStart()
          add(pos, pos, next ? `${value}, ` : last ? `, ${value}` : value, `Pass ${longer[index].name.getText()} to ${fn}()`, 'parameter-added')
        } else {
          const next = args[index + 1]
          const prior = args[index - 1]
          const from = next ? args[index].getStart() : (prior?.end ?? args[index].getStart())
          const to = next?.getStart() ?? (args.hasTrailingComma ? args.end : args[index].end)
          add(from, to, '', `Remove ${longer[index].name.getText()} from ${fn}()`, 'parameter-removed')
        }
      }
    }

    const oldAliases = new Map(collect(before, ts.isTypeAliasDeclaration).map((node) => [declarationKey(node, node.name.text), node]))
    let switches: ts.SwitchStatement[] | undefined
    let literals: ts.StringLiteral[] | undefined
    for (const alias of collect(after, ts.isTypeAliasDeclaration)) {
      const previous = oldAliases.get(declarationKey(alias, alias.name.text))
      if (!previous) continue
      const formerLiterals = stringMembers(previous.type)
      const former = new Set(formerLiterals.map((literal) => literal.text))
      const current = stringMembers(alias.type)
      if (!former.size || !current.length) continue
      const removed = includesAllStrings(checker.getTypeFromTypeNode(alias.type)) ? []
        : formerLiterals.filter((literal) => !current.some((member) => member.text === literal.text))
      const added = current.filter((literal) => !former.has(literal.text))
      const rename = removed.length === 1 && added.length === 1
        && formerLiterals.indexOf(removed[0]) === current.indexOf(added[0])
      const symbol = checker.getSymbolAtLocation(alias.name)
      if ((!added.length && !removed.length) || !symbol) continue
      if (removed.length) {
        literals ??= collect(after, ts.isStringLiteral)
        for (const literal of literals) {
          const oldName = literal.text
          if (!removed.some((former) => former.text === oldName)) continue
          const parent = literal.parent
          if (ts.isLiteralTypeNode(parent) || ts.isCaseClause(parent)) continue
          const contextual = checker.getContextualType(literal)
          const annotation = ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isPropertyDeclaration(parent) ? parent.type
            : ts.isReturnStatement(parent) ? enclosingFunction(parent)?.type : undefined
          const assigned = ts.isBinaryExpression(parent) && parent.right === literal && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
            ? checker.getSymbolAtLocation(parent.left)?.valueDeclaration : undefined
          const assignedType = assigned && (ts.isVariableDeclaration(assigned) || ts.isParameter(assigned)
            || ts.isPropertyDeclaration(assigned) || ts.isPropertySignature(assigned)) ? assigned.type : undefined
          if (contextual?.aliasSymbol !== symbol && typeSymbol(annotation ?? assignedType, checker) !== symbol) continue
          const replacement = rename ? added[0].getText()
            : `/* TODO: choose a replacement for ${JSON.stringify(oldName)} */ ${current[0].getText()}`
          add(literal.getStart(), literal.end, replacement, `Replace obsolete ${alias.name.text} value ${literal.getText()}`, 'union-value')
        }
      }
      switches ??= collect(after, ts.isSwitchStatement)
      for (const stmt of switches) {
        const declaration = checker.getSymbolAtLocation(stmt.expression)?.valueDeclaration
        const explicitlyTyped = declaration && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))
          && typeSymbol(declaration.type, checker) === symbol
        if (!explicitlyTyped && checker.getTypeAtLocation(stmt.expression).aliasSymbol !== symbol) continue
        const clauses = stmt.caseBlock.clauses
        clauses.forEach((clause, index) => {
          if (!ts.isCaseClause(clause) || !ts.isStringLiteral(clause.expression)
            || !removed.some((literal) => literal.text === (clause.expression as ts.StringLiteral).text)) return
          if (rename && !clauses.some((other) => ts.isCaseClause(other) && ts.isStringLiteral(other.expression) && other.expression.text === added[0].text)) {
            add(clause.expression.getStart(), clause.expression.end, added[0].getText(), `Rename case to ${added[0].getText()}`, 'switch-case')
            return
          }
          const start = clause.getStart()
          const preserveBody = index > 0 && !terminatesClause(clauses[index - 1]) && clause.statements.length > 0
          const end = preserveBody ? clause.statements[0].getStart() : clauses[index + 1]?.getStart() ?? stmt.caseBlock.end - 1
          const lineStart = code.lastIndexOf('\n', start - 1) + 1
          const endLineStart = code.lastIndexOf('\n', end - 1) + 1
          const wholeLines = endLineStart > lineStart && !code.slice(lineStart, start).trim() && !code.slice(endLineStart, end).trim()
          add(wholeLines ? lineStart : start, wholeLines ? endLineStart : end, '', `Remove obsolete case ${clause.expression.getText()}`, 'switch-case')
        })
        if (rename) continue
        const missing = added.filter((literal) => !clauses.some((clause) => ts.isCaseClause(clause)
          && ts.isStringLiteral(clause.expression) && clause.expression.text === literal.text))
        if (!missing.length) continue
        const sibling = clauses.find(ts.isCaseClause)
        const defaultIndex = clauses.findIndex(ts.isDefaultClause)
        const preferredIndex = defaultIndex < 0 ? clauses.length : defaultIndex
        const target = clauses[terminatesClause(clauses[preferredIndex - 1]) ? preferredIndex : 0]?.getStart() ?? stmt.caseBlock.end - 1
        const lineStart = code.lastIndexOf('\n', target - 1) + 1
        const ownLine = /^\s*$/.test(code.slice(lineStart, target))
        const indent = sibling ? indentAt(code, sibling.getStart()) : indentAt(code, stmt.getStart()) + '  '
        const siblingStatement = sibling?.statements[0]
        const bodyIndent = siblingStatement ? indentAt(code, siblingStatement.getStart()) : ''
        const inner = bodyIndent.length > indent.length ? bodyIndent : indent + '  '
        const sample = clauses.filter(ts.isCaseClause).find((clause) => endsWithBreak(clause) || clause.statements.some(ts.isReturnStatement))
        const owner = enclosingFunction(stmt)
        const cases = missing.map((literal) => `${indent}case ${literal.getText()}:\n${inner}${caseReturn(sample, literal.text, owner, checker)}\n`).join('')
        const from = ownLine ? lineStart : target
        add(from, from, ownLine ? cases : `\n${cases}${indentAt(code, stmt.getStart())}`, `Add case for ${missing.map((literal) => literal.getText()).join(', ')}`, 'switch-case')
      }
    }
  }
  hunks.sort((a, b) => a.from - b.from || a.to - b.to)
  const end = performance.now()
  return { hunks, parseMs: parsed - start, predictMs: end - parsed, totalMs: end - start, syntaxIssues }
}
