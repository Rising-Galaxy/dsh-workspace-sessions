/**
 * Evaluate the shipped `CHECK_SRC` expression exactly as the browser module does,
 * then verify the SVG it decodes to. Nothing is copied by hand, so the check
 * cannot drift from the module. Run with: node scripts/check-icon.mjs
 */
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

const start = source.indexOf('const CHECK_SRC')
if (start < 0) throw new Error('CHECK_SRC was not found in client.js')
// Slice to the end of that one declaration, which is the closing backtick.
const end = source.indexOf('`\n', source.indexOf(')}', start)) + 2
if (end < 2) throw new Error('the end of the CHECK_SRC declaration could not be found')

// The expression ends at the template literal's terminator, which is preceded by
// a trailing comma and newline inside the interpolation.
const statement = source.slice(start, end).trim()
const expression = /encodeURIComponent\(([\s\S]*?),?\s*\)\}\s*`\s*$/.exec(statement)
if (expression === null) throw new Error(`the CHECK_SRC expression could not be read:\n${statement}`)

// eslint-disable-next-line no-new-func -- evaluating the shipped expression is the point
const svg = new Function(`return (${expression[1]})`)()
if (typeof svg !== 'string') throw new Error('the payload did not evaluate to a string')

const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
const decoded = decodeURIComponent(uri.slice(uri.indexOf(',') + 1))

if (!decoded.startsWith('<svg')) throw new Error(`decoded payload is not an svg: ${decoded.slice(0, 60)}`)
if (!decoded.endsWith('</svg>')) throw new Error('the svg is not closed')
if (!decoded.includes('viewBox="0 0 16 16"')) throw new Error('the svg lost its viewBox')
if (!decoded.includes('width="16"') || !decoded.includes('height="16"')) {
  throw new Error('the svg must declare 16x16 so it fits the icon column')
}
if (!decoded.includes('#22c55e')) throw new Error('the svg lost its green')
if (!decoded.includes('stroke="#ffffff"')) throw new Error('the svg lost its white tick')
for (const attribute of ['stroke-linecap="round"', 'stroke-linejoin="round"', 'fill="none"']) {
  if (!decoded.includes(attribute)) throw new Error(`the svg lost ${attribute}`)
}
// A data URI must stay short enough to ride inside every menu resolution.
if (uri.length > 700) throw new Error(`the data uri is unexpectedly long: ${uri.length}`)

console.log(`check-icon: valid (${uri.length} byte data uri)`)
console.log(decoded)
