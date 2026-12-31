import { describe, expect, it } from "vitest";
import {
  buildAgentMentionPrompt,
  BUILTIN_AGENT_TEMPLATES,
  deleteCustomAgentPersona,
  loadAllAgentPersonas,
  saveCustomAgentPersona,
  type PersonaStorageAdapter,
} from "./agentPersonas.ts";

function makeMemoryStorage(): PersonaStorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k),
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("agentPersonas", () => {
  it("loads curated built-in specialist agent templates", () => {
    const storage = makeMemoryStorage();
    const all = loadAllAgentPersonas(storage);
    expect(all.length).toBe(BUILTIN_AGENT_TEMPLATES.length);
    expect(all.some((a) => a.id === "chief-of-staff")).toBe(true);
    expect(all.some((a) => a.id === "repo-watcher")).toBe(true);
  });

  it("saves, lists, and deletes custom specialist agents cleanly", () => {
    const storage = makeMemoryStorage();
    const saved = saveCustomAgentPersona(
      {
        name: "Release Captain",
        role: "TestFlight & Mobile QA",
        instructions: "Verify iOS and Android builds before cutting a release.",
        category: "engineering",
      },
      storage,
    );
    expect(saved.persona.builtIn).toBe(false);
    expect(saved.all[0]?.name).toBe("Release Captain");

    const afterDelete = deleteCustomAgentPersona(saved.persona.id, storage);
    expect(afterDelete.some((p) => p.id === saved.persona.id)).toBe(false);
  });

  it("formats @-mention prompts cleanly", () => {
    const chief = BUILTIN_AGENT_TEMPLATES[0]!;
    expect(buildAgentMentionPrompt(chief, "Summarize today")).toBe(
      "@Chief of Staff (Daily Briefing & Priorities): Summarize today",
    );
  });
});
