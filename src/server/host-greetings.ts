import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'

import {
    maxHostGreetings,
    readHostGreetingSave,
    readHostGreetings,
    readHostSelector,
    readProxyHostIds,
} from '@/lib/host-greeting.ts'

import { readJson } from './json.ts'

const statePath = 'host-greetings.json'
// The greetings file holds up to 10,000 hosts with 120 characters each.
const maxStateSize = 8 * 1024 * 1024

/** The greeting of each proxy host, kept in the app's private working directory. */
export interface HostGreetingStore {
    /** The greetings of these hosts; hosts without one are left out. */
    read(hostIds: readonly string[]): Promise<Map<string, string>>
    /** Set or, with null, remove the greeting of a host. False when the file is full. */
    save(hostId: string, greeting: string | null): Promise<boolean>
}

async function load(path: string): Promise<Map<string, string>> {
    try {
        const hosts = readHostGreetings(await readJson(Bun.file(path).stream(), maxStateSize))
        if (!hosts) throw new Error('Invalid host greetings state')
        return hosts
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return new Map()
        throw error
    }
}

async function store(path: string, hosts: ReadonlyMap<string, string>) {
    const temporaryPath = `${path}.${randomUUID()}.tmp`
    try {
        await writeFile(
            temporaryPath,
            `${JSON.stringify({ hosts: Object.fromEntries(hosts) })}\n`,
            {
                flag: 'wx',
                mode: 0o600,
                flush: true,
            },
        )
        await rename(temporaryPath, path)
    } finally {
        await rm(temporaryPath, { force: true })
    }
}

/**
 * Loads the greetings once and writes every change atomically, one change after the other, so a
 * read never sees half a change and a crash keeps the previous file.
 */
export async function openHostGreetingStore(
    path = statePath,
    limit = maxHostGreetings,
): Promise<HostGreetingStore> {
    let hosts = await load(path)
    let pending = Promise.resolve()
    return {
        async read(hostIds) {
            await pending
            return new Map(
                hostIds.flatMap((hostId) => {
                    const greeting = hosts.get(hostId)
                    return greeting === undefined ? [] : [[hostId, greeting] as const]
                }),
            )
        },
        save(hostId, greeting) {
            const write = pending.then(async () => {
                if ((hosts.get(hostId) ?? null) === greeting) return true
                // Greetings of removed hosts stay until a save removes them; a fork that keeps
                // many hosts should prune them against listProxyHosts before the limit refuses.
                if (greeting !== null && !hosts.has(hostId) && hosts.size >= limit) return false
                const next = new Map(hosts)
                if (greeting === null) next.delete(hostId)
                else next.set(hostId, greeting)
                await store(path, next)
                hosts = next
                return true
            })
            pending = write.then(
                () => undefined,
                () => undefined,
            )
            return write
        },
    }
}

export type HostOperationResult =
    | { readonly ok: true; readonly body: Record<string, unknown> }
    | { readonly ok: false; readonly status: number; readonly code: string; readonly title: string }

export const hostOperationIds = ['get-host-greetings', 'get-host-greeting', 'save-host-greeting']

/**
 * The host operations behind the proxy host table: the greeting column of one table page, and
 * the greeting of one host for the row action dialog. The platform checks the user's access to
 * every host before the app sees it and drops the cells of hosts the user may not see.
 */
export async function runHostOperation(
    operation: string,
    input: unknown,
    store: HostGreetingStore,
): Promise<HostOperationResult> {
    const invalid: HostOperationResult = {
        ok: false,
        status: 400,
        code: 'invalidRequest',
        title: 'Invalid request',
    }
    if (operation === 'get-host-greetings') {
        const ids = readProxyHostIds(input)
        if (!ids) return invalid
        const greetings = await store.read(ids)
        return {
            ok: true,
            body: {
                cells: [...greetings].map(([proxyHostId, text]) => ({ proxyHostId, text })),
            },
        }
    }
    if (operation === 'get-host-greeting') {
        const hostId = readHostSelector(input)
        if (!hostId) return invalid
        const greeting = (await store.read([hostId])).get(hostId) ?? null
        return { ok: true, body: { hostId, greeting } }
    }
    if (operation === 'save-host-greeting') {
        const change = readHostGreetingSave(input)
        if (!change) return invalid
        if (!(await store.save(change.hostId, change.greeting))) {
            return { ok: false, status: 409, code: 'conflict', title: 'Too many host greetings' }
        }
        return { ok: true, body: change }
    }
    return { ok: false, status: 404, code: 'notFound', title: 'Operation not found' }
}
