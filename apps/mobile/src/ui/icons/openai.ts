// Ported from @openai/apps-sdk-ui@0.2.2 (MIT License, https://github.com/openai/apps-sdk-ui).
// Contains all 755 official OpenAI Apps SDK UI icons.
import type { ImageLoader } from "nitro-ui-renderer/hybrids";

import oa_add_member from "./openai/add-member.svg";
import oa_add_sources from "./openai/add-sources.svg";
import oa_agent from "./openai/agent.svg";
import oa_agent_mode from "./openai/agent-mode.svg";
import oa_all_gizmos from "./openai/all-gizmos.svg";
import oa_all_products_explore from "./openai/all-products-explore.svg";
import oa_analytics from "./openai/analytics.svg";
import oa_analyze_data from "./openai/analyze-data.svg";
import oa_api_key from "./openai/api-key.svg";
import oa_api_key_admin from "./openai/api-key-admin.svg";
import oa_api_key_service_account from "./openai/api-key-service-account.svg";
import oa_api_keys from "./openai/api-keys.svg";
import oa_archive from "./openai/archive.svg";
import oa_array from "./openai/array.svg";
import oa_arrow_bottom_left_sm from "./openai/arrow-bottom-left-sm.svg";
import oa_arrow_bottom_right_sm from "./openai/arrow-bottom-right-sm.svg";
import oa_arrow_curved from "./openai/arrow-curved.svg";
import oa_arrow_curved_left from "./openai/arrow-curved-left.svg";
import oa_arrow_curved_right from "./openai/arrow-curved-right.svg";
import oa_arrow_curved_right_xs from "./openai/arrow-curved-right-xs.svg";
import oa_arrow_curved_right_xs24px from "./openai/arrow-curved-right-xs24px.svg";
import oa_arrow_down from "./openai/arrow-down.svg";
import oa_arrow_down_lg from "./openai/arrow-down-lg.svg";
import oa_arrow_down_sm from "./openai/arrow-down-sm.svg";
import oa_arrow_left from "./openai/arrow-left.svg";
import oa_arrow_left_lg from "./openai/arrow-left-lg.svg";
import oa_arrow_left_sm from "./openai/arrow-left-sm.svg";
import oa_arrow_right from "./openai/arrow-right.svg";
import oa_arrow_right_lg from "./openai/arrow-right-lg.svg";
import oa_arrow_right_sm from "./openai/arrow-right-sm.svg";
import oa_arrow_rotate_ccw from "./openai/arrow-rotate-ccw.svg";
import oa_arrow_rotate_cw from "./openai/arrow-rotate-cw.svg";
import oa_arrow_top_left_sm from "./openai/arrow-top-left-sm.svg";
import oa_arrow_top_right_sm from "./openai/arrow-top-right-sm.svg";
import oa_arrow_up from "./openai/arrow-up.svg";
import oa_arrow_up_lg from "./openai/arrow-up-lg.svg";
import oa_arrow_up_right from "./openai/arrow-up-right.svg";
import oa_arrow_up_sm from "./openai/arrow-up-sm.svg";
import oa_aspect_ratio11 from "./openai/aspect-ratio11.svg";
import oa_aspect_ratio169 from "./openai/aspect-ratio169.svg";
import oa_aspect_ratio34 from "./openai/aspect-ratio34.svg";
import oa_aspect_ratio43 from "./openai/aspect-ratio43.svg";
import oa_aspect_ratio916 from "./openai/aspect-ratio916.svg";
import oa_assistant from "./openai/assistant.svg";
import oa_astronout from "./openai/astronout.svg";
import oa_at_sign from "./openai/at-sign.svg";
import oa_atom from "./openai/atom.svg";
import oa_auto_pair_apps from "./openai/auto-pair-apps.svg";
import oa_auto_suggested_edits from "./openai/auto-suggested-edits.svg";
import oa_autocomplete from "./openai/autocomplete.svg";
import oa_avatar_filled_profile from "./openai/avatar-filled-profile.svg";
import oa_avatar_profile from "./openai/avatar-profile.svg";
import oa_back10s from "./openai/back10s.svg";
import oa_back15s from "./openai/back15s.svg";
import oa_back_large from "./openai/back-large.svg";
import oa_back_small from "./openai/back-small.svg";
import oa_back_to_app from "./openai/back-to-app.svg";
import oa_background_conversation from "./openai/background-conversation.svg";
import oa_balancing_scale from "./openai/balancing-scale.svg";
import oa_bar_chart from "./openai/bar-chart.svg";
import oa_bar_chart_filled from "./openai/bar-chart-filled.svg";
import oa_batch from "./openai/batch.svg";
import oa_batches from "./openai/batches.svg";
import oa_bell from "./openai/bell.svg";
import oa_bell_filled from "./openai/bell-filled.svg";
import oa_beta from "./openai/beta.svg";
import oa_bills from "./openai/bills.svg";
import oa_blend from "./openai/blend.svg";
import oa_blending_curve_sharp from "./openai/blending-curve-sharp.svg";
import oa_blending_curve_smooth from "./openai/blending-curve-smooth.svg";
import oa_blending_curve_subtle from "./openai/blending-curve-subtle.svg";
import oa_bolt from "./openai/bolt.svg";
import oa_book from "./openai/book.svg";
import oa_book_bookmark from "./openai/book-bookmark.svg";
import oa_book_clock from "./openai/book-clock.svg";
import oa_book_closed from "./openai/book-closed.svg";
import oa_book_open from "./openai/book-open.svg";
import oa_book_wrench from "./openai/book-wrench.svg";
import oa_boolean from "./openai/boolean.svg";
import oa_brain from "./openai/brain.svg";
import oa_branch from "./openai/branch.svg";
import oa_branch_alt from "./openai/branch-alt.svg";
import oa_bug from "./openai/bug.svg";
import oa_builder_profile_card from "./openai/builder-profile-card.svg";
import oa_building_workspace from "./openai/building-workspace.svg";
import oa_business from "./openai/business.svg";
import oa_business_filled from "./openai/business-filled.svg";
import oa_cabinet from "./openai/cabinet.svg";
import oa_calendar from "./openai/calendar.svg";
import oa_calendar_alt from "./openai/calendar-alt.svg";
import oa_calendar_today from "./openai/calendar-today.svg";
import oa_camera from "./openai/camera.svg";
import oa_camera_filled_photo from "./openai/camera-filled-photo.svg";
import oa_camera_photo from "./openai/camera-photo.svg";
import oa_caption_cc_off from "./openai/caption-cc-off.svg";
import oa_caption_cc_on from "./openai/caption-cc-on.svg";
import oa_caption_off from "./openai/caption-off.svg";
import oa_caption_on from "./openai/caption-on.svg";
import oa_card from "./openai/card.svg";
import oa_caret_down from "./openai/caret-down.svg";
import oa_caret_left from "./openai/caret-left.svg";
import oa_caret_right from "./openai/caret-right.svg";
import oa_caret_up from "./openai/caret-up.svg";
import oa_category from "./openai/category.svg";
import oa_certificate from "./openai/certificate.svg";
import oa_chart from "./openai/chart.svg";
import oa_chart_x_axis from "./openai/chart-x-axis.svg";
import oa_chart_y_axis from "./openai/chart-y-axis.svg";
import oa_chat from "./openai/chat.svg";
import oa_chat_compose from "./openai/chat-compose.svg";
import oa_chat_dashed_checked_temp from "./openai/chat-dashed-checked-temp.svg";
import oa_chat_dashed_temp from "./openai/chat-dashed-temp.svg";
import oa_chat_temporary from "./openai/chat-temporary.svg";
import oa_chat_triple_dots from "./openai/chat-triple-dots.svg";
import oa_chats from "./openai/chats.svg";
import oa_check from "./openai/check.svg";
import oa_check_circle from "./openai/check-circle.svg";
import oa_check_circle_dashed from "./openai/check-circle-dashed.svg";
import oa_check_circle_filled from "./openai/check-circle-filled.svg";
import oa_check_lg from "./openai/check-lg.svg";
import oa_check_md from "./openai/check-md.svg";
import oa_chevron_down from "./openai/chevron-down.svg";
import oa_chevron_down_lg from "./openai/chevron-down-lg.svg";
import oa_chevron_down_md from "./openai/chevron-down-md.svg";
import oa_chevron_down_up from "./openai/chevron-down-up.svg";
import oa_chevron_down_vector from "./openai/chevron-down-vector.svg";
import oa_chevron_left from "./openai/chevron-left.svg";
import oa_chevron_left_lg from "./openai/chevron-left-lg.svg";
import oa_chevron_left_md from "./openai/chevron-left-md.svg";
import oa_chevron_right from "./openai/chevron-right.svg";
import oa_chevron_right_alt from "./openai/chevron-right-alt.svg";
import oa_chevron_right_lg from "./openai/chevron-right-lg.svg";
import oa_chevron_right_md from "./openai/chevron-right-md.svg";
import oa_chevron_small_down from "./openai/chevron-small-down.svg";
import oa_chevron_small_left from "./openai/chevron-small-left.svg";
import oa_chevron_small_right from "./openai/chevron-small-right.svg";
import oa_chevron_small_up from "./openai/chevron-small-up.svg";
import oa_chevron_up from "./openai/chevron-up.svg";
import oa_chevron_up_down from "./openai/chevron-up-down.svg";
import oa_chevron_up_lg from "./openai/chevron-up-lg.svg";
import oa_chevron_up_md from "./openai/chevron-up-md.svg";
import oa_circle from "./openai/circle.svg";
import oa_circle_dashed from "./openai/circle-dashed.svg";
import oa_circle_question from "./openai/circle-question.svg";
import oa_clapping_board_closed from "./openai/clapping-board-closed.svg";
import oa_clapping_board_open from "./openai/clapping-board-open.svg";
import oa_cleanup from "./openai/cleanup.svg";
import oa_clear from "./openai/clear.svg";
import oa_click from "./openai/click.svg";
import oa_clip from "./openai/clip.svg";
import oa_clipboard from "./openai/clipboard.svg";
import oa_clipboard_copy from "./openai/clipboard-copy.svg";
import oa_clock from "./openai/clock.svg";
import oa_clock10s from "./openai/clock10s.svg";
import oa_clock15s from "./openai/clock15s.svg";
import oa_clock20s from "./openai/clock20s.svg";
import oa_clock5s from "./openai/clock5s.svg";
import oa_clock_off from "./openai/clock-off.svg";
import oa_close_bold from "./openai/close-bold.svg";
import oa_code from "./openai/code.svg";
import oa_code_square_slash from "./openai/code-square-slash.svg";
import oa_collapse from "./openai/collapse.svg";
import oa_collapse_large from "./openai/collapse-large.svg";
import oa_collapse_left from "./openai/collapse-left.svg";
import oa_collapse_lg from "./openai/collapse-lg.svg";
import oa_collapse_right from "./openai/collapse-right.svg";
import oa_collapse_sm from "./openai/collapse-sm.svg";
import oa_collapse_small from "./openai/collapse-small.svg";
import oa_color_theme from "./openai/color-theme.svg";
import oa_comment from "./openai/comment.svg";
import oa_commit from "./openai/commit.svg";
import oa_compare from "./openai/compare.svg";
import oa_compare_arrows from "./openai/compare-arrows.svg";
import oa_compass from "./openai/compass.svg";
import oa_complete from "./openai/complete.svg";
import oa_compose_canvas_edit_star from "./openai/compose-canvas-edit-star.svg";
import oa_compose_dashed_temporary from "./openai/compose-dashed-temporary.svg";
import oa_compose_edit_square from "./openai/compose-edit-square.svg";
import oa_confetti from "./openai/confetti.svg";
import oa_confetti_party from "./openai/confetti-party.svg";
import oa_connect from "./openai/connect.svg";
import oa_connect_apps from "./openai/connect-apps.svg";
import oa_connected_dynamic_gpt from "./openai/connected-dynamic-gpt.svg";
import oa_connectors_connected_apps from "./openai/connectors-connected-apps.svg";
import oa_copy from "./openai/copy.svg";
import oa_credit_card from "./openai/credit-card.svg";
import oa_credits from "./openai/credits.svg";
import oa_cube from "./openai/cube.svg";
import oa_cursor from "./openai/cursor.svg";
import oa_customize from "./openai/customize.svg";
import oa_dark_mode from "./openai/dark-mode.svg";
import oa_data_controls from "./openai/data-controls.svg";
import oa_deep_search_telescope from "./openai/deep-search-telescope.svg";
import oa_delete from "./openai/delete.svg";
import oa_delete_account from "./openai/delete-account.svg";
import oa_desktop from "./openai/desktop.svg";
import oa_dining_events from "./openai/dining-events.svg";
import oa_disabled_cursor from "./openai/disabled-cursor.svg";
import oa_dock from "./openai/dock.svg";
import oa_document from "./openai/document.svg";
import oa_documentation from "./openai/documentation.svg";
import oa_dollar_circle from "./openai/dollar-circle.svg";
import oa_dot from "./openai/dot.svg";
import oa_dots_horizontal from "./openai/dots-horizontal.svg";
import oa_dots_horizontal_circle from "./openai/dots-horizontal-circle.svg";
import oa_dots_horizontal_more_menu from "./openai/dots-horizontal-more-menu.svg";
import oa_dots_vertical from "./openai/dots-vertical.svg";
import oa_dots_vertical_circle from "./openai/dots-vertical-circle.svg";
import oa_dots_vertical_more_menu from "./openai/dots-vertical-more-menu.svg";
import oa_double_chevron_left from "./openai/double-chevron-left.svg";
import oa_double_chevron_right from "./openai/double-chevron-right.svg";
import oa_download from "./openai/download.svg";
import oa_download_circle from "./openai/download-circle.svg";
import oa_download_gif_watermark from "./openai/download-gif-watermark.svg";
import oa_download_simple from "./openai/download-simple.svg";
import oa_download_video from "./openai/download-video.svg";
import oa_download_video_watermark from "./openai/download-video-watermark.svg";
import oa_dropdown from "./openai/dropdown.svg";
import oa_dropdown_vector from "./openai/dropdown-vector.svg";
import oa_dumbbell from "./openai/dumbbell.svg";
import oa_earth_travel_world from "./openai/earth-travel-world.svg";
import oa_edit from "./openai/edit.svg";
import oa_edit_alt from "./openai/edit-alt.svg";
import oa_edit_dalle_image from "./openai/edit-dalle-image.svg";
import oa_edit_pencil from "./openai/edit-pencil.svg";
import oa_edit_star from "./openai/edit-star.svg";
import oa_edit_xs from "./openai/edit-xs.svg";
import oa_education from "./openai/education.svg";
import oa_email from "./openai/email.svg";
import oa_emoji_add from "./openai/emoji-add.svg";
import oa_emoji_lists from "./openai/emoji-lists.svg";
import oa_emoji_remove from "./openai/emoji-remove.svg";
import oa_emoji_sections from "./openai/emoji-sections.svg";
import oa_emoji_words from "./openai/emoji-words.svg";
import oa_empty_circle from "./openai/empty-circle.svg";
import oa_empty_circle_filled from "./openai/empty-circle-filled.svg";
import oa_enter_login from "./openai/enter-login.svg";
import oa_enum from "./openai/enum.svg";
import oa_equal from "./openai/equal.svg";
import oa_error from "./openai/error.svg";
import oa_exclamation_mark_circle from "./openai/exclamation-mark-circle.svg";
import oa_exit_logout from "./openai/exit-logout.svg";
import oa_expand from "./openai/expand.svg";
import oa_expand_large from "./openai/expand-large.svg";
import oa_expand_lg from "./openai/expand-lg.svg";
import oa_expand_md from "./openai/expand-md.svg";
import oa_expand_sm from "./openai/expand-sm.svg";
import oa_expand_small from "./openai/expand-small.svg";
import oa_explore from "./openai/explore.svg";
import oa_explore_sora from "./openai/explore-sora.svg";
import oa_external_link from "./openai/external-link.svg";
import oa_eye from "./openai/eye.svg";
import oa_eye_closed from "./openai/eye-closed.svg";
import oa_eye_off from "./openai/eye-off.svg";
import oa_featured_wreath from "./openai/featured-wreath.svg";
import oa_file from "./openai/file.svg";
import oa_file3d from "./openai/file3d.svg";
import oa_file_audio from "./openai/file-audio.svg";
import oa_file_blank from "./openai/file-blank.svg";
import oa_file_code from "./openai/file-code.svg";
import oa_file_document from "./openai/file-document.svg";
import oa_file_image from "./openai/file-image.svg";
import oa_file_presentation from "./openai/file-presentation.svg";
import oa_file_spreadsheet from "./openai/file-spreadsheet.svg";
import oa_file_spreedsheet from "./openai/file-spreedsheet.svg";
import oa_file_upload from "./openai/file-upload.svg";
import oa_file_video from "./openai/file-video.svg";
import oa_file_zip from "./openai/file-zip.svg";
import oa_filter from "./openai/filter.svg";
import oa_fine_tuning from "./openai/fine-tuning.svg";
import oa_fist_bump from "./openai/fist-bump.svg";
import oa_flag from "./openai/flag.svg";
import oa_flash from "./openai/flash.svg";
import oa_flask from "./openai/flask.svg";
import oa_flask_filled from "./openai/flask-filled.svg";
import oa_folder from "./openai/folder.svg";
import oa_folder_documents_finder from "./openai/folder-documents-finder.svg";
import oa_folder_open from "./openai/folder-open.svg";
import oa_folder_plus from "./openai/folder-plus.svg";
import oa_folder_plus_add from "./openai/folder-plus-add.svg";
import oa_folder_shared from "./openai/folder-shared.svg";
import oa_folder_shared_open from "./openai/folder-shared-open.svg";
import oa_folder_stuffed from "./openai/folder-stuffed.svg";
import oa_folder_unshare from "./openai/folder-unshare.svg";
import oa_folders from "./openai/folders.svg";
import oa_followup from "./openai/followup.svg";
import oa_forum from "./openai/forum.svg";
import oa_forward from "./openai/forward.svg";
import oa_forward10s from "./openai/forward10s.svg";
import oa_forward15s from "./openai/forward15s.svg";
import oa_frozen from "./openai/frozen.svg";
import oa_function from "./openai/function.svg";
import oa_functions from "./openai/functions.svg";
import oa_generate_suggested_edits from "./openai/generate-suggested-edits.svg";
import oa_glasses from "./openai/glasses.svg";
import oa_globe from "./openai/globe.svg";
import oa_globe_alt_real_time_search from "./openai/globe-alt-real-time-search.svg";
import oa_globe_filled from "./openai/globe-filled.svg";
import oa_globe_off_real_time_search from "./openai/globe-off-real-time-search.svg";
import oa_globe_real_time_search from "./openai/globe-real-time-search.svg";
import oa_globe_spin from "./openai/globe-spin.svg";
import oa_go from "./openai/go.svg";
import oa_go_filled from "./openai/go-filled.svg";
import oa_graduate from "./openai/graduate.svg";
import oa_graduation_cap from "./openai/graduation-cap.svg";
import oa_grid from "./openai/grid.svg";
import oa_grid_alt from "./openai/grid-alt.svg";
import oa_group from "./openai/group.svg";
import oa_group_filled from "./openai/group-filled.svg";
import oa_groups from "./openai/groups.svg";
import oa_hamburger from "./openai/hamburger.svg";
import oa_hand_back from "./openai/hand-back.svg";
import oa_hand_front from "./openai/hand-front.svg";
import oa_hand_peace from "./openai/hand-peace.svg";
import oa_hand_raised from "./openai/hand-raised.svg";
import oa_hand_raised_hey from "./openai/hand-raised-hey.svg";
import oa_hand_waving_bye from "./openai/hand-waving-bye.svg";
import oa_haptic_feedback from "./openai/haptic-feedback.svg";
import oa_headphones from "./openai/headphones.svg";
import oa_health from "./openai/health.svg";
import oa_heart from "./openai/heart.svg";
import oa_heart_filled from "./openai/heart-filled.svg";
import oa_heart_filled_xs from "./openai/heart-filled-xs.svg";
import oa_heart_xs from "./openai/heart-xs.svg";
import oa_help from "./openai/help.svg";
import oa_history from "./openai/history.svg";
import oa_history_off from "./openai/history-off.svg";
import oa_history_on from "./openai/history-on.svg";
import oa_home from "./openai/home.svg";
import oa_home_alt from "./openai/home-alt.svg";
import oa_identity from "./openai/identity.svg";
import oa_identity_me_secure from "./openai/identity-me-secure.svg";
import oa_image_caption from "./openai/image-caption.svg";
import oa_image_square from "./openai/image-square.svg";
import oa_image_square_picture_library from "./openai/image-square-picture-library.svg";
import oa_image_to_text from "./openai/image-to-text.svg";
import oa_image_wide from "./openai/image-wide.svg";
import oa_image_wide_filled from "./openai/image-wide-filled.svg";
import oa_image_wide_picture_library from "./openai/image-wide-picture-library.svg";
import oa_images from "./openai/images.svg";
import oa_info from "./openai/info.svg";
import oa_info_circle from "./openai/info-circle.svg";
import oa_inkedin from "./openai/inkedin.svg";
import oa_inpaint from "./openai/inpaint.svg";
import oa_inpaint_respond from "./openai/inpaint-respond.svg";
import oa_inspiration from "./openai/inspiration.svg";
import oa_inspiration_filled from "./openai/inspiration-filled.svg";
import oa_instagram from "./openai/instagram.svg";
import oa_interactiv from "./openai/interactiv.svg";
import oa_internal_knowledge from "./openai/internal-knowledge.svg";
import oa_internal_knowledge_optimized_for_circle from "./openai/internal-knowledge-optimized-for-circle.svg";
import oa_invoice from "./openai/invoice.svg";
import oa_io from "./openai/io.svg";
import oa_jira from "./openai/jira.svg";
import oa_jump_to_caption from "./openai/jump-to-caption.svg";
import oa_kettlebell from "./openai/kettlebell.svg";
import oa_key from "./openai/key.svg";
import oa_keyboard from "./openai/keyboard.svg";
import oa_keyboard_shortcut from "./openai/keyboard-shortcut.svg";
import oa_lab from "./openai/lab.svg";
import oa_language from "./openai/language.svg";
import oa_latency from "./openai/latency.svg";
import oa_lifesaver from "./openai/lifesaver.svg";
import oa_light_mode from "./openai/light-mode.svg";
import oa_lightbulb from "./openai/lightbulb.svg";
import oa_lightbulb20 from "./openai/lightbulb20.svg";
import oa_lightbulb22 from "./openai/lightbulb22.svg";
import oa_lightbulb22_filled from "./openai/lightbulb22-filled.svg";
import oa_lightbulb_glow from "./openai/lightbulb-glow.svg";
import oa_linear from "./openai/linear.svg";
import oa_link from "./openai/link.svg";
import oa_link_disabled_bold from "./openai/link-disabled-bold.svg";
import oa_link_external_website from "./openai/link-external-website.svg";
import oa_local_services from "./openai/local-services.svg";
import oa_lock from "./openai/lock.svg";
import oa_lock_key_hole from "./openai/lock-key-hole.svg";
import oa_logout from "./openai/logout.svg";
import oa_loop from "./openai/loop.svg";
import oa_loop_long from "./openai/loop-long.svg";
import oa_loop_normal from "./openai/loop-normal.svg";
import oa_loop_short from "./openai/loop-short.svg";
import oa_loop_xs from "./openai/loop-xs.svg";
import oa_lotus from "./openai/lotus.svg";
import oa_love from "./openai/love.svg";
import oa_magnifying_glass_search from "./openai/magnifying-glass-search.svg";
import oa_magnifying_glass_sm_search from "./openai/magnifying-glass-sm-search.svg";
import oa_mail from "./openai/mail.svg";
import oa_manage_history from "./openai/manage-history.svg";
import oa_map_pin from "./openai/map-pin.svg";
import oa_maps from "./openai/maps.svg";
import oa_maps_address from "./openai/maps-address.svg";
import oa_maps_directions from "./openai/maps-directions.svg";
import oa_marker_code from "./openai/marker-code.svg";
import oa_marker_data from "./openai/marker-data.svg";
import oa_marker_multiple from "./openai/marker-multiple.svg";
import oa_marker_quote from "./openai/marker-quote.svg";
import oa_mcp from "./openai/mcp.svg";
import oa_members from "./openai/members.svg";
import oa_members_filled from "./openai/members-filled.svg";
import oa_memory_filled_sm from "./openai/memory-filled-sm.svg";
import oa_memory_off_remember from "./openai/memory-off-remember.svg";
import oa_memory_on_remember from "./openai/memory-on-remember.svg";
import oa_memory_write_sm from "./openai/memory-write-sm.svg";
import oa_menu from "./openai/menu.svg";
import oa_menu_inverted from "./openai/menu-inverted.svg";
import oa_menu_sidebar from "./openai/menu-sidebar.svg";
import oa_menubar from "./openai/menubar.svg";
import oa_messaging from "./openai/messaging.svg";
import oa_mic from "./openai/mic.svg";
import oa_mic_filled from "./openai/mic-filled.svg";
import oa_mic_filled_off from "./openai/mic-filled-off.svg";
import oa_mic_lg_dictate from "./openai/mic-lg-dictate.svg";
import oa_mic_off from "./openai/mic-off.svg";
import oa_minimize_down from "./openai/minimize-down.svg";
import oa_minimize_left from "./openai/minimize-left.svg";
import oa_minimize_right from "./openai/minimize-right.svg";
import oa_minimize_top from "./openai/minimize-top.svg";
import oa_minus from "./openai/minus.svg";
import oa_minus_circle from "./openai/minus-circle.svg";
import oa_minus_circle_filled from "./openai/minus-circle-filled.svg";
import oa_mobile from "./openai/mobile.svg";
import oa_moon from "./openai/moon.svg";
import oa_moon_sun_system from "./openai/moon-sun-system.svg";
import oa_more_circle_menu_dots from "./openai/more-circle-menu-dots.svg";
import oa_music from "./openai/music.svg";
import oa_my_gpt_profile_me from "./openai/my-gpt-profile-me.svg";
import oa_name from "./openai/name.svg";
import oa_news_paper from "./openai/news-paper.svg";
import oa_no_training from "./openai/no-training.svg";
import oa_nodes from "./openai/nodes.svg";
import oa_notebook from "./openai/notebook.svg";
import oa_notebook_check from "./openai/notebook-check.svg";
import oa_notebook_narrow from "./openai/notebook-narrow.svg";
import oa_notebook_pencil from "./openai/notebook-pencil.svg";
import oa_notepad from "./openai/notepad.svg";
import oa_notification_bell from "./openai/notification-bell.svg";
import oa_notification_off_bell from "./openai/notification-off-bell.svg";
import oa_number from "./openai/number.svg";
import oa_object_icon from "./openai/object-icon.svg";
import oa_on from "./openai/on.svg";
import oa_open_left from "./openai/open-left.svg";
import oa_open_right from "./openai/open-right.svg";
import oa_openai_logo_bold from "./openai/openai-logo-bold.svg";
import oa_openai_logo_bold_bounding_box from "./openai/openai-logo-bold-bounding-box.svg";
import oa_openai_logo_regular from "./openai/openai-logo-regular.svg";
import oa_openai_logo_regular_bounding_box from "./openai/openai-logo-regular-bounding-box.svg";
import oa_openai_logo_webapp_variable480 from "./openai/openai-logo-webapp-variable480.svg";
import oa_operator from "./openai/operator.svg";
import oa_order from "./openai/order.svg";
import oa_page_blank from "./openai/page-blank.svg";
import oa_paid from "./openai/paid.svg";
import oa_paperclip from "./openai/paperclip.svg";
import oa_paperclip_attach from "./openai/paperclip-attach.svg";
import oa_parent_control from "./openai/parent-control.svg";
import oa_pasted_text from "./openai/pasted-text.svg";
import oa_pause from "./openai/pause.svg";
import oa_pause_circle from "./openai/pause-circle.svg";
import oa_pause_circle_filled from "./openai/pause-circle-filled.svg";
import oa_pause_outline from "./openai/pause-outline.svg";
import oa_pause_sm from "./openai/pause-sm.svg";
import oa_paw from "./openai/paw.svg";
import oa_pencil from "./openai/pencil.svg";
import oa_pencil_sparkle from "./openai/pencil-sparkle.svg";
import oa_pencil_square from "./openai/pencil-square.svg";
import oa_pens from "./openai/pens.svg";
import oa_phone from "./openai/phone.svg";
import oa_phone_missed from "./openai/phone-missed.svg";
import oa_phone_ring from "./openai/phone-ring.svg";
import oa_phone_waves from "./openai/phone-waves.svg";
import oa_picture_in_picture from "./openai/picture-in-picture.svg";
import oa_pin from "./openai/pin.svg";
import oa_pin_filled from "./openai/pin-filled.svg";
import oa_pin_window from "./openai/pin-window.svg";
import oa_plane from "./openai/plane.svg";
import oa_plant_desk from "./openai/plant-desk.svg";
import oa_play from "./openai/play.svg";
import oa_play_circle from "./openai/play-circle.svg";
import oa_play_circle_filled from "./openai/play-circle-filled.svg";
import oa_play_outline from "./openai/play-outline.svg";
import oa_play_sm from "./openai/play-sm.svg";
import oa_play_triangle from "./openai/play-triangle.svg";
import oa_playground from "./openai/playground.svg";
import oa_plugin from "./openai/plugin.svg";
import oa_plugin_puzzle from "./openai/plugin-puzzle.svg";
import oa_plus from "./openai/plus.svg";
import oa_plus14px from "./openai/plus14px.svg";
import oa_plus_circle from "./openai/plus-circle.svg";
import oa_plus_circle_add from "./openai/plus-circle-add.svg";
import oa_plus_circle_filled from "./openai/plus-circle-filled.svg";
import oa_plus_composer from "./openai/plus-composer.svg";
import oa_plus_filled from "./openai/plus-filled.svg";
import oa_plus_lg from "./openai/plus-lg.svg";
import oa_plus_lg18px_add from "./openai/plus-lg18px-add.svg";
import oa_plus_sm12px from "./openai/plus-sm12px.svg";
import oa_plus_square_add from "./openai/plus-square-add.svg";
import oa_pop_out_window from "./openai/pop-out-window.svg";
import oa_preset_default from "./openai/preset-default.svg";
import oa_preset_selected from "./openai/preset-selected.svg";
import oa_privacy_intern from "./openai/privacy-intern.svg";
import oa_pro_diamond from "./openai/pro-diamond.svg";
import oa_pro_filled_diamond from "./openai/pro-filled-diamond.svg";
import oa_product_tag from "./openai/product-tag.svg";
import oa_pull_request_closed from "./openai/pull-request-closed.svg";
import oa_pull_request_draft from "./openai/pull-request-draft.svg";
import oa_pull_request_merged from "./openai/pull-request-merged.svg";
import oa_pull_request_open from "./openai/pull-request-open.svg";
import oa_pulse from "./openai/pulse.svg";
import oa_question from "./openai/question.svg";
import oa_question_mark from "./openai/question-mark.svg";
import oa_question_mark_circle from "./openai/question-mark-circle.svg";
import oa_quick_start from "./openai/quick-start.svg";
import oa_quote from "./openai/quote.svg";
import oa_quote_reply_filled_quote_xs from "./openai/quote-reply-filled-quote-xs.svg";
import oa_radio_selected from "./openai/radio-selected.svg";
import oa_reading_level from "./openai/reading-level.svg";
import oa_record from "./openai/record.svg";
import oa_regenerate from "./openai/regenerate.svg";
import oa_regenerate_off from "./openai/regenerate-off.svg";
import oa_regenerate_star from "./openai/regenerate-star.svg";
import oa_reload from "./openai/reload.svg";
import oa_remix_mild from "./openai/remix-mild.svg";
import oa_remix_mild_xs from "./openai/remix-mild-xs.svg";
import oa_remix_strong from "./openai/remix-strong.svg";
import oa_remix_subtle from "./openai/remix-subtle.svg";
import oa_remove_forever_permanently from "./openai/remove-forever-permanently.svg";
import oa_remove_red_eye from "./openai/remove-red-eye.svg";
import oa_reply from "./openai/reply.svg";
import oa_report from "./openai/report.svg";
import oa_resend from "./openai/resend.svg";
import oa_reset_chat from "./openai/reset-chat.svg";
import oa_resolution1080p from "./openai/resolution1080p.svg";
import oa_resolution360p from "./openai/resolution360p.svg";
import oa_resolution480p from "./openai/resolution480p.svg";
import oa_resolution720p from "./openai/resolution720p.svg";
import oa_restore_untrash from "./openai/restore-untrash.svg";
import oa_rewind from "./openai/rewind.svg";
import oa_robot from "./openai/robot.svg";
import oa_robot_head from "./openai/robot-head.svg";
import oa_robot_head_sad from "./openai/robot-head-sad.svg";
import oa_saved_filled_xs from "./openai/saved-filled-xs.svg";
import oa_saved_xs from "./openai/saved-xs.svg";
import oa_scales from "./openai/scales.svg";
import oa_scissor from "./openai/scissor.svg";
import oa_scissor_xs from "./openai/scissor-xs.svg";
import oa_screen_position from "./openai/screen-position.svg";
import oa_search from "./openai/search.svg";
import oa_search_connector from "./openai/search-connector.svg";
import oa_search_feed from "./openai/search-feed.svg";
import oa_search_xs from "./openai/search-xs.svg";
import oa_select_text from "./openai/select-text.svg";
import oa_settings from "./openai/settings.svg";
import oa_settings_circle from "./openai/settings-circle.svg";
import oa_settings_cog from "./openai/settings-cog.svg";
import oa_settings_slider from "./openai/settings-slider.svg";
import oa_settings_wrench from "./openai/settings-wrench.svg";
import oa_share from "./openai/share.svg";
import oa_share_chat from "./openai/share-chat.svg";
import oa_share_screen from "./openai/share-screen.svg";
import oa_share_screen_filled from "./openai/share-screen-filled.svg";
import oa_share_screen_off from "./openai/share-screen-off.svg";
import oa_share_screen_off_filled from "./openai/share-screen-off-filled.svg";
import oa_shield_check from "./openai/shield-check.svg";
import oa_shield_key from "./openai/shield-key.svg";
import oa_shield_lock from "./openai/shield-lock.svg";
import oa_shield_person from "./openai/shield-person.svg";
import oa_shopping_bag from "./openai/shopping-bag.svg";
import oa_shortcuts from "./openai/shortcuts.svg";
import oa_shuffle from "./openai/shuffle.svg";
import oa_sidebar from "./openai/sidebar.svg";
import oa_sidebar_collapse_left from "./openai/sidebar-collapse-left.svg";
import oa_sidebar_collapse_right from "./openai/sidebar-collapse-right.svg";
import oa_sidebar_floating_left from "./openai/sidebar-floating-left.svg";
import oa_sidebar_floating_open_left from "./openai/sidebar-floating-open-left.svg";
import oa_sidebar_floating_open_right from "./openai/sidebar-floating-open-right.svg";
import oa_sidebar_floating_right from "./openai/sidebar-floating-right.svg";
import oa_sidebar_left from "./openai/sidebar-left.svg";
import oa_sidebar_menu_mobile from "./openai/sidebar-menu-mobile.svg";
import oa_sidebar_menu_mobile_badge_cutout from "./openai/sidebar-menu-mobile-badge-cutout.svg";
import oa_sidebar_open_left from "./openai/sidebar-open-left.svg";
import oa_sidebar_open_left_alt from "./openai/sidebar-open-left-alt.svg";
import oa_sidebar_open_right from "./openai/sidebar-open-right.svg";
import oa_sidebar_open_right_alt from "./openai/sidebar-open-right-alt.svg";
import oa_sidebar_right from "./openai/sidebar-right.svg";
import oa_simple_relax from "./openai/simple-relax.svg";
import oa_simple_sad from "./openai/simple-sad.svg";
import oa_simple_smile from "./openai/simple-smile.svg";
import oa_skip from "./openai/skip.svg";
import oa_sleep from "./openai/sleep.svg";
import oa_snapchat from "./openai/snapchat.svg";
import oa_snorkle from "./openai/snorkle.svg";
import oa_snowflake from "./openai/snowflake.svg";
import oa_sora_basic_popcorn from "./openai/sora-basic-popcorn.svg";
import oa_sora_pro_director from "./openai/sora-pro-director.svg";
import oa_sound_off_simple_mute from "./openai/sound-off-simple-mute.svg";
import oa_sound_off_speaker from "./openai/sound-off-speaker.svg";
import oa_sound_on_read_out_loud_speaker from "./openai/sound-on-read-out-loud-speaker.svg";
import oa_sparkle from "./openai/sparkle.svg";
import oa_sparkle_double from "./openai/sparkle-double.svg";
import oa_sparkle_filled_plus from "./openai/sparkle-filled-plus.svg";
import oa_sparkle_plus from "./openai/sparkle-plus.svg";
import oa_sparkles from "./openai/sparkles.svg";
import oa_sparkles_filled from "./openai/sparkles-filled.svg";
import oa_speak from "./openai/speak.svg";
import oa_speech_to_text from "./openai/speech-to-text.svg";
import oa_speed from "./openai/speed.svg";
import oa_speedometer_latency_speed from "./openai/speedometer-latency-speed.svg";
import oa_spelling from "./openai/spelling.svg";
import oa_spin from "./openai/spin.svg";
import oa_square_check_checkbox_checked from "./openai/square-check-checkbox-checked.svg";
import oa_square_check_filled_checkbox_checked_filled from "./openai/square-check-filled-checkbox-checked-filled.svg";
import oa_square_checkbox_unchecked from "./openai/square-checkbox-unchecked.svg";
import oa_square_code from "./openai/square-code.svg";
import oa_square_filled_table_legend from "./openai/square-filled-table-legend.svg";
import oa_square_image from "./openai/square-image.svg";
import oa_square_plus from "./openai/square-plus.svg";
import oa_square_plus_alt from "./openai/square-plus-alt.svg";
import oa_square_table_legend from "./openai/square-table-legend.svg";
import oa_square_text from "./openai/square-text.svg";
import oa_stack from "./openai/stack.svg";
import oa_star from "./openai/star.svg";
import oa_star_filled from "./openai/star-filled.svg";
import oa_start_stroke_md from "./openai/start-stroke-md.svg";
import oa_status from "./openai/status.svg";
import oa_stethoscope from "./openai/stethoscope.svg";
import oa_sticky_note from "./openai/sticky-note.svg";
import oa_stop from "./openai/stop.svg";
import oa_stop_circle from "./openai/stop-circle.svg";
import oa_stop_circle_filled from "./openai/stop-circle-filled.svg";
import oa_stop_outline from "./openai/stop-outline.svg";
import oa_stop_sm from "./openai/stop-sm.svg";
import oa_stop_stroke_md from "./openai/stop-stroke-md.svg";
import oa_stopwatch from "./openai/stopwatch.svg";
import oa_storage from "./openai/storage.svg";
import oa_storyboard from "./openai/storyboard.svg";
import oa_string from "./openai/string.svg";
import oa_studio from "./openai/studio.svg";
import oa_stuff from "./openai/stuff.svg";
import oa_stuff_tools from "./openai/stuff-tools.svg";
import oa_subscription_plan from "./openai/subscription-plan.svg";
import oa_suggest_edit from "./openai/suggest-edit.svg";
import oa_suitcase from "./openai/suitcase.svg";
import oa_suitcase_filled_work_business from "./openai/suitcase-filled-work-business.svg";
import oa_suitcase_work_business from "./openai/suitcase-work-business.svg";
import oa_sun from "./openai/sun.svg";
import oa_system_mode from "./openai/system-mode.svg";
import oa_t_bone_raw from "./openai/t-bone-raw.svg";
import oa_table_cell_filled from "./openai/table-cell-filled.svg";
import oa_table_cells_filled from "./openai/table-cells-filled.svg";
import oa_table_column_filled from "./openai/table-column-filled.svg";
import oa_table_filled from "./openai/table-filled.svg";
import oa_table_row_filled from "./openai/table-row-filled.svg";
import oa_tag from "./openai/tag.svg";
import oa_tap from "./openai/tap.svg";
import oa_tasks from "./openai/tasks.svg";
import oa_telescope from "./openai/telescope.svg";
import oa_terminal from "./openai/terminal.svg";
import oa_terminal_lg from "./openai/terminal-lg.svg";
import oa_terms from "./openai/terms.svg";
import oa_text from "./openai/text.svg";
import oa_text_longer from "./openai/text-longer.svg";
import oa_text_prompt from "./openai/text-prompt.svg";
import oa_text_shorter from "./openai/text-shorter.svg";
import oa_text_shorter_concise from "./openai/text-shorter-concise.svg";
import oa_text_to_speech from "./openai/text-to-speech.svg";
import oa_thumb_down from "./openai/thumb-down.svg";
import oa_thumb_down_filled from "./openai/thumb-down-filled.svg";
import oa_thumb_mixed from "./openai/thumb-mixed.svg";
import oa_thumb_up from "./openai/thumb-up.svg";
import oa_thumb_up_filled from "./openai/thumb-up-filled.svg";
import oa_thumbnail_large from "./openai/thumbnail-large.svg";
import oa_thumbnail_medium from "./openai/thumbnail-medium.svg";
import oa_thumbnail_small from "./openai/thumbnail-small.svg";
import oa_thumbs from "./openai/thumbs.svg";
import oa_tiktok from "./openai/tiktok.svg";
import oa_timer from "./openai/timer.svg";
import oa_tools from "./openai/tools.svg";
import oa_tools_skills from "./openai/tools-skills.svg";
import oa_translate from "./openai/translate.svg";
import oa_trash from "./openai/trash.svg";
import oa_trash_remove from "./openai/trash-remove.svg";
import oa_trending from "./openai/trending.svg";
import oa_triangle_exclamation_error_warning from "./openai/triangle-exclamation-error-warning.svg";
import oa_triangle_exclamation_filled_error_warning from "./openai/triangle-exclamation-filled-error-warning.svg";
import oa_trophy_top from "./openai/trophy-top.svg";
import oa_tuning_fork from "./openai/tuning-fork.svg";
import oa_unarchive from "./openai/unarchive.svg";
import oa_undo from "./openai/undo.svg";
import oa_unlink from "./openai/unlink.svg";
import oa_unpin from "./openai/unpin.svg";
import oa_upgrade from "./openai/upgrade.svg";
import oa_upgrade_plan from "./openai/upgrade-plan.svg";
import oa_upload_documents from "./openai/upload-documents.svg";
import oa_upscale from "./openai/upscale.svg";
import oa_upscale_xs from "./openai/upscale-xs.svg";
import oa_usage from "./openai/usage.svg";
import oa_user from "./openai/user.svg";
import oa_user_add from "./openai/user-add.svg";
import oa_user_gpts from "./openai/user-gpts.svg";
import oa_user_heart from "./openai/user-heart.svg";
import oa_user_lock from "./openai/user-lock.svg";
import oa_user_voice from "./openai/user-voice.svg";
import oa_users from "./openai/users.svg";
import oa_variation2v2 from "./openai/variation2v2.svg";
import oa_variation_v21 from "./openai/variation-v21.svg";
import oa_variation_v31 from "./openai/variation-v31.svg";
import oa_variation_v32 from "./openai/variation-v32.svg";
import oa_variation_v33 from "./openai/variation-v33.svg";
import oa_variation_v41 from "./openai/variation-v41.svg";
import oa_variation_v42 from "./openai/variation-v42.svg";
import oa_variation_v43 from "./openai/variation-v43.svg";
import oa_variation_v44 from "./openai/variation-v44.svg";
import oa_versions_v1 from "./openai/versions-v1.svg";
import oa_video from "./openai/video.svg";
import oa_video_caption from "./openai/video-caption.svg";
import oa_video_filled from "./openai/video-filled.svg";
import oa_video_filled_off from "./openai/video-filled-off.svg";
import oa_video_grid from "./openai/video-grid.svg";
import oa_video_list from "./openai/video-list.svg";
import oa_video_to_text from "./openai/video-to-text.svg";
import oa_videos from "./openai/videos.svg";
import oa_voice from "./openai/voice.svg";
import oa_voice4_bars from "./openai/voice4-bars.svg";
import oa_voice5_bars_soundwave from "./openai/voice5-bars-soundwave.svg";
import oa_voice_bold from "./openai/voice-bold.svg";
import oa_voice_input_area_mobile_filled_voice_xs from "./openai/voice-input-area-mobile-filled-voice-xs.svg";
import oa_voice_light from "./openai/voice-light.svg";
import oa_warning from "./openai/warning.svg";
import oa_warning_filled_wrap_centered_for_circle from "./openai/warning-filled-wrap-centered-for-circle.svg";
import oa_warning_wrap_centered_for_circle from "./openai/warning-wrap-centered-for-circle.svg";
import oa_wave from "./openai/wave.svg";
import oa_website_network from "./openai/website-network.svg";
import oa_wechat from "./openai/wechat.svg";
import oa_whatsapp from "./openai/whatsapp.svg";
import oa_whisk from "./openai/whisk.svg";
import oa_whisper_auto_submit from "./openai/whisper-auto-submit.svg";
import oa_widget from "./openai/widget.svg";
import oa_widget_add from "./openai/widget-add.svg";
import oa_work_with_apps from "./openai/work-with-apps.svg";
import oa_workspace from "./openai/workspace.svg";
import oa_wreath from "./openai/wreath.svg";
import oa_write_alt from "./openai/write-alt.svg";
import oa_write_alt2 from "./openai/write-alt2.svg";
import oa_writing from "./openai/writing.svg";
import oa_x from "./openai/x.svg";
import oa_x_circle from "./openai/x-circle.svg";
import oa_x_circle_crossed_close from "./openai/x-circle-crossed-close.svg";
import oa_x_circle_filled from "./openai/x-circle-filled.svg";
import oa_x_circle_filled_crossed_close from "./openai/x-circle-filled-crossed-close.svg";
import oa_x_crossed from "./openai/x-crossed.svg";
import oa_x_square_crossed from "./openai/x-square-crossed.svg";
import oa_x_square_filled_crossed from "./openai/x-square-filled-crossed.svg";
import oa_x_xs from "./openai/x-xs.svg";
import oa_x_xs_crossed from "./openai/x-xs-crossed.svg";
import oa_youtube from "./openai/youtube.svg";
import oa_zendesk from "./openai/zendesk.svg";

export interface OpenAIIconEntry {
  readonly image: ImageLoader;
  readonly tinted: boolean;
  readonly pascalName: string;
}

export const openaiIcons: Record<string, OpenAIIconEntry> = {
  "add-member": { image: oa_add_member, tinted: true, pascalName: "AddMember" },
  "add-sources": { image: oa_add_sources, tinted: true, pascalName: "AddSources" },
  "agent": { image: oa_agent, tinted: true, pascalName: "Agent" },
  "agent-mode": { image: oa_agent_mode, tinted: true, pascalName: "AgentMode" },
  "all-gizmos": { image: oa_all_gizmos, tinted: true, pascalName: "AllGizmos" },
  "all-products-explore": { image: oa_all_products_explore, tinted: true, pascalName: "AllProductsExplore" },
  "analytics": { image: oa_analytics, tinted: true, pascalName: "Analytics" },
  "analyze-data": { image: oa_analyze_data, tinted: true, pascalName: "AnalyzeData" },
  "api-key": { image: oa_api_key, tinted: true, pascalName: "ApiKey" },
  "api-key-admin": { image: oa_api_key_admin, tinted: true, pascalName: "ApiKeyAdmin" },
  "api-key-service-account": { image: oa_api_key_service_account, tinted: true, pascalName: "ApiKeyServiceAccount" },
  "api-keys": { image: oa_api_keys, tinted: true, pascalName: "ApiKeys" },
  "archive": { image: oa_archive, tinted: true, pascalName: "Archive" },
  "array": { image: oa_array, tinted: true, pascalName: "Array" },
  "arrow-bottom-left-sm": { image: oa_arrow_bottom_left_sm, tinted: true, pascalName: "ArrowBottomLeftSm" },
  "arrow-bottom-right-sm": { image: oa_arrow_bottom_right_sm, tinted: true, pascalName: "ArrowBottomRightSm" },
  "arrow-curved": { image: oa_arrow_curved, tinted: true, pascalName: "ArrowCurved" },
  "arrow-curved-left": { image: oa_arrow_curved_left, tinted: true, pascalName: "ArrowCurvedLeft" },
  "arrow-curved-right": { image: oa_arrow_curved_right, tinted: true, pascalName: "ArrowCurvedRight" },
  "arrow-curved-right-xs": { image: oa_arrow_curved_right_xs, tinted: true, pascalName: "ArrowCurvedRightXs" },
  "arrow-curved-right-xs24px": { image: oa_arrow_curved_right_xs24px, tinted: true, pascalName: "ArrowCurvedRightXs24px" },
  "arrow-down": { image: oa_arrow_down, tinted: true, pascalName: "ArrowDown" },
  "arrow-down-lg": { image: oa_arrow_down_lg, tinted: true, pascalName: "ArrowDownLg" },
  "arrow-down-sm": { image: oa_arrow_down_sm, tinted: true, pascalName: "ArrowDownSm" },
  "arrow-left": { image: oa_arrow_left, tinted: true, pascalName: "ArrowLeft" },
  "arrow-left-lg": { image: oa_arrow_left_lg, tinted: true, pascalName: "ArrowLeftLg" },
  "arrow-left-sm": { image: oa_arrow_left_sm, tinted: true, pascalName: "ArrowLeftSm" },
  "arrow-right": { image: oa_arrow_right, tinted: true, pascalName: "ArrowRight" },
  "arrow-right-lg": { image: oa_arrow_right_lg, tinted: true, pascalName: "ArrowRightLg" },
  "arrow-right-sm": { image: oa_arrow_right_sm, tinted: true, pascalName: "ArrowRightSm" },
  "arrow-rotate-ccw": { image: oa_arrow_rotate_ccw, tinted: true, pascalName: "ArrowRotateCcw" },
  "arrow-rotate-cw": { image: oa_arrow_rotate_cw, tinted: true, pascalName: "ArrowRotateCw" },
  "arrow-top-left-sm": { image: oa_arrow_top_left_sm, tinted: true, pascalName: "ArrowTopLeftSm" },
  "arrow-top-right-sm": { image: oa_arrow_top_right_sm, tinted: true, pascalName: "ArrowTopRightSm" },
  "arrow-up": { image: oa_arrow_up, tinted: true, pascalName: "ArrowUp" },
  "arrow-up-lg": { image: oa_arrow_up_lg, tinted: true, pascalName: "ArrowUpLg" },
  "arrow-up-right": { image: oa_arrow_up_right, tinted: true, pascalName: "ArrowUpRight" },
  "arrow-up-sm": { image: oa_arrow_up_sm, tinted: true, pascalName: "ArrowUpSm" },
  "aspect-ratio11": { image: oa_aspect_ratio11, tinted: true, pascalName: "AspectRatio11" },
  "aspect-ratio169": { image: oa_aspect_ratio169, tinted: true, pascalName: "AspectRatio169" },
  "aspect-ratio34": { image: oa_aspect_ratio34, tinted: true, pascalName: "AspectRatio34" },
  "aspect-ratio43": { image: oa_aspect_ratio43, tinted: true, pascalName: "AspectRatio43" },
  "aspect-ratio916": { image: oa_aspect_ratio916, tinted: true, pascalName: "AspectRatio916" },
  "assistant": { image: oa_assistant, tinted: true, pascalName: "Assistant" },
  "astronout": { image: oa_astronout, tinted: true, pascalName: "Astronout" },
  "at-sign": { image: oa_at_sign, tinted: true, pascalName: "AtSign" },
  "atom": { image: oa_atom, tinted: true, pascalName: "Atom" },
  "auto-pair-apps": { image: oa_auto_pair_apps, tinted: true, pascalName: "AutoPairApps" },
  "auto-suggested-edits": { image: oa_auto_suggested_edits, tinted: true, pascalName: "AutoSuggestedEdits" },
  "autocomplete": { image: oa_autocomplete, tinted: true, pascalName: "Autocomplete" },
  "avatar-filled-profile": { image: oa_avatar_filled_profile, tinted: true, pascalName: "AvatarFilledProfile" },
  "avatar-profile": { image: oa_avatar_profile, tinted: true, pascalName: "AvatarProfile" },
  "back10s": { image: oa_back10s, tinted: true, pascalName: "Back10s" },
  "back15s": { image: oa_back15s, tinted: true, pascalName: "Back15s" },
  "back-large": { image: oa_back_large, tinted: true, pascalName: "BackLarge" },
  "back-small": { image: oa_back_small, tinted: true, pascalName: "BackSmall" },
  "back-to-app": { image: oa_back_to_app, tinted: true, pascalName: "BackToApp" },
  "background-conversation": { image: oa_background_conversation, tinted: true, pascalName: "BackgroundConversation" },
  "balancing-scale": { image: oa_balancing_scale, tinted: true, pascalName: "BalancingScale" },
  "bar-chart": { image: oa_bar_chart, tinted: true, pascalName: "BarChart" },
  "bar-chart-filled": { image: oa_bar_chart_filled, tinted: true, pascalName: "BarChartFilled" },
  "batch": { image: oa_batch, tinted: true, pascalName: "Batch" },
  "batches": { image: oa_batches, tinted: true, pascalName: "Batches" },
  "bell": { image: oa_bell, tinted: true, pascalName: "Bell" },
  "bell-filled": { image: oa_bell_filled, tinted: true, pascalName: "BellFilled" },
  "beta": { image: oa_beta, tinted: true, pascalName: "Beta" },
  "bills": { image: oa_bills, tinted: true, pascalName: "Bills" },
  "blend": { image: oa_blend, tinted: true, pascalName: "Blend" },
  "blending-curve-sharp": { image: oa_blending_curve_sharp, tinted: true, pascalName: "BlendingCurveSharp" },
  "blending-curve-smooth": { image: oa_blending_curve_smooth, tinted: true, pascalName: "BlendingCurveSmooth" },
  "blending-curve-subtle": { image: oa_blending_curve_subtle, tinted: true, pascalName: "BlendingCurveSubtle" },
  "bolt": { image: oa_bolt, tinted: true, pascalName: "Bolt" },
  "book": { image: oa_book, tinted: true, pascalName: "Book" },
  "book-bookmark": { image: oa_book_bookmark, tinted: true, pascalName: "BookBookmark" },
  "book-clock": { image: oa_book_clock, tinted: true, pascalName: "BookClock" },
  "book-closed": { image: oa_book_closed, tinted: true, pascalName: "BookClosed" },
  "book-open": { image: oa_book_open, tinted: true, pascalName: "BookOpen" },
  "book-wrench": { image: oa_book_wrench, tinted: true, pascalName: "BookWrench" },
  "boolean": { image: oa_boolean, tinted: true, pascalName: "Boolean" },
  "brain": { image: oa_brain, tinted: true, pascalName: "Brain" },
  "branch": { image: oa_branch, tinted: true, pascalName: "Branch" },
  "branch-alt": { image: oa_branch_alt, tinted: true, pascalName: "BranchAlt" },
  "bug": { image: oa_bug, tinted: true, pascalName: "Bug" },
  "builder-profile-card": { image: oa_builder_profile_card, tinted: true, pascalName: "BuilderProfileCard" },
  "building-workspace": { image: oa_building_workspace, tinted: true, pascalName: "BuildingWorkspace" },
  "business": { image: oa_business, tinted: true, pascalName: "Business" },
  "business-filled": { image: oa_business_filled, tinted: true, pascalName: "BusinessFilled" },
  "cabinet": { image: oa_cabinet, tinted: true, pascalName: "Cabinet" },
  "calendar": { image: oa_calendar, tinted: true, pascalName: "Calendar" },
  "calendar-alt": { image: oa_calendar_alt, tinted: true, pascalName: "CalendarAlt" },
  "calendar-today": { image: oa_calendar_today, tinted: true, pascalName: "CalendarToday" },
  "camera": { image: oa_camera, tinted: true, pascalName: "Camera" },
  "camera-filled-photo": { image: oa_camera_filled_photo, tinted: true, pascalName: "CameraFilledPhoto" },
  "camera-photo": { image: oa_camera_photo, tinted: true, pascalName: "CameraPhoto" },
  "caption-cc-off": { image: oa_caption_cc_off, tinted: true, pascalName: "CaptionCcOff" },
  "caption-cc-on": { image: oa_caption_cc_on, tinted: true, pascalName: "CaptionCcOn" },
  "caption-off": { image: oa_caption_off, tinted: true, pascalName: "CaptionOff" },
  "caption-on": { image: oa_caption_on, tinted: true, pascalName: "CaptionOn" },
  "card": { image: oa_card, tinted: true, pascalName: "Card" },
  "caret-down": { image: oa_caret_down, tinted: true, pascalName: "CaretDown" },
  "caret-left": { image: oa_caret_left, tinted: true, pascalName: "CaretLeft" },
  "caret-right": { image: oa_caret_right, tinted: true, pascalName: "CaretRight" },
  "caret-up": { image: oa_caret_up, tinted: true, pascalName: "CaretUp" },
  "category": { image: oa_category, tinted: true, pascalName: "Category" },
  "certificate": { image: oa_certificate, tinted: true, pascalName: "Certificate" },
  "chart": { image: oa_chart, tinted: true, pascalName: "Chart" },
  "chart-x-axis": { image: oa_chart_x_axis, tinted: true, pascalName: "ChartXAxis" },
  "chart-y-axis": { image: oa_chart_y_axis, tinted: true, pascalName: "ChartYAxis" },
  "chat": { image: oa_chat, tinted: true, pascalName: "Chat" },
  "chat-compose": { image: oa_chat_compose, tinted: true, pascalName: "ChatCompose" },
  "chat-dashed-checked-temp": { image: oa_chat_dashed_checked_temp, tinted: true, pascalName: "ChatDashedCheckedTemp" },
  "chat-dashed-temp": { image: oa_chat_dashed_temp, tinted: true, pascalName: "ChatDashedTemp" },
  "chat-temporary": { image: oa_chat_temporary, tinted: true, pascalName: "ChatTemporary" },
  "chat-triple-dots": { image: oa_chat_triple_dots, tinted: true, pascalName: "ChatTripleDots" },
  "chats": { image: oa_chats, tinted: true, pascalName: "Chats" },
  "check": { image: oa_check, tinted: true, pascalName: "Check" },
  "check-circle": { image: oa_check_circle, tinted: true, pascalName: "CheckCircle" },
  "check-circle-dashed": { image: oa_check_circle_dashed, tinted: true, pascalName: "CheckCircleDashed" },
  "check-circle-filled": { image: oa_check_circle_filled, tinted: true, pascalName: "CheckCircleFilled" },
  "check-lg": { image: oa_check_lg, tinted: true, pascalName: "CheckLg" },
  "check-md": { image: oa_check_md, tinted: true, pascalName: "CheckMd" },
  "chevron-down": { image: oa_chevron_down, tinted: true, pascalName: "ChevronDown" },
  "chevron-down-lg": { image: oa_chevron_down_lg, tinted: true, pascalName: "ChevronDownLg" },
  "chevron-down-md": { image: oa_chevron_down_md, tinted: true, pascalName: "ChevronDownMd" },
  "chevron-down-up": { image: oa_chevron_down_up, tinted: true, pascalName: "ChevronDownUp" },
  "chevron-down-vector": { image: oa_chevron_down_vector, tinted: true, pascalName: "ChevronDownVector" },
  "chevron-left": { image: oa_chevron_left, tinted: true, pascalName: "ChevronLeft" },
  "chevron-left-lg": { image: oa_chevron_left_lg, tinted: true, pascalName: "ChevronLeftLg" },
  "chevron-left-md": { image: oa_chevron_left_md, tinted: true, pascalName: "ChevronLeftMd" },
  "chevron-right": { image: oa_chevron_right, tinted: true, pascalName: "ChevronRight" },
  "chevron-right-alt": { image: oa_chevron_right_alt, tinted: true, pascalName: "ChevronRightAlt" },
  "chevron-right-lg": { image: oa_chevron_right_lg, tinted: true, pascalName: "ChevronRightLg" },
  "chevron-right-md": { image: oa_chevron_right_md, tinted: true, pascalName: "ChevronRightMd" },
  "chevron-small-down": { image: oa_chevron_small_down, tinted: true, pascalName: "ChevronSmallDown" },
  "chevron-small-left": { image: oa_chevron_small_left, tinted: true, pascalName: "ChevronSmallLeft" },
  "chevron-small-right": { image: oa_chevron_small_right, tinted: true, pascalName: "ChevronSmallRight" },
  "chevron-small-up": { image: oa_chevron_small_up, tinted: true, pascalName: "ChevronSmallUp" },
  "chevron-up": { image: oa_chevron_up, tinted: true, pascalName: "ChevronUp" },
  "chevron-up-down": { image: oa_chevron_up_down, tinted: true, pascalName: "ChevronUpDown" },
  "chevron-up-lg": { image: oa_chevron_up_lg, tinted: true, pascalName: "ChevronUpLg" },
  "chevron-up-md": { image: oa_chevron_up_md, tinted: true, pascalName: "ChevronUpMd" },
  "circle": { image: oa_circle, tinted: true, pascalName: "Circle" },
  "circle-dashed": { image: oa_circle_dashed, tinted: true, pascalName: "CircleDashed" },
  "circle-question": { image: oa_circle_question, tinted: true, pascalName: "CircleQuestion" },
  "clapping-board-closed": { image: oa_clapping_board_closed, tinted: true, pascalName: "ClappingBoardClosed" },
  "clapping-board-open": { image: oa_clapping_board_open, tinted: true, pascalName: "ClappingBoardOpen" },
  "cleanup": { image: oa_cleanup, tinted: true, pascalName: "Cleanup" },
  "clear": { image: oa_clear, tinted: true, pascalName: "Clear" },
  "click": { image: oa_click, tinted: true, pascalName: "Click" },
  "clip": { image: oa_clip, tinted: true, pascalName: "Clip" },
  "clipboard": { image: oa_clipboard, tinted: true, pascalName: "Clipboard" },
  "clipboard-copy": { image: oa_clipboard_copy, tinted: true, pascalName: "ClipboardCopy" },
  "clock": { image: oa_clock, tinted: true, pascalName: "Clock" },
  "clock10s": { image: oa_clock10s, tinted: true, pascalName: "Clock10s" },
  "clock15s": { image: oa_clock15s, tinted: true, pascalName: "Clock15s" },
  "clock20s": { image: oa_clock20s, tinted: true, pascalName: "Clock20s" },
  "clock5s": { image: oa_clock5s, tinted: true, pascalName: "Clock5s" },
  "clock-off": { image: oa_clock_off, tinted: true, pascalName: "ClockOff" },
  "close-bold": { image: oa_close_bold, tinted: true, pascalName: "CloseBold" },
  "code": { image: oa_code, tinted: true, pascalName: "Code" },
  "code-square-slash": { image: oa_code_square_slash, tinted: true, pascalName: "CodeSquareSlash" },
  "collapse": { image: oa_collapse, tinted: true, pascalName: "Collapse" },
  "collapse-large": { image: oa_collapse_large, tinted: true, pascalName: "CollapseLarge" },
  "collapse-left": { image: oa_collapse_left, tinted: true, pascalName: "CollapseLeft" },
  "collapse-lg": { image: oa_collapse_lg, tinted: true, pascalName: "CollapseLg" },
  "collapse-right": { image: oa_collapse_right, tinted: true, pascalName: "CollapseRight" },
  "collapse-sm": { image: oa_collapse_sm, tinted: true, pascalName: "CollapseSm" },
  "collapse-small": { image: oa_collapse_small, tinted: true, pascalName: "CollapseSmall" },
  "color-theme": { image: oa_color_theme, tinted: true, pascalName: "ColorTheme" },
  "comment": { image: oa_comment, tinted: true, pascalName: "Comment" },
  "commit": { image: oa_commit, tinted: true, pascalName: "Commit" },
  "compare": { image: oa_compare, tinted: true, pascalName: "Compare" },
  "compare-arrows": { image: oa_compare_arrows, tinted: true, pascalName: "CompareArrows" },
  "compass": { image: oa_compass, tinted: true, pascalName: "Compass" },
  "complete": { image: oa_complete, tinted: true, pascalName: "Complete" },
  "compose-canvas-edit-star": { image: oa_compose_canvas_edit_star, tinted: true, pascalName: "ComposeCanvasEditStar" },
  "compose-dashed-temporary": { image: oa_compose_dashed_temporary, tinted: true, pascalName: "ComposeDashedTemporary" },
  "compose-edit-square": { image: oa_compose_edit_square, tinted: true, pascalName: "ComposeEditSquare" },
  "confetti": { image: oa_confetti, tinted: true, pascalName: "Confetti" },
  "confetti-party": { image: oa_confetti_party, tinted: true, pascalName: "ConfettiParty" },
  "connect": { image: oa_connect, tinted: true, pascalName: "Connect" },
  "connect-apps": { image: oa_connect_apps, tinted: true, pascalName: "ConnectApps" },
  "connected-dynamic-gpt": { image: oa_connected_dynamic_gpt, tinted: true, pascalName: "ConnectedDynamicGpt" },
  "connectors-connected-apps": { image: oa_connectors_connected_apps, tinted: true, pascalName: "ConnectorsConnectedApps" },
  "copy": { image: oa_copy, tinted: true, pascalName: "Copy" },
  "credit-card": { image: oa_credit_card, tinted: true, pascalName: "CreditCard" },
  "credits": { image: oa_credits, tinted: true, pascalName: "Credits" },
  "cube": { image: oa_cube, tinted: true, pascalName: "Cube" },
  "cursor": { image: oa_cursor, tinted: true, pascalName: "Cursor" },
  "customize": { image: oa_customize, tinted: true, pascalName: "Customize" },
  "dark-mode": { image: oa_dark_mode, tinted: true, pascalName: "DarkMode" },
  "data-controls": { image: oa_data_controls, tinted: true, pascalName: "DataControls" },
  "deep-search-telescope": { image: oa_deep_search_telescope, tinted: true, pascalName: "DeepSearchTelescope" },
  "delete": { image: oa_delete, tinted: true, pascalName: "Delete" },
  "delete-account": { image: oa_delete_account, tinted: true, pascalName: "DeleteAccount" },
  "desktop": { image: oa_desktop, tinted: true, pascalName: "Desktop" },
  "dining-events": { image: oa_dining_events, tinted: true, pascalName: "DiningEvents" },
  "disabled-cursor": { image: oa_disabled_cursor, tinted: true, pascalName: "DisabledCursor" },
  "dock": { image: oa_dock, tinted: true, pascalName: "Dock" },
  "document": { image: oa_document, tinted: true, pascalName: "Document" },
  "documentation": { image: oa_documentation, tinted: true, pascalName: "Documentation" },
  "dollar-circle": { image: oa_dollar_circle, tinted: true, pascalName: "DollarCircle" },
  "dot": { image: oa_dot, tinted: true, pascalName: "Dot" },
  "dots-horizontal": { image: oa_dots_horizontal, tinted: true, pascalName: "DotsHorizontal" },
  "dots-horizontal-circle": { image: oa_dots_horizontal_circle, tinted: true, pascalName: "DotsHorizontalCircle" },
  "dots-horizontal-more-menu": { image: oa_dots_horizontal_more_menu, tinted: true, pascalName: "DotsHorizontalMoreMenu" },
  "dots-vertical": { image: oa_dots_vertical, tinted: true, pascalName: "DotsVertical" },
  "dots-vertical-circle": { image: oa_dots_vertical_circle, tinted: true, pascalName: "DotsVerticalCircle" },
  "dots-vertical-more-menu": { image: oa_dots_vertical_more_menu, tinted: true, pascalName: "DotsVerticalMoreMenu" },
  "double-chevron-left": { image: oa_double_chevron_left, tinted: true, pascalName: "DoubleChevronLeft" },
  "double-chevron-right": { image: oa_double_chevron_right, tinted: true, pascalName: "DoubleChevronRight" },
  "download": { image: oa_download, tinted: true, pascalName: "Download" },
  "download-circle": { image: oa_download_circle, tinted: true, pascalName: "DownloadCircle" },
  "download-gif-watermark": { image: oa_download_gif_watermark, tinted: true, pascalName: "DownloadGifWatermark" },
  "download-simple": { image: oa_download_simple, tinted: true, pascalName: "DownloadSimple" },
  "download-video": { image: oa_download_video, tinted: true, pascalName: "DownloadVideo" },
  "download-video-watermark": { image: oa_download_video_watermark, tinted: true, pascalName: "DownloadVideoWatermark" },
  "dropdown": { image: oa_dropdown, tinted: true, pascalName: "Dropdown" },
  "dropdown-vector": { image: oa_dropdown_vector, tinted: true, pascalName: "DropdownVector" },
  "dumbbell": { image: oa_dumbbell, tinted: true, pascalName: "Dumbbell" },
  "earth-travel-world": { image: oa_earth_travel_world, tinted: true, pascalName: "EarthTravelWorld" },
  "edit": { image: oa_edit, tinted: true, pascalName: "Edit" },
  "edit-alt": { image: oa_edit_alt, tinted: true, pascalName: "EditAlt" },
  "edit-dalle-image": { image: oa_edit_dalle_image, tinted: true, pascalName: "EditDalleImage" },
  "edit-pencil": { image: oa_edit_pencil, tinted: true, pascalName: "EditPencil" },
  "edit-star": { image: oa_edit_star, tinted: true, pascalName: "EditStar" },
  "edit-xs": { image: oa_edit_xs, tinted: true, pascalName: "EditXs" },
  "education": { image: oa_education, tinted: true, pascalName: "Education" },
  "email": { image: oa_email, tinted: true, pascalName: "Email" },
  "emoji-add": { image: oa_emoji_add, tinted: true, pascalName: "EmojiAdd" },
  "emoji-lists": { image: oa_emoji_lists, tinted: true, pascalName: "EmojiLists" },
  "emoji-remove": { image: oa_emoji_remove, tinted: true, pascalName: "EmojiRemove" },
  "emoji-sections": { image: oa_emoji_sections, tinted: true, pascalName: "EmojiSections" },
  "emoji-words": { image: oa_emoji_words, tinted: true, pascalName: "EmojiWords" },
  "empty-circle": { image: oa_empty_circle, tinted: true, pascalName: "EmptyCircle" },
  "empty-circle-filled": { image: oa_empty_circle_filled, tinted: true, pascalName: "EmptyCircleFilled" },
  "enter-login": { image: oa_enter_login, tinted: true, pascalName: "EnterLogin" },
  "enum": { image: oa_enum, tinted: true, pascalName: "Enum" },
  "equal": { image: oa_equal, tinted: true, pascalName: "Equal" },
  "error": { image: oa_error, tinted: true, pascalName: "Error" },
  "exclamation-mark-circle": { image: oa_exclamation_mark_circle, tinted: true, pascalName: "ExclamationMarkCircle" },
  "exit-logout": { image: oa_exit_logout, tinted: true, pascalName: "ExitLogout" },
  "expand": { image: oa_expand, tinted: true, pascalName: "Expand" },
  "expand-large": { image: oa_expand_large, tinted: true, pascalName: "ExpandLarge" },
  "expand-lg": { image: oa_expand_lg, tinted: true, pascalName: "ExpandLg" },
  "expand-md": { image: oa_expand_md, tinted: true, pascalName: "ExpandMd" },
  "expand-sm": { image: oa_expand_sm, tinted: true, pascalName: "ExpandSm" },
  "expand-small": { image: oa_expand_small, tinted: true, pascalName: "ExpandSmall" },
  "explore": { image: oa_explore, tinted: true, pascalName: "Explore" },
  "explore-sora": { image: oa_explore_sora, tinted: true, pascalName: "ExploreSora" },
  "external-link": { image: oa_external_link, tinted: true, pascalName: "ExternalLink" },
  "eye": { image: oa_eye, tinted: true, pascalName: "Eye" },
  "eye-closed": { image: oa_eye_closed, tinted: true, pascalName: "EyeClosed" },
  "eye-off": { image: oa_eye_off, tinted: true, pascalName: "EyeOff" },
  "featured-wreath": { image: oa_featured_wreath, tinted: true, pascalName: "FeaturedWreath" },
  "file": { image: oa_file, tinted: true, pascalName: "File" },
  "file3d": { image: oa_file3d, tinted: true, pascalName: "File3d" },
  "file-audio": { image: oa_file_audio, tinted: true, pascalName: "FileAudio" },
  "file-blank": { image: oa_file_blank, tinted: true, pascalName: "FileBlank" },
  "file-code": { image: oa_file_code, tinted: true, pascalName: "FileCode" },
  "file-document": { image: oa_file_document, tinted: true, pascalName: "FileDocument" },
  "file-image": { image: oa_file_image, tinted: true, pascalName: "FileImage" },
  "file-presentation": { image: oa_file_presentation, tinted: true, pascalName: "FilePresentation" },
  "file-spreadsheet": { image: oa_file_spreadsheet, tinted: true, pascalName: "FileSpreadsheet" },
  "file-spreedsheet": { image: oa_file_spreedsheet, tinted: true, pascalName: "FileSpreedsheet" },
  "file-upload": { image: oa_file_upload, tinted: true, pascalName: "FileUpload" },
  "file-video": { image: oa_file_video, tinted: true, pascalName: "FileVideo" },
  "file-zip": { image: oa_file_zip, tinted: true, pascalName: "FileZip" },
  "filter": { image: oa_filter, tinted: true, pascalName: "Filter" },
  "fine-tuning": { image: oa_fine_tuning, tinted: true, pascalName: "FineTuning" },
  "fist-bump": { image: oa_fist_bump, tinted: true, pascalName: "FistBump" },
  "flag": { image: oa_flag, tinted: true, pascalName: "Flag" },
  "flash": { image: oa_flash, tinted: true, pascalName: "Flash" },
  "flask": { image: oa_flask, tinted: true, pascalName: "Flask" },
  "flask-filled": { image: oa_flask_filled, tinted: true, pascalName: "FlaskFilled" },
  "folder": { image: oa_folder, tinted: true, pascalName: "Folder" },
  "folder-documents-finder": { image: oa_folder_documents_finder, tinted: true, pascalName: "FolderDocumentsFinder" },
  "folder-open": { image: oa_folder_open, tinted: true, pascalName: "FolderOpen" },
  "folder-plus": { image: oa_folder_plus, tinted: true, pascalName: "FolderPlus" },
  "folder-plus-add": { image: oa_folder_plus_add, tinted: true, pascalName: "FolderPlusAdd" },
  "folder-shared": { image: oa_folder_shared, tinted: true, pascalName: "FolderShared" },
  "folder-shared-open": { image: oa_folder_shared_open, tinted: true, pascalName: "FolderSharedOpen" },
  "folder-stuffed": { image: oa_folder_stuffed, tinted: true, pascalName: "FolderStuffed" },
  "folder-unshare": { image: oa_folder_unshare, tinted: true, pascalName: "FolderUnshare" },
  "folders": { image: oa_folders, tinted: true, pascalName: "Folders" },
  "followup": { image: oa_followup, tinted: true, pascalName: "Followup" },
  "forum": { image: oa_forum, tinted: true, pascalName: "Forum" },
  "forward": { image: oa_forward, tinted: true, pascalName: "Forward" },
  "forward10s": { image: oa_forward10s, tinted: true, pascalName: "Forward10s" },
  "forward15s": { image: oa_forward15s, tinted: true, pascalName: "Forward15s" },
  "frozen": { image: oa_frozen, tinted: true, pascalName: "Frozen" },
  "function": { image: oa_function, tinted: true, pascalName: "Function" },
  "functions": { image: oa_functions, tinted: true, pascalName: "Functions" },
  "generate-suggested-edits": { image: oa_generate_suggested_edits, tinted: true, pascalName: "GenerateSuggestedEdits" },
  "glasses": { image: oa_glasses, tinted: true, pascalName: "Glasses" },
  "globe": { image: oa_globe, tinted: true, pascalName: "Globe" },
  "globe-alt-real-time-search": { image: oa_globe_alt_real_time_search, tinted: true, pascalName: "GlobeAltRealTimeSearch" },
  "globe-filled": { image: oa_globe_filled, tinted: true, pascalName: "GlobeFilled" },
  "globe-off-real-time-search": { image: oa_globe_off_real_time_search, tinted: true, pascalName: "GlobeOffRealTimeSearch" },
  "globe-real-time-search": { image: oa_globe_real_time_search, tinted: true, pascalName: "GlobeRealTimeSearch" },
  "globe-spin": { image: oa_globe_spin, tinted: true, pascalName: "GlobeSpin" },
  "go": { image: oa_go, tinted: true, pascalName: "Go" },
  "go-filled": { image: oa_go_filled, tinted: true, pascalName: "GoFilled" },
  "graduate": { image: oa_graduate, tinted: true, pascalName: "Graduate" },
  "graduation-cap": { image: oa_graduation_cap, tinted: true, pascalName: "GraduationCap" },
  "grid": { image: oa_grid, tinted: true, pascalName: "Grid" },
  "grid-alt": { image: oa_grid_alt, tinted: true, pascalName: "GridAlt" },
  "group": { image: oa_group, tinted: true, pascalName: "Group" },
  "group-filled": { image: oa_group_filled, tinted: true, pascalName: "GroupFilled" },
  "groups": { image: oa_groups, tinted: true, pascalName: "Groups" },
  "hamburger": { image: oa_hamburger, tinted: true, pascalName: "Hamburger" },
  "hand-back": { image: oa_hand_back, tinted: true, pascalName: "HandBack" },
  "hand-front": { image: oa_hand_front, tinted: true, pascalName: "HandFront" },
  "hand-peace": { image: oa_hand_peace, tinted: true, pascalName: "HandPeace" },
  "hand-raised": { image: oa_hand_raised, tinted: true, pascalName: "HandRaised" },
  "hand-raised-hey": { image: oa_hand_raised_hey, tinted: true, pascalName: "HandRaisedHey" },
  "hand-waving-bye": { image: oa_hand_waving_bye, tinted: true, pascalName: "HandWavingBye" },
  "haptic-feedback": { image: oa_haptic_feedback, tinted: true, pascalName: "HapticFeedback" },
  "headphones": { image: oa_headphones, tinted: true, pascalName: "Headphones" },
  "health": { image: oa_health, tinted: true, pascalName: "Health" },
  "heart": { image: oa_heart, tinted: true, pascalName: "Heart" },
  "heart-filled": { image: oa_heart_filled, tinted: true, pascalName: "HeartFilled" },
  "heart-filled-xs": { image: oa_heart_filled_xs, tinted: true, pascalName: "HeartFilledXs" },
  "heart-xs": { image: oa_heart_xs, tinted: true, pascalName: "HeartXs" },
  "help": { image: oa_help, tinted: true, pascalName: "Help" },
  "history": { image: oa_history, tinted: true, pascalName: "History" },
  "history-off": { image: oa_history_off, tinted: true, pascalName: "HistoryOff" },
  "history-on": { image: oa_history_on, tinted: true, pascalName: "HistoryOn" },
  "home": { image: oa_home, tinted: true, pascalName: "Home" },
  "home-alt": { image: oa_home_alt, tinted: true, pascalName: "HomeAlt" },
  "identity": { image: oa_identity, tinted: true, pascalName: "Identity" },
  "identity-me-secure": { image: oa_identity_me_secure, tinted: true, pascalName: "IdentityMeSecure" },
  "image-caption": { image: oa_image_caption, tinted: true, pascalName: "ImageCaption" },
  "image-square": { image: oa_image_square, tinted: true, pascalName: "ImageSquare" },
  "image-square-picture-library": { image: oa_image_square_picture_library, tinted: true, pascalName: "ImageSquarePictureLibrary" },
  "image-to-text": { image: oa_image_to_text, tinted: true, pascalName: "ImageToText" },
  "image-wide": { image: oa_image_wide, tinted: true, pascalName: "ImageWide" },
  "image-wide-filled": { image: oa_image_wide_filled, tinted: true, pascalName: "ImageWideFilled" },
  "image-wide-picture-library": { image: oa_image_wide_picture_library, tinted: true, pascalName: "ImageWidePictureLibrary" },
  "images": { image: oa_images, tinted: true, pascalName: "Images" },
  "info": { image: oa_info, tinted: true, pascalName: "Info" },
  "info-circle": { image: oa_info_circle, tinted: true, pascalName: "InfoCircle" },
  "inkedin": { image: oa_inkedin, tinted: true, pascalName: "Inkedin" },
  "inpaint": { image: oa_inpaint, tinted: true, pascalName: "Inpaint" },
  "inpaint-respond": { image: oa_inpaint_respond, tinted: true, pascalName: "InpaintRespond" },
  "inspiration": { image: oa_inspiration, tinted: true, pascalName: "Inspiration" },
  "inspiration-filled": { image: oa_inspiration_filled, tinted: true, pascalName: "InspirationFilled" },
  "instagram": { image: oa_instagram, tinted: true, pascalName: "Instagram" },
  "interactiv": { image: oa_interactiv, tinted: true, pascalName: "Interactiv" },
  "internal-knowledge": { image: oa_internal_knowledge, tinted: true, pascalName: "InternalKnowledge" },
  "internal-knowledge-optimized-for-circle": { image: oa_internal_knowledge_optimized_for_circle, tinted: true, pascalName: "InternalKnowledgeOptimizedForCircle" },
  "invoice": { image: oa_invoice, tinted: true, pascalName: "Invoice" },
  "io": { image: oa_io, tinted: true, pascalName: "Io" },
  "jira": { image: oa_jira, tinted: false, pascalName: "Jira" },
  "jump-to-caption": { image: oa_jump_to_caption, tinted: true, pascalName: "JumpToCaption" },
  "kettlebell": { image: oa_kettlebell, tinted: true, pascalName: "Kettlebell" },
  "key": { image: oa_key, tinted: true, pascalName: "Key" },
  "keyboard": { image: oa_keyboard, tinted: true, pascalName: "Keyboard" },
  "keyboard-shortcut": { image: oa_keyboard_shortcut, tinted: true, pascalName: "KeyboardShortcut" },
  "lab": { image: oa_lab, tinted: true, pascalName: "Lab" },
  "language": { image: oa_language, tinted: true, pascalName: "Language" },
  "latency": { image: oa_latency, tinted: true, pascalName: "Latency" },
  "lifesaver": { image: oa_lifesaver, tinted: true, pascalName: "Lifesaver" },
  "light-mode": { image: oa_light_mode, tinted: true, pascalName: "LightMode" },
  "lightbulb": { image: oa_lightbulb, tinted: true, pascalName: "Lightbulb" },
  "lightbulb20": { image: oa_lightbulb20, tinted: true, pascalName: "Lightbulb20" },
  "lightbulb22": { image: oa_lightbulb22, tinted: true, pascalName: "Lightbulb22" },
  "lightbulb22-filled": { image: oa_lightbulb22_filled, tinted: true, pascalName: "Lightbulb22Filled" },
  "lightbulb-glow": { image: oa_lightbulb_glow, tinted: true, pascalName: "LightbulbGlow" },
  "linear": { image: oa_linear, tinted: false, pascalName: "Linear" },
  "link": { image: oa_link, tinted: true, pascalName: "Link" },
  "link-disabled-bold": { image: oa_link_disabled_bold, tinted: true, pascalName: "LinkDisabledBold" },
  "link-external-website": { image: oa_link_external_website, tinted: true, pascalName: "LinkExternalWebsite" },
  "local-services": { image: oa_local_services, tinted: true, pascalName: "LocalServices" },
  "lock": { image: oa_lock, tinted: true, pascalName: "Lock" },
  "lock-key-hole": { image: oa_lock_key_hole, tinted: true, pascalName: "LockKeyHole" },
  "logout": { image: oa_logout, tinted: true, pascalName: "Logout" },
  "loop": { image: oa_loop, tinted: true, pascalName: "Loop" },
  "loop-long": { image: oa_loop_long, tinted: true, pascalName: "LoopLong" },
  "loop-normal": { image: oa_loop_normal, tinted: true, pascalName: "LoopNormal" },
  "loop-short": { image: oa_loop_short, tinted: true, pascalName: "LoopShort" },
  "loop-xs": { image: oa_loop_xs, tinted: true, pascalName: "LoopXs" },
  "lotus": { image: oa_lotus, tinted: true, pascalName: "Lotus" },
  "love": { image: oa_love, tinted: true, pascalName: "Love" },
  "magnifying-glass-search": { image: oa_magnifying_glass_search, tinted: true, pascalName: "MagnifyingGlassSearch" },
  "magnifying-glass-sm-search": { image: oa_magnifying_glass_sm_search, tinted: true, pascalName: "MagnifyingGlassSmSearch" },
  "mail": { image: oa_mail, tinted: true, pascalName: "Mail" },
  "manage-history": { image: oa_manage_history, tinted: true, pascalName: "ManageHistory" },
  "map-pin": { image: oa_map_pin, tinted: true, pascalName: "MapPin" },
  "maps": { image: oa_maps, tinted: true, pascalName: "Maps" },
  "maps-address": { image: oa_maps_address, tinted: true, pascalName: "MapsAddress" },
  "maps-directions": { image: oa_maps_directions, tinted: true, pascalName: "MapsDirections" },
  "marker-code": { image: oa_marker_code, tinted: true, pascalName: "MarkerCode" },
  "marker-data": { image: oa_marker_data, tinted: true, pascalName: "MarkerData" },
  "marker-multiple": { image: oa_marker_multiple, tinted: true, pascalName: "MarkerMultiple" },
  "marker-quote": { image: oa_marker_quote, tinted: true, pascalName: "MarkerQuote" },
  "mcp": { image: oa_mcp, tinted: false, pascalName: "Mcp" },
  "members": { image: oa_members, tinted: true, pascalName: "Members" },
  "members-filled": { image: oa_members_filled, tinted: true, pascalName: "MembersFilled" },
  "memory-filled-sm": { image: oa_memory_filled_sm, tinted: true, pascalName: "MemoryFilledSm" },
  "memory-off-remember": { image: oa_memory_off_remember, tinted: true, pascalName: "MemoryOffRemember" },
  "memory-on-remember": { image: oa_memory_on_remember, tinted: true, pascalName: "MemoryOnRemember" },
  "memory-write-sm": { image: oa_memory_write_sm, tinted: true, pascalName: "MemoryWriteSm" },
  "menu": { image: oa_menu, tinted: true, pascalName: "Menu" },
  "menu-inverted": { image: oa_menu_inverted, tinted: true, pascalName: "MenuInverted" },
  "menu-sidebar": { image: oa_menu_sidebar, tinted: true, pascalName: "MenuSidebar" },
  "menubar": { image: oa_menubar, tinted: true, pascalName: "Menubar" },
  "messaging": { image: oa_messaging, tinted: true, pascalName: "Messaging" },
  "mic": { image: oa_mic, tinted: true, pascalName: "Mic" },
  "mic-filled": { image: oa_mic_filled, tinted: true, pascalName: "MicFilled" },
  "mic-filled-off": { image: oa_mic_filled_off, tinted: true, pascalName: "MicFilledOff" },
  "mic-lg-dictate": { image: oa_mic_lg_dictate, tinted: true, pascalName: "MicLgDictate" },
  "mic-off": { image: oa_mic_off, tinted: true, pascalName: "MicOff" },
  "minimize-down": { image: oa_minimize_down, tinted: true, pascalName: "MinimizeDown" },
  "minimize-left": { image: oa_minimize_left, tinted: true, pascalName: "MinimizeLeft" },
  "minimize-right": { image: oa_minimize_right, tinted: true, pascalName: "MinimizeRight" },
  "minimize-top": { image: oa_minimize_top, tinted: true, pascalName: "MinimizeTop" },
  "minus": { image: oa_minus, tinted: true, pascalName: "Minus" },
  "minus-circle": { image: oa_minus_circle, tinted: true, pascalName: "MinusCircle" },
  "minus-circle-filled": { image: oa_minus_circle_filled, tinted: true, pascalName: "MinusCircleFilled" },
  "mobile": { image: oa_mobile, tinted: true, pascalName: "Mobile" },
  "moon": { image: oa_moon, tinted: true, pascalName: "Moon" },
  "moon-sun-system": { image: oa_moon_sun_system, tinted: true, pascalName: "MoonSunSystem" },
  "more-circle-menu-dots": { image: oa_more_circle_menu_dots, tinted: true, pascalName: "MoreCircleMenuDots" },
  "music": { image: oa_music, tinted: true, pascalName: "Music" },
  "my-gpt-profile-me": { image: oa_my_gpt_profile_me, tinted: true, pascalName: "MyGptProfileMe" },
  "name": { image: oa_name, tinted: true, pascalName: "Name" },
  "news-paper": { image: oa_news_paper, tinted: true, pascalName: "NewsPaper" },
  "no-training": { image: oa_no_training, tinted: true, pascalName: "NoTraining" },
  "nodes": { image: oa_nodes, tinted: true, pascalName: "Nodes" },
  "notebook": { image: oa_notebook, tinted: true, pascalName: "Notebook" },
  "notebook-check": { image: oa_notebook_check, tinted: true, pascalName: "NotebookCheck" },
  "notebook-narrow": { image: oa_notebook_narrow, tinted: true, pascalName: "NotebookNarrow" },
  "notebook-pencil": { image: oa_notebook_pencil, tinted: true, pascalName: "NotebookPencil" },
  "notepad": { image: oa_notepad, tinted: true, pascalName: "Notepad" },
  "notification-bell": { image: oa_notification_bell, tinted: true, pascalName: "NotificationBell" },
  "notification-off-bell": { image: oa_notification_off_bell, tinted: true, pascalName: "NotificationOffBell" },
  "number": { image: oa_number, tinted: true, pascalName: "Number" },
  "object-icon": { image: oa_object_icon, tinted: true, pascalName: "ObjectIcon" },
  "on": { image: oa_on, tinted: true, pascalName: "On" },
  "open-left": { image: oa_open_left, tinted: true, pascalName: "OpenLeft" },
  "open-right": { image: oa_open_right, tinted: true, pascalName: "OpenRight" },
  "openai-logo-bold": { image: oa_openai_logo_bold, tinted: true, pascalName: "OpenaiLogoBold" },
  "openai-logo-bold-bounding-box": { image: oa_openai_logo_bold_bounding_box, tinted: true, pascalName: "OpenaiLogoBoldBoundingBox" },
  "openai-logo-regular": { image: oa_openai_logo_regular, tinted: true, pascalName: "OpenaiLogoRegular" },
  "openai-logo-regular-bounding-box": { image: oa_openai_logo_regular_bounding_box, tinted: true, pascalName: "OpenaiLogoRegularBoundingBox" },
  "openai-logo-webapp-variable480": { image: oa_openai_logo_webapp_variable480, tinted: true, pascalName: "OpenaiLogoWebappVariable480" },
  "operator": { image: oa_operator, tinted: true, pascalName: "Operator" },
  "order": { image: oa_order, tinted: true, pascalName: "Order" },
  "page-blank": { image: oa_page_blank, tinted: true, pascalName: "PageBlank" },
  "paid": { image: oa_paid, tinted: true, pascalName: "Paid" },
  "paperclip": { image: oa_paperclip, tinted: true, pascalName: "Paperclip" },
  "paperclip-attach": { image: oa_paperclip_attach, tinted: true, pascalName: "PaperclipAttach" },
  "parent-control": { image: oa_parent_control, tinted: true, pascalName: "ParentControl" },
  "pasted-text": { image: oa_pasted_text, tinted: true, pascalName: "PastedText" },
  "pause": { image: oa_pause, tinted: true, pascalName: "Pause" },
  "pause-circle": { image: oa_pause_circle, tinted: true, pascalName: "PauseCircle" },
  "pause-circle-filled": { image: oa_pause_circle_filled, tinted: true, pascalName: "PauseCircleFilled" },
  "pause-outline": { image: oa_pause_outline, tinted: true, pascalName: "PauseOutline" },
  "pause-sm": { image: oa_pause_sm, tinted: true, pascalName: "PauseSm" },
  "paw": { image: oa_paw, tinted: true, pascalName: "Paw" },
  "pencil": { image: oa_pencil, tinted: true, pascalName: "Pencil" },
  "pencil-sparkle": { image: oa_pencil_sparkle, tinted: true, pascalName: "PencilSparkle" },
  "pencil-square": { image: oa_pencil_square, tinted: true, pascalName: "PencilSquare" },
  "pens": { image: oa_pens, tinted: true, pascalName: "Pens" },
  "phone": { image: oa_phone, tinted: true, pascalName: "Phone" },
  "phone-missed": { image: oa_phone_missed, tinted: true, pascalName: "PhoneMissed" },
  "phone-ring": { image: oa_phone_ring, tinted: true, pascalName: "PhoneRing" },
  "phone-waves": { image: oa_phone_waves, tinted: true, pascalName: "PhoneWaves" },
  "picture-in-picture": { image: oa_picture_in_picture, tinted: true, pascalName: "PictureInPicture" },
  "pin": { image: oa_pin, tinted: true, pascalName: "Pin" },
  "pin-filled": { image: oa_pin_filled, tinted: true, pascalName: "PinFilled" },
  "pin-window": { image: oa_pin_window, tinted: true, pascalName: "PinWindow" },
  "plane": { image: oa_plane, tinted: true, pascalName: "Plane" },
  "plant-desk": { image: oa_plant_desk, tinted: true, pascalName: "PlantDesk" },
  "play": { image: oa_play, tinted: true, pascalName: "Play" },
  "play-circle": { image: oa_play_circle, tinted: true, pascalName: "PlayCircle" },
  "play-circle-filled": { image: oa_play_circle_filled, tinted: true, pascalName: "PlayCircleFilled" },
  "play-outline": { image: oa_play_outline, tinted: true, pascalName: "PlayOutline" },
  "play-sm": { image: oa_play_sm, tinted: true, pascalName: "PlaySm" },
  "play-triangle": { image: oa_play_triangle, tinted: true, pascalName: "PlayTriangle" },
  "playground": { image: oa_playground, tinted: true, pascalName: "Playground" },
  "plugin": { image: oa_plugin, tinted: true, pascalName: "Plugin" },
  "plugin-puzzle": { image: oa_plugin_puzzle, tinted: true, pascalName: "PluginPuzzle" },
  "plus": { image: oa_plus, tinted: true, pascalName: "Plus" },
  "plus14px": { image: oa_plus14px, tinted: true, pascalName: "Plus14px" },
  "plus-circle": { image: oa_plus_circle, tinted: true, pascalName: "PlusCircle" },
  "plus-circle-add": { image: oa_plus_circle_add, tinted: true, pascalName: "PlusCircleAdd" },
  "plus-circle-filled": { image: oa_plus_circle_filled, tinted: true, pascalName: "PlusCircleFilled" },
  "plus-composer": { image: oa_plus_composer, tinted: true, pascalName: "PlusComposer" },
  "plus-filled": { image: oa_plus_filled, tinted: true, pascalName: "PlusFilled" },
  "plus-lg": { image: oa_plus_lg, tinted: true, pascalName: "PlusLg" },
  "plus-lg18px-add": { image: oa_plus_lg18px_add, tinted: true, pascalName: "PlusLg18pxAdd" },
  "plus-sm12px": { image: oa_plus_sm12px, tinted: true, pascalName: "PlusSm12px" },
  "plus-square-add": { image: oa_plus_square_add, tinted: true, pascalName: "PlusSquareAdd" },
  "pop-out-window": { image: oa_pop_out_window, tinted: true, pascalName: "PopOutWindow" },
  "preset-default": { image: oa_preset_default, tinted: true, pascalName: "PresetDefault" },
  "preset-selected": { image: oa_preset_selected, tinted: true, pascalName: "PresetSelected" },
  "privacy-intern": { image: oa_privacy_intern, tinted: true, pascalName: "PrivacyIntern" },
  "pro-diamond": { image: oa_pro_diamond, tinted: true, pascalName: "ProDiamond" },
  "pro-filled-diamond": { image: oa_pro_filled_diamond, tinted: true, pascalName: "ProFilledDiamond" },
  "product-tag": { image: oa_product_tag, tinted: true, pascalName: "ProductTag" },
  "pull-request-closed": { image: oa_pull_request_closed, tinted: true, pascalName: "PullRequestClosed" },
  "pull-request-draft": { image: oa_pull_request_draft, tinted: true, pascalName: "PullRequestDraft" },
  "pull-request-merged": { image: oa_pull_request_merged, tinted: true, pascalName: "PullRequestMerged" },
  "pull-request-open": { image: oa_pull_request_open, tinted: true, pascalName: "PullRequestOpen" },
  "pulse": { image: oa_pulse, tinted: true, pascalName: "Pulse" },
  "question": { image: oa_question, tinted: true, pascalName: "Question" },
  "question-mark": { image: oa_question_mark, tinted: true, pascalName: "QuestionMark" },
  "question-mark-circle": { image: oa_question_mark_circle, tinted: true, pascalName: "QuestionMarkCircle" },
  "quick-start": { image: oa_quick_start, tinted: true, pascalName: "QuickStart" },
  "quote": { image: oa_quote, tinted: true, pascalName: "Quote" },
  "quote-reply-filled-quote-xs": { image: oa_quote_reply_filled_quote_xs, tinted: true, pascalName: "QuoteReplyFilledQuoteXs" },
  "radio-selected": { image: oa_radio_selected, tinted: true, pascalName: "RadioSelected" },
  "reading-level": { image: oa_reading_level, tinted: true, pascalName: "ReadingLevel" },
  "record": { image: oa_record, tinted: true, pascalName: "Record" },
  "regenerate": { image: oa_regenerate, tinted: true, pascalName: "Regenerate" },
  "regenerate-off": { image: oa_regenerate_off, tinted: true, pascalName: "RegenerateOff" },
  "regenerate-star": { image: oa_regenerate_star, tinted: true, pascalName: "RegenerateStar" },
  "reload": { image: oa_reload, tinted: true, pascalName: "Reload" },
  "remix-mild": { image: oa_remix_mild, tinted: true, pascalName: "RemixMild" },
  "remix-mild-xs": { image: oa_remix_mild_xs, tinted: true, pascalName: "RemixMildXs" },
  "remix-strong": { image: oa_remix_strong, tinted: true, pascalName: "RemixStrong" },
  "remix-subtle": { image: oa_remix_subtle, tinted: true, pascalName: "RemixSubtle" },
  "remove-forever-permanently": { image: oa_remove_forever_permanently, tinted: true, pascalName: "RemoveForeverPermanently" },
  "remove-red-eye": { image: oa_remove_red_eye, tinted: true, pascalName: "RemoveRedEye" },
  "reply": { image: oa_reply, tinted: true, pascalName: "Reply" },
  "report": { image: oa_report, tinted: true, pascalName: "Report" },
  "resend": { image: oa_resend, tinted: true, pascalName: "Resend" },
  "reset-chat": { image: oa_reset_chat, tinted: true, pascalName: "ResetChat" },
  "resolution1080p": { image: oa_resolution1080p, tinted: true, pascalName: "Resolution1080p" },
  "resolution360p": { image: oa_resolution360p, tinted: true, pascalName: "Resolution360p" },
  "resolution480p": { image: oa_resolution480p, tinted: true, pascalName: "Resolution480p" },
  "resolution720p": { image: oa_resolution720p, tinted: true, pascalName: "Resolution720p" },
  "restore-untrash": { image: oa_restore_untrash, tinted: true, pascalName: "RestoreUntrash" },
  "rewind": { image: oa_rewind, tinted: true, pascalName: "Rewind" },
  "robot": { image: oa_robot, tinted: true, pascalName: "Robot" },
  "robot-head": { image: oa_robot_head, tinted: true, pascalName: "RobotHead" },
  "robot-head-sad": { image: oa_robot_head_sad, tinted: true, pascalName: "RobotHeadSad" },
  "saved-filled-xs": { image: oa_saved_filled_xs, tinted: true, pascalName: "SavedFilledXs" },
  "saved-xs": { image: oa_saved_xs, tinted: true, pascalName: "SavedXs" },
  "scales": { image: oa_scales, tinted: true, pascalName: "Scales" },
  "scissor": { image: oa_scissor, tinted: true, pascalName: "Scissor" },
  "scissor-xs": { image: oa_scissor_xs, tinted: true, pascalName: "ScissorXs" },
  "screen-position": { image: oa_screen_position, tinted: true, pascalName: "ScreenPosition" },
  "search": { image: oa_search, tinted: true, pascalName: "Search" },
  "search-connector": { image: oa_search_connector, tinted: true, pascalName: "SearchConnector" },
  "search-feed": { image: oa_search_feed, tinted: true, pascalName: "SearchFeed" },
  "search-xs": { image: oa_search_xs, tinted: true, pascalName: "SearchXs" },
  "select-text": { image: oa_select_text, tinted: true, pascalName: "SelectText" },
  "settings": { image: oa_settings, tinted: true, pascalName: "Settings" },
  "settings-circle": { image: oa_settings_circle, tinted: true, pascalName: "SettingsCircle" },
  "settings-cog": { image: oa_settings_cog, tinted: true, pascalName: "SettingsCog" },
  "settings-slider": { image: oa_settings_slider, tinted: true, pascalName: "SettingsSlider" },
  "settings-wrench": { image: oa_settings_wrench, tinted: true, pascalName: "SettingsWrench" },
  "share": { image: oa_share, tinted: true, pascalName: "Share" },
  "share-chat": { image: oa_share_chat, tinted: true, pascalName: "ShareChat" },
  "share-screen": { image: oa_share_screen, tinted: true, pascalName: "ShareScreen" },
  "share-screen-filled": { image: oa_share_screen_filled, tinted: true, pascalName: "ShareScreenFilled" },
  "share-screen-off": { image: oa_share_screen_off, tinted: true, pascalName: "ShareScreenOff" },
  "share-screen-off-filled": { image: oa_share_screen_off_filled, tinted: true, pascalName: "ShareScreenOffFilled" },
  "shield-check": { image: oa_shield_check, tinted: true, pascalName: "ShieldCheck" },
  "shield-key": { image: oa_shield_key, tinted: true, pascalName: "ShieldKey" },
  "shield-lock": { image: oa_shield_lock, tinted: true, pascalName: "ShieldLock" },
  "shield-person": { image: oa_shield_person, tinted: true, pascalName: "ShieldPerson" },
  "shopping-bag": { image: oa_shopping_bag, tinted: true, pascalName: "ShoppingBag" },
  "shortcuts": { image: oa_shortcuts, tinted: true, pascalName: "Shortcuts" },
  "shuffle": { image: oa_shuffle, tinted: true, pascalName: "Shuffle" },
  "sidebar": { image: oa_sidebar, tinted: true, pascalName: "Sidebar" },
  "sidebar-collapse-left": { image: oa_sidebar_collapse_left, tinted: true, pascalName: "SidebarCollapseLeft" },
  "sidebar-collapse-right": { image: oa_sidebar_collapse_right, tinted: true, pascalName: "SidebarCollapseRight" },
  "sidebar-floating-left": { image: oa_sidebar_floating_left, tinted: true, pascalName: "SidebarFloatingLeft" },
  "sidebar-floating-open-left": { image: oa_sidebar_floating_open_left, tinted: true, pascalName: "SidebarFloatingOpenLeft" },
  "sidebar-floating-open-right": { image: oa_sidebar_floating_open_right, tinted: true, pascalName: "SidebarFloatingOpenRight" },
  "sidebar-floating-right": { image: oa_sidebar_floating_right, tinted: true, pascalName: "SidebarFloatingRight" },
  "sidebar-left": { image: oa_sidebar_left, tinted: true, pascalName: "SidebarLeft" },
  "sidebar-menu-mobile": { image: oa_sidebar_menu_mobile, tinted: true, pascalName: "SidebarMenuMobile" },
  "sidebar-menu-mobile-badge-cutout": { image: oa_sidebar_menu_mobile_badge_cutout, tinted: false, pascalName: "SidebarMenuMobileBadgeCutout" },
  "sidebar-open-left": { image: oa_sidebar_open_left, tinted: true, pascalName: "SidebarOpenLeft" },
  "sidebar-open-left-alt": { image: oa_sidebar_open_left_alt, tinted: true, pascalName: "SidebarOpenLeftAlt" },
  "sidebar-open-right": { image: oa_sidebar_open_right, tinted: true, pascalName: "SidebarOpenRight" },
  "sidebar-open-right-alt": { image: oa_sidebar_open_right_alt, tinted: true, pascalName: "SidebarOpenRightAlt" },
  "sidebar-right": { image: oa_sidebar_right, tinted: true, pascalName: "SidebarRight" },
  "simple-relax": { image: oa_simple_relax, tinted: true, pascalName: "SimpleRelax" },
  "simple-sad": { image: oa_simple_sad, tinted: true, pascalName: "SimpleSad" },
  "simple-smile": { image: oa_simple_smile, tinted: true, pascalName: "SimpleSmile" },
  "skip": { image: oa_skip, tinted: true, pascalName: "Skip" },
  "sleep": { image: oa_sleep, tinted: true, pascalName: "Sleep" },
  "snapchat": { image: oa_snapchat, tinted: true, pascalName: "Snapchat" },
  "snorkle": { image: oa_snorkle, tinted: true, pascalName: "Snorkle" },
  "snowflake": { image: oa_snowflake, tinted: true, pascalName: "Snowflake" },
  "sora-basic-popcorn": { image: oa_sora_basic_popcorn, tinted: true, pascalName: "SoraBasicPopcorn" },
  "sora-pro-director": { image: oa_sora_pro_director, tinted: true, pascalName: "SoraProDirector" },
  "sound-off-simple-mute": { image: oa_sound_off_simple_mute, tinted: true, pascalName: "SoundOffSimpleMute" },
  "sound-off-speaker": { image: oa_sound_off_speaker, tinted: true, pascalName: "SoundOffSpeaker" },
  "sound-on-read-out-loud-speaker": { image: oa_sound_on_read_out_loud_speaker, tinted: true, pascalName: "SoundOnReadOutLoudSpeaker" },
  "sparkle": { image: oa_sparkle, tinted: true, pascalName: "Sparkle" },
  "sparkle-double": { image: oa_sparkle_double, tinted: true, pascalName: "SparkleDouble" },
  "sparkle-filled-plus": { image: oa_sparkle_filled_plus, tinted: true, pascalName: "SparkleFilledPlus" },
  "sparkle-plus": { image: oa_sparkle_plus, tinted: true, pascalName: "SparklePlus" },
  "sparkles": { image: oa_sparkles, tinted: true, pascalName: "Sparkles" },
  "sparkles-filled": { image: oa_sparkles_filled, tinted: true, pascalName: "SparklesFilled" },
  "speak": { image: oa_speak, tinted: true, pascalName: "Speak" },
  "speech-to-text": { image: oa_speech_to_text, tinted: true, pascalName: "SpeechToText" },
  "speed": { image: oa_speed, tinted: true, pascalName: "Speed" },
  "speedometer-latency-speed": { image: oa_speedometer_latency_speed, tinted: true, pascalName: "SpeedometerLatencySpeed" },
  "spelling": { image: oa_spelling, tinted: true, pascalName: "Spelling" },
  "spin": { image: oa_spin, tinted: true, pascalName: "Spin" },
  "square-check-checkbox-checked": { image: oa_square_check_checkbox_checked, tinted: true, pascalName: "SquareCheckCheckboxChecked" },
  "square-check-filled-checkbox-checked-filled": { image: oa_square_check_filled_checkbox_checked_filled, tinted: true, pascalName: "SquareCheckFilledCheckboxCheckedFilled" },
  "square-checkbox-unchecked": { image: oa_square_checkbox_unchecked, tinted: true, pascalName: "SquareCheckboxUnchecked" },
  "square-code": { image: oa_square_code, tinted: true, pascalName: "SquareCode" },
  "square-filled-table-legend": { image: oa_square_filled_table_legend, tinted: true, pascalName: "SquareFilledTableLegend" },
  "square-image": { image: oa_square_image, tinted: true, pascalName: "SquareImage" },
  "square-plus": { image: oa_square_plus, tinted: true, pascalName: "SquarePlus" },
  "square-plus-alt": { image: oa_square_plus_alt, tinted: true, pascalName: "SquarePlusAlt" },
  "square-table-legend": { image: oa_square_table_legend, tinted: true, pascalName: "SquareTableLegend" },
  "square-text": { image: oa_square_text, tinted: true, pascalName: "SquareText" },
  "stack": { image: oa_stack, tinted: true, pascalName: "Stack" },
  "star": { image: oa_star, tinted: true, pascalName: "Star" },
  "star-filled": { image: oa_star_filled, tinted: true, pascalName: "StarFilled" },
  "start-stroke-md": { image: oa_start_stroke_md, tinted: true, pascalName: "StartStrokeMd" },
  "status": { image: oa_status, tinted: true, pascalName: "Status" },
  "stethoscope": { image: oa_stethoscope, tinted: true, pascalName: "Stethoscope" },
  "sticky-note": { image: oa_sticky_note, tinted: true, pascalName: "StickyNote" },
  "stop": { image: oa_stop, tinted: true, pascalName: "Stop" },
  "stop-circle": { image: oa_stop_circle, tinted: true, pascalName: "StopCircle" },
  "stop-circle-filled": { image: oa_stop_circle_filled, tinted: true, pascalName: "StopCircleFilled" },
  "stop-outline": { image: oa_stop_outline, tinted: true, pascalName: "StopOutline" },
  "stop-sm": { image: oa_stop_sm, tinted: true, pascalName: "StopSm" },
  "stop-stroke-md": { image: oa_stop_stroke_md, tinted: true, pascalName: "StopStrokeMd" },
  "stopwatch": { image: oa_stopwatch, tinted: true, pascalName: "Stopwatch" },
  "storage": { image: oa_storage, tinted: true, pascalName: "Storage" },
  "storyboard": { image: oa_storyboard, tinted: true, pascalName: "Storyboard" },
  "string": { image: oa_string, tinted: true, pascalName: "String" },
  "studio": { image: oa_studio, tinted: true, pascalName: "Studio" },
  "stuff": { image: oa_stuff, tinted: true, pascalName: "Stuff" },
  "stuff-tools": { image: oa_stuff_tools, tinted: true, pascalName: "StuffTools" },
  "subscription-plan": { image: oa_subscription_plan, tinted: true, pascalName: "SubscriptionPlan" },
  "suggest-edit": { image: oa_suggest_edit, tinted: true, pascalName: "SuggestEdit" },
  "suitcase": { image: oa_suitcase, tinted: true, pascalName: "Suitcase" },
  "suitcase-filled-work-business": { image: oa_suitcase_filled_work_business, tinted: true, pascalName: "SuitcaseFilledWorkBusiness" },
  "suitcase-work-business": { image: oa_suitcase_work_business, tinted: true, pascalName: "SuitcaseWorkBusiness" },
  "sun": { image: oa_sun, tinted: true, pascalName: "Sun" },
  "system-mode": { image: oa_system_mode, tinted: true, pascalName: "SystemMode" },
  "t-bone-raw": { image: oa_t_bone_raw, tinted: true, pascalName: "TBoneRaw" },
  "table-cell-filled": { image: oa_table_cell_filled, tinted: true, pascalName: "TableCellFilled" },
  "table-cells-filled": { image: oa_table_cells_filled, tinted: true, pascalName: "TableCellsFilled" },
  "table-column-filled": { image: oa_table_column_filled, tinted: true, pascalName: "TableColumnFilled" },
  "table-filled": { image: oa_table_filled, tinted: true, pascalName: "TableFilled" },
  "table-row-filled": { image: oa_table_row_filled, tinted: true, pascalName: "TableRowFilled" },
  "tag": { image: oa_tag, tinted: true, pascalName: "Tag" },
  "tap": { image: oa_tap, tinted: true, pascalName: "Tap" },
  "tasks": { image: oa_tasks, tinted: true, pascalName: "Tasks" },
  "telescope": { image: oa_telescope, tinted: true, pascalName: "Telescope" },
  "terminal": { image: oa_terminal, tinted: true, pascalName: "Terminal" },
  "terminal-lg": { image: oa_terminal_lg, tinted: true, pascalName: "TerminalLg" },
  "terms": { image: oa_terms, tinted: true, pascalName: "Terms" },
  "text": { image: oa_text, tinted: true, pascalName: "Text" },
  "text-longer": { image: oa_text_longer, tinted: true, pascalName: "TextLonger" },
  "text-prompt": { image: oa_text_prompt, tinted: true, pascalName: "TextPrompt" },
  "text-shorter": { image: oa_text_shorter, tinted: true, pascalName: "TextShorter" },
  "text-shorter-concise": { image: oa_text_shorter_concise, tinted: true, pascalName: "TextShorterConcise" },
  "text-to-speech": { image: oa_text_to_speech, tinted: true, pascalName: "TextToSpeech" },
  "thumb-down": { image: oa_thumb_down, tinted: true, pascalName: "ThumbDown" },
  "thumb-down-filled": { image: oa_thumb_down_filled, tinted: true, pascalName: "ThumbDownFilled" },
  "thumb-mixed": { image: oa_thumb_mixed, tinted: true, pascalName: "ThumbMixed" },
  "thumb-up": { image: oa_thumb_up, tinted: true, pascalName: "ThumbUp" },
  "thumb-up-filled": { image: oa_thumb_up_filled, tinted: true, pascalName: "ThumbUpFilled" },
  "thumbnail-large": { image: oa_thumbnail_large, tinted: true, pascalName: "ThumbnailLarge" },
  "thumbnail-medium": { image: oa_thumbnail_medium, tinted: true, pascalName: "ThumbnailMedium" },
  "thumbnail-small": { image: oa_thumbnail_small, tinted: true, pascalName: "ThumbnailSmall" },
  "thumbs": { image: oa_thumbs, tinted: true, pascalName: "Thumbs" },
  "tiktok": { image: oa_tiktok, tinted: true, pascalName: "Tiktok" },
  "timer": { image: oa_timer, tinted: true, pascalName: "Timer" },
  "tools": { image: oa_tools, tinted: true, pascalName: "Tools" },
  "tools-skills": { image: oa_tools_skills, tinted: true, pascalName: "ToolsSkills" },
  "translate": { image: oa_translate, tinted: true, pascalName: "Translate" },
  "trash": { image: oa_trash, tinted: true, pascalName: "Trash" },
  "trash-remove": { image: oa_trash_remove, tinted: true, pascalName: "TrashRemove" },
  "trending": { image: oa_trending, tinted: true, pascalName: "Trending" },
  "triangle-exclamation-error-warning": { image: oa_triangle_exclamation_error_warning, tinted: true, pascalName: "TriangleExclamationErrorWarning" },
  "triangle-exclamation-filled-error-warning": { image: oa_triangle_exclamation_filled_error_warning, tinted: true, pascalName: "TriangleExclamationFilledErrorWarning" },
  "trophy-top": { image: oa_trophy_top, tinted: true, pascalName: "TrophyTop" },
  "tuning-fork": { image: oa_tuning_fork, tinted: true, pascalName: "TuningFork" },
  "unarchive": { image: oa_unarchive, tinted: true, pascalName: "Unarchive" },
  "undo": { image: oa_undo, tinted: true, pascalName: "Undo" },
  "unlink": { image: oa_unlink, tinted: true, pascalName: "Unlink" },
  "unpin": { image: oa_unpin, tinted: true, pascalName: "Unpin" },
  "upgrade": { image: oa_upgrade, tinted: true, pascalName: "Upgrade" },
  "upgrade-plan": { image: oa_upgrade_plan, tinted: true, pascalName: "UpgradePlan" },
  "upload-documents": { image: oa_upload_documents, tinted: true, pascalName: "UploadDocuments" },
  "upscale": { image: oa_upscale, tinted: true, pascalName: "Upscale" },
  "upscale-xs": { image: oa_upscale_xs, tinted: true, pascalName: "UpscaleXs" },
  "usage": { image: oa_usage, tinted: true, pascalName: "Usage" },
  "user": { image: oa_user, tinted: true, pascalName: "User" },
  "user-add": { image: oa_user_add, tinted: true, pascalName: "UserAdd" },
  "user-gpts": { image: oa_user_gpts, tinted: true, pascalName: "UserGpts" },
  "user-heart": { image: oa_user_heart, tinted: true, pascalName: "UserHeart" },
  "user-lock": { image: oa_user_lock, tinted: true, pascalName: "UserLock" },
  "user-voice": { image: oa_user_voice, tinted: true, pascalName: "UserVoice" },
  "users": { image: oa_users, tinted: true, pascalName: "Users" },
  "variation2v2": { image: oa_variation2v2, tinted: true, pascalName: "Variation2v2" },
  "variation-v21": { image: oa_variation_v21, tinted: true, pascalName: "VariationV21" },
  "variation-v31": { image: oa_variation_v31, tinted: true, pascalName: "VariationV31" },
  "variation-v32": { image: oa_variation_v32, tinted: true, pascalName: "VariationV32" },
  "variation-v33": { image: oa_variation_v33, tinted: true, pascalName: "VariationV33" },
  "variation-v41": { image: oa_variation_v41, tinted: true, pascalName: "VariationV41" },
  "variation-v42": { image: oa_variation_v42, tinted: true, pascalName: "VariationV42" },
  "variation-v43": { image: oa_variation_v43, tinted: true, pascalName: "VariationV43" },
  "variation-v44": { image: oa_variation_v44, tinted: true, pascalName: "VariationV44" },
  "versions-v1": { image: oa_versions_v1, tinted: true, pascalName: "VersionsV1" },
  "video": { image: oa_video, tinted: true, pascalName: "Video" },
  "video-caption": { image: oa_video_caption, tinted: true, pascalName: "VideoCaption" },
  "video-filled": { image: oa_video_filled, tinted: true, pascalName: "VideoFilled" },
  "video-filled-off": { image: oa_video_filled_off, tinted: true, pascalName: "VideoFilledOff" },
  "video-grid": { image: oa_video_grid, tinted: true, pascalName: "VideoGrid" },
  "video-list": { image: oa_video_list, tinted: true, pascalName: "VideoList" },
  "video-to-text": { image: oa_video_to_text, tinted: true, pascalName: "VideoToText" },
  "videos": { image: oa_videos, tinted: true, pascalName: "Videos" },
  "voice": { image: oa_voice, tinted: true, pascalName: "Voice" },
  "voice4-bars": { image: oa_voice4_bars, tinted: true, pascalName: "Voice4Bars" },
  "voice5-bars-soundwave": { image: oa_voice5_bars_soundwave, tinted: true, pascalName: "Voice5BarsSoundwave" },
  "voice-bold": { image: oa_voice_bold, tinted: true, pascalName: "VoiceBold" },
  "voice-input-area-mobile-filled-voice-xs": { image: oa_voice_input_area_mobile_filled_voice_xs, tinted: true, pascalName: "VoiceInputAreaMobileFilledVoiceXs" },
  "voice-light": { image: oa_voice_light, tinted: true, pascalName: "VoiceLight" },
  "warning": { image: oa_warning, tinted: true, pascalName: "Warning" },
  "warning-filled-wrap-centered-for-circle": { image: oa_warning_filled_wrap_centered_for_circle, tinted: true, pascalName: "WarningFilledWrapCenteredForCircle" },
  "warning-wrap-centered-for-circle": { image: oa_warning_wrap_centered_for_circle, tinted: true, pascalName: "WarningWrapCenteredForCircle" },
  "wave": { image: oa_wave, tinted: true, pascalName: "Wave" },
  "website-network": { image: oa_website_network, tinted: true, pascalName: "WebsiteNetwork" },
  "wechat": { image: oa_wechat, tinted: true, pascalName: "Wechat" },
  "whatsapp": { image: oa_whatsapp, tinted: true, pascalName: "Whatsapp" },
  "whisk": { image: oa_whisk, tinted: true, pascalName: "Whisk" },
  "whisper-auto-submit": { image: oa_whisper_auto_submit, tinted: true, pascalName: "WhisperAutoSubmit" },
  "widget": { image: oa_widget, tinted: true, pascalName: "Widget" },
  "widget-add": { image: oa_widget_add, tinted: true, pascalName: "WidgetAdd" },
  "work-with-apps": { image: oa_work_with_apps, tinted: true, pascalName: "WorkWithApps" },
  "workspace": { image: oa_workspace, tinted: true, pascalName: "Workspace" },
  "wreath": { image: oa_wreath, tinted: true, pascalName: "Wreath" },
  "write-alt": { image: oa_write_alt, tinted: true, pascalName: "WriteAlt" },
  "write-alt2": { image: oa_write_alt2, tinted: true, pascalName: "WriteAlt2" },
  "writing": { image: oa_writing, tinted: true, pascalName: "Writing" },
  "x": { image: oa_x, tinted: true, pascalName: "X" },
  "x-circle": { image: oa_x_circle, tinted: true, pascalName: "XCircle" },
  "x-circle-crossed-close": { image: oa_x_circle_crossed_close, tinted: true, pascalName: "XCircleCrossedClose" },
  "x-circle-filled": { image: oa_x_circle_filled, tinted: true, pascalName: "XCircleFilled" },
  "x-circle-filled-crossed-close": { image: oa_x_circle_filled_crossed_close, tinted: true, pascalName: "XCircleFilledCrossedClose" },
  "x-crossed": { image: oa_x_crossed, tinted: true, pascalName: "XCrossed" },
  "x-square-crossed": { image: oa_x_square_crossed, tinted: true, pascalName: "XSquareCrossed" },
  "x-square-filled-crossed": { image: oa_x_square_filled_crossed, tinted: true, pascalName: "XSquareFilledCrossed" },
  "x-xs": { image: oa_x_xs, tinted: true, pascalName: "XXs" },
  "x-xs-crossed": { image: oa_x_xs_crossed, tinted: true, pascalName: "XXsCrossed" },
  "youtube": { image: oa_youtube, tinted: true, pascalName: "Youtube" },
  "zendesk": { image: oa_zendesk, tinted: false, pascalName: "Zendesk" },
};

export const ALL_OPENAI_ICON_NAMES: ReadonlyArray<string> = Object.keys(openaiIcons);
