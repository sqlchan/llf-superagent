#!/usr/bin/env node
/**
 * Validate the format-1 plugin market drafts in this directory with the same
 * validator DSH 0.3.0-rc.4 ships: @deepseek-ai/dsh-plugin-market-index.
 *
 * Run inside a DSH 0.3 shell (Windows PowerShell example):
 *
 *   $env:ELECTRON_RUN_AS_NODE = '1'
 *   & $env:DSH_NODE_EXECUTABLE .\market\validate-index.mjs
 *
 * That uses the validator installed inside the running Desktop app. With plain
 * Node, either install @deepseek-ai/dsh-plugin-market-index@0.3.0-rc.4 as a
 * dev dependency or point DSH_INSTALL_DIR at an unpacked DSH 0.3 install.
 *
 * Exits non-zero on a schema error, on a package.json mismatch, or (unless
 * --allow-placeholders is passed) on an unreplaced OWNER / all-zero commit.
 *
 * Options:
 *   --allow-placeholders   let the draft placeholders through (schema still checked)
 *   --index-url <url>      URL the index will be served from; defaults to the
 *                          raw.githubusercontent.com URL derived from repository.url
 *   <files...>             files to validate; default index.json and index.npm.json
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const argv = process.argv.slice(2)

let allowPlaceholders = false
let indexUrlOverride
const files = []
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i]
  if (arg === '--allow-placeholders') allowPlaceholders = true
  else if (arg === '--index-url') indexUrlOverride = argv[++i]
  else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`)
  else files.push(arg)
}

const targets = files.length > 0 ? files : [join(here, 'index.json'), join(here, 'index.npm.json')]

async function loadValidator() {
  try {
    return await import('@deepseek-ai/dsh-plugin-market-index')
  } catch {
    // Not a workspace dependency: resolve the copy inside the DSH installation.
  }
  const anchors = [process.env.DSH_INSTALL_DIR].filter(Boolean)
  if (anchors.length === 0) {
    throw new Error(
      'Cannot resolve @deepseek-ai/dsh-plugin-market-index. Run this from a DSH shell '
      + '(DSH_INSTALL_DIR is set and ELECTRON_RUN_AS_NODE=1) or install '
      + '@deepseek-ai/dsh-plugin-market-index@0.3.0-rc.4 as a dev dependency.',
    )
  }
  const require = createRequire(import.meta.url)
  for (const anchor of anchors) {
    try {
      const entry = require.resolve('@deepseek-ai/dsh-plugin-market-index', { paths: [anchor] })
      return await import(pathToFileURL(entry).href)
    } catch {
      // Try the next anchor.
    }
  }
  throw new Error(`@deepseek-ai/dsh-plugin-market-index is not reachable from DSH_INSTALL_DIR=${anchors[0]}`)
}

function placeholderProblems(value, at = '$', found = []) {
  if (typeof value === 'string') {
    if (/\bOWNER\b/u.test(value)) found.push(`${at}: contains placeholder OWNER`)
    if (/^0{40}$/u.test(value)) found.push(`${at}: contains the all-zero commit placeholder`)
    if (/REPLACE[_-]?ME|TODO/iu.test(value)) found.push(`${at}: contains a TODO placeholder`)
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => placeholderProblems(item, `${at}[${String(i)}]`, found))
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) placeholderProblems(item, `${at}.${key}`, found)
  }
  return found
}

function rawIndexUrlFor(doc) {
  const repo = doc?.plugins?.[0]?.repository?.url
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/u.exec(repo ?? '')
  if (!match) return undefined
  return `https://raw.githubusercontent.com/${match[1]}/${match[2]}/main/market/index.json`
}

const validator = await loadValidator()
const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
let failed = false

for (const target of targets) {
  let doc
  try {
    doc = JSON.parse(readFileSync(target, 'utf8'))
  } catch (error) {
    console.error(`FAIL ${target}: ${error.message}`)
    failed = true
    continue
  }

  const indexUrl = indexUrlOverride ?? rawIndexUrlFor(doc) ?? 'https://raw.githubusercontent.com/OWNER/dsh-superagent/main/market/index.json'
  try {
    const parsed = validator.parseMarketIndex(doc, indexUrl)
    console.log(`OK   ${target}`)
    console.log(`     format=${parsed.format} plugins=${parsed.plugins.length} indexUrl=${indexUrl}`)
    for (const plugin of parsed.plugins) {
      if (plugin.name !== pkg.name) {
        console.error(`FAIL ${target}: plugin name ${plugin.name} does not match package.json name ${pkg.name}`)
        failed = true
      }
      for (const version of plugin.versions) {
        const install = validator.marketInstallTarget(plugin.name, version)
        console.log(`     install[${version.version}] = ${install.spec}${install.registry ? ` (registry ${install.registry})` : ''}`)
        if (version.engines.dsh !== pkg.engines?.dsh) {
          console.error(`FAIL ${target}: engines.dsh ${JSON.stringify(version.engines.dsh)} does not match package.json engines.dsh ${JSON.stringify(pkg.engines?.dsh)}`)
          failed = true
        }
        if (version.version !== pkg.version) {
          console.error(`FAIL ${target}: version ${version.version} does not match package.json version ${pkg.version}`)
          failed = true
        }
        if (version.source.type === 'git') {
          const repo = plugin.repository?.url?.replace(/\.git$/u, '')
          const source = version.source.url.replace(/\.git$/u, '')
          if (repo !== source) {
            console.error(`FAIL ${target}: git source ${version.source.url} does not match repository.url ${plugin.repository?.url}`)
            failed = true
          }
        }
        if (version.publishTimestamp > Date.now() / 1000 + 300) {
          console.warn(`WARN ${target}: publishTimestamp ${version.publishTimestamp} is in the future; use the real publish time`)
        }
      }
    }
    const placeholders = placeholderProblems(doc)
    if (placeholders.length > 0) {
      if (allowPlaceholders) {
        console.warn(`WARN ${target}: draft placeholders remain (--allow-placeholders):\n       ${placeholders.join('\n       ')}`)
      } else {
        console.error(`FAIL ${target}: fill these placeholders before hosting:\n       ${placeholders.join('\n       ')}`)
        failed = true
      }
    }
  } catch (error) {
    const detail = error?.name === 'MarketIndexError' ? `${error.path} ${error.reason}` : error?.message ?? String(error)
    console.error(`FAIL ${target}: ${detail}`)
    failed = true
  }
}

if (failed) {
  console.error('\nValidation failed.')
  process.exit(1)
}
console.log('\nValidation passed.')
