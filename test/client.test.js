import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const root = new URL('../', import.meta.url)
const source = readFileSync(new URL('lib/client.js', root), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))

function loadClient() {
  let entry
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
  const sandbox = {
    window: { __ModuleLoader__: { load(definition) { entry = definition } } },
    document,
    console,
    Date,
    Math,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(entry, 'client bundle must register through window.__ModuleLoader__.load')
  return { entry, exports: entry.factory(() => { throw new Error('no runtime imports expected') }), styles, document }
}

test('manifest exposes the Web client bundle without changing the host entry', () => {
  assert.equal(manifest.name, 'dsh-voiceover')
  assert.equal(manifest.version, '0.4.0')
  assert.equal(manifest.exports['.'], './lib/index.js')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.main, 'lib/index.js')
  assert.equal(manifest.files.includes('lib'), true)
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
  assert.deepEqual(labels, ['dsh-voiceover: compact process narration'])
  assert.equal(disposers.length, 1)
  assert.equal(styles.size, 1)
  const style = styles.get('dsh-voiceover-process-style')
  assert.equal(style.tagName, 'STYLE')
  assert.equal(style.attributes['data-dsh-voiceover'], 'process-narration')
  assert.match(style.textContent, /dsh-voiceover 0\.4\.0/)
  disposers[0]()
  assert.equal(styles.size, 0)
})

test('CSS targets only inner wrappers of intermediate process-member responses via stable attributes', () => {
  const { exports, styles } = loadClient()
  exports.apply({})
  const css = styles.get('dsh-voiceover-process-style').textContent
  const prefix = '[data-chat-flow-kind="assistant-step"][data-turn-process-member="true"][data-chat-group-part="response"]'
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]+)\}/g)]
  assert.ok(rules.length >= 7, 'expected the complete compact-narration stylesheet')
  for (const [, selectorList, body] of rules) {
    for (const selector of selectorList.split(',').map(value => value.trim()).filter(Boolean)) {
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
