import { expect } from '@wdio/globals'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { callTool, closeDialog, connect, readToken, setEnabled } from '../pageobjects/mcp.ts'
import { addSqlServer, describeSqlServer, sqlServerBatch, sqlServerRows } from '../pageobjects/sqlserver.ts'
import { restartFresh } from '../pageobjects/workspace.ts'

const DATABASE = 'test_sqlserver'

describeSqlServer('MCP server with SQL Server', () => {
    let client: Client

    beforeAll(async () => {
        await sqlServerBatch(`
            DROP TABLE IF EXISTS mcp_sqlserver_rows, mcp_created;
            CREATE TABLE mcp_sqlserver_rows (id int PRIMARY KEY, name nvarchar(100) NOT NULL);
            INSERT INTO mcp_sqlserver_rows VALUES (1, 'Har'), (2, 'Joy');
        `)
        await sqlServerBatch(`
            CREATE OR ALTER FUNCTION dbo.mcp_shout(@name nvarchar(100)) RETURNS nvarchar(100) WITH INLINE = OFF AS
            BEGIN
                DECLARE @result nvarchar(100) = UPPER(@name);
                IF LEN(@result) > 2 SET @result = @result + '!';
                RETURN @result
            END
        `)
        await restartFresh()
        await addSqlServer(DATABASE)
        await setEnabled(true)
        const token = await readToken()
        await closeDialog()
        client = await connect(token)
    })

    afterAll(async () => {
        await client?.close()
        await setEnabled(false)
        await closeDialog()
        await restartFresh()
        await sqlServerBatch('DROP TABLE IF EXISTS mcp_sqlserver_rows, mcp_created; DROP FUNCTION IF EXISTS dbo.mcp_shout')
    })

    it('runs SELECT queries, including CTEs', async () => {
        const result = await callTool(client, 'run_query', { database: DATABASE, sql: 'WITH r AS (SELECT name FROM mcp_sqlserver_rows) SELECT name FROM r ORDER BY name' })
        expect(result.isError).toBe(false)
        expect(result.text).toContain('Har')
        expect(result.text).toContain('Joy')
    })

    it('runs a query that calls a scalar function', async () => {
        const result = await callTool(client, 'run_query', { database: DATABASE, sql: 'SELECT dbo.mcp_shout(name) AS shout FROM mcp_sqlserver_rows ORDER BY id' })
        expect(result.isError).toBe(false)
        expect(result.text).toContain('HAR!')
        expect(result.text).toContain('JOY!')
    })

    it('rejects writes, DDL, transaction control and dynamic SQL', async () => {
        for (const sql of [
            'DELETE FROM mcp_sqlserver_rows',
            'SELECT 1; DELETE FROM mcp_sqlserver_rows',
            'DELETE FROM mcp_sqlserver_rows; COMMIT',
            'CREATE TABLE mcp_created (x int)',
            'DROP TABLE mcp_sqlserver_rows',
            "EXEC('DELETE FROM mcp_sqlserver_rows')",
            'SELECT * INTO mcp_created FROM mcp_sqlserver_rows',
            'IF 1 = 1 DELETE FROM mcp_sqlserver_rows',
        ]) {
            const result = await callTool(client, 'run_query', { database: DATABASE, sql })
            expect(result.isError).withContext(sql).toBe(true)
            expect(result.text).withContext(sql).toContain('read-only')
        }
        expect(await sqlServerRows('SELECT count(*) AS count FROM mcp_sqlserver_rows')).toEqual([{ count: 2 }])
        expect(await sqlServerRows("SELECT name FROM sys.tables WHERE name = 'mcp_created'")).toEqual([])
    })
})
