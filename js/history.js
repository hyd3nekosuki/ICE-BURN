// ICE-BURN (JS) - Port of dataSet/CoreHistory.cs + redoUndo/* (CommandManager/Memento)
// Simplified into a linear undo/redo snapshot stack: each snapshot is a deep copy of
// the core loading pattern (assembly layout + fine-mesh burnup + initial average burnup).
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    function clone2D(a) { return a.map(row => row.slice()); }

    class CoreHistory {
        constructor(coreData) {
            this.asyID = clone2D(coreData.asyID);
            this.burnup = clone2D(coreData.burnup);
            this.burnupCoreAveInitial = coreData.burnupCoreAveInitial;
        }

        applyTo(coreData) {
            for (let i = 0; i !== this.asyID.length; i++)
                for (let j = 0; j !== this.asyID[i].length; j++)
                    coreData.asyID[i][j] = this.asyID[i][j];

            for (let i = 0; i !== this.burnup.length; i++)
                for (let j = 0; j !== this.burnup[i].length; j++)
                    coreData.burnup[i][j] = this.burnup[i][j];

            coreData.burnupCoreAveInitial = this.burnupCoreAveInitial;
        }
    }

    class HistoryManager {
        constructor(maxSize) {
            this.maxSize = maxSize || 99;
            this.stack = [];
            this.index = -1; // points at the currently-applied snapshot
        }

        refresh(coreData) {
            this.stack = [new CoreHistory(coreData)];
            this.index = 0;
        }

        push(coreData) {
            const snapshot = new CoreHistory(coreData);
            this.stack = this.stack.slice(0, this.index + 1);
            this.stack.push(snapshot);
            if (this.stack.length > this.maxSize) this.stack.shift();
            this.index = this.stack.length - 1;
        }

        canUndo() { return this.index > 0; }
        canRedo() { return this.index >= 0 && this.index < this.stack.length - 1; }

        undo(coreData) {
            if (!this.canUndo()) return false;
            this.index--;
            this.stack[this.index].applyTo(coreData);
            return true;
        }

        redo(coreData) {
            if (!this.canRedo()) return false;
            this.index++;
            this.stack[this.index].applyTo(coreData);
            return true;
        }
    }

    ICEBURN.CoreHistory = CoreHistory;
    ICEBURN.HistoryManager = HistoryManager;
})(window.ICEBURN);
