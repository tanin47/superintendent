import { $, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { applyFilter, clearFilter, clickCell, clickSort, deleteSelectedRows, expectTable, exportCsv, importCsv, resultTab, selectRows, workspaceDirty } from '../pageobjects/workspace.ts'

const COLUMNS = ['firstname', 'last_quote_name', 'email']
const HAR = ['Har', 'Wat', 'Har"quote"someone@yopmail.com']
const JOY = ['Joy', 'something,another', 'another@yopmail.com']

describe('Workspace table', () => {
    beforeEach(async () => {
        await importCsv('normal.csv')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })
    })

    afterEach(async () => {
        await browser.reloadSession()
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
        await resultTab().$('button=Edit').click()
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

        await resultTab().$('button=Done editing').click()
        await expect(resultTab().$('button=Edit')).toBeDisplayed()
    })

    it('deletes the selected row', async () => {
        await selectRows(0)
        await expect(resultTab().$('button*=Delete')).not.toBeExisting()

        await resultTab().$('button=Edit').click()
        await selectRows(0)
        await deleteSelectedRows('1 row')
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [JOY] })
        await expect(workspaceDirty()).toBeExisting()
    })

    it('deletes the selected rows with the Delete key', async () => {
        await resultTab().$('button=Edit').click()
        await selectRows(0, 1)
        await browser.keys(Key.Delete)
        await expect($('dialog[open] h3')).toHaveText('Delete 2 rows')
        await $('dialog[open]').$('button=Delete').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [] })
    })

    it('keeps the rows when the delete is canceled', async () => {
        await resultTab().$('button=Edit').click()
        await selectRows(1)
        await resultTab().$('button=Delete 1 row').click()
        await $('dialog[open]').$('button=Cancel').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY] })
    })

    it('exports to CSV', async () => {
        expect(await exportCsv('normal', 'No filters or sorts', 2)).toBe(
            'firstname,last_quote_name,email\n' +
            'Har,Wat,"Har""quote""someone@yopmail.com"\n' +
            'Joy,"something,another",another@yopmail.com\n'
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
