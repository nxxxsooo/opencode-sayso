import { describe, expect, test } from "bun:test"

import { type AuthResult, resolveAuth, takesSignIn } from "../src/server/auth"

type Credential = { type: "key"; key: string } | { type: "oauth"; access: string; refresh: string }

const KEY: Credential = { type: "key", key: "sk-gateway" }
const SIGN_IN: Credential = { type: "oauth", access: "access-token", refresh: "refresh-token" }
const GATEWAY = "https://gateway.example.com/v1"

/** Just enough of OpenCode to look up connections; the first one is active. */
function context(credentials: Record<string, Credential>) {
  const connections = Object.keys(credentials).map((label) => ({ type: "credential", id: label, label }))
  return {
    integration: {
      get: async () => ({ data: { connections } }),
      connection: {
        active: async () => connections[0],
        resolve: async (connection: { label: string }) => credentials[connection.label],
      },
    },
  } as never
}

const reason = async (baseURL?: string) => JSON.stringify(await resolveAuth(context({}), { baseURL }))

describe("what Grok is connected with", () => {
  test("a sign-in's token goes to xAI's own endpoint, named or not", async () => {
    const ctx = context({ SuperGrok: SIGN_IN })
    const found: AuthResult = { ok: true, keys: [{ label: "SuperGrok", key: "access-token" }] }
    expect(await resolveAuth(ctx)).toEqual(found)
    expect(await resolveAuth(ctx, { baseURL: "https://api.x.ai/v1/", connection: "SuperGrok" })).toEqual(found)
  })

  test("a sign-in's token never goes anywhere else", async () => {
    const ctx = context({ SuperGrok: SIGN_IN, Gateway: KEY })
    expect(await resolveAuth(ctx, { baseURL: GATEWAY })).toEqual({
      ok: true,
      keys: [{ label: "Gateway", key: "sk-gateway" }],
    })
    const pinned = await resolveAuth(ctx, { baseURL: GATEWAY, connection: "SuperGrok" })
    expect(pinned).toMatchObject({ ok: false })
    expect(JSON.stringify(pinned)).toContain("works only with xAI's own endpoint")
    for (const other of ["http://api.x.ai/v1", "https://api.x.ai:8443/v1", "https://api.x.ai.example.com/v1", GATEWAY])
      expect(takesSignIn(other)).toBe(false)
  })

  test("with xAI's own endpoint keys and sign-ins are both tried, the active one first", async () => {
    const ctx = context({ SuperGrok: SIGN_IN, Key: KEY })
    expect(await resolveAuth(ctx)).toMatchObject({ ok: true, keys: [{ label: "SuperGrok" }, { label: "Key" }] })
  })

  test("with nothing connected, what is offered fits the endpoint", async () => {
    expect(await reason()).toContain("or a SuperGrok sign-in")
    expect(await reason(GATEWAY)).not.toContain("sign-in")
  })
})
