/// <reference types="bun" />
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'bun:test'

const run = promisify(execFile)
const require = createRequire(import.meta.url)
const nextRequire = createRequire(require.resolve('next/package.json'))

for (const [name, resolver] of [['root', require], ['Next.js', nextRequire]] as const) {
  test(name + ' PostCSS bounds a long value ending in the word important', async () => {
    // The affected parser repeatedly trimmed the growing value while looking
    // for a missing bang. An external deadline can stop this synchronous scan.
    const script = String.raw`
      const assert = require('node:assert/strict')
      const postcss = require(process.argv[1])
      const value = 'x '.repeat(300000) + 'important'
      const css = 'a{color:' + value + '}'
      const parsed = postcss.parse(css, { from: undefined })
      assert.equal(parsed.first.first.value, value)
      assert.ok(!parsed.first.first.important)
      assert.equal(parsed.toString(), css)

      for (const suffix of ['!important', '! IMPORTANT', '! /* preserve */ important']) {
        const ordinary = 'a{color:red ' + suffix + '}'
        const result = postcss.parse(ordinary, { from: undefined })
        assert.equal(result.first.first.value, 'red')
        assert.equal(result.first.first.important, true)
        assert.equal(result.toString(), ordinary)
      }
      process.stdout.write('passed')
    `
    const { stdout } = await run('node', [
      '--max-old-space-size=256', '--eval', script, resolver.resolve('postcss'),
    ], {
      encoding: 'utf8',
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
    })
    assert.equal(stdout, 'passed')
  }, 10000)

  test(name + ' PostCSS limits automatic source maps to the real CSS directory', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'portfolio-postcss-map-'))
    try {
      const cssDirectory = join(fixture, 'css')
      const outsideDirectory = join(fixture, 'outside')
      mkdirSync(cssDirectory)
      mkdirSync(outsideDirectory)
      const map = JSON.stringify({
        version: 3,
        file: 'fixture.css',
        sources: ['source.css'],
        sourcesContent: ['/* harmless test fixture */'],
        names: [],
        mappings: '',
      })
      writeFileSync(join(cssDirectory, 'local.map'), map)
      writeFileSync(join(outsideDirectory, 'outside.map'), map)
      symlinkSync(join(outsideDirectory, 'outside.map'), join(cssDirectory, 'escape.map'))
      symlinkSync(join(cssDirectory, 'local.map'), join(cssDirectory, 'allowed.map'))

      // Resolve as the actual consumer does. Testing only the root package
      // would miss Next.js retaining a separate, older PostCSS dependency.
      const postcss = resolver('postcss') as typeof import('postcss')
      const parse = (filename: string) => postcss.parse(
        'a { color: red }\n/*# sourceMappingURL=' + filename + ' */',
        { from: join(cssDirectory, 'fixture.css') },
      )

      const normal = parse('local.map')
      assert.equal(normal.source?.input.map?.text, map)
      assert.equal(normal.first?.type, 'rule')
      assert.equal(parse('allowed.map').source?.input.map?.text, map)
      assert.equal(parse('escape.map').source?.input.map, undefined)
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })
}
