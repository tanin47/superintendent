import fs from 'node:fs'
import path from 'node:path'
import { $, browser, expect } from '@wdio/globals'
import { clickOpenProject, expectTable, projectDirty, projectName, restartFresh, saveProject } from '../pageobjects/workspace.ts'
import { addPostgres, CONNECTION, databaseItem, editConnection, field, openDatabaseMenu, openDatabaseTable, withPostgres } from '../pageobjects/postgres.ts'
import { readMachineFile, readProjectManifest } from '../pageobjects/project.ts'
import { databasesFile, machineFile } from '../paths.ts'

const DATABASE = 'saved_pg'
const PETS = { columns: ['id', 'name'], rows: [['1', 'Rex'], ['2', 'Tom']] }

function databaseError() {
    return databaseItem(DATABASE).$('[data-testid="database-error"]')
}

describe('Project databases', () => {
    beforeEach(async () => {
        await withPostgres(async (client) => {
            await client.query('DROP TABLE IF EXISTS pets')
            await client.query('CREATE TABLE pets (id integer PRIMARY KEY, name text)')
            await client.query(`INSERT INTO pets VALUES (1, 'Rex'), (2, 'Tom')`)
        })
    })

    afterEach(async () => {
        await restartFresh()
    })

    afterAll(async () => {
        await withPostgres((client) => client.query('DROP TABLE IF EXISTS pets'))
    })

    it('saves the database in the project without its password', async () => {
        await addPostgres(DATABASE)
        await expect(projectDirty()).toBeDisplayed()
        await saveProject()

        const manifest = await readProjectManifest()
        expect(manifest.databases.map((database: { name: string }) => database.name)).toEqual([DATABASE])
        const { password, ...connection } = CONNECTION
        expect(manifest.databases[0].connection).toEqual({ ...connection, ssl: 'disable' })

        const machine = readMachineFile()
        expect(machine).toContain(manifest.databases[0].id)
        expect(machine).toContain('encryptedPassword')
        expect(machine).not.toContain(`"password": "${CONNECTION.password}"`)
    })

    it('reopens the last project with its databases when the app opens', async () => {
        await addPostgres(DATABASE)
        await saveProject()

        await browser.reloadSession()

        await expect(projectName()).toHaveText('TEST')
        await expect(projectDirty()).not.toBeExisting()
        await openDatabaseTable(DATABASE, 'pets')
        await expectTable(PETS)
    })

    it('forgets a database after it is removed and the project is saved', async () => {
        await addPostgres(DATABASE)
        await saveProject()

        await openDatabaseMenu(DATABASE)
        await $('button=Remove').click()
        await expect(databaseItem(DATABASE)).not.toBeExisting()
        await expect(projectDirty()).toBeDisplayed()
        await saveProject()

        await browser.reloadSession()
        await expect(projectName()).toHaveText('TEST')
        await expect($('button[title="Add database"]')).toBeDisplayed()
        await expect(databaseItem(DATABASE)).not.toBeExisting()
    })

    it('asks for the password again on another computer', async () => {
        await addPostgres(DATABASE)
        await saveProject()

        fs.rmSync(machineFile(), { force: true })
        await browser.reloadSession()
        await expect(projectName()).toHaveText('UNTITLED')
        await clickOpenProject()
        await expect(projectName()).toHaveText('TEST')

        await expect(databaseError()).toBeExisting()
        await expect(databaseError()).toHaveAttribute('data-tip', expect.stringContaining('Edit the database to fix its connection.'))

        await editConnection(DATABASE)
        await expect(field('Password').$('input')).toHaveValue('')
        await field('Password').$('input').setValue(CONNECTION.password)
        await $('dialog[open]').$('button=Save').click()
        await expect($('dialog[open]')).not.toBeExisting()

        await expect(databaseError()).not.toBeExisting()
        await openDatabaseTable(DATABASE, 'pets')
        await expectTable(PETS)
        await browser.waitUntil(() => readMachineFile().includes('encryptedPassword'))
    })

    it('brings in the databases saved before projects', async () => {
        fs.mkdirSync(path.dirname(databasesFile()), { recursive: true })
        fs.writeFileSync(databasesFile(), JSON.stringify({
            version: 1,
            databases: [{ name: DATABASE, engine: 'postgresql', hue: 250, connection: { ...CONNECTION, ssl: 'disable' } }],
        }))
        await browser.reloadSession()

        await expect(projectName()).toHaveText('UNTITLED')
        await expect(projectDirty()).not.toBeExisting()
        await openDatabaseTable(DATABASE, 'pets')
        await expectTable(PETS)

        await saveProject()
        expect((await readProjectManifest()).databases.map((database: { name: string }) => database.name)).toEqual([DATABASE])
    })
})
