import {Maximize2, Minus, Plus} from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  generateFoundRingPath,
  generateWobblyHintPaths,
} from '../lib/wobblyHintContours';
import type {LoadedLevel} from '../types/level';

export interface MissPulse {
  id: number;
  nx: number;
  ny: number;
  /** Inverse camera scale captured at tap time so the badge is a crisp constant screen size */
  svgRadius: number;
}

export interface GameViewportHandle {
  resetView: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

interface GameViewportProps {
  level: LoadedLevel;
  foundIds: ReadonlySet<string>;
  helpEnabled: boolean;
  nudgedFoundId: string | null;
  missPulses: MissPulse[];
  onCanvasTap: (nx: number, ny: number, currentScale: number) => void;
  onUserInteraction?: () => void;
  onImageLoaded?: () => void;
  onOpenLevels?: () => void;
}

interface CameraState {
  x: number;
  y: number;
  scale: number;
}

interface PointerSample {
  x: number;
  y: number;
}

interface VelocitySample {
  x: number;
  y: number;
  t: number;
}

const DRAG_TAP_THRESHOLD_PX = 8;
const TOP_SAFE_CLEARANCE_PX = 72;

export const GameViewport = forwardRef<GameViewportHandle, GameViewportProps>(
  function GameViewport(
    {
      level,
      foundIds,
      helpEnabled,
      nudgedFoundId,
      missPulses,
      onCanvasTap,
      onUserInteraction,
      onImageLoaded,
      onOpenLevels,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const lastInteractionEmitRef = useRef<number>(0);
    const [imgStatus, setImgStatus] = useState<'loading' | 'loaded' | 'error'>(
      'loading',
    );
    const [retryNonce, setRetryNonce] = useState(0);

    const notifyInteraction = useCallback(() => {
      if (!onUserInteraction) return;
      const now = performance.now();
      if (now - lastInteractionEmitRef.current < 400) return;
      lastInteractionEmitRef.current = now;
      onUserInteraction();
    }, [onUserInteraction]);

    const imgW = level.metadata.dimensions.width;
    const imgH = level.metadata.dimensions.height;

    const camRef = useRef<CameraState>({x: 0, y: 0, scale: 1});
    const boundsRef = useRef<{fitScale: number; minScale: number; maxScale: number}>(
      {fitScale: 1, minScale: 0.5, maxScale: 4},
    );
    const activePointersRef = useRef<Map<number, PointerSample>>(new Map());

    // Gesture tracking refs (zero React state churn during drag/pinch)
    const gestureRef = useRef<{
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      movedBeyondTap: boolean;
      wasPinch: boolean;
      pinchStartDist: number;
      pinchStartScale: number;
      pinchLastMidX: number;
      pinchLastMidY: number;
      velocitySamples: VelocitySample[];
    }>({
      startX: 0,
      startY: 0,
      lastX: 0,
      lastY: 0,
      movedBeyondTap: false,
      wasPinch: false,
      pinchStartDist: 0,
      pinchStartScale: 1,
      pinchLastMidX: 0,
      pinchLastMidY: 0,
      velocitySamples: [],
    });

    // On-demand animation frame handle (strictly 0 idle rAF loops!)
    const animRafRef = useRef<number | null>(null);
    const paintRafRef = useRef<number | null>(null);
    const [isDragging, setIsDragging] = useState(false);
    const [zoomBadge, setZoomBadge] = useState<{
      canZoomIn: boolean;
      canZoomOut: boolean;
      isFitted: boolean;
    }>({canZoomIn: true, canZoomOut: false, isFitted: true});

    const cancelActiveAnimation = useCallback(() => {
      if (animRafRef.current !== null) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = null;
      }
    }, []);

    const syncZoomControlStates = useCallback(() => {
      const {scale} = camRef.current;
      const {fitScale, minScale, maxScale} = boundsRef.current;
      const canZoomIn = scale < maxScale * 0.985;
      const canZoomOut = scale > minScale * 1.015;
      const isFitted = Math.abs(scale - fitScale) / Math.max(fitScale, 0.01) < 0.04;
      setZoomBadge((prev) =>
        prev.canZoomIn === canZoomIn &&
        prev.canZoomOut === canZoomOut &&
        prev.isFitted === isFitted
          ? prev
          : {canZoomIn, canZoomOut, isFitted},
      );
    }, []);

    const clampCamera = useCallback(
      (x: number, y: number, scale: number): CameraState => {
        const container = containerRef.current;
        if (!container) return {x, y, scale};
        const vw = container.clientWidth;
        const vh = container.clientHeight;
        const {minScale, maxScale} = boundsRef.current;

        const clampedScale = Math.max(minScale, Math.min(maxScale, scale));
        const scaledW = imgW * clampedScale;
        const scaledH = imgH * clampedScale;
        const padX = 24;
        const topPad = TOP_SAFE_CLEARANCE_PX;
        const bottomPad = 24;
        const usableH = Math.max(120, vh - topPad - bottomPad);

        let clampedX = x;
        if (scaledW <= vw - padX * 2) {
          clampedX = (vw - scaledW) * 0.5;
        } else {
          const minX = vw - scaledW - padX;
          const maxX = padX;
          clampedX = Math.max(minX, Math.min(maxX, x));
        }

        let clampedY = y;
        if (scaledH <= usableH) {
          clampedY = topPad + (usableH - scaledH) * 0.5;
        } else {
          const minY = vh - scaledH - bottomPad;
          const maxY = topPad;
          clampedY = Math.max(minY, Math.min(maxY, y));
        }

        return {x: clampedX, y: clampedY, scale: clampedScale};
      },
      [imgW, imgH],
    );

    const commitTransformNow = useCallback(() => {
      const stage = stageRef.current;
      if (!stage) return;
      const {x, y, scale} = camRef.current;
      stage.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(5)})`;
    }, []);

    const schedulePaint = useCallback(() => {
      if (paintRafRef.current !== null) return;
      paintRafRef.current = requestAnimationFrame(() => {
        paintRafRef.current = null;
        commitTransformNow();
      });
    }, [commitTransformNow]);

    const computeFitCamera = useCallback((): CameraState => {
      const container = containerRef.current;
      if (!container) return {x: 0, y: 0, scale: 1};

      const vw = container.clientWidth;
      const vh = container.clientHeight;
      const sideMargin = vw < 640 ? 12 : 28;
      const usableW = Math.max(120, vw - sideMargin * 2);
      const usableH = Math.max(120, vh - TOP_SAFE_CLEARANCE_PX - 24);

      const fitScale = Math.min(usableW / imgW, usableH / imgH);
      const minScale = fitScale * 0.94;
      const maxScale = Math.max(fitScale * 6.5, 3.0);
      boundsRef.current = {fitScale, minScale, maxScale};

      const x = (vw - imgW * fitScale) * 0.5;
      const y = TOP_SAFE_CLEARANCE_PX + (usableH - imgH * fitScale) * 0.5;
      return {x, y, scale: fitScale};
    }, [imgW, imgH]);

    const animateCameraTo = useCallback(
      (target: CameraState, durationMs: number = 190) => {
        cancelActiveAnimation();
        const prefersReduced =
          typeof window !== 'undefined' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        if (prefersReduced || durationMs <= 0) {
          camRef.current = clampCamera(target.x, target.y, target.scale);
          commitTransformNow();
          syncZoomControlStates();
          return;
        }

        const start = {...camRef.current};
        const end = clampCamera(target.x, target.y, target.scale);
        const startTime = performance.now();

        const step = (now: number) => {
          const t = Math.min(1, (now - startTime) / durationMs);
          // Smooth cubic ease-out
          const eased = 1 - Math.pow(1 - t, 3);
          camRef.current = {
            x: start.x + (end.x - start.x) * eased,
            y: start.y + (end.y - start.y) * eased,
            scale: start.scale + (end.scale - start.scale) * eased,
          };
          commitTransformNow();

          if (t < 1) {
            animRafRef.current = requestAnimationFrame(step);
          } else {
            animRafRef.current = null;
            syncZoomControlStates();
          }
        };

        animRafRef.current = requestAnimationFrame(step);
      },
      [cancelActiveAnimation, clampCamera, commitTransformNow, syncZoomControlStates],
    );

    const zoomAroundViewportPoint = useCallback(
      (factor: number, clientX: number, clientY: number, animate: boolean) => {
        const container = containerRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const px = clientX - rect.left;
        const py = clientY - rect.top;

        const {x, y, scale} = camRef.current;
        const {minScale, maxScale} = boundsRef.current;
        const nextScale = Math.max(minScale, Math.min(maxScale, scale * factor));
        const ratio = nextScale / scale;
        const nextX = px - (px - x) * ratio;
        const nextY = py - (py - y) * ratio;

        if (animate) {
          animateCameraTo({x: nextX, y: nextY, scale: nextScale}, 180);
        } else {
          cancelActiveAnimation();
          camRef.current = clampCamera(nextX, nextY, nextScale);
          schedulePaint();
          syncZoomControlStates();
        }
      },
      [
        animateCameraTo,
        cancelActiveAnimation,
        clampCamera,
        schedulePaint,
        syncZoomControlStates,
      ],
    );

    const resetView = useCallback(
      (animate: boolean = true) => {
        const fit = computeFitCamera();
        if (animate) {
          animateCameraTo(fit, 200);
        } else {
          cancelActiveAnimation();
          camRef.current = fit;
          commitTransformNow();
          syncZoomControlStates();
        }
      },
      [
        animateCameraTo,
        cancelActiveAnimation,
        commitTransformNow,
        computeFitCamera,
        syncZoomControlStates,
      ],
    );

    const zoomByCenter = useCallback(
      (factor: number) => {
        const container = containerRef.current;
        if (!container) return;
        notifyInteraction();
        const rect = container.getBoundingClientRect();
        zoomAroundViewportPoint(
          factor,
          rect.left + rect.width * 0.5,
          rect.top + rect.height * 0.5,
          true,
        );
      },
      [notifyInteraction, zoomAroundViewportPoint],
    );

    useImperativeHandle(
      ref,
      () => ({
        resetView: () => resetView(true),
        zoomIn: () => zoomByCenter(1.45),
        zoomOut: () => zoomByCenter(1 / 1.45),
      }),
      [resetView, zoomByCenter],
    );

    // Initialize fit on level change and keep responsive on viewport resize
    useEffect(() => {
      resetView(false);
      const container = containerRef.current;
      if (!container) return;

      const ro = new ResizeObserver(() => {
        const prevFit = boundsRef.current.fitScale;
        const wasNearFit =
          Math.abs(camRef.current.scale - prevFit) / Math.max(prevFit, 0.01) < 0.06;
        const fit = computeFitCamera();
        if (wasNearFit) {
          camRef.current = fit;
        } else {
          camRef.current = clampCamera(
            camRef.current.x,
            camRef.current.y,
            camRef.current.scale,
          );
        }
        commitTransformNow();
        syncZoomControlStates();
      });

      ro.observe(container);
      return () => {
        ro.disconnect();
        cancelActiveAnimation();
        if (paintRafRef.current !== null) {
          cancelAnimationFrame(paintRafRef.current);
          paintRafRef.current = null;
        }
      };
    }, [
      level.catalogId,
      level.imageUrl,
      resetView,
      computeFitCamera,
      clampCamera,
      commitTransformNow,
      syncZoomControlStates,
      cancelActiveAnimation,
    ]);

    // Track native <img> load status when switching levels or retrying
    useEffect(() => {
      setRetryNonce(0);
    }, [level.catalogId, level.imageUrl]);

    useEffect(() => {
      const img = imgRef.current;
      if (img && img.complete && img.naturalWidth > 0) {
        setImgStatus('loaded');
        onImageLoaded?.();
      } else {
        setImgStatus('loading');
      }
    }, [level.catalogId, level.imageUrl, retryNonce, onImageLoaded]);

    const resolvedImgSrc = useMemo(() => {
      if (retryNonce === 0 || level.imageUrl.startsWith('blob:')) {
        return level.imageUrl;
      }
      const sep = level.imageUrl.includes('?') ? '&' : '?';
      return `${level.imageUrl}${sep}retry=${retryNonce}`;
    }, [level.imageUrl, retryNonce]);

    // Non-passive wheel listener for smooth cursor-anchored zoom
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const handleWheel = (e: WheelEvent) => {
        e.preventDefault();
        notifyInteraction();
        // Smooth exponential scaling works nicely for trackpad pinch & mouse wheel
        const sensitivity = e.ctrlKey ? 0.0085 : 0.0018;
        const clampedDelta = Math.max(-180, Math.min(180, e.deltaY));
        const factor = Math.exp(-clampedDelta * sensitivity);
        zoomAroundViewportPoint(factor, e.clientX, e.clientY, false);
      };

      container.addEventListener('wheel', handleWheel, {passive: false});
      return () => container.removeEventListener('wheel', handleWheel);
    }, [notifyInteraction, zoomAroundViewportPoint]);

    // Short-lived kinetic glide on drag release (auto-stops quickly -> 0 idle battery)
    const startMomentumGlide = useCallback(
      (vxPxPerMs: number, vyPxPerMs: number) => {
        const speed = Math.hypot(vxPxPerMs, vyPxPerMs);
        if (speed < 0.14) return;

        const prefersReduced =
          typeof window !== 'undefined' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (prefersReduced) return;

        cancelActiveAnimation();
        let vx = Math.max(-2.6, Math.min(2.6, vxPxPerMs));
        let vy = Math.max(-2.6, Math.min(2.6, vyPxPerMs));
        let lastTime = performance.now();

        const step = (now: number) => {
          const dt = Math.min(32, Math.max(1, now - lastTime));
          lastTime = now;

          const prevX = camRef.current.x;
          const prevY = camRef.current.y;
          const next = clampCamera(
            prevX + vx * dt,
            prevY + vy * dt,
            camRef.current.scale,
          );
          camRef.current = next;
          commitTransformNow();

          // Stop immediately if we hit clamped edges on both axes
          const moved = Math.hypot(next.x - prevX, next.y - prevY);
          const decay = Math.pow(0.89, dt / 16);
          vx *= decay;
          vy *= decay;

          if (moved < 0.15 || Math.hypot(vx, vy) < 0.045) {
            animRafRef.current = null;
            return;
          }

          animRafRef.current = requestAnimationFrame(step);
        };

        animRafRef.current = requestAnimationFrame(step);
      },
      [cancelActiveAnimation, clampCamera, commitTransformNow],
    );

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      // Only primary mouse button or touch/pen
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      cancelActiveAnimation();
      notifyInteraction();

      const pointers = activePointersRef.current;
      pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
      const g = gestureRef.current;

      if (pointers.size === 1) {
        g.startX = e.clientX;
        g.startY = e.clientY;
        g.lastX = e.clientX;
        g.lastY = e.clientY;
        g.movedBeyondTap = false;
        g.wasPinch = false;
        g.velocitySamples = [{x: e.clientX, y: e.clientY, t: performance.now()}];
      } else if (pointers.size === 2) {
        const [p1, p2] = Array.from(pointers.values());
        g.wasPinch = true;
        g.movedBeyondTap = true;
        g.pinchStartDist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        g.pinchStartScale = camRef.current.scale;
        g.pinchLastMidX = (p1.x + p2.x) * 0.5;
        g.pinchLastMidY = (p1.y + p2.y) * 0.5;
        g.velocitySamples = [];
      }
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const pointers = activePointersRef.current;
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});

      const g = gestureRef.current;
      const container = containerRef.current;
      if (!container) return;

      if (pointers.size === 1 && !g.wasPinch) {
        const dx = e.clientX - g.lastX;
        const dy = e.clientY - g.lastY;
        g.lastX = e.clientX;
        g.lastY = e.clientY;

        if (
          !g.movedBeyondTap &&
          Math.hypot(e.clientX - g.startX, e.clientY - g.startY) >
            DRAG_TAP_THRESHOLD_PX
        ) {
          g.movedBeyondTap = true;
          setIsDragging(true);
        }

        if (g.movedBeyondTap) {
          notifyInteraction();
          camRef.current = clampCamera(
            camRef.current.x + dx,
            camRef.current.y + dy,
            camRef.current.scale,
          );
          schedulePaint();

          const now = performance.now();
          g.velocitySamples.push({x: e.clientX, y: e.clientY, t: now});
          // Keep only last 80ms of samples for clean velocity estimation
          while (
            g.velocitySamples.length > 2 &&
            now - g.velocitySamples[0].t > 80
          ) {
            g.velocitySamples.shift();
          }
        }
      } else if (pointers.size >= 2) {
        const [p1, p2] = Array.from(pointers.values());
        const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        const midX = (p1.x + p2.x) * 0.5;
        const midY = (p1.y + p2.y) * 0.5;

        const rect = container.getBoundingClientRect();
        const prevMidLocalX = g.pinchLastMidX - rect.left;
        const prevMidLocalY = g.pinchLastMidY - rect.top;
        const currMidLocalX = midX - rect.left;
        const currMidLocalY = midY - rect.top;

        const {minScale, maxScale} = boundsRef.current;
        const desiredScale = Math.max(
          minScale,
          Math.min(maxScale, g.pinchStartScale * (dist / g.pinchStartDist)),
        );

        const prevCam = camRef.current;
        const ratio = desiredScale / prevCam.scale;
        const nextX = currMidLocalX - (prevMidLocalX - prevCam.x) * ratio;
        const nextY = currMidLocalY - (prevMidLocalY - prevCam.y) * ratio;

        camRef.current = clampCamera(nextX, nextY, desiredScale);
        g.pinchLastMidX = midX;
        g.pinchLastMidY = midY;
        notifyInteraction();
        schedulePaint();
      }
    };

    const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
      const pointers = activePointersRef.current;
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);

      const g = gestureRef.current;

      if (pointers.size === 1) {
        // One finger remains after a pinch: re-anchor cleanly so there is no jump
        const [remaining] = Array.from(pointers.values());
        g.lastX = remaining.x;
        g.lastY = remaining.y;
        g.velocitySamples = [];
        syncZoomControlStates();
        return;
      }

      if (pointers.size === 0) {
        setIsDragging(false);
        syncZoomControlStates();

        if (!g.movedBeyondTap && !g.wasPinch && imgStatus === 'loaded') {
          // Clean tap! Convert screen coordinates to normalized [0, 1] image space
          const container = containerRef.current;
          if (container) {
            const rect = container.getBoundingClientRect();
            const localX = e.clientX - rect.left;
            const localY = e.clientY - rect.top;
            const {x, y, scale} = camRef.current;
            const nx = (localX - x) / (imgW * scale);
            const ny = (localY - y) / (imgH * scale);
            if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1) {
              onCanvasTap(nx, ny, scale);
            }
          }
        } else if (!g.wasPinch && g.velocitySamples.length >= 2) {
          const first = g.velocitySamples[0];
          const last = g.velocitySamples[g.velocitySamples.length - 1];
          const dt = Math.max(8, last.t - first.t);
          startMomentumGlide((last.x - first.x) / dt, (last.y - first.y) / dt);
        }
      }
    };

    // Memoized SVG paths: only recomputed when found targets or help toggle changes
    const remainingTargets = useMemo(
      () => level.metadata.targets.filter((t) => !foundIds.has(t.id)),
      [level.metadata.targets, foundIds],
    );

    const wobblyHintPaths = useMemo(() => {
      if (!helpEnabled || remainingTargets.length === 0) return [];
      return generateWobblyHintPaths(remainingTargets, imgW, imgH);
    }, [helpEnabled, remainingTargets, imgW, imgH]);

    const foundMarkers = useMemo(() => {
      return level.metadata.targets
        .filter((t) => foundIds.has(t.id))
        .map((t) => {
          const cx = t.center.x * imgW;
          const cy = t.center.y * imgH;
          const badgeR = Math.max(imgH * 0.011, 14);
          const ringRx = Math.max(imgW * t.bbox.w * 0.72, imgH * 0.024);
          const ringRy = Math.max(imgH * t.bbox.h * 0.72, imgH * 0.024);
          return {
            id: t.id,
            cx,
            cy,
            badgeX: Math.min(imgW - badgeR - 6, cx + ringRx * 0.72),
            badgeY: Math.max(badgeR + 6, cy - ringRy * 0.72),
            badgeR,
            ringPath: generateFoundRingPath(t, imgW, imgH),
          };
        });
    }, [level.metadata.targets, foundIds, imgW, imgH]);

    const strokeScale = Math.max(imgH / 1000, 1);

    return (
      <div
        ref={containerRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className={`relative h-full w-full overflow-hidden touch-none select-none bg-[#FFFBF2] ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
        aria-label={`${level.displayTitle} hidden object canvas`}
      >
        {/* Soft dot-grid background texture around the framed artwork */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-45"
          style={{
            backgroundImage:
              'radial-gradient(#1E1B18 1px, transparent 1px)',
            backgroundSize: '22px 22px',
          }}
        />

        {/* Transformed stage wrapper (imperative translate3d + scale, 0 idle loops) */}
        <div
          ref={stageRef}
          className="absolute top-0 left-0 origin-top-left"
          style={{width: `${imgW}px`, height: `${imgH}px`}}
        >
          <div className="relative h-full w-full overflow-hidden rounded-[28px] border-[4px] border-[#1E1B18] bg-white shadow-[10px_10px_0_#1E1B18]">
            <img
              ref={imgRef}
              key={`${level.catalogId}_${retryNonce}`}
              src={resolvedImgSrc}
              alt={level.displayTitle}
              width={imgW}
              height={imgH}
              draggable={false}
              fetchPriority="high"
              onLoad={() => {
                setImgStatus('loaded');
                onImageLoaded?.();
              }}
              onError={() => setImgStatus('error')}
              className="block h-full w-full select-none pointer-events-none"
            />

            {/* Crisp vector overlay in exact image pixel space */}
            <svg
              viewBox={`0 0 ${imgW} ${imgH}`}
              className="pointer-events-none absolute inset-0 h-full w-full"
              aria-hidden="true"
            >
              {/* Wobbly merged help contours around remaining goats */}
              {helpEnabled && wobblyHintPaths.length > 0 && (
                <g
                  className="animate-help-in"
                  style={
                    {
                      '--help-dash-period': `${-(42 * strokeScale).toFixed(2)}px`,
                    } as React.CSSProperties
                  }
                >
                  <g className="animate-help-bubble">
                    {wobblyHintPaths.map((d, idx) => (
                      <g key={`hint_${idx}`}>
                        <path
                          d={d}
                          fill="rgba(255, 232, 158, 0.24)"
                          stroke="#1E1B18"
                          strokeWidth={9.5 * strokeScale}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeDasharray={`${26 * strokeScale} ${16 * strokeScale}`}
                          opacity={0.78}
                          className="animate-help-dash"
                        />
                        <path
                          d={d}
                          fill="none"
                          stroke="#FF7B7B"
                          strokeWidth={5.2 * strokeScale}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeDasharray={`${26 * strokeScale} ${16 * strokeScale}`}
                          className="animate-help-dash"
                        />
                      </g>
                    ))}
                  </g>
                </g>
              )}

              {/* Found goat organic pastel mint rings + checkmark badge */}
              {foundMarkers.map((m) => (
                <g
                  key={m.id}
                  style={{
                    transformOrigin: `${m.cx}px ${m.cy}px`,
                  }}
                  className={
                    nudgedFoundId === m.id
                      ? 'animate-already-nudge'
                      : 'animate-found-pop'
                  }
                >
                  <path
                    d={m.ringPath}
                    fill="rgba(184, 242, 214, 0.24)"
                    stroke="#1E1B18"
                    strokeWidth={7 * strokeScale}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d={m.ringPath}
                    fill="none"
                    stroke="#4ADE80"
                    strokeWidth={3.6 * strokeScale}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {/* Non-hue-only checkmark seal */}
                  <circle
                    cx={m.badgeX}
                    cy={m.badgeY}
                    r={m.badgeR}
                    fill="#B8F2D6"
                    stroke="#1E1B18"
                    strokeWidth={2.8 * strokeScale}
                  />
                  <path
                    d={`M ${(m.badgeX - m.badgeR * 0.42).toFixed(1)} ${(m.badgeY + m.badgeR * 0.04).toFixed(1)} L ${(m.badgeX - m.badgeR * 0.1).toFixed(1)} ${(m.badgeY + m.badgeR * 0.36).toFixed(1)} L ${(m.badgeX + m.badgeR * 0.44).toFixed(1)} ${(m.badgeY - m.badgeR * 0.3).toFixed(1)}`}
                    fill="none"
                    stroke="#1E1B18"
                    strokeWidth={3 * strokeScale}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              ))}

              {/* Ephemeral "not here" miss badges (never counted or persisted) */}
              {missPulses.map((pulse) => {
                const px = pulse.nx * imgW;
                const py = pulse.ny * imgH;
                const r = pulse.svgRadius;
                const xArm = r * 0.36;
                const sw = Math.max(2, r * 0.14);
                return (
                  <g
                    key={pulse.id}
                    style={{transformOrigin: `${px}px ${py}px`}}
                    className="animate-miss-burst"
                  >
                    <circle
                      cx={px}
                      cy={py}
                      r={r * 1.38}
                      fill="none"
                      stroke="#FF8A8A"
                      strokeWidth={sw * 0.85}
                      opacity={0.75}
                    />
                    <circle
                      cx={px}
                      cy={py}
                      r={r}
                      fill="#FFADAD"
                      stroke="#1E1B18"
                      strokeWidth={sw}
                    />
                    <path
                      d={`M ${(px - xArm).toFixed(1)} ${(py - xArm).toFixed(1)} L ${(px + xArm).toFixed(1)} ${(py + xArm).toFixed(1)} M ${(px + xArm).toFixed(1)} ${(py - xArm).toFixed(1)} L ${(px - xArm).toFixed(1)} ${(py + xArm).toFixed(1)}`}
                      fill="none"
                      stroke="#1E1B18"
                      strokeWidth={sw * 1.15}
                      strokeLinecap="round"
                    />
                  </g>
                );
              })}
            </svg>
          </div>
        </div>

        {/* Native image loading / error overlay (disappears as soon as the scene paints) */}
        {imgStatus !== 'loaded' && (
          <div
            className="pointer-events-auto absolute inset-0 z-10 flex items-center justify-center p-6"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="neo-surface-lg w-full max-w-xs rounded-3xl bg-white p-6 text-center">
              {level.thumbnailUrl && (
                <img
                  src={level.thumbnailUrl}
                  alt={level.displayTitle}
                  width={96}
                  height={96}
                  className="mx-auto h-24 w-24 rounded-2xl border-2 border-[#1E1B18] object-cover"
                />
              )}
              <h2 className="mt-4 text-base font-bold text-[#1E1B18]">
                {level.displayTitle}
              </h2>
              {imgStatus === 'error' ? (
                <>
                  <p className="mt-2 text-xs font-medium text-[#1E1B18]/75">
                    Could not load this scene. Check your connection if it has
                    not been cached yet.
                  </p>
                  <div className="mt-5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setImgStatus('loading');
                        setRetryNonce((n) => n + 1);
                      }}
                      className="neo-btn min-h-[44px] flex-1 rounded-2xl bg-[#FFE89E] px-4 py-2 text-xs font-bold text-[#1E1B18] cursor-pointer"
                    >
                      Retry
                    </button>
                    {onOpenLevels && (
                      <button
                        type="button"
                        onClick={onOpenLevels}
                        className="neo-btn min-h-[44px] flex-1 rounded-2xl bg-white px-4 py-2 text-xs font-semibold text-[#1E1B18] cursor-pointer"
                      >
                        Back
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <p className="mt-1.5 text-xs text-[#1E1B18]/65">
                  Loading scene…
                </p>
              )}
            </div>
          </div>
        )}

        {/* Bottom-right unobtrusive zoom controls */}
        <div
          className="fixed right-4 bottom-4 z-20 flex flex-col gap-2"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => zoomByCenter(1.45)}
            disabled={!zoomBadge.canZoomIn}
            aria-label="Zoom in"
            className="neo-btn flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-[#1E1B18] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
          >
            <Plus className="h-5 w-5" strokeWidth={2.5} />
          </button>
          <button
            type="button"
            onClick={() => zoomByCenter(1 / 1.45)}
            disabled={!zoomBadge.canZoomOut}
            aria-label="Zoom out"
            className="neo-btn flex h-11 w-11 items-center justify-center rounded-2xl bg-white text-[#1E1B18] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
          >
            <Minus className="h-5 w-5" strokeWidth={2.5} />
          </button>
          <button
            type="button"
            onClick={() => resetView(true)}
            disabled={zoomBadge.isFitted}
            aria-label="Fit level to screen"
            title="Fit to screen"
            className="neo-btn flex h-11 w-11 items-center justify-center rounded-2xl bg-[#BEE9F7] text-[#1E1B18] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
          >
            <Maximize2 className="h-4 w-4" strokeWidth={2.5} />
          </button>
        </div>
      </div>
    );
  },
);
