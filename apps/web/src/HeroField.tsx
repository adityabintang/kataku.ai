import { useEffect, useRef } from "react";

/**
 * Decorative 3D field of speech bubbles (the kataku.ai logo shape) behind the landing hero.
 * Canvas 2D with a hand-rolled perspective projection, so no 3D library is shipped.
 * Pauses when offscreen or the tab is hidden; renders one static frame for reduced motion.
 */
type Bubble = { x: number; y: number; z: number; s: number; kind: 0 | 1 | 2; phase: number };

const INK = "5, 5, 5";
const ACCENT = "232, 89, 12";

function makeBubbles(count: number): Bubble[] {
  const list: Bubble[] = [];
  for (let i = 0; i < count; i++) {
    const r = Math.random();
    list.push({
      x: (Math.random() * 2 - 1) * 1.6,
      y: (Math.random() * 2 - 1) * 0.9,
      z: Math.random() * 2 - 1,
      s: 0.6 + Math.random() * 0.9,
      // 0 = outline bubble, 1 = small dot, 2 = accent bubble (kept rare: one deliberate accent)
      kind: r < 0.1 ? 2 : r < 0.45 ? 1 : 0,
      phase: Math.random() * Math.PI * 2,
    });
  }
  return list;
}

function bubblePath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const r = Math.min(w, h) * 0.32;
  const l = x - w / 2;
  const t = y - h / 2;
  ctx.beginPath();
  ctx.moveTo(l + r, t);
  ctx.lineTo(l + w - r, t);
  ctx.quadraticCurveTo(l + w, t, l + w, t + r);
  ctx.lineTo(l + w, t + h - r);
  ctx.quadraticCurveTo(l + w, t + h, l + w - r, t + h);
  ctx.lineTo(l + w * 0.42, t + h);
  ctx.lineTo(l + w * 0.2, t + h + h * 0.34);
  ctx.lineTo(l + w * 0.24, t + h);
  ctx.lineTo(l + r, t + h);
  ctx.quadraticCurveTo(l, t + h, l, t + h - r);
  ctx.lineTo(l, t + r);
  ctx.quadraticCurveTo(l, t, l + r, t);
  ctx.closePath();
}

export default function HeroField() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let bubbles = makeBubbles(window.innerWidth < 760 ? 34 : 72);
    let width = 0;
    let height = 0;
    let raf = 0;
    let visible = true;
    let last = performance.now();
    let angle = 0;
    const pointer = { x: 0, y: 0 };
    const tilt = { x: 0, y: 0 };

    function resize() {
      if (!canvas || !ctx) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function draw(time: number) {
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);
      const cx = width / 2;
      const cy = height * 0.46;
      const scale = Math.min(width * 0.52, 760);
      const fov = 2.4;

      // Ease toward the pointer so the field tilts like a physical object.
      tilt.x += (pointer.y * 0.28 - tilt.x) * 0.05;
      tilt.y += (pointer.x * 0.4 - tilt.y) * 0.05;

      const ry = angle + tilt.y;
      const cosY = Math.cos(ry);
      const sinY = Math.sin(ry);
      const cosX = Math.cos(tilt.x);
      const sinX = Math.sin(tilt.x);

      const projected = bubbles.map((b) => {
        const bob = Math.sin(time * 0.0006 + b.phase) * 0.04;
        const x1 = b.x * cosY - b.z * sinY;
        const z1 = b.x * sinY + b.z * cosY;
        const y1 = (b.y + bob) * cosX - z1 * sinX;
        const z2 = (b.y + bob) * sinX + z1 * cosX;
        const f = fov / (fov + z2 + 1.2);
        return { b, sx: cx + x1 * f * scale, sy: cy + y1 * f * scale, f, z: z2 };
      });
      projected.sort((a, b) => b.z - a.z);

      for (const p of projected) {
        const depth = Math.max(0, Math.min(1, (p.f - 0.55) / 0.9));
        const w = 26 * p.b.s * p.f * (scale / 520);
        if (p.b.kind === 1) {
          ctx.fillStyle = `rgba(${INK}, ${0.06 + depth * 0.16})`;
          ctx.beginPath();
          ctx.arc(p.sx, p.sy, Math.max(1, w * 0.09), 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        bubblePath(ctx, p.sx, p.sy, w, w * 0.72);
        if (p.b.kind === 2) {
          ctx.fillStyle = `rgba(${ACCENT}, ${0.18 + depth * 0.5})`;
          ctx.fill();
        } else {
          ctx.lineWidth = Math.max(0.75, 1.4 * p.f);
          ctx.strokeStyle = `rgba(${INK}, ${0.05 + depth * 0.2})`;
          ctx.stroke();
        }
      }
    }

    function loop(now: number) {
      const dt = Math.min(now - last, 50);
      last = now;
      angle += dt * 0.00007;
      draw(now);
      raf = visible && !document.hidden ? requestAnimationFrame(loop) : 0;
    }

    function start() {
      if (reduced || raf || !visible || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }

    const ro = new ResizeObserver(() => {
      resize();
      if (reduced || !raf) draw(performance.now());
    });
    ro.observe(canvas);

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      start();
    });
    io.observe(canvas);

    const onPointer = (e: PointerEvent) => {
      pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
    };
    const onVisibility = () => start();
    const onResize = () => {
      bubbles = makeBubbles(window.innerWidth < 760 ? 34 : 72);
    };

    if (!reduced) window.addEventListener("pointermove", onPointer, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    const mobileQuery = window.matchMedia("(max-width: 759px)");
    mobileQuery.addEventListener("change", onResize);

    resize();
    draw(performance.now());
    start();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointermove", onPointer);
      document.removeEventListener("visibilitychange", onVisibility);
      mobileQuery.removeEventListener("change", onResize);
    };
  }, []);

  return <canvas ref={canvasRef} className="lp-field" aria-hidden="true" />;
}
