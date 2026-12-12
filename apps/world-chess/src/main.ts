/**
 * World Chess — Standalone Effect-3D Web App entrypoint.
 *
 * Modes:
 *   1. Full Game (`vs AI`, `2-Player`, `AI vs AI Sim` + Standard / King March / Monarch Duel presets)
 *   2. 10-Step Demo (interactive walkthrough of King March -> Rank-8 Ascension -> Monarch Queen + Knight tactics)
 */

import {
  applyMove,
  createKingMarchPreset,
  createMonarchDuelPreset,
  createStandardChessState,
  findLegalMove,
  getLegalMovesForSquare,
  type ChessMove,
  type ChessState
} from "./chess/engine.ts"
import { DEFAULT_AI_ELO, chooseAiMove, getAiTierInfo } from "./chess/ai.ts"
import { getCompiledDemo } from "./chess/demo.ts"
import { ChessSceneController } from "./scene/ChessScene.ts"
import { Board2DController } from "./ui/Board2D.ts"
import { WORLD_CHESS_MANIFEST } from "./world-spec.ts"

type AppMode = "full" | "demo"
type PlayMode = "ai" | "local" | "sim"
type BoardPreset = "standard" | "march" | "duel"
type ViewDimension = "3d" | "2d"

const byId = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id)
  if (!el) throw new Error(`Missing element #${id}`)
  return el as T
}

const main = async (): Promise<void> => {
  const canvas = byId<HTMLCanvasElement>("viewport")
  const board2dStage = byId<HTMLDivElement>("board-2d-stage")
  const telemetryPill = byId<HTMLDivElement>("telemetry-pill")

  // View dimension controls
  const btnView3d = byId<HTMLButtonElement>("view-3d")
  const btnView2d = byId<HTMLButtonElement>("view-2d")
  const camStrip = byId<HTMLDivElement>("cam-strip")
  const btnFlip2d = byId<HTMLButtonElement>("btn-flip-2d")

  // Mode buttons & panels
  const btnModeFull = byId<HTMLButtonElement>("mode-full")
  const btnModeDemo = byId<HTMLButtonElement>("mode-demo")
  const panelFull = byId<HTMLElement>("panel-full")
  const panelDemo = byId<HTMLElement>("panel-demo")

  // Full Game controls
  const statusText = byId<HTMLDivElement>("game-status-text")
  const ascensionBadges = byId<HTMLDivElement>("ascension-badges")
  const btnPlayAi = byId<HTMLButtonElement>("play-ai")
  const btnPlayLocal = byId<HTMLButtonElement>("play-local")
  const btnPlaySim = byId<HTMLButtonElement>("play-sim")
  const aiRatingGroup = byId<HTMLDivElement>("ai-rating-group")
  const aiEloSlider = byId<HTMLInputElement>("ai-elo-slider")
  const aiEloBadge = byId<HTMLSpanElement>("ai-elo-badge")
  const btnPresetStandard = byId<HTMLButtonElement>("preset-standard")
  const btnPresetMarch = byId<HTMLButtonElement>("preset-march")
  const btnPresetDuel = byId<HTMLButtonElement>("preset-duel")
  const btnUndo = byId<HTMLButtonElement>("btn-undo")
  const btnReset = byId<HTMLButtonElement>("btn-reset")
  const btnSimToggle = byId<HTMLButtonElement>("btn-sim-toggle")
  const toggleReachFull = byId<HTMLInputElement>("toggle-reach-full")
  const moveCountEl = byId<HTMLSpanElement>("move-count")
  const moveHistoryEl = byId<HTMLDivElement>("move-history")

  // Demo controls
  const demoStepCounter = byId<HTMLSpanElement>("demo-step-counter")
  const demoStepTag = byId<HTMLSpanElement>("demo-step-tag")
  const demoDotsEl = byId<HTMLDivElement>("demo-dots")
  const demoTitleEl = byId<HTMLHeadingElement>("demo-title")
  const demoSanEl = byId<HTMLSpanElement>("demo-san")
  const demoCaptionEl = byId<HTMLParagraphElement>("demo-caption")
  const btnDemoPrev = byId<HTMLButtonElement>("demo-prev")
  const btnDemoPlay = byId<HTMLButtonElement>("demo-play")
  const btnDemoNext = byId<HTMLButtonElement>("demo-next")
  const btnDemoRestart = byId<HTMLButtonElement>("demo-restart")
  const btnDemoPlayFromHere = byId<HTMLButtonElement>("demo-play-from-here")
  const toggleReachDemo = byId<HTMLInputElement>("toggle-reach-demo")

  const demo = getCompiledDemo()

  let appMode: AppMode = "full"
  let playMode: PlayMode = "ai"
  let preset: BoardPreset = "standard"
  let viewDim: ViewDimension = "3d"
  let aiElo = DEFAULT_AI_ELO

  // Full game state stack (for Undo)
  let gameStack: ChessState[] = [createStandardChessState()]
  let selectedSquare: number | null = null
  let aiTimer: number | null = null
  let simRunning = false

  // Demo state
  let demoStepIndex = 0 // 0 = initial setup, 1..10 = after step N
  let demoPlayTimer: number | null = null

  const currentGameState = (): ChessState => gameStack[gameStack.length - 1]!

  const clearTimers = (): void => {
    if (aiTimer !== null) {
      window.clearTimeout(aiTimer)
      aiTimer = null
    }
    if (demoPlayTimer !== null) {
      window.clearInterval(demoPlayTimer)
      demoPlayTimer = null
      btnDemoPlay.textContent = "Play"
    }
  }

  const board2d = new Board2DController({
    container: board2dStage,
    onSquareClick: (sq) => {
      if (appMode !== "full") return
      handleBoardClick(sq)
    }
  })

  const syncBothViews = (
    state: ChessState,
    selectedSq: number | null,
    options?: { readonly animateMove?: ChessMove | null; readonly showMonarchReach?: boolean }
  ): void => {
    const showReach =
      options?.showMonarchReach ??
      (appMode === "demo" ? toggleReachDemo.checked : toggleReachFull.checked)
    void scene.syncState(state, selectedSq, {
      animateMove: options?.animateMove ?? null,
      showMonarchReach: showReach
    })
    board2d.render(state, selectedSq, showReach)
  }

  const setViewDimension = (dim: ViewDimension): void => {
    viewDim = dim
    btnView3d.classList.toggle("active", dim === "3d")
    btnView2d.classList.toggle("active", dim === "2d")
    board2dStage.classList.toggle("hidden", dim !== "2d")
    camStrip.classList.toggle("hidden", dim !== "3d")
    btnFlip2d.classList.toggle("hidden", dim !== "2d")
    if (dim === "2d") {
      const st =
        appMode === "demo"
          ? demoStepIndex === 0
            ? demo.initialState
            : demo.steps[demoStepIndex - 1]!.stateAfter
          : currentGameState()
      const showReach = appMode === "demo" ? toggleReachDemo.checked : toggleReachFull.checked
      board2d.render(st, appMode === "full" ? selectedSquare : null, showReach)
    }
  }

  const scene = new ChessSceneController({
    canvas,
    onSquareClick: (sq) => {
      if (appMode !== "full") return
      handleBoardClick(sq)
    },
    onTelemetry: (t) => {
      telemetryPill.textContent = `${t.backend.toUpperCase()} · ${t.drawCalls} draws · ${(t.triangles / 1000).toFixed(1)}k tris`
    }
  })

  await scene.init()

  const createPresetState = (p: BoardPreset): ChessState => {
    if (p === "march") return createKingMarchPreset()
    if (p === "duel") return createMonarchDuelPreset()
    return createStandardChessState()
  }

  const renderFullGameUi = (): void => {
    const st = currentGameState()
    const turnLabel = st.turn === "white" ? "White" : "Black"

    if (st.status === "checkmate") {
      const winnerLabel = st.winner === "white" ? "White" : "Black"
      statusText.textContent = `Checkmate — ${winnerLabel} wins!`
    } else if (st.status === "stalemate") {
      statusText.textContent = "Stalemate — Draw"
    } else if (st.status === "draw") {
      statusText.textContent = "50-Move Draw"
    } else if (st.status === "check") {
      statusText.textContent = `${turnLabel} in Check!`
    } else {
      statusText.textContent =
        playMode === "sim"
          ? `AI Sim · ${turnLabel} to move`
          : playMode === "ai" && st.turn === "black"
            ? "Black AI thinking…"
            : `${turnLabel} to move`
    }

    // Ascension badges
    ascensionBadges.innerHTML = ""
    if (st.whiteAscended) {
      const b = document.createElement("span")
      b.className = "asc-badge"
      b.textContent = "✦ White Monarch"
      ascensionBadges.appendChild(b)
    }
    if (st.blackAscended) {
      const b = document.createElement("span")
      b.className = "asc-badge"
      b.textContent = "✦ Black Monarch"
      ascensionBadges.appendChild(b)
    }

    btnUndo.disabled = gameStack.length <= 1
    btnSimToggle.classList.toggle("hidden", playMode !== "sim")
    btnSimToggle.textContent = simRunning ? "Pause Sim" : "Resume Sim"
    aiRatingGroup.classList.toggle("hidden", playMode === "local")

    // Move history
    moveCountEl.textContent = `${st.history.length} ${st.history.length === 1 ? "move" : "moves"}`
    moveHistoryEl.innerHTML = ""
    st.history.forEach((m, idx) => {
      const chip = document.createElement("div")
      chip.className = "move-chip"
      if (m.ascendsKing) chip.classList.add("ascension")
      else if (m.moveStyle === "knight-leap") chip.classList.add("knight")

      const num = document.createElement("span")
      num.className = "move-num"
      num.textContent = `${Math.floor(idx / 2) + 1}${idx % 2 === 0 ? "." : "…"}`

      const san = document.createElement("span")
      san.textContent = m.san

      chip.append(num, san)
      moveHistoryEl.appendChild(chip)
    })
    moveHistoryEl.scrollTop = moveHistoryEl.scrollHeight
  }

  const scheduleAiIfNeeded = (): void => {
    if (appMode !== "full") return
    const st = currentGameState()
    if (st.status === "checkmate" || st.status === "stalemate" || st.status === "draw") {
      simRunning = false
      renderFullGameUi()
      return
    }

    const shouldAiMove =
      (playMode === "ai" && st.turn === "black") || (playMode === "sim" && simRunning)

    if (!shouldAiMove) return

    if (aiTimer !== null) window.clearTimeout(aiTimer)
    aiTimer = window.setTimeout(() => {
      aiTimer = null
      const latest = currentGameState()
      const move = chooseAiMove(latest, { elo: aiElo })
      if (!move) return
      executeFullGameMove(move)
    }, playMode === "sim" ? 560 : 320)
  }

  const executeFullGameMove = (move: ChessMove): void => {
    const next = applyMove(currentGameState(), move)
    gameStack.push(next)
    selectedSquare = null
    renderFullGameUi()
    syncBothViews(next, null, {
      animateMove: move,
      showMonarchReach: toggleReachFull.checked
    })
    scheduleAiIfNeeded()
  }

  const handleBoardClick = (sq: number): void => {
    const st = currentGameState()
    if (st.status === "checkmate" || st.status === "stalemate" || st.status === "draw") return
    if (playMode === "sim") return
    if (playMode === "ai" && st.turn === "black") return

    // If a piece is already selected, attempt to move to `sq`
    if (selectedSquare !== null) {
      if (selectedSquare === sq) {
        selectedSquare = null
        syncBothViews(st, null, { showMonarchReach: toggleReachFull.checked })
        return
      }
      const legal = findLegalMove(st, selectedSquare, sq)
      if (legal) {
        executeFullGameMove(legal)
        return
      }
    }

    // Otherwise select own piece on `sq`
    const clickedPiece = st.board[sq]
    if (clickedPiece && clickedPiece.color === st.turn && getLegalMovesForSquare(st, sq).length > 0) {
      selectedSquare = sq
      syncBothViews(st, selectedSquare, { showMonarchReach: toggleReachFull.checked })
    } else {
      selectedSquare = null
      syncBothViews(st, null, { showMonarchReach: toggleReachFull.checked })
    }
  }

  // ---- 10-Step Demo Mode ----

  const buildDemoDots = (): void => {
    demoDotsEl.innerHTML = ""
    for (let i = 0; i <= demo.steps.length; i++) {
      const btn = document.createElement("button")
      btn.className = "demo-dot"
      if (i === 4) btn.classList.add("ascend-dot")
      btn.textContent = i === 4 ? "✦" : String(i)
      btn.title = i === 0 ? "Initial Setup" : `Step ${i}: ${demo.steps[i - 1]!.spec.title}`
      btn.addEventListener("click", () => {
        stopDemoPlayback()
        goToDemoStep(i, false)
      })
      demoDotsEl.appendChild(btn)
    }
  }

  const stopDemoPlayback = (): void => {
    if (demoPlayTimer !== null) {
      window.clearInterval(demoPlayTimer)
      demoPlayTimer = null
    }
    btnDemoPlay.textContent = "Play"
  }

  const goToDemoStep = (index: number, animate: boolean): void => {
    demoStepIndex = Math.max(0, Math.min(demo.steps.length, index))

    const dots = demoDotsEl.querySelectorAll<HTMLButtonElement>(".demo-dot")
    dots.forEach((d, idx) => {
      d.classList.toggle("active", idx === demoStepIndex)
      d.classList.toggle("passed", idx < demoStepIndex)
    })

    btnDemoPrev.disabled = demoStepIndex === 0
    btnDemoNext.disabled = demoStepIndex === demo.steps.length
    demoStepCounter.textContent = `Step ${demoStepIndex} / ${demo.steps.length}`

    if (demoStepIndex === 0) {
      demoStepTag.textContent = "Setup"
      demoStepTag.className = "step-tag"
      demoTitleEl.textContent = "King March Setup"
      demoSanEl.textContent = ""
      demoCaptionEl.textContent =
        "White's King stands on c6, two steps from Black's back rank. Step forward to watch it reach rank 8, ascend into the Monarch, and unleash Queen + Knight checkmate."
      syncBothViews(demo.initialState, null, {
        animateMove: null,
        showMonarchReach: toggleReachDemo.checked
      })
      return
    }

    const compiled = demo.steps[demoStepIndex - 1]!
    const { spec, move, stateAfter } = compiled

    const tagLabels: Record<typeof spec.tag, string> = {
      "king-march": "King March",
      defense: "Black Reply",
      ascension: "✦ Ascension",
      "knight-leap": "Knight Leap",
      "queen-ray": "Queen Ray",
      checkmate: "Checkmate #"
    }

    demoStepTag.textContent = tagLabels[spec.tag]
    demoStepTag.className = `step-tag tag-${spec.tag}`
    demoTitleEl.textContent = spec.title
    demoSanEl.textContent = move.san
    demoCaptionEl.textContent = spec.caption

    syncBothViews(stateAfter, null, {
      animateMove: animate ? move : null,
      showMonarchReach: toggleReachDemo.checked
    })
  }

  const setAppMode = (mode: AppMode): void => {
    clearTimers()
    appMode = mode
    btnModeFull.classList.toggle("active", mode === "full")
    btnModeDemo.classList.toggle("active", mode === "demo")
    btnModeFull.setAttribute("aria-selected", String(mode === "full"))
    btnModeDemo.setAttribute("aria-selected", String(mode === "demo"))
    panelFull.classList.toggle("hidden", mode !== "full")
    panelDemo.classList.toggle("hidden", mode !== "demo")

    if (mode === "demo") {
      goToDemoStep(demoStepIndex, false)
    } else {
      selectedSquare = null
      renderFullGameUi()
      syncBothViews(currentGameState(), null, {
        showMonarchReach: toggleReachFull.checked
      })
      scheduleAiIfNeeded()
    }
  }

  const setPlayMode = (pm: PlayMode): void => {
    clearTimers()
    playMode = pm
    btnPlayAi.classList.toggle("active", pm === "ai")
    btnPlayLocal.classList.toggle("active", pm === "local")
    btnPlaySim.classList.toggle("active", pm === "sim")
    simRunning = pm === "sim"
    renderFullGameUi()
    scheduleAiIfNeeded()
  }

  const setPreset = (p: BoardPreset): void => {
    clearTimers()
    preset = p
    btnPresetStandard.classList.toggle("active", p === "standard")
    btnPresetMarch.classList.toggle("active", p === "march")
    btnPresetDuel.classList.toggle("active", p === "duel")
    gameStack = [createPresetState(p)]
    selectedSquare = null
    simRunning = playMode === "sim"
    renderFullGameUi()
    syncBothViews(currentGameState(), null, {
      showMonarchReach: toggleReachFull.checked
    })
    scheduleAiIfNeeded()
  }

  // ---- Wire DOM Listeners ----

  btnView3d.addEventListener("click", () => setViewDimension("3d"))
  btnView2d.addEventListener("click", () => setViewDimension("2d"))
  btnFlip2d.addEventListener("click", () => board2d.setFlipped(!board2d.isFlipped()))

  btnModeFull.addEventListener("click", () => setAppMode("full"))
  btnModeDemo.addEventListener("click", () => setAppMode("demo"))

  const updateAiEloUi = (elo: number): void => {
    aiElo = elo
    const tier = getAiTierInfo(elo)
    aiEloBadge.textContent = `${elo} · ${tier.label}`
    aiEloBadge.className = `elo-badge elo-${tier.tone}`
  }

  aiEloSlider.addEventListener("input", () => {
    const val = Number.parseInt(aiEloSlider.value, 10)
    if (Number.isFinite(val)) updateAiEloUi(val)
  })
  updateAiEloUi(aiElo)

  btnPlayAi.addEventListener("click", () => setPlayMode("ai"))
  btnPlayLocal.addEventListener("click", () => setPlayMode("local"))
  btnPlaySim.addEventListener("click", () => setPlayMode("sim"))

  btnPresetStandard.addEventListener("click", () => setPreset("standard"))
  btnPresetMarch.addEventListener("click", () => setPreset("march"))
  btnPresetDuel.addEventListener("click", () => setPreset("duel"))

  btnUndo.addEventListener("click", () => {
    clearTimers()
    if (gameStack.length <= 1) return
    // In vs-AI mode, undo both Black's reply and White's move if possible
    const stepsBack = playMode === "ai" && gameStack.length >= 3 && currentGameState().turn === "white" ? 2 : 1
    for (let i = 0; i < stepsBack && gameStack.length > 1; i++) {
      gameStack.pop()
    }
    selectedSquare = null
    renderFullGameUi()
    syncBothViews(currentGameState(), null, {
      showMonarchReach: toggleReachFull.checked
    })
  })

  btnReset.addEventListener("click", () => setPreset(preset))

  btnSimToggle.addEventListener("click", () => {
    simRunning = !simRunning
    renderFullGameUi()
    if (simRunning) scheduleAiIfNeeded()
    else clearTimers()
  })

  toggleReachFull.addEventListener("change", () => {
    scene.setShowMonarchReach(toggleReachFull.checked)
    board2d.render(currentGameState(), selectedSquare, toggleReachFull.checked)
  })

  toggleReachDemo.addEventListener("change", () => {
    scene.setShowMonarchReach(toggleReachDemo.checked)
    const st =
      demoStepIndex === 0 ? demo.initialState : demo.steps[demoStepIndex - 1]!.stateAfter
    board2d.render(st, null, toggleReachDemo.checked)
  })

  btnDemoPrev.addEventListener("click", () => {
    stopDemoPlayback()
    goToDemoStep(demoStepIndex - 1, false)
  })

  btnDemoNext.addEventListener("click", () => {
    stopDemoPlayback()
    goToDemoStep(demoStepIndex + 1, true)
  })

  btnDemoRestart.addEventListener("click", () => {
    stopDemoPlayback()
    goToDemoStep(0, false)
  })

  btnDemoPlay.addEventListener("click", () => {
    if (demoPlayTimer !== null) {
      stopDemoPlayback()
      return
    }
    if (demoStepIndex >= demo.steps.length) {
      goToDemoStep(0, false)
    }
    btnDemoPlay.textContent = "Pause"
    demoPlayTimer = window.setInterval(() => {
      if (demoStepIndex >= demo.steps.length) {
        stopDemoPlayback()
        return
      }
      goToDemoStep(demoStepIndex + 1, true)
    }, 1750)
  })

  btnDemoPlayFromHere.addEventListener("click", () => {
    stopDemoPlayback()
    const snapshotState =
      demoStepIndex === 0 ? demo.initialState : demo.steps[demoStepIndex - 1]!.stateAfter
    gameStack = [snapshotState]
    playMode = "ai"
    btnPlayAi.classList.add("active")
    btnPlayLocal.classList.remove("active")
    btnPlaySim.classList.remove("active")
    setAppMode("full")
  })

  // Camera bookmark buttons
  const camBtns = document.querySelectorAll<HTMLButtonElement>(".cam-btn")
  camBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.cam
      if (!id) return
      camBtns.forEach((b) => b.classList.toggle("active", b === btn))
      scene.flyToBookmark(id)
    })
  })

  // Keyboard shortcuts (V toggles 2D/3D; arrows & space step Demo)
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "v" || ev.key === "V") {
      setViewDimension(viewDim === "3d" ? "2d" : "3d")
      return
    }
    if (appMode !== "demo") return
    if (ev.key === "ArrowRight") {
      ev.preventDefault()
      stopDemoPlayback()
      goToDemoStep(demoStepIndex + 1, true)
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault()
      stopDemoPlayback()
      goToDemoStep(demoStepIndex - 1, false)
    } else if (ev.key === " ") {
      ev.preventDefault()
      btnDemoPlay.click()
    }
  })

  // Expose debug handle & GameBuilder world manifest
  ;(window as unknown as Record<string, unknown>).__WORLD_CHESS__ = {
    manifest: WORLD_CHESS_MANIFEST,
    setMode: setAppMode,
    goToDemoStep: (i: number) => goToDemoStep(i, true),
    getState: () =>
      appMode === "demo"
        ? demoStepIndex === 0
          ? demo.initialState
          : demo.steps[demoStepIndex - 1]!.stateAfter
        : currentGameState()
  }

  // Initial mount (supports ?mode=demo&step=N&view=2d deep links)
  buildDemoDots()
  const params = new URLSearchParams(window.location.search)
  const initialMode = params.get("mode")
  const initialView = params.get("view")
  const initialStep = Number.parseInt(params.get("step") ?? "0", 10)
  if (initialMode === "demo") {
    demoStepIndex = Number.isFinite(initialStep)
      ? Math.max(0, Math.min(demo.steps.length, initialStep))
      : 0
    setAppMode("demo")
  } else {
    renderFullGameUi()
    syncBothViews(currentGameState(), null, {
      showMonarchReach: false
    })
  }
  if (initialView === "2d") {
    setViewDimension("2d")
  }
}

void main()
