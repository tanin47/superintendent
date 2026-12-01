import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const [shardArg, timingsDir = '.wdio/timings'] = process.argv.slice(2)
const match = /^(\d+)\/(\d+)$/.exec(shardArg ?? '')
if (!match) {
    console.error('Usage: node test/run-shard.mts <shard>/<total> [junit dir]')
    process.exit(1)
}
const shard = Number(match[1])
const total = Number(match[2])

const specs = fs.readdirSync('test/specs').filter((name) => name.endsWith('.ts')).map((name) => `test/specs/${name}`).sort()

function normalize(file: string): string {
    return file.replace(/^file:\/\//, '').replaceAll('\\', '/').replace(/^\.\//, '')
}

function attribute(tag: string, name: string): string | undefined {
    return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
}

const durations = new Map<string, number>()
const xmlFiles = fs.existsSync(timingsDir) ? fs.readdirSync(timingsDir, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.xml')) : []
for (const xmlFile of xmlFiles) {
    const xml = fs.readFileSync(path.join(timingsDir, xmlFile), 'utf8')
    for (const [tag] of xml.matchAll(/<testcase\s[^>]*>/g)) {
        const file = attribute(tag, 'file')
        const time = Number(attribute(tag, 'time'))
        if (!file || !Number.isFinite(time)) continue
        const spec = normalize(file)
        durations.set(spec, (durations.get(spec) ?? 0) + time)
    }
}

const known = specs.flatMap((spec) => durations.get(spec) ?? [])
const fallback = known.length ? known.reduce((sum, time) => sum + time, 0) / known.length : 1
const estimates = specs.map((spec) => ({ spec, time: durations.get(spec) ?? fallback }))
estimates.sort((a, b) => b.time - a.time || a.spec.localeCompare(b.spec))

const shards = Array.from({ length: total }, () => ({ time: 0, specs: [] as string[] }))
for (const { spec, time } of estimates) {
    const lightest = shards.reduce((min, current) => (current.time < min.time ? current : min))
    lightest.specs.push(spec)
    lightest.time += time
}

console.log(`Timings for ${known.length} of ${specs.length} spec files found in ${xmlFiles.length} JUnit files.`)
shards.forEach((current, index) => {
    console.log(`Shard ${index + 1}: ~${Math.round(current.time)}s ${current.specs.join(', ')}`)
})

const mine = shards[shard - 1].specs
if (mine.length === 0) process.exit(0)

const wdio = path.resolve('node_modules/@wdio/cli/bin/wdio.js')
const result = spawnSync(process.execPath, [wdio, 'run', './wdio.conf.ts', '--maxInstances', '1', ...mine.flatMap((spec) => ['--spec', spec])], { stdio: 'inherit' })
process.exit(result.status ?? 1)
