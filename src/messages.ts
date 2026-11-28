import type { Message } from "@opencode/ai/effect"
import { estimateTokens } from "./tokens"

const CHECKPOINT = "<conversation-checkpoint>"

/** A request as OpenCode's `context` and `compaction` hooks pass it. */
export interface RequestShape {
  readonly system?: unknown
  readonly tools?: unknown
  readonly messages: readonly Message[]
}

/** An estimate of the messages' contents. */
export function contentTokens(messages: readonly Message[]): number {
  return estimateTokens(JSON.stringify(messages.map((message) => (message as { content?: unknown }).content)))
}

/**
 * An estimate of the system prompt from its text only. Since OpenCode 2.2.5 the instructions part also carries each
 * source's text in its metadata, which the model never sees.
 */
function systemTokens(system: unknown): number {
  if (!Array.isArray(system)) return estimateTokens(JSON.stringify(system ?? []))
  return system.reduce((sum: number, part) => {
    const text = (part as { text?: unknown } | undefined)?.text
    return sum + (typeof text === "string" ? estimateTokens(text) : estimateTokens(JSON.stringify(part ?? "")))
  }, 0)
}

/** An estimate of the whole request: the system prompt, the tool definitions, and the messages. */
export function requestTokens(request: RequestShape): number {
  return systemTokens(request.system) + estimateTokens(JSON.stringify(request.tools ?? {})) + contentTokens(request.messages)
}

/**
 * The request's size the way OpenCode 2.2 sizes it to decide on compaction: the provider's count of the latest
 * response's prompt, plus an estimate of that response and what came after it, which the count doesn't cover. Characters
 * alone miss the system prompt's real size and overstate a conversation whose old reasoning the provider drops. Without
 * a count, the whole request is estimated. `measuredID` is the response the count came with: its event can arrive after
 * the next step has ended, and the estimate then starts from that response, not from the latest one.
 */
export function promptSize(request: RequestShape, measured: number | undefined, measuredID?: string): number {
  if (measured === undefined) return requestTokens(request)
  const messages = request.messages
  const counted = measuredID === undefined ? -1 : messages.findIndex((message) => (message as { id?: unknown }).id === measuredID)
  const reply = counted >= 0 ? counted : messages.findLastIndex((message) => message.role === "assistant")
  return measured + (reply < 0 ? 0 : contentTokens(messages.slice(reply)))
}

type Part = { readonly type: string; readonly [key: string]: unknown }

function parts(message: Message): readonly Part[] {
  const content = (message as { content: unknown }).content
  if (typeof content === "string") return [{ type: "text", text: content }]
  return Array.isArray(content) ? (content as Part[]) : []
}

export function textOf(message: Message): string {
  return parts(message)
    .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n")
}

/** Index of the message OpenCode builds from the latest compaction summary, or -1. */
export function checkpointIndex(messages: readonly Message[]): number {
  return messages.findLastIndex((message) => message.role === "user" && textOf(message).startsWith(CHECKPOINT))
}

/**
 * Makes a user message with the host's own Message class, taken from a message already in the request.
 * Plugins can't load @opencode/ai themselves, so there is no other way to build one. Returns undefined if the
 * class doesn't look as expected, and the caller then leaves the request alone.
 */
export function userMessage(messages: readonly Message[], text: string): Message | undefined {
  const parts = [{ type: "text", text }]
  // OpenCode 2.1 to 2.2.5: one Message class with a static `user`.
  const host = messages[0]?.constructor as { user?: (content: string) => Message } | undefined
  if (typeof host?.user === "function") return host.user(text)
  // OpenCode 2.2.6 to 2.3.0: one class per role, and a user message is built from its fields.
  const sample = messages.find((message) => message.role === "user")
  const own = sample?.constructor
  if (typeof own === "function" && (own as unknown) !== Object) {
    try {
      const made = new (own as unknown as new (fields: object) => Message)({ role: "user", content: parts })
      if (made.role === "user") return made
    } catch {}
  }
  // From 2.3.2 a request message that carries stored metadata is a plain object, and OpenCode builds its own message
  // class from every message that has `metadata` once the hooks are done, so a plain object with empty metadata works.
  if (messages.some((message) => "metadata" in message)) return { role: "user", content: parts, metadata: {} } as unknown as Message
  return undefined
}

/** The lines `/lodestar` posts to the conversation. They are for the user, and the model doesn't need to read them. */
const NOTICE = /^lodestar (is (on|off)\.|did not understand)/

export function removeNotices(messages: Message[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const text = textOf(messages[index] as Message)
    if (text.length < 300 && NOTICE.test(text)) messages.splice(index, 1)
  }
}

/** Inserts a reminder at the end of the request, before the user's newest message when that comes last. */
export function insertNearEnd(messages: Message[], message: Message, notBefore = 0) {
  const at = messages.at(-1)?.role === "user" ? messages.length - 1 : messages.length
  messages.splice(Math.max(at, notBefore), 0, message)
}
