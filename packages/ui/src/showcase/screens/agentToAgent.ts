import type { StoryH, StoryMessage } from "../../library/story.ts"
import { Row, RowList } from "../../Row.ts"
import { SplineGraph, type SplineGraphEdge, type SplineGraphNode, type SplineGraphState } from "../../SplineGraph.ts"
import { ScreenFrame, type ScreenHost, ScreenPane, ScreenText } from "./frame.ts"

/** Each person's agent in one team. `you` is the session that asks. */
const agents: ReadonlyArray<SplineGraphNode> = [
  { id: "you", label: "You", kind: "agent", ring: "current" },
  { id: "mara", label: "Mara", kind: "agent", ring: "working", stateLabel: "Answering" },
  { id: "theo", label: "Theo", kind: "agent" },
  { id: "ines", label: "Ines", kind: "agent" },
  { id: "noor", label: "Noor", kind: "agent" },
  { id: "kai", label: "Kai", kind: "agent" },
  { id: "jun", label: "Jun", kind: "agent" }
]

const edges: ReadonlyArray<SplineGraphEdge> = agents
  .filter((agent) => agent.id !== "you")
  .map((agent) => ({ from: "you", to: agent.id }))

export const agentIds = agents.map((agent) => agent.id)

export interface AgentToAgentScreenOptions {
  /** The agent being asked. Its edge to `you` is the bright one. */
  readonly asked: string
  readonly onState: (state: SplineGraphState) => StoryMessage
}

/** One session asks a teammate's agent, and gets an answer that teammate allowed. */
export const AgentToAgentScreen = (h: StoryH, host: ScreenHost, options: AgentToAgentScreenOptions) =>
  ScreenFrame(h, host, {
    name: "agent-to-agent",
    title: "Team",
    place: "teams",
    children: [
      ScreenPane(h, {
        children: [
          h.div.class("oa-screen-graph").children(
            SplineGraph(h, {
              label: "Team agents",
              nodes: agents,
              edges,
              rootId: "you",
              state: { view: "graph", selectedId: options.asked === "" ? null : options.asked, focusedId: null },
              onState: options.onState,
              pans: false,
              testId: "team-graph"
            })
          ),
          h.div.class("oa-screen-exchange").children(
            ScreenText(h, "What did we promise the Harbor account about late cancellations?", { lead: true, by: "You" }),
            ScreenText(
              h,
              "Credit for anything cancelled inside two days, and a full refund if we cancel. Mara agreed it on the renewal call and wrote it into the account plan.",
              { by: "Mara's agent" }
            ),
            RowList(h, {
              label: "How it answered",
              className: "oa-screen-rows",
              children: [
                Row(h, {
                  key: "sources",
                  ring: { state: "idle", settled: true, label: "Sources" },
                  pair: { primary: "2 sources", muted: "Renewal call notes, account plan" },
                  size: "settings"
                }),
                Row(h, {
                  key: "rule",
                  ring: { state: "semantic", tone: "ok", label: "Allowed" },
                  pair: { primary: "Allowed", muted: "Mara shares customer commitments" },
                  size: "settings",
                  testId: "team-rule"
                })
              ]
            })
          )
        ]
      })
    ]
  })
