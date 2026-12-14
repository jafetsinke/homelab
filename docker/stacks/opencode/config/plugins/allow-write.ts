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
    const clearWrite = async (sessionID: string) => {
      const session = await ctx.session.get({ sessionID })
      const permissions = session.permissions ?? []
      if (!permissions.some((rule) => rule.action === "sure_*" && rule.effect === "allow")) return
      await ctx.session.update({
        sessionID,
        permissions: permissions.filter((rule) => rule.action !== "sure_*" && rule.action !== "sure_*delete*"),
      })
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
          await ctx.session.prompt({
            sessionID,
            text: [
              "Sure writes are enabled for this message only. Use the full conversation when applying the change.",
              "Delete is never allowed: do not call delete_transaction, delete_category, or any other delete tool.",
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
        },
      })
    })

    await ctx.session.hook("context", async (event) => {
      if (event.agent !== FINANCE) {
        await clearWrite(event.sessionID)
        return
      }
      const messages = await ctx.session.context({ sessionID: event.sessionID })
      if (!granted(messages)) {
        await clearWrite(event.sessionID)
        return
      }
      await ctx.session.update({ sessionID: event.sessionID, permissions: writePermissions })
    })

    await ctx.session.hook("experimental.idle", async (event) => {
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
