import { RE2JS } from 're2js'
import { AgentToolError } from './agent-tool-result'

const maxInstructions = 1024
const maxAlternatives = 32

function invalid(): never {
  throw new AgentToolError('invalid-arguments')
}

function compile(source: string, flags = 0): RE2JS {
  try {
    const pattern = RE2JS.compile(source, flags)
    if (pattern.programSize() <= maxInstructions) return pattern
  } catch {
    // Invalid syntax and unsupported RE2 constructs are tool argument errors.
  }
  return invalid()
}

export function contentPattern(query: string, caseSensitive: boolean, regex: boolean): (line: string) => boolean {
  if (regex) {
    const pattern = compile(query, caseSensitive ? 0 : RE2JS.CASE_INSENSITIVE)
    return (line) => pattern.test(line)
  }
  if (caseSensitive) return (line) => line.includes(query)
  const needle = query.toLowerCase()
  return (line) => line.toLowerCase().includes(needle)
}

function alternatives(pattern: string): string[] {
  let paths = ['']
  let start = 0
  for (const group of pattern.matchAll(/\{([^{}]+)\}/g)) {
    const options = group[1].split(',')
    if (options.length < 2 || options.includes('') || paths.length * options.length > maxAlternatives) invalid()
    const prefix = pattern.slice(start, group.index)
    paths = paths.flatMap((path) => options.map((option) => path + prefix + option))
    start = group.index + group[0].length
  }
  return paths.map((path) => path + pattern.slice(start))
}

function segmentPattern(segment: string): string {
  if (!segment || segment === '.' || segment === '..' || segment.includes('**')) invalid()
  let source = ''
  for (let index = 0; index < segment.length; index++) {
    const character = segment[index]
    if (character === '*') source += '[^/]*'
    else if (character === '?') source += '[^/]'
    else if (character === '[') {
      const end = segment.indexOf(']', index + 1)
      if (end === -1) invalid()
      const negative = segment[index + 1] === '!' || segment[index + 1] === '^'
      const body = segment.slice(index + (negative ? 2 : 1), end)
      if (!body || body.includes('[')) invalid()
      // Keep an initial literal '-' from forming a range with the separator.
      const choice = negative ? '[^/' + body.replace(/^-/, '\\-') + ']' : '[' + body + ']'
      // A range such as [.-0] includes '/', which must stay a path separator.
      if (!negative && body.includes('-') && compile(choice).testExact('/')) invalid()
      source += choice
      index = end
    } else if (character === ']') invalid()
    else source += RE2JS.quote(character)
  }
  return source
}

export function pathPattern(pattern: string): (path: string) => boolean {
  if (/[\\:\x00-\x1f\x7f]/.test(pattern)) invalid()
  const paths = alternatives(pattern).map((path) => {
    if (/[{}]/.test(path)) invalid()
    const segments = path.split('/')
    return segments.map((segment, index) => {
      const last = index === segments.length - 1
      if (segment === '**') return last ? '(?s:.*)' : '(?:[^/]+/)*'
      return segmentPattern(segment) + (last ? '' : '/')
    }).join('')
  })
  const matcher = compile(paths.join('|'))
  return (path) => matcher.testExact(path)
}
