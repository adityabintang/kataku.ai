import { GripVertical } from "lucide-react";
import { useRef, useState, type PointerEvent } from "react";

type PanelResizeHandleProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  edge: "left" | "right";
  onChange: (width: number) => void;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export default function PanelResizeHandle({
  label,
  value,
  min,
  max,
  edge,
  onChange,
}: PanelResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const pointer = useRef<{ id: number; x: number; width: number; moved: boolean } | null>(null);
  const growDirection = edge === "left" ? 1 : -1;

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    pointer.current = { id: event.pointerId, x: event.clientX, width: value, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    const delta = (event.clientX - active.x) * growDirection;
    if (Math.abs(delta) > 3) active.moved = true;
    if (active.moved) onChange(clamp(active.width + delta, min, max));
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    if (!active.moved) {
      const bounds = event.currentTarget.getBoundingClientRect();
      const clickedRightHalf = event.clientX >= bounds.left + bounds.width / 2;
      const direction = (clickedRightHalf ? 1 : -1) * growDirection;
      onChange(clamp(value + direction * 24, min, max));
    }
    pointer.current = null;
    setDragging(false);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === "Home") {
      event.preventDefault();
      onChange(min);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      onChange(max);
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    onChange(clamp(value + direction * growDirection * step, min, max));
  }

  return (
    <div
      className={`panel-resize-handle is-${edge}${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      aria-valuetext={`${Math.round(value)} piksel`}
      tabIndex={0}
      title={`${label}. Geser, gunakan tombol panah, atau klik sisi untuk mengubah lebar.`}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        pointer.current = null;
        setDragging(false);
      }}
      onLostPointerCapture={() => {
        pointer.current = null;
        setDragging(false);
      }}
    >
      <GripVertical size={14} aria-hidden="true" />
    </div>
  );
}
