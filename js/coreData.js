// ICE-BURN (JS) - Port of dataSet/CoreData.cs
// The whole reactor core: X/Y geometry, the region->assembly-type layout, the fine-mesh
// burnup distribution, and the list of assembly types (AssemblyData) available.
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    const util = ICEBURN.util;
    const BoundaryCondition = ICEBURN.BoundaryCondition;

    class CoreData {
        constructor(totalEnergyGroup) {
            this.totalEnergyGroup = totalEnergyGroup;
            this.items = [];
            this.x = new ICEBURN.Geometry1D();
            this.y = new ICEBURN.Geometry1D();

            this.asyID = util.make2D(0, 0);
            this.burnup = util.make2D(0, 0);
            this.burnupAsyAve = util.make2D(0, 0);

            this.isOddRotational = false;
            this.isAdjoint = false;

            this.burnupMin = 0;
            this.burnupMax = 0;
            this.burnupCoreAve = 0;
            this.burnupCoreAveInitial = 0;
        }

        get NG() { return this.totalEnergyGroup; }

        clearAssembly() { this.items = []; }

        addAssembly(item) { this.items.push(item); }

        setBurnupCoreAveInitial() { this.burnupCoreAveInitial = this.burnupCoreAve; }

        getDeltaBurnupCoreAve() { return this.burnupCoreAve - this.burnupCoreAveInitial; }

        // data: { core: { x, y, layout: [ny][nx], burnup: [nyFine][nxFine] }, assemblies: [...] }
        fromJSON(data) {
            this.clearAssembly();
            for (const asyData of data.assemblies) {
                const item = new ICEBURN.AssemblyData(this.totalEnergyGroup);
                item.fromJSON(asyData);
                this.addAssembly(item);
            }
            this._setCore(data.core);
        }

        _setCore(core) {
            this.x.setFromData(core.x);
            this.y.setFromData(core.y);

            const nrx = this.x.totalNumberRegion, nry = this.y.totalNumberRegion;
            this.asyID = util.make2D(nrx, nry, 0);
            for (let j = 0; j !== nry; j++) {
                for (let i = 0; i !== nrx; i++) {
                    this.asyID[i][j] = core.layout[j][i];
                }
            }

            const nmx = this.x.totalNumberMesh, nmy = this.y.totalNumberMesh;
            this.burnup = util.make2D(nmx, nmy, 0);
            this.burnupAsyAve = util.make2D(nrx, nry, 0);

            // Some inputs only give a per-assembly average burnup (no fine-mesh
            // detail): broadcast it across each assembly's fine mesh cells first.
            // An explicit fine-mesh "burnup", if also present, then overrides that
            // with per-cell detail. Mirrors CoreData.SetCore in the original app.
            if (core.burnupAsyAve) {
                for (let j = 0; j !== nry; j++) {
                    for (let i = 0; i !== nrx; i++) {
                        this.burnupAsyAve[i][j] = core.burnupAsyAve[j][i];
                    }
                }
                for (let rx = 0; rx !== nrx; rx++) {
                    const beginX = this.x.beginMesh[rx], endX = beginX + this.x.nmesh[rx] - 1;
                    for (let ry = 0; ry !== nry; ry++) {
                        const beginY = this.y.beginMesh[ry], endY = beginY + this.y.nmesh[ry] - 1;
                        const v = this.burnupAsyAve[rx][ry];
                        for (let i = beginX; i <= endX; i++)
                            for (let j = beginY; j <= endY; j++)
                                this.burnup[i][j] = v;
                    }
                }
            }
            if (core.burnup) {
                for (let j = 0; j !== nmy; j++) {
                    for (let i = 0; i !== nmx; i++) {
                        this.burnup[i][j] = core.burnup[j][i];
                    }
                }
            }
            this.calcBurnupAsyAve();

            // PWR型のRotational境界条件であるか判定
            if (this.x.bcm === BoundaryCondition.Rotational &&
                this.y.bcm === BoundaryCondition.Rotational &&
                this.x.totalNumberRegion === this.y.totalNumberRegion) {
                this.isOddRotational = true;
                for (let i = 1; i !== this.x.nmesh.length; i++) {
                    if (!(2 * this.x.nmesh[0] === this.x.nmesh[i])) { this.isOddRotational = false; break; }
                }
                for (let j = 1; j !== this.y.nmesh.length; j++) {
                    if (!(2 * this.y.nmesh[0] === this.y.nmesh[j])) { this.isOddRotational = false; break; }
                }
            } else {
                this.isOddRotational = false;
            }

            this.isAdjoint = false;
        }

        toJSON() {
            const nrx = this.x.totalNumberRegion, nry = this.y.totalNumberRegion;
            const layout = new Array(nry);
            for (let j = 0; j !== nry; j++) {
                layout[j] = new Array(nrx);
                for (let i = 0; i !== nrx; i++) layout[j][i] = this.asyID[i][j];
            }

            const nmx = this.x.totalNumberMesh, nmy = this.y.totalNumberMesh;
            const burnup = new Array(nmy);
            for (let j = 0; j !== nmy; j++) {
                burnup[j] = new Array(nmx);
                for (let i = 0; i !== nmx; i++) burnup[j][i] = this.burnup[i][j];
            }

            return {
                core: { x: this.x.toJSON(), y: this.y.toJSON(), layout, burnup },
                assemblies: this.items.map(item => item.toJSON())
            };
        }

        calcBurnupAsyAve() {
            const x = this.x, y = this.y;
            for (let rx = 0; rx !== x.totalNumberRegion; rx++) {
                const beginX = x.beginMesh[rx], endX = beginX + x.nmesh[rx] - 1;
                for (let ry = 0; ry !== y.totalNumberRegion; ry++) {
                    const beginY = y.beginMesh[ry], endY = beginY + y.nmesh[ry] - 1;
                    let bupAve = 0.0;
                    for (let i = beginX; i <= endX; i++) {
                        for (let j = beginY; j <= endY; j++) {
                            bupAve += this.burnup[i][j];
                        }
                    }
                    bupAve /= (x.nmesh[rx] * y.nmesh[ry]);
                    this.burnupAsyAve[rx][ry] = bupAve;
                }
            }
        }

        _counterChangeForSameNode(pos1, pos2) {
            const x = this.x, y = this.y;

            let tmpID = this.asyID[pos1.x][pos1.y];
            this.asyID[pos1.x][pos1.y] = this.asyID[pos2.x][pos2.y];
            this.asyID[pos2.x][pos2.y] = tmpID;

            let tmpBup = this.burnupAsyAve[pos1.x][pos1.y];
            this.burnupAsyAve[pos1.x][pos1.y] = this.burnupAsyAve[pos2.x][pos2.y];
            this.burnupAsyAve[pos2.x][pos2.y] = tmpBup;

            const beginPos1 = { x: 0, y: 0 }, beginPos2 = { x: 0, y: 0 };
            for (let i = 0; i !== pos1.x; i++) beginPos1.x += x.nmesh[i];
            for (let i = 0; i !== pos2.x; i++) beginPos2.x += x.nmesh[i];
            for (let j = 0; j !== pos1.y; j++) beginPos1.y += y.nmesh[j];
            for (let j = 0; j !== pos2.y; j++) beginPos2.y += y.nmesh[j];

            for (let j = 0; j !== y.nmesh[pos1.y]; j++) {
                for (let i = 0; i !== x.nmesh[pos1.x]; i++) {
                    const tmp = this.burnup[beginPos1.x + i][beginPos1.y + j];
                    this.burnup[beginPos1.x + i][beginPos1.y + j] = this.burnup[beginPos2.x + i][beginPos2.y + j];
                    this.burnup[beginPos2.x + i][beginPos2.y + j] = tmp;
                }
            }
        }

        // Swaps two assembly positions (right-click marking in the UI). Returns false when
        // the two positions are geometrically incompatible (different sizes / not on the
        // diagonal-symmetry axis under rotational symmetry).
        counterChange(pos1, pos2) {
            const x = this.x, y = this.y;

            if (x.nmesh[pos1.x] === x.nmesh[pos2.x] && y.nmesh[pos1.y] === y.nmesh[pos2.y]) {
                this._counterChangeForSameNode(pos1, pos2);

                if (this.isOddRotational && ((pos1.x === 0 && pos2.x === 0) || (pos1.y === 0 && pos2.y === 0))) {
                    this._counterChangeForSameNode({ x: pos1.y, y: pos1.x }, { x: pos2.y, y: pos2.x });
                }
                return true;
            } else if (this.isOddRotational && !((pos1.x === 0 && pos1.y === 0) || (pos2.x === 0 && pos2.y === 0))) {
                let posDiag, posCross;
                if (pos1.x === pos1.y) { posDiag = pos1; posCross = pos2; }
                else if (pos2.x === pos2.y) { posDiag = pos2; posCross = pos1; }
                else return false;

                if (posCross.x !== posCross.y && (posCross.x === 0 || posCross.y === 0)) {
                    let tmpID = this.asyID[posDiag.x][posDiag.y];
                    this.asyID[posDiag.x][posDiag.y] = this.asyID[posCross.x][posCross.y];
                    this.asyID[posCross.x][posCross.y] = tmpID;
                    this.asyID[posCross.y][posCross.x] = tmpID;

                    let tmpBup = this.burnupAsyAve[posDiag.x][posDiag.y];
                    this.burnupAsyAve[posDiag.x][posDiag.y] = this.burnupAsyAve[posCross.x][posCross.y];
                    this.burnupAsyAve[posCross.x][posCross.y] = tmpBup;
                    this.burnupAsyAve[posCross.y][posCross.x] = tmpBup;

                    const beginPosDiag = { x: 0, y: 0 }, beginPosCross = { x: 0, y: 0 };
                    for (let i = 0; i !== posDiag.x; i++) beginPosDiag.x += x.nmesh[i];
                    for (let i = 0; i !== posCross.x; i++) beginPosCross.x += x.nmesh[i];
                    for (let j = 0; j !== posDiag.y; j++) beginPosDiag.y += y.nmesh[j];
                    for (let j = 0; j !== posCross.y; j++) beginPosCross.y += y.nmesh[j];

                    if (posCross.x === 0) {
                        for (let j = 0; j !== y.nmesh[posDiag.y]; j++) {
                            for (let i = 0; i !== Math.trunc(x.nmesh[posDiag.x] / 2); i++) {
                                const tmp = this.burnup[beginPosDiag.x + i][beginPosDiag.y + j];
                                this.burnup[beginPosDiag.x + i][beginPosDiag.y + j] =
                                    this.burnup[beginPosCross.y + j][beginPosCross.x - (i + 1 - Math.trunc(x.nmesh[posDiag.x] / 2))];
                                this.burnup[beginPosCross.y + j][beginPosCross.x - (i + 1 - Math.trunc(x.nmesh[posDiag.x] / 2))] = tmp;
                            }
                        }
                        for (let j = 0; j !== y.nmesh[posDiag.y]; j++) {
                            for (let i = Math.trunc(x.nmesh[posDiag.x] / 2); i !== x.nmesh[posDiag.x]; i++) {
                                const tmp = this.burnup[beginPosDiag.x + i][beginPosDiag.y + j];
                                this.burnup[beginPosDiag.x + i][beginPosDiag.y + j] =
                                    this.burnup[beginPosCross.x + (i - Math.trunc(x.nmesh[posDiag.x] / 2))][beginPosCross.y + j];
                                this.burnup[beginPosCross.x + (i - Math.trunc(x.nmesh[posDiag.x] / 2))][beginPosCross.y + j] = tmp;
                            }
                        }
                        return true;
                    } else {
                        for (let j = 0; j !== Math.trunc(y.nmesh[posDiag.y] / 2); j++) {
                            for (let i = 0; i !== x.nmesh[posDiag.x]; i++) {
                                const tmp = this.burnup[beginPosDiag.x + i][beginPosDiag.y + j];
                                this.burnup[beginPosDiag.x + i][beginPosDiag.y + j] =
                                    this.burnup[beginPosCross.y - (j + 1 - Math.trunc(y.nmesh[posDiag.y] / 2))][beginPosCross.x + i];
                                this.burnup[beginPosCross.y - (j + 1 - Math.trunc(y.nmesh[posDiag.y] / 2))][beginPosCross.x + i] = tmp;
                            }
                        }
                        for (let j = Math.trunc(y.nmesh[posDiag.y] / 2); j !== y.nmesh[posDiag.y]; j++) {
                            for (let i = 0; i !== x.nmesh[posDiag.x]; i++) {
                                const tmp = this.burnup[beginPosDiag.x + i][beginPosDiag.y + j];
                                this.burnup[beginPosDiag.x + i][beginPosDiag.y + j] =
                                    this.burnup[beginPosCross.x + i][beginPosCross.y + (j - Math.trunc(y.nmesh[posDiag.y] / 2))];
                                this.burnup[beginPosCross.x + i][beginPosCross.y + (j - Math.trunc(y.nmesh[posDiag.y] / 2))] = tmp;
                            }
                        }
                        return true;
                    }
                }
                return false;
            }
            return false;
        }

        _reverseX(pos) {
            const x = this.x, y = this.y;
            const beginPos = { x: 0, y: 0 };
            for (let i = 0; i !== pos.x; i++) beginPos.x += x.nmesh[i];
            for (let j = 0; j !== pos.y; j++) beginPos.y += y.nmesh[j];

            for (let j = 0; j !== y.nmesh[pos.y]; j++) {
                for (let i = 0; i !== Math.trunc(x.nmesh[pos.x] / 2); i++) {
                    const tmp = this.burnup[beginPos.x + i][beginPos.y + j];
                    this.burnup[beginPos.x + i][beginPos.y + j] = this.burnup[beginPos.x + x.nmesh[pos.x] - i - 1][beginPos.y + j];
                    this.burnup[beginPos.x + x.nmesh[pos.x] - i - 1][beginPos.y + j] = tmp;
                }
            }
        }

        flipHorizontall(pos) {
            this._reverseX(pos);
            if ((this.isOddRotational && pos.x === 0) || pos.y === 0) {
                this._reverseY({ x: pos.y, y: pos.x });
            }
        }

        _reverseY(pos) {
            const x = this.x, y = this.y;
            const beginPos = { x: 0, y: 0 };
            for (let i = 0; i !== pos.x; i++) beginPos.x += x.nmesh[i];
            for (let j = 0; j !== pos.y; j++) beginPos.y += y.nmesh[j];

            for (let j = 0; j !== Math.trunc(y.nmesh[pos.y] / 2); j++) {
                for (let i = 0; i !== x.nmesh[pos.x]; i++) {
                    const tmp = this.burnup[beginPos.x + i][beginPos.y + j];
                    this.burnup[beginPos.x + i][beginPos.y + j] = this.burnup[beginPos.x + i][beginPos.y + y.nmesh[pos.y] - j - 1];
                    this.burnup[beginPos.x + i][beginPos.y + y.nmesh[pos.y] - j - 1] = tmp;
                }
            }
        }

        flipVertical(pos) {
            this._reverseY(pos);
            if ((this.isOddRotational && pos.x === 0) || pos.y === 0) {
                this._reverseX({ x: pos.y, y: pos.x });
            }
        }

        // D value at region assembly index z, group g, at the given local burnup.
        D(z, g, burnup) {
            const asyData = this.items[z];
            asyData.setBurnup(burnup);
            return asyData.d(g);
        }

        _setAssemblyIDForSingleNode(pos, setID, setBurnup) {
            const x = this.x, y = this.y;
            this.asyID[pos.x][pos.y] = setID;
            this.burnupAsyAve[pos.x][pos.y] = setBurnup;

            const begin = { x: x.beginMesh[pos.x], y: y.beginMesh[pos.y] };
            const end = { x: begin.x + x.nmesh[pos.x] - 1, y: begin.y + y.nmesh[pos.y] - 1 };
            for (let i = begin.x; i <= end.x; i++) {
                for (let j = begin.y; j <= end.y; j++) {
                    if (!(this.burnup[i][j] < 0)) this.burnup[i][j] = setBurnup;
                }
            }
        }

        setAssemblyID(pos, setID, setBurnup) {
            this._setAssemblyIDForSingleNode(pos, setID, setBurnup);
            if (this.isOddRotational && (pos.x === 0 || pos.y === 0) && pos.x !== pos.y) {
                this._setAssemblyIDForSingleNode({ x: pos.y, y: pos.x }, setID, setBurnup);
            }
        }

        setAdjointCrossSection(isAdjoint) {
            if (isAdjoint === false) {
                for (const item of this.items) item.exchangeCrossSectionToForward();
                this.isAdjoint = false;
            }
            if (isAdjoint === true) {
                for (const item of this.items) item.exchangeCrossSectionToAdjoint();
                this.isAdjoint = true;
            }
        }
    }

    ICEBURN.CoreData = CoreData;
})(window.ICEBURN);
