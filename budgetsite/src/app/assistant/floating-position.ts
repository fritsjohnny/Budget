export interface Bounds { left: number; top: number; width: number; height: number; }
export interface Point { x: number; y: number; }
export const BUTTON_SIZE = 72;
export const DOCK_VISIBLE = 44;
export function clampPoint(point: Point, bounds: Bounds): Point {
  return { x: Math.max(bounds.left, Math.min(point.x, bounds.left + Math.max(0, bounds.width - BUTTON_SIZE))),
    y: Math.max(bounds.top, Math.min(point.y, bounds.top + Math.max(0, bounds.height - BUTTON_SIZE))) };
}
export function normalizePoint(point: Point, bounds: Bounds): Point {
  const p = clampPoint(point, bounds);
  return { x: (p.x - bounds.left) / Math.max(1, bounds.width - BUTTON_SIZE),
    y: (p.y - bounds.top) / Math.max(1, bounds.height - BUTTON_SIZE) };
}
export function restorePoint(point: Point, bounds: Bounds): Point {
  return clampPoint({ x: bounds.left + point.x * Math.max(0, bounds.width - BUTTON_SIZE),
    y: bounds.top + point.y * Math.max(0, bounds.height - BUTTON_SIZE) }, bounds);
}
