// Geometry of the gaze ring: sectors in fixed places on an upper half-ring around the target,
// mirrored below it near the top of the screen and kept inside the screen at the sides.
import type { Rect } from "../computerControl/target";
import { RING_SECTORS, type RingAction } from "./view";

export type RingSectorPlace = { action: RingAction; icon: string; rect: Rect };

export function ringLayout(
  target: Rect,
  size: number,
  bounds: { x: number; y: number; width: number; height: number }
): { center: { x: number; y: number }; reach: number; sectors: RingSectorPlace[] } {
  const center = { x: target.left + target.width / 2, y: target.top + target.height / 2 };
  const radius = Math.max(target.width, target.height) / 2 + size * 0.9;
  const above = center.y - radius - size / 2 >= bounds.y;
  const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
  const sectors = RING_SECTORS.map((sector) => {
    const angle = ((above ? sector.angle : -sector.angle) * Math.PI) / 180;
    const x = clamp(
      center.x + radius * Math.cos(angle),
      bounds.x + size / 2,
      bounds.x + bounds.width - size / 2
    );
    const y = clamp(
      center.y + radius * Math.sin(angle),
      bounds.y + size / 2,
      bounds.y + bounds.height - size / 2
    );
    return {
      action: sector.action,
      icon: sector.icon,
      rect: { left: x - size / 2, top: y - size / 2, width: size, height: size }
    };
  });
  return { center, reach: radius + size, sectors };
}
