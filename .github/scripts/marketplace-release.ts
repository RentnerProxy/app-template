import { readFile } from 'node:fs/promises'

const retryMessage = ' Retry with the same release ID after resolving the error.'

async function readReleaseId(): Promise<string> {
    const { RELEASE_ID, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH } = process.env
    let releaseId: unknown = RELEASE_ID
    if (!releaseId && GITHUB_EVENT_NAME === 'release' && GITHUB_EVENT_PATH) {
        try {
            // Keep the original decimal digits from the event payload.
            const event = JSON.parse(
                await readFile(GITHUB_EVENT_PATH, 'utf8'),
                (key: string, value: unknown, context?: { source: string }) =>
                    key === 'id' && typeof value === 'number' ? context?.source : value,
            ) as { action?: unknown; release?: { id?: unknown } } | null
            if (event?.action === 'published') {
                releaseId = event.release?.id
            }
        } catch {
            throw new Error('Could not read the GitHub release ID from the published event.')
        }
    }

    if (typeof releaseId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(releaseId)) {
        throw new Error('Provide the numeric GitHub release ID.')
    }
    return releaseId
}

async function isPublishedRelease(releaseId: string): Promise<boolean> {
    const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = process.env
    try {
        if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) {
            throw new Error()
        }
        const response = await fetch(
            GITHUB_API_URL + '/repos/' + GITHUB_REPOSITORY + '/releases/' + releaseId,
            {
                headers: {
                    Accept: 'application/vnd.github+json',
                    Authorization: 'Bearer ' + GITHUB_TOKEN,
                },
                redirect: 'error',
                signal: AbortSignal.timeout(10_000),
            },
        )
        if (!response.ok) {
            throw new Error()
        }
        const release = (await response.json()) as {
            draft?: unknown
            prerelease?: unknown
            published_at?: unknown
        } | null
        return (
            release?.draft === false &&
            release.prerelease === false &&
            typeof release.published_at === 'string' &&
            release.published_at.length > 0
        )
    } catch {
        throw new Error('Could not look up the GitHub release by ID in this repository.')
    }
}

async function requestOidcToken(): Promise<string> {
    const { ACTIONS_ID_TOKEN_REQUEST_URL, ACTIONS_ID_TOKEN_REQUEST_TOKEN } = process.env
    try {
        if (!ACTIONS_ID_TOKEN_REQUEST_URL || !ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
            throw new Error()
        }
        const url = new URL(ACTIONS_ID_TOKEN_REQUEST_URL)
        url.searchParams.set('audience', 'rentnerproxy-marketplace-release')
        const response = await fetch(url, {
            headers: { Authorization: 'Bearer ' + ACTIONS_ID_TOKEN_REQUEST_TOKEN },
            redirect: 'error',
            signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) {
            throw new Error()
        }
        const token = (await response.json()) as { value?: unknown } | null
        if (
            typeof token?.value !== 'string' ||
            !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token.value)
        ) {
            throw new Error()
        }
        return token.value
    } catch {
        throw new Error('Could not authenticate the Marketplace notification.' + retryMessage)
    }
}

async function notifyMarketplace(
    registrationId: string,
    releaseId: string,
    token: string,
): Promise<void> {
    const body = JSON.stringify({ registrationId, releaseId })
    const maxAttempts = 3
    const maxRetryDelaySeconds = 15
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let response: Response | undefined
        try {
            response = await fetch('https://market.rentner.dev/api/marketplace/v1/release-events', {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer ' + token,
                    'Content-Type': 'application/json',
                },
                body,
                redirect: 'manual',
                signal: AbortSignal.timeout(15_000),
            })
        } catch {
            // The receiver may have accepted the POST before the connection failed.
        }

        if (response?.status === 202) {
            console.info('Marketplace accepted the release notification.')
            return
        }

        const failure = response
            ? 'Marketplace returned HTTP ' + response.status + '.'
            : 'Could not deliver the Marketplace notification.'
        const retryable = !response || [500, 502, 503, 504].includes(response.status)
        if (!retryable || attempt === maxAttempts) {
            throw new Error(failure + retryMessage)
        }

        const retryAfter = response?.headers.get('Retry-After')?.trim()
        const delaySeconds = /^\d+$/.test(retryAfter ?? '') ? Number(retryAfter) : attempt
        if (delaySeconds > maxRetryDelaySeconds) {
            throw new Error(failure + retryMessage)
        }

        await Bun.sleep(delaySeconds * 1000)
    }
}

const registrationId = process.env.REGISTRATION_ID
if (registrationId) {
    const releaseId = await readReleaseId()
    if (await isPublishedRelease(releaseId)) {
        const token = await requestOidcToken()
        await notifyMarketplace(registrationId, releaseId, token)
    } else {
        console.info('Skipped a release that is not a published regular release.')
    }
}
