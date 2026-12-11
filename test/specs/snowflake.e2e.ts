import { $, expect } from '@wdio/globals'
import {
    applyFilter,
    clickSort,
    expectTable,
    exportCsv,
    newQuery,
    openFilter,
    queryTab,
    resultTab,
    runQuery,
    restartFresh,
} from '../pageobjects/workspace.ts'
import { chooseQuerySource, openDatabaseTable } from '../pageobjects/postgres.ts'
import { addSnowflake, seedSnowflake, writeKeyPair } from '../pageobjects/snowflake.ts'

const DATABASE = 'test_sf'
const COLUMNS = ['ID', 'NAME', 'EMAIL', 'ACTIVE', 'JOINED_AT']
const HAR = ['1', 'Har', 'har@example.com', 'true', '2024-01-15T10:30:00.000Z']
const JOY = ['2', 'Joy', 'joy@example.com', 'false', '2024-02-20T08:00:00.000Z']
const ANN = ['3', 'Ann', null, 'true', '2024-03-01T00:00:00.000Z']

const SEED = [
    `CREATE TABLE USERS (ID INTEGER, NAME VARCHAR, EMAIL VARCHAR, ACTIVE BOOLEAN, JOINED_AT TIMESTAMP)`,
    `INSERT INTO USERS VALUES
        (1, 'Har', 'har@example.com', true, '2024-01-15 10:30:00'),
        (2, 'Joy', 'joy@example.com', false, '2024-02-20 08:00:00'),
        (3, 'Ann', NULL, true, '2024-03-01 00:00:00')`,
    `CREATE VIEW ACTIVE_USERS AS SELECT NAME FROM USERS WHERE ACTIVE ORDER BY ID`,
    `CREATE SCHEMA SALES`,
    `CREATE TABLE SALES.ORDERS (ID INTEGER, AMOUNT DECIMAL(10, 2))`,
    `INSERT INTO SALES.ORDERS VALUES (1, 12.50), (2, 7.25)`,
]

describe('Snowflake', () => {
    beforeEach(async () => {
        await seedSnowflake(SEED)
        await addSnowflake(DATABASE)
        await expect($('dialog[open]')).not.toBeExisting()
        await openDatabaseTable(DATABASE, 'USERS')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    it('says editing is not supported', async () => {
        const edit = resultTab().$('[data-testid="result-edit"]')
        await expect(edit).toBeDisabled()
        await expect(edit.parentElement()).toHaveAttribute('data-tip', "Editing isn't supported for Snowflake.")

        await chooseQuerySource(DATABASE)
        await runQuery('SELECT NAME FROM USERS ORDER BY ID')
        await expectTable({ columns: ['NAME'], rows: [['Har'], ['Joy'], ['Ann']] })
        await expect(resultTab().$('[data-testid="result-edit"]').parentElement()).toHaveAttribute('data-tip', "Editing isn't supported for Snowflake.")
    })

    it('sorts and filters a table', async () => {
        await clickSort('NAME')
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
        await clickSort('NAME')
        await clickSort('NAME')

        await openFilter('ID')
        await $('dialog[open] select').selectByVisibleText('>')
        await $('dialog[open] input[type="number"]').setValue('1')
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: COLUMNS, rows: [JOY, ANN] })
    })

    it('filters by a timestamp and a boolean', async () => {
        await openFilter('JOINED_AT')
        await $('dialog[open] select').selectByVisibleText('>=')
        await $('dialog[open] input[type="datetime-local"]').setValue('2024-02-01T00:00')
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: COLUMNS, rows: [JOY, ANN] })

        await openFilter('ACTIVE')
        await $('dialog[open]').$('label=The value is true').click()
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: COLUMNS, rows: [ANN] })
    })

    it('opens a view and a table in another schema', async () => {
        await openDatabaseTable(DATABASE, 'ACTIVE_USERS')
        await expectTable({ columns: ['NAME'], rows: [['Har'], ['Ann']] })

        await openDatabaseTable(DATABASE, 'SALES.ORDERS')
        await expectTable({ columns: ['ID', 'AMOUNT'], rows: [['1', '12.50'], ['2', '7.25']] })
    })

    it('runs a query and filters a computed column as a number', async () => {
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT NAME, ID * 5 AS POINTS FROM USERS ORDER BY ID')
        await expectTable({ columns: ['NAME', 'POINTS'], rows: [['Har', '5'], ['Joy', '10'], ['Ann', '15']] })

        await openFilter('POINTS')
        await $('dialog[open] select').selectByVisibleText('>')
        await $('dialog[open] input[type="number"]').setValue('9')
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: ['NAME', 'POINTS'], rows: [['Joy', '10'], ['Ann', '15']] })
    })

    it('shows dates, times, and decimals', async () => {
        await chooseQuerySource(DATABASE)
        await runQuery("SELECT DATE '2024-03-01' AS D, TIME '13:45:30.5' AS T, CAST(12.5 AS DECIMAL(10, 2)) AS AMOUNT")
        await expectTable({ columns: ['D', 'T', 'AMOUNT'], rows: [['2024-03-01T00:00:00.000Z', '13:45:30.5', '12.50']] })
    })

    it('shows the error of a failed query', async () => {
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT NOPE FROM USERS')
        await expect(queryTab().$('pre.text-error')).toHaveText(expect.stringContaining('SQL compilation error'))
    })

    it('exports the filtered rows to CSV', async () => {
        await applyFilter('NAME', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        expect(await exportCsv('USERS', '1 filter applied', 1)).toBe(
            'ID,NAME,EMAIL,ACTIVE,JOINED_AT\n' +
            '2,Joy,joy@example.com,false,2024-02-20 08:00:00\n'
        )
    })

    it('downloads a table to the Workspace and queries it there', async () => {
        await resultTab().$('[data-testid="result-download"]').click()
        const dialog = $('dialog[open]')
        await dialog.$('button=Download').click()
        await expect(dialog).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })

        await newQuery()
        await runQuery('SELECT NAME FROM USERS WHERE ACTIVE ORDER BY NAME')
        await expectTable({ columns: ['NAME'], rows: [['Ann'], ['Har']] })
    })
})

describe('Snowflake connection', () => {
    beforeEach(async () => {
        await seedSnowflake(SEED)
    })

    afterEach(async () => {
        await restartFresh()
    })

    it('explains when the access token is wrong', async () => {
        await addSnowflake(DATABASE, { token: 'wrong' })
        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('Programmatic access token is invalid.'))
    })

    it('connects with a key pair', async () => {
        await addSnowflake(DATABASE, { keyFile: writeKeyPair() })
        await expect($('dialog[open]')).not.toBeExisting()
        await openDatabaseTable(DATABASE, 'USERS')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('connects with a key pair encrypted with an empty passphrase', async () => {
        await addSnowflake(DATABASE, { keyFile: writeKeyPair(''), passphrase: '' })
        await expect($('dialog[open]')).not.toBeExisting()
        await openDatabaseTable(DATABASE, 'USERS')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('explains when the passphrase of the key is wrong', async () => {
        await addSnowflake(DATABASE, { keyFile: writeKeyPair(), passphrase: 'wrong' })
        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('Couldn\'t decrypt the private key. Check its passphrase.'))
    })

    it('asks for the passphrase of an encrypted key', async () => {
        await addSnowflake(DATABASE, { keyFile: writeKeyPair(), passphrase: '' })
        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('The private key is encrypted. Enter its passphrase.'))
    })
})
