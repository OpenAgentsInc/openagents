import { describe, expect, it, vi } from "vitest";
import {
  acceptScheduleProposal,
  extractAgentCardsFromEvents,
  extractCitationChips,
  resolveScheduleProposal,
  selectChoiceCardOption,
  updateConnectorAuthState,
  type ScheduleProposalCardModel,
} from "./agentCards.ts";
import { parseRawSseEvents } from "./transcriptParser.ts";

describe("agentCards", () => {
  describe("ChoiceCardModel extraction & state transitions", () => {
    it("extracts ChoiceCard from ask_question tool calls and locks selection from result or follow-up turn", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":1,"prompt":"Help me kick off mobile","seq":1}',
        'data: {"type":"turn_event","turnNumber":1,"seq":2,"event":{"_tag":"ToolCallStart","id":"q_1","name":"ask_question","rawArgs":"{\\"question\\":\\"Where should I start on the mobile app?\\",\\"options\\":[{\\"letter\\":\\"A\\",\\"label\\":\\"Auth & onboarding\\",\\"detail\\":\\"WorkOS + Keychain\\"},{\\"letter\\":\\"B\\",\\"label\\":\\"Inline agent cards\\"},{\\"letter\\":\\"C\\",\\"label\\":\\"Live voice call\\"}]}"}}',
        'data: {"type":"turn_complete","turnNumber":1,"seq":3}',
        'data: {"type":"turn_start","turnNumber":2,"prompt":"B","seq":4}',
        'data: {"type":"turn_complete","turnNumber":2,"seq":5}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.choiceCards).toHaveLength(1);
      const card = extracted.choiceCards[0]!;
      expect(card.id).toBe("q_1");
      expect(card.question).toBe("Where should I start on the mobile app?");
      expect(card.options).toEqual([
        { letter: "A", label: "Auth & onboarding", detail: "WorkOS + Keychain" },
        { letter: "B", label: "Inline agent cards" },
        { letter: "C", label: "Live voice call" },
      ]);
      expect(card.selectedLetter).toBe("B");
      expect(card.turnNumber).toBe(1);
    });

    it("extracts top-level choice_card events and applies selectChoiceCardOption transitions", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":3,"prompt":"Book intro with Jordan","seq":10}',
        'data: {"type":"choice_card","turnNumber":3,"seq":11,"id":"slot_pick","question":"Found three openings. Pick one:","options":["Tomorrow 9:30 AM","Tomorrow 2:00 PM","Friday 11:00 AM"]}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.choiceCards).toHaveLength(1);
      const initial = extracted.choiceCards[0]!;
      expect(initial.selectedLetter).toBeUndefined();
      expect(initial.options.map((o) => o.letter)).toEqual(["A", "B", "C"]);

      const selected = selectChoiceCardOption(initial, "C");
      expect(selected.selectedLetter).toBe("C");

      // Invalid letter outside present options leaves card unchanged.
      const unchanged = selectChoiceCardOption(initial, "D");
      expect(unchanged).toBe(initial);
    });

    it("supports multi-question ask_question payloads and ToolCallResult selection", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":1,"prompt":"Configure deploy","seq":1}',
        'data: {"type":"turn_event","turnNumber":1,"seq":2,"event":{"_tag":"ToolCallStart","id":"multi_q","name":"ask_question","rawArgs":"{\\"questions\\":[{\\"id\\":\\"env_q\\",\\"question\\":\\"Target environment?\\",\\"options\\":[\\"Staging\\",\\"Production\\"]},{\\"id\\":\\"notif_q\\",\\"question\\":\\"Notify Slack?\\",\\"options\\":[\\"Yes\\",\\"No\\"]}]}"}}',
        'data: {"type":"choice_selected","turnNumber":1,"seq":3,"cardId":"env_q","letter":"A"}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.choiceCards).toHaveLength(2);
      expect(extracted.choiceCards[0]?.id).toBe("env_q");
      expect(extracted.choiceCards[0]?.selectedLetter).toBe("A");
      expect(extracted.choiceCards[1]?.id).toBe("notif_q");
      expect(extracted.choiceCards[1]?.selectedLetter).toBeUndefined();
    });
  });

  describe("ConnectorAuthCardModel extraction & state transitions", () => {
    it("extracts ConnectorAuthCard from connector_auth_card events and updates live on connector_connected", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":1,"prompt":"Check my waiting emails","seq":1}',
        'data: {"type":"connector_auth_card","turnNumber":1,"seq":2,"id":"conn_gmail_1","connectorId":"gmail","name":"Gmail","verified":true,"pitch":"Search threads waiting on your reply and draft quick responses.","connected":false,"authUrl":"https://openagents.com/api/v1/connectors/gmail/oauth"}',
        'data: {"type":"connector_connected","turnNumber":1,"seq":3,"connectorId":"gmail","connected":true}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.connectorAuthCards).toHaveLength(1);
      const card = extracted.connectorAuthCards[0]!;
      expect(card).toEqual({
        id: "conn_gmail_1",
        connectorId: "gmail",
        name: "Gmail",
        verified: true,
        pitch: "Search threads waiting on your reply and draft quick responses.",
        connected: true,
        authUrl: "https://openagents.com/api/v1/connectors/gmail/oauth",
        turnNumber: 1,
      });
    });

    it("extracts ConnectorAuthCard from request_connector_auth tool call and applies updateConnectorAuthState", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":2,"prompt":"Check open PRs","seq":10}',
        'data: {"type":"turn_event","turnNumber":2,"seq":11,"event":{"_tag":"ToolCallStart","id":"call_gh","name":"request_connector_auth","rawArgs":"{\\"connectorId\\":\\"github\\",\\"pitch\\":\\"Inspect open PRs and issues in OpenAgentsInc/app.\\",\\"verified\\":true}"}}',
        'data: {"type":"turn_event","turnNumber":2,"seq":12,"event":{"_tag":"ToolCallResult","id":"call_gh","name":"request_connector_auth","ok":true,"fullOutput":"{\\"connected\\":false,\\"authUrl\\":\\"https://openagents.com/api/v1/connectors/github/oauth\\"}"}}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.connectorAuthCards).toHaveLength(1);
      const initial = extracted.connectorAuthCards[0]!;
      expect(initial.name).toBe("GitHub");
      expect(initial.connected).toBe(false);
      expect(initial.authUrl).toBe("https://openagents.com/api/v1/connectors/github/oauth");

      const connected = updateConnectorAuthState(initial, true);
      expect(connected.connected).toBe(true);
      expect(updateConnectorAuthState(connected, true)).toBe(connected);
    });
  });

  describe("ScheduleProposalCardModel extraction, transitions & acceptScheduleProposal", () => {
    it("extracts ScheduleProposalCard from propose_schedule tool calls & schedule_proposal_card events", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":4,"prompt":"Summarize openagents repo","seq":20}',
        'data: {"type":"turn_event","turnNumber":4,"seq":21,"event":{"_tag":"ToolCallStart","id":"sched_1","name":"propose_schedule","rawArgs":"{\\"summary\\":\\"Want me to keep an eye on the openagents repo for you? Every morning I will send a short rundown.\\",\\"cronExpression\\":\\"0 8 * * *\\",\\"gateCommand\\":\\"git fetch --dry-run\\"}"}}',
        'data: {"type":"schedule_proposal_card","turnNumber":4,"seq":22,"id":"sched_2","summary":"Weekly Friday release digest","cronExpression":"0 16 * * 5","cadenceLabel":"Yes, every Friday","status":"pending"}',
        'data: {"type":"schedule_dismissed","turnNumber":4,"seq":23,"proposalId":"sched_2"}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.scheduleProposalCards).toHaveLength(2);

      const first = extracted.scheduleProposalCards[0]!;
      expect(first.id).toBe("sched_1");
      expect(first.cronExpression).toBe("0 8 * * *");
      expect(first.cadenceLabel).toBe("Yes, every morning");
      expect(first.gateCommand).toBe("git fetch --dry-run");
      expect(first.status).toBe("pending");

      const accepted = resolveScheduleProposal(first, "accepted");
      expect(accepted.status).toBe("accepted");

      const second = extracted.scheduleProposalCards[1]!;
      expect(second.id).toBe("sched_2");
      expect(second.status).toBe("dismissed");
    });

    it("posts to Cloud Agents triggers endpoint via acceptScheduleProposal", async () => {
      const proposal: ScheduleProposalCardModel = {
        id: "sched_cloud_1",
        summary: "Morning repo rundown",
        cronExpression: "0 8 * * *",
        cadenceLabel: "Yes, every morning",
        status: "pending",
        gateCommand: "gh pr list --json number",
        turnNumber: 1,
      };

      const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
        return new Response(JSON.stringify({ triggerId: "trg_123" }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      });

      const result = await acceptScheduleProposal(
        {
          kind: "cloud",
          cloudAgentId: "agent_abc",
          authToken: "oa_tok_test",
          apiBaseUrl: "https://openagents.com",
        },
        proposal,
        { fetchImpl: fetchMock },
      );

      expect(result.ok).toBe(true);
      expect(result.triggerId).toBe("trg_123");
      expect(result.endpoint).toBe("https://openagents.com/api/v1/cloud-agents/agent_abc/triggers");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
      expect(calledUrl).toBe("https://openagents.com/api/v1/cloud-agents/agent_abc/triggers");
      expect(calledInit?.method).toBe("POST");
      const headers = calledInit?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer oa_tok_test");
      const payload = JSON.parse(String(calledInit?.body)) as Record<string, unknown>;
      expect(payload.cronExpression).toBe("0 8 * * *");
      expect(payload.gateCommand).toBe("gh pr list --json number");
    });

    it("posts to paired daemon cron endpoint via acceptScheduleProposal and surfaces errors cleanly", async () => {
      const proposal: ScheduleProposalCardModel = {
        id: "sched_daemon_1",
        summary: "Run nightly tests",
        cronExpression: "0 2 * * *",
        cadenceLabel: "Yes, every night",
        status: "pending",
        turnNumber: 2,
      };

      const fetchOk = vi.fn<typeof globalThis.fetch>(async () => {
        return new Response(JSON.stringify({ id: "cron_99" }), { status: 200 });
      });

      const okRes = await acceptScheduleProposal(
        {
          kind: "daemon",
          activeUrl: "http://127.0.0.1:49375",
          sessionToken: "sess_tok",
          sessionId: "sess_1",
        },
        proposal,
        { fetchImpl: fetchOk },
      );

      expect(okRes.ok).toBe(true);
      expect(okRes.triggerId).toBe("cron_99");
      expect(okRes.endpoint).toBe("http://127.0.0.1:49375/api/session/sess_1/cron");

      const fetchErr = vi.fn<typeof globalThis.fetch>(async () => {
        return new Response(JSON.stringify({ error: "Invalid cron expression" }), { status: 400 });
      });

      const errRes = await acceptScheduleProposal(
        {
          kind: "daemon",
          activeUrl: "http://127.0.0.1:49375",
          sessionToken: "sess_tok",
        },
        proposal,
        { fetchImpl: fetchErr },
      );

      expect(errRes.ok).toBe(false);
      expect(errRes.status).toBe(400);
      expect(errRes.endpoint).toBe("http://127.0.0.1:49375/api/cron");
      expect(errRes.error).toBe("Invalid cron expression");
    });

    it("accepts a PairedHostRecord directly and rejects empty cron expressions before fetching", async () => {
      const fetchMock = vi.fn<typeof globalThis.fetch>(async () => {
        return new Response(JSON.stringify({ trigger: { id: "trg_host_1" } }), { status: 201 });
      });

      const hostRecord = {
        serverId: "srv_1",
        hostName: "MacBook Pro",
        version: "0.7.0",
        activeUrl: "http://192.168.1.10:49375/",
        activeKind: "lan" as const,
        sessionToken: "host_tok",
        deviceId: "dev_1",
        expiresAt: "2027-01-01T00:00:00Z",
        candidateUrls: [],
      };

      const res = await acceptScheduleProposal(
        hostRecord,
        {
          id: "sched_host",
          summary: "Check repo health",
          cronExpression: "0 9 * * 1-5",
          cadenceLabel: "Yes, every weekday",
          status: "pending",
          turnNumber: 1,
        },
        { fetchImpl: fetchMock },
      );

      expect(res.ok).toBe(true);
      expect(res.triggerId).toBe("trg_host_1");
      expect(res.endpoint).toBe("http://192.168.1.10:49375/api/cron");

      const invalid = await acceptScheduleProposal(
        hostRecord,
        {
          id: "sched_bad",
          summary: "Missing cron",
          cronExpression: "   ",
          cadenceLabel: "Yes",
          status: "pending",
          turnNumber: 1,
        },
        { fetchImpl: fetchMock },
      );
      expect(invalid.ok).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("CitationChipModel extraction", () => {
    it("detects provider links, bare #1234 GitHub refs, and inline file paths while ignoring bundle IDs and code blocks", () => {
      const md = [
        "Reviewed [GitHub #15071](https://github.com/OpenAgentsInc/openagents/issues/15071),",
        "[Linear ENG-42](https://linear.app/openagents/issue/ENG-42),",
        "[Slack #mobile](https://openagents.slack.com/archives/C123),",
        "[Notion MVP Spec](https://www.notion.so/openagents/MVP-Spec),",
        "and [OpenAgents Docs](https://openagents.com/docs).",
        "Also tracked in #1234 (already mentioned #15071 should not duplicate; hex #000000 and #1234ab ignored).",
        "Updated `src/App.tsx`, `NEEDS_OWNER.md`, and `src/host/agentCards.ts:42` for `com.openagents.app`.",
        "```ts",
        "const ignored = '#9999'; // `ignored/file.ts`",
        "```",
      ].join("\n");

      const chips = extractCitationChips(md);
      expect(chips).toEqual([
        {
          kind: "github",
          label: "#15071",
          url: "https://github.com/OpenAgentsInc/openagents/issues/15071",
        },
        {
          kind: "linear",
          label: "ENG-42",
          url: "https://linear.app/openagents/issue/ENG-42",
        },
        {
          kind: "slack",
          label: "#mobile",
          url: "https://openagents.slack.com/archives/C123",
        },
        {
          kind: "notion",
          label: "MVP Spec",
          url: "https://www.notion.so/openagents/MVP-Spec",
        },
        {
          kind: "web",
          label: "OpenAgents Docs",
          url: "https://openagents.com/docs",
        },
        {
          kind: "file",
          label: "src/App.tsx",
          filePath: "src/App.tsx",
        },
        {
          kind: "file",
          label: "NEEDS_OWNER.md",
          filePath: "NEEDS_OWNER.md",
        },
        {
          kind: "file",
          label: "src/host/agentCards.ts",
          filePath: "src/host/agentCards.ts",
        },
        {
          kind: "github",
          label: "#1234",
        },
      ]);
    });
  });

  describe("PlanChecklistModel extraction", () => {
    it("extracts and updates PlanChecklist across update_steps and TodoWrite tool calls", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":1,"prompt":"Implement cards","seq":1}',
        'data: {"type":"turn_event","turnNumber":1,"seq":2,"event":{"_tag":"ToolCallStart","id":"t1","name":"TodoWrite","rawArgs":"{\\"todos\\":[{\\"id\\":\\"1\\",\\"content\\":\\"Parse SSE cards\\",\\"status\\":\\"completed\\"},{\\"id\\":\\"2\\",\\"content\\":\\"Build Nitro UI cards\\",\\"status\\":\\"in_progress\\"},{\\"id\\":\\"3\\",\\"content\\":\\"Write Vitest tests\\",\\"status\\":\\"pending\\"}]}"}}',
        'data: {"type":"turn_event","turnNumber":1,"seq":3,"event":{"_tag":"ToolCallStart","id":"t2","name":"update_steps","rawArgs":"{\\"steps\\":[{\\"id\\":\\"1\\",\\"title\\":\\"Parse SSE cards\\",\\"status\\":\\"done\\"},{\\"id\\":\\"2\\",\\"title\\":\\"Build Nitro UI cards\\",\\"status\\":\\"done\\"},{\\"id\\":\\"3\\",\\"title\\":\\"Write Vitest tests\\",\\"status\\":\\"failed\\"},{\\"id\\":\\"4\\",\\"title\\":\\"Optional polish\\",\\"status\\":\\"skipped\\"}]}"}}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.planChecklists).toHaveLength(1);
      const plan = extracted.planChecklists[0]!;
      expect(plan.turnNumber).toBe(1);
      expect(plan.doneCount).toBe(2);
      expect(plan.totalCount).toBe(4);
      expect(plan.steps.map((s) => s.status)).toEqual(["done", "done", "failed", "skipped"]);
    });

    it("keeps checklists from separate turns distinct and parses turn_event structured card tags", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":1,"prompt":"Turn 1","seq":1}',
        'data: {"type":"turn_event","turnNumber":1,"seq":2,"event":{"_tag":"PlanChecklist","steps":[{"title":"Step 1","status":"done"}]}}',
        'data: {"type":"turn_event","turnNumber":1,"seq":3,"event":{"_tag":"ChoiceCard","id":"c_tag","question":"Continue?","options":["Yes","No"]}}',
        'data: {"type":"turn_event","turnNumber":1,"seq":4,"event":{"_tag":"ConnectorAuthCard","id":"conn_tag","connectorId":"slack","pitch":"Read team channel updates."}}',
        'data: {"type":"turn_event","turnNumber":1,"seq":5,"event":{"_tag":"ScheduleProposalCard","id":"sched_tag","summary":"Hourly status check","cronExpression":"0 * * * *"}}',
        'data: {"type":"turn_start","turnNumber":2,"prompt":"Turn 2","seq":6}',
        'data: {"type":"plan_checklist","turnNumber":2,"seq":7,"steps":[{"title":"Second plan","status":"in_progress"}]}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.planChecklists).toHaveLength(2);
      expect(extracted.planChecklists[0]?.turnNumber).toBe(1);
      expect(extracted.planChecklists[0]?.doneCount).toBe(1);
      expect(extracted.planChecklists[1]?.turnNumber).toBe(2);
      expect(extracted.planChecklists[1]?.doneCount).toBe(0);
      expect(extracted.choiceCards[0]?.id).toBe("c_tag");
      expect(extracted.connectorAuthCards[0]?.name).toBe("Slack");
      expect(extracted.scheduleProposalCards[0]?.cadenceLabel).toBe("Yes, every hour");
    });
  });

  describe("UserReactionMap extraction", () => {
    it("maps user_reaction events and reaction metadata per turnNumber with latest emoji winning", () => {
      const sse = [
        'data: {"type":"turn_start","turnNumber":1,"prompt":"Building our new mobile app","seq":1}',
        'data: {"type":"user_reaction","turnNumber":1,"emoji":"👍","seq":2}',
        'data: {"type":"turn_start","turnNumber":2,"prompt":"Check CI","seq":3,"metadata":{"userReaction":"eyes"}}',
        'data: {"type":"turn_event","turnNumber":2,"seq":4,"event":{"_tag":"UserReaction","reaction":"✅"}}',
        'data: {"type":"turn_start","turnNumber":3,"prompt":"Ignore unknown emoji","seq":5,"reaction":"🚀"}',
      ].join("\n");

      const extracted = extractAgentCardsFromEvents(parseRawSseEvents(sse));
      expect(extracted.userReactions).toEqual({
        1: "👍",
        2: "✅",
      });
    });
  });
});
