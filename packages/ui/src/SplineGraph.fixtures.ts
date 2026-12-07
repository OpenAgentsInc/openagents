import type { SplineGraphEdge, SplineGraphNode, SplineGraphRing } from "./SplineGraph.ts"

/**
 * Fixtures for the `SplineGraph` stories and tests: 3, 8, 20 and 60 nodes.
 * Plain data, no clock and no randomness.
 */
export interface SplineGraphFixture {
  readonly label: string
  readonly rootId: string
  readonly nodes: ReadonlyArray<SplineGraphNode>
  readonly edges: ReadonlyArray<SplineGraphEdge>
}

const spokes = (rootId: string, nodes: ReadonlyArray<SplineGraphNode>): Array<SplineGraphEdge> =>
  nodes.filter((node) => node.id !== rootId).map((node) => ({ from: rootId, to: node.id }))

const three: ReadonlyArray<SplineGraphNode> = [
  { id: "you", label: "You", kind: "person" },
  { id: "studio", label: "Studio", ring: "ok" },
  { id: "laptop", label: "Laptop", ring: "idle" }
]

const eight: ReadonlyArray<SplineGraphNode> = [
  { id: "you", label: "You", kind: "person" },
  { id: "studio", label: "Studio", ring: "ok", group: "machines" },
  { id: "laptop", label: "Laptop", ring: "idle", group: "machines" },
  { id: "mini", label: "Mini", ring: "working", group: "machines" },
  { id: "tower", label: "Tower", ring: "alert", group: "machines" },
  { id: "website", label: "Website", ring: "ok", group: "sandboxes" },
  { id: "research", label: "Research", ring: "idle", group: "sandboxes" },
  { id: "mobile", label: "Mobile app", ring: "idle", group: "sandboxes" }
]

const teams: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]> = [
  ["platform", "Platform", ["Ada", "Grace", "Linus", "Margaret", "Ken"]],
  ["design", "Design", ["Dieter", "Susan", "Paula"]],
  ["research", "Research", ["Alan", "Barbara", "Claude", "Edsger"]],
  ["growth", "Growth", ["Hedy", "Radia", "Tim"]]
]

const twentyNodes: Array<SplineGraphNode> = [{ id: "personal", label: "Personal", ring: "current" }]
const twentyEdges: Array<SplineGraphEdge> = []
for (const [id, label, members] of teams) {
  twentyNodes.push({ id, label, ring: id === "platform" ? "ok" : "idle", kind: "thing" })
  twentyEdges.push({ from: "personal", to: id })
  for (const member of members) {
    const memberId = `${id}-${member.toLowerCase()}`
    twentyNodes.push({ id: memberId, label: member, kind: "person", quiet: true, group: id })
    twentyEdges.push({ from: id, to: memberId })
  }
}

const words = [
  "Atlas", "Birch", "Cedar", "Delta", "Ember", "Fjord", "Grove", "Harbor", "Iris", "Juniper",
  "Kestrel", "Lumen", "Maple", "Nimbus", "Onyx", "Pine", "Quartz", "Reef", "Sage", "Tundra"
]
const rings: ReadonlyArray<SplineGraphRing> = ["ok", "idle", "idle", "working", "idle", "alert", "idle", "ok"]
const sixty: Array<SplineGraphNode> = [{ id: "you", label: "You", kind: "person" }]
for (let index = 0; index < 59; index++) {
  const word = words[index % words.length] as string
  const round = Math.floor(index / words.length)
  sixty.push({
    id: `node-${index + 1}`,
    label: round === 0 ? word : `${word} ${round + 1}`,
    ring: rings[index % rings.length] as SplineGraphRing,
    kind: index % 9 === 4 ? "agent" : "thing",
    group: `group-${Math.floor(index / 10)}`
  })
}

export const splineGraphFixtures: Readonly<Record<3 | 8 | 20 | 60, SplineGraphFixture>> = {
  3: { label: "Machines", rootId: "you", nodes: three, edges: spokes("you", three) },
  8: { label: "Machines", rootId: "you", nodes: eight, edges: spokes("you", eight) },
  20: { label: "Teams", rootId: "personal", nodes: twentyNodes, edges: twentyEdges },
  60: { label: "Machines", rootId: "you", nodes: sixty, edges: spokes("you", sixty) }
}
