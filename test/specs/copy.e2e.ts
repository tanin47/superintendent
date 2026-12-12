import { $, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { applyFilter, clickCell, clickSort, copySelection, expectTable, importCsv, readClipboard, readClipboardText, restartApp, restartFresh, resultTab, runQuery } from '../pageobjects/workspace.ts'
import { addPostgres, chooseQuerySource, openDatabaseTable, withPostgres } from '../pageobjects/postgres.ts'

const MOD = process.platform === 'darwin' ? Key.Command : Key.Ctrl
const DATABASE = 'test_pg'
const BORDER = 'style="border: 1px solid #ccc;"'

function selectRow(row: number) {
    return resultTab().$$('[data-testid="result-row-number"]')[row].click()
}

function selectAll() {
    return resultTab().$('[data-testid="result-select-all"]').click()
}

// The clipboard is shared by the whole machine, so every test that reads it lives in this spec to keep them from running in parallel.
describe('Copy', () => {
    describe('Workspace table', () => {
        beforeEach(async () => {
            await importCsv('normal.csv')
        })

        afterEach(async () => {
            await restartApp()
        })

        it('copies a row with the column names and the row number', async () => {
            await selectRow(0)
            await copySelection('Copied 1 row')
            const { text, html } = await readClipboard()
            expect(text).toBe('firstname,last_quote_name,email\nHar,Wat,"Har""quote""someone@yopmail.com"')
            expect(html).toContain(
                `<table style="border-collapse: collapse;"><tbody><tr><th ${BORDER}>*</th><th ${BORDER}>firstname</th>` +
                `<th ${BORDER}>last_quote_name</th><th ${BORDER}>email</th></tr>` +
                `<tr><td ${BORDER}>1</td><td ${BORDER}>Har</td><td ${BORDER}>Wat</td><td ${BORDER}>Har"quote"someone@yopmail.com</td></tr></tbody></table>`
            )
        })

        it('copies a single cell without the column names', async () => {
            await clickCell(1, 'last_quote_name')
            await copySelection('Copied 1 cell')
            const { text, html } = await readClipboard()
            expect(text).toBe('"something,another"')
            expect(html).toContain(`<table style="border-collapse: collapse;"><tbody><tr><td ${BORDER}>something,another</td></tr></tbody></table>`)
        })

        it('copies the rows in the sorted order', async () => {
            await importCsv('many_rows.csv')
            await clickSort('id')
            await clickSort('id')
            await selectRow(1)
            await copySelection('Copied 1 row')
            expect((await readClipboard()).text).toBe('id,name,value\n39,name39,value39')
        })

        it('copies the text in the agent chat instead of the selected row', async () => {
            await selectRow(0)
            await $('[data-testid="claude-toggle"]').click()
            const input = $('[data-testid="claude-input"]')
            await expect(input).toBeEnabled()
            await input.setValue('hello there')
            await browser.keys('Enter')
            const message = $('[data-testid="claude-assistant-message"]')
            await expect(message).toHaveText('Echo: hello there')
            await message.click()
            await browser.execute((element) => {
                const range = document.createRange()
                range.selectNodeContents(element)
                window.getSelection()!.removeAllRanges()
                window.getSelection()!.addRange(range)
            }, await message.getElement())
            await browser.keys([MOD, 'c'])
            await expect(resultTab()).not.toHaveText(expect.stringContaining('Copied'))
            await browser.waitUntil(async () => (await readClipboard()).text.trim() === 'Echo: hello there')
        })

        it('cancels copying at the confirmation', async () => {
            await importCsv('many_rows.csv')
            await selectAll()
            await browser.keys([MOD, 'c'])
            const dialog = $('dialog[open]')
            await expect(dialog).toHaveText(expect.stringContaining('Copying 120 cells might take a while'))
            await dialog.$('button=Cancel').click()
            await expect(dialog).not.toBeExisting()
            await expect(resultTab()).not.toHaveText(expect.stringContaining('Copied'))
        })

        it('asks for confirmation before copying more than 100 cells', async () => {
            await importCsv('many_rows.csv')
            await selectAll()
            await browser.keys([MOD, 'c'])
            const dialog = $('dialog[open]')
            await expect(dialog).toHaveText(expect.stringContaining('Copying 120 cells might take a while'))
            await dialog.$('button=Copy').click()
            await expect(dialog).not.toBeExisting()
            await expect(resultTab()).toHaveText(expect.stringContaining('Copied all 40 rows'))
            const lines = (await readClipboard()).text.split('\n')
            expect(lines.length).toBe(41)
            expect(lines[0]).toBe('id,name,value')
            expect(lines[40]).toBe('40,name40,value40')
        })
    })

    describe('Workspace query', () => {
        afterEach(async () => {
            await restartApp()
        })

        it('copies all rows in the query order', async () => {
            await importCsv('normal.csv')
            await runQuery('SELECT firstname, email, length(email) AS email_length FROM normal ORDER BY firstname DESC')
            await expectTable({ columns: ['firstname', 'email', 'email_length'], rows: [['Joy', 'another@yopmail.com', '19'], ['Har', 'Har"quote"someone@yopmail.com', '29']] })
            await selectAll()
            await copySelection('Copied all 2 rows')
            expect((await readClipboard()).text).toBe('firstname,email,email_length\nJoy,another@yopmail.com,19\nHar,"Har""quote""someone@yopmail.com",29')
        })

        it('copies the sum, min and max of the selected cells', async () => {
            await runQuery('SELECT range AS n FROM range(5000)')
            await expect(resultTab()).toHaveText(expect.stringContaining('1,000 loaded'))
            await resultTab().$('[data-testid="result-column"]').click()
            await expect(resultTab().$('[data-testid="selection-sum"]')).toHaveText('12497500')
            for (const [label, value] of [['sum', '12497500'], ['min', '0'], ['max', '4999']]) {
                await resultTab().$(`[data-testid="selection-${label}-copy"]`).click()
                await expect(resultTab()).toHaveText(expect.stringContaining(`Copied the ${label}`))
                await browser.waitUntil(async () => (await readClipboardText()) === value)
            }
        })

        it('copies the total row count', async () => {
            await runQuery('SELECT range AS n FROM range(5000)')
            await expect(resultTab()).toHaveText(expect.stringContaining('1,000 loaded'))
            await resultTab().$('[data-testid="result-row-count"]').click()
            await expect(resultTab()).toHaveText(expect.stringContaining('Copied the row count'))
            await browser.waitUntil(async () => (await readClipboardText()) === '5000')
        })
    })

    describe('Pivot', () => {
        afterEach(async () => {
            await restartApp()
        })

        it('copies the selected rows, columns, and cells of the pivot', async () => {
            await runQuery(`SELECT * FROM (VALUES ('a', 'x', 1), ('b', 'x', 2), ('a', 'y', 3)) AS t(cat, region, n)`)
            await resultTab().$('[data-testid="result-pivot"]').click()
            await resultTab().$('[data-testid="pivot-column"]').selectByVisibleText('region')
            await expect(resultTab().$$('[data-testid="pivot-value-header"]')).toBeElementsArrayOfSize(2)

            await resultTab().$$('[data-testid="pivot-row-number"]')[1].click()
            await copySelection('Copied 1 row')
            const { text, html } = await readClipboard()
            expect(text).toBe('cat,x,y\nb,2,0')
            expect(html).toContain(`<tr><td ${BORDER}>2</td><td ${BORDER}>b</td><td ${BORDER}>2</td><td ${BORDER}>0</td></tr>`)

            await resultTab().$$('[data-testid="pivot-value-header"]')[1].click()
            await copySelection('Copied 1 column')
            expect((await readClipboard()).text).toBe('y\n3\n0')

            await resultTab().$$('[data-testid="pivot-cell"]')[2].click()
            await copySelection('Copied 1 cell')
            expect((await readClipboard()).text).toBe('2')

            await resultTab().$('[data-testid="pivot-select-all"]').click()
            await copySelection('Copied all 2 rows')
            expect((await readClipboard()).text).toBe('cat,x,y\na,1,3\nb,2,0')
        })
    })

    describe('PostgreSQL', () => {
        beforeEach(async () => {
            await withPostgres(async (client) => {
                await client.query('DROP TABLE IF EXISTS copy_users')
                await client.query('CREATE TABLE copy_users (id integer PRIMARY KEY, name text NOT NULL, email text, active boolean)')
                await client.query(`INSERT INTO copy_users VALUES (1, 'Har', 'har@example.com', true), (2, 'Joy', 'joy@example.com', false), (3, 'Ann', NULL, NULL)`)
            })
            await addPostgres(DATABASE)
        })

        afterEach(async () => {
            await restartFresh()
        })

        afterAll(async () => {
            await withPostgres((client) => client.query('DROP TABLE IF EXISTS copy_users'))
        })

        it('copies a table row with the column names', async () => {
            await openDatabaseTable(DATABASE, 'copy_users')
            await selectRow(1)
            await copySelection('Copied 1 row')
            expect((await readClipboard()).text).toBe('id,name,email,active\n2,Joy,joy@example.com,false')
        })

        it('copies all table rows in the sorted order', async () => {
            await openDatabaseTable(DATABASE, 'copy_users')
            await clickSort('name')
            await selectAll()
            await copySelection('Copied all 3 rows')
            expect((await readClipboard()).text).toBe('id,name,email,active\n3,Ann,,\n1,Har,har@example.com,true\n2,Joy,joy@example.com,false')
        })

        it('copies a query cell', async () => {
            await chooseQuerySource(DATABASE)
            await runQuery('SELECT name, email FROM copy_users ORDER BY id')
            await clickCell(1, 'email')
            await copySelection('Copied 1 cell')
            expect((await readClipboard()).text).toBe('joy@example.com')
        })

        it('copies a filtered query row', async () => {
            await chooseQuerySource(DATABASE)
            await runQuery('SELECT name, email FROM copy_users ORDER BY id')
            await applyFilter('name', 'Ann')
            await selectRow(0)
            await copySelection('Copied 1 row')
            expect((await readClipboard()).text).toBe('name,email\nAnn,')
        })
    })
})
