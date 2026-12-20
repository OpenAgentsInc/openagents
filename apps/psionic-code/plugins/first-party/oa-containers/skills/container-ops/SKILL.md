---
name: container-ops
description: Inspect Docker Compose service container_logs, container read_image attachments, and headless Xvfb TigerVNC GUI frames via vnc_screenshot and vnc_action.
---

# Container & Headless VNC Operations

Use `psionic/oa-containers` when working inside an isolated Docker Compose or headless Xvfb/TigerVNC environment:

1. **Compose Service Logs (`container_logs`)**: Read bounded `stdout`/`stderr` tail slices (`service`, `tail`, `since`) across multi-container Docker Compose services (`compose_logs_ready`).
2. **Container Image Inspection (`read_image`)**: Inspect PNG, JPEG, WebP, or GIF image artifacts inside the isolated container workdir (`container_read_image_verified`).
3. **Headless Xvfb / TigerVNC GUI (`vnc_screenshot`, `vnc_action`)**: Capture `:99` X11 frames (`xvfb_tigervnc_capture_ready`) and dispatch `xdotool` pointer/keyboard events (`xdotool_click_verified`, `xdotool_key_verified`, `xdotool_type_verified`) with automatic screenshot verification.
