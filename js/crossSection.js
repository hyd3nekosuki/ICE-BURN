// ICE-BURN (JS) - Port of dataSet/CrossSection.cs
// Macroscopic multi-group cross sections for one assembly type at one burnup point.
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    class CrossSection {
        constructor(ng) {
            this.ng = 0;
            this.fissile = false;
            this.totalChi = 0.0;
            this.totalNuSigF = 0.0;
            this.kinf = 0.0;
            this.burnup = 0.0;
            this.isAdjoint = false;

            this.sigt = [];
            this.siga = [];
            this.sigr = [];
            this.nusigf = [];
            this.sigf = [];
            this.chi = [];
            this.d = [];
            this.sigs = [];

            this.setTotalNumberGroup(ng || 0);
        }

        setTotalNumberGroup(ng) {
            if (ng > 0) {
                this.clear();
                this.ng = ng;
                this.sigt = new Array(ng).fill(0);
                this.siga = new Array(ng).fill(0);
                this.sigr = new Array(ng).fill(0);
                this.nusigf = new Array(ng).fill(0);
                this.sigf = new Array(ng).fill(0);
                this.chi = new Array(ng).fill(0);
                this.d = new Array(ng).fill(0);
                this.sigs = ICEBURN.util.make2D(ng, ng, 0);
            }
        }

        clear() {
            this.ng = 0;
            this.fissile = false;
            this.totalChi = 0.0;
            this.totalNuSigF = 0.0;
            this.kinf = 0.0;
            this.isAdjoint = false;
        }

        // normalizeChi defaults to false, matching CrossSection.Recalc()
        recalc(normalizeChi) {
            this._calcSigR();
            this._checkFissile(!!normalizeChi);
            this._calcKinf();
        }

        _calcSigR() {
            for (let g = 0; g !== this.ng; ++g) {
                let sigt = this.siga[g];
                for (let gTo = 0; gTo !== this.ng; ++gTo) sigt += this.sigs[g][gTo];
                this.sigt[g] = sigt;
                this.sigr[g] = sigt - this.sigs[g][g];
            }
        }

        _checkFissile(normalizeChi) {
            this.fissile = false;
            for (let g = 0; g !== this.ng; ++g) {
                if (this.nusigf[g] > 0.0) { this.fissile = true; break; }
            }

            if (this.fissile) {
                this.totalChi = 0.0;
                this.totalNuSigF = 0.0;
                for (let g = 0; g !== this.ng; ++g) {
                    this.totalChi += this.chi[g];
                    this.totalNuSigF += this.nusigf[g];
                }

                if (this.totalChi <= 0.0) {
                    for (let g = 0; g !== this.ng; ++g) this.chi[g] = 0.0;
                    this.totalChi = 0.0;
                } else if (normalizeChi) {
                    for (let g = 0; g !== this.ng; ++g) this.chi[g] = this.chi[g] / this.totalChi;
                    this.totalChi = 1.0;
                }

                for (let g = 0; g !== this.ng; ++g) {
                    if (this.sigf[g] <= 0.0) this.sigf[g] = this.nusigf[g] / 2.43;
                }
            } else {
                for (let g = 0; g !== this.ng; ++g) {
                    this.sigf[g] = 0.0;
                    this.nusigf[g] = 0.0;
                    this.chi[g] = 0.0;
                }
                this.totalChi = 0.0;
                this.totalNuSigF = 0.0;
            }
        }

        _calcKinf() {
            const ng = this.ng;
            const flux = new Array(ng).fill(1.0);
            const outerIterationMax = 1000;
            const criterion = 1.0e-7;

            let kinfBefore = this.kinf = 1.0;

            let production = 0.0;
            for (let g = 0; g !== ng; ++g) production += this.nusigf[g] * flux[g];
            if (production <= 0.0) { this.kinf = 0.0; return; }

            for (let g = 0; g !== ng; ++g) flux[g] = flux[g] * this.kinf / this.totalChi * production;

            for (let outer = 1; outer <= outerIterationMax; ++outer) {
                for (let g = 0; g !== ng; ++g) {
                    let scatter = 0.0;
                    for (let gFrom = 0; gFrom !== g; ++gFrom) scatter += this.sigs[gFrom][g] * flux[gFrom];
                    for (let gFrom = g + 1; gFrom !== ng; ++gFrom) scatter += this.sigs[gFrom][g] * flux[gFrom];
                    flux[g] = (this.chi[g] / this.totalChi + scatter) / this.sigr[g];
                }

                production = 0.0;
                for (let g = 0; g !== ng; ++g) production += this.nusigf[g] * flux[g];
                this.kinf = this.totalChi * production;

                const kinfErr = Math.abs((this.kinf - kinfBefore) / this.kinf);
                if (kinfErr < criterion) break;
                kinfBefore = this.kinf;
            }
        }

        // data: {burnup, d:[ng], sigA:[ng], nuSigF:[ng], chi:[ng], sigS:[ng][ng]}
        // Mirrors CrossSection.SetXml: only D / SigA / NuSigF / chi / SigS are read from
        // the input file; SigR/SigT/Kinf are always re-derived via recalc().
        fromJSON(data) {
            this.burnup = data.burnup || 0.0;
            this.d = data.d.slice();
            this.siga = data.sigA.slice();
            this.nusigf = data.nuSigF.slice();
            this.chi = data.chi.slice();
            this.sigs = data.sigS.map(row => row.slice());
            this.recalc(true);
        }

        toJSON() {
            return {
                burnup: this.burnup,
                d: this.d,
                sigA: this.siga,
                nuSigF: this.nusigf,
                chi: this.chi,
                sigS: this.sigs
            };
        }

        exchangeCrossSectionToForward() {
            if (this.isAdjoint === true) {
                for (let gFrom = 0; gFrom !== this.ng; ++gFrom) {
                    for (let gTo = gFrom; gTo !== this.ng; ++gTo) {
                        const tmp = this.sigs[gFrom][gTo];
                        this.sigs[gFrom][gTo] = this.sigs[gTo][gFrom];
                        this.sigs[gTo][gFrom] = tmp;
                    }
                }
                for (let g = 0; g !== this.ng; g++) {
                    const tmp = this.nusigf[g];
                    this.nusigf[g] = this.chi[g];
                    this.chi[g] = tmp;
                }
                this._calcSigR();
                this._checkFissile(false);
            }
            this.isAdjoint = false;
        }

        exchangeCrossSectionToAdjoint() {
            if (this.isAdjoint === false) {
                for (let gFrom = 0; gFrom !== this.ng; ++gFrom) {
                    for (let gTo = gFrom; gTo !== this.ng; ++gTo) {
                        const tmp = this.sigs[gFrom][gTo];
                        this.sigs[gFrom][gTo] = this.sigs[gTo][gFrom];
                        this.sigs[gTo][gFrom] = tmp;
                    }
                }
                for (let g = 0; g !== this.ng; g++) {
                    const tmp = this.nusigf[g];
                    this.nusigf[g] = this.chi[g];
                    this.chi[g] = tmp;
                }
                this._checkFissile(false);
            }
            this.isAdjoint = true;
        }
    }

    ICEBURN.CrossSection = CrossSection;
})(window.ICEBURN);
