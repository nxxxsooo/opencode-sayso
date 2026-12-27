/**
 * A request that may carry a key to a server of the user's choosing. It follows a redirect
 * within that server only: the key is never taken to another origin.
 */
export async function keyed(url: URL, init: RequestInit): Promise<Response> {
  for (let hops = 0; ; hops++) {
    // oxlint-disable-next-line no-await-in-loop -- one hop after another
    const response = await fetch(url, { ...init, redirect: "manual" })
    const location = response.headers.get("location")
    if (response.status < 300 || response.status >= 400 || !location) return response
    void response.body?.cancel()
    const next = new URL(location, url)
    if (next.origin !== url.origin || hops === 3)
      throw new Error(`it redirected to ${next.origin}, where the key is not sent`)
    url = next
  }
}
