import path from 'node:path'
import { $, $$, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { CSV_DIR } from '../paths.ts'
import { activeTopTab, applyFilter, clearFilter, clickSort, expectTable, exportCsv, focusEditor, importCsv, newQuery, openFilter, openTopTab, queryTab, restartApp, resultTab, runQuery } from '../pageobjects/workspace.ts'

const SQL = 'SELECT firstname, email, length(email) AS email_length FROM normal ORDER BY firstname DESC'
const COLUMNS = ['firstname', 'email', 'email_length']
const JOY = ['Joy', 'another@yopmail.com', '19']
const HAR = ['Har', 'Har"quote"someone@yopmail.com', '29']

async function queryName(): Promise<string> {
    return activeTopTab().getText()
}

describe('Workspace query', () => {
    beforeEach(async () => {
        await importCsv('normal.csv')
        await runQuery(SQL)
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })
    })

    afterEach(async () => {
        await restartApp()
    })

    it('reads a CSV file the user names in a query', async () => {
        await runQuery(`SELECT firstname FROM read_csv('${path.join(CSV_DIR, 'normal.csv')}') ORDER BY firstname`)
        await expectTable({ columns: ['firstname'], rows: [['Har'], ['Joy']] })
    })

    it('blinks the result tab each time the query runs', async () => {
        const flash = $('.tab-active [data-testid="tab-flash"]')
        await expect(flash).toHaveAttribute('data-flashes', '1')

        await runQuery(SQL)
        await expect(flash).toHaveAttribute('data-flashes', '2')
    })

    it('sorts a column ascending, descending, then back to the query order', async () => {
        await clickSort('firstname')
        await expect(resultTab().$('i.ph-sort-ascending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })

        await clickSort('firstname')
        await expect(resultTab().$('i.ph-sort-descending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })

        await clickSort('firstname')
        await expect(resultTab().$('i.ph-sort-descending')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })
    })

    it('filters a text column and clears the filter', async () => {
        await applyFilter('firstname', 'Har')
        await expectTable({ columns: COLUMNS, rows: [HAR] })

        await clearFilter('firstname')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })
    })

    it('scrolls back to the top after sorting or filtering', async () => {
        await runQuery("SELECT range AS n, 'x' || range AS label FROM range(500)")
        await expect(resultTab().$('[data-testid="result-cell"]=x0')).toBeDisplayed()
        const viewport = await resultTab().$('.virtual-table').getElement()
        const scrollDown = async () => {
            await browser.execute((el) => el.scrollTo(0, 500), viewport)
            await browser.waitUntil(async () => (await viewport.getProperty('scrollTop')) === 500)
        }

        await scrollDown()
        await clickSort('n')
        await expect(resultTab().$('i.ph-sort-ascending')).toBeDisplayed()
        await browser.waitUntil(async () => (await viewport.getProperty('scrollTop')) === 0)

        await scrollDown()
        await applyFilter('label', 'x1')
        await browser.waitUntil(async () => (await viewport.getProperty('scrollTop')) === 0)
    })

    it('filters a number column', async () => {
        await openFilter('email_length')
        await $('dialog[open] select').selectByVisibleText('>')
        await $('dialog[open] input[type="number"]').setValue('20')
        await $('dialog[open]').$('button=Apply').click()
        await expect(resultTab().$('span=Filtered by email_length')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [HAR] })
    })

    it('sorts a summed column as numbers', async () => {
        await runQuery('SELECT v AS n, sum(v) AS total FROM (VALUES (9), (10), (100)) t(v) GROUP BY v ORDER BY v')
        await expectTable({ columns: ['n', 'total'], rows: [['9', '9'], ['10', '10'], ['100', '100']] })
        await clickSort('total')
        await clickSort('total')
        await expect(resultTab().$('i.ph-sort-descending')).toBeDisplayed()
        await expectTable({ columns: ['n', 'total'], rows: [['100', '100'], ['10', '10'], ['9', '9']] })
    })

    it('keeps a sum too big for a bigint exact', async () => {
        await runQuery('SELECT sum(v) AS total FROM (VALUES (9223372036854775807), (9223372036854775807)) t(v)')
        await expectTable({ columns: ['total'], rows: [['18446744073709551614']] })
    })

    it('hides the row ids of the joined tables', async () => {
        await runQuery('SELECT * FROM normal a JOIN normal b ON a.firstname = b.firstname ORDER BY a.firstname')
        await expectTable({
            columns: ['firstname', 'last_quote_name', 'email', 'firstname_1', 'last_quote_name_1', 'email_1'],
            rows: [
                ['Har', 'Wat', 'Har"quote"someone@yopmail.com', 'Har', 'Wat', 'Har"quote"someone@yopmail.com'],
                ['Joy', 'something,another', 'another@yopmail.com', 'Joy', 'something,another', 'another@yopmail.com'],
            ],
        })
    })

    it('suggests only table and column names', async () => {
        const suggestions = async (text: string): Promise<string[]> => {
            await focusEditor()
            await browser.keys([Key.Ctrl, 'a'])
            await browser.keys(Key.Backspace)
            await browser.keys(text)
            await expect(queryTab().$('.cm-tooltip-autocomplete')).toBeDisplayed()
            const labels = await queryTab().$$('.cm-tooltip-autocomplete .cm-completionLabel').map(async (label) =>
                String(await label.getProperty('textContent'))
            )
            await browser.keys(Key.Escape)
            return labels
        }

        expect(await suggestions('SELECT f')).toEqual(['firstname'])
        expect(await suggestions('SELECT * FROM nor')).toEqual(['normal'])
    })

    it('keeps focus in the editor on Tab and accepts the selected suggestion', async () => {
        const editor = queryTab().$('.cm-content')
        await editor.click()
        await browser.keys([Key.Ctrl, 'a'])
        await browser.keys(Key.Backspace)
        await browser.keys('SELECT f')
        await expect(queryTab().$('.cm-tooltip-autocomplete')).toBeDisplayed()
        await browser.pause(200)
        await browser.keys(Key.Tab)
        await expect(editor).toHaveText('SELECT firstname')

        await browser.keys(Key.Tab)
        await browser.keys([Key.Shift, Key.Tab])
        await expect(editor).toHaveText('SELECT firstname')
        expect(await browser.execute(() => document.activeElement?.classList.contains('cm-content'))).toBe(true)
    })

    it('replaces the whole word when accepting a table that starts with a digit', async () => {
        await importCsv('5m_sales.csv')
        const editor = queryTab().$('.cm-content')
        await editor.click()
        await browser.keys([Key.Ctrl, 'a'])
        await browser.keys(Key.Backspace)
        await browser.keys('SELECT * FROM 5m_')
        await expect(queryTab().$('.cm-tooltip-autocomplete')).toBeDisplayed()
        await browser.pause(200)
        await browser.keys(Key.Enter)
        await expect(editor).toHaveText('SELECT * FROM "5m_sales"')
    })

    it('suggests columns inside double quotes', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS "First Name" FROM normal', 'people')
        const editor = queryTab().$('.cm-content')
        await focusEditor()
        await browser.keys([Key.Ctrl, 'a'])
        await browser.keys(Key.Backspace)
        await browser.keys('SELECT "First N')
        await expect(queryTab().$('.cm-tooltip-autocomplete')).toBeDisplayed()
        const labels = await queryTab().$$('.cm-tooltip-autocomplete .cm-completionLabel').map(async (label) =>
            String(await label.getProperty('textContent'))
        )
        expect(labels).toEqual(['First Name'])
        await browser.pause(200)
        await browser.keys(Key.Enter)
        await expect(editor).toHaveText('SELECT "First Name"')
    })

    it('hints double quotes when a column name is in single quotes', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS "First Name", length(email) AS email_length FROM normal', 'people')
        await runQuery("SELECT ROUND('First Name' / 'email_length' * 100, 2) AS pct FROM people")
        await expect(queryTab().$('pre.text-error')).toHaveText(
            `'First Name' and 'email_length' are text, not columns, because they're in single quotes. Use "First Name" and "email_length" to refer to the columns.`
        )
    })

    it('suggests the closest column when a column does not exist', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS "First Name", length(email) AS email_length FROM normal', 'people')
        await runQuery('SELECT First_Name FROM people')
        await expect(queryTab().$('pre.text-error')).toHaveText(`There's no column "First_Name". Did you mean "First Name"?`)

        await runQuery('SELECT total FROM people')
        await expect(queryTab().$('pre.text-error')).toHaveText(`There's no column "total". The available columns are: "First Name", email_length.`)
    })

    it('suggests single quotes when a bare word is compared like text', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS "First Name", length(email) AS email_length FROM normal', 'people')
        await runQuery('SELECT * FROM people WHERE "First Name" = Joy')
        await expect(queryTab().$('pre.text-error')).toHaveText(`There's no column "Joy". To compare with the text Joy, put it in single quotes: 'Joy'.`)
    })

    it('suggests single quotes when double-quoted text is compared', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS "First Name", length(email) AS email_length FROM normal', 'people')
        await runQuery('SELECT * FROM people WHERE "First Name" = "Joy"')
        await expect(queryTab().$('pre.text-error')).toHaveText(
            `There's no column "Joy". Double quotes refer to a column. To compare with the text Joy, put it in single quotes: 'Joy'.`
        )
    })

    it('suggests double quotes for a column name with spaces', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS First Name FROM normal')
        await expect(queryTab().$('pre.text-error')).toHaveText(`To name a column with spaces, put the name in double quotes: AS "First Name".`)
    })

    it('suggests a missing comma before a function after an alias', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS name RANK() OVER (ORDER BY firstname DESC) FROM normal')
        await expect(queryTab().$('pre.text-error')).toHaveText('Is a comma missing before RANK? Separate the columns in the SELECT list with commas.')
    })

    it('suggests a missing comma before a function after a column', async () => {
        await newQuery()
        await runQuery('SELECT firstname, email length(email) FROM normal')
        await expect(queryTab().$('pre.text-error')).toHaveText('Is a comma missing before length? Separate the columns in the SELECT list with commas.')
    })

    it('suggests the column when its name is written with spaces', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS first_name, length(email) AS email_length FROM normal', 'people')
        await runQuery('SELECT upper(first name) FROM people')
        await expect(queryTab().$('pre.text-error')).toHaveText(`There's no column first name. Did you mean first_name?`)

        await runQuery('SELECT sum(email length / 2) FROM people')
        await expect(queryTab().$('pre.text-error')).toHaveText(`There's no column email length. Did you mean email_length?`)
    })

    it('suggests single quotes when text with spaces is compared without quotes', async () => {
        await newQuery()
        await runQuery('SELECT * FROM normal WHERE firstname = Joy Smith Jr ORDER BY firstname')
        await expect(queryTab().$('pre.text-error')).toHaveText(`To compare with the text Joy Smith Jr, put it in single quotes: 'Joy Smith Jr'.`)
    })

    it('hints double quotes when ORDER BY has a column name in single quotes', async () => {
        await newQuery()
        await runQuery("SELECT firstname FROM normal ORDER BY 'firstname'")
        await expect(queryTab().$('pre.text-error')).toHaveText(`'firstname' is text, not a column, because it's in single quotes. To sort by the column, use "firstname".`)
    })

    it('hints double quotes when a name from the SELECT list is in single quotes', async () => {
        await newQuery()
        await runQuery(`SELECT firstname, count(*) AS "row count" FROM normal GROUP BY firstname HAVING 'row count' >= 1`)
        await expect(queryTab().$('pre.text-error')).toHaveText(`'row count' is text, not a column, because it's in single quotes. Use "row count" to refer to the column.`)

        await runQuery('SELECT firstname, count(*) AS "row count" FROM normal GROUP BY firstname HAVING "row count" >= 1 ORDER BY firstname')
        await expectTable({ columns: ['firstname', 'row count'], rows: [['Har', '1'], ['Joy', '1']] })
    })

    it('suggests the GROUP BY for a column that is not grouped', async () => {
        await newQuery()
        await runQuery('SELECT firstname, email, count(*) FROM normal GROUP BY firstname')
        await expect(queryTab().$('pre.text-error')).toHaveText(
            'Add email to GROUP BY: GROUP BY firstname, email. Or, to keep the current groups, wrap it in an aggregate like max(email).'
        )

        await runQuery('SELECT firstname, count(*) AS n FROM normal')
        await expect(queryTab().$('pre.text-error')).toHaveText(
            `Add GROUP BY ALL to get one row per firstname. It groups by every column in the SELECT list that isn't an aggregate, and goes after FROM and WHERE.`
        )

        await runQuery('SELECT firstname, count(*) AS n FROM normal GROUP BY ALL ORDER BY firstname')
        await expectTable({ columns: ['firstname', 'n'], rows: [['Har', '1'], ['Joy', '1']] })
    })

    it('suggests the table when FROM is missing', async () => {
        await newQuery()
        await runQuery('SELECT firstname AS first_name FROM normal', 'people')
        await runQuery('SELECT first_name, count(*)')
        await expect(queryTab().$('pre.text-error')).toHaveText('This query has no FROM. Add FROM people after the SELECT list to read first_name from it.')

        await runQuery('SELECT nickname')
        await expect(queryTab().$('pre.text-error')).toHaveText('This query has no FROM. Add FROM and the table to read nickname from after the SELECT list.')
    })

    it('points out an extra comma in the SELECT list', async () => {
        await newQuery()
        await runQuery('SELECT, firstname FROM normal')
        await expect(queryTab().$('pre.text-error')).toHaveText('Remove the comma after SELECT. The first column goes right after it.')

        await runQuery('SELECT firstname,, email FROM normal')
        await expect(queryTab().$('pre.text-error')).toHaveText('There are two commas in a row. Remove one, or add the missing column between them.')
    })

    it('explains clauses in the wrong order without showing the hidden CREATE TABLE', async () => {
        await newQuery()
        await runQuery("SELECT * FROM normal ORDER BY firstname WHERE firstname = 'Joy'")
        await expect(queryTab().$('pre.text-error')).toHaveText(
            'WHERE has to come before ORDER BY. The clauses go in this order: SELECT, FROM, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT.'
        )
        await queryTab().$('[data-testid="query-error-more"]').click()
        const dialog = $('[data-testid="query-error-dialog"]')
        await expect(dialog).toBeDisplayed()
        const full = String(await dialog.$('textarea.text-error').getValue())
        expect(full).toContain("LINE 1: SELECT * FROM normal ORDER BY firstname WHERE firstname = 'Joy'")
        expect(full).not.toContain('CREATE TABLE')
        await dialog.$('button=Close').click()
        await expect(dialog).not.toBeExisting()
    })

    it('reports an error with an email and a message and remembers the email', async () => {
        await newQuery()
        await runQuery('SELECT * FROM normal WHERE')
        await queryTab().$('[data-testid="report-error"]').click()
        const dialog = $('[data-testid="report-dialog"]')
        await expect(dialog).toBeDisplayed()
        expect(String(await dialog.$('textarea.text-error').getValue())).toContain('Parser Error')
        await dialog.$('[data-testid="report-email"]').setValue('someone@example.com')
        await dialog.$('[data-testid="report-message"]').setValue('It broke')
        await dialog.$('button=Send').click()
        await expect(dialog.$('[data-testid="report-sent"]')).toHaveText(expect.stringContaining('someone@example.com'))
        await dialog.$('button=Close').click()
        await expect(dialog).not.toBeExisting()

        await queryTab().$('[data-testid="report-error"]').click()
        await expect(dialog.$('[data-testid="report-email"]')).toHaveValue('someone@example.com')
        await expect(dialog.$('[data-testid="report-message"]')).toHaveValue('')
        await dialog.$('button=Cancel').click()
        await expect(dialog).not.toBeExisting()
    })

    it('explains that a column name only works in the SELECT list', async () => {
        await newQuery()
        await runQuery('SELECT firstname FROM normal GROUP BY firstname, length(email) AS email_length')
        await expect(queryTab().$('pre.text-error')).toHaveText(
            'Column names (AS name) only work in the SELECT list, not in GROUP BY. To show this as a column, move it into the SELECT list.'
        )
    })

    it('explains that Python code cannot run', async () => {
        await newQuery()
        await runQuery("df = pd.read_csv('normal.csv')")
        await expect(queryTab().$('pre.text-error')).toHaveText('This looks like Python code. The query editor only runs SQL.')
    })

    it('hides the row ids from the candidate columns of an error', async () => {
        await newQuery()
        await runQuery('SELECT * FROM normal a JOIN normal b ON a.firstname = b.firstname WHERE super')
        await queryTab().$('[data-testid="query-error-more"]').click()
        const dialog = $('[data-testid="query-error-dialog"]')
        await expect(dialog).toBeDisplayed()
        const full = String(await dialog.$('textarea.text-error').getValue())
        expect(full).toContain('Referenced column "super" not found')
        expect(full).not.toContain('_super_id')
        await dialog.$('button=Close').click()
        await expect(dialog).not.toBeExisting()
    })

    it('explains that only queries returning rows can run', async () => {
        await newQuery()
        await runQuery('DELETE FROM normal')
        await expect(queryTab().$('pre.text-error')).toHaveText(
            'Only queries that return rows (e.g. SELECT, WITH, PIVOT, DESCRIBE) can run here. To change data, edit the cells in the table.'
        )
    })

    it('refuses to run more than one statement', async () => {
        await newQuery()
        await runQuery("SELECT firstname FROM normal; DELETE FROM normal")
        await expect(queryTab().$('pre.text-error')).toHaveText('Only one query can run at a time. Run each query in its own tab.')

        await newQuery()
        await runQuery("SELECT firstname FROM normal WHERE firstname = 'Har;';")
        await expect(queryTab().$('pre.text-error')).not.toBeExisting()
    })

    it('edits the query and re-runs it into the same result', async () => {
        const name = await queryName()
        await expect(resultTab().$('[data-testid="result-edit"]')).toBeDisabled()

        await runQuery("SELECT firstname, email FROM normal WHERE firstname = 'Har'")
        await expectTable({ columns: ['firstname', 'email'], rows: [['Har', 'Har"quote"someone@yopmail.com']] })

        expect(await queryName()).toBe(name)
        await expect($$('div[role="tab"]')).toBeElementsArrayOfSize(3)
    })

    it('runs a query that depends on another query', async () => {
        const base = await queryName()

        await newQuery()
        const dependentSql = `SELECT firstname, email_length * 2 AS doubled FROM ${base} WHERE email_length > 20 ORDER BY firstname`
        await runQuery(dependentSql)
        await expectTable({ columns: ['firstname', 'doubled'], rows: [['Har', '58']] })
        const dependent = await queryName()
        expect(dependent).not.toBe(base)

        await openTopTab(base)
        await runQuery('SELECT firstname, email, length(email) + 100 AS email_length FROM normal ORDER BY firstname DESC')
        await expectTable({ columns: COLUMNS, rows: [['Joy', 'another@yopmail.com', '119'], ['Har', 'Har"quote"someone@yopmail.com', '129']] })

        await openTopTab(dependent)
        await runQuery(dependentSql)
        await expectTable({ columns: ['firstname', 'doubled'], rows: [['Har', '258'], ['Joy', '238']] })
    })

    it('names a new query before running it', async () => {
        await newQuery()
        await runQuery('SELECT firstname FROM normal ORDER BY firstname', 'first_names')
        await expectTable({ columns: ['firstname'], rows: [['Har'], ['Joy']] })
        expect(await queryName()).toBe('first_names')

        await runQuery('SELECT firstname FROM normal ORDER BY firstname DESC')
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: ['firstname'], rows: [['Joy'], ['Har']] })
        expect(await queryName()).toBe('first_names')
    })

    it('shows the full name of a tab and scrolls the tab bar instead of cutting names', async () => {
        const names = Array.from({ length: 8 }, (_, index) => `monthly_revenue_by_customer_segment_and_region_${index}`)
        for (const name of names) {
            await newQuery()
            await runQuery('SELECT firstname FROM normal ORDER BY firstname', name)
            await expectTable({ columns: ['firstname'], rows: [['Har'], ['Joy']] })
        }

        const cut = await browser.execute(() =>
            [...document.querySelectorAll('[data-testid="tab-title"]')].filter((title) => title.scrollWidth > title.clientWidth).map((title) => title.textContent)
        )
        expect(cut).toEqual([])

        const scroller = await $('main').$('[role="tablist"]')
        expect(await browser.execute((element) => element.scrollWidth > element.clientWidth, scroller)).toBe(true)
        await openTopTab(names[0])
        await expect(activeTopTab()).toBeDisplayedInViewport()
    })

    it('pins a tab and closes the other tabs from the right-click menu', async () => {
        const titles = () => $('main').$$('div[role="tab"]').map((tab) => tab.getText())
        const choose = async (title: string, item: string) => {
            const [tab] = await $('main').$$('div[role="tab"]').filter(async (candidate) => (await candidate.getText()) === title)
            await tab.click({ button: 'right' })
            await $('[data-testid="tab-menu"]').$(`button*=${item}`).click()
            await expect($('[data-testid="tab-menu"]')).not.toBeExisting()
        }
        const [original] = await titles()
        for (const name of ['first', 'second']) {
            await newQuery()
            await runQuery('SELECT firstname FROM normal ORDER BY firstname', name)
            await expectTable({ columns: ['firstname'], rows: [['Har'], ['Joy']] })
        }

        await choose('second', 'Pin tab')
        expect(await titles()).toEqual(['second', original, 'first'])
        await expect(activeTopTab().$('[data-testid="tab-unpin"]')).toBeDisplayed()
        await expect(activeTopTab().$('[data-testid="tab-close"]')).not.toBeExisting()

        await choose('first', 'Close other tabs')
        expect(await titles()).toEqual(['second', 'first'])
        await expect(activeTopTab()).toHaveText('first')

        await newQuery()
        await focusEditor()
        await browser.keys('SELECT 1')
        await choose('first', 'Close all tabs')
        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Close 2 tabs?')
        await expect(dialog.$('p')).toHaveText('"New query" has SQL', { containing: true })
        await dialog.$('button=Cancel').click()
        expect(await titles()).toEqual(['second', 'first', 'New query'])

        await choose('first', 'Close all tabs')
        await $('dialog[open]').$('button=Discard and close').click()
        expect(await titles()).toEqual(['second'])

        await choose('second', 'Unpin tab')
        await expect(activeTopTab().$('[data-testid="tab-close"]')).toBeDisplayed()
    })

    it('reorders query tabs and result tabs by dragging them and keeps the selected tab', async () => {
        const tabsIn = (pane: string) => $(pane).$$('div[role="tab"]')
        const titles = (pane: string) => tabsIn(pane).map((tab) => tab.getText())
        // WebDriver can't start a native HTML drag, so dispatch the drag events in the page.
        const drag = async (pane: string, from: string, to: string) => {
            const [source] = await tabsIn(pane).filter(async (tab) => (await tab.getText()) === from)
            const [target] = await tabsIn(pane).filter(async (tab) => (await tab.getText()) === to)
            await browser.execute((source, target) => {
                const dataTransfer = new DataTransfer()
                const rect = target.getBoundingClientRect()
                const at = { bubbles: true, cancelable: true, dataTransfer, clientX: rect.left + 2, clientY: rect.top + rect.height / 2 }
                source.dispatchEvent(new DragEvent('dragstart', at))
                target.dispatchEvent(new DragEvent('dragover', at))
                target.dispatchEvent(new DragEvent('drop', at))
                source.dispatchEvent(new DragEvent('dragend', at))
            }, await source, await target)
        }
        const [original] = await titles('main')
        for (const name of ['first', 'second']) {
            await newQuery()
            await runQuery('SELECT firstname FROM normal ORDER BY firstname', name)
            await expectTable({ columns: ['firstname'], rows: [['Har'], ['Joy']] })
        }

        await expect(activeTopTab()).toHaveText('second')
        await drag('main', 'first', original)
        expect(await titles('main')).toEqual(['first', original, 'second'])
        await expect(activeTopTab()).toHaveText('second')
        await drag('main', 'second', 'first')
        expect(await titles('main')).toEqual(['second', 'first', original])
        await expect(activeTopTab()).toHaveText('second')

        const activeBottomTab = () => $('section.pane-bottom').$('div[role="tab"].tab-active')
        const bottom = await titles('section.pane-bottom')
        const active = await activeBottomTab().getText()
        const moved = bottom.find((title) => title !== active && title !== bottom[0])!
        await drag('section.pane-bottom', moved, bottom[0])
        expect(await titles('section.pane-bottom')).toEqual([moved, ...bottom.filter((title) => title !== moved)])
        await expect(activeBottomTab()).toHaveText(active)
    })

    it('shows where a dragged tab will land before the first tab and after the last tab', async () => {
        for (const name of ['first', 'second']) {
            await newQuery()
            await runQuery('SELECT firstname FROM normal ORDER BY firstname', name)
            await expectTable({ columns: ['firstname'], rows: [['Har'], ['Joy']] })
        }
        for (const pane of ['main', 'section.pane-bottom']) {
            const indicators = await browser.execute(async (tablist) => {
                const tabs = [...tablist.querySelectorAll('[role="tab"]')]
                const bar = tablist.parentElement!
                const dataTransfer = new DataTransfer()
                const over = async (element: Element, clientX: number) => {
                    const rect = element.getBoundingClientRect()
                    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientX, clientY: rect.top + rect.height / 2 }))
                    await new Promise((resolve) => setTimeout(resolve))
                }
                const marked = () => tabs.map((tab) => [tab.classList.contains('tab-drop-before'), tab.classList.contains('tab-drop-after')])
                tabs[1].dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }))
                await over(tabs[0], tabs[0].getBoundingClientRect().left + 2)
                const first = marked()
                await over(bar, bar.getBoundingClientRect().right - 2)
                const last = marked()
                tabs[1].dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }))
                return { count: tabs.length, first, last }
            }, await $(pane).$('[role="tablist"]'))
            const none = Array.from({ length: indicators.count }, () => [false, false])
            expect(indicators.first).toEqual(none.map((marks, index) => (index === 0 ? [true, false] : marks)))
            expect(indicators.last).toEqual(none.map((marks, index) => (index === indicators.count - 1 ? [false, true] : marks)))
        }
    })

    it('opens the right-click menu of a result tab inside the window and closes it on Escape', async () => {
        await $('section.pane-bottom').$$('div[role="tab"]')[0].click({ button: 'right' })
        const menu = $('[data-testid="tab-menu"]')
        await expect(menu).toBeDisplayedInViewport()
        const fits = await browser.execute((element) => {
            const rect = element.getBoundingClientRect()
            return rect.top >= 0 && rect.left >= 0 && rect.bottom <= window.innerHeight && rect.right <= window.innerWidth
        }, await menu)
        expect(fits).toBe(true)
        await browser.keys(Key.Escape)
        await expect(menu).not.toBeExisting()
    })

    it('rejects a name that is already taken', async () => {
        await newQuery()
        await focusEditor()
        await browser.keys('SELECT 1 AS one')
        await queryTab().$('button=Run').click()
        const dialog = $('dialog[open]')
        await dialog.$('input').setValue('normal')
        await dialog.$('button=Run').click()
        await expect(dialog).toHaveText(expect.stringContaining('"normal" is already taken.'))

        await dialog.$('button=Cancel').click()
        await expect(dialog).not.toBeExisting()
        expect(await queryName()).toBe('New query')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })
    })

    it('focuses the editor when a query tab opens', async () => {
        const name = await queryName()
        const editorFocused = () => browser.execute(() => document.activeElement?.classList.contains('cm-content') ?? false)

        await newQuery()
        await browser.waitUntil(editorFocused, { timeoutMsg: 'The new query editor was not focused' })

        await $('aside').$(`span=${name}`).click()
        await expect(activeTopTab()).toHaveText(name)
        await browser.waitUntil(editorFocused, { timeoutMsg: 'The opened query editor was not focused' })

        await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur())
        expect(await editorFocused()).toBe(false)
        await openTopTab('New query')
        await browser.waitUntil(editorFocused, { timeoutMsg: 'The clicked query editor was not focused' })
    })

    it('shows one line of a query error and the full error in a dialog', async () => {
        await runQuery('SELECT * FROM missing_table')
        const error = queryTab().$('pre.text-error')
        await expect(error).toHaveText(expect.stringContaining('missing_table'))
        expect(await error.getText()).not.toContain('\n')

        await queryTab().$('[data-testid="query-error-more"]').click()
        const dialog = $('[data-testid="query-error-dialog"]')
        await expect(dialog).toBeDisplayed()
        const full = String(await dialog.$('textarea.text-error').getValue())
        expect(full).toContain(await error.getText())
        expect(full).toContain('\n')
        expect(full).not.toContain('Error invoking remote method')

        await dialog.$('button=Close').click()
        await expect(dialog).not.toBeExisting()
    })

    it('exports to CSV', async () => {
        expect(await exportCsv(await queryName(), 'No filters or sorts', 2)).toBe(
            'firstname,email,email_length\n' +
            'Joy,another@yopmail.com,19\n' +
            'Har,"Har""quote""someone@yopmail.com",29\n'
        )
    })

    it('exports to CSV in the sorted order', async () => {
        await clickSort('email_length')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })
        await clickSort('email_length')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })

        expect(await exportCsv(await queryName(), '1 sort applied', 2)).toBe(
            'firstname,email,email_length\n' +
            'Har,"Har""quote""someone@yopmail.com",29\n' +
            'Joy,another@yopmail.com,19\n'
        )
    })

    it('exports only the filtered rows to CSV', async () => {
        await applyFilter('firstname', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        expect(await exportCsv(await queryName(), '1 filter applied', 1)).toBe(
            'firstname,email,email_length\n' +
            'Joy,another@yopmail.com,19\n'
        )
    })
})
