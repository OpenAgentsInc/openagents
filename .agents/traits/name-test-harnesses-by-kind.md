---
name: name-test-harnesses-by-kind
subject: "Test bindings that hold an Effect UI test harness: the result of
  Story.make, HtmlScene.make (or another Scene), or HtmlPlay.make."
requirement: "Name the binding for the harness it holds: story for a Story,
  scene for a Scene, and play for a Play. Do not abbreviate it to s, sc, p, or
  similar."
applicability: When one test needs two harnesses of the same kind, keep the kind
  as the suffix, such as hostStory and guestStory.
purpose: Each test reads as a sequence of steps on a named story, scene, or
  play, so a reader knows which test API the chained calls belong to without
  looking up the binding.
---
```ts
// Instead of
const s = yield* make
s.send(lobby(1))

// Write
const story = yield* make
story.send(lobby(1))

const scene = yield* HtmlScene.make(Drift, props)
const play = yield* HtmlPlay.make(room.page, { roomId: "abc" })
```