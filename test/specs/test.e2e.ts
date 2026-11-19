import { $, $$, browser, expect } from '@wdio/globals'
import path from 'node:path'

type ImportOptions = { delimiter?: string; withHeader?: boolean }
type Table = { columns: string[]; rows: (string | null)[][] }

async function importCsv(file: string, { delimiter, withHeader = true }: ImportOptions = {}): Promise<void> {
    await $('input[type="file"][accept=".csv,text/csv"]').addValue(path.resolve('test/csvs', file))

    const dialog = $('dialog[open]')
    await expect(dialog.$('h3')).toHaveText('Import CSV files')
    if (!withHeader) await dialog.$('label=Without header').click()
    if (delimiter) await dialog.$('select.select-sm').selectByVisibleText(delimiter)
    await dialog.$('button=Import').click()
    await expect(dialog).not.toBeDisplayed()
}

async function readTable(): Promise<Table> {
    const columns = await $$('[data-testid="result-column"]').map((column) => column.getText())
    const rows = await $$('[data-testid="result-row"]').map((row) =>
        row.$$('[data-testid="result-cell"]').map(async (cell) =>
            (await cell.$$('span=NULL').length) > 0 ? null : String(await cell.getProperty('textContent'))
        )
    )
    return { columns, rows }
}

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
        await browser.reloadSession()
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

    it('import: normal.csv', async () => {
        await expectImported('normal.csv', {}, { columns: QUOTE_HEADER, rows: quoteRows(',') })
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

    it('import: semicolon.csv', async () => {
        await expectImported('semicolon.csv', { delimiter: 'Semicolon (;)' }, { columns: QUOTE_HEADER, rows: quoteRows(';') })
    })

    it('import: tab.tsv', async () => {
        await expectImported('tab.tsv', { delimiter: 'Tab' }, { columns: QUOTE_HEADER, rows: quoteRows('\t') })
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
})
