import type { Plugin } from "@opencode/plugin"

import type { ConnectionKind } from "../shared/entries"
import { DEFAULT_BASE_URL } from "./realtime"

type Context = Plugin.Context
type Connection = NonNullable<Awaited<ReturnType<Context["integration"]["connection"]["active"]>>>

/** What a connection of the xAI integration is let in with: a key, or a sign-in's token. It stays in the server process. */
export interface Candidate {
  label: string
  key: string
}

export type AuthResult = { ok: true; keys: Candidate[] } | { ok: false; reason: string }

const CONNECT = "Run /connect, choose xAI, and paste the key"

const labelOf = (connection: Connection) => (connection.type === "credential" ? connection.label : connection.name)

/** Whether this is xAI's own address: the token of a Grok sign-in is sent there and nowhere else. */
export function takesSignIn(baseURL = DEFAULT_BASE_URL) {
  return new URL(baseURL).origin === new URL(DEFAULT_BASE_URL).origin
}

/**
 * The keys of OpenCode's `xai` integration, the active one first. The others follow because
 * a gateway may serve voice from only one of them. A SuperGrok sign-in counts too where the
 * engine calls xAI itself; OpenCode renews its token as it is resolved, so this is asked for
 * every connection made.
 */
export async function resolveAuth(
  ctx: Context,
  engine: { connection?: string; baseURL?: string } = {},
): Promise<AuthResult> {
  const only = engine.connection
  const signIn = takesSignIn(engine.baseURL)
  const active = await ctx.integration.connection.active("xai").catch(() => undefined)
  const all = await ctx.integration
    .get({ integrationID: "xai" })
    .then((result) => result.data.connections)
    .catch(() => [])
  const connections = [...(active ? [active] : []), ...all].filter(
    (connection) => !only || labelOf(connection) === only,
  )
  const credentials = await Promise.all(
    connections.map((connection) => ctx.integration.connection.resolve(connection).catch(() => undefined)),
  )
  const keys: Candidate[] = []
  let passedOver = false
  credentials.forEach((credential, index) => {
    if (credential?.type === "oauth" && !signIn) passedOver = true
    const key =
      credential?.type === "key"
        ? credential.key
        : credential?.type === "oauth" && signIn
          ? credential.access
          : undefined
    if (key && !keys.some((candidate) => candidate.key === key)) keys.push({ label: labelOf(connections[index]), key })
  })
  if (keys.length) return { ok: true, keys }
  if (passedOver)
    return {
      ok: false,
      reason: `A Grok sign-in works only with xAI's own endpoint. For a gateway, connect its API key: ${CONNECT}.`,
    }
  if (only)
    return {
      ok: false,
      reason: `The xAI integration has no usable connection named "${only}". Check it in /connect.`,
    }
  return {
    ok: false,
    reason: `Grok needs an API key for the xAI integration${signIn ? ", or a SuperGrok sign-in" : ""}. ${CONNECT}${signIn ? " or sign in" : ""}.`,
  }
}

const kindOf = (connection: Connection): ConnectionKind =>
  connection.type === "env" ? "env" : connection.method === "oauth" ? "signIn" : "key"

/**
 * An integration's connections for the user to choose from, the active one first: each by its
 * label and what it is, and nothing of what it holds.
 */
export async function connectionList(ctx: Context, integration = "xai") {
  const active = await ctx.integration.connection.active(integration).catch(() => undefined)
  const all = await ctx.integration
    .get({ integrationID: integration })
    .then((result) => result.data.connections)
    .catch(() => [])
  const listed = new Map<string, ConnectionKind>()
  for (const connection of [...(active ? [active] : []), ...all])
    if (!listed.has(labelOf(connection))) listed.set(labelOf(connection), kindOf(connection))
  return [...listed].map(([label, kind]) => ({ label, kind }))
}
