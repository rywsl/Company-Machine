// MAO-owned system policy. This module proposes presentation only. It never grants access.
import {check} from "./common";

export const mcu=[
  "mcu.perception.start","mcu.perception.update","mcu.perception.status",
  "mcu.perception.stop","mcu.perception.pause","mcu.perception.resume",
  "mcu.observe","mcu.correct","mcu.watch","mcu.events.read","mcu.events.ack",
  "mcu.execute","mcu.executeAsync","mcu.execution.status","mcu.execution.interrupt",
  "mcu.recover","mcu.experience"
];
export const crossdesk=[
  "crossdesk_open","crossdesk_open_browser","crossdesk_list_devices","crossdesk_connect",
  "crossdesk_get_session","crossdesk_list_sessions","crossdesk_set_recovery","crossdesk_disconnect",
  "crossdesk_screenshot","crossdesk_wait","crossdesk_action","crossdesk_release_inputs","crossdesk_set_control",
  "crossdesk_desktop","crossdesk_desktop_action","crossdesk_wait_ui",
  "crossdesk_select_display","crossdesk_capture_displays","crossdesk_drag_across","crossdesk_video_settings",
  "crossdesk_files_list","crossdesk_files_transfer","crossdesk_files_status","crossdesk_files_cancel",
  "crossdesk_audio","crossdesk_audio_capture","crossdesk_clipboard_get","crossdesk_clipboard_set",
  "crossdesk_system_status","crossdesk_system_command","crossdesk_unlock"
];
const desktop=["mcu.observe","mcu.execute","mcu.watch","mcu.execution.interrupt","crossdesk_release_inputs"];
const profiles={
  desktop,
  teaching:[...desktop,"mcu.correct","mcu.perception.update"],
  continuous:[...desktop,"mcu.executeAsync","mcu.execution.status","mcu.events.read","mcu.events.ack"],
  transfer:["crossdesk_files_list","crossdesk_files_transfer","crossdesk_files_status","crossdesk_files_cancel"],
  direct:["crossdesk_desktop","crossdesk_desktop_action","crossdesk_wait_ui","crossdesk_screenshot","crossdesk_action","crossdesk_release_inputs"],
  browser:["mcu.observe","mcu.execute","mcu.watch","mcu.execution.interrupt"],
  batch:[]
};
export type Scene=keyof typeof profiles;
export function systemPlan(scene:Scene,authorized:readonly string[]){
  check(Object.hasOwn(profiles,scene),"UNKNOWN_SCENE");
  const eligible=new Set(authorized);
  const suggested=new Set(profiles[scene]);
  const names=[...mcu,...crossdesk].filter(n=>eligible.has(n));
  return {owner:"MAO",scene,native:names.filter(n=>suggested.has(n)),cli:names.filter(n=>!suggested.has(n))};
}
