import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { hostTableCellsResult } from '@rentnerproxy/app-contracts/schemas'

import openapi from '../../api/openapi.json'
import { readProxyHostIds } from '../lib/host-greeting.ts'
import { openHostGreetingStore, runHostOperation } from '../server/host-greetings.ts'

const hostId = (index: number) => `0198d98a-0000-7000-8000-00000000000${index}`
let directory: string
let path: string

beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'greeting-hosts-'))
    path = join(directory, 'host-greetings.json')
})

afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
})

test('The column answers the greetings of the requested hosts, as the contract expects', async () => {
    const store = await openHostGreetingStore(path)
    await store.save(hostId(1), 'Moin!')
    await store.save(hostId(2), 'Servus!')
    const result = await runHostOperation(
        'get-host-greetings',
        { proxyHostIds: [hostId(1), hostId(3)] },
        store,
    )
    expect(result).toEqual({
        ok: true,
        body: { cells: [{ proxyHostId: hostId(1), text: 'Moin!' }] },
    })
    if (result.ok) expect(hostTableCellsResult.parse(result.body) as unknown).toEqual(result.body)
})

test('A host greeting is saved atomically, survives a restart and is removed with null', async () => {
    const store = await openHostGreetingStore(path)
    expect(
        await runHostOperation(
            'save-host-greeting',
            { hostId: 'host-1', greeting: 'Moin!' },
            store,
        ),
    ).toEqual({ ok: true, body: { hostId: 'host-1', greeting: 'Moin!' } })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ hosts: { 'host-1': 'Moin!' } })
    const restarted = await openHostGreetingStore(path)
    expect(await runHostOperation('get-host-greeting', { hostId: 'host-1' }, restarted)).toEqual({
        ok: true,
        body: { hostId: 'host-1', greeting: 'Moin!' },
    })
    await runHostOperation('save-host-greeting', { hostId: 'host-1', greeting: null }, restarted)
    expect(await runHostOperation('get-host-greeting', { hostId: 'host-1' }, restarted)).toEqual({
        ok: true,
        body: { hostId: 'host-1', greeting: null },
    })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ hosts: {} })
})

test('Concurrent saves are applied one after the other', async () => {
    const store = await openHostGreetingStore(path)
    await Promise.all(
        Array.from({ length: 20 }, (_, index) => store.save(`host-${index}`, `Hello ${index}`)),
    )
    const stored = JSON.parse(await readFile(path, 'utf8')) as { hosts: Record<string, string> }
    expect(Object.keys(stored.hosts)).toHaveLength(20)
})

test('Invalid requests and a damaged file are refused', async () => {
    const store = await openHostGreetingStore(path)
    for (const [operation, input] of [
        ['get-host-greetings', { proxyHostIds: [] }],
        ['get-host-greetings', { proxyHostIds: ['host-1'] }],
        ['get-host-greetings', { proxyHostIds: [hostId(1), hostId(1)] }],
        ['get-host-greeting', { hostId: 'Host 1' }],
        ['save-host-greeting', { hostId: 'host-1', greeting: ' padded ' }],
        ['save-host-greeting', { hostId: 'host-1' }],
        ['save-host-greeting', { hostId: 'host-1', greeting: 'x'.repeat(121) }],
    ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- Each case reads its own result.
        expect(await runHostOperation(operation, input, store)).toMatchObject({
            ok: false,
            status: 400,
        })
    }
    expect(await runHostOperation('drop-hosts', {}, store)).toMatchObject({ status: 404 })
    expect(
        readProxyHostIds({ proxyHostIds: Array.from({ length: 101 }, (_, i) => hostId(i % 10)) }),
    ).toBeUndefined()
    await writeFile(path, '{"hosts":{"host-1":""}}')
    await expect(openHostGreetingStore(path)).rejects.toThrow('Invalid host greetings state')
})

test('The API document declares the host operations with the access the platform enforces', () => {
    const paths = openapi.paths as Record<string, { post: Record<string, unknown> }>
    expect(paths['/app/v1/api/get-host-greetings']?.post['x-rentnerproxy-access']).toEqual({
        permissionKey: 'greeting-read',
        results: {
            capability: { id: 'proxy.hosts.read.v1', scope: 'proxyHosts' },
            listField: 'cells',
            resourceIdField: 'proxyHostId',
        },
    })
    for (const [operation, key] of [
        ['get-host-greeting', 'greeting-read'],
        ['save-host-greeting', 'greeting-write'],
    ] as const) {
        expect(paths[`/app/v1/api/${operation}`]?.post['x-rentnerproxy-access']).toEqual({
            permissionKey: key,
            resource: {
                capability: { id: 'proxy.hosts.read.v1', scope: 'proxyHosts' },
                resourceIdField: 'hostId',
            },
        })
    }
})
