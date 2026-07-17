// ICE-BURN (JS) - Interactive 3D surface plot for the distribution view.
// Replaces the original DirectX GraphViewer (viewer/GraphViewer.cs) with a small,
// dependency-free Canvas2D heightfield renderer: drag to orbit, wheel to zoom,
// double-click to reset the view.
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    const PALETTE_SIZE = 256;

    function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
    function cross3(a, b) {
        return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    }
    function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
    function normalize3(a) {
        const len = Math.hypot(a[0], a[1], a[2]) || 1;
        return [a[0] / len, a[1] / len, a[2] / len];
    }

    class Surface3D {
        constructor(canvas, colormap) {
            this.canvas = canvas;
            this.ctx = canvas.getContext('2d');
            this.colormap = colormap;
            this.grid = null;

            this.theta = 0.6;   // azimuth, radians (orbit around the vertical axis)
            this.phi = 0.55;    // elevation, radians: 0 = edge-on (horizon), PI/2 = straight down
            this.zoom = 1.0;

            this._dragging = false;
            this._lastX = 0;
            this._lastY = 0;
            this._pendingFrame = false;
            this._pinchDist = 0;
            this._pinchZoom = 1;
            this._lastTapTime = 0;

            this._palette = this._buildPalette(colormap);
            this._bindEvents();
        }

        _buildPalette(colormap) {
            const palette = new Array(PALETTE_SIZE + 1);
            for (let i = 0; i <= PALETTE_SIZE; i++) {
                const rgb = colormap.getColor(i / PALETTE_SIZE);
                palette[i] = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
            }
            return palette;
        }

        _colorFor(t) {
            const idx = Math.max(0, Math.min(PALETTE_SIZE, Math.round(t * PALETTE_SIZE)));
            return this._palette[idx];
        }

        setData(grid) {
            this.grid = grid;
            this.scheduleRender();
        }

        resetView() {
            this.theta = 0.6;
            this.phi = 0.55;
            this.zoom = 1.0;
            this.scheduleRender();
        }

        scheduleRender() {
            if (this._pendingFrame) return;
            this._pendingFrame = true;
            requestAnimationFrame(() => {
                this._pendingFrame = false;
                this.render();
            });
        }

        _bindEvents() {
            const c = this.canvas;
            const onDragStart = (x, y) => { this._dragging = true; this._lastX = x; this._lastY = y; };
            const onDragMove = (x, y) => {
                if (!this._dragging) return;
                const dx = x - this._lastX, dy = y - this._lastY;
                this._lastX = x; this._lastY = y;
                this.theta += dx * 0.008;
                this.phi = Math.max(0.08, Math.min(1.45, this.phi - dy * 0.008));
                this.scheduleRender();
            };
            const onDragEnd = () => { this._dragging = false; };

            c.addEventListener('mousedown', (e) => { onDragStart(e.clientX, e.clientY); e.preventDefault(); });
            window.addEventListener('mousemove', (e) => onDragMove(e.clientX, e.clientY));
            window.addEventListener('mouseup', onDragEnd);
            c.addEventListener('dblclick', () => this.resetView());

            c.addEventListener('wheel', (e) => {
                e.preventDefault();
                const factor = Math.exp(-e.deltaY * 0.001);
                this.zoom = Math.max(0.3, Math.min(4, this.zoom * factor));
                this.scheduleRender();
            }, { passive: false });

            // Touch: one finger orbits (drag), two fingers pinch to zoom
            // (mirrors wheel), and a double-tap resets the view (mirrors
            // dblclick). Losing a finger from a pinch down to one re-anchors
            // the drag start at that finger's current position instead of
            // its old (now stale) touchstart position, so orbiting doesn't
            // jump when the pinch ends.
            c.addEventListener('touchstart', (e) => {
                if (e.touches.length === 2) {
                    this._dragging = false;
                    const dx = e.touches[0].clientX - e.touches[1].clientX;
                    const dy = e.touches[0].clientY - e.touches[1].clientY;
                    this._pinchDist = Math.hypot(dx, dy) || 1;
                    this._pinchZoom = this.zoom;
                    return;
                }
                if (e.touches.length !== 1) return;
                const now = Date.now();
                if (now - this._lastTapTime < 350) {
                    this._lastTapTime = 0;
                    this.resetView();
                    return;
                }
                this._lastTapTime = now;
                onDragStart(e.touches[0].clientX, e.touches[0].clientY);
            }, { passive: true });
            c.addEventListener('touchmove', (e) => {
                if (e.touches.length === 2) {
                    const dx = e.touches[0].clientX - e.touches[1].clientX;
                    const dy = e.touches[0].clientY - e.touches[1].clientY;
                    const dist = Math.hypot(dx, dy) || 1;
                    this.zoom = Math.max(0.3, Math.min(4, this._pinchZoom * (dist / this._pinchDist)));
                    this.scheduleRender();
                    e.preventDefault();
                    return;
                }
                if (e.touches.length !== 1) return;
                onDragMove(e.touches[0].clientX, e.touches[0].clientY);
                e.preventDefault();
            }, { passive: false });
            c.addEventListener('touchend', (e) => {
                if (e.touches.length === 1) onDragStart(e.touches[0].clientX, e.touches[0].clientY);
                else onDragEnd();
            });
            c.addEventListener('touchcancel', onDragEnd);

            c.style.touchAction = 'none';
        }

        // Standard orbit/look-at camera: the camera sits on a sphere of radius
        // camDist around `target`, at azimuth theta and elevation phi (0 = level with
        // the horizon, PI/2 = directly overhead), and always looks back at target.
        // Building an explicit camera basis (right/up/forward) via cross products
        // avoids the sign mistakes that ad-hoc double-axis rotation is prone to.
        _makeCamera(target) {
            const { theta, phi } = this;
            const camDist = 2.6;
            const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
            const camPos = [
                target[0] + camDist * cosPhi * Math.sin(theta),
                target[1] + camDist * sinPhi,
                target[2] + camDist * cosPhi * Math.cos(theta)
            ];
            const forward = normalize3(sub3(target, camPos));
            const right = normalize3(cross3(forward, [0, 1, 0]));
            const up = cross3(right, forward);
            return { camPos, right, up, forward };
        }

        _project(camera, x, y, z, cx, cy, scale) {
            const d = [x - camera.camPos[0], y - camera.camPos[1], z - camera.camPos[2]];
            const px = dot3(d, camera.right);
            const py = dot3(d, camera.up);
            const pz = dot3(d, camera.forward); // distance along the view direction (depth)

            const focal = 2.6;
            const persp = focal / Math.max(pz, 0.05);
            return { sx: cx + px * scale * persp, sy: cy - py * scale * persp, depth: pz };
        }

        // Every distribution (relative power / flux / kinf / burnup) is a value
        // sampled per fine-mesh cell, so every cell is drawn as its own flat-topped
        // block at its own height — no blending with neighbors. A vertical "riser"
        // wall is drawn on any edge where the neighbor is shorter by more than
        // `wallEps` (or at the grid boundary): this gives a clean staircase, and
        // — importantly — avoids the smeared/spiky look a vertex-averaged surface
        // gets from real sharp local features (e.g. a guide-tube pin position with
        // near-zero power next to full-power fuel pins) while still skipping the
        // thousands of imperceptible single-pixel risers a purely continuous field
        // (relative power, flux) would otherwise generate between almost every cell.
        _buildSteppedQuads(grid, nx, ny, normalize, heightScale, camera, cx, cy, scale, quads) {
            const wallEps = heightScale * 0.015;
            const heights = new Array(nx);
            for (let i = 0; i < nx; i++) {
                heights[i] = new Array(ny);
                for (let j = 0; j < ny; j++) heights[i][j] = normalize(grid.get(i, j)) * heightScale;
            }

            const xAt = (vi) => (vi / nx) * 2 - 1;
            const zAt = (vj) => (vj / ny) * 2 - 1;
            const proj = (mx, my, mz) => this._project(camera, mx, my, mz, cx, cy, scale);

            // Every quad is grown by a hair past its true geometric boundary so it
            // overlaps its neighbors slightly instead of sharing an exact edge with
            // them. Canvas fills adjacent polygons independently (no shared-edge
            // rasterization), so exact edges leave sub-pixel anti-aliasing seams —
            // across a mesh this dense (10,000+ cells) that reads as a distracting
            // moire texture, and at grazing viewing angles those seams widen into
            // visible gaps of background showing through. The overlap trades a
            // (invisible) fraction of a cell's size for closing that gap.
            const bleedX = (xAt(1) - xAt(0)) * 0.06;
            const bleedZ = (zAt(1) - zAt(0)) * 0.06;
            const bleedY = heightScale * 0.01;

            for (let i = 0; i < nx; i++) {
                const x0 = xAt(i), x1 = xAt(i + 1);
                for (let j = 0; j < ny; j++) {
                    const z0 = zAt(j), z1 = zAt(j + 1);
                    const hHere = heights[i][j];
                    const t = normalize(grid.get(i, j));

                    const s00 = proj(x0 - bleedX, hHere, z0 - bleedZ), s10 = proj(x1 + bleedX, hHere, z0 - bleedZ),
                          s11 = proj(x1 + bleedX, hHere, z1 + bleedZ), s01 = proj(x0 - bleedX, hHere, z1 + bleedZ);
                    quads.push({ s00, s10, s11, s01, t, depth: (s00.depth + s10.depth + s11.depth + s01.depth) * 0.25 });

                    // Walls at a fixed x, spanning z (the left/right risers).
                    const pushWallX = (yLow, yHigh, x, zA, zB) => {
                        if (yHigh - yLow < 1e-6) return;
                        const w0 = proj(x, yLow - bleedY, zA - bleedZ), w1 = proj(x, yLow - bleedY, zB + bleedZ),
                              w2 = proj(x, yHigh + bleedY, zB + bleedZ), w3 = proj(x, yHigh + bleedY, zA - bleedZ);
                        quads.push({ s00: w0, s10: w1, s11: w2, s01: w3, t, depth: (w0.depth + w1.depth + w2.depth + w3.depth) * 0.25 });
                    };
                    // Walls at a fixed z, spanning x (the down/up risers).
                    const pushWallZ = (yLow, yHigh, z, xA, xB) => {
                        if (yHigh - yLow < 1e-6) return;
                        const w0 = proj(xA - bleedX, yLow - bleedY, z), w1 = proj(xB + bleedX, yLow - bleedY, z),
                              w2 = proj(xB + bleedX, yHigh + bleedY, z), w3 = proj(xA - bleedX, yHigh + bleedY, z);
                        quads.push({ s00: w0, s10: w1, s11: w2, s01: w3, t, depth: (w0.depth + w1.depth + w2.depth + w3.depth) * 0.25 });
                    };

                    const hLeft = i > 0 ? heights[i - 1][j] : null;
                    if (hLeft === null) pushWallX(0, hHere, x0, z0, z1);
                    else if (hLeft < hHere - wallEps) pushWallX(hLeft, hHere, x0, z0, z1);

                    const hRight = i < nx - 1 ? heights[i + 1][j] : null;
                    if (hRight === null) pushWallX(0, hHere, x1, z0, z1);
                    else if (hRight < hHere - wallEps) pushWallX(hRight, hHere, x1, z0, z1);

                    const hDown = j > 0 ? heights[i][j - 1] : null;
                    if (hDown === null) pushWallZ(0, hHere, z0, x0, x1);
                    else if (hDown < hHere - wallEps) pushWallZ(hDown, hHere, z0, x0, x1);

                    const hUp = j < ny - 1 ? heights[i][j + 1] : null;
                    if (hUp === null) pushWallZ(0, hHere, z1, x0, x1);
                    else if (hUp < hHere - wallEps) pushWallZ(hUp, hHere, z1, x0, x1);
                }
            }
        }

        render() {
            const ctx = this.ctx, canvas = this.canvas;
            const w = canvas.width, h = canvas.height;
            ctx.clearRect(0, 0, w, h);

            const grid = this.grid;
            if (!grid || grid.nx === 0 || grid.ny === 0) return;

            const nx = grid.nx, ny = grid.ny;
            const min = grid.min, max = grid.max;
            const range = max - min;
            const normalize = (v) => range > 0 ? (v - min) / range : 0.5;

            const cx = w / 2, cy = h / 2 + h * 0.08;
            const scale = Math.min(w, h) * 0.42 * this.zoom;
            const heightScale = 0.7;
            const camera = this._makeCamera([0, heightScale / 2, 0]);

            const quads = [];
            this._buildSteppedQuads(grid, nx, ny, normalize, heightScale, camera, cx, cy, scale, quads);
            quads.sort((a, b) => b.depth - a.depth);

            const drawStroke = (nx * ny) <= 2500;
            if (drawStroke) { ctx.strokeStyle = 'rgba(0,0,0,0.18)'; ctx.lineWidth = 0.5; }

            for (const q of quads) {
                ctx.fillStyle = this._colorFor(q.t);
                ctx.beginPath();
                ctx.moveTo(q.s00.sx, q.s00.sy);
                ctx.lineTo(q.s10.sx, q.s10.sy);
                ctx.lineTo(q.s11.sx, q.s11.sy);
                ctx.lineTo(q.s01.sx, q.s01.sy);
                ctx.closePath();
                ctx.fill();
                if (drawStroke) ctx.stroke();
            }
        }
    }

    ICEBURN.Surface3D = Surface3D;
})(window.ICEBURN);
