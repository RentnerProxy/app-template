import { afterAll, afterEach, expect, test } from 'bun:test'

import { registerRemoteDom, unregisterRemoteDom } from './support/remote-dom.ts'

// The DOM must exist before the app and its UI kit elements load.
registerRemoteDom()

const { default: HostGreeting } = await import('../features/HostGreeting/index.tsx')
const { openAppUi } = await import('./support/remote-platform.tsx')
const host = '0198d98a-0000-7000-8000-000000000001'
type Platform = Awaited<ReturnType<typeof openAppUi>>
type Answer = Parameters<typeof openAppUi>[0]['answer']

let platform: Platform | undefined
afterEach(async () => {
    await platform?.close()
    platform = undefined
    document.body.innerHTML = ''
})

afterAll(unregisterRemoteDom)

function app(greeting: string | null = 'Moin!', save?: Answer): Answer {
    return (operationId, payload) => {
        if (operationId === 'get-host-greeting') return { hostId: host, greeting }
        if (operationId === 'save-host-greeting')
            return save ? save(operationId, payload) : { hostId: host, ...payload }
        return { status: 404, code: 'notFound' }
    }
}

async function open(options: Partial<Parameters<typeof openAppUi>[0]> & { answer: Answer }) {
    platform = await openAppUi({ app: <HostGreeting hostId={host} />, ...options })
    return platform
}

test('The row action draws a platform dialog with the host greeting form', async () => {
    const remote = await open({ answer: app() })
    const [dialog] = remote.all('ui-dialog')
    expect(remote.root.children).toEqual([dialog!])
    expect(dialog?.properties).toMatchObject({ heading: 'Host greeting', size: 'md' })
    // Without a description of its own, the platform shows the host's domains.
    expect(dialog?.properties.description).toBeUndefined()
    expect(remote.find('ui-form').properties).toMatchObject({
        id: 'host-greeting',
        values: { greeting: 'Moin!' },
        version: 'saved-0',
    })
    expect(remote.find('ui-text-field').properties).toMatchObject({
        name: 'greeting',
        maxLength: 120,
    })
    const actions = remote.find('ui-form-actions')
    expect(actions.slot).toBe('footer')
    expect(actions.properties).toMatchObject({ saveLabel: 'Save greeting', closeLabel: 'Close' })
    expect(remote.calls).toEqual([{ operationId: 'get-host-greeting', payload: { hostId: host } }])
})

test('A save stores the trimmed greeting, and an empty one removes it', async () => {
    const remote = await open({ answer: app() })
    const form = remote.find('ui-form')
    await remote.emit(form, 'submit', { values: { greeting: '  Servus!  ' }, version: 'saved-0' })
    expect(remote.calls.at(-1)).toEqual({
        operationId: 'save-host-greeting',
        payload: { hostId: host, greeting: 'Servus!' },
    })
    expect(remote.find('ui-form').properties).toMatchObject({
        values: { greeting: 'Servus!' },
        version: 'saved-1',
    })
    expect(remote.toasts.at(-1)).toMatchObject({ tone: 'success', heading: 'Greeting saved' })
    await remote.emit(form, 'submit', { values: { greeting: '' }, version: 'saved-1' })
    expect(remote.calls.at(-1)?.payload).toEqual({ hostId: host, greeting: null })
})

test('The app names an invalid greeting and does not save it', async () => {
    const remote = await open({ answer: app() })
    const form = remote.find('ui-form')
    await remote.emit(form, 'change', { values: { greeting: 'a\nb' }, dirty: true, valid: true })
    expect(remote.find('ui-text-field').properties.error).toContain('120 characters')
    await remote.emit(form, 'change', { values: { greeting: 'fine' }, dirty: true, valid: true })
    // Removing a property sends null, which the platform treats as removed.
    expect(remote.find('ui-text-field').properties.error ?? undefined).toBeUndefined()
    // A submit the platform let through but the app refuses names the error and redraws the
    // form, which answers the submit the platform waits for.
    const before = remote.find('ui-form').properties.values
    await remote.emit(form, 'submit', { values: { greeting: 'a\tb' }, version: 'saved-0' })
    expect(remote.find('ui-text-field').properties.error).toContain('120 characters')
    expect(remote.find('ui-form').properties.values).not.toBe(before)
    expect(remote.calls.map(({ operationId }) => operationId)).toEqual(['get-host-greeting'])
})

test('Before the platform sends the context the dialog loads, and never shows read-only', async () => {
    const remote = await open({ answer: app(), withContext: false })
    expect(remote.all('ui-state').map((state) => state.properties.kind)).toEqual(['loading'])
    expect(remote.text()).not.toContain('may not change it')
    expect(remote.calls).toEqual([])
    await remote.updateContext({})
    expect(remote.find('ui-form').properties.values).toEqual({ greeting: 'Moin!' })
})

test('A failed save says so and keeps the form', async () => {
    const remote = await open({
        answer: app('Moin!', () => ({ status: 503, code: 'unavailable' })),
    })
    const form = remote.find('ui-form')
    await remote.emit(form, 'submit', { values: { greeting: 'Hallo' }, version: 'saved-0' })
    expect(remote.toasts.at(-1)).toMatchObject({ tone: 'error', heading: 'Greeting not saved' })
    expect(remote.find('ui-form').properties).toMatchObject({ version: 'saved-0' })
})

test('Without the write key the greeting is shown read-only, in German too', async () => {
    const remote = await open({
        answer: app(null),
        permissionKeys: ['greeting-read'],
        locale: 'de-DE',
    })
    expect(remote.all('ui-form')).toEqual([])
    expect(remote.all('ui-form-actions')).toEqual([])
    expect(remote.find('ui-dialog').properties.heading).toBe('Host-Gruß')
    expect(remote.text()).toContain('Dieser Host hat noch keinen Gruß.')
})

test('Without the read key nothing is read, and a missing host is named', async () => {
    const denied = await open({ answer: app(), permissionKeys: [] })
    expect(denied.calls).toEqual([])
    expect(denied.text()).toContain('You do not have permission to view greetings.')
    await denied.close()
    platform = await openAppUi({ app: <HostGreeting hostId={undefined} />, answer: app() })
    expect(platform.calls).toEqual([])
    expect(platform.text()).toContain('No proxy host was passed to this dialog.')
})
