import { appendFile } from "node:fs/promises"
import type { Message } from "@opencode/ai/effect"
import { Plugin } from "@opencode/plugin"
import { joinCopies } from "./copies"
import { recordShellRun, recordTool, SHELL_TOOLS } from "./files"
import { PROGRESS_NOTE_CHARS, PROGRESS_NOTES, QUICK_REPEAT_CALLS } from "./limits"
import { checkpointIndex, insertNearEnd, promptSize, removeNotices, requestTokens, textOf, userMessage, type RequestShape } from "./messages"
import { recitation, staleFiles, staleNotice } from "./reminders"
import { buildRestoration, describeRestoration, summaryFromCheckpoint, summaryKeyOf, windowOf } from "./restore"
import { Store, type SessionState, type Snapshot } from "./state"
import { configured, describe, parseAction, Switch, USAGE } from "./switch"
import { promptTokens } from "./tokens"
import { recordCall, recordRequest, recordText } from "./work"

type Feature = "T2" | "T4" | "T6"
type ModelRef = { readonly providerID: string; readonly id: string }

/** Used when a model's context window can't be looked up. */
const DEFAULT_WINDOW = 200_000

/** The events lodestar reads. OpenCode 2.1 sends every event regardless; 2.2 sends only these. */
const EVENTS = ["session.deleted", "session.compaction.ended", "session.text.ended", "session.skill.activated", "session.step.ended"] as const

export default Plugin.define({
  id: "opencode-lodestar",
  async setup(ctx) {
    // Switches for the evaluation harness, not user settings. See eval/README.md.
    const disabled = new Set((process.env.LODESTAR_DISABLE ?? "").split(",").map((name) => name.trim().toUpperCase()))
    const on = (feature: Feature) => !disabled.has(feature)
    const tracePath = process.env.LODESTAR_TRACE
    const trace = (entry: Record<string, unknown>) => {
      if (tracePath) void appendFile(tracePath, `${JSON.stringify({ at: Date.now(), ...entry })}\n`).catch(() => {})
    }

    // The same plugin can be configured twice. Every hook below returns early unless this copy leads.
    const copy = joinCopies()
    // Off, lodestar records nothing and restores nothing, and OpenCode compacts as it does without it.
    const power = new Switch(ctx.storage, configured(ctx.options))
    await power.load()
    const active = () => copy.leads() && power.on
    const store = new Store(ctx.storage)
    const registrations: { dispose: () => Promise<void> }[] = []

    const windows = new Map<string, number>()
    async function contextWindow(model: ModelRef | undefined): Promise<number> {
      if (!model) return DEFAULT_WINDOW
      const key = `${model.providerID}/${model.id}`
      const known = windows.get(key)
      if (known) return known
      try {
        const result = (await ctx.model.list()) as unknown
        const models = (Array.isArray(result) ? result : ((result as { data?: unknown[] }).data ?? [])) as {
          id?: string
          modelID?: string
          providerID?: string
          limit?: { context?: number; input?: number }
        }[]
        const info = models.find(
          (candidate) => candidate.providerID === model.providerID && (candidate.modelID ?? candidate.id) === model.id,
        )
        const window = windowOf(info?.limit, DEFAULT_WINDOW)
        windows.set(key, window)
        return window
      } catch {
        return DEFAULT_WINDOW
      }
    }

    async function directoryOf(sessionID: string, state: SessionState): Promise<string> {
      if (!state.directory) {
        try {
          const info = (await ctx.session.get({ sessionID: sessionID as never })) as { location?: { directory?: string } }
          state.directory = info.location?.directory
        } catch {}
      }
      return state.directory ?? process.cwd()
    }

    // One restoration per checkpoint, built for the first request after the compaction. It is kept out of the session
    // itself: OpenCode counts a message posted there as a new exchange, keeps the turn before it as serialized text in
    // the next checkpoint, and in evaluation that text led a model to break its own tool calls.
    const building = new Map<string, Promise<Snapshot | undefined>>()
    function ensureSnapshot(sessionID: string, summary: string, visible: string, model: ModelRef | undefined, size: () => number) {
      const running = building.get(sessionID)
      if (running) return running
      const job = (async () => {
        const state = await store.get(sessionID)
        const key = summaryKeyOf(summary)
        if (state.snapshot?.summaryKey === key) return state.snapshot
        await directoryOf(sessionID, state)
        const window = await contextWindow(model)
        const base = size()
        const restoration = await buildRestoration(state, window, key, visible, base)
        state.snapshot = restoration
          ? { text: restoration.text, tokens: restoration.tokens, at: restoration.at, summaryKey: key, note: describeRestoration(restoration) }
          : { text: "", tokens: 0, at: Date.now(), summaryKey: key }
        store.save(sessionID)
        trace({
          sessionID,
          feature: "T2",
          event: "snapshot",
          tokens: state.snapshot.tokens,
          note: state.snapshot.note,
          sections: restoration?.sections,
          budget: restoration?.budget,
          room: restoration?.room,
          base,
          window,
          compactedTokens: state.compactedTokens,
          compactedMeasured: state.compactedMeasured,
          lean: state.lean,
          files: restoration?.files,
          text: state.snapshot.text,
        })
        return state.snapshot
      })().finally(() => building.delete(sessionID))
      building.set(sessionID, job)
      return job
    }

    /**
     * Puts the restoration right after the checkpoint, where it stays until the next compaction. Returns the summary
     * key of the restoration it put in, if any. With `only`, it puts in only an existing restoration with that key and
     * never builds one.
     */
    async function restoreInto(sessionID: string, request: RequestShape & { readonly model?: ModelRef }, only?: string) {
      const messages = request.messages as Message[]
      const index = checkpointIndex(messages)
      const checkpoint = messages[index]
      if (!checkpoint) return undefined
      const summary = summaryFromCheckpoint(textOf(checkpoint))
      let snapshot: Snapshot | undefined
      if (only !== undefined) {
        const state = await store.get(sessionID)
        if (summaryKeyOf(summary) !== only || state.snapshot?.summaryKey !== only) return undefined
        snapshot = state.snapshot
      } else {
        // What the request already shows from the checkpoint on, such as a user message OpenCode kept, isn't repeated.
        const visible = messages.slice(index).map(textOf).join("\n")
        snapshot = await ensureSnapshot(sessionID, summary, visible, request.model, () => requestTokens(request))
      }
      const message = snapshot?.text ? userMessage(messages, snapshot.text) : undefined
      if (!message || !snapshot) return undefined
      messages.splice(index + 1, 0, message)
      return snapshot.summaryKey
    }

    // The summary key of the restoration each session's latest request carried. Only that restoration goes into the
    // compaction request: OpenCode 2.2 sizes that request by the provider's count of the request before it, so anything
    // the count doesn't include can push it past the window, and OpenCode then sends it again as plain text.
    const carried = new Map<string, string>()

    // When each shell command started, so T6 can tell the agent's own changes, such as a formatter's, from outside ones.
    const shellStarts = new Map<string, number>()
    registrations.push(
      await ctx.tool.hook("execute.before", async (event) => {
        if (!active()) return
        if (SHELL_TOOLS.has(event.tool)) shellStarts.set(event.id, Date.now())
      }),
    )

    // T1: what the agent reads and changes, and how its latest calls went. T4 counts the calls; T6 remembers how each
    // file looked.
    registrations.push(
      await ctx.tool.hook("execute.after", async (event) => {
        if (!active()) return
        const state = await store.get(event.sessionID)
        const directory = await directoryOf(event.sessionID, state)
        state.toolStreak++
        state.callsSinceCompaction = (state.callsSinceCompaction ?? 0) + 1
        if (SHELL_TOOLS.has(event.tool)) {
          const now = Date.now()
          recordShellRun(state, shellStarts.get(event.id) ?? now, now)
          shellStarts.delete(event.id)
        }
        if (event.status === "completed") {
          const { output, content } = event.result
          await recordTool(state, { tool: event.tool, input: event.input, output, content, directory, now: Date.now() })
          recordCall(state, { tool: event.tool, input: event.input, output, content, directory })
        } else {
          recordCall(state, { tool: event.tool, input: event.input, error: event.error.message, directory })
        }
        store.save(event.sessionID)
      }),
    )

    // The user's requests, word for word. After a compaction the summary has them only in its own words.
    registrations.push(
      await ctx.session.hook("prompt", async (event) => {
        if (!active()) return
        const state = await store.get(event.sessionID)
        recordRequest(state, event.prompt.text)
        store.save(event.sessionID)
      }),
    )

    // How big the conversation was when OpenCode compacted it. That sets how much T2 may restore.
    // The compaction request is built apart from the agent's requests, so it gets the restoration too. Without it, the
    // request no longer matched the ones before it after the checkpoint, and the provider billed everything from there
    // on as uncached input: 38k tokens per compaction in evaluation, against 5k without lodestar.
    registrations.push(
      await ctx.session.hook("compaction", async (event) => {
        if (!copy.leads()) return
        const messages = event.messages as Message[]
        removeNotices(messages)
        if (!power.on) return
        const state = await store.get(event.sessionID)
        state.compactedTokens = promptSize(event, state.measuredPrompt, state.measuredMessage)
        state.compactedMeasured = state.measuredPrompt
        // A compaction right after the previous one means the context refills fast, so the next restoration stays small.
        state.lean = !!state.snapshot && (state.callsSinceCompaction ?? Number.POSITIVE_INFINITY) <= QUICK_REPEAT_CALLS
        store.save(event.sessionID)
        const key = carried.get(event.sessionID)
        if (on("T2") && key !== undefined) await restoreInto(event.sessionID, event, key)
      }),
    )

    // T2, T6, T4: additions to each request. None of them is saved in the session.
    registrations.push(
      await ctx.session.hook("context", async (event) => {
        if (!copy.leads()) return
        const messages = event.messages as Message[]
        removeNotices(messages)
        carried.delete(event.sessionID)
        if (!power.on) return
        const state = await store.get(event.sessionID)
        let changed = false
        // Notices go near the end of the request, but never in front of the restoration, which stays right after the
        // checkpoint. When the checkpoint is the only message OpenCode sends, the restoration is the last one.
        let floor = 0
        if (on("T2")) {
          const key = await restoreInto(event.sessionID, event)
          if (key !== undefined) {
            carried.set(event.sessionID, key)
            floor = checkpointIndex(messages) + 2
          }
        }
        if (on("T6")) {
          const files = await staleFiles(state)
          const notice = staleNotice(state, files)
          const message = notice ? userMessage(messages, notice) : undefined
          if (files.changed.length + files.deleted.length > 0) changed = true
          if (message) {
            insertNearEnd(messages, message, floor)
            trace({ sessionID: event.sessionID, feature: "T6", changed: files.changed, deleted: files.deleted })
          }
        }
        if (on("T4")) {
          const reminder = recitation(state)
          const message = reminder ? userMessage(messages, reminder) : undefined
          if (message) {
            insertNearEnd(messages, message, floor)
            state.recited = true
            changed = true
            trace({ sessionID: event.sessionID, feature: "T4", toolStreak: state.toolStreak })
          }
        }
        if (changed) store.save(event.sessionID)
      }),
    )

    // /lodestar on, off, or status. Only the copy that leads answers, so a second copy stays quiet.
    registrations.push(
      await ctx.command.transform((editor) =>
        editor.add({
          name: "lodestar",
          description: "Turn lodestar on or off: /lodestar on, off, or status",
          execute: async (input) => {
            if (!copy.leads()) return
            const action = parseAction(input.prompt.text)
            if (action === "on" || action === "off") await power.set(action === "on")
            const text = action ? describe(power) : USAGE
            await ctx.session.synthetic({ sessionID: input.sessionID, text, description: text, resume: false })
          },
        }),
      ),
    )

    const abort = new AbortController()
    async function handle(event: { type: string; data?: Record<string, unknown> }) {
      if (!active()) return
      const data = event.data ?? {}
      const sessionID = typeof data.sessionID === "string" ? data.sessionID : undefined
      if (!sessionID) return
      if (event.type === "session.deleted") {
        carried.delete(sessionID)
        return store.remove(sessionID)
      }
      const state = await store.get(sessionID)
      if (event.type === "session.step.ended") {
        // The size of the next compaction is taken from it, as OpenCode takes it.
        const prompt = promptTokens(data.tokens)
        if (prompt !== undefined) {
          state.measuredPrompt = prompt
          state.measuredMessage = typeof data.assistantMessageID === "string" ? data.assistantMessageID : undefined
        }
        return
      }
      if (event.type === "session.compaction.ended") {
        state.callsSinceCompaction = 0
        // A count from before the compaction says nothing about the next one.
        state.measuredPrompt = undefined
        state.measuredMessage = undefined
        store.save(sessionID)
      }
      if (event.type === "session.text.ended" && typeof data.text === "string" && data.text.trim()) {
        recordText(state, data.text)
        if (state.toolStreak > 0) {
          const note = data.text.trim().replace(/\s+/g, " ")
          state.notes = [...state.notes, note.length > PROGRESS_NOTE_CHARS ? `${note.slice(0, PROGRESS_NOTE_CHARS)}…` : note].slice(
            -PROGRESS_NOTES,
          )
        }
        state.toolStreak = 0
        state.recited = false
        store.save(sessionID)
      }
      if (event.type === "session.skill.activated" && typeof data.name === "string" && typeof data.text === "string") {
        state.skills[data.name] = { name: data.name, text: data.text, at: Date.now() }
        store.save(sessionID)
      }
    }
    void (async () => {
      while (!abort.signal.aborted) {
        try {
          for await (const event of ctx.event.subscribe({ signal: abort.signal, types: [...EVENTS] })) {
            await handle(event as { type: string; data?: Record<string, unknown> }).catch(() => {})
          }
        } catch {}
        if (!abort.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    })()

    return async () => {
      copy.leave()
      abort.abort()
      for (const registration of registrations) await registration.dispose()
    }
  },
})
