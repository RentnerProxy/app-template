import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import {
    currentProtocolVersion,
    negotiateVersions,
    parseProtocolDocument,
    type NegotiatedVersions,
} from '@rentnerproxy/app-contracts'

import appConfig from '../../app.config.json'
import { isRecord } from '../../src/lib/greeting.ts'
import { startDevCore } from './core.ts'
import { provisionDevDatabase } from './database.ts'

const timeoutMs = 5_000

/**
 * The versions the stub platform tells the app: negotiated from the manifest like the platform
 * does, by a platform of the current protocol. So the app runs with the lower bounds of its ranges.
 */
export const negotiatedVersions = negotiateVersions(appConfig.requires, {
    platformApi: currentProtocolVersion,
    appProtocol: currentProtocolVersion,
    uiBridge: currentProtocolVersion,
})

export type GreetingOperation = 'get-greeting' | 'save-greeting'

interface RuntimeOptions {
    dataDirectory: string
    executable?: string
    generation?: number
    launcher?: 'platform' | 'candidate'
    rejectContext?: boolean
    /** A PostgreSQL superuser URL. The stub then provisions the app database like the platform. */
    databaseAdminUrl?: string
    /** The name of the provisioned roles and database. Defaults to dev. */
    databaseName?: string
    /** Tell the app other versions than the negotiated ones, to prove that it refuses them. */
    versions?: NegotiatedVersions
    /** How long the app has to report readiness, including the readiness reply. */
    startupTimeoutMs?: number
    /** Cancel the startup. The app and everything the startup created are removed. */
    signal?: AbortSignal
}

interface Scope {
    generation?: number
    credential?: string
}

export async function startDevRuntime({
    dataDirectory,
    executable,
    generation = 1,
    launcher = 'platform',
    rejectContext = false,
    databaseAdminUrl,
    databaseName = 'dev',
    versions = negotiatedVersions,
    startupTimeoutMs = timeoutMs,
    signal,
}: RuntimeOptions) {
    if (process.platform !== 'linux') {
        throw new Error('The Greeting dev runtime uses Linux Unix sockets. Run it on Linux or WSL.')
    }
    signal?.throwIfAborted()
    const cwd = resolve(dataDirectory)
    await mkdir(cwd, { recursive: true, mode: 0o700 })
    // Private to this runtime: the sockets and the database URL file. stop() removes it.
    const runtimeDirectory = await mkdtemp('/tmp/rentnerproxy-greeting-')
    const coreSocket = join(runtimeDirectory, 'core.sock')
    const appSocket = join(runtimeDirectory, 'app.sock')
    const installationId = 'greeting-fixture'
    const binding = {
        appId: appConfig.id,
        installationId,
        generation,
        runtimeProfile: appConfig.requires.runtimeProfile,
        versions,
    }
    const encoding = launcher === 'candidate' ? 'hex' : 'base64url'
    const coreCredential = randomBytes(32).toString(encoding)
    const appCredential = randomBytes(32).toString(encoding)
    let core: ReturnType<typeof startDevCore> | undefined
    let child: ReturnType<typeof Bun.spawn> | undefined
    let stopping: Promise<void> | undefined

    function headers(credential: string, scope?: Scope) {
        return {
            Authorization: 'Bearer ' + (scope?.credential ?? credential),
            'X-App-Installation': installationId,
            'X-App-Generation': String(scope?.generation ?? generation),
        }
    }

    function fetchCore(scope?: Scope) {
        return fetch('http://localhost/platform/v1/context', {
            unix: coreSocket,
            headers: headers(coreCredential, scope),
            signal: AbortSignal.timeout(timeoutMs),
        })
    }

    function fetchApp(
        path: 'health' | 'ready',
        scope?: Scope,
        { timeout = timeoutMs, cancel }: { timeout?: number; cancel?: AbortSignal } = {},
    ) {
        const deadline = AbortSignal.timeout(Math.max(1, Math.ceil(timeout)))
        return fetch('http://localhost/app/v1/' + path, {
            unix: appSocket,
            headers: headers(appCredential, scope),
            // The signal also ends a body read that is still running.
            signal: cancel ? AbortSignal.any([deadline, cancel]) : deadline,
        })
    }

    function callGreeting(
        operation: GreetingOperation,
        payload: Record<string, string>,
        idempotencyKey: string = randomUUID(),
        scope?: Scope,
    ) {
        return callOperation(operation, payload, idempotencyKey, scope)
    }

    /** Calls an app operation with a payload object or pre-encoded JSON. The caller checks access. */
    function callOperation(
        operationId: string,
        payload: Record<string, unknown> | string,
        idempotencyKey: string = randomUUID(),
        scope?: Scope,
    ) {
        return fetch('http://localhost/app/v1/api/' + encodeURIComponent(operationId), {
            unix: appSocket,
            method: 'POST',
            headers: {
                ...headers(appCredential, scope),
                'Content-Type': 'application/json',
                'Idempotency-Key': idempotencyKey,
            },
            body: typeof payload === 'string' ? payload : JSON.stringify(payload),
            signal: AbortSignal.timeout(timeoutMs),
        })
    }

    function stop() {
        stopping ??= (async () => {
            try {
                if (child && child.exitCode === null && child.signalCode === null) {
                    const backend = child
                    backend.kill('SIGTERM')
                    const force = setTimeout(() => backend.kill('SIGKILL'), 500)
                    try {
                        await backend.exited
                    } finally {
                        clearTimeout(force)
                    }
                }
            } finally {
                try {
                    await core?.stop()
                } finally {
                    await rm(runtimeDirectory, { recursive: true, force: true })
                }
            }
        })()
        return stopping
    }

    try {
        const context = { ...binding, capabilities: appConfig.capabilities }
        core = startDevCore({
            socket: coreSocket,
            credential: coreCredential,
            context: parseProtocolDocument('PlatformContext', context),
            rejectContext,
        })
        const platform = core
        const descriptor = {
            formatVersion: 1,
            ...binding,
            appSocket,
            coreSocket,
            appCredential,
            coreCredential,
        }
        const command = executable
            ? [resolve(executable)]
            : [
                  process.execPath,
                  '--no-env-file',
                  join(import.meta.dir, '../../src/server/index.ts'),
              ]
        const env: Record<string, string> = {}
        if (launcher === 'platform') env.RENTNERPROXY_APP_BOOTSTRAP_FD = '0'
        if (databaseAdminUrl) {
            // Like the platform, hand the app a private URL file for its runtime role. It stays
            // until the app exits and is removed with the sockets, also when the startup fails.
            const urlFile = join(runtimeDirectory, 'database-url')
            const url = await provisionDevDatabase(databaseAdminUrl, databaseName)
            await writeFile(urlFile, url + '\n', { mode: 0o400 })
            env.RENTNERPROXY_APP_DATABASE_URL_FILE = urlFile
        }
        signal?.throwIfAborted()
        child = Bun.spawn({
            cmd:
                launcher === 'candidate'
                    ? [
                          '/bin/sh',
                          '-ceu',
                          'exec 3<&0 </dev/null; exec "$@" serve',
                          'app',
                          ...command,
                      ]
                    : command,
            cwd,
            env,
            stdin: new Blob([JSON.stringify(descriptor)]),
            stdout: 'ignore',
            stderr: 'inherit',
        })
        const launched = child
        const deadline = performance.now() + startupTimeoutMs
        const unread = Symbol('unread')
        while (performance.now() < deadline) {
            signal?.throwIfAborted()
            if (launched.exitCode !== null || launched.signalCode !== null) {
                throw new Error('Greeting app exited before readiness')
            }
            // The probe and its body keep to the remaining startup budget and end on a cancel.
            const probe = {
                timeout: deadline - performance.now(),
                ...(signal && { cancel: signal }),
            }
            const readiness = await fetchApp('ready', undefined, probe).catch(() => undefined)
            if (readiness?.ok) {
                const body: unknown = await readiness.json().catch(() => unread)
                signal?.throwIfAborted()
                // A reply that did not complete within the budget does not count.
                if (body !== unread && performance.now() < deadline) {
                    if (
                        platform.contextCalls() === 1 &&
                        isRecord(body) &&
                        body.ready === true &&
                        body.protocolVersion === versions.appProtocol &&
                        body.dataVersion === appConfig.data.targetVersion
                    ) {
                        return {
                            installationId,
                            generation,
                            contextCalls: platform.contextCalls,
                            exited: launched.exited,
                            fetchApp,
                            fetchCore,
                            callGreeting,
                            callOperation,
                            stop,
                        }
                    }
                    throw new Error(
                        'Greeting app did not report readiness after a Platform context call',
                    )
                }
            }
            await Bun.sleep(20)
        }
        signal?.throwIfAborted()
        throw new Error('Timed out waiting for Greeting app readiness')
    } catch (error) {
        await stop()
        throw error
    }
}
