// ICE-BURN (JS) - Port of dataSet/AssemblyData.cs
// One fuel (or non-fuel) assembly type: a name, a display color, and a burnup-ordered
// list of CrossSection points that are linearly interpolated against the local burnup.
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    class AssemblyData {
        constructor(totalEnergyGroup) {
            this.name = '';
            this.color = [255, 255, 255];
            this.xsec = [];
            this.totalEnergyGroup = totalEnergyGroup || 2;

            this.burnup = 0;
            this.weight = 0;
            this.index = 0;
        }

        addCrossSection(xs) {
            let i = 0;
            for (i = 0; i !== this.xsec.length; i++) {
                if (xs.burnup < this.xsec[i].burnup) break;
            }
            this.xsec.splice(i, 0, xs);
        }

        fromJSON(data) {
            this.name = data.name || '';
            this.color = (data.color || [255, 255, 255]).slice();
            this.xsec = [];
            for (const xsData of data.crossSections || []) {
                const xs = new ICEBURN.CrossSection(this.totalEnergyGroup);
                xs.fromJSON(xsData);
                this.addCrossSection(xs);
            }
        }

        toJSON() {
            return {
                name: this.name,
                color: this.color,
                crossSections: this.xsec.map(xs => xs.toJSON())
            };
        }

        setBurnup(inBurnup) {
            this.burnup = inBurnup;

            for (this.index = 0; this.index !== (this.xsec.length - 1); this.index++) {
                if (this.burnup <= this.xsec[this.index + 1].burnup || this.index === (this.xsec.length - 2)) {
                    break;
                }
            }

            if (this.xsec.length !== 1) {
                let weight = (this.burnup - this.xsec[this.index].burnup)
                    / (this.xsec[this.index + 1].burnup - this.xsec[this.index].burnup);
                this.weight = 1 - weight;
            } else {
                this.weight = 1;
            }
        }

        sigA(g) {
            const v = this.xsec[this.index].siga[g];
            if (this.weight === 1) return v;
            return v * this.weight + (1 - this.weight) * this.xsec[this.index + 1].siga[g];
        }

        sigR(g) {
            const v = this.xsec[this.index].sigr[g];
            if (this.weight === 1) return v;
            return v * this.weight + (1 - this.weight) * this.xsec[this.index + 1].sigr[g];
        }

        nuSigF(g) {
            const v = this.xsec[this.index].nusigf[g];
            if (this.weight === 1) return v;
            return v * this.weight + (1 - this.weight) * this.xsec[this.index + 1].nusigf[g];
        }

        sigF(g) {
            const v = this.xsec[this.index].sigf[g];
            if (this.weight === 1) return v;
            return v * this.weight + (1 - this.weight) * this.xsec[this.index + 1].sigf[g];
        }

        chi(g) {
            const v = this.xsec[this.index].chi[g];
            if (this.weight === 1) return v;
            return v * this.weight + (1 - this.weight) * this.xsec[this.index + 1].chi[g];
        }

        d(g) {
            const v = this.xsec[this.index].d[g];
            if (this.weight === 1) return v;
            return v * this.weight + (1 - this.weight) * this.xsec[this.index + 1].d[g];
        }

        sigS(gFrom, gTo) {
            const v = this.xsec[this.index].sigs[gFrom][gTo];
            if (this.weight === 1) return v;
            return v * this.weight + (1 - this.weight) * this.xsec[this.index + 1].sigs[gFrom][gTo];
        }

        exchangeCrossSectionToForward() {
            for (const xs of this.xsec) xs.exchangeCrossSectionToForward();
        }

        exchangeCrossSectionToAdjoint() {
            for (const xs of this.xsec) xs.exchangeCrossSectionToAdjoint();
        }
    }

    ICEBURN.AssemblyData = AssemblyData;
})(window.ICEBURN);
