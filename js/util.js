// ICE-BURN (JS) - shared array helpers
// Original: implicit via C# multidimensional arrays in ICEBURN.solver.XYDiffusionSolver / ICEBURN.dataSet
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    function make1D(n, fill) {
        return new Array(n).fill(fill === undefined ? 0 : fill);
    }

    function make2D(nx, ny, fill) {
        const a = new Array(nx);
        for (let i = 0; i !== nx; i++) a[i] = make1D(ny, fill);
        return a;
    }

    function make3D(ng, nx, ny, fill) {
        const a = new Array(ng);
        for (let g = 0; g !== ng; g++) a[g] = make2D(nx, ny, fill);
        return a;
    }

    ICEBURN.util = { make1D, make2D, make3D };
})(window.ICEBURN);
