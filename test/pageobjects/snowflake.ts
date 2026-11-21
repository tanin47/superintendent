import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { $, browser, expect } from '@wdio/globals'
import { DuckDBConnection, DuckDBDateValue, DuckDBDecimalValue, DuckDBInstance, DuckDBTimestampTZValue, DuckDBTimestampValue, DuckDBTimeValue, DuckDBTypeId, type DuckDBType, type DuckDBValue } from '@duckdb/node-api'
import { field } from './postgres.ts'

export const SNOWFLAKE = {
    database: 'SUPER_TEST',
    user: 'super_test_user',
    token: 'test-pat',
    passphrase: 'secret',
}

const ACCOUNT = 'LOCALHOST'
const PARTITION_SIZE = 2

type Cell = string | null
type RowType = { name: string, type: string, scale: number | null, precision: number | null, nullable: boolean }
type Stored = { rowType: RowType[], partitions: Cell[][][] }

// A stand-in for Snowflake's SQL API, backed by DuckDB. It returns rows in Snowflake's JSON format, splits them into
// tiny partitions so paging across partitions gets exercised, and checks access tokens and key pair JWTs.
class FakeSnowflake {
    private server: http.Server | null = null
    private connection: DuckDBConnection | null = null
    private queue: Promise<unknown> = Promise.resolve()
    private results = new Map<string, Stored>()
    publicKey: crypto.KeyObject | null = null

    async start(): Promise<string> {
        if (this.server) return this.url()
        const instance = await DuckDBInstance.create(':memory:')
        this.connection = await instance.connect()
        this.server = http.createServer((request, response) => void this.handle(request, response))
        await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
        return this.url()
    }

    url(): string {
        return `http://localhost:${(this.server!.address() as AddressInfo).port}`
    }

    run<T>(action: (connection: DuckDBConnection) => Promise<T>): Promise<T> {
        const next = this.queue.then(() => action(this.connection!))
        this.queue = next.catch(() => undefined)
        return next
    }

    private send(response: http.ServerResponse, status: number, body: unknown): void {
        response.writeHead(status, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify(body))
    }

    private authorize(request: http.IncomingMessage): string | null {
        const token = (request.headers.authorization ?? '').replace(/^Bearer /, '')
        const type = request.headers['x-snowflake-authorization-token-type']
        if (type === 'PROGRAMMATIC_ACCESS_TOKEN') return token === SNOWFLAKE.token ? null : 'Programmatic access token is invalid.'
        if (type !== 'KEYPAIR_JWT' || this.publicKey === null) return 'Unsupported authorization type.'
        const [header, payload, signature] = token.split('.')
        if (!crypto.verify('sha256', Buffer.from(`${header}.${payload}`), this.publicKey, Buffer.from(signature ?? '', 'base64url'))) {
            return 'JWT token is invalid.'
        }
        const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
        const fingerprint = crypto.createHash('sha256').update(this.publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
        const user = SNOWFLAKE.user.toUpperCase()
        if (claims.iss !== `${ACCOUNT}.${user}.SHA256:${fingerprint}` || claims.sub !== `${ACCOUNT}.${user}` || claims.exp < Date.now() / 1000) {
            return 'JWT token is invalid.'
        }
        return null
    }

    private async handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(chunk as Buffer)
        const authError = this.authorize(request)
        if (authError !== null) return this.send(response, 401, { code: '390144', message: authError })

        const url = new URL(request.url!, this.url())
        const match = /^\/api\/v2\/statements(?:\/([^/]+))?$/.exec(url.pathname)
        if (!match) return this.send(response, 404, { message: 'Not found' })

        if (request.method === 'POST' && match[1] === undefined) {
            const body = JSON.parse(Buffer.concat(chunks).toString())
            const handle = crypto.randomUUID()
            try {
                this.results.set(handle, await this.execute(body))
            } catch (error) {
                return this.send(response, 422, { code: '000904', sqlState: '42000', statementHandle: handle, message: `SQL compilation error:\n${(error as Error).message}` })
            }
            if (url.searchParams.get('async') === 'true') {
                return this.send(response, 202, { code: '333334', statementHandle: handle, statementStatusUrl: `/api/v2/statements/${handle}` })
            }
            return this.send(response, 200, this.firstPage(handle))
        }

        const stored = match[1] === undefined ? undefined : this.results.get(match[1])
        if (request.method !== 'GET' || stored === undefined) return this.send(response, 404, { message: 'Statement not found' })
        const partition = url.searchParams.get('partition')
        if (partition === null) return this.send(response, 200, this.firstPage(match[1]!))
        this.send(response, 200, { data: stored.partitions[Number(partition)] ?? [] })
    }

    private firstPage(handle: string): unknown {
        const stored = this.results.get(handle)!
        return {
            code: '090001',
            statementHandle: handle,
            message: 'Statement executed successfully.',
            resultSetMetaData: {
                numRows: stored.partitions.reduce((sum, rows) => sum + rows.length, 0),
                format: 'jsonv2',
                rowType: stored.rowType,
                partitionInfo: stored.partitions.map((rows) => ({ rowCount: rows.length })),
            },
            data: stored.partitions[0],
        }
    }

    private execute(body: { statement: string, database?: string, schema?: string, bindings?: Record<string, { value: string }> }): Promise<Stored> {
        return this.run(async (connection) => {
            const database = body.database ?? SNOWFLAKE.database
            await connection.run(`USE "${database}"."${body.schema || 'PUBLIC'}"`)
            const bindings = Object.values(body.bindings ?? {})
            let index = 0
            const sql = body.statement.replace(/\?/g, () => `'${bindings[index++].value.replaceAll('\'', '\'\'')}'`)
            const reader = await connection.runAndReadAll(sql)
            const types = reader.columnTypes()
            const rowType = reader.columnNames().map((name, column) => toRowType(name, types[column]))
            const rows = reader.getRows().map((row) => row.map(encode))
            const partitions: Cell[][][] = []
            for (let start = 0; start < rows.length; start += PARTITION_SIZE) partitions.push(rows.slice(start, start + PARTITION_SIZE))
            return { rowType, partitions: partitions.length === 0 ? [[]] : partitions }
        })
    }
}

function toRowType(name: string, type: DuckDBType): RowType {
    const base = { name, scale: null, precision: null, nullable: true }
    switch (type.typeId) {
        case DuckDBTypeId.TINYINT: case DuckDBTypeId.SMALLINT: case DuckDBTypeId.INTEGER: case DuckDBTypeId.BIGINT:
        case DuckDBTypeId.UTINYINT: case DuckDBTypeId.USMALLINT: case DuckDBTypeId.UINTEGER: case DuckDBTypeId.UBIGINT: case DuckDBTypeId.HUGEINT:
            return { ...base, type: 'fixed', scale: 0, precision: 38 }
        case DuckDBTypeId.DECIMAL:
            return { ...base, type: 'fixed', scale: (type as unknown as { scale: number }).scale, precision: 38 }
        case DuckDBTypeId.FLOAT: case DuckDBTypeId.DOUBLE:
            return { ...base, type: 'real' }
        case DuckDBTypeId.BOOLEAN:
            return { ...base, type: 'boolean' }
        case DuckDBTypeId.DATE:
            return { ...base, type: 'date' }
        case DuckDBTypeId.TIME:
            return { ...base, type: 'time' }
        case DuckDBTypeId.TIMESTAMP:
            return { ...base, type: 'timestamp_ntz' }
        case DuckDBTypeId.TIMESTAMP_TZ:
            return { ...base, type: 'timestamp_tz' }
        default:
            return { ...base, type: 'text' }
    }
}

function seconds(micros: bigint): string {
    const negative = micros < 0n
    const absolute = negative ? -micros : micros
    return `${negative ? '-' : ''}${absolute / 1_000_000n}.${String(absolute % 1_000_000n).padStart(6, '0')}000`
}

function encode(value: DuckDBValue): Cell {
    if (value === null) return null
    if (value instanceof DuckDBDateValue) return String(value.days)
    if (value instanceof DuckDBTimestampTZValue) return `${seconds(value.micros)} 1440`
    if (value instanceof DuckDBTimestampValue || value instanceof DuckDBTimeValue) return seconds(value.micros)
    if (value instanceof DuckDBDecimalValue) return value.toString()
    return String(value)
}

const fake = new FakeSnowflake()

export async function seedSnowflake(statements: string[]): Promise<string> {
    const url = await fake.start()
    await fake.run(async (connection) => {
        await connection.run('USE memory')
        await connection.run(`DETACH DATABASE IF EXISTS "${SNOWFLAKE.database}"`)
        await connection.run(`ATTACH ':memory:' AS "${SNOWFLAKE.database}"`)
        await connection.run(`CREATE SCHEMA "${SNOWFLAKE.database}"."PUBLIC"`)
        await connection.run(`USE "${SNOWFLAKE.database}"."PUBLIC"`)
        for (const statement of statements) await connection.run(statement)
    })
    return url
}

export function writeKeyPair(passphrase: string = SNOWFLAKE.passphrase, cid: string = process.env.WDIO_WORKER_ID!): string {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
    })
    fake.publicKey = crypto.createPublicKey(publicKey)
    const file = path.resolve(`.wdio/snowflake/${cid}/rsa_key.p8`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, privateKey)
    return file
}

export async function addSnowflake(name: string, options: { token?: string, keyFile?: string, passphrase?: string } = {}): Promise<void> {
    await $('button[title="Add database"]').click()
    const dialog = $('dialog[open]')
    await dialog.$('button*=Snowflake').click()
    await expect(dialog.$('h3')).toHaveText('Add Snowflake')

    await field('Name').$('input').setValue(name)
    await field('Account').$('input').setValue(fake.url())
    await field('User').$('input').setValue(SNOWFLAKE.user)
    if (options.keyFile === undefined) {
        await field('Programmatic access token').$('input').setValue(options.token ?? SNOWFLAKE.token)
    } else {
        await field('Authentication').$('select').selectByVisibleText('Key pair')
        const input = dialog.$('input[type="file"]')
        await browser.execute((element) => { (element as unknown as HTMLInputElement).hidden = false }, await input)
        await input.setValue(options.keyFile)
        await expect(dialog.$('button*=rsa_key.p8')).toBeExisting()
        const passphrase = options.passphrase ?? SNOWFLAKE.passphrase
        if (passphrase !== '') await field('Passphrase').$('input').setValue(passphrase)
    }
    await field('Database').$('input').setValue(SNOWFLAKE.database)

    await dialog.$('button=Add').click()
}
