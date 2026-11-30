import { expect, test } from 'bun:test'

import {
    answerPlatformCall,
    operationPermissions,
    type CallOperation,
} from '../../scripts/dev/platform-call.ts'

const calls: unknown[][] = []
let reply: () => Response | Promise<Response> = () => Response.json({ greeting: 'Hello' })
const call: CallOperation = async (...args) => {
    calls.push(args)
    return await reply()
}

function forward(body: unknown, headers: Record<string, string> = {}, method = 'POST') {
    return answerPlatformCall(
        new Request('http://127.0.0.1:4100/dev/v1/platform-call', {
            method,
            headers: { 'Content-Type': 'application/json', ...headers },
            ...(method === 'POST' && {
                body: typeof body === 'string' ? body : JSON.stringify(body),
            }),
        }),
        call,
    )
}

function operation(operationId: string, permissionKeys: string[], payload = {}) {
    return { operationId, payload, idempotencyKey: 'key-1', permissionKeys }
}

async function result(response: Response) {
    return (await response.json()) as { ok: boolean; payload?: unknown; problem?: unknown }
}

test('Every app operation declares the permission the preview checks', () => {
    expect(Object.fromEntries(operationPermissions)).toEqual({
        'get-greeting': 'greeting-read',
        'save-greeting': 'greeting-write',
        'get-host-greetings': 'greeting-read',
        'get-host-greeting': 'greeting-read',
        'save-host-greeting': 'greeting-write',
    })
})

test('A forwarded operation reaches the app and returns its answer', async () => {
    calls.length = 0
    reply = () => Response.json({ greeting: 'Hello' })
    expect(await result(await forward(operation('get-greeting', ['greeting-read'])))).toEqual({
        ok: true,
        payload: { greeting: 'Hello' },
    })
    expect(calls).toEqual([['get-greeting', {}, 'key-1']])
})

test('The preview user needs the permission of the operation', async () => {
    calls.length = 0
    const denied = await result(
        await forward(operation('save-greeting', ['greeting-read'], { greeting: 'Hi' })),
    )
    expect(denied.problem).toMatchObject({ status: 403, code: 'scopeDenied' })
    const unknown = await result(await forward(operation('drop-everything', ['greeting-write'])))
    expect(unknown.problem).toMatchObject({ status: 404, code: 'notFound' })
    expect(calls).toEqual([])
})

test('Only a server may forward operations', async () => {
    calls.length = 0
    const body = operation('get-greeting', ['greeting-read'])
    for (const response of [
        await forward(body, { Origin: 'http://127.0.0.1:4100' }),
        await forward(body, { 'Sec-Fetch-Site': 'same-origin' }),
        await forward(body, { 'Content-Type': 'text/plain' }),
        await forward(body, {}, 'GET'),
    ]) {
        expect(response.status).toBe(403)
    }
    for (const invalid of [
        '{',
        { ...body, idempotencyKey: 'Not A Key' },
        { ...body, payload: [] },
        { ...body, permissionKeys: 'greeting-read' },
        { ...body, operationId: 7 },
    ]) {
        // oxlint-disable-next-line no-await-in-loop -- Each case reads its own response.
        expect((await result(await forward(invalid))).problem).toMatchObject({
            status: 400,
            code: 'invalidRequest',
        })
    }
    expect(calls).toEqual([])
})

test('App problems keep their status and code; anything else is unavailable', async () => {
    reply = () =>
        Response.json(
            { code: 'invalidRequest', title: 'Invalid greeting', status: 400 },
            { status: 400 },
        )
    const write = operation('save-greeting', ['greeting-write'], { greeting: ' ' })
    expect((await result(await forward(write))).problem).toEqual({
        status: 400,
        code: 'invalidRequest',
        title: 'Invalid greeting',
    })
    for (const next of [
        () => new Response('not json', { status: 200 }),
        () => Response.json(['not', 'an', 'object']),
        () => new Response(null, { status: 302 }),
        () => Promise.reject(new Error('socket closed')),
    ]) {
        reply = next
        // oxlint-disable-next-line no-await-in-loop -- Each case reads its own response.
        expect((await result(await forward(write))).problem).toMatchObject({
            status: 502,
            code: 'appUnavailable',
        })
    }
})
