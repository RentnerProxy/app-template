import { useAppCall, useAppContext, useToast } from '@rentnerproxy/app-ui/react'
import { useEffect, useState } from 'react'

import { readGreeting } from '@/lib/greeting.ts'
import { readHostGreetingSave } from '@/lib/host-greeting.ts'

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
    const [draft, setDraft] = useState<string>()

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
        readGreeting({ greeting: draftGreeting(draft) }) === undefined

    return {
        state: {
            labels,
            missingHost: hostId === undefined,
            denied: context !== undefined && !canRead,
            loading: canRead && current === undefined,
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
                setDraft(typeof values.greeting === 'string' ? values.greeting : undefined)
            },
            handleSubmit: ({ values }: { readonly values: Readonly<Record<string, unknown>> }) => {
                const next = draftGreeting(values.greeting)
                if (!canWrite || pending || hostId === undefined) return
                if (next !== null && readGreeting({ greeting: next }) === undefined) return
                setPending(true)
                call('save-host-greeting', { hostId, greeting: next })
                    .then((payload) => {
                        const saved = readHostGreetingSave(payload)
                        setLoaded({ key, ok: true, greeting: saved ? saved.greeting : next })
                        setSaves((count) => count + 1)
                        setDraft(undefined)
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
