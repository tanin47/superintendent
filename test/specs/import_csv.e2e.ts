import { $, $$, expect } from '@wdio/globals'
import path from 'node:path'
import { CSV_DIR } from '../paths.ts'
import { expectTable, importCsv, readTable, restartApp, runQuery, type ImportOptions, type Table } from '../pageobjects/workspace.ts'

async function expectImported(file: string, options: ImportOptions, expected: Table): Promise<void> {
    await importCsv(file, options)
    await expect($$('[data-testid="result-row"]')).toBeElementsArrayOfSize(expected.rows.length)
    expect(await readTable()).toEqual(expected)
}

const QUOTE_HEADER = ['firstname', 'last_quote_name', 'email']

function quoteRows(delimiter: string): string[][] {
    return [
        ['Har', 'Wat', 'Har"quote"someone@yopmail.com'],
        ['Joy', `something${delimiter}another`, 'another@yopmail.com'],
    ]
}

describe('Import CSV', () => {
    afterEach(async () => {
        await restartApp()
    })

    it('import: bom.csv', async () => {
        await expectImported('bom.csv', {}, {
            columns: ['bom_column_1', 'rowid_1'],
            rows: [['value1', '123']],
        })
    })

    it('import: colon.csv', async () => {
        await expectImported('colon.csv', { delimiter: 'Colon (:)' }, { columns: QUOTE_HEADER, rows: quoteRows(':') })
    })

    it('import: dates.csv', async () => {
        await expectImported('dates.csv', {}, {
            columns: Array.from({ length: 20 }, (_, i) => `date${i + 1}`),
            rows: [[
                '2024-02-01T11:22:33.000Z',
                '2024-02-01T11:22:00.000Z',
                '1-Feb-2024',
                '2024-02-01T00:00:00.000Z',
                '01-Feb-2024',
                '2024-02-01T00:00:00.000Z',
                '01-February-2024',
                '01-February-24',
                '2024-02-01T00:00:00.000Z',
                '1 Feb 2024',
                '2024-02-01T00:00:00.000Z',
                '01 Feb 2024',
                'Feb 1, 2024',
                'February 1, 2024',
                'Feb 01, 2024',
                'February 01, 2024',
                '2024-02-01T00:00:00.000Z',
                'February 01, 24',
                '2024-02-01T00:00:00.000Z',
                'February 1, 24',
            ]],
        })
    })

    it('import: dup_column.csv', async () => {
        await expectImported('dup_column.csv', {}, {
            columns: ['name', 'Name_1'],
            rows: [['john', 'doe, do']],
        })
    })

    it('import: empty_header.csv', async () => {
        await expectImported('empty_header.csv', {}, {
            columns: ['empty', 'name', 'something'],
            rows: [['row', 'tanin', 'nothing']],
        })
    })

    it('import: escape_by_double.csv', async () => {
        await expectImported('escape_by_double.csv', {}, {
            columns: ['id', 'description', 'is_enabled'],
            rows: [
                ['1', 'wall', 'false'],
                ['2', 'room door 4", green', 'true'],
                ['3', 'shelf', 'false'],
            ],
        })
    })

    it('import: hugeint.csv', async () => {
        await expectImported('hugeint.csv', {}, {
            columns: ['name', 'number'],
            rows: [
                ['tanin', '170141183460469231731687303715884105627'],
                ['test', '160141183460469231731687303715884105717'],
            ],
        })
    })

    it("import: it's quoted.csv", async () => {
        await expectImported("it's quoted.csv", {}, { columns: ['name', 'amount'], rows: [['john', '12']] })
    })

    it('import: mixed_line_endings.csv', async () => {
        await expectImported('mixed_line_endings.csv', {}, {
            columns: ['id', 'day'],
            rows: [
                ['1', '2024-02-01T00:00:00.000Z'],
                ['2', '2024-02-02T00:00:00.000Z'],
                ['3', '2024-02-03T00:00:00.000Z'],
            ],
        })
    })

    it('import: normal.csv', async () => {
        await expectImported('normal.csv', {}, { columns: QUOTE_HEADER, rows: quoteRows(',') })
    })

    it('import: types.parquet', async () => {
        await expectImported('types.parquet', {}, {
            columns: ['tiny', 'int', 'big', 'flt', 'dec', 'dbl', 'bool', 'text', 'day', 'ts_ms', 'ts_tz', 'list', 'struct', 'blob', 'rowid_2', 'super_id'],
            rows: [
                ['1', '10', '100', '1.5', '2.25', '3.5', 'true', 'alpha', '2024-02-01T00:00:00.000Z', '2024-02-01T11:22:33.000Z', '2024-02-01T11:22:33.000Z', '1,2', "{'a': 1}", 'ab', '7', '8'],
                [null, null, null, null, null, null, 'false', null, null, null, null, null, null, null, null, null],
            ],
        })
    })

    it('import: null_padding_quote_new_line.csv', async () => {
        await expectImported('null_padding_quote_new_line.csv', {}, {
            columns: ['name', 'address', 'something'],
            rows: [
                ['tanin', 'multi\nline', 'yoyo'],
                ['yes', 'no', null],
                ['well', null, null],
            ],
        })
    })

    it('import: pipe.psv', async () => {
        await expectImported('pipe.psv', { delimiter: 'Pipe (|)' }, { columns: QUOTE_HEADER, rows: quoteRows('|') })
    })

    it('import: quote.csv', async () => {
        await expectImported('quote.csv', {}, {
            columns: ['first_name', 'last_name', 'email'],
            rows: [
                ['john', 'doe, do', 'test@doe.com'],
                ['nanakorn, " tanin', ' somename ', 'some email'],
            ],
        })
    })

    it('detects the delimiter of quoted_semicolon.csv', async () => {
        await $('input[type="file"][accept=".csv,text/csv,.parquet"]').addValue(path.join(CSV_DIR, 'quoted_semicolon.csv'))
        const dialog = $('dialog[open]')
        await expect(dialog.$('select.select-sm')).toHaveValue(';')
        await dialog.$('button=Import').click()
        await expect(dialog).not.toBeDisplayed()
        expect(await readTable()).toEqual({ columns: ['name', 'email'], rows: [['john', 'john@example.com']] })
    })

    it('explains a delimiter that does not match quoted_semicolon.csv', async () => {
        await $('input[type="file"][accept=".csv,text/csv,.parquet"]').addValue(path.join(CSV_DIR, 'quoted_semicolon.csv'))
        const dialog = $('dialog[open]')
        await expect(dialog.$('select.select-sm')).toHaveValue(';')
        await dialog.$('select.select-sm').selectByVisibleText('Comma (,)')
        await dialog.$('button=Import').click()
        await expect(dialog.$('textarea.text-error')).toHaveValue(expect.stringContaining(
            "Couldn't read the first line of the file with the delimiter Comma (,). The file may use a different delimiter, so try another one."
        ))
    })

    it('reports an import error from the import dialog', async () => {
        await $('input[type="file"][accept=".csv,text/csv,.parquet"]').addValue(path.join(CSV_DIR, 'quoted_semicolon.csv'))
        const dialog = await $('dialog[open]')
        await dialog.$('select.select-sm').selectByVisibleText('Comma (,)')
        await dialog.$('button=Import').click()
        await dialog.$('[data-testid="report-error"]').click()
        const report = $('[data-testid="report-dialog"]')
        await expect(report.$('textarea.text-error')).toHaveValue(expect.stringContaining("Couldn't read the first line of the file"))
        await report.$('[data-testid="report-email"]').setValue('someone@example.com')
        await report.$('button=Send').click()
        await expect(report.$('[data-testid="report-sent"]')).toBeDisplayed()
        await report.$('button=Close').click()
        await expect(report).not.toBeExisting()
        await expect(dialog).toBeDisplayed()
        await expect(dialog.$('textarea.text-error')).toBeDisplayed()
    })

    it('import: semicolon.csv', async () => {
        await expectImported('semicolon.csv', { delimiter: 'Semicolon (;)' }, { columns: QUOTE_HEADER, rows: quoteRows(';') })
    })

    it('import: tab.tsv', async () => {
        await expectImported('tab.tsv', { delimiter: 'Tab' }, { columns: QUOTE_HEADER, rows: quoteRows('\t') })
    })

    it('import: thousands_separator.csv', async () => {
        await expectImported('thousands_separator.csv', {}, {
            columns: ['name', 'amount', 'price', 'count', 'code', 'note'],
            rows: [
                ['apple', '1234', '1234.5', '12', '1,2', 'a'],
                ['banana', '-12345678', '99.5', '3000', '12,34', 'b'],
                ['cherry', '7', '1000000.25', null, '5', 'c'],
            ],
        })
    })

    it('import: tilde_incomplete_line_no_header.csv', async () => {
        await expectImported('tilde_incomplete_line_no_header.csv', { delimiter: 'Tilde (~)', withHeader: false }, {
            columns: ['albatross', 'anhinga', 'auklet', 'avocet', 'bishop', 'bittern'],
            rows: [
                ['test', 'last', '1234', 'usa', '50', 'male'],
                ['test', 'last', '1234', 'usa', '50', null],
                ['test', 'last', '1234', 'usa', null, null],
                ['test', 'last', '1234', null, null, null],
                ['test', 'last', null, null, null, null],
                ['test', null, null, null, null, null],
                ['test', 'last', '1234', 'usa', '50', 'male'],
            ],
        })
    })

    it('import: unicode.csv', async () => {
        await expectImported('unicode.csv', {}, {
            columns: ['something', 'another', 'other'],
            rows: [['ก ไก่', 'ข ไข่', 'Neuchâteloise']],
        })
    })

    it('import: latin1.csv', async () => {
        await expectImported('latin1.csv', {}, { columns: ['name', 'city'], rows: [['José', 'München']] })
    })

    it('import: gb18030.csv', async () => {
        await expectImported('gb18030.csv', {}, { columns: ['name', 'city'], rows: [['张伟', '北京']] })
    })

    it('import: gb18030_late.csv with Chinese text after the first 64 KB', async () => {
        await importCsv('gb18030_late.csv', {})
        await runQuery("SELECT name, city FROM gb18030_late WHERE name <> 'Har'")
        await expectTable({ columns: ['name', 'city'], rows: [['张伟', '北京']] })
    })

    it('import: latin1_like_gb18030.csv as Latin-1', async () => {
        await expectImported('latin1_like_gb18030.csv', {}, { columns: ['name', 'city'], rows: [['Müller', 'Zürich']] })
    })

    it('import: utf16.csv', async () => {
        await expectImported('utf16.csv', {}, { columns: ['name', 'city'], rows: [['José', 'München']] })
    })

    it('explains that not_a_csv.csv is not a CSV', async () => {
        await $('input[type="file"][accept=".csv,text/csv,.parquet"]').addValue(path.join(CSV_DIR, 'not_a_csv.csv'))
        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Import files')
        await dialog.$('button=Import').click()
        await expect(dialog.$('textarea.text-error')).toHaveValue(expect.stringContaining(
            "This file isn't a CSV. It looks like a spreadsheet, a compressed file or another binary file. Save or export it as CSV, then import that file."
        ))
    })

    it('explains that a binary file without NUL bytes is not a CSV', async () => {
        await $('input[type="file"][accept=".csv,text/csv,.parquet"]').addValue(path.join(CSV_DIR, 'binary_no_nul.csv'))
        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Import files')
        await dialog.$('button=Import').click()
        await expect(dialog.$('textarea.text-error')).toHaveValue(expect.stringContaining(
            "This file isn't a CSV. It looks like a spreadsheet, a compressed file or another binary file. Save or export it as CSV, then import that file."
        ))
    })
})
