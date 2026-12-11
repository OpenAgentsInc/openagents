---
name: name-ui-messages-as-facts
subject: Tags of the messages an application-owned UI component's update
  handles. Error and failure-reason tags, commands, RPC names and domain events
  outside the UI are not UI messages.
requirement: "Name each message as a verb-first, past-tense fact:
  SubmittedSlideForm or FailedSaveDeck, not SaveDeck. Imperative names belong to
  commands, not notifications that something happened."
purpose: A message trace should distinguish intent from an observed outcome.
---
