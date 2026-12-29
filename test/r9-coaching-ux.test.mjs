import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

test('coaching pages construct nodes for imported values, including names and labels', () => {
  for (const name of ['panel', 'view']) {
    const source = readFileSync(new URL('../src/coaching/' + name + '.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /\b(?:innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|document\.write)\b/)
  }
})
