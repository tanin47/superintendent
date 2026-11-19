import fs from 'node:fs'
import { $, browser, expect } from '@wdio/globals'
import { expectTable } from '../pageobjects/workspace.ts'
import { addPostgres, CONNECTION, databaseItem, openDatabaseMenu, openDatabaseTable, restartWithoutDatabases, withPostgres } from '../pageobjects/postgres.ts'
import { databasesFile } from '../paths.ts'

const DATABASE = 'saved_pg'

describe('Saved databases', () => {
    beforeEach(async () => {
        await withPostgres(async (client) => {
            await client.query('DROP TABLE IF EXISTS pets')
            await client.query('CREATE TABLE pets (id integer PRIMARY KEY, name text)')
            await client.query(`INSERT INTO pets VALUES (1, 'Rex'), (2, 'Tom')`)
        })
    })

    afterEach(async () => {
        await restartWithoutDatabases()
    })

    afterAll(async () => {
        await withPostgres((client) => client.query('DROP TABLE IF EXISTS pets'))
    })

    it('reconnects to a saved database when the app opens', async () => {
        await addPostgres(DATABASE)
        await browser.waitUntil(() => fs.existsSync(databasesFile()))

        const saved = fs.readFileSync(databasesFile(), 'utf8')
        expect(saved).toContain(DATABASE)
        expect(saved).toContain('encryptedPassword')
        expect(saved).not.toContain(`"password": "${CONNECTION.password}"`)

        await browser.reloadSession()

        await expect(databaseItem(DATABASE)).toBeDisplayed()
        await openDatabaseTable(DATABASE, 'pets')
        await expectTable({ columns: ['id', 'name'], rows: [['1', 'Rex'], ['2', 'Tom']] })
    })

    it('forgets a database after it is removed', async () => {
        await addPostgres(DATABASE)
        await browser.waitUntil(() => fs.existsSync(databasesFile()))

        await openDatabaseMenu(DATABASE)
        await $('button=Remove').click()
        await expect(databaseItem(DATABASE)).not.toBeExisting()
        await browser.waitUntil(() => !fs.readFileSync(databasesFile(), 'utf8').includes(DATABASE))

        await browser.reloadSession()
        await expect($('button[title="Add database"]')).toBeDisplayed()
        await expect(databaseItem(DATABASE)).not.toBeExisting()
    })
})
