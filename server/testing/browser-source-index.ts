import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5'
import ts from 'typescript'
import { browserPlanLimits, type BrowserSourceLocation, type BrowserTarget, type BrowserTargetKind } from '../../shared/testing-browser.js'

interface SourceTarget { target: BrowserTarget; location: BrowserSourceLocation }
type SourceFile = { path: string; content: string }
type Attributes = ReadonlyMap<string, string>
const text = (value: string) => value.trim().replace(/\s+/gu, ' ')
const role = (value: string | undefined): BrowserTargetKind | undefined =>
  value === 'button' || value === 'link' || value === 'menuitem' || value === 'heading' ? value : undefined
const textTags = /^(?:div|span|p|td|th|li|dt|dd|strong|small|h[1-6])$/
const staticPath = /^\/(?!\/)[\p{L}\d._~/-]*$/u
const basicControls = /^(?:input|select|textarea)$/
const libraryFields = /^(?:el|a|n|t)-form-item$/
const ignoredMarkup = /^(?:script|style|noscript)$/
const ignoredSource = /(?:^|\/)(?:__tests__|__mocks__|tests?|fixtures|mocks|stories)(?:\/|$)|\.(?:test|spec|stories?|d)\.[^.]+$/i

function targetKind(tag: string, attrs: Attributes) {
  return role(attrs.get('role')) ?? (/^(?:button|(?:el|a|n|t)-button)$/.test(tag) ? 'button'
    : (tag === 'a' && attrs.has('href') || tag === 'router-link' || tag === 'routerlink' || tag === 'link' && attrs.has('to')) ? 'link'
      : /^(?:(?:el|a|n|t)-menu-item|menuitem)$/.test(tag) ? 'menuitem' : /^h[1-6]$/.test(tag) ? 'heading' : undefined)
}

function literal(node?: ts.Node): string | undefined {
  return node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined
}

function jsxAttributes(props: ts.JsxAttributes): Map<string, string> {
  const attrs = new Map<string, string>()
  for (const prop of props.properties) {
    if (!ts.isJsxAttribute(prop) || !ts.isIdentifier(prop.name)) continue
    const key = prop.name.text.toLowerCase(), init = prop.initializer
    const value = literal(init && ts.isJsxExpression(init) ? init.expression : init)
    if (value !== undefined) attrs.set(key, value)
    else if (!init || ts.isJsxExpression(init) && init.expression?.kind === ts.SyntaxKind.TrueKeyword) attrs.set(key, '')
  }
  return attrs
}

function jsxText(children: readonly ts.JsxChild[], includeFieldLabel: boolean): string | undefined {
  const parts: string[] = []
  for (const child of children) {
    if (ts.isJsxText(child)) parts.push(child.text)
    else if (ts.isJsxExpression(child)) {
      if (!child.expression) continue
      const value = literal(child.expression)
      if (value === undefined) return
      parts.push(value)
    } else if (!includeFieldLabel || !isJsxField(child)) return
  }
  return text(parts.join(''))
}

function isJsxField(child: ts.JsxChild) {
  const element = ts.isJsxElement(child) ? child.openingElement : child
  return (ts.isJsxSelfClosingElement(element) || ts.isJsxOpeningElement(element)) && ts.isIdentifier(element.tagName) && basicControls.test(element.tagName.text)
}

const isElement = (node: Html.Node): node is Html.Element => 'tagName' in node
function htmlText(children: Html.ChildNode[], includeFieldLabel: boolean): string | undefined {
  const parts: string[] = []
  for (const child of children) {
    if ('value' in child) parts.push(child.value)
    else if (isElement(child) && !(includeFieldLabel && basicControls.test(child.tagName))) return
  }
  const value = text(parts.join(''))
  return value.includes('{{') ? undefined : value
}

export function indexBrowserSource(files: readonly SourceFile[]) {
  const names = new Map<string, SourceTarget[]>()
  const routes = new Map<string, BrowserSourceLocation>()
  const addTarget = (kind: BrowserTargetKind, raw: string | undefined, location: BrowserSourceLocation) => {
    const name = raw && text(raw)
    if (!name || name.length > browserPlanLimits.target || /[\p{Cc}]/u.test(name)) return
    const matches = names.get(name) ?? []
    // Keep only enough matches per kind to establish uniqueness.
    if (matches.filter(item => item.target.kind === kind).length < 2) {
      matches.push({ target: { kind, name }, location })
      names.set(name, matches)
    }
  }
  const addRoute = (path: string | undefined, location: BrowserSourceLocation) => {
    if (path && path.length <= browserPlanLimits.path && staticPath.test(path)) routes.set(path, location)
  }
  const addControl = (tag: string, attrs: Attributes, content: string | undefined, nestedField: boolean, location: BrowserSourceLocation) => {
    const kind = targetKind(tag, attrs)
    if (kind) addTarget(kind, attrs.get('aria-label') ?? content, location)
    else if (tag === 'label' && (attrs.has('for') || attrs.has('htmlfor') || nestedField)) addTarget('label', content, location)
    else if (libraryFields.test(tag)) addTarget('label', attrs.get('label'), location)
    else if (basicControls.test(tag) && !/^(?:password|file|hidden)$/i.test(attrs.get('type') ?? '')) addTarget('label', attrs.get('aria-label'), location)
    else if (textTags.test(tag)) addTarget('text', content, location)
  }
  const hidden = (attrs: Attributes) => attrs.has('hidden') || attrs.get('aria-hidden') === 'true'
    || attrs.get('v-show') === 'false' || attrs.get('v-if') === 'false'
  for (const { path, content } of files) {
    if (ignoredSource.test(path)) continue
    if (/\.(?:vue|html?)$/i.test(path)) {
      const source = parse(content, { sourceCodeLocationInfo: true })
      const nodes: { node: Html.Node; inTemplate: boolean }[] = [{ node: source, inTemplate: !/\.vue$/i.test(path) }]
      while (nodes.length) {
        const { node, inTemplate } = nodes.pop()!
        if (isElement(node)) {
          if (ignoredMarkup.test(node.tagName)) continue
          const attrs = new Map(node.attrs.filter(attr => !attr.value.includes('{{')).map(attr => [attr.name, attr.value]))
          if (hidden(attrs)) continue
          if (node.tagName === 'template' && 'content' in node) {
            if (/\.vue$/i.test(path)) nodes.push({ node: node.content, inTemplate: true })
            continue
          }
          if (inTemplate && node.sourceCodeLocation) addControl(node.tagName, attrs, htmlText(node.childNodes, node.tagName === 'label'),
            node.childNodes.some(child => isElement(child) && basicControls.test(child.tagName)), { file: path, line: node.sourceCodeLocation.startLine })
        }
        if ('childNodes' in node) for (const child of node.childNodes) nodes.push({ node: child, inTemplate })
      }
    } else if (/\.[cm]?[jt]sx?$/i.test(path)) {
      const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, false, /\.[cm]?jsx?$/i.test(path) ? ts.ScriptKind.JSX : undefined)
      const nodes: ts.Node[] = [source]
      const location = (node: ts.Node) => ({ file: path, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 })
      while (nodes.length) {
        const node = nodes.pop()!
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
          const element = ts.isJsxElement(node) ? node.openingElement : node
          const tag = element.tagName.getText(source).toLowerCase()
          const attrs = jsxAttributes(element.attributes)
          if (hidden(attrs)) continue
          const children = ts.isJsxElement(node) ? node.children : []
          if (tag === 'route') addRoute(attrs.get('path'), location(node))
          else addControl(tag, attrs, jsxText(children, tag === 'label'), children.some(isJsxField), location(node))
        } else if (ts.isObjectLiteralExpression(node)) {
          const entries = node.properties.filter(ts.isPropertyAssignment)
          const pathProperty = entries.find(entry => entry.name.getText(source).replace(/^['"]|['"]$/g, '') === 'path')
          if (pathProperty && entries.some(entry => /^(?:component|element|children|lazy|redirect)$/.test(entry.name.getText(source).replace(/^['"]|['"]$/g, '')))) {
            addRoute(literal(pathProperty.initializer), location(pathProperty))
          }
        }
        ts.forEachChild(node, child => { nodes.push(child) })
      }
    }
  }
  return { names, routes }
}
