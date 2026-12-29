/** The frame clock: it redraws the views when the call changes, and while any of them moves. */
import type { Renderable } from "@opentui/core"

import { debug } from "./debug"

export interface View {
  readonly root: Renderable
  /**
   * Draws it as it stands at `now`. Gives the milliseconds after which it is to be drawn again
   * without the call changing, or nothing while it rests.
   */
  draw(now: number): number | undefined
  /** Takes away what it draws outside the layout, and releases it. */
  dispose?(): void
}

/** The pace of what moves smoothly. */
export const FRAME = 33

/** For a place shared with others' views: drawn, and animated, only while it is wanted. */
export function only(wanted: () => boolean, view: View): View {
  return {
    ...view,
    draw(now) {
      const shown = wanted()
      view.root.visible = shown
      if (shown) return view.draw(now)
      view.dispose?.()
      return undefined
    },
  }
}

export class Frames {
  private readonly views = new Set<View>()
  /** What each failing view last threw, so that it is logged once and not at every frame. */
  private readonly thrown = new WeakMap<View, string>()
  private running: { timer: ReturnType<typeof setInterval>; every: number } | undefined
  private readonly unlisten: () => void

  constructor(calls: { onChange(listener: () => void): () => void }) {
    this.unlisten = calls.onChange(() => this.redraw())
  }

  mount(view: View) {
    this.views.add(view)
    this.redraw()
    return view.root
  }

  private redraw() {
    const now = Date.now()
    let soonest = Infinity
    for (const view of this.views) {
      // The host takes slots away without saying so.
      if (view.root.isDestroyed) this.drop(view)
      else soonest = Math.min(soonest, this.drawn(view, now) ?? Infinity)
    }
    this.pace(soonest)
  }

  /** A view that throws stays mounted, and recovers by itself once the cause is gone. */
  private drawn(view: View, now: number) {
    try {
      const next = view.draw(now)
      this.thrown.delete(view)
      return next
    } catch (error) {
      const message = String(error)
      if (this.thrown.get(view) !== message) debug("view-error", { error: message })
      this.thrown.set(view, message)
      return undefined
    }
  }

  private drop(view: View) {
    view.dispose?.()
    this.views.delete(view)
  }

  private pace(every: number) {
    if (this.running?.every === every) return
    if (this.running) clearInterval(this.running.timer)
    this.running = every === Infinity ? undefined : { every, timer: setInterval(() => this.redraw(), every) }
  }

  dispose() {
    this.unlisten()
    this.pace(Infinity)
    for (const view of this.views) {
      const { root } = view
      this.drop(view)
      if (!root.isDestroyed) root.destroyRecursively()
    }
  }
}
