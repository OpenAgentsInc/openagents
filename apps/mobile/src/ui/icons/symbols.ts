// Bundled UI symbols (@pierre/icons 2.0.0-beta.6, Apache-2.0) + custom grid SVGs.
import type { ImageLoader } from "nitro-ui-renderer/hybrids";

import pierre_agent from "./symbols/agent.svg";
import pierre_alarm from "./symbols/alarm.svg";
import pierre_alarm_fill from "./symbols/alarm_fill.svg";
import pierre_archive from "./symbols/archive.svg";
import pierre_archive_fill from "./symbols/archive_fill.svg";
import pierre_arrow_down from "./symbols/arrow_down.svg";
import pierre_arrow_left from "./symbols/arrow_left.svg";
import pierre_arrow_right from "./symbols/arrow_right.svg";
import pierre_arrow_tray_down from "./symbols/arrow_tray_down.svg";
import pierre_arrow_tray_out from "./symbols/arrow_tray_out.svg";
import pierre_arrow_up from "./symbols/arrow_up.svg";
import pierre_arrow_up_down from "./symbols/arrow_up_down.svg";
import pierre_arrow_up_right from "./symbols/arrow_up_right.svg";
import pierre_arrow_uturn_left from "./symbols/arrow_uturn_left.svg";
import pierre_arrow_uturn_left_flip_x from "./symbols/arrow_uturn_left_flip_x.svg";
import pierre_arrows from "./symbols/arrows.svg";
import pierre_arrows_clockwise from "./symbols/arrows_clockwise.svg";
import pierre_arrows_contract from "./symbols/arrows_contract.svg";
import pierre_at from "./symbols/at.svg";
import pierre_atom from "./symbols/atom.svg";
import pierre_bar_chart from "./symbols/bar_chart.svg";
import pierre_bell from "./symbols/bell.svg";
import pierre_bell_slash from "./symbols/bell_slash.svg";
import pierre_bell_unread from "./symbols/bell_unread.svg";
import pierre_bolt from "./symbols/bolt.svg";
import pierre_book from "./symbols/book.svg";
import pierre_bookmark from "./symbols/bookmark.svg";
import pierre_box from "./symbols/box.svg";
import pierre_brain from "./symbols/brain.svg";
import pierre_branch from "./symbols/branch.svg";
import pierre_building from "./symbols/building.svg";
import pierre_bulb from "./symbols/bulb.svg";
import pierre_calendar from "./symbols/calendar.svg";
import pierre_camera from "./symbols/camera.svg";
import pierre_car from "./symbols/car.svg";
import pierre_check from "./symbols/check.svg";
import pierre_chevron from "./symbols/chevron.svg";
import pierre_chevron_flat from "./symbols/chevron_flat.svg";
import pierre_chevron_flat_flip_x from "./symbols/chevron_flat_flip_x.svg";
import pierre_chevron_flip_y from "./symbols/chevron_flip_y.svg";
import pierre_chevrons from "./symbols/chevrons.svg";
import pierre_circle from "./symbols/circle.svg";
import pierre_circle_bang from "./symbols/circle_bang.svg";
import pierre_circle_bang_fill from "./symbols/circle_bang_fill.svg";
import pierre_circle_check from "./symbols/circle_check.svg";
import pierre_circle_check_fill from "./symbols/circle_check_fill.svg";
import pierre_circle_clock from "./symbols/circle_clock.svg";
import pierre_circle_dash from "./symbols/circle_dash.svg";
import pierre_circle_ellipsis from "./symbols/circle_ellipsis.svg";
import pierre_circle_fill from "./symbols/circle_fill.svg";
import pierre_circle_info from "./symbols/circle_info.svg";
import pierre_circle_minus from "./symbols/circle_minus.svg";
import pierre_circle_question from "./symbols/circle_question.svg";
import pierre_circle_question_fill from "./symbols/circle_question_fill.svg";
import pierre_circle_slash from "./symbols/circle_slash.svg";
import pierre_circle_x from "./symbols/circle_x.svg";
import pierre_circle_x_fill from "./symbols/circle_x_fill.svg";
import pierre_cloud from "./symbols/cloud.svg";
import pierre_code from "./symbols/code.svg";
import pierre_color_mode_dark from "./symbols/color_mode_dark.svg";
import pierre_color_mode_light from "./symbols/color_mode_light.svg";
import pierre_comment from "./symbols/comment.svg";
import pierre_comment_fill from "./symbols/comment_fill.svg";
import pierre_comment_plus from "./symbols/comment_plus.svg";
import pierre_commit from "./symbols/commit.svg";
import pierre_copy from "./symbols/copy.svg";
import pierre_cpu from "./symbols/cpu.svg";
import pierre_cursor from "./symbols/cursor.svg";
import pierre_desktop from "./symbols/desktop.svg";
import pierre_diff_split from "./symbols/diff_split.svg";
import pierre_ellipsis from "./symbols/ellipsis.svg";
import pierre_emoji from "./symbols/emoji.svg";
import pierre_envelope from "./symbols/envelope.svg";
import pierre_eye from "./symbols/eye.svg";
import pierre_eye_slash from "./symbols/eye_slash.svg";
import pierre_file from "./symbols/file.svg";
import pierre_file_modified from "./symbols/file_modified.svg";
import pierre_file_rich_text from "./symbols/file_rich_text.svg";
import pierre_file_text from "./symbols/file_text.svg";
import pierre_file_tree from "./symbols/file_tree.svg";
import pierre_film from "./symbols/film.svg";
import pierre_filter from "./symbols/filter.svg";
import pierre_filter_fill from "./symbols/filter_fill.svg";
import pierre_flag from "./symbols/flag.svg";
import pierre_flask from "./symbols/flask.svg";
import pierre_folder from "./symbols/folder.svg";
import pierre_folder_badge_plus from "./symbols/folder_badge_plus.svg";
import pierre_folder_fill from "./symbols/folder_fill.svg";
import pierre_gear from "./symbols/gear.svg";
import pierre_globe from "./symbols/globe.svg";
import pierre_grid from "./symbols/grid.svg";
import pierre_hammer from "./symbols/hammer.svg";
import pierre_hand_raised from "./symbols/hand_raised.svg";
import pierre_hash from "./symbols/hash.svg";
import pierre_headphones from "./symbols/headphones.svg";
import pierre_heart from "./symbols/heart.svg";
import pierre_home from "./symbols/home.svg";
import pierre_image from "./symbols/image.svg";
import pierre_inbox from "./symbols/inbox.svg";
import pierre_issue from "./symbols/issue.svg";
import pierre_key from "./symbols/key.svg";
import pierre_keyboard from "./symbols/keyboard.svg";
import pierre_keyboard_dismiss from "./symbols/keyboard_dismiss.svg";
import pierre_laptop from "./symbols/laptop.svg";
import pierre_layers from "./symbols/layers.svg";
import pierre_link from "./symbols/link.svg";
import pierre_list_bullet from "./symbols/list_bullet.svg";
import pierre_list_number from "./symbols/list_number.svg";
import pierre_lock from "./symbols/lock.svg";
import pierre_lock_fill from "./symbols/lock_fill.svg";
import pierre_magnifying_glass from "./symbols/magnifying_glass.svg";
import pierre_magnifying_glass_minus from "./symbols/magnifying_glass_minus.svg";
import pierre_magnifying_glass_plus from "./symbols/magnifying_glass_plus.svg";
import pierre_magnifying_glass_reset from "./symbols/magnifying_glass_reset.svg";
import pierre_menu from "./symbols/menu.svg";
import pierre_merge from "./symbols/merge.svg";
import pierre_mic from "./symbols/mic.svg";
import pierre_mic_slash from "./symbols/mic_slash.svg";
import pierre_minus from "./symbols/minus.svg";
import pierre_paintbrush from "./symbols/paintbrush.svg";
import pierre_paperclip from "./symbols/paperclip.svg";
import pierre_paragraph from "./symbols/paragraph.svg";
import pierre_pause from "./symbols/pause.svg";
import pierre_pencil from "./symbols/pencil.svg";
import pierre_people from "./symbols/people.svg";
import pierre_person from "./symbols/person.svg";
import pierre_person_check_fill from "./symbols/person_check_fill.svg";
import pierre_person_fill from "./symbols/person_fill.svg";
import pierre_person_plus from "./symbols/person_plus.svg";
import pierre_person_x_fill from "./symbols/person_x_fill.svg";
import pierre_phone from "./symbols/phone.svg";
import pierre_pin from "./symbols/pin.svg";
import pierre_pin_slash from "./symbols/pin_slash.svg";
import pierre_play from "./symbols/play.svg";
import pierre_play_fill from "./symbols/play_fill.svg";
import pierre_plug from "./symbols/plug.svg";
import pierre_plus from "./symbols/plus.svg";
import pierre_power from "./symbols/power.svg";
import pierre_pull_request from "./symbols/pull_request.svg";
import pierre_pull_request_closed from "./symbols/pull_request_closed.svg";
import pierre_pull_request_draft from "./symbols/pull_request_draft.svg";
import pierre_qr_code from "./symbols/qr_code.svg";
import pierre_server from "./symbols/server.svg";
import pierre_share from "./symbols/share.svg";
import pierre_shield from "./symbols/shield.svg";
import pierre_shield_fill from "./symbols/shield_fill.svg";
import pierre_sidebar_left from "./symbols/sidebar_left.svg";
import pierre_sidebar_right from "./symbols/sidebar_right.svg";
import pierre_sliders from "./symbols/sliders.svg";
import pierre_sparkles from "./symbols/sparkles.svg";
import pierre_squircle from "./symbols/squircle.svg";
import pierre_squircle_arrow_down from "./symbols/squircle_arrow_down.svg";
import pierre_squircle_arrow_up from "./symbols/squircle_arrow_up.svg";
import pierre_squircle_check from "./symbols/squircle_check.svg";
import pierre_squircle_diffstat from "./symbols/squircle_diffstat.svg";
import pierre_squircle_terminal from "./symbols/squircle_terminal.svg";
import pierre_star from "./symbols/star.svg";
import pierre_star_fill from "./symbols/star_fill.svg";
import pierre_stethoscope from "./symbols/stethoscope.svg";
import pierre_stop_fill from "./symbols/stop_fill.svg";
import pierre_swap from "./symbols/swap.svg";
import pierre_tag from "./symbols/tag.svg";
import pierre_target from "./symbols/target.svg";
import pierre_text_decrease from "./symbols/text_decrease.svg";
import pierre_text_increase from "./symbols/text_increase.svg";
import pierre_trash from "./symbols/trash.svg";
import pierre_triangle_bang from "./symbols/triangle_bang.svg";
import pierre_triangle_bang_fill from "./symbols/triangle_bang_fill.svg";
import pierre_type from "./symbols/type.svg";
import pierre_type_word from "./symbols/type_word.svg";
import pierre_unlock from "./symbols/unlock.svg";
import pierre_waveform from "./symbols/waveform.svg";
import pierre_webhook from "./symbols/webhook.svg";
import pierre_wifi from "./symbols/wifi.svg";
import pierre_wifi_slash from "./symbols/wifi_slash.svg";
import pierre_wrench from "./symbols/wrench.svg";
import pierre_x from "./symbols/x.svg";

/** Units of margin around each icon's 24 grid, for badges Pierre draws past it. */
export const PIERRE_ICON_PAD = 3;

/** Android's Pierre icons for SF Symbol names, drawn in a (24 + 2 × pad) box. */
export const symbolIcons: Record<string, ImageLoader> = {
  "1.magnifyingglass": pierre_magnifying_glass_reset,
  alarm: pierre_alarm,
  "alarm.fill": pierre_alarm_fill,
  archivebox: pierre_archive,
  "archivebox.fill": pierre_archive_fill,
  "arrow.branch": pierre_branch,
  "arrow.clockwise": pierre_arrows_clockwise,
  "arrow.clockwise.circle": pierre_arrows_clockwise,
  "arrow.down": pierre_arrow_down,
  "arrow.down.circle": pierre_squircle_arrow_down,
  "arrow.down.right.and.arrow.up.left": pierre_arrows_contract,
  "arrow.left": pierre_arrow_left,
  "arrow.left.arrow.right": pierre_swap,
  "arrow.right": pierre_arrow_right,
  "arrow.right.circle": pierre_arrow_right,
  "arrow.triangle.2.circlepath": pierre_arrows_clockwise,
  "arrow.triangle.branch": pierre_branch,
  "arrow.triangle.merge": pierre_merge,
  "arrow.triangle.pull": pierre_pull_request,
  "arrow.turn.left.up": pierre_arrow_uturn_left,
  "arrow.up": pierre_arrow_up,
  "arrow.up.arrow.down": pierre_arrow_up_down,
  "arrow.up.circle": pierre_squircle_arrow_up,
  "arrow.up.left.and.arrow.down.right": pierre_arrows,
  "arrow.up.right": pierre_arrow_up_right,
  "arrow.up.right.circle": pierre_arrow_up_right,
  "arrow.up.right.square": pierre_arrow_up_right,
  "arrow.uturn.backward": pierre_arrow_uturn_left,
  "arrow.uturn.forward": pierre_arrow_uturn_left_flip_x,
  at: pierre_at,
  atom: pierre_atom,
  bell: pierre_bell,
  "bell.badge": pierre_bell_unread,
  "bell.slash": pierre_bell_slash,
  bolt: pierre_bolt,
  "bolt.circle": pierre_bolt,
  "bolt.horizontal.circle": pierre_bolt,
  book: pierre_book,
  bookmark: pierre_bookmark,
  bot: pierre_agent,
  brain: pierre_brain,
  "browser.app": pierre_desktop,
  "bubble.left": pierre_comment,
  "bubble.left.and.bubble.right": pierre_comment,
  "bubble.left.and.text.bubble.right": pierre_comment,
  "building.2": pierre_building,
  "cable.connector": pierre_plug,
  calendar: pierre_calendar,
  "calendar.badge.clock": pierre_calendar,
  camera: pierre_camera,
  car: pierre_car,
  "chart.bar": pierre_bar_chart,
  "chart.bar.xaxis": pierre_bar_chart,
  checkmark: pierre_check,
  "checkmark.circle": pierre_circle_check,
  "checkmark.circle.fill": pierre_circle_check_fill,
  "checkmark.shield": pierre_shield,
  "checkmark.square": pierre_squircle_check,
  "chevron.down": pierre_chevron,
  "chevron.left": pierre_chevron_flat_flip_x,
  "chevron.left.forwardslash.chevron.right": pierre_code,
  "chevron.right": pierre_chevron_flat,
  "chevron.up": pierre_chevron_flip_y,
  "chevron.up.chevron.down": pierre_chevrons,
  circle: pierre_circle,
  "circle.dashed": pierre_circle_dash,
  "circle.dashed.inset.filled": pierre_circle_dash,
  "circle.fill": pierre_circle_fill,
  "circle.inset.filled": pierre_issue,
  clock: pierre_circle_clock,
  cloud: pierre_cloud,
  command: pierre_keyboard,
  cpu: pierre_cpu,
  cube: pierre_box,
  "cursorarrow.click": pierre_cursor,
  desktopcomputer: pierre_laptop,
  doc: pierre_file,
  "doc.on.clipboard": pierre_copy,
  "doc.on.doc": pierre_copy,
  "doc.plaintext": pierre_file_text,
  "doc.richtext": pierre_file_rich_text,
  "doc.text": pierre_file_text,
  ellipsis: pierre_ellipsis,
  "ellipsis.bubble": pierre_circle_ellipsis,
  "ellipsis.circle": pierre_ellipsis,
  envelope: pierre_envelope,
  "envelope.badge": pierre_envelope,
  exclamationmark: pierre_circle_bang,
  "exclamationmark.circle": pierre_circle_bang,
  "exclamationmark.circle.fill": pierre_circle_bang_fill,
  "exclamationmark.shield": pierre_shield,
  "exclamationmark.shield.fill": pierre_shield_fill,
  "exclamationmark.triangle": pierre_triangle_bang,
  "exclamationmark.triangle.fill": pierre_triangle_bang_fill,
  eye: pierre_eye,
  "eye.slash": pierre_eye_slash,
  "face.smiling": pierre_emoji,
  "file.diff": pierre_file_modified,
  film: pierre_film,
  flag: pierre_flag,
  flask: pierre_flask,
  flowchart: pierre_file_tree,
  folder: pierre_folder,
  "folder.badge.plus": pierre_folder_badge_plus,
  "folder.fill": pierre_folder_fill,
  gearshape: pierre_gear,
  "git.commit": pierre_commit,
  "git.issue": pierre_issue,
  "git.pull-request.closed": pierre_pull_request_closed,
  "git.pull-request.draft": pierre_pull_request_draft,
  globe: pierre_globe,
  hammer: pierre_hammer,
  "hand.raised": pierre_hand_raised,
  headphones: pierre_headphones,
  heart: pierre_heart,
  house: pierre_home,
  image: pierre_image,
  "info.circle": pierre_circle_info,
  internaldrive: pierre_server,
  iphone: pierre_phone,
  key: pierre_key,
  keyboard: pierre_keyboard,
  "keyboard.chevron.compact.down": pierre_keyboard_dismiss,
  laptopcomputer: pierre_laptop,
  lightbulb: pierre_bulb,
  "line.3.horizontal": pierre_menu,
  "line.3.horizontal.decrease": pierre_filter,
  "line.3.horizontal.decrease.circle": pierre_filter,
  "line.3.horizontal.decrease.circle.fill": pierre_filter_fill,
  link: pierre_link,
  "list.bullet": pierre_list_bullet,
  "list.bullet.indent": pierre_list_bullet,
  "list.number": pierre_list_number,
  lock: pierre_lock,
  "lock.fill": pierre_lock_fill,
  "lock.open": pierre_unlock,
  macmini: pierre_server,
  macstudio: pierre_desktop,
  magnifyingglass: pierre_magnifying_glass,
  mic: pierre_mic,
  "mic.slash": pierre_mic_slash,
  minus: pierre_minus,
  "minus.circle": pierre_circle_minus,
  "minus.magnifyingglass": pierre_magnifying_glass_minus,
  moon: pierre_color_mode_dark,
  number: pierre_hash,
  paintbrush: pierre_paintbrush,
  paperclip: pierre_paperclip,
  pause: pierre_pause,
  pencil: pierre_pencil,
  person: pierre_person,
  "person.2": pierre_people,
  "person.badge.clock": pierre_person,
  "person.badge.plus": pierre_person_plus,
  "person.crop.circle": pierre_person,
  "person.crop.circle.badge.exclamationmark.fill": pierre_person_fill,
  "person.crop.circle.fill": pierre_person_fill,
  "person.fill": pierre_person_fill,
  "person.fill.checkmark": pierre_person_check_fill,
  "person.fill.xmark": pierre_person_x_fill,
  photo: pierre_image,
  pin: pierre_pin,
  "pin.slash": pierre_pin_slash,
  "pip.enter": pierre_arrows_contract,
  "pip.exit": pierre_arrows,
  play: pierre_play,
  "play.fill": pierre_play_fill,
  plus: pierre_plus,
  "plus.bubble": pierre_comment_plus,
  "plus.magnifyingglass": pierre_magnifying_glass_plus,
  plusminus: pierre_squircle_diffstat,
  "point.3.connected.trianglepath.dotted": pierre_webhook,
  "point.topleft.down.curvedto.point.bottomright.up": pierre_merge,
  power: pierre_power,
  "pull-request": pierre_pull_request,
  "qrcode.viewfinder": pierre_qr_code,
  "questionmark.bubble": pierre_circle_question,
  "questionmark.circle": pierre_circle_question,
  "questionmark.circle.fill": pierre_circle_question_fill,
  "rectangle.portrait.and.arrow.right": pierre_arrow_tray_out,
  robot: pierre_agent,
  safari: pierre_globe,
  server: pierre_server,
  "server.rack": pierre_server,
  shield: pierre_shield,
  "sidebar.left": pierre_sidebar_left,
  "sidebar.right": pierre_sidebar_right,
  skill: pierre_bulb,
  "slash.circle": pierre_circle_slash,
  "slider.horizontal.3": pierre_sliders,
  "smallcircle.filled.circle": pierre_issue,
  sparkles: pierre_sparkles,
  square: pierre_squircle,
  "square.3.layers.3d": pierre_layers,
  "square.and.arrow.up": pierre_share,
  "square.and.pencil": pierre_pencil,
  "square.grid.2x2": pierre_grid,
  "square.on.square": pierre_copy,
  "square.split.2x1": pierre_diff_split,
  "square.stack.3d.up": pierre_layers,
  star: pierre_star,
  "star.fill": pierre_star_fill,
  stethoscope: pierre_stethoscope,
  "stop.fill": pierre_stop_fill,
  "sun.max": pierre_color_mode_light,
  tag: pierre_tag,
  target: pierre_target,
  terminal: pierre_squircle_terminal,
  "text.alignleft": pierre_paragraph,
  "text.badge.plus": pierre_comment_plus,
  "text.bubble": pierre_comment,
  "text.bubble.fill": pierre_comment_fill,
  "text.word.spacing": pierre_type_word,
  textformat: pierre_type,
  "textformat.size": pierre_type,
  "textformat.size.larger": pierre_text_increase,
  "textformat.size.smaller": pierre_text_decrease,
  ticket: pierre_tag,
  timer: pierre_circle_clock,
  trash: pierre_trash,
  tray: pierre_inbox,
  "tray.and.arrow.down": pierre_arrow_tray_down,
  "tray.and.arrow.up": pierre_share,
  "user.exclamation": pierre_hand_raised,
  waveform: pierre_waveform,
  wifi: pierre_wifi,
  "wifi.slash": pierre_wifi_slash,
  wrench: pierre_wrench,
  "wrench.and.screwdriver": pierre_wrench,
  xmark: pierre_x,
  "xmark.circle": pierre_circle_x,
  "xmark.circle.fill": pierre_circle_x_fill,
};

export type SymbolIconName = keyof typeof symbolIcons;
export const ALL_SYMBOL_NAMES: ReadonlyArray<string> = Object.keys(symbolIcons);
