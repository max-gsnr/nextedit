import ts from 'typescript'

export type Rule = 'field-added' | 'field-renamed' | 'parameter-renamed' | 'parameter-added' | 'parameter-removed' | 'switch-case' | 'model'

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

function programFor(file: ts.SourceFile) {
  return ts.createProgram([fileName], options, {
    getSourceFile: (name) => name === fileName ? file : undefined,
    getDefaultLibFileName: () => '',
    writeFile: () => {},
    getCurrentDirectory: () => '',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === fileName,
    readFile: (name) => name === fileName ? file.text : undefined,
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
  const groups = new Map<string, { declaration: ts.InterfaceDeclaration; fields: Map<string, ts.PropertySignature> }>()
  for (const declaration of collect(file, ts.isInterfaceDeclaration)) {
    const key = declarationKey(declaration, declaration.name.text)
    let group = groups.get(key)
    if (!group) {
      group = { declaration, fields: new Map() }
      groups.set(key, group)
    }
    for (const member of declaration.members) {
      if (!ts.isPropertySignature(member)) continue
      const name = nameOf(member.name)
      if (name !== undefined && !group.fields.has(name)) group.fields.set(name, member)
    }
  }
  return groups
}

function defaultFor(type?: ts.TypeNode): string {
  if (!type) return 'undefined'
  if (ts.isUnionTypeNode(type)) return defaultFor(type.types[0])
  if (ts.isParenthesizedTypeNode(type)) return defaultFor(type.type)
  if (ts.isLiteralTypeNode(type)) return type.literal.getText()
  if (ts.isArrayTypeNode(type) || ts.isTupleTypeNode(type)) return '[]'
  if (ts.isTypeLiteralNode(type)) return '{}'
  if (ts.isTypeReferenceNode(type) && /^(Readonly)?Array$/.test(type.typeName.getText())) return '[]'
  switch (type.kind) {
    case ts.SyntaxKind.StringKeyword: return '""'
    case ts.SyntaxKind.NumberKeyword: return '0'
    case ts.SyntaxKind.BooleanKeyword: return 'false'
    case ts.SyntaxKind.BigIntKeyword: return '0n'
    default: return 'undefined'
  }
}

const indentAt = (code: string, pos: number) => code.slice(code.lastIndexOf('\n', pos - 1) + 1, pos).match(/^\s*/)?.[0] ?? ''
const nameOf = (name: ts.PropertyName) => ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : undefined

function objectInsertion(obj: ts.ObjectLiteralExpression, field: ts.PropertySignature, code: string) {
  const close = obj.end - 1
  const prop = `${field.name.getText()}: ${defaultFor(field.type)}`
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
  if (checker.getContextualType(obj)?.symbol === symbol) return true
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
  if (ts.isQualifiedName(parent)) return false
  if ('name' in parent && parent.name === id) return false
  return !ts.isLabeledStatement(parent) && !ts.isBreakOrContinueStatement(parent) && !ts.isTypeNode(parent)
}

const stringMembers = (type: ts.TypeNode) => (ts.isUnionTypeNode(type) ? [...type.types] : [type])
  .flatMap((part) => ts.isLiteralTypeNode(part) && ts.isStringLiteral(part.literal) ? [part.literal] : [])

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
    const oldInterfaces = interfaceFields(before)
    let objects: ts.ObjectLiteralExpression[] | undefined
    let accesses: ts.PropertyAccessExpression[] | undefined
    for (const [key, { declaration: current, fields }] of interfaceFields(after)) {
      const previous = oldInterfaces.get(key)
      const symbol = checker.getSymbolAtLocation(current.name)
      if (!previous || !symbol) continue
      const oldFields = [...previous.fields.values()]
      const newFields = [...fields.values()]
      const removed = oldFields.filter((old) => !fields.has(nameOf(old.name)!))
      const added = newFields.filter((field) => field.type && !previous.fields.has(nameOf(field.name)!))
      const rename = removed.length === 1 && added.length === 1
        && oldFields.indexOf(removed[0]) === newFields.indexOf(added[0])
        && removed[0].type?.getText() === added[0].type?.getText()
      if (!added.length) continue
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
          for (const field of missing.filter((field) => !field.questionToken).slice(0, 1)) {
            const { from, to, insert } = objectInsertion(obj, field, code)
            add(from, to, insert, `Add ${nameOf(field.name)} to ${current.name.text}`, 'field-added')
          }
        }
      }
      if (rename && ts.isIdentifier(added[0].name)) {
        const oldName = nameOf(removed[0].name)
        accesses ??= collect(after, ts.isPropertyAccessExpression)
        for (const access of accesses) {
          if (access.name.text !== oldName || checker.getTypeAtLocation(access.expression).symbol !== symbol) continue
          add(access.name.getStart(), access.name.end, added[0].name.text, `Update ${current.name.text}.${oldName} access`, 'field-renamed')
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
          const value = defaultFor(longer[index].type)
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
    for (const alias of collect(after, ts.isTypeAliasDeclaration)) {
      const previous = oldAliases.get(declarationKey(alias, alias.name.text))
      if (!previous) continue
      const former = new Set(stringMembers(previous.type).map((literal) => literal.text))
      const current = stringMembers(alias.type)
      if (!former.size || current.length <= former.size || current.length < 2) continue
      const added = current.filter((literal) => !former.has(literal.text))
      const symbol = checker.getSymbolAtLocation(alias.name)
      if (!added.length || !symbol) continue
      switches ??= collect(after, ts.isSwitchStatement)
      for (const stmt of switches) {
        const declaration = checker.getSymbolAtLocation(stmt.expression)?.valueDeclaration
        const explicitlyTyped = declaration && (ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))
          && typeSymbol(declaration.type, checker) === symbol
        if (!explicitlyTyped && checker.getTypeAtLocation(stmt.expression).aliasSymbol !== symbol) continue
        const clauses = stmt.caseBlock.clauses
        const missing = added.filter((literal) => !clauses.some((clause) => ts.isCaseClause(clause)
          && ts.isStringLiteral(clause.expression) && clause.expression.text === literal.text))
        if (!missing.length) continue
        const sibling = clauses.find(ts.isCaseClause)
        const defaultIndex = clauses.findIndex(ts.isDefaultClause)
        const preferredIndex = defaultIndex < 0 ? clauses.length : defaultIndex
        const preceding = clauses[preferredIndex - 1]?.statements.at(-1)
        const terminates = preceding && (ts.isReturnStatement(preceding) || ts.isThrowStatement(preceding)
          || ts.isBreakStatement(preceding) || ts.isContinueStatement(preceding))
        const target = clauses[terminates ? preferredIndex : 0]?.getStart() ?? stmt.caseBlock.end - 1
        const lineStart = code.lastIndexOf('\n', target - 1) + 1
        const ownLine = /^\s*$/.test(code.slice(lineStart, target))
        const indent = sibling ? indentAt(code, sibling.getStart()) : indentAt(code, stmt.getStart()) + '  '
        const siblingStatement = sibling?.statements[0]
        const bodyIndent = siblingStatement ? indentAt(code, siblingStatement.getStart()) : ''
        const inner = bodyIndent.length > indent.length ? bodyIndent : indent + '  '
        const cases = missing.map((literal) => `${indent}case ${literal.getText()}:\n${inner}throw new Error(${JSON.stringify(`Unhandled status: ${literal.text}`)});\n`).join('')
        const from = ownLine ? lineStart : target
        add(from, from, ownLine ? cases : `\n${cases}${indentAt(code, stmt.getStart())}`, `Handle ${missing.map((literal) => literal.getText()).join(', ')} in switch`, 'switch-case')
      }
    }
  }
  hunks.sort((a, b) => a.from - b.from || a.to - b.to)
  const end = performance.now()
  return { hunks, parseMs: parsed - start, predictMs: end - parsed, totalMs: end - start, syntaxIssues }
}
