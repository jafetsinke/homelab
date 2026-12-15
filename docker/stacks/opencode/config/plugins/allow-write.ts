import { Plugin } from "@opencode/plugin"

const GRANT = "financeAllowWrite"
const FINANCE = "finance"

const writePermissions = [
  { action: "sure_*", resource: "*", effect: "allow" as const },
  { action: "sure_*delete*", resource: "*", effect: "deny" as const },
]

type StoredMessage = {
  type?: string
  metadata?: Record<string, unknown>
}

function isSureWrite(action: string) {
  return action.startsWith("sure_") && !action.startsWith("sure_get_") && !action.includes("delete")
}

function granted(messages: readonly StoredMessage[]) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message?.type !== "user") continue
    return message.metadata?.[GRANT] === true
  }
  return false
}

export default Plugin.define({
  id: "finance-allow-write",
  async setup(ctx) {
    // Sessions whose next admitted prompt is the /allow-write command.
    // The tool list is snapshotted after prompt admission, so the session
    // allow has to be in place before that, and the prompt hook must not clear it.
    const arming = new Set<string>()

    const clearWrite = async (sessionID: string) => {
      const session = await ctx.session.get({ sessionID })
      const permissions = session.permissions ?? []
      if (!permissions.some((rule) => rule.action === "sure_*" && rule.effect === "allow")) return
      await ctx.session.update({
        sessionID,
        permissions: permissions.filter((rule) => rule.action !== "sure_*" && rule.action !== "sure_*delete*"),
      })
    }

    const allowWrite = async (sessionID: string) => {
      await ctx.session.update({ sessionID, permissions: writePermissions })
    }

    await ctx.command.transform((editor) => {
      editor.add({
        name: "allow-write",
        description: "Allow Sure create and update tools for this message. Delete stays denied.",
        execute: async ({ sessionID, prompt, delivery }) => {
          const session = await ctx.session.get({ sessionID })
          const request = prompt.text.trim()
          if (session.agent !== FINANCE) {
            await ctx.session.prompt({
              sessionID,
              text: "/allow-write only enables Sure writes in the finance agent.",
              files: prompt.files,
              agents: prompt.agents,
              skills: prompt.skills,
              delivery,
            })
            return
          }
          arming.add(sessionID)
          await allowWrite(sessionID)
          try {
            await ctx.session.prompt({
              sessionID,
              text: [
                "/allow-write - Sure MCP write calls are enabled for this message only. Use the full conversation history when applying the change, as explicitely requested by me",
                request,
              ]
                .filter((line) => line.length > 0)
                .join("\n\n"),
              files: prompt.files,
              agents: prompt.agents,
              skills: prompt.skills,
              metadata: { [GRANT]: true },
              delivery,
            })
          } finally {
            arming.delete(sessionID)
          }
        },
      })
    })

    await ctx.session.hook("prompt", async (event) => {
      if (arming.has(event.sessionID) || event.metadata?.[GRANT] === true) {
        await allowWrite(event.sessionID)
        return
      }
      await clearWrite(event.sessionID)
    })

    await ctx.session.hook("experimental.idle", async (event) => {
      if (arming.has(event.sessionID)) return
      await clearWrite(event.sessionID)
    })

    await ctx.permission.hook("evaluate", async (event) => {
      if (!isSureWrite(event.action)) return
      if (event.agent !== FINANCE) {
        event.effect = "deny"
        event.message = "Sure writes are only available in the finance agent."
        return
      }
      const messages = await ctx.session.context({ sessionID: event.sessionID })
      if (granted(messages)) {
        event.effect = "allow"
        return
      }
      event.effect = "deny"
      event.message = "Sure writes are only available for the /allow-write message."
    })
  },
})
