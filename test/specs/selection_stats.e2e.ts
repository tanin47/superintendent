import { $, browser, expect } from '@wdio/globals'
import { openFilter, resultTab, restartApp, restartFresh, runQuery } from '../pageobjects/workspace.ts'
import { addPostgres, chooseQuerySource, openDatabaseTable, withPostgres } from '../pageobjects/postgres.ts'
import { addSqlite, seedSqlite } from '../pageobjects/sqlite.ts'

async function columnHeader(name: string) {
    const [column] = await resultTab().$$('[data-testid="result-column"]').filter(async (column) => (await column.getText()) === name)
    return column
}

async function cell(row: number, column: string) {
    const columns = await resultTab().$$('[data-testid="result-column"]').map((element) => element.getText())
    return resultTab().$$('[data-testid="result-row"]')[row].$$('[data-testid="result-cell"]')[columns.indexOf(column)]
}

async function drag(from: WebdriverIO.Element, to: WebdriverIO.Element): Promise<void> {
    await browser.action('pointer').move({ origin: from }).down().move({ origin: to }).up().perform()
}

async function selectColumns(from: string, to: string = from): Promise<void> {
    await drag(await columnHeader(from), await columnHeader(to))
}

async function selectCells(column: string, fromRow: number, toRow: number): Promise<void> {
    await drag(await cell(fromRow, column), await cell(toRow, column))
}

async function expectStats(sum: string, min: string, max: string): Promise<void> {
    await expect(resultTab().$('[data-testid="selection-sum"]')).toHaveText(sum)
    await expect(resultTab().$('[data-testid="selection-min"]')).toHaveText(min)
    await expect(resultTab().$('[data-testid="selection-max"]')).toHaveText(max)
}

async function expectPartlyLoaded(): Promise<void> {
    await expect(resultTab()).toHaveText(expect.stringContaining('1,000 loaded'))
}

async function filterAtLeast(column: string, value: string): Promise<void> {
    await openFilter(column)
    await $('dialog[open] select.select-sm').selectByVisibleText('>=')
    await $('dialog[open] input.input').setValue(value)
    await $('dialog[open]').$('button=Apply').click()
    await expect(resultTab().$(`span=Filtered by ${column}`)).toBeDisplayed()
}

describe('Selection stats', () => {
    describe('Workspace', () => {
        beforeEach(async () => {
            await runQuery(`SELECT range AS n, range * 1.5 AS d, 'x' || range AS s FROM range(5000)`)
            await expectPartlyLoaded()
        })

        afterEach(async () => {
            await restartApp()
        })

        it('sums the selected cells', async () => {
            await selectCells('n', 1, 3)
            await expectStats('6', '1', '3')
        })

        it('sums a whole column, including the rows that are not loaded', async () => {
            await selectColumns('n')
            await expectStats('12497500', '0', '4999')
        })

        it('combines the number columns and ignores the text columns', async () => {
            await selectColumns('n', 's')
            await expectStats('31243750', '0', '7498.5')
        })

        it('sums only the filtered rows', async () => {
            await filterAtLeast('n', '1000')
            await selectColumns('n')
            await expectStats('11998000', '1000', '4999')
        })

        it('shows nothing for a text column', async () => {
            await selectColumns('n')
            await expectStats('12497500', '0', '4999')
            await selectColumns('s')
            await expect(resultTab().$('[data-testid="selection-stats"]')).not.toBeExisting()
            await expect(resultTab().$('[data-testid="selection-stats-loading"]')).not.toBeExisting()
        })
    })

    describe('SQLite', () => {
        const DATABASE = 'test_sqlite'

        beforeEach(async () => {
            seedSqlite(`
                CREATE TABLE numbers (id INTEGER PRIMARY KEY, big INTEGER, amount REAL, label TEXT);
                WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 3000)
                INSERT INTO numbers SELECT i, CASE WHEN i = 2500 THEN 9007199254740993 ELSE i END, i * 0.5, 'x' || i FROM seq;
                CREATE TABLE huge (value INTEGER);
                INSERT INTO huge VALUES (9223372036854775807), (9223372036854775807);
            `)
            await addSqlite(DATABASE)
        })

        afterEach(async () => {
            await restartFresh()
        })

        it('sums a whole table column exactly', async () => {
            await openDatabaseTable(DATABASE, 'numbers')
            await expectPartlyLoaded()
            await selectColumns('big')
            await expectStats('9007199259239993', '1', '9007199254740993')
        })

        it('sums a whole query column with a filter', async () => {
            await chooseQuerySource(DATABASE)
            await runQuery('SELECT id, amount FROM numbers')
            await filterAtLeast('id', '1001')
            await selectColumns('amount')
            await expectStats('2000500', '500.5', '1500')
        })

        it('falls back to an approximate sum when an integer sum overflows', async () => {
            await chooseQuerySource(DATABASE)
            await runQuery('SELECT value FROM huge, (SELECT 1 FROM numbers LIMIT 600)')
            await selectColumns('value')
            await expectStats('1.10680464442257e+22', '9223372036854775807', '9223372036854775807')
        })
    })

    describe('PostgreSQL', () => {
        const DATABASE = 'test_pg'

        beforeEach(async () => {
            await withPostgres(async (client) => {
                await client.query('DROP TABLE IF EXISTS stats_numbers')
                await client.query('CREATE TABLE stats_numbers (id integer PRIMARY KEY, big bigint, amount double precision)')
                await client.query(`INSERT INTO stats_numbers SELECT i, CASE WHEN i = 2500 THEN 9007199254740993 ELSE i END, i * 0.5 FROM generate_series(1, 3000) AS i`)
            })
            await addPostgres(DATABASE)
        })

        afterEach(async () => {
            await restartFresh()
        })

        afterAll(async () => {
            await withPostgres((client) => client.query('DROP TABLE IF EXISTS stats_numbers'))
        })

        it('sums a whole table column exactly', async () => {
            await openDatabaseTable(DATABASE, 'stats_numbers')
            await expectPartlyLoaded()
            await selectColumns('big')
            await expectStats('9007199259239993', '1', '9007199254740993')
        })

        it('sums a whole query column with a filter', async () => {
            await chooseQuerySource(DATABASE)
            await runQuery('SELECT id, amount FROM stats_numbers')
            await filterAtLeast('id', '1001')
            await selectColumns('amount')
            await expectStats('2000500', '500.5', '1500')
        })
    })
})
