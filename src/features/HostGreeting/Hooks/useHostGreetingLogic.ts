import { useAppCall, useAppContext, useToast } from '@rentnerproxy/app-ui/react'
import { useEffect, useState } from 'react'

import { readHostGreeting, readHostGreetingSave } from '@/lib/host-greeting.ts'

import { hostGreetingCopy } from '../copy.ts'

type Loaded =
    | { readonly key: string; readonly ok: true; readonly greeting: string | null }
    | { readonly key: string; readonly ok: false }

/** The draft value as the save takes it: trimmed text, or null to remove the greeting. */
function draftGreeting(value: unknown) {
    const text = typeof value === 'string' ? value.trim() : ''
    return text === '' ? null : text
}

/**
 * The greeting of one proxy host in the row action dialog. The platform holds the form's draft
 * and its unsaved-change lock; the app loads and saves the stored greeting and names an invalid one.
 */
export function useHostGreetingLogic(hostId: string | undefined) {
    const context = useAppContext()
    const call = useAppCall()
    const toast = useToast()
    const language = /^de(?:-|$)/iu.test(context?.locale ?? '') ? 'de' : 'en'
    const labels = hostGreetingCopy[language]
    const keys = context?.permissionKeys ?? []
    const canRead = keys.includes('greeting-read')
    const canWrite = keys.includes('greeting-write')
    const ready = context?.ready === true
    // Each new bridge session reads the greeting again.
    const [session, setSession] = useState(0)
    const [connected, setConnected] = useState(false)
    if (context !== undefined && !connected) {
        setConnected(true)
        setSession((count) => count + 1)
    } else if (context === undefined && connected) {
        setConnected(false)
    }
    const key = `${session}:${hostId}`
    const [loaded, setLoaded] = useState<Loaded>()
    const [saves, setSaves] = useState(0)
    const [pending, setPending] = useState(false)
    // What the user typed in this session; a new session starts from the stored greeting, as the
    // platform forgets the draft of a form that is no longer drawn.
    const [typed, setTyped] = useState<{ readonly key: string; readonly value: string }>()
    const draft = typed?.key === key ? typed.value : undefined

    useEffect(() => {
        if (!ready || !canRead || hostId === undefined) return
        let current = true
        call('get-host-greeting', { hostId })
            .then((payload) => {
                const read = readHostGreetingSave(payload)
                if (current)
                    setLoaded(
                        read ? { key, ok: true, greeting: read.greeting } : { key, ok: false },
                    )
            })
            .catch(() => {
                if (current) setLoaded({ key, ok: false })
            })
        return () => {
            current = false
        }
    }, [call, canRead, hostId, key, ready])

    const current = loaded?.key === key ? loaded : undefined
    const greeting = current?.ok ? current.greeting : null
    const invalid =
        draft !== undefined &&
        draftGreeting(draft) !== null &&
        readHostGreeting(draftGreeting(draft)) === undefined

    return {
        state: {
            labels,
            missingHost: hostId === undefined,
            // Until the platform sends the context, nothing is known about the user's access.
            loading: context === undefined || !ready || (canRead && current === undefined),
            denied: context !== undefined && !canRead,
            loadError: current?.ok === false,
            greeting,
            canWrite,
            pending,
            form: {
                values: { greeting: greeting ?? '' },
                // A save makes a new version, which resets the platform's draft to the saved value.
                version: `saved-${saves}`,
                error: invalid ? labels.invalid : undefined,
            },
        },
        handler: {
            handleChange: ({ values }: { readonly values: Readonly<Record<string, unknown>> }) => {
                if (typeof values.greeting === 'string') setTyped({ key, value: values.greeting })
            },
            handleSubmit: ({ values }: { readonly values: Readonly<Record<string, unknown>> }) => {
                const next = draftGreeting(values.greeting)
                if (!canWrite || pending || hostId === undefined) return
                if (next !== null && readHostGreeting(next) === undefined) {
                    // Naming the error redraws the form, which answers the platform's pending submit.
                    setTyped({
                        key,
                        value: typeof values.greeting === 'string' ? values.greeting : '',
                    })
                    return
                }
                setPending(true)
                call('save-host-greeting', { hostId, greeting: next })
                    .then((payload) => {
                        const saved = readHostGreetingSave(payload)
                        setLoaded({ key, ok: true, greeting: saved ? saved.greeting : next })
                        setSaves((count) => count + 1)
                        setTyped(undefined)
                        toast({ tone: 'success', heading: labels.savedTitle, text: labels.saved })
                    })
                    .catch(() => {
                        toast({
                            tone: 'error',
                            heading: labels.saveErrorTitle,
                            text: labels.saveError,
                        })
                    })
                    .finally(() => setPending(false))
            },
        },
    }
}
