import {test,expect} from 'bun:test'
import { frameUpdate } from './render.js'
import { Dashboard } from './dashboard.js'
const key = (d: Dashboard,key:string)=>d.input({type:'key',key})
test('only changed rows are painted, with absolute positioning and synchronized output',()=>{
  expect(frameUpdate('abc\ndef','abc\ndef')).toBe('')
  const update = frameUpdate('abc\ndef','abc\nxyz')
  expect(update).toContain('\x1b[2;1Hxyz')
  expect(update).not.toContain('abc')
  expect(update).toStartWith('\x1b[?2026h')
  expect(update).toEndWith('\x1b[?2026l')
  expect(update).not.toContain('\n')
})
test('slash palette dispatches filters, exact search, path arguments and keyboard completion',()=>{
  const d = new Dashboard()
  key(d,'/'); d.value='/filters'; key(d,'enter'); expect(d.filtersOpen).toBe(true)
  key(d,'escape'); key(d,'/'); d.value='/search old friend'; expect(key(d,'enter')).toBe('transcript'); expect(d.query).toBe('old friend')
  key(d,'/'); d.value='/open /tmp/my  archive.zip'; expect(key(d,'enter')).toBe('open'); expect(d.submitted).toBe('/tmp/my  archive.zip')
  key(d,'/'); d.value='/inac'; key(d,'tab'); expect(d.value).toBe('/inactive '); key(d,'enter'); expect(d.filter).toBe('inactive')
  key(d,'/'); d.value='/export /tmp/exports.zip'; key(d,'enter'); expect(d.error).toBe(true)
  key(d,'/'); d.value='/not-a-command'; key(d,'enter'); expect(d.prompt).toBe('command'); key(d,'escape'); expect(d.prompt).toBeUndefined()
})
test('enum picker exposes every activity preset and applies choice without losing other filters',()=>{
  const d = new Dashboard(); d.advanced.minMessages='5'
  key(d,'f'); key(d,'enter'); expect(d.filterPicking).toBe(true)
  d.pickerCursor=4
  const frame=d.render(100,32,false)
  expect(frame).toContain('Inactive 2 years+')
  expect(frame).toContain('Active in 30 days')
  key(d,'enter'); expect(d.advanced.activity).toBe('inactive-2y'); expect(d.advanced.minMessages).toBe('5')
  key(d,'enter'); key(d,'escape'); expect(d.filtersOpen).toBe(true); expect(d.filterPicking).toBe(false)
})
