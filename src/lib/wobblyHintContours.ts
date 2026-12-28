import type {LevelTarget} from '../types/level';

interface Point2D {
  x: number;
  y: number;
}

interface Segment {
  a: Point2D;
  b: Point2D;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Chaikin corner-cutting for a closed polygon loop.
 */
function smoothClosedLoop(points: Point2D[], iterations: number): Point2D[] {
  let current = points;
  for (let it = 0; it < iterations; it++) {
    const n = current.length;
    if (n < 3) return current;
    const next: Point2D[] = [];
    for (let i = 0; i < n; i++) {
      const p0 = current[i];
      const p1 = current[(i + 1) % n];
      next.push({
        x: 0.75 * p0.x + 0.25 * p1.x,
        y: 0.75 * p0.y + 0.25 * p1.y,
      });
      next.push({
        x: 0.25 * p0.x + 0.75 * p1.x,
        y: 0.25 * p0.y + 0.75 * p1.y,
      });
    }
    current = next;
  }
  return current;
}

/**
 * Evenly resamples a closed loop so wobble wavelengths look uniform
 * around both small single circles and large merged shapes.
 */
function resampleClosedLoop(points: Point2D[], targetSpacing: number): Point2D[] {
  const n = points.length;
  if (n < 3) return points;

  const cumDist: number[] = [0];
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % n];
    total += Math.hypot(p1.x - p0.x, p1.y - p0.y);
    cumDist.push(total);
  }
  if (total < 1e-5) return points;

  const count = Math.max(24, Math.min(180, Math.round(total / targetSpacing)));
  const step = total / count;
  const out: Point2D[] = [];

  let segIdx = 0;
  for (let i = 0; i < count; i++) {
    const d = i * step;
    while (segIdx < n - 1 && cumDist[segIdx + 1] < d) {
      segIdx++;
    }
    const segStart = cumDist[segIdx];
    const segLen = Math.max(1e-6, cumDist[segIdx + 1] - segStart);
    const t = (d - segStart) / segLen;
    const p0 = points[segIdx];
    const p1 = points[(segIdx + 1) % n];
    out.push({
      x: p0.x + (p1.x - p0.x) * t,
      y: p0.y + (p1.y - p0.y) * t,
    });
  }
  return out;
}

/**
 * Adds a gentle, deterministic hand-drawn organic wobble along the outward
 * normal of a closed contour loop.
 */
function applyOrganicWobble(
  points: Point2D[],
  amplitude: number,
  seed: number,
): Point2D[] {
  const n = points.length;
  if (n < 6) return points;

  const phase1 = seededUnit(seed + 1) * Math.PI * 2;
  const phase2 = seededUnit(seed + 7) * Math.PI * 2;
  const phase3 = seededUnit(seed + 19) * Math.PI * 2;
  const freq1 = 3 + Math.floor(seededUnit(seed + 31) * 3); // 3..5
  const freq2 = 7 + Math.floor(seededUnit(seed + 43) * 4); // 7..10
  const freq3 = 13;

  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const prev = points[(i - 1 + n) % n];
    const curr = points[i];
    const next = points[(i + 1) % n];

    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const tLen = Math.hypot(tx, ty) || 1;
    // Perpendicular normal
    const nx = -ty / tLen;
    const ny = tx / tLen;

    const theta = (i / n) * Math.PI * 2;
    const wave =
      0.55 * Math.sin(freq1 * theta + phase1) +
      0.3 * Math.sin(freq2 * theta + phase2) +
      0.15 * Math.sin(freq3 * theta + phase3);

    const offset = wave * amplitude;
    out.push({
      x: curr.x + nx * offset,
      y: curr.y + ny * offset,
    });
  }
  return out;
}

function loopToSmoothSvgPath(
  points: Point2D[],
  width: number,
  height: number,
  ar: number,
): string {
  const n = points.length;
  if (n < 3) return '';

  const toPixel = (p: Point2D): Point2D => ({
    x: Math.max(8, Math.min(width - 8, (p.x / ar) * width)),
    y: Math.max(8, Math.min(height - 8, p.y * height)),
  });

  const px = points.map(toPixel);
  const startMidX = (px[n - 1].x + px[0].x) * 0.5;
  const startMidY = (px[n - 1].y + px[0].y) * 0.5;

  const parts: string[] = [
    `M ${startMidX.toFixed(1)} ${startMidY.toFixed(1)}`,
  ];
  for (let i = 0; i < n; i++) {
    const curr = px[i];
    const next = px[(i + 1) % n];
    const midX = (curr.x + next.x) * 0.5;
    const midY = (curr.y + next.y) * 0.5;
    parts.push(
      `Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`,
    );
  }
  parts.push('Z');
  return parts.join(' ');
}

function chainSegments(segments: Segment[]): Point2D[][] {
  if (segments.length === 0) return [];

  const quantKey = (p: Point2D) =>
    `${Math.round(p.x * 10000)},${Math.round(p.y * 10000)}`;

  const adjacency = new Map<string, number[]>();
  const addAdj = (key: string, segIdx: number) => {
    const list = adjacency.get(key);
    if (list) list.push(segIdx);
    else adjacency.set(key, [segIdx]);
  };

  for (let i = 0; i < segments.length; i++) {
    addAdj(quantKey(segments[i].a), i);
    addAdj(quantKey(segments[i].b), i);
  }

  const visited = new Uint8Array(segments.length);
  const loops: Point2D[][] = [];

  for (let i = 0; i < segments.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;

    const loop: Point2D[] = [segments[i].a, segments[i].b];
    const startKey = quantKey(segments[i].a);
    let tailKey = quantKey(segments[i].b);

    let guard = 0;
    while (tailKey !== startKey && guard < segments.length + 2) {
      guard++;
      const neighbors = adjacency.get(tailKey);
      if (!neighbors) break;

      let nextIdx = -1;
      for (const cand of neighbors) {
        if (!visited[cand]) {
          nextIdx = cand;
          break;
        }
      }
      if (nextIdx === -1) break;

      visited[nextIdx] = 1;
      const seg = segments[nextIdx];
      const keyA = quantKey(seg.a);
      if (keyA === tailKey) {
        loop.push(seg.b);
        tailKey = quantKey(seg.b);
      } else {
        loop.push(seg.a);
        tailKey = keyA;
      }
    }

    if (loop.length >= 4) {
      // Remove duplicate closing point if present
      if (quantKey(loop[0]) === quantKey(loop[loop.length - 1])) {
        loop.pop();
      }
      loops.push(loop);
    }
  }

  return loops;
}

/**
 * Computes smooth, hand-drawn wobbly SVG contours around all remaining targets.
 * Overlapping hint circles automatically fuse into seamless merged blobs via
 * a fast marching-squares metaball iso-contour (computed on-demand, 0 idle CPU).
 */
export function generateWobblyHintPaths(
  remainingTargets: LevelTarget[],
  width: number,
  height: number,
): string[] {
  if (remainingTargets.length === 0 || width <= 0 || height <= 0) {
    return [];
  }

  const ar = width / height;
  // Isotropic space: u in [0, ar], v in [0, 1]
  // Generous hint bubble radius (~13.8% of image height) so the region feels
  // big, friendly, and guides the eye without pinning the exact pixel.
  const baseHintRadius = 0.138;
  const isoThreshold = 0.25;
  // Wyvill kernel (1 - (d / R_inf)^2)^3 = 0.25  =>  d / R_inf = sqrt(1 - 0.25^(1/3)) ≈ 0.6083
  const kernelFactor = Math.sqrt(1 - Math.cbrt(isoThreshold));

  const blobs = remainingTargets.map((t) => {
    const seed = hashString(t.id);
    const angle = seededUnit(seed) * Math.PI * 2;
    // Slight deterministic offset so the goat is inside the bubble, not dead-center
    const offsetMag = baseHintRadius * (0.14 + seededUnit(seed + 13) * 0.18);
    const targetDiag = Math.hypot(t.bbox.w * ar, t.bbox.h);
    const radius = Math.max(baseHintRadius, targetDiag * 1.35);
    const rInf = radius / kernelFactor;

    const cx = Math.max(
      0.03 * ar,
      Math.min(0.97 * ar, t.center.x * ar + Math.cos(angle) * offsetMag),
    );
    const cy = Math.max(
      0.03,
      Math.min(0.97, t.center.y + Math.sin(angle) * offsetMag),
    );

    return {cx, cy, rInf, rInfSq: rInf * rInf};
  });

  // Grid padded outside [0, ar] x [0, 1] so enlarged boundary contours close neatly
  const cols = 136;
  const rows = Math.max(60, Math.round(cols / ar));
  const pad = 0.08;
  const minU = -pad;
  const maxU = ar + pad;
  const minV = -pad;
  const maxV = 1 + pad;
  const stepU = (maxU - minU) / cols;
  const stepV = (maxV - minV) / rows;

  const grid = new Float32Array((cols + 1) * (rows + 1));

  for (let j = 0; j <= rows; j++) {
    const v = minV + j * stepV;
    const isBorderRow = j === 0 || j === rows;
    for (let i = 0; i <= cols; i++) {
      const idx = j * (cols + 1) + i;
      if (isBorderRow || i === 0 || i === cols) {
        grid[idx] = 0;
        continue;
      }
      const u = minU + i * stepU;
      let field = 0;
      for (let b = 0; b < blobs.length; b++) {
        const blob = blobs[b];
        const dx = u - blob.cx;
        const dy = v - blob.cy;
        const dSq = dx * dx + dy * dy;
        if (dSq < blob.rInfSq) {
          const q = 1 - dSq / blob.rInfSq;
          field += q * q * q;
        }
      }
      grid[idx] = field;
    }
  }

  // Marching squares segment extraction
  const segments: Segment[] = [];
  const interp = (v1: number, v2: number) => {
    const denom = v2 - v1;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return Math.max(0.001, Math.min(0.999, (isoThreshold - v1) / denom));
  };

  for (let j = 0; j < rows; j++) {
    const v0 = minV + j * stepV;
    const v1 = v0 + stepV;
    for (let i = 0; i < cols; i++) {
      const u0 = minU + i * stepU;
      const u1 = u0 + stepU;

      const fTL = grid[j * (cols + 1) + i];
      const fTR = grid[j * (cols + 1) + (i + 1)];
      const fBR = grid[(j + 1) * (cols + 1) + (i + 1)];
      const fBL = grid[(j + 1) * (cols + 1) + i];

      const mask =
        (fTL >= isoThreshold ? 8 : 0) |
        (fTR >= isoThreshold ? 4 : 0) |
        (fBR >= isoThreshold ? 2 : 0) |
        (fBL >= isoThreshold ? 1 : 0);

      if (mask === 0 || mask === 15) continue;

      const top: Point2D = {x: u0 + interp(fTL, fTR) * stepU, y: v0};
      const right: Point2D = {x: u1, y: v0 + interp(fTR, fBR) * stepV};
      const bottom: Point2D = {x: u0 + interp(fBL, fBR) * stepU, y: v1};
      const left: Point2D = {x: u0, y: v0 + interp(fTL, fBL) * stepV};

      switch (mask) {
        case 1:
        case 14:
          segments.push({a: left, b: bottom});
          break;
        case 2:
        case 13:
          segments.push({a: bottom, b: right});
          break;
        case 3:
        case 12:
          segments.push({a: left, b: right});
          break;
        case 4:
        case 11:
          segments.push({a: top, b: right});
          break;
        case 5: {
          const centerVal = (fTL + fTR + fBR + fBL) * 0.25;
          if (centerVal >= isoThreshold) {
            segments.push({a: left, b: top}, {a: bottom, b: right});
          } else {
            segments.push({a: left, b: bottom}, {a: top, b: right});
          }
          break;
        }
        case 6:
        case 9:
          segments.push({a: top, b: bottom});
          break;
        case 7:
        case 8:
          segments.push({a: left, b: top});
          break;
        case 10: {
          const centerVal = (fTL + fTR + fBR + fBL) * 0.25;
          if (centerVal >= isoThreshold) {
            segments.push({a: left, b: bottom}, {a: top, b: right});
          } else {
            segments.push({a: left, b: top}, {a: bottom, b: right});
          }
          break;
        }
      }
    }
  }

  const rawLoops = chainSegments(segments);

  return rawLoops.map((loop, idx) => {
    const smoothed = smoothClosedLoop(loop, 2);
    const resampled = resampleClosedLoop(smoothed, 0.022);
    const wobbled = applyOrganicWobble(
      resampled,
      0.011,
      hashString(`contour_${idx}_${remainingTargets.length}`),
    );
    return loopToSmoothSvgPath(wobbled, width, height, ar);
  });
}

/**
 * Generates a subtle hand-drawn oval ring path around a single found goat.
 */
export function generateFoundRingPath(
  target: LevelTarget,
  width: number,
  height: number,
): string {
  const cx = target.center.x * width;
  const cy = target.center.y * height;
  const rx = Math.max(width * target.bbox.w * 0.72, height * 0.024);
  const ry = Math.max(height * target.bbox.h * 0.72, height * 0.024);
  const seed = hashString(target.id);
  const phase = seededUnit(seed) * Math.PI * 2;
  const count = 20;
  const pts: Point2D[] = [];

  for (let i = 0; i < count; i++) {
    const theta = (i / count) * Math.PI * 2;
    const wobble = 1 + 0.065 * Math.sin(3 * theta + phase);
    pts.push({
      x: cx + Math.cos(theta) * rx * wobble,
      y: cy + Math.sin(theta) * ry * wobble,
    });
  }

  const startMidX = (pts[count - 1].x + pts[0].x) * 0.5;
  const startMidY = (pts[count - 1].y + pts[0].y) * 0.5;
  const d: string[] = [`M ${startMidX.toFixed(1)} ${startMidY.toFixed(1)}`];
  for (let i = 0; i < count; i++) {
    const curr = pts[i];
    const next = pts[(i + 1) % count];
    const mx = (curr.x + next.x) * 0.5;
    const my = (curr.y + next.y) * 0.5;
    d.push(
      `Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`,
    );
  }
  d.push('Z');
  return d.join(' ');
}
