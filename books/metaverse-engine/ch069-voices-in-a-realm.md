# 69. Voices in a realm

> **Status: partly implemented.** One piece runs: a spoken request into a
> realm, [metaverse/engine/audio/voice.coax](../../metaverse/engine/audio/voice.coax) (#12669). A hold to talk is a
> question on the replay gate and the voice host's final transcript its
> answer, admitted once and only in its epoch, and replayed with no
> recognizer. The voice engine [`metaverse/worlds/voice.coax`](../../metaverse/worlds/voice.coax)
> decides turns, barge-in and playback for talking to an agent, and the C
> voice host in [`metaverse/worlds/voice-host/`](../../metaverse/worlds/voice-host/host.c) carries
> its frames (locally recognized by resident Parakeet). Players can't hear
> each other yet: the forwarder and `voice-space.coax` are phase V5 of the
> [voice plan](../../docs/voice/coax-native-voice.md), not built. The rest of
> this chapter plans voices inside a realm: players, NPCs and agents heard
> from where they stand.

A realm with several people in it needs voice. You hear the person beside
you clearly and the person across the square faintly, from the side they
stand on. An NPC's line comes from the NPC. Who may be heard is decided by
consent and explicit grants, never by the words spoken.

## What this chapter teaches

- How one set of voice primitives (`Speaker`, `Utterance`, `Route`) serves
  players, NPCs, agents and narrators.
- How a server decides who hears whom from replicated positions, without
  decoding or mixing audio.
- How each client places the voices it receives with chapter 68's spatial
  sound.
- How consent, floors and media epochs keep the wrong audio from playing.

## Outline

1. **One speaker model.** A `Speaker` is a player key, an NPC ID or an
   agent ID with a role (`SPEAKER_ROLE_NPC = 2`, `SPEAKER_ROLE_AGENT = 3`,
   `SPEAKER_ROLE_NARRATOR = 4`), a voice profile and the world entity its
   voice comes from (chapter 6's stable `EntityId`), or none for a flat
   narrator. An `Utterance` carries text up to 600 bytes, a priority, and
   `interruptible`, `spatial` and `batch` flags (`WUtterance` in
   [`metaverse/engine/net/voice-wire.coax`](../../metaverse/engine/net/voice-wire.coax)).
2. **Frames and turns.** Uplink audio arrives in 20 ms frames (`FRAME`, 320
   samples at 16 kHz; `MAX_IN` 960 at 48 kHz). The turn machine moves
   through `TURN_IDLE`, `TURN_SPEAKING`, `TURN_TRAILING` and `TURN_ENDED`,
   with a 640 ms pre-roll (`PREROLL`, 32 frames) and an onset that confirms
   within 500 ms (`ONSET_SPAN`). Every decision passes one gate: clamps,
   epoch, deadline and a confidence floor.
3. **Who may be heard.** [`metaverse/worlds/voice-floor.coax`](../../metaverse/worlds/voice-floor.coax)
   holds up to 8 slots (`SLOTS`), each with consent and a route target, one
   input-floor holder and a media epoch. Withdrawing consent unbinds the
   slot and takes back its floor. A new epoch fences audio from before a
   reconnect.
4. **The forwarder.** Each client sends one stream up. The server sends
   each listener the streams within the realm's hearing radius (64 m
   today, the presence radius of [chapter 49](ch049-rooms-and-presence.md))
   and inside any `SpatialAudioZone {volume, live_session, falloff_m}`. The
   server does not decode or mix. The choice is a Coax function of
   positions and zones, so it replays.
5. **Placing a voice.** The client gives each voice a gain, pan and delay
   from the listener's lens, as [chapter 68](ch068-sound-in-the-world.md)
   does for sound sources. The downlink jitter buffer holds 16 packets
   (`JSLOTS`) of up to 200 ms (`JMAX`) and fades a missing packet to
   silence over 640 samples (`FADE`). Playback states are `PLAY_SILENT`,
   `PLAY_PLAYING`, `PLAY_DUCKED` and `PLAY_PAUSED`.
6. **NPC and agent lines.** An NPC's `Voice` in the realm document (up to
   16 per `verse.doc.v1`) gains a `VoiceProfile`. Lines that repeat render
   as cached batch jobs (phase V6) and play as spatial sources at the NPC.
7. **Cost and limits.** [`pay/voice-meter.coax`](../../pay/voice-meter.coax)
   gives each account a free tier per day (`FREE_MS` 600,000 ms recognized,
   `FREE_CHARS` 5,000 characters synthesized) and prices the rest in
   millisatoshis. Player-to-player voice uses no speech models, so it costs
   only bandwidth (Opus at 24 kbps is planned before player voice).
8. **Privacy as stated.** The host keeps no audio after a turn. TLS to the
   server is not end-to-end between players, and the realm's UI says so.

The separate [incremental Coax consumer](../../psionic/examples/transcribe-incremental.coax)
uses this same gate with original-weight Linux CUDA recognition: recorded
16 kHz audio produces display-only partials and exactly one admitted final.
Cancel/barge-in invalidates the stream ticket and realm media epoch, so a late
answer refuses. The [qualification](../../docs/verification/incremental-asr-2026-11-03/README.md)
does not claim microphone/UI adoption or a change to the default voice host.

## A spoken request, as it runs

The OpenAgents Metaverse Engine's forge bar is HOLD TO TALK. A press is a player control (a
`REPLAY_ACTIONS` event), so the realm asks its question (`replay_ask` on
`REPLAY_MODEL`) at the step the press applies, live and in a replay alike. The
voice host's final transcript for that hold is the answer: its bytes go into
the realm's text log and the event carries their place, length and FNV-1a
digest, so a step applies it only if the log still holds exactly those bytes.
An empty transcript is "no speech" and still closes the hold. A cancel starts a
new epoch, so a transcript still on its way is stale.

<!-- source: metaverse/engine/examples/hold-to-talk.coax example -->
```jai
#load "../audio/voice.coax";
#import "Basic";

// The Metaverse Engine's HOLD TO TALK through its event gate (metaverse/engine/audio/voice.coax). Each hold is a
// question the realm asks; the voice host's final transcript (Parakeet, run locally:
// metaverse/worlds/voice-host --recognizer parakeet) is its answer. The transcripts below are the ones the
// host returned for the committed fixtures (docs/verification/verse-parakeet-2026-11-02).
// A duplicate, an answer after a cancel and a silent hold are shown, then the record replays.
show :: (r: [] VoiceRealm, what: string, verdict: int) {
  names := [8] string.["accepted", "duplicate", "stale", "unknown", "full", "replaying", "too long", "log full"];
  print("%: %\n", what, names[verdict]);
}
heard :: (r: [] VoiceRealm) {
  out: [600] u8;
  n := engine_voice_heard(r, out[..]);
  kind := ifx engine_voice_heard_kind(r) == VOICE_NO_SPEECH then "no speech" else "heard";
  print("  step: hold % % \"%\"\n", engine_voice_heard_request(r), kind, cast(string) out[0..<n]);
}
main :: () {
  r: [1] VoiceRealm;
  engine_voice_init(r[..], 12669);
  steps := 0;
  // Hold, speak, release: the press applies at the next step and asks question 1.
  show(r[..], "press", engine_voice_control(r[..], VOICE_PRESS));
  took := engine_voice_step(r[..]); steps += 1;
  q := engine_voice_holding(r[..]);
  show(r[..], "final for hold 1", engine_voice_offer(r[..], q, engine_voice_epoch(r[..]), "Build a small red house next to a tall tree."));
  show(r[..], "the same final again", engine_voice_offer(r[..], q, engine_voice_epoch(r[..]), "Build a small red house next to a tall tree."));
  took = engine_voice_step(r[..]); steps += 1;
  heard(r[..]);
  // Hold again, then cancel before the host answers: its late transcript is stale.
  show(r[..], "press", engine_voice_control(r[..], VOICE_PRESS));
  took = engine_voice_step(r[..]); steps += 1;
  late := engine_voice_holding(r[..]);
  old := engine_voice_epoch(r[..]);
  show(r[..], "cancel", engine_voice_control(r[..], VOICE_CANCEL));
  took = engine_voice_step(r[..]); steps += 1;
  show(r[..], "late final for the cancelled hold", engine_voice_offer(r[..], late, old, "Hello Foreman. What are we building today?"));
  // A silent hold: the host's empty final is "no speech", and still closes the hold.
  show(r[..], "press", engine_voice_control(r[..], VOICE_PRESS));
  took = engine_voice_step(r[..]); steps += 1;
  show(r[..], "empty final", engine_voice_offer(r[..], engine_voice_holding(r[..]), engine_voice_epoch(r[..]), ""));
  took = engine_voice_step(r[..]); steps += 1;
  heard(r[..]);
  print("applied %, refused % duplicate and % stale\n", engine_voice_applied(r[..]), engine_voice_refused(r[..], REPLAY_DUPLICATE), engine_voice_refused(r[..], REPLAY_STALE));
  // The record replays with no recognizer, host or network.
  print("replay of % steps matched: %\n", steps, engine_voice_replay(r[..], VOICE_INITIAL, steps));
  heard(r[..]);
}
```

```shell
coax/bin/coax run metaverse/engine/examples/hold-to-talk.coax
```

```text
press: accepted
final for hold 1: accepted
the same final again: duplicate
  step: hold 1 heard "Build a small red house next to a tall tree."
press: accepted
cancel: accepted
late final for the cancelled hold: stale
press: accepted
empty final: accepted
  step: hold 3 no speech ""
applied 2, refused 1 duplicate and 1 stale
replay of 6 steps matched: true
  step: hold 3 no speech ""
```

The same gate runs on live recognition: `metaverse/worlds/voice-host/build/voice-client
--hold --engine` holds recorded audio as one turn, offers each final transcript
from the voice host (`--recognizer parakeet`) to the gate and replays the
record at the end ([record](../../docs/verification/verse-parakeet-2026-11-02/README.md)).

## What exists today

- [metaverse/worlds/voice.coax](../../metaverse/worlds/voice.coax): resampler, levels, voice
  activity, end of turn, barge-in and the jitter buffer, checked on
  recorded fixtures.
- [metaverse/worlds/voice-floor.coax](../../metaverse/worlds/voice-floor.coax),
  [metaverse/engine/net/voice-wire.coax](../../metaverse/engine/net/voice-wire.coax) and
  [pay/voice-meter.coax](../../pay/voice-meter.coax): consent and
  floors, the `openagents.voice.v1alpha1.Frame` wire (16 KiB frames), and
  metering.
- [metaverse/worlds/voice-host/](../../metaverse/worlds/voice-host/host.c): the C host with
  WebSocket, speech and WAV adapters, run locally on a Mac.
- [metaverse/engine/audio/voice.coax](../../metaverse/engine/audio/voice.coax): a spoken request into a realm. A hold is a
  question on the replay gate and the voice host's final transcript its answer
  (local recognition: resident Parakeet, `metaverse/worlds/voice-host --recognizer parakeet`);
  [examples/hold-to-talk.coax](../../metaverse/engine/examples/hold-to-talk.coax) runs it.
- [metaverse/worlds/haunt.coax](../../metaverse/worlds/haunt.coax): a bounded, symmetric gain and
  pan per sound from the eye and heading (`hh_gain`, `hh_pan`).
- [Coax chapter 25](../../vendor/coax/books/coax/ch25-case-study-voice.md): how the voice
  engine is built from small checked policies.

## What it builds

- `metaverse/engine/audio/voice-space.coax`: a voice's gain, pan and delay from the
  listener's lens and the speaker's entity.
- `metaverse/engine/net/voice-route.coax`: who hears whom, from positions, zones,
  consent and floors.
- The realm document's `VoiceProfile` field on NPC voices.

## Acceptance checks and oracles

The chapter is done when:

- Two headless sessions in one realm hear each other, placed by side and
  distance, and the mouth-to-ear time is measured against the 250 ms target.
- A listener outside the hearing radius and outside every zone receives no
  stream from that speaker.
- A slot without consent is never routed or heard, checked with
  `coax mutate` on the routing function with no surviving mutants.
- Audio stamped with an old media epoch never plays after a reconnect.
- The routing decisions of a recorded session replay to the same result
  ([chapter 5](ch005-replay-a-session-exactly.md)).
- A phone in a full room keeps 60 FPS with voice on.

## Dependencies

Chapters 2 (spaces), 5 (replay), 6 (stable entity IDs), 10 (the lens the
listener hears from), 49 (rooms and presence) and 68 (spatial sound). From
Coax: [chapter 18](../../vendor/coax/books/coax/ch18-protocol.md) for the protocol
boundary and [chapter 25](../../vendor/coax/books/coax/ch25-case-study-voice.md) for the
voice engine.
