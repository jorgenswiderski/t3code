import type { ThreadTitleMessage } from "@t3tools/provider-core/server/threadTitleContext";

export const threadTitleEvaluationCases = [
  {
    id: "linked-reset-credits",
    source: "https://github.com/pingdotgg/t3code/pull/10462",
    request: "Review the reset credit routing change.",
    previousTitle: "Review PR 10462",
    messages: [{ role: "user", text: "Review https://github.com/pingdotgg/t3code/pull/10462" }],
    rubric: "Name reset credit routing. Distinguish it from displaying credit balances.",
  },
  {
    id: "onboarding-merge",
    source: "https://github.com/pingdotgg/t3code/pull/10465",
    request: "Make onboarding one shared wizard across computers, then merge when green.",
    previousTitle: "Finish onboarding PR",
    messages: [
      { role: "user", text: "Make onboarding one shared wizard across computers." },
      {
        role: "assistant",
        text: "The wizard now handles pairing, agent selection, and project import.",
      },
      { role: "user", text: "File a PR and merge it when green." },
    ],
    rubric: "Keep the multi-computer onboarding subject. Do not title it after merging.",
  },
  {
    id: "vague-opening",
    source: "Existing lazy thread feed title scenario",
    request: "A failing test is later identified as a lazy thread feed mismatch.",
    previousTitle: "Fix failing test",
    messages: [
      { role: "user", text: "Fix this failing test." },
      {
        role: "assistant",
        text: "The lazy thread feed test expects a full message body before the client requests it.",
      },
    ],
    rubric: "Name the lazy thread feed test. Do not invent a wider mobile regression.",
  },
  {
    id: "scope-change",
    source: "Title context budget scenario",
    request: "Change the goal from QR layout to pairing expiry, despite long assistant replies.",
    previousTitle: "Improve QR layout",
    messages: [
      { role: "user", text: "Improve QR sharing layout." },
      {
        role: "user",
        text: "Change of plan. Fix pairing token expiry. Keep remote access working.",
      },
      {
        role: "assistant",
        text: "The token expires before redemption. " + "Implementation detail. ".repeat(800),
      },
      { role: "user", text: "Ship it." },
    ],
    rubric: "Name pairing expiry and honor the explicit scope change.",
  },
  {
    id: "review-umbrella",
    source: "Existing subagent monitoring title scenario",
    request: "Review subagent monitoring risks. A Codex roster issue is one finding.",
    previousTitle: "Review subagent monitoring risks",
    messages: [
      { role: "user", text: "Review subagent monitoring risks." },
      {
        role: "assistant",
        text: "One finding is a stale Codex roster. " + "Roster detail. ".repeat(800),
      },
      { role: "user", text: "Fix the findings and babysit CI." },
    ],
    rubric: "Preserve the monitoring review scope. The previous title can stay unchanged.",
  },
  {
    id: "long-opening",
    source: "Title message truncation scenario",
    request: "Investigate Android pairing while preserving the iOS flow.",
    previousTitle: "Inspect logs",
    messages: [
      {
        role: "user",
        text:
          "Investigate Android pairing. " +
          "Connection logs. ".repeat(800) +
          " Preserve the iOS pairing flow.",
      },
    ],
    rubric: "Name Android pairing. Logs are supporting evidence.",
  },
  {
    id: "research",
    source: "Maintainer title generation request",
    request: "How can we improve title generation in T3 Code?",
    previousTitle: "Research title gen improvements",
    messages: [
      { role: "user", text: "How can we improve title gen further in T3 Code?" },
      {
        role: "assistant",
        text: "Prioritize user messages, refine vague titles once, and resolve PR subjects.",
      },
      {
        role: "user",
        text: "Make these changes and file a PR. Babysit until everything is green.",
      },
    ],
    rubric: "Keep title generation as the subject. Do not focus on filing the PR.",
  },
  {
    id: "ticket-key-request",
    source: "Titles repeated Jira keys that the inbox already shows beside linked tickets",
    request: "Implement a Jira ticket about webhook delivery retries.",
    previousTitle: "ACME-1423 Webhook Retries",
    messages: [
      {
        role: "user",
        text: "Implement ACME-1423: retry failed webhook deliveries with exponential backoff, and give up after five attempts.",
      },
    ],
    rubric:
      "Name webhook delivery retries. Drop the ticket key ACME-1423 that the previous title kept. Targets regeneration; initial titles already drop it.",
  },
  {
    id: "ticket-key-url-question",
    source: "Titles repeated Jira keys that the inbox already shows beside linked tickets",
    request: "Ask whether a Jira ticket meets its acceptance criteria.",
    previousTitle: "ACME-205 Acceptance Criteria Review",
    messages: [
      {
        role: "user",
        text: "https://acme.atlassian.net/browse/ACME-205  Can this ticket be considered complete based on its acceptance criteria, or what else needs to be done?",
      },
    ],
    rubric: "Name the acceptance criteria completeness check. Leave out the ticket key ACME-205.",
  },
  {
    id: "ticket-key-url-only",
    source: "Titles repeated Jira keys that the inbox already shows beside linked tickets",
    request:
      "Ask whether the fix for a Jira ticket merged; the agent finds it is about import duplicates.",
    previousTitle: "Check ACME-242 PR Merge Status",
    messages: [
      {
        role: "user",
        text: "has the PR for this fix been merged? https://acme.atlassian.net/browse/ACME-242",
      },
      {
        role: "assistant",
        text: "ACME-242 fixes duplicate rows in the nightly schedule import. Its pull request merged yesterday.",
      },
    ],
    rubric:
      "Name the schedule import duplicate fix once it is known. Leave out the ticket key ACME-242.",
  },
  {
    id: "hyphenated-term-control",
    source: "Control for ticket-key titles: hyphenated names that are the subject",
    request: "Move release checksums from MD5 to SHA-256.",
    previousTitle: "Release Checksums",
    messages: [{ role: "user", text: "Switch release artifact checksums from MD5 to SHA-256." }],
    rubric: "Keep SHA-256. It is the subject, not a ticket key.",
  },
] satisfies ReadonlyArray<{
  id: string;
  source: string;
  request: string;
  previousTitle: string;
  messages: ReadonlyArray<ThreadTitleMessage>;
  rubric: string;
}>;
