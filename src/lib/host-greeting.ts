import { isRecord, maxGreetingLength, readGreeting } from './greeting.ts'

/** The most proxy hosts one greeting file holds; a save beyond it is refused. */
export const maxHostGreetings = 10_000

/** The most hosts the proxy host table asks about at once, one table page. */
export const maxHostCells = 100

const proxyHostId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

/** A platform proxy host ID: a lowercase UUID, as the platform passes it to host operations. */
export function isProxyHostId(value: unknown): value is string {
    return typeof value === 'string' && proxyHostId.test(value)
}

/** The IDs of one proxy host table page: unique lowercase platform UUIDs, at most 100. */
export function readProxyHostIds(value: unknown): string[] | undefined {
    if (!isRecord(value) || Object.keys(value).length !== 1) return
    const { proxyHostIds } = value
    if (
        !Array.isArray(proxyHostIds) ||
        proxyHostIds.length === 0 ||
        proxyHostIds.length > maxHostCells ||
        !proxyHostIds.every(isProxyHostId) ||
        new Set(proxyHostIds).size !== proxyHostIds.length
    )
        return
    return proxyHostIds as string[]
}

/** `{ hostId }` of a host operation. The platform checks that the user may see the host. */
export function readHostSelector(value: unknown): string | undefined {
    if (!isRecord(value) || Object.keys(value).length !== 1 || !isProxyHostId(value.hostId)) return
    return value.hostId
}

/** A greeting for a host table cell: valid, and at most 120 UTF-16 units as the platform counts. */
export function readHostGreeting(value: unknown): string | undefined {
    const greeting = readGreeting({ greeting: value })
    return greeting !== undefined && greeting.length <= maxGreetingLength ? greeting : undefined
}

/** `{ hostId, greeting }` of a save: a valid greeting, or null to remove the host's greeting. */
export function readHostGreetingSave(
    value: unknown,
): { hostId: string; greeting: string | null } | undefined {
    if (!isRecord(value) || Object.keys(value).length !== 2 || !isProxyHostId(value.hostId)) return
    if (value.greeting === null) return { hostId: value.hostId, greeting: null }
    const greeting = readHostGreeting(value.greeting)
    return greeting === undefined ? undefined : { hostId: value.hostId, greeting }
}

/** The greetings file: host IDs mapped to valid greetings, or undefined when it is not one. */
export function readHostGreetings(value: unknown): Map<string, string> | undefined {
    if (!isRecord(value) || !isRecord(value.hosts) || Object.keys(value).length !== 1) return
    const entries = Object.entries(value.hosts)
    if (entries.length > maxHostGreetings) return
    const hosts = new Map<string, string>()
    for (const [hostId, greeting] of entries) {
        const valid = readHostGreeting(greeting)
        if (!isProxyHostId(hostId) || valid === undefined) return
        hosts.set(hostId, valid)
    }
    return hosts
}
