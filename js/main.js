// ICE-BURN (JS) - UI layer.
// Port of the interaction model in Form1.cs (core grid editing, assembly table,
// undo/redo, flip, burnup run loop) rebuilt on <canvas> instead of WinForms/DirectX.
(function () {
    'use strict';

    const ICEBURN = window.ICEBURN;
    const colorUtil = ICEBURN.colorUtil;

    // ---- state -------------------------------------------------------------
    const state = {
        coreData: null,
        slv: null,
        history: null,
        selectedRow: 0,
        isMarking: false,
        asyMarking: { x: -1, y: -1 },
        numberBlock: { x: 0, y: 0 },
        burnupRunning: false,
        fileName: '',
        distMode: 0,
        coreMode: 'swap' // 'load' (装荷) or 'swap' (交換) -- default matches the pre-existing right-click/long-press behavior
    };

    // ---- DOM refs ------------------------------------------------------------
    const $ = (id) => document.getElementById(id);
    const btnOpen = $('btnOpen');
    const fileInput = $('fileInput');
    const btnSave = $('btnSave');
    const fileNameLabel = $('fileName');
    const appMain = $('appMain');
    const coreCanvas = $('coreCanvas');
    const distCanvas = $('distCanvas');
    const colorBarCanvas = $('colorBarCanvas');
    const colorBarMax = $('colorBarMax');
    const colorBarMin = $('colorBarMin');
    const distSelect = $('distSelect');
    const assemblyTableBody = $('assemblyTableBody');
    const infoBox = $('infoBox');
    const btnUndo = $('btnUndo');
    const btnRedo = $('btnRedo');
    const btnFlipH = $('btnFlipH');
    const btnFlipV = $('btnFlipV');
    const btnFlipD = $('btnFlipD');
    const btnBurnStart = $('btnBurnStart');
    const btnBurnStop = $('btnBurnStop');
    const deltaBurnupInput = $('deltaBurnup');
    const burnupLimitInput = $('burnupLimit');
    const chkAdjoint = $('chkAdjoint');
    const btnModeLoad = $('btnModeLoad');
    const btnModeSwap = $('btnModeSwap');

    const colormap = new ICEBURN.Colormap(); // 280deg(purple) -> 0deg(red), matches ColorMap.Colormap()

    // ---- color helpers ---------------------------------------------------
    function rgbToHex(rgb) {
        return '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
    }
    function hexToRgb(hex) {
        const n = parseInt(hex.slice(1), 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    // ---- core grid (loading pattern editor) --------------------------------
    function updateBlockSize() {
        const asyID = state.coreData.asyID;
        state.numberBlock = { x: asyID.length, y: asyID.length ? asyID[0].length : 0 };
    }

    function clampPoint(pos) {
        const nb = state.numberBlock;
        return {
            x: Math.max(0, Math.min(nb.x - 1, pos.x)),
            y: Math.max(0, Math.min(nb.y - 1, pos.y))
        };
    }

    function clearMarking() {
        state.asyMarking = { x: -1, y: -1 };
        state.isMarking = false;
        updateFlipButtons();
    }

    function updateFlipButtons() {
        const enabled = state.isMarking && !state.burnupRunning;
        btnFlipH.disabled = !enabled;
        btnFlipV.disabled = !enabled;
        btnFlipD.disabled = !enabled;
    }

    function drawCoreCanvas() {
        const ctx = coreCanvas.getContext('2d');
        const { coreData, numberBlock } = state;
        const w = coreCanvas.width, h = coreCanvas.height;
        ctx.clearRect(0, 0, w, h);
        if (numberBlock.x === 0 || numberBlock.y === 0) return;

        const bx = w / numberBlock.x, by = h / numberBlock.y;

        for (let j = 0; j !== numberBlock.y; j++) {
            for (let i = 0; i !== numberBlock.x; i++) {
                const px = i * bx, py = j * by;
                if (state.isMarking && state.asyMarking.x === i && state.asyMarking.y === j) {
                    ctx.fillStyle = '#333';
                    ctx.fillRect(px, py, bx, by);
                    ctx.fillStyle = '#fff';
                    ctx.font = `${Math.max(8, Math.min(bx, by) * 0.5)}px sans-serif`;
                    ctx.fillText('†', px + 2, py + by * 0.7);
                    continue;
                }
                const asyIdx = coreData.asyID[i][j];
                const item = coreData.items[asyIdx];
                const bup = coreData.burnupAsyAve[i][j];
                const rgb = colorUtil.getRegionColorBup(item.color, bup);
                ctx.fillStyle = colorUtil.rgbToCss(rgb);
                ctx.fillRect(px + 0.5, py + 0.5, bx - 1, by - 1);

                if (bup > 1) {
                    ctx.fillStyle = '#000';
                    ctx.font = `${Math.max(7, Math.min(bx, by) * 0.28)}px "Times New Roman", serif`;
                    ctx.fillText(bup.toFixed(0), px + 2, py + by * 0.75);
                }
            }
        }

        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.lineWidth = 1;
        for (let j = 0; j <= numberBlock.y; j++) {
            ctx.beginPath(); ctx.moveTo(0, j * by); ctx.lineTo(numberBlock.x * bx, j * by); ctx.stroke();
        }
        for (let i = 0; i <= numberBlock.x; i++) {
            ctx.beginPath(); ctx.moveTo(i * bx, 0); ctx.lineTo(i * bx, numberBlock.y * by); ctx.stroke();
        }
    }

    function getRowBurnupValue(row) {
        const input = assemblyTableBody.querySelectorAll('tr')[row]?.querySelector('.bup-input');
        const v = parseFloat(input ? input.value : '0');
        return Number.isFinite(v) ? v : 0;
    }

    function fillRectangleAssemblyID(pos1, pos2, asyID, bup) {
        pos1 = clampPoint(pos1);
        pos2 = clampPoint(pos2);
        const startX = Math.min(pos1.x, pos2.x), endX = Math.max(pos1.x, pos2.x);
        const startY = Math.min(pos1.y, pos2.y), endY = Math.max(pos1.y, pos2.y);
        for (let j = startY; j <= endY; j++)
            for (let i = startX; i <= endX; i++)
                state.coreData.setAssemblyID({ x: i, y: j }, asyID, bup);
    }

    function updateCoreKeff(isBurnupInitialize) {
        state.slv.calcKeff();
        if (isBurnupInitialize) state.coreData.setBurnupCoreAveInitial();
        state.history.push(state.coreData);
        clearMarking();
        updateUndoRedoButtons();
        redrawAll();
    }

    // Core grid interaction model: a 装荷/交換 (load/swap) mode toggle next to
    // the canvas decides what a tap does, and long-press (or right-click) is
    // always the marker gesture -- this maps the same handful of primitives
    // onto both mouse buttons and touch gestures (which have no buttons):
    //   tap / left-click        -> coreTapAction    (mode-dependent: place, fill, mark, or swap)
    //   long-press / right-click -> coreMarkerAction (set / move / clear the marker only)
    //   two-finger tap / middle-click -> coreInfoAction (unchanged, mode-independent)
    function setCoreMode(mode) {
        state.coreMode = mode;
        btnModeLoad.classList.toggle('active', mode === 'load');
        btnModeLoad.setAttribute('aria-pressed', String(mode === 'load'));
        btnModeSwap.classList.toggle('active', mode === 'swap');
        btnModeSwap.setAttribute('aria-pressed', String(mode === 'swap'));
    }
    btnModeLoad.addEventListener('click', () => setCoreMode('load'));
    btnModeSwap.addEventListener('click', () => setCoreMode('swap'));
    setCoreMode(state.coreMode);

    function clientToCoreCell(clientX, clientY) {
        const { numberBlock } = state;
        const rect = coreCanvas.getBoundingClientRect();
        const scaleX = coreCanvas.width / rect.width, scaleY = coreCanvas.height / rect.height;
        const mx = (clientX - rect.left) * scaleX, my = (clientY - rect.top) * scaleY;
        const bx = coreCanvas.width / numberBlock.x, by = coreCanvas.height / numberBlock.y;
        const now = { x: Math.floor(mx / bx), y: Math.floor(my / by) };
        if (now.x >= numberBlock.x || now.y >= numberBlock.y || now.x < 0 || now.y < 0) return null;
        return now;
    }

    function canEditCore() {
        const { coreData, numberBlock } = state;
        if (!coreData || numberBlock.x === 0 || numberBlock.y === 0) return false;
        if (state.burnupRunning) {
            alert('燃焼計算中に装荷パターンを変更できません');
            return false;
        }
        return true;
    }

    function coreLoadTap(now) { // 装荷 mode: place the selected assembly, or fill to the marker
        const { coreData } = state;
        const row = state.selectedRow;
        const bup = getRowBurnupValue(row);
        if (!state.isMarking) {
            coreData.setAssemblyID(now, row, bup);
            state.slv.ClearKeff = true; state.slv.ClearFlux = true;
            updateCoreKeff(true);
        } else if (!(now.x === state.asyMarking.x && now.y === state.asyMarking.y && coreData.asyID[now.x][now.y] === row)) {
            fillRectangleAssemblyID(now, state.asyMarking, row, bup);
            state.slv.ClearKeff = true; state.slv.ClearFlux = true;
            updateCoreKeff(true);
        }
    }

    function coreSwapTap(now) { // 交換 mode: set the marker, or swap with it
        const { coreData } = state;
        if (!state.isMarking) {
            state.asyMarking = now;
            state.isMarking = true;
            updateFlipButtons();
            drawCoreCanvas();
        } else if (now.x === state.asyMarking.x && now.y === state.asyMarking.y) {
            clearMarking();
            drawCoreCanvas();
        } else if (coreData.counterChange(now, state.asyMarking)) {
            updateCoreKeff(false);
        } else {
            clearMarking();
            drawCoreCanvas();
        }
    }

    function coreTapAction(now) { // left-click / short tap: dispatches to the active mode
        if (!canEditCore()) return;
        if (state.coreMode === 'load') coreLoadTap(now);
        else coreSwapTap(now);
    }

    function coreMarkerAction(now) { // right-click / long-press: set, move, or clear the marker (mode-independent)
        if (!canEditCore()) return;
        if (!state.isMarking) {
            state.asyMarking = now;
            state.isMarking = true;
            updateFlipButtons();
            drawCoreCanvas();
        } else if (now.x === state.asyMarking.x && now.y === state.asyMarking.y) {
            clearMarking();
            drawCoreCanvas();
        } else {
            state.asyMarking = now; // move the marker to the new cell
            drawCoreCanvas();
        }
    }

    function coreInfoAction(now) { // middle-click / two-finger tap: show cell info
        if (!canEditCore()) return;
        const { coreData } = state;
        const asyIdx = coreData.asyID[now.x][now.y];
        alert(`(${now.x}, ${now.y}): ${coreData.items[asyIdx].name}, ${coreData.burnupAsyAve[now.x][now.y].toFixed(2)} [GWd/t]`);
    }

    coreCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
    coreCanvas.addEventListener('mousedown', (e) => {
        const now = clientToCoreCell(e.clientX, e.clientY);
        if (!now) return;
        if (e.button === 0) coreTapAction(now);
        else if (e.button === 2) coreMarkerAction(now);
        else if (e.button === 1) { e.preventDefault(); coreInfoAction(now); }
    });

    // Touch: a mouse has three buttons but a finger doesn't, so the actions
    // above are remapped onto gestures instead --
    //   tap            -> coreTapAction (mirrors left-click)
    //   long-press      -> coreMarkerAction (mirrors right-click)
    //   two-finger tap -> coreInfoAction (mirrors middle-click)
    const CORE_LONG_PRESS_MS = 500;
    const CORE_MOVE_CANCEL_PX = 10;
    let coreTouch = null;

    function clearCoreTouch() {
        if (coreTouch && coreTouch.timer) clearTimeout(coreTouch.timer);
        coreTouch = null;
    }

    coreCanvas.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) {
            clearCoreTouch();
            const t0 = e.touches[0], t1 = e.touches[1];
            const cell = clientToCoreCell((t0.clientX + t1.clientX) / 2, (t0.clientY + t1.clientY) / 2);
            coreTouch = { twoFinger: true, startTime: Date.now(), cell };
            return;
        }
        if (e.touches.length !== 1) { clearCoreTouch(); return; }
        const touch = e.touches[0];
        const cell = clientToCoreCell(touch.clientX, touch.clientY);
        if (!cell) { coreTouch = null; return; }
        coreTouch = {
            startX: touch.clientX, startY: touch.clientY, cell, longPressed: false, twoFinger: false,
            timer: setTimeout(() => {
                if (!coreTouch) return;
                coreTouch.longPressed = true;
                if (navigator.vibrate) navigator.vibrate(15);
                coreMarkerAction(coreTouch.cell);
            }, CORE_LONG_PRESS_MS)
        };
    }, { passive: true });

    coreCanvas.addEventListener('touchmove', (e) => {
        if (!coreTouch || coreTouch.twoFinger || e.touches.length !== 1) return;
        const touch = e.touches[0];
        if (Math.hypot(touch.clientX - coreTouch.startX, touch.clientY - coreTouch.startY) > CORE_MOVE_CANCEL_PX) {
            clearCoreTouch(); // finger is scrolling/wandering, not holding on one cell
        }
    }, { passive: true });

    coreCanvas.addEventListener('touchend', (e) => {
        if (!coreTouch) return;
        e.preventDefault(); // suppress the browser's synthetic mousedown/click so the action doesn't fire twice
        if (coreTouch.twoFinger) {
            if (coreTouch.cell && Date.now() - coreTouch.startTime < CORE_LONG_PRESS_MS) coreInfoAction(coreTouch.cell);
        } else if (!coreTouch.longPressed) {
            coreTapAction(coreTouch.cell);
        }
        clearCoreTouch();
    }, { passive: false });

    coreCanvas.addEventListener('touchcancel', clearCoreTouch);
    coreCanvas.style.touchAction = 'none';

    // ---- assembly table ----------------------------------------------------
    // Name/burnup inputs used to be permanently editable and filled the whole
    // cell, so a plain click meant to select the row also focused the input
    // and dropped a text cursor into it -- a frequent source of accidental
    // edits. This makes a single click select-only; the field only becomes
    // editable (focused + text selected) on double-click, and reverts to
    // read-only once it loses focus or Enter/Escape is pressed.
    // dblclick doesn't exist as a touch gesture, and mobile browsers only
    // synthesize it from a double-tap under specific conditions -- this adds
    // an explicit double-tap detector alongside dblclick so the gesture is
    // reliable on phones/tablets too. preventDefault() on the second touchend
    // stops the browser's own synthetic mouse events from also firing (which
    // would otherwise double-invoke onDoubleTap).
    function bindDoubleTap(el, onDoubleTap) {
        el.addEventListener('dblclick', onDoubleTap);
        let lastTapTime = 0;
        el.addEventListener('touchend', (e) => {
            const now = Date.now();
            if (now - lastTapTime < 350) {
                e.preventDefault();
                lastTapTime = 0;
                onDoubleTap(e);
            } else {
                lastTapTime = now;
            }
        }, { passive: false });
    }

    function makeClickToEdit(input) {
        input.readOnly = true;
        input.tabIndex = -1;
        input.addEventListener('mousedown', (e) => {
            if (input.readOnly) e.preventDefault(); // block focus/cursor on a plain single click
        });
        const stopEdit = () => { input.readOnly = true; input.tabIndex = -1; };
        bindDoubleTap(input, () => {
            input.readOnly = false;
            input.tabIndex = 0;
            input.focus();
            input.select();
        });
        input.addEventListener('blur', stopEdit);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === 'Escape') { stopEdit(); input.blur(); }
        });
    }

    function updateAssemblyTable() {
        assemblyTableBody.innerHTML = '';
        state.coreData.items.forEach((item, idx) => {
            const tr = document.createElement('tr');
            if (idx === state.selectedRow) tr.classList.add('selected');

            const tdColor = document.createElement('td');
            tdColor.className = 'swatch-cell';
            const colorInput = document.createElement('input');
            colorInput.type = 'color';
            colorInput.value = rgbToHex(item.color);
            colorInput.tabIndex = -1;
            // pointer-events: none lets a plain click "pass through" to the
            // row underneath (selecting it) instead of popping the native
            // color-picker dialog. Double-click on the cell opens it instead.
            colorInput.style.pointerEvents = 'none';
            colorInput.addEventListener('input', () => {
                item.color = hexToRgb(colorInput.value);
                drawCoreCanvas();
            });
            tdColor.appendChild(colorInput);
            bindDoubleTap(tdColor, () => {
                try {
                    if (typeof colorInput.showPicker === 'function') colorInput.showPicker();
                    else colorInput.click();
                } catch {
                    colorInput.click(); // some browsers (older Safari) support click() but not showPicker()
                }
            });

            const tdName = document.createElement('td');
            const nameInput = document.createElement('input');
            nameInput.type = 'text';
            nameInput.value = item.name;
            nameInput.addEventListener('change', () => { item.name = nameInput.value; });
            makeClickToEdit(nameInput);
            tdName.appendChild(nameInput);

            const tdBup = document.createElement('td');
            const bupInput = document.createElement('input');
            bupInput.type = 'number';
            bupInput.className = 'bup-input';
            bupInput.step = '0.1';
            bupInput.value = '0.0';
            makeClickToEdit(bupInput);
            tdBup.appendChild(bupInput);

            tr.appendChild(tdColor); tr.appendChild(tdName); tr.appendChild(tdBup);
            tr.addEventListener('mousedown', () => {
                state.selectedRow = idx;
                assemblyTableBody.querySelectorAll('tr').forEach(r => r.classList.remove('selected'));
                tr.classList.add('selected');
            });

            assemblyTableBody.appendChild(tr);
        });
    }

    // ---- distribution view --------------------------------------------------
    function populateDistSelect() {
        distSelect.innerHTML = '';
        const opts = ['相対出力'];
        for (let g = 0; g !== state.coreData.NG; g++) opts.push(`${g + 1}群の中性子束`);
        opts.push('無限増倍率');
        opts.push('燃焼度分布');
        opts.forEach((label, i) => {
            const opt = document.createElement('option');
            opt.value = String(i);
            opt.textContent = label;
            distSelect.appendChild(opt);
        });
        distSelect.selectedIndex = 0;
        state.distMode = 0;
    }

    // Returns {nx, ny, get(i,j), min, max, kind} for the currently selected distribution.
    function getDistributionGrid() {
        const { coreData, slv } = state;
        const x = coreData.x, y = coreData.y;
        const mode = state.distMode;
        const nModes = coreData.NG;

        if (mode === 0) { // relative power
            let max = 0;
            for (let i = 0; i !== x.totalNumberMesh; i++)
                for (let j = 0; j !== y.totalNumberMesh; j++)
                    if (slv.relativePower[i][j] > max) max = slv.relativePower[i][j];
            return { nx: x.totalNumberMesh, ny: y.totalNumberMesh, get: (i, j) => slv.relativePower[i][j], min: 0, max, kind: 'power' };
        } else if (mode >= 1 && mode <= nModes) {
            const g = mode - 1;
            return { nx: x.totalNumberMesh, ny: y.totalNumberMesh, get: (i, j) => slv.flux[g][i][j], min: 0, max: slv.getMaxFlux(g), kind: 'flux' };
        } else if (mode === nModes + 1) { // kinf
            // Kinf is only ever computed per assembly (region), but we broadcast it
            // across each region's fine mesh cells so it shares the same resolution
            // as the other distributions.
            let min = Infinity, max = -Infinity;
            for (let rx = 0; rx !== x.totalNumberRegion; rx++)
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const v = slv.getKinf(rx, ry);
                    if (v < min) min = v; if (v > max) max = v;
                }
            if (!Number.isFinite(min)) { min = 0; max = 0; }
            return {
                nx: x.totalNumberMesh, ny: y.totalNumberMesh,
                get: (i, j) => slv.getKinf(x.regionID[i], y.regionID[j]),
                min, max, kind: 'kinf'
            };
        } else { // burnup distribution
            return { nx: x.totalNumberMesh, ny: y.totalNumberMesh, get: (i, j) => coreData.burnup[i][j], min: coreData.burnupMin, max: coreData.burnupMax, kind: 'burnup' };
        }
    }

    const surface3d = new ICEBURN.Surface3D(distCanvas, colormap);

    function drawDistribution() {
        const grid = getDistributionGrid();
        surface3d.setData(grid);

        const min = grid.min, max = grid.max;
        drawColorBar();
        setColorBarLabel(min, min + (max - min) / 2, max, grid.kind);
    }

    function drawColorBar() {
        const ctx = colorBarCanvas.getContext('2d');
        const w = colorBarCanvas.width, h = colorBarCanvas.height;
        for (let i = 0; i < h; i++) {
            const value = (h - i) / h;
            const rgb = colormap.getColor(value);
            ctx.fillStyle = colorUtil.rgbToCss(rgb);
            ctx.fillRect(0, i, w, 1);
        }
    }

    function setColorBarLabel(min, middle, max, kind) {
        const fmt = (v) => {
            if (kind === 'flux') return v.toExponential(2);
            if (kind === 'power') return Math.round(v * 100) + '%';
            return v.toFixed(2);
        };
        colorBarMax.textContent = fmt(max);
        colorBarMin.textContent = fmt(min);
    }

    // ---- info box -------------------------------------------------------
    function updateInfoBox() {
        const { slv, coreData } = state;
        infoBox.style.color = slv.relativePowerMax >= 1.45 ? '#c0392b' : '';
        infoBox.textContent =
            `外部反復回数 = ${slv.countOuterIteration},  内部反復回数 = ${slv.countInnerIteration}\n` +
            `収束緩和因子 = ${slv.relaxationFactor.toFixed(5)}\n` +
            `Keff = ${slv.keff.toFixed(5)}\n` +
            `KeffCM = ${slv.keffCM.toFixed(5)}\n\n` +
            `最大相対出力 = ${slv.relativePowerMax.toFixed(5)}\n\n` +
            `初期炉心平均燃焼度 = ${coreData.burnupCoreAveInitial.toFixed(5)} [GWd/t]\n` +
            `今の炉心平均燃焼度 = ${coreData.burnupCoreAve.toFixed(5)} [GWd/t]\n` +
            `炉心平均燃焼度増分 = ${coreData.getDeltaBurnupCoreAve().toFixed(5)} [GWd/t]\n` +
            `最小燃焼度 = ${slv.BurnupMin.toFixed(5)} [GWd/t]\n` +
            `最大燃焼度 = ${slv.BurnupMax.toFixed(5)} [GWd/t]`;
    }

    function updateUndoRedoButtons() {
        btnUndo.disabled = !state.history.canUndo();
        btnRedo.disabled = !state.history.canRedo();
    }

    function redrawAll() {
        drawCoreCanvas();
        drawDistribution();
        updateInfoBox();
    }

    // ---- responsive canvas sizing --------------------------------------------
    // Canvas pixel size follows its container's actual box (both width AND
    // height) so the whole 2x2 layout fits inside one screen without a page
    // scrollbar, on any monitor: as the window gets shorter, the available
    // height shrinks the canvases (and, via the vmin-based root font-size in
    // style.css, the surrounding text) right along with it.
    // Fixed allowance for the colorbar strip + its gap beside the distribution
    // canvas. Reserving the same fixed amount from BOTH panels (rather than
    // measuring the colorbar's live rendered width) is what guarantees the two
    // canvases end up pixel-identical in size: the core panel simply carries a
    // matching strip of unused space instead of depending on layout timing.
    const COLORBAR_RESERVE = 76;
    // Same idea as COLORBAR_RESERVE, but for the 装荷/交換 mode toggle sitting
    // beside coreCanvas -- without this the canvas would be sized to the
    // wrap's full width and push the toggle out into the wrap's horizontal
    // scroll area instead of leaving it visible alongside the canvas.
    const CORE_MODE_RESERVE = 84;

    function resizeCanvases() {
        if (!state.coreData) return;

        const coreWrap = coreCanvas.parentElement;
        const distWrap = distCanvas.parentElement;

        const availW = Math.min(coreWrap.clientWidth - CORE_MODE_RESERVE, distWrap.clientWidth - COLORBAR_RESERVE);
        const availH = Math.min(coreWrap.clientHeight, distWrap.clientHeight);
        const size = Math.round(Math.max(220, Math.min(availW, availH)));

        if (coreCanvas.width !== size) { coreCanvas.width = size; coreCanvas.height = size; }
        if (distCanvas.width !== size) { distCanvas.width = size; distCanvas.height = size; }

        // The colorbar column sits beside distCanvas but its own wrap also
        // holds two label lines above/below the bar; shrink the bar itself to
        // leave room for them so the column never grows past distCanvas's height.
        const barH = Math.round(Math.max(60, size - 50));
        if (colorBarCanvas.height !== barH) colorBarCanvas.height = barH;

        redrawAll();
    }

    let resizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(resizeCanvases, 50);
    });

    // ---- undo / redo / flip -------------------------------------------------
    btnUndo.addEventListener('click', () => {
        if (!state.history.undo(state.coreData)) return;
        state.slv.ClearKeff = true; state.slv.ClearFlux = true;
        state.slv.calcKeff();
        clearMarking();
        updateUndoRedoButtons();
        redrawAll();
    });
    btnRedo.addEventListener('click', () => {
        if (!state.history.redo(state.coreData)) return;
        state.slv.ClearKeff = true; state.slv.ClearFlux = true;
        state.slv.calcKeff();
        clearMarking();
        updateUndoRedoButtons();
        redrawAll();
    });

    btnFlipH.addEventListener('click', () => {
        if (!state.coreData || !state.isMarking) return;
        state.coreData.flipHorizontall(state.asyMarking);
        state.slv.calcKeff();
        state.slv.ClearKeff = false; state.slv.ClearFlux = false;
        updateCoreKeff(false);
        state.slv.ClearKeff = true; state.slv.ClearFlux = true;
    });
    btnFlipV.addEventListener('click', () => {
        if (!state.coreData || !state.isMarking) return;
        state.coreData.flipVertical(state.asyMarking);
        state.slv.ClearKeff = false; state.slv.ClearFlux = false;
        updateCoreKeff(false);
        state.slv.ClearKeff = true; state.slv.ClearFlux = true;
    });
    btnFlipD.addEventListener('click', () => {
        if (!state.coreData || !state.isMarking) return;
        state.coreData.flipHorizontall(state.asyMarking);
        state.coreData.flipVertical(state.asyMarking);
        state.slv.ClearKeff = false; state.slv.ClearFlux = false;
        updateCoreKeff(false);
        state.slv.ClearKeff = true; state.slv.ClearFlux = true;
    });

    // ---- burnup run loop -----------------------------------------------------
    function sleep0() { return new Promise((resolve) => setTimeout(resolve, 0)); }

    async function runBurnup() {
        state.burnupRunning = true;
        setBurnControlsEnabled(false);
        clearMarking();

        const slv = state.slv, coreData = state.coreData;
        slv.ClearKeff = true; slv.ClearFlux = true;
        const deltaBurnup = parseFloat(deltaBurnupInput.value) || 0.5;
        const limit = parseFloat(burnupLimitInput.value) || 10;

        do {
            slv.calcBurn(deltaBurnup);
            redrawAll();
            slv.ClearKeff = false; slv.ClearFlux = false;
            await sleep0();
        } while (state.burnupRunning && slv.BurnupMin > 0 && coreData.getDeltaBurnupCoreAve() < limit);

        slv.ClearKeff = true; slv.ClearFlux = true;
        state.history.push(coreData);
        state.burnupRunning = false;
        setBurnControlsEnabled(true);
        updateUndoRedoButtons();
    }

    function setBurnControlsEnabled(enabled) {
        btnBurnStart.disabled = !enabled;
        btnBurnStop.disabled = enabled;
        chkAdjoint.disabled = !enabled;
        updateFlipButtons();
        btnUndo.disabled = !enabled || !state.history.canUndo();
        btnRedo.disabled = !enabled || !state.history.canRedo();
    }

    btnBurnStart.addEventListener('click', () => { if (!state.burnupRunning) runBurnup(); });
    btnBurnStop.addEventListener('click', () => { state.burnupRunning = false; });

    chkAdjoint.addEventListener('change', () => {
        state.coreData.setAdjointCrossSection(chkAdjoint.checked);
        btnBurnStart.disabled = chkAdjoint.checked;
        state.slv.ClearKeff = true; state.slv.ClearFlux = true;
        state.slv.calcKeff();
        redrawAll();
    });

    distSelect.addEventListener('change', () => {
        state.distMode = parseInt(distSelect.value, 10);
        drawDistribution();
    });

    // ---- file open / save ----------------------------------------------------
    btnOpen.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
        const file = fileInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const data = JSON.parse(reader.result);
                loadCoreFromData(data, file.name);
            } catch (err) {
                alert('入力ファイルを正しく読み込むことができませんでした\n' + err.message);
            }
        };
        reader.readAsText(file, 'utf-8');
        fileInput.value = '';
    });

    btnSave.addEventListener('click', () => {
        const data = state.coreData.toJSON();
        data.solver = state.slv.toJSON();
        const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = state.fileName || 'ICE-BURN.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    });

    function loadCoreFromData(data, fileName) {
        const coreData = new ICEBURN.CoreData(2); // エネルギー群、2群に決め打ち (元実装踏襲)
        coreData.fromJSON(data);
        const slv = new ICEBURN.XYDiffusionSolver(coreData);
        slv.fromJSON(data);
        slv.update();

        state.coreData = coreData;
        state.slv = slv;
        state.history = new ICEBURN.HistoryManager(99);
        state.selectedRow = 0;
        state.fileName = fileName || '';
        clearMarking();
        updateBlockSize();

        appMain.hidden = false;
        fileNameLabel.textContent = fileName || '(未読み込み)';
        btnSave.disabled = false;

        updateAssemblyTable();
        populateDistSelect();

        slv.ClearKeff = true; slv.ClearFlux = true;
        slv.calcKeff();
        coreData.setBurnupCoreAveInitial();
        state.history.refresh(coreData);
        updateUndoRedoButtons();

        btnBurnStart.disabled = false;
        chkAdjoint.disabled = false;
        chkAdjoint.checked = false;
        setBurnControlsEnabled(true);

        resizeCanvases();
    }
})();
