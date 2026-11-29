import openapi from '../../api/openapi.json'
import { isRecord, isRecordId } from '../../src/lib/greeting.ts'

/** Calls one app operation on the app socket, like the platform gateway does. */
export type CallOperation = (
    operationId: string,
    payload: Record<string, unknown>,
    idempotencyKey: string,
) => Promise<Response>

/** The permission key each app operation requires, from `api/openapi.json`. */
export const operationPermissions: ReadonlyMap<string, string> = new Map(
    Object.values(openapi.paths).map(({ post }) => [
        post.operationId,
        post['x-rentnerproxy-access'].permissionKey,
    ]),
)

const securityHeaders = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
}

function problem(status: number, code: string, title: string) {
    return Response.json(
        { ok: false, problem: { status, code, title } },
        { headers: securityHeaders },
    )
}

/**
 * Answers an app operation that the platform dev server forwards from its app UI preview
 * (`/dev/app-ui` with `APP_UI_DEV_API`). Only a server may call this: a browser request carries
 * `Origin` or `Sec-Fetch-Site`. The preview user's permission keys are checked against the
 * operation's `x-rentnerproxy-access` like the platform checks them.
 */
export async function answerPlatformCall(request: Request, call: CallOperation) {
    if (
        request.method !== 'POST' ||
        request.headers.has('Origin') ||
        request.headers.has('Sec-Fetch-Site') ||
        request.headers.get('Content-Type') !== 'application/json'
    ) {
        return new Response(null, { status: 403, headers: securityHeaders })
    }
    const value: unknown = await request.json().catch(() => null)
    if (
        !isRecord(value) ||
        typeof value.operationId !== 'string' ||
        !isRecordId(value.idempotencyKey) ||
        !isRecord(value.payload) ||
        !Array.isArray(value.permissionKeys) ||
        !value.permissionKeys.every((key) => typeof key === 'string')
    ) {
        return problem(400, 'invalidRequest', 'Invalid app operation call')
    }
    const permission = operationPermissions.get(value.operationId)
    if (!permission) return problem(404, 'notFound', 'Operation not found')
    if (!value.permissionKeys.includes(permission)) {
        return problem(403, 'scopeDenied', 'The preview user lacks the permission ' + permission)
    }
    try {
        const response = await call(value.operationId, value.payload, value.idempotencyKey)
        const body: unknown = await response.json().catch(() => null)
        if (response.ok && isRecord(body)) {
            return Response.json({ ok: true, payload: body }, { headers: securityHeaders })
        }
        if (
            response.status >= 400 &&
            response.status <= 599 &&
            isRecord(body) &&
            typeof body.code === 'string' &&
            typeof body.title === 'string'
        ) {
            return problem(response.status, body.code, body.title)
        }
    } catch {
        // The preview learns that the app did not answer, not why.
    }
    return problem(502, 'appUnavailable', 'The app did not answer the operation')
}
