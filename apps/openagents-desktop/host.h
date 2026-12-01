// Firm reason: 6 (opaque SDK lifetime boundary; no generated types cross Swift).
// Coder's page (page.coax) on the shared component host, as a Metal view the app puts in its
// window. Rectangles are in points from the view's top left. Every call is on the main thread.
#ifndef CODER_HOST_H
#define CODER_HOST_H
#include <stdint.h>
// resources: the folder holding the component shader, fonts and icons. NULL when it cannot open.
void *cd_open(const char *resources);
// Open with explicit offscreen mode (1 = no window, for --shot / --smoke) and initial size.
void *cd_open_ex(const char *resources, int offscreen, int width, int height);
void *cd_view(void *page);
// One frame on Linux/Wayland (returns 0 once the window is closed).
int cd_step(void *page);
// Offscreen render and PNG output (when opened with offscreen=1).
int cd_shot_frame(void *page, uint32_t w, uint32_t h, float dt);
int cd_shot_write(void *page, const char *png);
int cd_copy(void *page, const char *bytes, int n);
int cd_focused(void *page);
// One frame. Call it while cd_moving says 1, and after anything changes.
void cd_frame(void *page);
int cd_moving(void *page);
// Called when something changed without the app's doing (a click or the wheel on the page).
void cd_on_change(void *page, void (*changed)(void *context), void *context);
// Whether the view has the keyboard (its window key, it the first responder); reduced motion (bit 1)
// and reduced transparency (bit 2).
void cd_env(void *page, int active, int reduced);
// The page draws and edits its text fields itself (page/editor.coax): the view hands it every key
// and the input method. cd_focus gives the keyboard to the composer (1), settings' search (2) or
// neither (0). cd_wants_text: a field has it. cd_key: a key as the view gives it (a named key below
// zero or a letter, mods 1 Shift, 2 Control, 4 Option, 8 Command), for a chord the menu bar would
// take first (Command-C, -X, -V, -A, -Z); 1 when taken. cd_blink: seconds until the caret blinks
// after the last frame, -1 for none. cd_draft: the composer's text, NUL-ended.
void cd_focus(void *page, int field);
int cd_wants_text(void *page);
int cd_has_selection(void *page);
int cd_key(void *page, int key, int mods);
float cd_blink(void *page);
int cd_draft(void *page, char *out, int cap);
// The draft set from the app: 0 when it is longer than a draft may be.
int cd_set_text(void *page, const char *text);
// As a press on Send: 1 when the draft was sent (cd_action then says so).
int cd_submit(void *page);
// A new chat, as the New chat button makes one. 0 while a run is going.
int cd_new(void *page);
// What the page asks for, once: 0 nothing, 1 the draft was sent (write cd_task to the worker and
// to the worker), 2 the composer wants the keyboard, 3 stop the run (cd_stop_line), 4 a new chat
// (cd_forget_line), 5 a code block's Copy (cd_copied is its text), 6 choose the working folder.
int cd_action(void *page);
// The worker's lines (coder/tui/mcworker.coax), each with its newline: the length, 0 for none.
int cd_task(void *page, const char *session, const char *cwd, char *out, int cap);
// The note on installed skills that goes ahead of each message (not shown).
void cd_skills(void *page, const char *note);
// The working folder as shown in the corner (~/work/app). Its whole path is cd_task's cwd.
void cd_folder(void *page, const char *shown);
// The working folder's Git branch ("" for none), shown after the folder in the composer's foot.
void cd_branch(void *page, const char *name);
// Sticky new-chat git worktree preference (default 0/off; persisted when toggled by user).
void cd_worktree_set(void *page, int on);
int cd_worktree(void *page);
// The answer the worker is owed after a line that asked about a command: its length, 0 for none.
int cd_answer_line(void *page, char *out, int cap);
// Sub-agents: Microcoder hands tasks over, and the app runs each on a worker of its own.
// cd_agent_next: the next one to start a worker for (once each), -1 for none. cd_agent_task: its
// task line. cd_agent_line: a line its worker wrote. cd_agent_failed: its worker could not start
// or went away. cd_agent_answer_line: the yes its worker is owed, 0 for none. cd_agent_running:
// 0 once it has ended (stop its worker). When every one has ended, cd_answer_line gives the
// results line for Microcoder's worker (give it 1,048,576 bytes: the worker's line).
int cd_agent_next(void *page);
int cd_agent_task(void *page, int agent, const char *session, const char *cwd, char *out, int cap);
void cd_agent_line(void *page, int agent, const char *line);
void cd_agent_failed(void *page, int agent, const char *why);
int cd_agent_answer_line(void *page, int agent, char *out, int cap);
int cd_agent_running(void *page, int agent);
int cd_background_agents(void *page);
int cd_agent_cancel(void *page, int agent);
int cd_agent_wt_cleanup_next(void *page, char *path_out, int path_cap, char *branch_out, int branch_cap, char *head_out, int head_cap);
int cd_stop_agent(void *page);
// Kept chats. cd_chats: the list for the sidebar, most recent first, one chat a line (its id, a
// tab, its title). cd_current: the id of the chat that is shown ("" for one not kept yet).
// cd_open_id: the id a press in the sidebar asked for (cd_action 7). cd_save_due: the chat changed
// and is to be kept (once). cd_save: its text; cd_title: its title; each ends with a zero byte and
// returns its length, 0 when it does not fit. cd_load: a kept text becomes the chat that is shown.
// cd_recall_line: the line that tells the worker the opened chat's turns, 0 for none.
void cd_chats(void *page, const char *list);
void cd_current(void *page, const char *id);
void cd_dashboard_open(void *page, int open);
void cd_projects_open(void *page);
int cd_dashboard_shown(void *page);
void cd_dashboard_items(void *page, const char *list);
int cd_elapsed_s(void *page);
int cd_last_message(void *page, char *out, int cap);
int cd_dash_snapshot(void *page, char *out, int cap);
// Update the persistent Foreman sidebar row's running spinner and permission tier (0=Observe, 1=Assist, 2=Auto).
void cd_foreman(void *page, int busy, int tier);
// Show or hide the sidebar keyboard shortcut badges when Command is held.
void cd_cmd_hints(void *page, int shown);
// Update the sidebar footer auto-updater pill (state: 0=hidden, 1=available, 2=downloading, 3=ready, 4=error).
// A toast about a background event at the window's foot (tone 0 plain, 1 a failure; GitHub #13774).
void cd_toast(void *page, const char *text, int tone);
void cd_update(void *page, int state, const char *label, const char *detail);
int cd_open_id(void *page, char *out, int cap);
// The file a press on a row or a reply asked to open (cd_action 24), as it was named: a whole path,
// ~/ and the home folder, or one from the working folder. Its length, 0 for none.
int cd_open_path(void *page, char *out, int cap);
int cd_open_url(void *page, char *out, int cap);
// The draft's attachments (page/attach.coax, GitHub #13699): cd_attach a file chosen in the open
// panel (1 when it joined); cd_attached how many the draft carries; cd_attach_clear takes them
// away (a follow-up sent them); cd_draft_message the draft as a follow-up sends it, its words and
// the note on the files it carries and mentions, NUL-ended (0 when it does not fit); cd_add_at
// where the composer's + is, device pixels, for its menu (cd_action 27); cd_files the working
// folder's files, paths relative to it one a line, for the @ popover (cd_action 28 asks).
int cd_attach(void *page, const char *path);
int cd_attached(void *page);
void cd_attach_clear(void *page);
int cd_draft_message(void *page, char *out, int cap);
int cd_add_at(void *page, float out[2]);
void cd_files(void *page, const char *lines);
// The file in the pane on the right (page/filepane.coax, GitHub #13760). cd_file_most: the bytes it
// shows at most. cd_file_open: a file read (its path as shown, its bytes, its size on disk; the
// carrier keeps a copy for the page); cd_file_failed: one that could not be read, and why.
// cd_file_text: the editor's text to save, its length (-1 when it does not fit or nothing is
// edited); cd_file_saved: the bytes written; cd_file_save_failed: why a save failed; cd_file_close
// closes the pane; cd_file_front brings the open file forward. cd_file_mode: 0 none, 1 edited
// here, 2 read-only, 3 not read; cd_file_dirty: changes not saved; cd_file_shown: it shows now;
// cd_file_name: its name, NUL-ended. cd_action asks 40 save, 41 open it in its own app, 42 close
// (ask first when dirty), 43 keep the keyboard on the view for it.
int cd_file_most(void);
int cd_file_edit_most(void);
int cd_file_line(void *page);
int cd_file_open(void *page, const char *path, const char *bytes, int len, long long size);
int cd_file_reload(void *page, const char *bytes, int len, long long size);
void cd_file_disk_changed(void *page);
void cd_file_jump(void *page, int start_line, int end_line);
int cd_file_set_edit(void *page, int on);
int cd_file_toggle_expand(void *page);
int cd_file_toggle_hide(void *page);
void cd_file_set_preview_next(void *page, int preview);
void cd_file_find_open(void *page);
void cd_file_goto_open(void *page);
int cd_file_crumb_dir(void *page, char *out, int cap);
int cd_file_dir_set(void *page, const char *lines);
int cd_file_tab_step(void *page, int dir);
int cd_file_middle_click(void *page, float x, float y);
int cd_sel_file_lines(void *page, int out_lines[2]);
void cd_scroll_x(void *page, float dx, int precise);
void cd_file_failed(void *page, const char *path, const char *why);
int cd_file_text(void *page, char *out, int cap);
void cd_file_saved(void *page, const char *bytes, int len);
void cd_file_save_failed(void *page, const char *why);
void cd_file_close(void *page);
int cd_file_front(void *page);
int cd_file_mode(void *page);
int cd_file_dirty(void *page);
int cd_file_shown(void *page);
int cd_file_name(void *page, char *out, int cap);
int cd_file_path(void *page, char *out, int cap);
int cd_file_expanded(void *page);
int cd_file_hidden(void *page);
int cd_file_open_scene(void *page, const char *path);
int cd_file_scene_rect(void *page, float out[4]);
// File Explorer directory tree, multi-tab open files, and Open-in-Editor picker (page/filetree.coax, #13881).
// cd_action asks: 86 list project files, 87 open requested path, 88 launch picked editor, 89 close tab.
int cd_filetree_set(void *page, const char *lines);
void cd_filetree_open(void *page, int on);
int cd_filetree_shown(void *page);
int cd_filetree_req_path(void *page, char *out, int cap);
int cd_filetree_close_tab(void *page);
int cd_filetree_tab_drop(void *page, int idx);
int cd_filetree_tab_path(void *page, int idx, char *out, int cap);
void cd_editors_set(void *page, int mask, const char *custom_cmd, const char *ssh_host);
int cd_editor_pick_id(void *page);
int cd_editor_cmd(void *page, int editor_id, const char *path, int line, char *out, int cap);
// The live 3D card on screen (page/shows.coax, #13812): its rect then the conversation's clip (x, y, w, h each,
// points from the top left) into out, its scene's path into path. Returns the path's length; 0 when none shows.
int cd_live_scene(void *page, float out[8], char *path, int cap);
// What the page drew over everything in its last frame (menus, popovers, dialogs, toasts): up to rects rects
// (x, y, w, h each, points from the top left) into out, for the 3D views over the page to cut out (#13817).
int cd_over_rects(void *page, float *out, int rects);
// The iOS Simulator in the pane (page/simpane.coax, GitHub #13811). cd_sim_setup: where stills
// and the person's screenshots go. cd_sim_show: View > iOS Simulator (1 open, 0 close).
// cd_sim_connected: the host reached the helper's socket (1) or could not (0, why). cd_sim_line:
// a line the helper wrote (no line feed); cd_sim_out: the lines the page queued for the helper
// (each ending in a line feed), their length. cd_sim_tick: 15 a second while the screen
// shows. cd_sim_rect: the screen's x, y, w, h (top-left points), covered (1: hide the view) and
// the device frame's width round the screen (the host draws the device's chrome in it).
// cd_sim_still: the newest still's path (NUL-ended), and how many there have been. cd_action 46
// asks; cd_sim_op says what: 1 the device menu (cd_sim_menu rows "title\tstate\tshown", then
// cd_sim_pick), 2 a screenshot saved (cd_sim_saved), 3 the pane closed, 4 it opened.
void cd_sim_setup(void *page, const char *stills, const char *shots);
void cd_sim_show(void *page, int open);
int cd_sim_open(void *page);
void cd_sim_connected(void *page, int ok, const char *why);
int cd_sim_line(void *page, const char *line, int len);
int cd_sim_out(void *page, char *out, int cap);
void cd_sim_tick(void *page);
int cd_sim_rect(void *page, float out[6]);
int cd_sim_still(void *page, char *out, int cap);
int cd_sim_op(void *page);
int cd_sim_saved(void *page, char *out, int cap);
int cd_sim_menu(void *page, char *out, int cap);
int cd_sim_pick(void *page, int i);
int cd_sim_device(void *page, char *out, int cap);
// cd_sim_tips: the pane's icon buttons' tooltips, one a line "x\ty\tw\th\ttext" (top-left points).
int cd_sim_tips(void *page, char *out, int cap);
// The person's hand on the screen's view: cd_sim_touch a finger (phase 0 down, 1 moved, 2 up) at
// x, y from the view's top left in a view w x h; cd_sim_key a key (its Mac key code and the
// characters it types). Each queues a request (cd_sim_out); 0 when the helper has no input.
int cd_sim_touch(void *page, int phase, float x, float y, float w, float h);
int cd_sim_key(void *page, int code, const char *chars);
// cd_sim_pinch two fingers (the pointer and its mirror through the screen's centre: Option-drag);
// cd_sim_scroll a scroll as a dragging finger (phase 0 began, 1 changed, 2 ended; dx, dy view
// points the content follows); cd_sim_command a Command shortcut (1 when it was the simulator's).
int cd_sim_pinch(void *page, int phase, float x, float y, float w, float h);
int cd_sim_scroll(void *page, int phase, float x, float y, float dx, float dy, float w, float h);
int cd_sim_command(void *page, int code, const char *chars, int shift);
// Integrated multi-tab terminal pane (page/termpane.coax, GitHub #13869).
void cd_term_toggle(void *page);
void cd_term_show(void *page, int open);
int cd_term_open(void *page);
int cd_term_shown(void *page);
int cd_term_new_tab(void *page, const char *title, const char *cwd);
int cd_term_feed(void *page, int tab_id, const char *bytes, int len);
void cd_term_exited(void *page, int tab_id, int code);
int cd_term_op(void *page);
int cd_term_op_tab(void *page);
int cd_term_active_id(void *page);
int cd_term_tab_cwd(void *page, int tab_id, char *out, int cap);
int cd_term_input_out(void *page, char *out, int cap);
int cd_term_selected(void *page, char *out, int cap);
int cd_term_resize_due(void *page, int *out_cols, int *out_rows);
int cd_term_ports(void *page, int tab_id, const char *payload);
// Native POSIX PTY helpers (macOS / Linux): spawn shell in controlling PTY, resize, and terminate.
int cd_pty_spawn(const char *shell, const char *cwd, int cols, int rows, int *out_pid);
int cd_pty_read(int handle, char *out, int cap);
int cd_pty_write(int handle, const char *data, int len);
int cd_pty_resize(int master_fd, int cols, int rows);
void cd_pty_kill(int pid);
void cd_pty_close(int handle, int pid);
// The pinned chat id and new 0-based pinned slot after a drag reorder (action 10).
int cd_pin_move(void *page, char *id_out, int cap, int *to_out);
int cd_title(void *page, char *out, int cap);
// The id of the chat whose sidebar row is at (x, y) device pixels, 0 when none is there.
int cd_chat_at(void *page, float x, float y, char *out, int cap);
// The id of the chat at 1-based sidebar visual slot (Cmd+1..9), 0 when none is there.
int cd_chat_slot(void *page, int slot, char *out, int cap);
// Nonzero when the persistent Foreman sidebar row is at (x, y) device pixels.
int cd_foreman_at(void *page, float x, float y);
int cd_save_due(void *page);
int cd_save(void *page, char *out, int cap);
int cd_load(void *page, const char *text);
int cd_recall_line(void *page, char *out, int cap);
// cd_claude: whether Claude Code is installed here (with it, Microcoder may hand a task to a Claude
// model). cd_agent_claude: whether this sub-agent runs in Claude Code, on the Claude worker.
void cd_claude(void *page, int on);
// Whether a sub-agent can run in Claude Code here: claudeworker is in the app and the claude command
// is installed and signed in (GitHub #14104).
void cd_claude_sub(void *page, int on);
// Live Claude Code availability & sign-in summary shown next to the toggle in Settings > Agent (#14104).
void cd_claude_status(void *page, const char *status);
void cd_agy(void *page, int on);
void cd_agy_models_clear(void *page);
int cd_agy_models_add(void *page, const char *inst_id, const char *inst_name, const char *slug, const char *name, int efforts_mask, int default_effort, int is_default);
int cd_model_inst_id(void *page, char *out, int cap);
int cd_model_agy(void *page);
int cd_model_inkling(void *page);
int cd_model_hybrid(void *page);
int cd_model_flawed(void *page);
int cd_model_flawed_local(void *page);
void cd_flawed_prefs_set(void *page, const int *vals, int count);
int cd_flawed_prefs_get(void *page, int *out, int cap);
void cd_flawed_info(void *page, const char *auth_status, const char *key_label, const char *base_url, const char *custom_model, const char *tools_summary, const char *limits_summary);
void cd_flawed_x_tools_set(void *page, int enabled);
int cd_flawed_x_tools(void *page);
void cd_flawed_x_key(void *page, const char *key_label);
// cd_model_claude: whether the shown chat's model is a Claude one, which the Claude worker runs
// (cd_model_provider says 7). cd_orchestrator_set: Settings > Models' pick of the model new chats
// start on, as the host kept it: claude 0 for Gemini 4 Neon, 1 for Claude, and the Claude model
// (0 Fable 5.2, 1 Opus 5.5, 2 Sonnet 5.5, 3 Haiku 5.5). cd_orchestrator and cd_orchestrator_model
// read the pick back after the page asks (action 97), for the host to keep.
int cd_model_claude(void *page);
void cd_orchestrator_set(void *page, int claude, int model);
int cd_orchestrator(void *page);
// cd_claude_effort_set: the thinking level Settings > Models keeps for a Claude model (0 Fable 5.2,
// 1 Opus 5.5, 2 Sonnet 5.5, 3 Haiku 5.5): 0 low, 1 medium, 2 high, 3 x-high, 4 max. A chat on the
// model and a sub-agent on it run at it. cd_claude_effort reads one back after the page asks
// (action 98), for the host to keep.
void cd_claude_effort_set(void *page, int model, int level);
int cd_claude_effort(void *page, int model);
int cd_orchestrator_model(void *page);
// cd_openrouter: the OpenRouter models set with Coder > OpenRouter Models ("" for none): main is a
// composer picker entry for Microcoder, sub is a sub-agent level (openrouter).
void cd_openrouter(void *page, const char *main, const char *sub);
// cd_pick_model: the shown chat's model by name (a launch's --model); 0 when no entry has that name.
int cd_pick_model(void *page, const char *name);
int cd_agent_claude(void *page, int agent);
int cd_agent_engine(void *page, int agent);
// Opens the transcript of sub-agent n (1 is the first) of the newest message that has that many, on
// the window's right, as a press on its row does. 0 when no message has.
int cd_pane(void *page, int n);
// The sidebars' widths as dragged, in points at the usual text size; 0 is one never dragged.
// cd_sides is 1 once after a drag ends: keep them then.
int cd_sides(void *page, float out[2]);
void cd_sides_set(void *page, float left, float right);
int cd_stop_line(char *out, int cap);
int cd_forget_line(char *out, int cap);
// Follow-ups (GitHub #13715, #13716). The worker owns the queue and a running turn's steers; these
// write its lines and read back what it last said. ids are the host's (a UUID each), stable across
// a reconnect: the same id twice changes nothing.
// cd_steer_line: input for the running turn ({"steer"...}), 0 when no worker turn runs.
// cd_queue_message_line: op "add" or "update" with the message's whole task line inside.
// cd_queue_line: op open (key = the chat id), delete, move (to), promote (now: start it now),
// pause, resume, clear, list. cd_interrupt_line: stop the turn; resubmit sends its pending steers
// as a new turn. cd_followup_began: 1 once when the worker started a turn on its own (keep the
// chat as for a sent message, write nothing). cd_queue_waiting: items wait and the queue is not
// paused (keep the worker). cd_steer_status: 0 sent, 1 accepted, 2 rejected (cd_steer_reason:
// no_active_turn, expected_turn_mismatch, active_turn_not_steerable, invalid, full), 3 applied,
// 4 queued (moved to the queue's head), 5 resubmitted. The text reads end with a zero byte.
int cd_steer_line(void *page, const char *id, const char *text, char *out, int cap);
int cd_queue_message_line(void *page, const char *op, const char *id, const char *text, const char *session, const char *cwd, char *out, int cap);
int cd_queue_line(void *page, const char *op, const char *id, int to, int now, const char *key, char *out, int cap);
int cd_interrupt_line(void *page, int resubmit, char *out, int cap);
int cd_followup_began(void *page);
int cd_queue_waiting(void *page);
int cd_queue_count(void *page);
int cd_queue_paused(void *page);
int cd_queue_reason(void *page, char *out, int cap);
int cd_queue_item_id(void *page, int i, char *out, int cap);
int cd_queue_item_text(void *page, int i, char *out, int cap);
int cd_queue_item_cut(void *page, int i);
int cd_steer_count(void *page);
int cd_steer_status(void *page, int i);
int cd_steer_text(void *page, int i, char *out, int cap);
int cd_steer_reason(void *page, int i, char *out, int cap);
// The tray and the composer (GitHub #13717). cd_followup_submit: Return (queue=0, steers) or
// Shift-Return (queue=1, queues) while a reply runs or a queued item is edited; 1 when it asked
// the host (cd_action 25), 0 when Return sends the draft (cd_submit) or Shift-Return inserts a
// new line. cd_followup_escape: Esc gives up an edit or stops the reply; 1 when it did.
// cd_followup_op / cd_followup_item: what cd_action 25 asks: 1 resume, 2 clear, 3 delete, 4 move
// up, 5 edit, 6 send (steer it in while a reply runs, else promote now), 7 send the waiting steer
// now (interrupt with resubmit), 9 queue a steer not taken; 20 steer the draft, 21 queue the
// draft, 22 save the draft as the edited item, 23 give up the edit, 24 interrupt. item: the
// queued item's place, or the steer's. cd_followup_editing: the queued item the composer holds
// (-1 none); cd_followup_edited reads it. cd_followup_mode / cd_followup_queues: kept for ABI
// compatibility (Return always steers). cd_steer_id: steer i's id. cd_steer_dismiss: steer i
// leaves the tray.
int cd_followup_submit(void *page, int other);
int cd_followup_escape(void *page);
int cd_followup_op(void *page);
int cd_followup_item(void *page);
void cd_followup_editing(void *page, int i);
int cd_followup_edited(void *page);
void cd_followup_mode(void *page, int queue_first);
int cd_followup_queues(void *page);
int cd_steer_id(void *page, int i, char *out, int cap);
void cd_steer_dismiss(void *page, int i);
int cd_worker_turn(void *page);
// One line the worker wrote, without its newline.
void cd_line(void *page, const char *line);
// The worker could not start or went away: the running message says why.
void cd_failed(void *page, const char *why);
// Marks the running turn as waiting for local model load (1) or finished loading (0, resetting elapsed/TTFT start).
void cd_turn_loading_model(void *page, int loading);
int cd_running(void *page);
// The chat's running total cost in microdollars (1,000,000 = $1.00), updated in real time as attempts arrive.
int64_t cd_cost_usd_micros(void *page);
int64_t cd_budget_usd_micros(void *page);
int cd_set_budget_usd_micros(void *page, int64_t micros);
int cd_budget_exceeded(void *page);
int cd_budget_approve(void *page);
// Active thread goal (/goal): status (0=none, 1=active, 2=paused, 3=complete, 4=blocked, 5=budget_limited, 6=failed).
int cd_goal_status(void *page);
int cd_goal_time(void *page);
int cd_goal_turns(void *page);
int cd_goal_evals(void *page);
int cd_goal_tokens(void *page);
int64_t cd_goal_cost_usd_micros(void *page);
int cd_goal_objective(void *page, char *out, int cap);
int cd_goal_reason(void *page, char *out, int cap);
int cd_goal_max_consec(void *page);
int cd_goal_set_max_consec(void *page, int cap);
int cd_goal_set(void *page, const char *objective);
int cd_goal_set_status(void *page, int status);
int cd_goal_clear(void *page);
int cd_copied(void *page, char *out, int cap);
// cd_box: the drawn box (points: x, y from the content's top-left, w, h) of the row with this id; 0 when none shows.
int cd_box(void *page, const char *id, float box[4]);
// The text size: a row of 0 to 7, 2 the usual. cd_zoom moves it by rows (0 leaves it), cd_zoom_set
// names the row. Each returns the row it is at.
int cd_zoom(void *page, int by);
int cd_zoom_set(void *page, int row);
// A page with no window, for a chat whose reply goes on out of view: every cd_ call that reads
// lines, answers workers or keeps text works on it. cd_take moves a chat, run and all, from one
// page to another and leaves the first a new chat (0 when the other holds a running chat).
// cd_tick counts seconds on a page with no window. cd_close frees either kind.
void *cd_headless(void);
int cd_take(void *to, void *from);
void cd_tick(void *page, float dt);
void cd_close(void *page);
// Settings (settings.coax). cd_settings_open: open it on a page (0 General, 1 Models, 2 Foreman,
// 3 Account, 4 About & updates; -1 the last one shown), scrolled to a row id ("" the top); a page
// below -1 closes it. cd_settings_page: the page it shows, -1 while closed. cd_settings_info: the
// Claude key's and the OpenRouter key's state as shown ("" not set) and the app's version.
// cd_settings_tier: the tier a press on Foreman's page chose (cd_action 18). cd_search_set: the
// search's text. cd_search_submit: Return in it; 0 when it found nothing. cd_search_clear: Esc,
// a search with words emptied (0 when it was empty).
// cd_action asks: 13 settings opened or closed (move the keyboard), 14/15/29 text size up/down/reset,
// 16 the Claude key, 17 OpenRouter, 18 Foreman's tier, 19 its audit log, 20 clear its history,
// 21 log in (the web page), 22 check for updates, 23 the search field wants the keyboard,
// 33 Antigravity CLI/model/effort, 34 Antigravity review mode, 35 Antigravity sign-in/profile.
void cd_settings_open(void *page, int which, const char *row);
int cd_settings_page(void *page);
void cd_settings_info(void *page, const char *claude, const char *openrouter, const char *version);
void cd_settings_gemini(void *page, const char *gemini);
void cd_settings_local(void *page, const char *status);
void cd_settings_executor(void *page, const char *status, const char *lineage, const char *badge);
void cd_settings_pylon(void *page, const char *state, const char *contrib, const char *sats, const char *release);
void cd_settings_wallet(void *page, const char *status, const char *balance, const char *addr, const char *npub, const char *limit, const char *backup, const char *history, int ready);
void cd_wallet_open(void *page, int open);
int cd_wallet_shown(void *page);
void cd_wallet_info(void *page, const char *btc_balance, const char *nostr_hex, const char *nostr_path, const char *nostr_custody, const char *nostr_status, int has_seed);
void cd_inkling(void *page, int on);
void cd_inkling_info(void *page, const char *id, const char *label, const char *desc);
void cd_show_other_models_set(void *page, int on);
int cd_show_other_models(void *page);
void cd_hybrid_exec(void *page, int on);
// cd_settings_instructions: the agent instructions' state General shows ("Default", "Edited"; #13808).
void cd_settings_instructions(void *page, const char *words);
// cd_settings_custom_prompt: the custom system prompt's state ("Off", "Active") and 1-line preview.
void cd_settings_custom_prompt(void *page, const char *words, const char *preview);
// The sign-in Gemini models run on, from mcworker --auth: kind "vertex", "key" or "none", and its words.
void cd_settings_gauth(void *page, const char *kind, const char *text);
// The model agy opens a session on with the current settings (agyworker --probe): its id and name.
void cd_agy_seen(void *page, const char *id, const char *name);
void cd_settings_agy(void *page, const char *status, int mode, const char *model, const char *auth);
int cd_settings_agy_mode(void *page);
int cd_settings_tier(void *page);
void cd_search_set(void *page, const char *text);
int cd_search_submit(void *page);
int cd_search_clear(void *page);
// The window's title bar (page/layout/titlebar.coax, GitHub #13741). cd_bar_drags: whether a press at
// (x, y), window points from its top left, is on the bar where nothing of the page's takes it (the
// window moves). cd_bar_full: the window went into full screen (1) or came out (0).
int cd_bar_drags(void *page, float x, float y);
void cd_bar_full(void *page, int on);
// cd_ctrl_keys: a Linux or Windows window, so key hints read Ctrl and Ctrl-N starts a new chat.
// cd_inkling_label: the local model's name with the variant in use, for the model chip.
void cd_ctrl_keys(void *page, int on);
void cd_inkling_label(void *page, const char *label);
// Dialogs and right-click menus drawn over the page (page/overlay.coax, GitHub #13746).
// A dialog: cd_dialog_begin (size 0 sm, 1 md, 2 lg), its fields (secure; lines 1 a line, more a
// box) and buttons in the foot's order (kind 0 primary, 1 secondary, 2 destructive; aside at the
// foot's start), then cd_dialog_show with the buttons Return and Escape stand for (-1 none) and the field the keyboard
// starts on.
// cd_dialog_answer: the button pressed, -1 cancelled, -2 none yet (once). cd_dialog_value: a
// field's text, NUL-ended (-1 when it does not fit). cd_dialog_set: a field's text.
// The field with the keyboard is the page's editor (cd_key, the input method): a secure one shows dots and never copies.
// A menu: cd_menu_begin, its items (kind 0 row, 1 heading, 2 rule), cd_menu_show at the pointer in
// the canvas's device pixels. cd_menu_answer: the item chosen, -1 none, -2 not yet (once).
// While one is up it takes the pointer (cd_on_overlay's function is called after each pointer
// event) and the wheel; cd_overlay_key gives it a key (-1 Escape, -2 Return, -6 up, -7 down,
// -13 Tab, -3 Backspace, which on the palette's empty field goes back; mods 1 Shift, 8 Command): 0 leaves the key to the field with the keyboard.
void cd_on_overlay(void *page, void (*fn)(void *context), void *context);
// The command palette (page/palette.coax, GitHub #13700), drawn as the dialogs are; its field is
// the page's fourth editor (page/editor.coax), typed into as the others are. cd_palette_toggle: ⌘K opens it in a
// scope (0 All, 1 Sessions, 2 Commands, 3 Settings) or closes it; whether it is up now.
// cd_palette_command: what cd_action 26 asks (0 watch the palette that opened, 16 rename the chat
// shown, 17 delete it, 18 stop every running chat). cd_chat_step: ⌃Tab (1) and ⌃⇧Tab (-1), then
// cd_action opens the chat. cd_toggle_sidebar: ⌘B. cd_toggle_models: ⌘/.
int cd_palette_toggle(void *page, int scope);
int cd_palette_open(void *page);
int cd_palette_command(void *page);
int cd_chat_step(void *page, int dir);
void cd_toggle_sidebar(void *page);
void cd_toggle_models(void *page);
void cd_dialog_begin(void *page, int size, const char *title, const char *body);
void cd_dialog_body(void *page, const char *body);
int cd_dialog_field(void *page, const char *label, const char *value, const char *hint, int secure, int lines);
int cd_dialog_button(void *page, const char *label, int kind, int aside);
void cd_dialog_show(void *page, int confirm, int cancel, int focus);
void cd_dialog_select_all(void *page);
int cd_dialog_answer(void *page);
int cd_dialog_value(void *page, int i, char *out, int cap);
int cd_dialog_set(void *page, int i, const char *text);
void cd_menu_begin(void *page);
int cd_menu_item(void *page, const char *label, int kind, int checked, int disabled, int danger);
void cd_menu_show(void *page, float x, float y);
int cd_menu_answer(void *page);
int cd_overlay_open(void *page);
int cd_overlay_key(void *page, int key, int mods);
void cd_gym_set(void *page, int open);
int cd_gym_open(void *page);
int cd_gym_rect(void *page, float out[4]);
// Experimental features (log in and the account, Gym, Foreman): set by the host from UserDefaults; read after CP_ASK_EXPERIMENTAL.
void cd_experimental_set(void *page, int on);
int cd_experimental(void *page);
void cd_flags_set(void *page, int64_t mask);
int64_t cd_flags(void *page);
void cd_local_state(void *page, int os_ok, int hw_ok, int ram_gb, int dl_state, int pct, int dl_mb, int total_mb, const char *err);
// The onboarding's Connect Google Antigravity (where Inkling cannot run): whether agyworker is bundled
// to offer it, 0 idle / 1 connecting / 2 failed, the step it is on or why it failed, and while the
// Antigravity CLI downloads its percent (-1 otherwise), MB done and MB in all (0 unknown).
void cd_agy_connect(void *page, int avail, int state, const char *msg, int pct, int dl_mb, int total_mb);
void cd_cloud_authed_set(void *page, int on);
void cd_settings_account(void *page, const char *email, const char *org, const char *paid, const char *promo, const char *promo_exp, const char *github, const char *enroll, const char *target, const char *projects);
// Git Actions toolbar (page/gitactions.coax, GitHub #13871). cd_action 49 asks; cd_git_op says which op.
void cd_git_status(void *page, int in_repo, int in_worktree, int dirty, int ahead, int behind);
void cd_git_mode_set(void *page, int mode);
int cd_git_mode(void *page);
int cd_git_branches(void *page, const char *lines);
void cd_git_busy(void *page, int busy, const char *label);
void cd_git_output_clear(void *page);
void cd_git_output_append(void *page, const char *chunk);
void cd_git_output_done(void *page, int failed);
void cd_git_wt_status(void *page, int status, const char *note);
int cd_git_op(void *page);
int cd_git_anchor(void *page, float out[2]);
int cd_git_needs_guard(const char *branch, int op);
int cd_git_valid_branch(const char *name);
int cd_git_valid_commit(const char *msg);
// Live Git diff viewer, changed-files tree, and inline review comments (page/gitdiff.coax, GitHub #13870).
int cd_git_diff_max(void);
void cd_git_diff_set(void *page, const char *bytes, int len);
int cd_git_diff_files(void *page);
int cd_review_pick(void *page, char *path, int path_cap, char *snippet, int snip_cap, char *body, int body_cap, int meta[4]);
int cd_review_comment_add(void *page, const char *path, int start_line, int end_line, int side, const char *snippet, const char *body);
int cd_review_comment_edit(void *page, int id, const char *body);
int cd_review_comment_delete(void *page, int id);
int cd_review_comments_submit(void *page);
int cd_review_comments_count(void *page);
// Per-turn Git checkpoints (page/checkpoint.coax, GitHub #13872). cd_action 53 asks; cd_ckpt_op says which op.
void cd_ckpt_set_base(void *page, int present);
void cd_ckpt_mark(void *page, int turn, int present);
int cd_ckpt_sync(void *page, const char *chat, const char *refs_list);
int cd_ckpt_has(void *page, int turn);
int cd_ckpt_diff_set(void *page, int turn, const char *bytes, int len, const char *label);
void cd_ckpt_diff_clear(void *page);
int cd_ckpt_rewind_to(void *page, int turn);
int cd_ckpt_op(void *page);
int cd_ckpt_target(void *page);
int cd_ckpt_nturns(void *page);
int cd_ckpt_ref(const char *chat, int turn, char *out, int cap);
int cd_ckpt_base_ref(const char *chat, char *out, int cap);
int cd_ckpt_prefix(const char *chat, char *out, int cap);
int cd_ckpt_diff_from(void *page, const char *chat, int turn, char *out, int cap);
int cd_ckpt_needs_confirm(int dirty_files, int turns_dropped);
int cd_ckpt_restore_safety(void *page, int turn, int shared_active_chats, int can_rollback);
int cd_ckpt_same_checkout(const char *dir_a, const char *dir_b);
// Interactive permission, sub-agent approval, Plan Mode, and Secret request cards (page/permit.coax, GitHub #13873).
int cd_permit_open(void *page);
int cd_permit_kind(void *page);
int cd_permit_pending(void *page);
void cd_permit_approval_mode_set(void *page, int on);
int cd_permit_approval_mode(void *page);
void cd_permit_full_auto_set(void *page, int on);
int cd_permit_full_auto(void *page);
int cd_permit_secret_name(void *page, char *out, int cap);
int cd_permit_title(void *page, char *out, int cap);
// Answers the open permission card: allow with its choice idx, or deny. For headless checks.
int cd_permit_choose(void *page, int allow, int idx);
int cd_permit_body(void *page, char *out, int cap);
int cd_permit_secret_done(void *page, int saved);
// Turn-completion & needs-input OS notifications, audio chimes, and Dock/taskbar badges (page/notify.coax, GitHub #13874).
void cd_notify_mode_set(void *page, int mode);
int cd_notify_mode(void *page);
int cd_notify_decide(int mode, int event, int app_focused, int is_active_chat);
int cd_notify_goal_event(int old_status, int new_status);
int cd_notify_title(int event, const char *chat_title, char *out, int cap);
int cd_notify_body(int event, const char *detail, char *out, int cap);
int cd_notify_badge_label(int count, char *out, int cap);
// Sidebar archiving, snoozing, bulk actions, and undo toast (page/sidebar_groups.coax; #13875).
void cd_sb_now_ms(void *page, int64_t now_ms);
int cd_sb_op(void *page);
int cd_sb_selected_ids(void *page, char *out, int cap);
void cd_sb_undo_show(void *page, const char *text, int kind, float duration);
void cd_sb_undo_dismiss(void *page);
void cd_sb_set_view(void *page, int mode);
int cd_sb_view(void *page);
int cd_sb_sel_count(void *page);
void cd_sb_condensed_set(void *page, int condensed);
int cd_sb_condensed(void *page);
// In-thread Find (⌘F), Transcript Minimap, and 3-mode Command Palette (page/find.coax, GitHub #13876).
void cd_find_open(void *page);
void cd_find_close(void *page);
int cd_find_is_open(void *page);
void cd_find_set_query(void *page, const char *text);
int cd_find_step(void *page, int dir);
int cd_find_count(void *page);
int cd_find_current(void *page);
int cd_scroll_to_turn(void *page, int turn);
void cd_minimap_toggle(void *page);
int cd_minimap_on(void *page);
int cd_palette_mode(void *page);
void cd_palette_set_mode(void *page, int mode);
int cd_palette_query(void *page, char *out, int cap);
void cd_palette_content_hits(void *page, const char *payload);
int cd_palette_jump_chat(void *page, char *out, int cap);
int cd_palette_jump_turn(void *page);
// Usage & quota limits dashboard, composer popover, multi-account pooling & limit recovery (page/usage.coax, GitHub #13877).
void cd_usage_clear(void *page);
int cd_usage_set_account(void *page, int provider, const char *profile, const char *plan, int status, const char *why, int64_t got_ms, int limited, int64_t limit_reset_s);
int cd_usage_add_window(void *page, int acct_idx, const char *label, int used_bp, int64_t reset_s);
void cd_usage_spend_reset(void *page);
int cd_usage_spend_add(void *page, const char *path, int provider, const char *model, int64_t in_tok, int64_t cached_tok, int64_t out_tok, int64_t fallback_micros);
void cd_usage_price_clear(void *page);
int cd_usage_price_set(void *page, const char *model, int64_t in_micros_per_m, int64_t out_micros_per_m, int64_t cached_micros_per_m);
void cd_usage_pool_set(void *page, int enabled);
int cd_usage_pool_enabled(void *page);
int cd_usage_pool_select(void *page, int provider);
void cd_usage_recovery_set(void *page, int enabled);
int cd_usage_recovery_enabled(void *page);
int cd_usage_tick(void *page, int64_t now_s);
int cd_usage_recovery_msg(void *page, char *out, int cap);
void cd_usage_refreshing_set(void *page, int on);
int cd_usage_is_index_db(const char *path);
int64_t cd_usage_total_cost_micros(void *page);
int64_t cd_usage_total_tokens(void *page);
void cd_usage_cloud_set(void *page, int64_t credit_msat, int64_t today_micros, int64_t month_micros, int64_t total_micros, int64_t decision_micros, int64_t decision_calls, int64_t in_tok, int64_t cached_tok, int64_t out_tok, int64_t calls, int synced);
void cd_usage_credits_set(void *page, int64_t credit_msat, int known);
int64_t cd_usage_credits_msat(void *page);
// MCP server management, OAuth PKCE card, and Skills catalog (page/mcpskills.coax, GitHub #13879).
int cd_mcp_load_json(void *page, const char *json);
int cd_mcp_save_json(void *page, char *out, int cap);
int cd_mcp_count(void *page);
int cd_mcp_target(void *page);
int cd_mcp_add(void *page, const char *name, int transport, const char *endpoint, int enabled);
int cd_mcp_remove(void *page, int idx);
int cd_mcp_toggle(void *page, int idx);
int cd_mcp_set_status(void *page, int idx, int status, int tool_count, const char *error_msg);
int cd_mcp_oauth_require(void *page, const char *server_name, const char *auth_url, const char *pending_tool);
int cd_mcp_oauth_complete(void *page, const char *server_name, const char *nonce, int ok);
int cd_mcp_oauth_server(void *page, char *out, int cap);
int cd_skills_load(void *page, const char *lines);
int cd_skills_count(void *page);
int cd_skills_target(void *page);
int cd_skills_toggle(void *page, int idx);
int cd_skill_name(void *page, int idx, char *out, int cap);
// External CLI & ACP Registry providers, cross-provider budgeted handoff, Fresh Session & multi-model fan-out (page/providers.coax; #13878).
void cd_set_codex(void *page, int on, const char *status, const char *auth);
void cd_set_cursor(void *page, int on, const char *status, const char *auth);
int cd_acp_load(void *page, const char *json_text);
int cd_acp_save(void *page, char *out, int cap);
int cd_acp_add(void *page, const char *id, const char *name, const char *program, const char *args, int enabled);
int cd_acp_remove(void *page, const char *id);
int cd_acp_count(void *page);
int cd_model_provider(void *page);
int cd_model_id_out(void *page, char *out, int cap);
int cd_model_acp_program(void *page, char *out, int cap);
int cd_model_acp_args(void *page, char *out, int cap);
void cd_fresh_session_set(void *page, int on);
int cd_fresh_session(void *page);
int cd_handoff_compose(void *page, const char *from_provider, const char *to_provider, int budget, char *out, int cap);
int cd_handoff_needed(void *page, int prev_kind, int next_kind);
int cd_fanout_toggle(void *page, const char *model_id);
void cd_fanout_set_active(void *page, int active);
void cd_fanout_clear(void *page);
int cd_fanout_count(void *page);
int cd_fanout_active(void *page);
int cd_fanout_target(void *page, int idx, char *out, int cap);
int cd_fanout_prompt(void *page, char *out, int cap);
// Native & local voice dictation in composer and Settings -> Voice (page/voice.coax; #13882).
int cd_voice_state(void *page);
void cd_voice_set_state(void *page, int state, const char *msg);
void cd_voice_level(void *page, float rms);
void cd_voice_partial(void *page, const char *text);
int cd_voice_commit(void *page, const char *text);
int cd_voice_backend(void *page);
void cd_voice_set_backend(void *page, int backend);
int cd_voice_mode(void *page);
void cd_voice_set_mode(void *page, int mode);
int cd_voice_fillers(void *page);
void cd_voice_set_fillers(void *page, int on);
int cd_voice_dict_set(void *page, const char *raw);
int cd_voice_dict_get(void *page, char *out, int cap);
void cd_voice_status_set(void *page, const char *mic, const char *whisper, int apple_ready, int whisper_ready);
// Remote SSH environments, Boats, WSL2 path translation, Server Exposure & Keep-Awake (page/environments.coax; #13883).
int cd_env_load_ssh_config(void *page, const char *config);
void cd_env_clear_remote(void *page);
int cd_env_add(void *page, int kind, const char *name, const char *hostname, const char *user, int port, const char *remote_folder);
int cd_env_set_state(void *page, int idx, int state, const char *error_msg);
int cd_env_select(void *page, int idx);
int cd_env_active(void *page);
int cd_env_target(void *page);
int cd_env_count(void *page);
int cd_env_kind(void *page, int idx);
int cd_env_name(void *page, int idx, char *out, int cap);
int cd_env_host(void *page, int idx, char *out, int cap);
void cd_env_expose_set(void *page, int mode, const char *status);
int cd_env_expose_mode(void *page);
void cd_env_pair_code_set(void *page, const char *code);
void cd_env_device_clear(void *page);
int cd_env_device_add(void *page, const char *id, const char *name, const char *detail);
int cd_env_device_revoke(void *page, int idx);
int cd_env_device_target(void *page);
int cd_env_device_id(void *page, int idx, char *out, int cap);
int cd_env_device_count(void *page);
void cd_env_keep_awake_set(void *page, int enabled);
int cd_env_keep_awake(void *page);
void cd_env_awake_active_set(void *page, int active);
int cd_env_should_keep_awake(void *page, int bg_running);
int cd_env_win_to_wsl(const char *path, char *out, int cap);
int cd_env_wsl_to_win(const char *path, const char *distro, char *out, int cap);
// Rich composer & transcript upgrades (page/rich.coax; #13884): prompt stash/history, inline quote, Side Chat pane.
int cd_stash_push(void *page, const char *text);
int cd_stash_pop(void *page, int idx);
int cd_stash_remove(void *page, int idx);
int cd_stash_count(void *page);
int cd_stash_save(void *page, char *out, int cap);
int cd_stash_load(void *page, const char *data);
int cd_hist_count(void *page);
int cd_hist_save(void *page, char *out, int cap);
int cd_hist_load(void *page, const char *data);
int cd_rich_quote(void *page, const char *selected);
void cd_side_chat_open(void *page, const char *chat_id, const char *title);
int cd_side_chat_add_turn(void *page, const char *ask, const char *reply);
void cd_side_chat_close(void *page);
int cd_side_chat_is_open(void *page);
int cd_side_chat_id(void *page, char *out, int cap);
// Scheduled tasks, HMAC-SHA256 webhooks & "Update Everything" coordinator (page/scheduled.coax; #13885).
int cd_sched_load_json(void *page, const char *json);
int cd_sched_save_json(void *page, char *out, int cap);
int cd_sched_count(void *page);
int cd_sched_target(void *page);
int cd_sched_add(void *page, const char *id, const char *name, const char *cron, const char *folder, const char *prompt, int enabled);
int cd_sched_toggle(void *page, int idx);
int cd_sched_remove(void *page, int idx);
int cd_sched_mark_run(void *page, int idx, int64_t now_ms, const char *chat_id);
int cd_sched_get_id(void *page, int idx, char *out, int cap);
int cd_sched_get_name(void *page, int idx, char *out, int cap);
int cd_sched_get_cron(void *page, int idx, char *out, int cap);
int cd_sched_get_folder(void *page, int idx, char *out, int cap);
int cd_sched_get_prompt(void *page, int idx, char *out, int cap);
int cd_sched_is_enabled(void *page, int idx);
int cd_sched_cron_valid(const char *expr);
int cd_sched_cron_matches(const char *expr, int minute, int hour, int dom, int month, int dow);
int cd_sched_due(void *page, int64_t now_ms, int minute, int hour, int dom, int month, int dow, int *out_indices, int cap);
void cd_sched_webhook_set(void *page, int enabled, const char *status);
int cd_sched_webhook_admit(void *page, const char *secret, const char *delivery_id, const char *body, const char *sig_hex);
void cd_upd_all_set(void *page, int target, const char *current, const char *latest, int available, int leases, int atomic_switch, const char *status);
int cd_upd_all_decision(void *page, int target);
void cd_upd_all_busy_set(void *page, int busy);
// Embedded Web Preview Pane & SnapShot region capture (page/preview.coax; #13888).
void cd_preview_show(void *page, int open);
void cd_preview_toggle(void *page);
int cd_preview_open(void *page);
int cd_preview_shown(void *page);
int cd_preview_set_url(void *page, const char *raw);
int cd_preview_url(void *page, char *out, int cap);
void cd_preview_set_viewport(void *page, int vp);
int cd_preview_viewport(void *page);
void cd_preview_set_picking(void *page, int on);
int cd_preview_picking(void *page);
int cd_preview_rect(void *page, float out[5]);
int cd_preview_dom_pick(void *page, const char *selector, const char *tag, const char *text, const char *rect, const char *url, const char *note);
void cd_preview_trigger_snapshot(void *page);
int cd_preview_snapshot_done(void *page, const char *path, int64_t ts);
int cd_preview_last_snapshot(void *page, char *out, int cap);
// Theme engine, customizable when-clause keybindings, and i18n locale (page/customize.coax; #13887).
void cd_cust_theme_set(void *page, int mode, int skin, int high_contrast);
void cd_cust_system_dark_set(void *page, int is_dark);
int cd_cust_theme_mode(void *page);
int cd_cust_theme_skin(void *page);
int cd_cust_theme_contrast(void *page);
int cd_cust_import_vscode_theme(void *page, const char *json);
void cd_cust_clear_vscode_theme(void *page);
void cd_cust_locale_set(void *page, int locale);
int cd_cust_locale(void *page);
int cd_cust_kb_count(void *page);
int cd_cust_kb_target(void *page);
int cd_cust_kb_id(void *page, int idx, char *out, int cap);
int cd_cust_kb_label(void *page, int idx, char *out, int cap);
int cd_cust_kb_chord(void *page, int idx, char *out, int cap);
int cd_cust_kb_when(void *page, int idx, char *out, int cap);
int cd_cust_kb_rebind(void *page, int idx, const char *chord, const char *when_expr, int update_when);
int cd_cust_kb_rebind_id(void *page, const char *id, const char *chord, const char *when_expr, int update_when);
void cd_cust_kb_reset_all(void *page);
int cd_cust_kb_conflict(void *page, int idx);
int cd_cust_kb_match(void *page, const char *chord, int ctx, char *out_id, int cap);
// Pull Requests inbox, multi-forge source control, AI review tours & Issues view (page/forge.coax; #13886).
void cd_forge_open(void *page, int tab);
void cd_forge_close(void *page);
int cd_forge_shown(void *page);
int cd_forge_set_remote(void *page, const char *url);
void cd_forge_set_status(void *page, int loading, const char *msg);
void cd_forge_pr_clear(void *page);
int cd_forge_pr_add(void *page, int number, const char *title, const char *author, const char *head_ref, const char *base_ref, const char *state, const char *url, int draft, int is_authored, int review_requested, int files_total, uint64_t viewed_mask, int viewed_count);
void cd_forge_pr_finalize(void *page);
int cd_forge_pr_set_viewed(void *page, int number, uint64_t mask, int count);
void cd_forge_issue_clear(void *page);
int cd_forge_issue_add(void *page, int source, const char *key, const char *title, const char *team, const char *assignee, const char *state, const char *url, const char *body);
int cd_forge_selected_pr(void *page);
int cd_forge_selected_pr_viewed(void *page, uint64_t *out_mask, int *out_count);
int cd_forge_prompt(void *page, int tour, char *out, int cap);
int cd_forge_issue_prompt(void *page, char *out, int cap);
// Unified Gym mode bar & Lean 4 / Riemann Hypothesis Proof Workbench (page/gym-lean*.coax; #13946).
int cd_gym_mode(void *page);
void cd_gym_mode_set(void *page, int mode);
int cd_lean_atlas_set(void *page, const char *json);
int cd_lean_module_set(void *page, const char *json);
int cd_lean_search_set(void *page, const char *json);
int cd_lean_audit_set(void *page, const char *json);
int cd_lean_doctor_set(void *page, const char *json);
int cd_lean_verify_set(void *page, const char *json);
int cd_lean_apply_plan(void *page, const char *plan_json);
int cd_lean_state_json(void *page, const char *req_id, char *out, int cap);
int cd_lean_req_str(void *page, char *out, int cap);
void cd_lean_atlas_lod_set(void *page, int lod);
void cd_lean_view_set(void *page, int view);
int cd_lean_3d_rect(void *page, float out[4]);
void cd_file_lean_goal(void *page, int line, int ok, int accomplished, const char *summary);
// Settings -> Providers screen & Add provider 3-step modal wizard (page/providers_settings.coax).
void cd_ps_set_meta(void *page, const char *host_name, const char *project_scope, const char *checked_label, int refreshing);
void cd_ps_clear(void *page);
int cd_ps_add_instance(void *page, const char *id, int driver, const char *display_name, const char *version, int enabled, int is_default, int status, const char *headline, const char *summary, int accent);
void cd_ps_select(void *page, int idx);
void cd_ps_set_detail_config(void *page, const char *display_name, int accent, int auth_method, int api_key_set, const char *gcp_project, const char *gcp_location, const char *binary_path, const char *extra_path);
void cd_ps_set_detail_runtime(void *page, int rt_state, const char *rt_status, const char *rt_btn, int rt_pct, int rt_can_remove, const char *rt_err);
void cd_ps_set_detail_auth(void *page, int auth_state, const char *auth_sub, const char *auth_detail, const char *auth_btn, int auth_can_signout, const char *auth_url);
void cd_ps_env_clear(void *page);
int cd_ps_env_add(void *page, const char *key, const char *val, int secret, int has_secret);
void cd_ps_models_clear(void *page);
int cd_ps_models_add(void *page, const char *slug, const char *name, int enabled, int favorite, int thinking, int custom);
int cd_ps_selected(void *page);
int cd_ps_action_idx(void *page);
int cd_ps_inst_id(void *page, int idx, char *out, int cap);
int cd_ps_inst_enabled(void *page, int idx);
int cd_ps_field(void *page, int which, char *out, int cap);
int cd_ps_int(void *page, int which);
int cd_ps_env_get(void *page, int idx, char *key_out, int key_cap, char *val_out, int val_cap, int *secret_out, int *has_secret_out);
int cd_ps_model_get(void *page, int idx, char *slug_out, int slug_cap, char *name_out, int name_cap, int *enabled_out, int *fav_out, int *thinking_out, int *custom_out);
void cd_ps_ui_set(void *page, int wiz_open, int wiz_step, float detail_scroll, int focus_field);
// Expandable right-side Metaverse Viewer & GameBuilder pane (page/metaversepane.coax; #14040).
int cd_mv_open_tab(void *page, int kind, const char *path, const char *title, const char *game_id, const char *level_id, int mode, int auto_opened);
void cd_mv_show(void *page, int open, int expand);
void cd_mv_hide(void *page);
int cd_mv_shown(void *page);
int cd_mv_expanded(void *page);
int cd_mv_hidden(void *page);
int cd_mv_active_tab(void *page);
int cd_mv_tab_count(void *page);
int cd_mv_tab_kind(void *page, int idx);
int cd_mv_tab_mode(void *page, int idx);
int cd_mv_tab_path(void *page, int idx, char *out, int cap);
int cd_mv_drop_tab(void *page, int idx);
int cd_mv_rect(void *page, float out[4]);
void cd_mv_tab_status(void *page, int idx, int saved_rev, int rendered_rev, int rev_state, int dirty, int read_only, int agent_active, int change_count, const char *stats, const char *err);
int cd_mv_set_tree(void *page, const char *tsv);
int cd_mv_pending_cmd(void *page, char *cmd_out, int cmd_cap, char *arg_out, int arg_cap, int *tab_out, int *val_out);
void cd_gb_sync_ui(void *page, int tool, int snap_idx, int can_undo, int can_redo, int template_id, int playing, int sel_count, int sel_kind, const int64_t *sel_fields, int sel_fields_n, const char *sel_label, const char *share_code, int attach_clients);
void cd_gb_playtest_status(void *page, int running, int stuck_count, const char *summary);
void cd_gb_hydrate_progress(void *page, int active, int pct);
void cd_gb_sync_studio(void *page, const int64_t metrics16[16], const char *ag_tsv, const char *pub_tsv, const char *lob_tsv, const char *note);
void cd_mv_set_ext_texture(void *page, int slot, void *native_tex);
int cd_mv_focus_viewport(void *page);
// Expandable multi-tab right-side Browser pane (page/browserpane.coax; #14107-#14110).
int cd_br_shown(void *page);
int cd_br_expanded(void *page);
int cd_br_hidden(void *page);
int cd_br_picking(void *page);
void cd_br_set_picking(void *page, int on);
int cd_br_tab_count(void *page);
int cd_br_active_tab(void *page);
int cd_br_open_tab(void *page, const char *url, int caller, int profile);
void cd_br_show(void *page, int open, int expand);
int cd_br_rect(void *page, float out[4]);
int cd_br_tab_url(void *page, int idx, char *out, int cap);
void cd_br_sync_tab(void *page, int idx, const char *url, const char *title, int loading, int can_back, int can_fwd, float progress);
void cd_br_push_console(void *page, int level, const char *text, const char *source, int line);
void cd_br_push_network(void *page, const char *method, int status, const char *url, int ms);
void cd_br_push_agent(void *page, const char *verb, const char *summary, int ok);
int cd_br_human_takeover(void *page);
void cd_br_set_approval(void *page, int pending, const char *req_id, const char *label, const char *target);
void cd_br_set_download(void *page, int active, const char *raw_name, int bytes, int total, const char *status);
void cd_br_set_ext_texture(void *page, int slot, void *native_tex);
int cd_br_save_session(void *page, char *out, int cap);
int cd_br_load_session(void *page, const char *json);
// Universal Introspection sidebar sections & live output inspector (page/introspect.coax; #14066).
int cd_introspect_set_tui(void *page, const char *tmux_raw, const char *ps_raw, int allow_ext);
int cd_introspect_set_harnesses(void *page, const char *harness_tsv, const char *ps_raw, int allow_ext);
int cd_introspect_set_machines(void *page, const char *machines_tsv, const char *remote_sessions_tsv);
int cd_introspect_set_output(void *page, const char *session_id, const char *output, const char *status, int loading);
int cd_introspect_active_id(void *page, char *out, int cap);
int cd_introspect_active_kind(void *page);
int cd_introspect_active_is_machine(void *page);
int cd_introspect_shown(void *page);
void cd_introspect_close(void *page);
int cd_introspect_output(void *page, char *out, int cap);
int cd_introspect_counts(void *page, int out4[4]);
int cd_introspect_can_command(void *page);
int cd_introspect_cmd(void *page, char *out, int cap);
int cd_introspect_set_cmd(void *page, const char *text);
int cd_introspect_submit(void *page);
int cd_introspect_cmd_done(void *page, const char *session_id, const char *note, int failed);
#endif
