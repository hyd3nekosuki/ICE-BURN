// ICE-BURN (JS) - Port of solver/XYDiffusionSolver.cs
// Two-group (or N-group) XY finite-difference neutron diffusion solver with CMFD
// (coarse mesh finite difference) acceleration, plus the burnup-stepping routine.
//
// This is a line-by-line port of the original C# algorithm: variable names, loop
// structure and boundary-condition branches intentionally mirror the source so the
// numerical behaviour (including its original quirks) is preserved.
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    const util = ICEBURN.util;
    const BC = ICEBURN.BoundaryCondition;

    class XYDiffusionSolver {
        constructor(coreData) {
            this.coreData = coreData;

            this.countOuterIteration = 0;
            this.countInnerIterationTmp = 0;
            this.countInnerIteration = 0;

            this.keff = 0;
            this.keffCM = 0;
            this.relaxationFactor = 1;
            this.relativePowerMax = 0;

            this.OuterIterationMax = 100;
            this.InnerIterationMax = 10;
            this.OuterIterationCMMax = 100;
            this.InnerIterationCMMax = 10;
            this.CMFDPerOuterIteraion = 1;

            this.ClearKeff = true;
            this.ClearFlux = true;

            // false (default): legacy DAve = flux-weighted average of the fine-mesh
            //   diffusion coefficients, clamped below by DLimit.
            // true: adds a max(lengthX,lengthY)/4 geometric term to that average
            //   before the DLimit clamp (see _calcHomogenizedXSAll/_calcHomogenizedXS).
            this.useAGD = false;

            this._epsKeff = 1e-6;
            this._epsFlux = 5e-6;
            this._epsKeffCM = this._epsKeff / 10;
            this._epsFluxCM = this._epsFlux / 10;
        }

        get EpsKeff() { return this._epsKeff; }
        set EpsKeff(v) { this._epsKeff = v; this._epsKeffCM = v / 10; }
        get EpsFlux() { return this._epsFlux; }
        set EpsFlux(v) { this._epsFlux = v; this._epsFluxCM = v / 10; }

        get BurnupCoreAve() { return this.coreData.burnupCoreAve; }
        get BurnupMin() { return this.coreData.burnupMin; }
        get BurnupMax() { return this.coreData.burnupMax; }

        fromJSON(data) {
            const s = (data && data.solver) || {};
            if (s.outerIterationMax != null) this.OuterIterationMax = s.outerIterationMax;
            if (s.innerIterationMax != null) this.InnerIterationMax = s.innerIterationMax;
            if (s.outerIterationCMMax != null) this.OuterIterationCMMax = s.outerIterationCMMax;
            if (s.innerIterationCMMax != null) this.InnerIterationCMMax = s.innerIterationCMMax;
            if (s.cmfdPerOuterIteration != null) this.CMFDPerOuterIteraion = s.cmfdPerOuterIteration;
            if (s.epsKeff != null) this.EpsKeff = s.epsKeff;
            if (s.epsFlux != null) this.EpsFlux = s.epsFlux;
        }

        toJSON() {
            return {
                outerIterationMax: this.OuterIterationMax,
                innerIterationMax: this.InnerIterationMax,
                outerIterationCMMax: this.OuterIterationCMMax,
                innerIterationCMMax: this.InnerIterationCMMax,
                cmfdPerOuterIteration: this.CMFDPerOuterIteraion,
                epsKeff: this.EpsKeff,
                epsFlux: this.EpsFlux
            };
        }

        // (Re)allocates every work array to match the current core geometry. Must be
        // called whenever a new core is loaded.
        update() {
            const coreData = this.coreData;
            const nmeshX = coreData.x.totalNumberMesh, nmeshY = coreData.y.totalNumberMesh;
            const nregX = coreData.x.totalNumberRegion, nregY = coreData.y.totalNumberRegion;
            const ng = coreData.NG;

            const max = Math.max(nmeshX, nmeshY);
            this.B = util.make1D(max, 0);

            this.fission = util.make2D(nmeshX, nmeshY, 0);
            this.relativePower = util.make2D(nmeshX, nmeshY, 0);
            this.Q = util.make2D(nmeshX, nmeshY, 0);
            this.QCM = util.make2D(nregX, nregY, 0);
            this.fluxAve = util.make2D(nregX, nregY, 0);
            this.fluxCM = util.make2D(nregX, nregY, 0);
            this.DAve = util.make2D(nregX, nregY, 0);
            this.SigAAve = util.make2D(nregX, nregY, 0);
            this.NuSigFAve = util.make2D(nregX, nregY, 0);

            this.DcorX = util.make2D(nregX + 1, nregY, 0);
            this.DcorY = util.make2D(nregX, nregY + 1, 0);

            this.AxmCM = util.make2D(nregX, nregY, 0);
            this.AxpCM = util.make2D(nregX, nregY, 0);
            this.AymCM = util.make2D(nregX, nregY, 0);
            this.AypCM = util.make2D(nregX, nregY, 0);
            this.LxCM = util.make2D(nregX, nregY, 0);
            this.UxCM = util.make2D(nregX, nregY, 0);
            this.LyCM = util.make2D(nregX, nregY, 0);
            this.UyCM = util.make2D(nregX, nregY, 0);

            this.flux = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Axm = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Axp = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Aym = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Ayp = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Lx = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Ux = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Ly = util.make3D(ng, nmeshX, nmeshY, 0);
            this.Uy = util.make3D(ng, nmeshX, nmeshY, 0);
        }

        _initializeFlux(value) {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            for (let g = 0; g !== coreData.NG; g++)
                for (let i = 0; i !== x.totalNumberMesh; i++)
                    for (let j = 0; j !== y.totalNumberMesh; j++)
                        this.flux[g][i][j] = value;
        }

        _calcAMatrix() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const { Axm, Axp, Aym, Ayp, Lx, Ux, Ly, Uy } = this;

            for (let g = 0; g !== coreData.NG; g++) {
                for (let i = 0; i !== x.totalNumberMesh; i++) {
                    const rx = x.regionID[i];
                    const dx0 = x.meshWidth(rx);
                    const dxm = dx0, dxp = dx0;

                    for (let j = 0; j !== y.totalNumberMesh; j++) {
                        const ry = y.regionID[j];
                        const dy0 = y.meshWidth(ry);
                        const dym = dy0, dyp = dy0;

                        const z0 = coreData.asyID[rx][ry];
                        const asyData = coreData.items[z0];
                        asyData.setBurnup(burnup[i][j]);
                        const D0 = asyData.d(g);
                        let A0Now = asyData.sigR(g);

                        let AxmNow;
                        if (i === 0) {
                            if (x.bcm === BC.Vacuum) {
                                AxmNow = -D0 / ((2.1312 * D0 + 0.5 * dx0) * dx0);
                            } else if (x.bcm === BC.Reflective) {
                                AxmNow = 0;
                            } else if (x.bcm === BC.Periodic) {
                                const rm = x.regionID[x.totalNumberMesh - 1];
                                const zm = coreData.asyID[rm][ry];
                                const DM = coreData.D(zm, g, burnup[x.totalNumberMesh - 1][j]);
                                AxmNow = -2.0 * DM * D0 / ((DM * dx0 + D0 * x.meshWidth(rm)) * dx0);
                            } else if (x.bcm === BC.Rotational) {
                                const zm = coreData.asyID[ry][rx];
                                const DM = coreData.D(zm, g, burnup[j][i]);
                                AxmNow = -2.0 * DM * D0 / ((DM * dx0 + D0 * y.meshWidth(rx)) * dx0);
                            } else if (x.bcm === BC.Albedo) {
                                const albedo = x.albedoM;
                                AxmNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dx0) * dx0);
                            } else {
                                AxmNow = 0;
                            }
                        } else {
                            AxmNow = Axp[g][i - 1][j] * (dxm / dx0);
                        }

                        let AxpNow;
                        if (i === (x.totalNumberMesh - 1)) {
                            if (x.bcp === BC.Vacuum) {
                                AxpNow = -D0 / ((2.1312 * D0 + 0.5 * dx0) * dx0);
                            } else if (x.bcp === BC.Reflective) {
                                AxpNow = 0;
                            } else if (x.bcp === BC.Periodic) {
                                const rp = x.regionID[0];
                                const zp = coreData.asyID[rp][ry];
                                const DP = coreData.D(zp, g, burnup[0][j]);
                                AxpNow = -2.0 * D0 * DP / ((D0 * x.meshWidth(rp) + DP * dx0) * dx0);
                            } else if (x.bcp === BC.Albedo) {
                                const albedo = x.albedoP;
                                AxpNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dx0) * dx0);
                            } else {
                                AxpNow = 0;
                            }
                        } else {
                            const rp = x.regionID[i + 1];
                            const zp = coreData.asyID[rp][ry];
                            const DP = coreData.D(zp, g, burnup[i + 1][j]);
                            const dxpLocal = x.meshWidth(rp);
                            AxpNow = -2.0 * D0 * DP / ((D0 * dxpLocal + DP * dx0) * dx0);
                        }

                        let AymNow;
                        if (j === 0) {
                            if (y.bcm === BC.Vacuum) {
                                AymNow = -D0 / ((2.1312 * D0 + 0.5 * dy0) * dy0);
                            } else if (y.bcm === BC.Reflective) {
                                AymNow = 0;
                            } else if (y.bcm === BC.Periodic) {
                                const rm = y.regionID[y.totalNumberMesh - 1];
                                const zm = coreData.asyID[rx][rm];
                                const DM = coreData.D(zm, g, burnup[i][y.totalNumberMesh - 1]);
                                AymNow = -2.0 * DM * D0 / ((DM * dy0 + D0 * y.meshWidth(rm)) * dy0);
                            } else if (y.bcm === BC.Rotational) {
                                const zm = coreData.asyID[ry][rx];
                                const DM = coreData.D(zm, g, burnup[j][i]);
                                AymNow = -2.0 * DM * D0 / ((DM * dy0 + D0 * x.meshWidth(ry)) * dy0);
                            } else if (y.bcm === BC.Albedo) {
                                const albedo = y.albedoM;
                                AymNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dy0) * dy0);
                            } else {
                                AymNow = 0;
                            }
                        } else {
                            AymNow = Ayp[g][i][j - 1] * (dym / dy0);
                        }

                        let AypNow;
                        if (j === (y.totalNumberMesh - 1)) {
                            if (y.bcp === BC.Vacuum) {
                                AypNow = -D0 / ((2.1312 * D0 + 0.5 * dy0) * dy0);
                            } else if (y.bcp === BC.Reflective) {
                                AypNow = 0;
                            } else if (y.bcp === BC.Periodic) {
                                const rp = y.regionID[0];
                                const zp = coreData.asyID[rx][rp];
                                const DP = coreData.D(zp, g, burnup[i][0]);
                                AypNow = -2.0 * D0 * DP / ((D0 * y.meshWidth(rp) + DP * dy0) * dy0);
                            } else if (y.bcp === BC.Albedo) {
                                const albedo = y.albedoP;
                                AypNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dy0) * dy0);
                            } else {
                                AypNow = 0;
                            }
                        } else {
                            const rp = y.regionID[j + 1];
                            const zp = coreData.asyID[rx][rp];
                            const DP = coreData.D(zp, g, burnup[i][j + 1]);
                            const dypLocal = y.meshWidth(rp);
                            AypNow = -2.0 * D0 * DP / ((D0 * dypLocal + DP * dy0) * dy0);
                        }

                        A0Now -= (AxmNow + AxpNow + AymNow + AypNow);

                        if (i === 0) {
                            Lx[g][0][j] = 0;
                            Ux[g][0][j] = A0Now;
                        } else {
                            Lx[g][i][j] = AxmNow / Ux[g][i - 1][j];
                            Ux[g][i][j] = A0Now - Axp[g][i - 1][j] * Lx[g][i][j];
                        }

                        if (j === 0) {
                            Ly[g][i][0] = 0;
                            Uy[g][i][0] = A0Now;
                        } else {
                            Ly[g][i][j] = AymNow / Uy[g][i][j - 1];
                            Uy[g][i][j] = A0Now - Ayp[g][i][j - 1] * Ly[g][i][j];
                        }

                        Axm[g][i][j] = AxmNow;
                        Axp[g][i][j] = AxpNow;
                        Aym[g][i][j] = AymNow;
                        Ayp[g][i][j] = AypNow;
                    }
                }
            }
        }

        _calcFission() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const flux = this.flux, fission = this.fission;

            let totalFission = 0.0;
            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;
                const dx0 = x.meshWidth(rx);
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;
                    const dy0 = y.meshWidth(ry);
                    const area = dx0 * dy0;

                    const z0 = coreData.asyID[rx][ry];
                    const asyData = coreData.items[z0];

                    for (let i = beginX; i <= endX; i++) {
                        for (let j = beginY; j <= endY; j++) {
                            asyData.setBurnup(burnup[i][j]);
                            let fis = 0.0, totalChi = 0.0;
                            for (let g = 0; g !== coreData.NG; g++) {
                                fis += asyData.nuSigF(g) * flux[g][i][j];
                                totalChi += asyData.chi(g);
                            }
                            fission[i][j] = fis;
                            totalFission += totalChi * fis * area;
                        }
                    }
                }
            }
            return totalFission;
        }

        _calcRelativePower() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const flux = this.flux, relativePower = this.relativePower;

            let areaPow = 0.0, totalPow = 0.0;
            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;
                const dx0 = x.meshWidth(rx);
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;
                    const dy0 = y.meshWidth(ry);
                    const area = dx0 * dy0;

                    const z0 = coreData.asyID[rx][ry];
                    const asyData = coreData.items[z0];

                    for (let i = beginX; i <= endX; i++) {
                        for (let j = beginY; j <= endY; j++) {
                            asyData.setBurnup(burnup[i][j]);
                            let pow = 0.0;
                            for (let g = 0; g !== coreData.NG; g++) pow += asyData.sigF(g) * flux[g][i][j];
                            if (pow > 0.0) { areaPow += area; totalPow += pow * area; }
                            else pow = 0.0;
                            relativePower[i][j] = pow;
                        }
                    }
                }
            }

            this.relativePowerMax = 0;
            if (areaPow > 0) {
                const powAve = totalPow / areaPow;
                for (let i = 0; i !== x.totalNumberMesh; i++) {
                    for (let j = 0; j !== y.totalNumberMesh; j++) {
                        relativePower[i][j] /= powAve;
                        if (relativePower[i][j] > this.relativePowerMax) this.relativePowerMax = relativePower[i][j];
                    }
                }
            } else {
                for (let i = 0; i !== x.totalNumberMesh; i++)
                    for (let j = 0; j !== y.totalNumberMesh; j++)
                        relativePower[i][j] = 0;
            }
        }

        _calcAverageBurnup() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const burnupCM = coreData.burnupAsyAve;
            const relativePower = this.relativePower;

            let totalAreaCore = 0.0, totalBurnupCore = 0.0;
            coreData.burnupMin = 1e20;
            coreData.burnupMax = 0;

            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;
                const dx0 = x.meshWidth(rx);
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;
                    const dy0 = y.meshWidth(ry);
                    const area = dx0 * dy0;

                    let totalAreaCM = 0.0, totalBurnupCM = 0.0;
                    for (let i = beginX; i <= endX; i++) {
                        for (let j = beginY; j <= endY; j++) {
                            if (relativePower[i][j] > 0.0) {
                                totalAreaCM += area;
                                totalBurnupCM += burnup[i][j] * area;
                                if (burnup[i][j] < coreData.burnupMin) coreData.burnupMin = burnup[i][j];
                                if (burnup[i][j] > coreData.burnupMax) coreData.burnupMax = burnup[i][j];
                            }
                        }
                    }

                    totalAreaCore += totalAreaCM;
                    totalBurnupCore += totalBurnupCM;
                    burnupCM[rx][ry] = totalAreaCM > 0.0 ? (totalBurnupCM / totalAreaCM) : 0;
                }
            }

            if (totalAreaCore > 0.0) {
                coreData.burnupCoreAve = totalBurnupCore / totalAreaCore;
            } else {
                coreData.burnupMin = 0;
                coreData.burnupMax = 0;
                coreData.burnupCoreAve = 0;
            }
        }

        _calcQ(g) {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const flux = this.flux, fission = this.fission, Q = this.Q, QCM = this.QCM;

            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;

                    const z0 = coreData.asyID[rx][ry];
                    const asyData = coreData.items[z0];

                    let qcm = 0.0;
                    for (let i = beginX; i <= endX; i++) {
                        for (let j = beginY; j <= endY; j++) {
                            asyData.setBurnup(burnup[i][j]);
                            let q = asyData.chi(g) * fission[i][j];
                            for (let gFrom = 0; gFrom !== g; gFrom++) q += asyData.sigS(gFrom, g) * flux[gFrom][i][j];
                            for (let gFrom = g + 1; gFrom !== coreData.NG; gFrom++) q += asyData.sigS(gFrom, g) * flux[gFrom][i][j];
                            qcm += q;
                            Q[i][j] = q;
                        }
                    }
                    QCM[rx][ry] = qcm / (x.nmesh[rx] * y.nmesh[ry]);
                }
            }
        }

        _diffusionSweep(g) {
            let innerIteration = 1;
            let fluxError;
            while (true) {
                this._diffusionSweepLineX(g, true);
                this._diffusionSweepLineY(g, true);
                this._diffusionSweepLineX(g, false);
                fluxError = this._diffusionSweepLineY(g, false);

                if (fluxError < this.EpsFlux || innerIteration >= this.InnerIterationMax) break;

                this._calcHomogenizedXS(g);
                this._calcDcor(g, g);
                this._calcACMMatrix();
                this._diffusionSweepCM();
                this._correctFlux(g, g);
                innerIteration++;
            }
            this.countInnerIterationTmp += innerIteration;
            return fluxError;
        }

        _diffusionSweepLineX(g, order) {
            const x = this.coreData.x, y = this.coreData.y;
            const { flux, Q, Axm, Axp, Aym, Ayp, Lx, Ux, B } = this;

            let start, end, sign;
            if (order) { start = 0; end = y.totalNumberMesh; sign = 1; }
            else { start = y.totalNumberMesh - 1; end = -1; sign = -1; }

            let fluxNorm = 0.0, rNorm = 0.0, BBefore = 0.0;
            for (let j = start; j !== end; j += sign) {
                for (let i = 0; i !== x.totalNumberMesh; i++) {
                    let BNow = Q[i][j];
                    if (i === 0) {
                        if (x.bcm === BC.Periodic) BNow -= Axm[g][i][j] * flux[g][x.totalNumberMesh - 1][j];
                        else if (x.bcm === BC.Rotational) BNow -= Axm[g][i][j] * flux[g][j][i];
                    } else {
                        BNow -= BBefore * Lx[g][i][j];
                    }

                    if (i === (x.totalNumberMesh - 1)) {
                        if (x.bcp === BC.Periodic) BNow -= Axp[g][i][j] * flux[g][0][j];
                    }

                    if (j === 0) {
                        if (y.bcm === BC.Periodic) BNow -= Aym[g][i][j] * flux[g][i][y.totalNumberMesh - 1];
                        else if (y.bcm === BC.Rotational) BNow -= Aym[g][i][j] * flux[g][j][i];
                    } else {
                        BNow -= Aym[g][i][j] * flux[g][i][j - 1];
                    }

                    if (j === (y.totalNumberMesh - 1)) {
                        if (y.bcp === BC.Periodic) BNow -= Ayp[g][i][j] * flux[g][i][0];
                    } else {
                        BNow -= Ayp[g][i][j] * flux[g][i][j + 1];
                    }

                    B[i] = BNow;
                    BBefore = BNow;
                }

                let i = x.totalNumberMesh - 1;
                let fluxAfter = B[i] / Ux[g][i][j];
                let deltaFlux = fluxAfter - flux[g][i][j];
                fluxNorm += fluxAfter * fluxAfter;
                rNorm += deltaFlux * deltaFlux;
                flux[g][i][j] = fluxAfter;
                for (i = x.totalNumberMesh - 2; i >= 0; i--) {
                    fluxAfter = (B[i] - Axp[g][i][j] * fluxAfter) / Ux[g][i][j];
                    deltaFlux = fluxAfter - flux[g][i][j];
                    fluxNorm += fluxAfter * fluxAfter;
                    rNorm += deltaFlux * deltaFlux;
                    flux[g][i][j] = fluxAfter;
                }
            }

            fluxNorm = Math.sqrt(fluxNorm);
            rNorm = Math.sqrt(rNorm);
            return rNorm / fluxNorm;
        }

        _diffusionSweepLineY(g, order) {
            const x = this.coreData.x, y = this.coreData.y;
            const { flux, Q, Axm, Axp, Aym, Ayp, Ly, Uy, B } = this;

            let start, end, sign;
            if (order) { start = 0; end = x.totalNumberMesh; sign = 1; }
            else { start = x.totalNumberMesh - 1; end = -1; sign = -1; }

            let fluxNorm = 0.0, rNorm = 0.0, BBefore = 0.0;
            for (let i = start; i !== end; i += sign) {
                for (let j = 0; j !== y.totalNumberMesh; j++) {
                    let BNow = Q[i][j];
                    if (j === 0) {
                        if (y.bcm === BC.Periodic) BNow -= Aym[g][i][j] * flux[g][i][y.totalNumberMesh - 1];
                        else if (y.bcm === BC.Rotational) BNow -= Aym[g][i][j] * flux[g][j][i];
                    } else {
                        BNow -= BBefore * Ly[g][i][j];
                    }

                    if (j === (y.totalNumberMesh - 1)) {
                        if (y.bcp === BC.Periodic) BNow -= Ayp[g][i][j] * flux[g][i][0];
                    }

                    if (i === 0) {
                        if (x.bcm === BC.Periodic) BNow -= Axm[g][i][j] * flux[g][x.totalNumberMesh - 1][j];
                        else if (x.bcm === BC.Rotational) BNow -= Axm[g][i][j] * flux[g][j][i];
                    } else {
                        BNow -= Axm[g][i][j] * flux[g][i - 1][j];
                    }

                    if (i === (x.totalNumberMesh - 1)) {
                        if (x.bcp === BC.Periodic) BNow -= Axp[g][i][j] * flux[g][0][j];
                    } else {
                        BNow -= Axp[g][i][j] * flux[g][i + 1][j];
                    }

                    B[j] = BNow;
                    BBefore = BNow;
                }

                let j = y.totalNumberMesh - 1;
                let fluxAfter = B[j] / Uy[g][i][j];
                let deltaFlux = fluxAfter - flux[g][i][j];
                fluxNorm += fluxAfter * fluxAfter;
                rNorm += deltaFlux * deltaFlux;
                flux[g][i][j] = fluxAfter;
                for (j = y.totalNumberMesh - 2; j >= 0; j--) {
                    fluxAfter = (B[j] - Ayp[g][i][j] * fluxAfter) / Uy[g][i][j];
                    deltaFlux = fluxAfter - flux[g][i][j];
                    fluxNorm += fluxAfter * fluxAfter;
                    rNorm += deltaFlux * deltaFlux;
                    flux[g][i][j] = fluxAfter;
                }
            }

            fluxNorm = Math.sqrt(fluxNorm);
            rNorm = Math.sqrt(rNorm);
            return rNorm / fluxNorm;
        }

        _calc1GroupAverageXS() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const flux = this.flux;
            const { DAve, SigAAve, NuSigFAve, fluxAve, fluxCM } = this;

            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const nx = x.nmesh[rx], lengthX = x.length[rx];
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;

                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const ny = y.nmesh[ry], lengthY = y.length[ry];
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;
                    const factor = 1.0 / (nx * ny);
                    const DLimit = this.relaxationFactor * (lengthX > lengthY ? lengthX : lengthY) / 6;

                    const z0 = coreData.asyID[rx][ry];
                    const asyData = coreData.items[z0];

                    let totalD = 0.0, totalSigA = 0.0, totalSigR = 0.0, totalSigS = 0.0,
                        totalNuSigF = 0.0, totalFlux = 0.0;

                    for (let i = beginX; i <= endX; i++) {
                        for (let j = beginY; j <= endY; j++) {
                            asyData.setBurnup(burnup[i][j]);
                            let fis = 0.0, totalChi = 0.0;
                            for (let g = 0; g !== coreData.NG; g++) {
                                const fluxG = flux[g][i][j];
                                totalD += asyData.d(g) * fluxG;
                                totalSigA += asyData.sigA(g) * fluxG;
                                totalSigR += asyData.sigR(g) * fluxG;
                                fis += asyData.nuSigF(g) * fluxG;
                                totalChi += asyData.chi(g);
                                totalFlux += fluxG;
                                for (let gFrom = 0; gFrom !== coreData.NG; gFrom++) {
                                    if (gFrom === g) continue;
                                    totalSigS += asyData.sigS(g, gFrom) * flux[g][i][j];
                                }
                            }
                            totalNuSigF += totalChi * fis;
                        }
                    }

                    totalD /= totalFlux;
                    if (this.useAGD) totalD += (lengthX > lengthY ? lengthX : lengthY) / 4;
                    DAve[rx][ry] = totalD < DLimit ? DLimit : totalD;

                    totalSigA = totalSigR - totalSigS;
                    SigAAve[rx][ry] = totalSigA / totalFlux;
                    NuSigFAve[rx][ry] = totalNuSigF / totalFlux;
                    totalFlux *= factor;
                    fluxAve[rx][ry] = totalFlux;
                    fluxCM[rx][ry] = totalFlux;
                }
            }
        }

        _calcHomogenizedXS(g) {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const flux = this.flux;
            const { DAve, SigAAve, fluxAve, fluxCM } = this;

            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const lengthX = x.length[rx];
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;

                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const nx = x.nmesh[rx], ny = y.nmesh[ry];
                    const lengthY = y.length[ry];
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;
                    const factor = 1.0 / (nx * ny);
                    const DLimit = lengthX > lengthY ? lengthX / 6 : lengthY / 6;

                    const z0 = coreData.asyID[rx][ry];
                    const asyData = coreData.items[z0];

                    let totalD = 0.0, totalSigA = 0.0, totalFlux = 0.0;
                    for (let i = beginX; i <= endX; i++) {
                        for (let j = beginY; j <= endY; j++) {
                            asyData.setBurnup(burnup[i][j]);
                            const fluxG = flux[g][i][j];
                            totalD += asyData.d(g) * fluxG;
                            totalSigA += asyData.sigR(g) * fluxG;
                            totalFlux += fluxG;
                        }
                    }

                    totalD /= totalFlux;
                    if (this.useAGD) totalD += (lengthX > lengthY ? lengthX : lengthY) / 4;
                    DAve[rx][ry] = totalD < DLimit ? DLimit : totalD;
                    SigAAve[rx][ry] = totalSigA / totalFlux;
                    totalFlux *= factor;
                    fluxAve[rx][ry] = totalFlux;
                    fluxCM[rx][ry] = totalFlux;
                }
            }
        }

        _calcDcor(beginG, endG) {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const flux = this.flux;
            const { Axm, Axp, Aym, Ayp, DAve, fluxAve, DcorX, DcorY } = this;

            // CalcDcorX
            for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                const ny = y.nmesh[ry];
                const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;

                let rx = 0;
                let dfmP = x.meshWidth(0), dcmP = x.length[0];
                let DaveP = DAve[0][ry], fluxP = fluxAve[0][ry];
                let JFine, JCoarse;

                if (x.bcm === BC.Vacuum) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let j = beginY; j <= endY; j++) JFine += Axm[g][0][j] * flux[g][0][j];
                    JFine *= (dfmP / ny);
                    JCoarse = -DaveP / (2.1312 * DaveP + 0.5 * dcmP) * fluxP;
                    DcorX[0][ry] = (JFine - JCoarse) / fluxP;
                } else if (x.bcm === BC.Reflective) {
                    DcorX[0][ry] = 0;
                } else if (x.bcm === BC.Periodic) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let j = beginY; j <= endY; j++) JFine += Axm[g][0][j] * (flux[g][0][j] - flux[g][x.totalNumberMesh - 1][j]);
                    JFine *= (dfmP / ny);
                    const dcmM = x.length[x.totalNumberRegion - 1];
                    const DaveM = DAve[x.totalNumberRegion - 1][ry];
                    const fluxM = fluxAve[x.totalNumberRegion - 1][ry];
                    JCoarse = -2.0 * DaveM * DaveP / (DaveM * dcmP + DaveP * dcmM) * (fluxP - fluxM);
                    DcorX[0][ry] = (JFine - JCoarse) / (fluxP + fluxM);
                } else if (x.bcm === BC.Rotational) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let j = beginY; j <= endY; j++) JFine += Axm[g][0][j] * (flux[g][0][j] - flux[g][j][0]);
                    JFine *= (dfmP / ny);
                    const dcmM = y.length[0];
                    const DaveM = DAve[ry][0];
                    const fluxM = fluxAve[ry][0];
                    JCoarse = -2.0 * DaveM * DaveP / (DaveM * dcmP + DaveP * dcmM) * (fluxP - fluxM);
                    DcorX[0][ry] = (JFine - JCoarse) / (fluxP + fluxM);
                } else if (x.bcm === BC.Albedo) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let j = beginY; j <= endY; j++) JFine += Axm[g][0][j] * flux[g][0][j];
                    JFine *= (dfmP / ny);
                    const albedo = x.albedoM;
                    JCoarse = -(1.0 - albedo) * DaveP / (2.0 * (1.0 + albedo) * DaveP + 0.5 * (1.0 - albedo) * dcmP) * fluxP;
                    DcorX[0][ry] = (JFine - JCoarse) / fluxP;
                } else {
                    DcorX[0][ry] = 0;
                }

                let dfmM = dfmP, dcmM = dcmP, DaveM = DaveP, fluxM = fluxP;
                for (rx = 1; rx !== x.totalNumberRegion; rx++) {
                    const i = x.beginMesh[rx];
                    dfmP = x.meshWidth(rx);
                    dcmP = x.length[rx];
                    DaveP = DAve[rx][ry];
                    fluxP = fluxAve[rx][ry];

                    JFine = 0.0;
                    for (let j = beginY; j <= endY; j++)
                        for (let g = beginG; g <= endG; g++)
                            JFine += Axm[g][i][j] * (flux[g][i][j] - flux[g][i - 1][j]);
                    JFine *= (dfmP / ny);

                    JCoarse = -2.0 * DaveM * DaveP / (DaveM * dcmP + DaveP * dcmM) * (fluxP - fluxM);
                    DcorX[rx][ry] = (JFine - JCoarse) / (fluxP + fluxM);

                    dfmM = dfmP; dcmM = dcmP; DaveM = DaveP; fluxM = fluxP;
                }

                rx = x.totalNumberRegion - 1;
                if (x.bcp === BC.Vacuum) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let j = beginY; j <= endY; j++) JFine -= Axp[g][x.totalNumberMesh - 1][j] * flux[g][x.totalNumberMesh - 1][j];
                    JFine *= (dfmM / ny);
                    JCoarse = DaveM / (2.1312 * DaveM + 0.5 * dcmM) * fluxM;
                    DcorX[x.totalNumberRegion][ry] = (JFine - JCoarse) / fluxM;
                } else if (x.bcp === BC.Reflective) {
                    DcorX[x.totalNumberRegion][ry] = 0;
                } else if (x.bcp === BC.Periodic) {
                    DcorX[x.totalNumberRegion][ry] = DcorX[0][ry];
                } else if (x.bcp === BC.Albedo) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let j = beginY; j <= endY; j++) JFine -= Axp[g][x.totalNumberMesh - 1][j] * flux[g][x.totalNumberMesh - 1][j];
                    JFine *= (dfmM / ny);
                    const albedo = x.albedoP;
                    JCoarse = (1.0 - albedo) * DaveM / (2.0 * (1.0 + albedo) * DaveM + 0.5 * (1.0 - albedo) * dcmM) * fluxM;
                    DcorX[x.totalNumberRegion][ry] = (JFine - JCoarse) / fluxM;
                } else {
                    DcorX[x.totalNumberRegion][ry] = 0;
                }
            }

            // CalcDcorY
            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const nx = x.nmesh[rx];
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;

                let ry = 0;
                let dfmP = y.meshWidth(0), dcmP = y.length[0];
                let DaveP = DAve[rx][0], fluxP = fluxAve[rx][0];
                let JFine, JCoarse;

                if (y.bcm === BC.Vacuum) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let i = beginX; i <= endX; i++) JFine += Aym[g][i][0] * flux[g][i][0];
                    JFine *= (dfmP / nx);
                    JCoarse = -DaveP / (2.1312 * DaveP + 0.5 * dcmP) * fluxP;
                    DcorY[rx][0] = (JFine - JCoarse) / fluxP;
                } else if (y.bcm === BC.Reflective) {
                    DcorY[rx][0] = 0;
                } else if (y.bcm === BC.Periodic) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let i = beginX; i <= endX; i++) JFine += Aym[g][i][0] * (flux[g][i][0] - flux[g][i][y.totalNumberMesh - 1]);
                    JFine *= (dfmP / nx);
                    const dcmM = y.length[y.totalNumberRegion - 1];
                    const DaveM = DAve[rx][y.totalNumberRegion - 1];
                    const fluxM = fluxAve[rx][y.totalNumberRegion - 1];
                    JCoarse = -2.0 * DaveM * DaveP / (DaveM * dcmP + DaveP * dcmM) * (fluxP - fluxM);
                    DcorY[rx][0] = (JFine - JCoarse) / (fluxP + fluxM);
                } else if (y.bcm === BC.Rotational) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let i = beginX; i <= endX; i++) JFine += Aym[g][i][0] * (flux[g][i][0] - flux[g][0][i]);
                    JFine *= (dfmP / nx);
                    const dcmM = x.length[0];
                    const DaveM = DAve[0][rx];
                    const fluxM = fluxAve[0][rx];
                    JCoarse = -2.0 * DaveM * DaveP / (DaveM * dcmP + DaveP * dcmM) * (fluxP - fluxM);
                    DcorY[rx][0] = (JFine - JCoarse) / (fluxP + fluxM);
                } else if (y.bcm === BC.Albedo) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let i = beginX; i <= endX; i++) JFine += Aym[g][i][0] * flux[g][i][0];
                    JFine *= (dfmP / nx);
                    const albedo = y.albedoM;
                    JCoarse = -(1.0 - albedo) * DaveP / (2.0 * (1.0 + albedo) * DaveP + 0.5 * (1.0 - albedo) * dcmP) * fluxP;
                    DcorY[rx][0] = (JFine - JCoarse) / fluxP;
                } else {
                    DcorY[rx][0] = 0;
                }

                let dfmM = dfmP, dcmM = dcmP, DaveM = DaveP, fluxM = fluxP;
                for (ry = 1; ry !== y.totalNumberRegion; ry++) {
                    const j = y.beginMesh[ry];
                    dfmP = y.meshWidth(ry);
                    dcmP = y.length[ry];
                    DaveP = DAve[rx][ry];
                    fluxP = fluxAve[rx][ry];

                    JFine = 0.0;
                    for (let i = beginX; i <= endX; i++)
                        for (let g = beginG; g <= endG; g++)
                            JFine += Aym[g][i][j] * (flux[g][i][j] - flux[g][i][j - 1]);
                    JFine *= (dfmP / nx);

                    JCoarse = -2.0 * DaveM * DaveP / (DaveM * dcmP + DaveP * dcmM) * (fluxP - fluxM);
                    DcorY[rx][ry] = (JFine - JCoarse) / (fluxP + fluxM);

                    dfmM = dfmP; dcmM = dcmP; DaveM = DaveP; fluxM = fluxP;
                }

                ry = y.totalNumberRegion - 1;
                if (y.bcp === BC.Vacuum) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let i = beginX; i <= endX; i++) JFine -= Ayp[g][i][y.totalNumberMesh - 1] * flux[g][i][y.totalNumberMesh - 1];
                    JFine *= (dfmM / nx);
                    JCoarse = DaveM / (2.1312 * DaveM + 0.5 * dcmM) * fluxM;
                    DcorY[rx][y.totalNumberRegion] = (JFine - JCoarse) / fluxM;
                } else if (y.bcp === BC.Reflective) {
                    DcorY[rx][y.totalNumberRegion] = 0;
                } else if (y.bcp === BC.Periodic) {
                    DcorY[rx][y.totalNumberRegion] = DcorY[rx][0];
                } else if (y.bcp === BC.Albedo) {
                    JFine = 0.0;
                    for (let g = beginG; g <= endG; g++) for (let i = beginX; i <= endX; i++) JFine -= Ayp[g][i][y.totalNumberMesh - 1] * flux[g][i][y.totalNumberMesh - 1];
                    JFine *= (dfmM / nx);
                    const albedo = y.albedoP;
                    JCoarse = (1.0 - albedo) * DaveM / (2.0 * (1.0 + albedo) * DaveM + 0.5 * (1.0 - albedo) * dcmM) * fluxM;
                    DcorY[rx][y.totalNumberRegion] = (JFine - JCoarse) / fluxM;
                } else {
                    DcorY[rx][y.totalNumberRegion] = 0;
                }
            }
        }

        _calcACMMatrix() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const { DAve, SigAAve, DcorX, DcorY, AxmCM, AxpCM, AymCM, AypCM, LxCM, UxCM, LyCM, UyCM } = this;

            for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                const dy0 = y.length[ry];
                for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                    const dx0 = x.length[rx];
                    const D0 = DAve[rx][ry];

                    let AxmCMNow;
                    if (rx === 0) {
                        if (x.bcm === BC.Vacuum) AxmCMNow = -D0 / ((2.1312 * D0 + 0.5 * dx0) * dx0);
                        else if (x.bcm === BC.Reflective) AxmCMNow = 0;
                        else if (x.bcm === BC.Periodic) {
                            const DM = DAve[x.totalNumberRegion - 1][ry];
                            AxmCMNow = -2.0 * DM * D0 / ((DM * dx0 + D0 * x.length[x.totalNumberRegion - 1]) * dx0);
                        } else if (x.bcm === BC.Rotational) {
                            const DM = DAve[ry][0];
                            AxmCMNow = -2.0 * DM * D0 / ((DM * dx0 + D0 * y.length[0]) * dx0);
                        } else if (x.bcm === BC.Albedo) {
                            const albedo = x.albedoM;
                            AxmCMNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dx0) * dx0);
                        } else AxmCMNow = 0;
                    } else {
                        const DM = DAve[rx - 1][ry];
                        AxmCMNow = -2.0 * DM * D0 / ((DM * dx0 + D0 * x.length[rx - 1]) * dx0);
                    }

                    let AxpCMNow;
                    if (rx === (x.totalNumberRegion - 1)) {
                        if (x.bcp === BC.Vacuum) AxpCMNow = -D0 / ((2.1312 * D0 + 0.5 * dx0) * dx0);
                        else if (x.bcp === BC.Reflective) AxpCMNow = 0;
                        else if (x.bcp === BC.Periodic) {
                            const DP = DAve[0][ry];
                            AxpCMNow = -2.0 * D0 * DP / ((D0 * x.length[0] + DP * dx0) * dx0);
                        } else if (x.bcp === BC.Albedo) {
                            const albedo = x.albedoP;
                            AxpCMNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dx0) * dx0);
                        } else AxpCMNow = 0;
                    } else {
                        const DP = DAve[rx + 1][ry];
                        AxpCMNow = -2.0 * D0 * DP / ((D0 * x.length[rx + 1] + DP * dx0) * dx0);
                    }

                    let AymCMNow;
                    if (ry === 0) {
                        if (y.bcm === BC.Vacuum) AymCMNow = -D0 / ((2.1312 * D0 + 0.5 * dy0) * dy0);
                        else if (y.bcm === BC.Reflective) AymCMNow = 0;
                        else if (y.bcm === BC.Periodic) {
                            const DM = DAve[rx][y.totalNumberRegion - 1];
                            AymCMNow = -2.0 * DM * D0 / ((DM * dy0 + D0 * y.length[y.totalNumberRegion - 1]) * dy0);
                        } else if (y.bcm === BC.Rotational) {
                            const DM = DAve[0][rx];
                            AymCMNow = -2.0 * DM * D0 / ((DM * dy0 + D0 * x.length[0]) * dy0);
                        } else if (y.bcm === BC.Albedo) {
                            const albedo = y.albedoM;
                            AymCMNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dy0) * dy0);
                        } else AymCMNow = 0;
                    } else {
                        const DM = DAve[rx][ry - 1];
                        AymCMNow = -2.0 * DM * D0 / ((DM * dy0 + D0 * y.length[ry - 1]) * dy0);
                    }

                    let AypCMNow;
                    if (ry === (y.totalNumberRegion - 1)) {
                        if (y.bcp === BC.Vacuum) AypCMNow = -D0 / ((2.1312 * D0 + 0.5 * dy0) * dy0);
                        else if (y.bcp === BC.Reflective) AypCMNow = 0;
                        else if (y.bcp === BC.Periodic) {
                            const DP = DAve[rx][0];
                            AypCMNow = -2.0 * D0 * DP / ((D0 * y.length[0] + DP * dy0) * dy0);
                        } else if (y.bcp === BC.Albedo) {
                            const albedo = y.albedoP;
                            AypCMNow = -(1.0 - albedo) * D0 / ((2.0 * (1.0 + albedo) * D0 + 0.5 * (1.0 - albedo) * dy0) * dy0);
                        } else AypCMNow = 0;
                    } else {
                        const DP = DAve[rx][ry + 1];
                        AypCMNow = -2.0 * D0 * DP / ((D0 * y.length[ry + 1] + DP * dy0) * dy0);
                    }

                    let A0CMNow = SigAAve[rx][ry]
                        - (AxmCMNow + AxpCMNow + AymCMNow + AypCMNow)
                        + (DcorX[rx + 1][ry] - DcorX[rx][ry]) / dx0
                        + (DcorY[rx][ry + 1] - DcorY[rx][ry]) / dy0;
                    AxmCMNow -= DcorX[rx][ry] / dx0;
                    AxpCMNow += DcorX[rx + 1][ry] / dx0;
                    AymCMNow -= DcorY[rx][ry] / dy0;
                    AypCMNow += DcorY[rx][ry + 1] / dy0;

                    if (rx === 0) {
                        LxCM[0][ry] = 0;
                        UxCM[0][ry] = A0CMNow;
                    } else {
                        LxCM[rx][ry] = AxmCMNow / UxCM[rx - 1][ry];
                        UxCM[rx][ry] = A0CMNow - AxpCM[rx - 1][ry] * LxCM[rx][ry];
                    }
                    if (ry === 0) {
                        LyCM[rx][0] = 0;
                        UyCM[rx][0] = A0CMNow;
                    } else {
                        LyCM[rx][ry] = AymCMNow / UyCM[rx][ry - 1];
                        UyCM[rx][ry] = A0CMNow - AypCM[rx][ry - 1] * LyCM[rx][ry];
                    }

                    AxmCM[rx][ry] = AxmCMNow;
                    AxpCM[rx][ry] = AxpCMNow;
                    AymCM[rx][ry] = AymCMNow;
                    AypCM[rx][ry] = AypCMNow;
                }
            }
        }

        _correctFlux(beginG, endG) {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const flux = this.flux, fluxCM = this.fluxCM, fluxAve = this.fluxAve;

            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;
                    const correctionFactor = fluxCM[rx][ry] / fluxAve[rx][ry];
                    for (let i = beginX; i <= endX; i++)
                        for (let j = beginY; j <= endY; j++)
                            for (let g = beginG; g <= endG; g++)
                                flux[g][i][j] *= correctionFactor;
                }
            }
        }

        _calcFissionCM() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const { NuSigFAve, fluxCM, QCM } = this;

            let totalFission = 0.0;
            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const dx0 = x.length[rx];
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const dy0 = y.length[ry];
                    const area = dx0 * dy0;
                    const fission = NuSigFAve[rx][ry] * fluxCM[rx][ry];
                    QCM[rx][ry] = fission;
                    totalFission += fission * area;
                }
            }
            return totalFission;
        }

        _calcKeffCM() {
            const coreData = this.coreData;
            const x = coreData.x, y = coreData.y;
            const QCM = this.QCM;

            let keffBefore = this._calcFissionCM();
            if (keffBefore <= 0) return 0;
            let keffAfter = keffBefore;

            let fissionNormalizeFactor = 1.0 / keffBefore;
            for (let rx = 0; rx !== x.totalNumberRegion; rx++)
                for (let ry = 0; ry !== y.totalNumberRegion; ry++)
                    QCM[rx][ry] *= fissionNormalizeFactor;

            this._calcACMMatrix();
            for (let outerIterationCM = 1; outerIterationCM <= this.OuterIterationCMMax; outerIterationCM++) {
                const fluxError = this._diffusionSweepCM();

                keffAfter = this._calcFissionCM();
                fissionNormalizeFactor = 1.0 / keffAfter;
                for (let rx = 0; rx !== x.totalNumberRegion; rx++)
                    for (let ry = 0; ry !== y.totalNumberRegion; ry++)
                        QCM[rx][ry] *= fissionNormalizeFactor;

                const keffError = Math.abs(keffAfter - keffBefore) / keffAfter;
                if (keffError < this._epsKeffCM && fluxError < this._epsFluxCM) break;

                keffBefore = keffAfter;
            }
            return keffAfter;
        }

        _diffusionSweepCM() {
            let innerIterationCM = 1;
            let fluxError;
            while (true) {
                this._diffusionSweepCMLineX(true);
                this._diffusionSweepCMLineY(true);
                this._diffusionSweepCMLineX(false);
                fluxError = this._diffusionSweepCMLineY(false);

                if (fluxError < this._epsFluxCM || innerIterationCM >= this.InnerIterationMax) break;
                innerIterationCM++;
            }
            return fluxError;
        }

        _diffusionSweepCMLineX(order) {
            const x = this.coreData.x, y = this.coreData.y;
            const { fluxCM, QCM, AxmCM, AxpCM, AymCM, AypCM, LxCM, UxCM, B } = this;

            let start, end, sign;
            if (order) { start = 0; end = y.totalNumberRegion; sign = 1; }
            else { start = y.totalNumberRegion - 1; end = -1; sign = -1; }

            let fluxNorm = 0.0, rNorm = 0.0, BBefore = 0.0;
            for (let ry = start; ry !== end; ry += sign) {
                for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                    let BNow = QCM[rx][ry];
                    if (rx === 0) {
                        if (x.bcm === BC.Periodic) BNow -= AxmCM[rx][ry] * fluxCM[x.totalNumberRegion - 1][ry];
                        else if (x.bcm === BC.Rotational) BNow -= AxmCM[rx][ry] * fluxCM[ry][rx];
                    } else {
                        BNow -= BBefore * LxCM[rx][ry];
                    }

                    if (rx === (x.totalNumberRegion - 1)) {
                        if (x.bcp === BC.Periodic) BNow -= AxpCM[rx][ry] * fluxCM[0][ry];
                    }

                    if (ry === 0) {
                        if (y.bcm === BC.Periodic) BNow -= AymCM[rx][ry] * fluxCM[rx][y.totalNumberRegion - 1];
                        else if (y.bcm === BC.Rotational) BNow -= AymCM[rx][ry] * fluxCM[ry][rx];
                    } else {
                        BNow -= AymCM[rx][ry] * fluxCM[rx][ry - 1];
                    }

                    if (ry === (y.totalNumberRegion - 1)) {
                        if (y.bcp === BC.Periodic) BNow -= AypCM[rx][ry] * fluxCM[rx][0];
                    } else {
                        BNow -= AypCM[rx][ry] * fluxCM[rx][ry + 1];
                    }

                    B[rx] = BNow;
                    BBefore = BNow;
                }

                let rx = x.totalNumberRegion - 1;
                let fluxAfter = B[rx] / UxCM[rx][ry];
                let deltaFlux = fluxAfter - fluxCM[rx][ry];
                fluxNorm += fluxAfter * fluxAfter;
                rNorm += deltaFlux * deltaFlux;
                fluxCM[rx][ry] = fluxAfter;
                for (rx = x.totalNumberRegion - 2; rx >= 0; rx--) {
                    fluxAfter = (B[rx] - AxpCM[rx][ry] * fluxAfter) / UxCM[rx][ry];
                    deltaFlux = fluxAfter - fluxCM[rx][ry];
                    fluxNorm += fluxAfter * fluxAfter;
                    rNorm += deltaFlux * deltaFlux;
                    fluxCM[rx][ry] = fluxAfter;
                }
            }

            fluxNorm = Math.sqrt(fluxNorm);
            rNorm = Math.sqrt(rNorm);
            return rNorm / fluxNorm;
        }

        _diffusionSweepCMLineY(order) {
            const x = this.coreData.x, y = this.coreData.y;
            const { fluxCM, QCM, AxmCM, AxpCM, AymCM, AypCM, LyCM, UyCM, B } = this;

            let start, end, sign;
            if (order) { start = 0; end = x.totalNumberRegion; sign = 1; }
            else { start = x.totalNumberRegion - 1; end = -1; sign = -1; }

            let fluxNorm = 0.0, rNorm = 0.0, BBefore = 0.0;
            for (let rx = start; rx !== end; rx += sign) {
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    let BNow = QCM[rx][ry];
                    if (ry === 0) {
                        if (y.bcm === BC.Periodic) BNow -= AymCM[rx][ry] * fluxCM[rx][y.totalNumberRegion - 1];
                        else if (y.bcm === BC.Rotational) BNow -= AymCM[rx][ry] * fluxCM[ry][rx];
                    } else {
                        BNow -= BBefore * LyCM[rx][ry];
                    }

                    if (ry === (y.totalNumberRegion - 1)) {
                        if (y.bcp === BC.Periodic) BNow -= AypCM[rx][ry] * fluxCM[rx][0];
                    }

                    if (rx === 0) {
                        if (x.bcm === BC.Periodic) BNow -= AxmCM[rx][ry] * fluxCM[x.totalNumberRegion - 1][ry];
                        else if (x.bcm === BC.Rotational) BNow -= AxmCM[rx][ry] * fluxCM[ry][rx];
                    } else {
                        BNow -= AxmCM[rx][ry] * fluxCM[rx - 1][ry];
                    }

                    if (rx === (x.totalNumberRegion - 1)) {
                        if (x.bcp === BC.Periodic) BNow -= AxpCM[rx][ry] * fluxCM[0][ry];
                    } else {
                        BNow -= AxpCM[rx][ry] * fluxCM[rx + 1][ry];
                    }

                    B[ry] = BNow;
                    BBefore = BNow;
                }

                let ry = y.totalNumberRegion - 1;
                let fluxAfter = B[ry] / UyCM[rx][ry];
                let deltaFlux = fluxAfter - fluxCM[rx][ry];
                fluxNorm += fluxAfter * fluxAfter;
                rNorm += deltaFlux * deltaFlux;
                fluxCM[rx][ry] = fluxAfter;
                for (ry = y.totalNumberRegion - 2; ry >= 0; ry--) {
                    fluxAfter = (B[ry] - AypCM[rx][ry] * fluxAfter) / UyCM[rx][ry];
                    deltaFlux = fluxAfter - fluxCM[rx][ry];
                    fluxNorm += fluxAfter * fluxAfter;
                    rNorm += deltaFlux * deltaFlux;
                    fluxCM[rx][ry] = fluxAfter;
                }
            }

            fluxNorm = Math.sqrt(fluxNorm);
            rNorm = Math.sqrt(rNorm);
            return rNorm / fluxNorm;
        }

        // Solves for keff and the converged flux shape at the current burnup state.
        calcKeff() {
            const coreData = this.coreData;
            this.countInnerIterationTmp = 0;
            this.relaxationFactor = 1;

            const x = coreData.x, y = coreData.y;
            let gBegin, gEnd, sign;
            if (!coreData.isAdjoint) { gBegin = 0; gEnd = coreData.NG; sign = 1; }
            else { gBegin = coreData.NG - 1; gEnd = -1; sign = -1; }

            if (this.ClearFlux === true) this._initializeFlux(1);
            let totalFission = this._calcFission();
            if (totalFission <= 0.0) {
                this.keff = 0; this.keffCM = 0;
                this._initializeFlux(0);
                this._calc1GroupAverageXS();
                this._calcRelativePower();
                this._calcAverageBurnup();
                return this.keff;
            }

            let keffBefore = (this.keff > 0.0 && this.ClearKeff === false) ? this.keff : 1;
            let keffAfter = keffBefore;

            let fissionNormalizeFactor = 1 / totalFission;
            let fluxNormalizeFactor = keffBefore / totalFission;
            for (let i = 0; i !== x.totalNumberMesh; i++) {
                for (let j = 0; j !== y.totalNumberMesh; j++) {
                    this.fission[i][j] *= fissionNormalizeFactor;
                    for (let g = 0; g !== coreData.NG; g++) this.flux[g][i][j] *= fluxNormalizeFactor;
                }
            }

            this._calcAMatrix();
            this._calc1GroupAverageXS();
            this._calcDcor(0, coreData.NG - 1);
            this.keffCM = this._calcKeffCM();
            this._correctFlux(0, coreData.NG - 1);
            keffBefore = this._calcFission();
            if (keffBefore <= 0) {
                this.keff = 0; this.keffCM = 0;
                this._initializeFlux(0);
                this._calcRelativePower();
                this._calcAverageBurnup();
                return this.keff;
            }
            fissionNormalizeFactor = 1 / keffBefore;
            for (let i = 0; i !== x.totalNumberMesh; i++)
                for (let j = 0; j !== y.totalNumberMesh; j++)
                    this.fission[i][j] *= fissionNormalizeFactor;

            let keffErrorBefore = 0;
            let outerIteration;
            for (outerIteration = 1; outerIteration <= this.OuterIterationMax; outerIteration++) {
                let fluxErrorMax = 0;
                for (let g = gBegin; g !== gEnd; g += sign) {
                    this._calcQ(g);
                    const fluxError = this._diffusionSweep(g);
                    if (fluxError > fluxErrorMax) fluxErrorMax = fluxError;
                }

                if (outerIteration % this.CMFDPerOuterIteraion === 0) {
                    this._calc1GroupAverageXS();
                    this._calcDcor(0, coreData.NG - 1);
                    this.keffCM = this._calcKeffCM();
                    this._correctFlux(0, coreData.NG - 1);
                }

                keffAfter = this._calcFission();
                if (keffAfter <= 0) {
                    this.keff = 0; this.keffCM = 0;
                    this._initializeFlux(0);
                    this._calcRelativePower();
                    this._calcAverageBurnup();
                    return this.keff;
                }
                fissionNormalizeFactor = 1 / keffAfter;
                for (let i = 0; i !== x.totalNumberMesh; i++)
                    for (let j = 0; j !== y.totalNumberMesh; j++)
                        this.fission[i][j] *= fissionNormalizeFactor;

                const keffError = Math.abs(keffAfter - keffBefore) / keffAfter;
                if (keffError < this.EpsKeff && fluxErrorMax < this.EpsFlux) break;

                if (keffError >= keffErrorBefore && this.relaxationFactor < 100) this.relaxationFactor *= 2;
                else if (2 * keffError < keffErrorBefore && this.relaxationFactor > 0.5) this.relaxationFactor /= 2;

                keffBefore = keffAfter;
                keffErrorBefore = keffError;
            }

            if (outerIteration > this.OuterIterationMax) outerIteration--;
            this.countOuterIteration = outerIteration;
            this.countInnerIteration = this.countInnerIterationTmp;
            this.keff = keffAfter;
            this._calcRelativePower();
            this._calcAverageBurnup();
            return this.keff;
        }

        // Advances the core by one burnup step (deltaBurnup, in GWd/t) using the local
        // relative power as the burnup rate, re-converging keff/flux along the way.
        calcBurn(deltaBurnup) {
            const coreData = this.coreData;
            this.countInnerIterationTmp = 0;
            this.relaxationFactor = 1;

            const x = coreData.x, y = coreData.y;
            const burnup = coreData.burnup;
            const relativePower = this.relativePower;
            const burnupBefore = util.make2D(x.totalNumberMesh, y.totalNumberMesh, 0);
            const relativePowerBefore = util.make2D(x.totalNumberMesh, y.totalNumberMesh, 0);

            for (let i = 0; i !== x.totalNumberMesh; i++) {
                for (let j = 0; j !== y.totalNumberMesh; j++) {
                    burnupBefore[i][j] = burnup[i][j];
                    relativePowerBefore[i][j] = relativePower[i][j];
                    burnup[i][j] += relativePower[i][j] * deltaBurnup;
                }
            }

            if (this.ClearFlux === true) this._initializeFlux(1);
            let totalFission = this._calcFission();
            if (totalFission <= 0) {
                this.keff = 0; this.keffCM = 0;
                this._initializeFlux(0);
                this._calcRelativePower();
                this._calcAverageBurnup();
                return this.keff;
            }

            let keffBefore = (this.keff > 0 && this.ClearKeff === false) ? this.keff : 1;
            let keffAfter = keffBefore;

            let fissionNormalizeFactor = 1 / totalFission;
            let fluxNormalizeFactor = keffBefore / totalFission;
            for (let i = 0; i !== x.totalNumberMesh; i++) {
                for (let j = 0; j !== y.totalNumberMesh; j++) {
                    this.fission[i][j] *= fissionNormalizeFactor;
                    for (let g = 0; g !== coreData.NG; g++) this.flux[g][i][j] *= fluxNormalizeFactor;
                }
            }

            this._calcAMatrix();
            this._calc1GroupAverageXS();
            this._calcDcor(0, coreData.NG - 1);
            this.keffCM = this._calcKeffCM();
            this._correctFlux(0, coreData.NG - 1);
            keffBefore = this._calcFission();
            if (keffBefore <= 0) {
                this.keff = 0; this.keffCM = 0;
                this._initializeFlux(0);
                this._calcRelativePower();
                this._calcAverageBurnup();
                return this.keff;
            }
            fissionNormalizeFactor = 1 / keffBefore;
            for (let i = 0; i !== x.totalNumberMesh; i++)
                for (let j = 0; j !== y.totalNumberMesh; j++)
                    this.fission[i][j] *= fissionNormalizeFactor;

            let keffErrorBefore = 0;
            let outerIteration;
            for (outerIteration = 1; outerIteration !== this.OuterIterationMax; outerIteration++) {
                let fluxErrorMax = 0;
                for (let g = 0; g !== coreData.NG; g++) {
                    this._calcQ(g);
                    const fluxError = this._diffusionSweep(g);
                    if (fluxError > fluxErrorMax) fluxErrorMax = fluxError;
                }

                if (outerIteration % this.CMFDPerOuterIteraion === 0) {
                    this._calc1GroupAverageXS();
                    this._calcDcor(0, coreData.NG - 1);
                    this.keffCM = this._calcKeffCM();
                    this._correctFlux(0, coreData.NG - 1);
                }

                keffAfter = this._calcFission();
                this._calcRelativePower();
                if (keffAfter <= 0.0) {
                    this.keff = 0; this.keffCM = 0;
                    this._initializeFlux(0);
                    this._calcRelativePower();
                    this._calcAverageBurnup();
                    return this.keff;
                }
                fissionNormalizeFactor = 1 / keffAfter;

                let burnErrorMax = 0;
                for (let i = 0; i !== x.totalNumberMesh; i++) {
                    for (let j = 0; j !== y.totalNumberMesh; j++) {
                        this.fission[i][j] *= fissionNormalizeFactor;
                        const diffBurn = 0.5 * (relativePower[i][j] + relativePowerBefore[i][j]) * deltaBurnup
                            + burnupBefore[i][j] - burnup[i][j];
                        burnup[i][j] = diffBurn + burnup[i][j];

                        if (burnup[i][j] > 0) {
                            const burnError = Math.abs(diffBurn / burnup[i][j]);
                            if (burnError > burnErrorMax) burnErrorMax = burnError;
                        }
                    }
                }

                const keffError = Math.abs(keffAfter - keffBefore) / keffAfter;
                if (keffError < this.EpsKeff && fluxErrorMax < this.EpsFlux && burnErrorMax < 0.5 * this.EpsFlux) break;

                if (keffError > keffErrorBefore) this.relaxationFactor *= 2;
                else if (2 * keffError < keffErrorBefore) this.relaxationFactor /= 2;

                keffBefore = keffAfter;
                keffErrorBefore = keffError;
                this._calcAMatrix();
            }

            if (outerIteration > this.OuterIterationMax) outerIteration--;
            this.countOuterIteration = outerIteration;
            this.countInnerIteration = this.countInnerIterationTmp;
            this.keff = keffAfter;
            this._calcRelativePower();
            this._calcAverageBurnup();
            return this.keff;
        }

        getMaxFlux(g) {
            if (g < 0 || g >= this.coreData.NG) return 0;
            let max = 0;
            const flux = this.flux;
            const nx = flux[g].length, ny = flux[g][0].length;
            for (let i = 0; i !== nx; i++)
                for (let j = 0; j !== ny; j++)
                    if (flux[g][i][j] > max) max = flux[g][i][j];
            return max;
        }

        getKinf(rx, ry) {
            return this.SigAAve[rx][ry] > 0 ? this.NuSigFAve[rx][ry] / this.SigAAve[rx][ry] : 0;
        }
    }

    ICEBURN.XYDiffusionSolver = XYDiffusionSolver;
})(window.ICEBURN);
