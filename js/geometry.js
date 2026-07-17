// ICE-BURN (JS) - Port of dataSet/Geometry1D.cs
// Describes one axis (X or Y) of the core: region lengths, mesh subdivision and
// boundary conditions at the minus/plus ends.
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    const BoundaryCondition = Object.freeze({
        Reflective: 'Reflective',
        Vacuum: 'Vacuum',
        Albedo: 'Albedo',
        Periodic: 'Periodic',
        Rotational: 'Rotational',
        ZeroFlux: 'ZeroFlux'
    });

    class Geometry1D {
        constructor() {
            this.totalNumberMesh = 0;
            this.totalNumberRegion = 0;
            this.totalLength = 0.0;
            this.albedoM = 1;
            this.albedoP = 1;
            this.bcm = BoundaryCondition.Reflective;
            this.bcp = BoundaryCondition.Reflective;

            this.length = [];
            this.nmesh = [];
            this.beginMesh = [];
            this.regionID = [];
        }

        // data: {regionCount, length:[float], nmesh:[int], bcm, bcp, albedoM, albedoP}
        setFromData(data) {
            this.totalNumberRegion = data.regionCount > 0 ? data.regionCount : 0;
            this.length = data.length.slice(0, this.totalNumberRegion);
            this.nmesh = data.nmesh.slice(0, this.totalNumberRegion);
            this.beginMesh = new Array(this.totalNumberRegion).fill(0);

            this.bcm = data.bcm || BoundaryCondition.Reflective;
            this.bcp = data.bcp || BoundaryCondition.Reflective;
            this.albedoM = data.albedoM != null ? data.albedoM : 1;
            this.albedoP = data.albedoP != null ? data.albedoP : 1;

            this._setRegionID();

            this.totalLength = this.length.reduce((a, b) => a + b, 0.0);
        }

        _setRegionID() {
            this.totalNumberMesh = this.nmesh.reduce((a, b) => a + b, 0);
            this.regionID = new Array(this.totalNumberMesh);
            let count = 0;
            for (let i = 0; i !== this.totalNumberRegion; i++) {
                this.beginMesh[i] = count;
                for (let n = 0; n !== this.nmesh[i]; n++) {
                    this.regionID[count] = i;
                    count++;
                }
            }
        }

        meshWidth(i) {
            return this.length[i] / this.nmesh[i];
        }

        toJSON() {
            return {
                regionCount: this.totalNumberRegion,
                length: this.length,
                nmesh: this.nmesh,
                bcm: this.bcm,
                bcp: this.bcp,
                albedoM: this.albedoM,
                albedoP: this.albedoP
            };
        }
    }

    ICEBURN.BoundaryCondition = BoundaryCondition;
    ICEBURN.Geometry1D = Geometry1D;
})(window.ICEBURN);
