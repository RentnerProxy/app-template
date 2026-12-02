import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import app from '../../app.config.json'
import { negotiatedVersions, startDevRuntime } from '../../scripts/dev/runtime.ts'
import { defaultGreeting } from '../lib/greeting.ts'

test.skipIf(process.platform !== 'linux')(
    'The backend refuses a bootstrap that tells it versions it did not negotiate',
    async () => {
        const dataDirectory = await mkdtemp(join(tmpdir(), 'greeting-runtime-test-'))
        const executable = process.env.GREETING_APP_EXECUTABLE
        const options = { dataDirectory, ...(executable && { executable }) }
        try {
            // The app protocol stays at 1.0.0, and the platform API must support filtered results.
            for (const versions of [
                { appProtocol: '1.1.0', platformApi: '1.1.0', uiBridge: '1.1.0' },
                { ...negotiatedVersions, platformApi: '1.0.0' },
            ]) {
                await expect(startDevRuntime({ ...options, versions })).rejects.toThrow(
                    'Greeting app exited before readiness',
                )
            }
            const runtime = await startDevRuntime(options)
            try {
                const ready = await (await runtime.fetchApp('ready')).json()
                expect(ready).toMatchObject({ protocolVersion: '1.0.0' })
            } finally {
                await runtime.stop()
            }
        } finally {
            await rm(dataDirectory, { recursive: true, force: true })
        }
    },
    15_000,
)

test.skipIf(process.platform !== 'linux')(
    'Greeting uses scoped v1 IPC and persists across restart',
    async () => {
        const dataDirectory = await mkdtemp(join(tmpdir(), 'greeting-runtime-test-'))
        const executable = process.env.GREETING_APP_EXECUTABLE
        const options = { dataDirectory, ...(executable && { executable }) }
        const greeting = 'Gude from the runtime smoke!'

        try {
            await expect(startDevRuntime({ ...options, rejectContext: true })).rejects.toThrow(
                'Greeting app exited before readiness',
            )
            const first = await startDevRuntime(options)
            try {
                expect(first.contextCalls()).toBe(1)
                const context = await first.fetchCore()
                expect(context.status).toBe(200)
                expect(await context.json()).toStrictEqual({
                    appId: app.id,
                    installationId: first.installationId,
                    generation: first.generation,
                    runtimeProfile: app.requires.runtimeProfile,
                    versions: { appProtocol: '1.0.0', platformApi: '1.1.0', uiBridge: '1.3.0' },
                    capabilities: app.capabilities,
                })
                const deniedContext = await first.fetchCore({ credential: 'a'.repeat(43) })
                expect(deniedContext.status).toBe(401)
                expect(await deniedContext.json()).toMatchObject({
                    status: 401,
                    code: 'appCredentialRejected',
                })
                expect(first.contextCalls()).toBe(2)
                const health = await first.fetchApp('health')
                expect(health.status).toBe(200)
                expect(await health.json()).toStrictEqual({ healthy: true })
                const ready = await first.fetchApp('ready')
                expect(ready.status).toBe(200)
                expect(await ready.json()).toStrictEqual({
                    ready: true,
                    protocolVersion: '1.0.0',
                    dataVersion: app.data.targetVersion,
                    providers: [],
                })
                const initial = await first.callGreeting('get-greeting', {})
                expect(initial.status).toBe(200)
                expect(await initial.json()).toStrictEqual({ greeting: defaultGreeting })
                // Preserve JSON whitespace to send a valid request above the old 4 KiB cap.
                const padded = await first.callOperation('get-greeting', '{}'.padEnd(5_000, ' '))
                expect(padded.status).toBe(200)
                expect(await padded.json()).toStrictEqual({ greeting: defaultGreeting })
                const save = await first.callGreeting('save-greeting', { greeting })
                expect(save.status).toBe(200)
                expect(await save.json()).toStrictEqual({ greeting })
                const stored = await first.callGreeting('get-greeting', {})
                expect(stored.status).toBe(200)
                expect(await stored.json()).toStrictEqual({ greeting })
                // The host table column asks about a whole page of 100 hosts in one request.
                const hosts = Array.from(
                    { length: 100 },
                    (_, index) => `0198d98a-0000-7000-8000-${String(index).padStart(12, '0')}`,
                )
                const hostSave = await first.callOperation('save-host-greeting', {
                    hostId: hosts[7],
                    greeting: 'Moin!',
                })
                expect(hostSave.status).toBe(200)
                const cells = await first.callOperation('get-host-greetings', {
                    proxyHostIds: hosts,
                })
                expect(cells.status).toBe(200)
                expect(await cells.json()).toStrictEqual({
                    cells: [{ proxyHostId: hosts[7], text: 'Moin!' }],
                })
            } finally {
                await first.stop()
            }

            const restarted = await startDevRuntime({
                ...options,
                generation: 2,
                launcher: 'candidate',
            })
            try {
                expect(restarted.contextCalls()).toBe(1)
                const staleScope = { generation: 1 }
                const staleContext = await restarted.fetchCore(staleScope)
                expect(staleContext.status).toBe(403)
                expect(await staleContext.json()).toMatchObject({
                    status: 403,
                    code: 'installationContextRejected',
                })
                const staleWrite = await restarted.callGreeting(
                    'save-greeting',
                    { greeting: 'A stale installation tried to write' },
                    'stale-write',
                    staleScope,
                )
                expect(staleWrite.status).toBe(403)
                expect(await staleWrite.json()).toMatchObject({ code: 'scopeDenied', status: 403 })
                const persisted = await restarted.callGreeting('get-greeting', {})
                expect(persisted.status).toBe(200)
                expect(await persisted.json()).toStrictEqual({ greeting })
            } finally {
                await restarted.stop()
            }
        } finally {
            await rm(dataDirectory, { recursive: true, force: true })
        }
    },
    15_000,
)
