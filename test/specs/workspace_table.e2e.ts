import { $, expect } from '@wdio/globals'
import { applyFilter, clearFilter, clickCell, clickDeleteRow, clickSort, deleteRow, expectTable, exportCsv, importCsv, openInsertRow, pinnedWarning, projectDirty, restartApp, resultTab, rowDeleteButton, setInsertMode, setInsertValue, submitInsertRow } from '../pageobjects/workspace.ts'

const COLUMNS = ['firstname', 'last_quote_name', 'email']
const HAR = ['Har', 'Wat', 'Har"quote"someone@yopmail.com']
const JOY = ['Joy', 'something,another', 'another@yopmail.com']

describe('Workspace table', () => {
    beforeEach(async () => {
        await importCsv('normal.csv')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })
    })

    afterEach(async () => {
        await restartApp()
    })

    it('sorts a column ascending, descending, then back to unsorted', async () => {
        await clickSort('firstname')
        await expect(resultTab().$('i.ph-sort-ascending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })

        await clickSort('firstname')
        await expect(resultTab().$('i.ph-sort-descending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })

        await clickSort('firstname')
        await expect(resultTab().$('i.ph-sort-descending')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })
    })

    it('filters a column and clears the filter', async () => {
        await applyFilter('firstname', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        await clearFilter('firstname')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })
    })

    it('edits a cell', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'email')

        await expect($('dialog[open] h3')).toHaveText('Edit email')
        const textarea = $('dialog[open] textarea')
        await expect(textarea).toHaveValue('Har"quote"someone@yopmail.com')
        await textarea.setValue('har@example.com')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [['Har', 'Wat', 'har@example.com'], JOY] })

        await clickCell(1, 'last_quote_name')
        await $('dialog[open]').$('label=NULL').click()
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [['Har', 'Wat', 'har@example.com'], ['Joy', null, 'another@yopmail.com']] })

        await resultTab().$('[data-testid="result-done-editing"]').click()
        await expect(resultTab().$('[data-testid="result-edit"]')).toBeDisplayed()
    })

    it('deletes rows one at a time', async () => {
        await resultTab().$$('[data-testid="result-row-number"]')[0].moveTo()
        await expect(rowDeleteButton(0)).not.toBeExisting()

        await resultTab().$('[data-testid="result-edit"]').click()
        await deleteRow(0)
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [JOY] })
        await expect(projectDirty()).toBeExisting()

        await deleteRow(0)
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [] })
    })

    it('keeps the row when the delete is canceled', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickDeleteRow(1)
        await $('dialog[open]').$('button=Cancel').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })
    })

    it('adds a row pinned at the top until the table is reloaded', async () => {
        await expect(resultTab().$('[data-testid="result-add-row"]')).not.toBeExisting()

        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('normal')
        await setInsertValue('firstname', 'Ann')
        await setInsertValue('email', 'ann@example.com')
        await submitInsertRow()
        await expect($('dialog[open]')).not.toBeExisting()

        const ANN = ['Ann', null, 'ann@example.com']
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
        await expect(pinnedWarning()).toHaveText(expect.stringContaining('1 new row pinned at the top'))
        await expect(projectDirty()).toBeExisting()

        await pinnedWarning().$('button=Reload').click()
        await expect(pinnedWarning()).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('deletes a row that was just added', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('normal')
        await setInsertValue('firstname', 'Ann')
        await submitInsertRow()
        await expectTable({ columns: COLUMNS, rows: [['Ann', null, null], HAR, JOY] })

        await deleteRow(0)
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })
        await expect(pinnedWarning()).not.toBeExisting()
    })

    it('fills a timestamp with the current time', async () => {
        await importCsv('dates.csv')
        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('dates')
        await setInsertMode('date1', 'Now')
        const before = Date.now()
        await submitInsertRow()
        await expect($('dialog[open]')).not.toBeExisting()

        const cell = await resultTab().$$('[data-testid="result-row"]')[0].$$('[data-testid="result-cell"]')[0]
        const inserted = Date.parse(String(await cell.getProperty('textContent')))
        expect(Math.abs(inserted - before)).toBeLessThan(60_000)
    })

    it('clears the selection when editing starts', async () => {
        const rowNumbers = resultTab().$$('[data-testid="result-row-number"]')
        await rowNumbers[0].click()
        await expect(rowNumbers[0]).toHaveAttribute('data-selected')

        await resultTab().$('[data-testid="result-edit"]').click()
        await expect(rowNumbers[0]).not.toHaveAttribute('data-selected')

        await resultTab().$('[data-testid="result-done-editing"]').click()
        await expect(rowNumbers[0]).not.toHaveAttribute('data-selected')
    })

    it('exports to CSV', async () => {
        expect(await exportCsv('normal', 'No filters or sorts', 2)).toBe(
            'firstname,last_quote_name,email\n' +
            'Har,Wat,"Har""quote""someone@yopmail.com"\n' +
            'Joy,"something,another",another@yopmail.com\n'
        )
    })

    it('exports to CSV with another delimiter', async () => {
        expect(await exportCsv('normal', 'No filters or sorts', 2, 'Semicolon (;)')).toBe(
            'firstname;last_quote_name;email\n' +
            'Har;Wat;"Har""quote""someone@yopmail.com"\n' +
            'Joy;something,another;another@yopmail.com\n'
        )
    })

    it('exports to CSV in the sorted order', async () => {
        await clickSort('firstname')
        await clickSort('firstname')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR] })

        expect(await exportCsv('normal', '1 sort applied', 2)).toBe(
            'firstname,last_quote_name,email\n' +
            'Joy,"something,another",another@yopmail.com\n' +
            'Har,Wat,"Har""quote""someone@yopmail.com"\n'
        )
    })

    it('exports only the filtered rows to CSV', async () => {
        await applyFilter('firstname', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        expect(await exportCsv('normal', '1 filter applied', 1)).toBe(
            'firstname,last_quote_name,email\n' +
            'Joy,"something,another",another@yopmail.com\n'
        )
    })
})
