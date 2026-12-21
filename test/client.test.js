import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const root = new URL('../', import.meta.url)
const source = readFileSync(new URL('lib/client.js', root), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))

function runClient(document) {
  let entry
  const sandbox = {
    window: { __ModuleLoader__: { load(definition) { entry = definition } } },
    document,
    console,
    Date,
    Math,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(entry, 'client bundle must register through window.__ModuleLoader__.load')
  return { entry, exports: entry.factory(() => { throw new Error('no runtime imports expected') }) }
}

function loadClient() {
  const styles = new Map()
  const head = {
    appendChild(el) { el.parentNode = head; styles.set(el.id, el) },
    removeChild(el) { styles.delete(el.id); el.parentNode = null },
  }
  function createElement(tagName) {
    return {
      tagName: String(tagName).toUpperCase(),
      id: '',
      textContent: '',
      dataset: {},
      attributes: {},
      parentNode: null,
      setAttribute(key, value) { this.attributes[key] = String(value) },
      remove() { if (this.parentNode) this.parentNode.removeChild(this) },
    }
  }
  const document = {
    head,
    createElement,
    getElementById(id) { return styles.get(id) ?? null },
  }
  return { ...runClient(document), styles, document }
}

function matchesFakeSelector(element, selector) {
  const text = selector.trim()
  const match = /^([a-zA-Z][\w-]*)?((?:\[[^\]=]+(?:="[^"]*")?\])+)$/.exec(text)
  if (!match) throw new Error('unsupported fake selector: ' + selector)
  const [, tag, attrs] = match
  if (tag && element.tagName !== tag.toUpperCase()) return false
  const attrPattern = /\[([^\]=]+)(?:="([^"]*)")?\]/g
  let part
  while ((part = attrPattern.exec(attrs)) !== null) {
    const [, name, value] = part
    if (!element.hasAttribute(name)) return false
    if (value !== undefined && element.getAttribute(name) !== value) return false
  }
  return true
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName).toUpperCase()
    this.ownerDocument = ownerDocument
    this.parentNode = null
    this.children = []
    this.attributes = new Map()
    this.dataset = {}
    this.id = ''
    this.textContent = ''
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.children.push(child)
    return child
  }
  removeChild(child) {
    const index = this.children.indexOf(child)
    if (index >= 0) this.children.splice(index, 1)
    child.parentNode = null
    return child
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this) }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
  hasAttribute(name) { return this.attributes.has(name) }
  removeAttribute(name) { this.attributes.delete(name) }
  get disabled() { return this.hasAttribute('disabled') }
  set disabled(value) { if (value) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }
  matches(selector) { return matchesFakeSelector(this, selector) }
  closest(selector) {
    let current = this
    while (current) {
      if (typeof current.matches === 'function' && current.matches(selector)) return current
      current = current.parentNode
    }
    return null
  }
  querySelectorAll(selector) {
    const result = []
    const visit = (element) => {
      for (const child of element.children) {
        if (child.matches(selector)) result.push(child)
        visit(child)
      }
    }
    visit(this)
    return result
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}

class FakeMutationObserver {
  constructor(callback) { this.callback = callback; this.connected = false; this.target = null }
  observe(target) {
    this.target = target
    this.connected = true
    target.ownerDocument._observers.add(this)
  }
  disconnect() {
    this.connected = false
    if (this.target) this.target.ownerDocument._observers.delete(this)
  }
}

class FakeDocument {
  constructor() {
    this._styles = new Map()
    this._listeners = new Map()
    this._observers = new Set()
    this.documentElement = new FakeElement('html', this)
    this.head = new FakeElement('head', this)
    this.body = new FakeElement('body', this)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.head.appendChild = (el) => {
      if (el.parentNode) el.parentNode.removeChild(el)
      el.parentNode = this.head
      this.head.children.push(el)
      if (el.id) this._styles.set(el.id, el)
      return el
    }
    this.head.removeChild = (el) => {
      const index = this.head.children.indexOf(el)
      if (index >= 0) this.head.children.splice(index, 1)
      el.parentNode = null
      if (el.id) this._styles.delete(el.id)
      return el
    }
    this.defaultView = {
      MutationObserver: FakeMutationObserver,
      queueMicrotask: (fn) => fn(),
    }
    this.createElement = (tag) => new FakeElement(tag, this)
  }
  getElementById(id) { return this._styles.get(id) ?? null }
  querySelectorAll(selector) { return this.documentElement.querySelectorAll(selector) }
  querySelector(selector) { return this.documentElement.querySelector(selector) }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, [])
    this._listeners.get(type).push(fn)
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type)
    if (!list) return
    const index = list.indexOf(fn)
    if (index >= 0) list.splice(index, 1)
  }
  dispatchClick(target) {
    const event = {
      target,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() {},
    }
    for (const fn of [...(this._listeners.get('click') ?? [])]) fn(event)
    return event
  }
  fireMutations() {
    for (const observer of [...this._observers]) {
      if (observer.connected) observer.callback([], observer)
    }
  }
}

function makeFlowDocument() {
  const doc = new FakeDocument()
  const make = (tag, attrs = {}) => {
    const el = new FakeElement(tag, doc)
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value)
    return el
  }
  const flow = make('div', { 'data-slot': 'conversation.chat.flow' })
  doc.body.appendChild(flow)

  // Turn 7: stopped with content. DSH renders a disabled, expanded header and
  // marks process rows with data-turn-process-member="true".
  const stoppedHeader = make('button', {
    'data-turn-process': '7',
    disabled: '',
    'aria-expanded': 'true',
    'data-open': 'true',
  })
  const stoppedHeaderLabel = make('span')
  stoppedHeader.appendChild(stoppedHeaderLabel)
  const stoppedHeaderRow = make('div', { 'data-chat-flow-kind': 'turn-process', 'data-chat-turn': '7' })
  stoppedHeaderRow.appendChild(stoppedHeader)
  flow.appendChild(stoppedHeaderRow)
  const stoppedNarration = make('div', {
    'data-chat-flow-kind': 'assistant-step',
    'data-turn-process-member': 'true',
    'data-chat-group-part': 'response',
    'data-chat-turn': '7',
  })
  stoppedNarration.appendChild(make('div', { 'data-slot': 'conversation.chat.node' }))
  flow.appendChild(stoppedNarration)
  const stoppedTool = make('div', {
    'data-chat-flow-kind': 'tool',
    'data-turn-process-member': 'true',
    'data-chat-turn': '7',
  })
  flow.appendChild(stoppedTool)
  const stoppedGroup = make('div', { 'data-step-process': '', 'data-chat-turn': '7' })
  const stoppedGroupContent = make('div', { 'data-step-process-content': '' })
  const stoppedNested = make('div', {
    'data-chat-flow-kind': 'tool',
    'data-turn-process-member': 'true',
    'data-chat-turn': '7',
  })
  stoppedGroupContent.appendChild(stoppedNested)
  stoppedGroup.appendChild(stoppedGroupContent)
  flow.appendChild(stoppedGroup)

  // Turn 8: ordinary completed turn, natively enabled and collapsed.
  const completedHeader = make('button', { 'data-turn-process': '8', 'aria-expanded': 'false' })
  flow.appendChild(completedHeader)
  const completedMember = make('div', {
    'data-chat-flow-kind': 'assistant-step',
    'data-turn-process-member': 'true',
    'data-chat-turn': '8',
  })
  completedMember.setAttribute('hidden', '')
  flow.appendChild(completedMember)

  // Turn 9: DSH's foldCompletedTurns policy is off, so no process member is
  // marked even though its header is disabled and expanded.
  const policyOffHeader = make('button', {
    'data-turn-process': '9',
    disabled: '',
    'aria-expanded': 'true',
    'data-open': 'true',
  })
  flow.appendChild(policyOffHeader)
  const policyOffGroup = make('div', { 'data-step-process': '', 'data-chat-turn': '9' })
  flow.appendChild(policyOffGroup)

  // Turn 10: live/open turn. DSH does not render a turn-process button yet.
  const liveMember = make('div', {
    'data-chat-flow-kind': 'assistant-step',
    'data-turn-process-member': 'true',
    'data-chat-turn': '10',
  })
  flow.appendChild(liveMember)

  return {
    doc, stoppedHeader, stoppedHeaderLabel, stoppedNarration, stoppedTool, stoppedGroup, stoppedNested,
    completedHeader, completedMember, policyOffHeader, policyOffGroup, liveMember,
  }
}

test('manifest exposes the Web client bundle without changing the host entry', () => {
  assert.equal(manifest.name, 'dsh-voiceover')
  assert.equal(manifest.version, '0.4.2')
  assert.equal(manifest.exports['.'], './lib/index.js')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.main, 'lib/index.js')
  assert.equal(manifest.files.includes('lib'), true)
  assert.equal(manifest.license, 'SEE LICENSE IN LICENSE')
  assert.equal(manifest.files.includes('LICENSE'), true)
  assert.equal(manifest.files.includes('LICENSE-UPSTREAM-MIT'), true)
  assert.deepEqual(manifest.dsh.client, { platform: 'web', immediately: true })
  assert.deepEqual(manifest.dsh.bundle, { patch: './cordis.patch.yml' })
})

test('client registers as a side-effect-only Cordis plugin', () => {
  const { entry, exports } = loadClient()
  assert.equal(entry.id, 'dsh-voiceover')
  assert.equal(exports.name, 'dsh-voiceover')
  assert.equal(Array.isArray(exports.inject), true)
  assert.equal(exports.inject.length, 0)
  assert.equal(typeof exports.apply, 'function')
})

test('apply mounts one owned style tag through ctx.effect', () => {
  const { exports, styles } = loadClient()
  const disposers = []
  const labels = []
  const ctx = { effect(callback, label) { labels.push(label); disposers.push(callback()); return () => disposers.at(-1)() } }
  exports.apply(ctx)
  assert.deepEqual(labels, ['dsh-voiceover: compact process narration and stopped-turn folding'])
  assert.equal(disposers.length, 1)
  assert.equal(styles.size, 1)
  const style = styles.get('dsh-voiceover-process-style')
  assert.equal(style.tagName, 'STYLE')
  assert.equal(style.attributes['data-dsh-voiceover'], 'process-narration')
  assert.match(style.textContent, /dsh-voiceover 0\.4\.2/)
  disposers[0]()
  assert.equal(styles.size, 0)
})

test('CSS targets only inner wrappers of intermediate process-member responses via stable attributes', () => {
  const { exports, styles } = loadClient()
  exports.apply({})
  const css = styles.get('dsh-voiceover-process-style').textContent
  const prefix = '[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"]'
  const foldPrefix = 'button[data-dsh-voiceover-fold="stopped"]'
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]+)\}/g)]
  assert.ok(rules.length >= 7, 'expected the complete compact-narration stylesheet')
  for (const [, selectorList, body] of rules) {
    for (const selector of selectorList.split(',').map(value => value.trim()).filter(Boolean)) {
      if (selector.startsWith(foldPrefix)) {
        assert.ok(
          selector === `${foldPrefix}::after` || selector === `${foldPrefix}[aria-expanded="false"]::after`,
          `stopped-turn chevron rule must stay on our own marker: ${selector}`,
        )
        continue
      }
      assert.ok(selector.startsWith(prefix), `selector must start with DSH's stable process-member contract: ${selector}`)
      const inner = selector.slice(prefix.length).trim()
      assert.match(inner, /^> \[data-slot="conversation\.chat\.node"\]/, 'only style descendants of the native flow row')
      assert.doesNotMatch(selector.replace(/\[[^\]]*\]/g, ''), /\.[A-Za-z_]/, 'never depend on CSS-module class names (DSH hashes them)')
    }
    assert.doesNotMatch(body, /content-visibility|display\s*:\s*none|visibility\s*:\s*hidden/)
  }
  assert.doesNotMatch(css, /\.flowItem|\.xMeOpW_|\.GRA1Wq_/)
  assert.match(css, /> \[data-slot="conversation\.chat\.node"\] > div::before/)
  assert.match(css, /content: "旁白"/)
  assert.match(css, /font-size: 11px/)
  assert.match(css, /var\(--dsw-alias-brand-primary/)
  assert.match(css, /--dsh-content-font-size-secondary, 13px/)
  assert.match(css, /> div > div > div p,/)
  assert.match(css, /border-left: 2px solid/)
  assert.match(css, /> div::before[\s\S]*?flex: 0 0 auto !important/)
  assert.match(css, /button\[data-dsh-voiceover-fold="stopped"\]::after/)
  assert.match(css, /content: "▾"/)
  assert.match(css, /content: "▸"/)
})

test('stylesheet never lays out the native outer row that DSH collapses', () => {
  const { exports, styles } = loadClient()
  exports.apply({})
  const css = styles.get('dsh-voiceover-process-style').textContent.replace(/\/\*[\s\S]*?\*\//g, '')
  const prefix = '[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"]'
  for (const [, selectorList] of css.matchAll(/([^{}]+)\{[^{}]+\}/g)) {
    for (const selector of selectorList.split(',').map(value => value.trim()).filter(Boolean)) {
      assert.notEqual(selector, prefix, 'styling the native row would defeat content-visibility folding or paint a label after collapse')
    }
  }
})

test('a hot-reloaded generation cannot remove the style owned by the newer one', () => {
  const { exports, styles } = loadClient()
  const first = []
  const second = []
  exports.apply({ effect(callback) { first.push(callback()) } })
  const original = styles.get('dsh-voiceover-process-style')
  const owner1 = original.dataset.narratorOwner
  exports.apply({ effect(callback) { second.push(callback()) } })
  assert.equal(styles.size, 1)
  assert.equal(styles.get('dsh-voiceover-process-style'), original)
  assert.notEqual(original.dataset.narratorOwner, owner1)
  first[0]()
  assert.equal(styles.size, 1, 'stale disposer must leave the new style in place')
  second[0]()
  assert.equal(styles.size, 0)
})

test('apply is idempotent without ctx and disposal can run more than once', () => {
  const { exports, styles } = loadClient()
  assert.doesNotThrow(() => exports.apply())
  assert.doesNotThrow(() => exports.apply())
  assert.equal(styles.size, 1)
  const disposers = []
  exports.apply({ effect(callback) { disposers.push(callback()) } })
  assert.equal(styles.size, 1)
  assert.doesNotThrow(() => { disposers[0](); disposers[0]() })
  assert.equal(styles.size, 0)
})

test('a broken style host degrades quietly instead of breaking plugin loading', () => {
  const { exports } = loadClient()
  assert.doesNotThrow(() => exports.apply({ effect(callback) { callback() } }))
})

test('stopped turns fold their process rows by default without touching completed, live, or policy-off turns', () => {
  const dom = makeFlowDocument()
  const { exports } = runClient(dom.doc)
  exports.apply({ effect(callback) { callback() } })

  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-fold'), 'stopped')
  assert.equal(dom.stoppedHeader.hasAttribute('disabled'), false)
  assert.equal(dom.stoppedHeader.getAttribute('aria-expanded'), 'false')
  assert.equal(dom.stoppedHeader.getAttribute('data-open'), null)
  for (const row of [dom.stoppedNarration, dom.stoppedTool, dom.stoppedGroup]) {
    assert.equal(row.getAttribute('data-dsh-voiceover-folded'), 'true')
    assert.equal(row.hasAttribute('hidden'), true)
  }
  assert.equal(dom.stoppedNested.hasAttribute('hidden'), false, 'nested group members stay visible once the group is shown')
  assert.equal(dom.stoppedNested.hasAttribute('data-dsh-voiceover-folded'), false)

  assert.equal(dom.completedHeader.hasAttribute('disabled'), false)
  assert.equal(dom.completedHeader.getAttribute('aria-expanded'), 'false')
  assert.equal(dom.completedHeader.getAttribute('data-dsh-voiceover-fold'), null)
  assert.equal(dom.completedMember.getAttribute('data-dsh-voiceover-folded'), null)
  assert.equal(dom.completedMember.hasAttribute('hidden'), true)

  assert.equal(dom.policyOffHeader.getAttribute('data-dsh-voiceover-fold'), null)
  assert.equal(dom.policyOffHeader.hasAttribute('disabled'), true)
  assert.equal(dom.policyOffHeader.getAttribute('aria-expanded'), 'true')
  assert.equal(dom.policyOffGroup.hasAttribute('hidden'), false)

  assert.equal(dom.liveMember.hasAttribute('hidden'), false)
  assert.equal(dom.liveMember.getAttribute('data-dsh-voiceover-folded'), null)
})

test('clicking a stopped header expands and collapses its process rows', () => {
  const dom = makeFlowDocument()
  const { exports } = runClient(dom.doc)
  exports.apply({ effect(callback) { callback() } })

  const event = dom.doc.dispatchClick(dom.stoppedHeaderLabel)
  assert.equal(event.defaultPrevented, false)
  assert.equal(dom.stoppedHeader.getAttribute('aria-expanded'), 'true')
  assert.equal(dom.stoppedHeader.getAttribute('data-open'), 'true')
  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-expanded'), 'true')
  for (const row of [dom.stoppedNarration, dom.stoppedTool, dom.stoppedGroup]) {
    assert.equal(row.hasAttribute('hidden'), false)
    assert.equal(row.getAttribute('data-dsh-voiceover-folded'), null)
  }
  assert.equal(dom.stoppedNested.hasAttribute('hidden'), false)

  dom.doc.dispatchClick(dom.stoppedHeader)
  assert.equal(dom.stoppedHeader.getAttribute('aria-expanded'), 'false')
  assert.equal(dom.stoppedHeader.getAttribute('data-open'), null)
  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-expanded'), null)
  for (const row of [dom.stoppedNarration, dom.stoppedTool, dom.stoppedGroup]) {
    assert.equal(row.hasAttribute('hidden'), true)
    assert.equal(row.getAttribute('data-dsh-voiceover-folded'), 'true')
  }
})

test('React re-renders restore native attributes without losing the stopped-turn expand choice', () => {
  const dom = makeFlowDocument()
  const { exports } = runClient(dom.doc)
  exports.apply({ effect(callback) { callback() } })

  // While collapsed, a native re-render that clears our hidden attribute must
  // not expose the process rows again.
  dom.stoppedNarration.removeAttribute('hidden')
  dom.doc.fireMutations()
  assert.equal(dom.stoppedNarration.hasAttribute('hidden'), true)

  dom.doc.dispatchClick(dom.stoppedHeader)
  assert.equal(dom.stoppedHeader.getAttribute('aria-expanded'), 'true')

  // React writes DSH's forced-open attributes again. Our controller keeps
  // the user's expanded choice and makes the header toggleable once more.
  dom.stoppedHeader.setAttribute('disabled', '')
  dom.stoppedHeader.setAttribute('aria-expanded', 'true')
  dom.stoppedHeader.setAttribute('data-open', 'true')
  dom.doc.fireMutations()
  assert.equal(dom.stoppedHeader.hasAttribute('disabled'), false)
  assert.equal(dom.stoppedHeader.getAttribute('aria-expanded'), 'true')
  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-expanded'), 'true')
  for (const row of [dom.stoppedNarration, dom.stoppedTool, dom.stoppedGroup]) {
    assert.equal(row.hasAttribute('hidden'), false)
  }

  dom.doc.dispatchClick(dom.stoppedHeader)
  dom.stoppedTool.removeAttribute('hidden')
  dom.doc.fireMutations()
  assert.equal(dom.stoppedTool.hasAttribute('hidden'), true)
})

test('hot reload hands stopped-fold ownership to the newer generation and dispose restores native DOM', () => {
  const dom = makeFlowDocument()
  const { exports } = runClient(dom.doc)
  const first = []
  exports.apply({ effect(callback) { first.push(callback()) } })
  dom.doc.dispatchClick(dom.stoppedHeader)
  assert.equal(dom.stoppedHeader.getAttribute('aria-expanded'), 'true')

  const second = []
  exports.apply({ effect(callback) { second.push(callback()) } })
  assert.equal(dom.doc._styles.size, 1)
  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-expanded'), 'true')

  first[0]()
  assert.equal(dom.doc._styles.size, 1, 'stale disposer must leave the newer style in place')
  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-fold'), 'stopped')
  assert.equal(dom.stoppedHeader.hasAttribute('disabled'), false)
  assert.equal(dom.stoppedNarration.hasAttribute('hidden'), false)

  second[0]()
  assert.equal(dom.doc._styles.size, 0)
  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-fold'), null)
  assert.equal(dom.stoppedHeader.getAttribute('data-dsh-voiceover-expanded'), null)
  assert.equal(dom.stoppedHeader.hasAttribute('disabled'), true)
  assert.equal(dom.stoppedHeader.getAttribute('aria-expanded'), 'true')
  assert.equal(dom.stoppedHeader.getAttribute('data-open'), 'true')
  for (const row of [dom.stoppedNarration, dom.stoppedTool, dom.stoppedGroup]) {
    assert.equal(row.hasAttribute('hidden'), false)
    assert.equal(row.getAttribute('data-dsh-voiceover-folded'), null)
  }
  assert.doesNotThrow(() => second[0]())
})
