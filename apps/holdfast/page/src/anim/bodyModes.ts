import type { Stance } from "../sim/types.ts";

export type Swimming = "Surface" | "Under";
const octants = ["F", "FR", "R", "BR", "B", "BL", "L", "FL"];

export type Impact = { head: boolean; from?: number };
function facing(from: number | undefined, yaw: number) {
  return ["F", "L", "B", "R"][((Math.round((((from ?? yaw) - yaw) * 2) / Math.PI) % 4) + 4) % 4];
}

export function hitClip(stance: Stance, impact: Impact, yaw: number) {
  const side = facing(impact.from, yaw);
  if (stance === "crouch") return "MM_Common_Crouch_Fullpain_01_Torso_Medium_" + side;
  return "MM_Common_Stand_Fullpain_01_" + (impact.head ? "Head" : "Torso_Upper") + "_Medium_" + side;
}

const fallAway: Record<string, string> = { F: "B", B: "F", L: "R", R: "L" };

export function deathClip(stance: Stance, airborne: boolean, impact?: Impact, yaw = 0) {
  if (airborne) return "MM_Common_Death_Inair_Explosion_F";
  const source = facing(impact?.from, yaw);
  // Standing and crouched deaths name the fall direction. Flinches
  // use the impact side. Keep the fallback for unknown causes.
  const side = impact?.from === undefined ? source : fallAway[source];
  if (impact?.head && stance === "stand") return "MM_Common_Stand_Death_01_Head_Medium_" + side + "_01";
  return "MM_Common_" + (stance === "crouch" ? "Crouch" : "Stand") + "_Death_01_MidBody_Medium_" + side;
}

export function swimClip(level: Swimming, forward: number, right: number) {
  const prefix = "MM_Common_swim1h_" + level + "_";
  if (Math.hypot(forward, right) < 0.15) return prefix + "Idle";
  const way = octants[(8 + Math.round((Math.atan2(right, forward) * 4) / Math.PI)) % 8];
  return prefix + (way === "F" && forward > 1.9 ? "Sprint_F" : "Strafe_" + way + "_Slow");
}
