import { expect, test } from 'bun:test'
import { Canvas, THEMES, textWidth } from './canvas.js'
import { Dashboard } from './dashboard.js'
import { demoArchive } from './demo.js'
import { DEFAULT_FILTERS, matchesAdvanced } from './filters.js'

test('exact search anywhere matches individual fields and whole messages', () => {
  const chat = demoArchive().conversations[0]!
  const matches = (query: string) => matchesAdvanced(chat, {...DEFAULT_FILTERS, matchMode:'exact'}, query, new Set())
  expect(matches(' maya CHEN ')).toBe(true)
  expect(matches('You')).toBe(true)
  expect(matches(chat.id)).toBe(true)
  expect(matches('Yes! I have a few ideas to share.')).toBe(true)
  expect(matches('Maya')).toBe(false)
  expect(matches('Maya Chen Community')).toBe(false)
})

test('command clicks between a query change and repaint cannot run stale rows', () => {
  for (const previous of ['/search', '/filters']) {
    const d = new Dashboard()
    const row = (name: string) => {
      const y = d.render(100, 32, false).split('\n').findIndex(line => line.includes(name))
      expect(y).toBeGreaterThanOrEqual(0)
      return y
    }
    const click = (y: number) => d.input({type:'mouse', action:'click', x:5, y})
    d.input({type:'key', key:'/'})
    const old = row(previous)
    d.input({type:'key', key:'q'})
    expect(click(old)).toBeUndefined()
    expect(d.prompt).toBe('command')
    expect(d.value).toBe('/q')
    expect(click(row('/quit'))).toBe('quit')
  }
})

test('decomposed accented letters keep their base width at the start of a row', () => {
  const accent = 'e\u0301'
  expect(textWidth(accent)).toBe(1)
  expect(textWidth('\u0301')).toBe(0)
  expect(textWidth('界\u0301')).toBe(2)
  const canvas = new Canvas(2, 1, THEMES.dark.base)
  canvas.text(0, 0, accent + '!', THEMES.dark.panel)
  expect(canvas.render(false)).toBe(accent + '!')
})
