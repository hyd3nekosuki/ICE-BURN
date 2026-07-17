// ICE-BURN (JS) - color helpers
// Port of: viewer/ColorMap.cs (Colormap: HSV ramp for distribution heatmaps)
//          Form1.cs HLSColor() / getRegionColorBup() (HSL-based assembly color darkening by burnup)
window.ICEBURN = window.ICEBURN || {};

(function (ICEBURN) {
    'use strict';

    // Port of ColorMap.Colormap (HSV interpolation used for the burnup/power/flux colorbar).
    class Colormap {
        constructor(start, end, saturation, brightness) {
            if (start === undefined) start = 280.0;
            if (end === undefined) end = 0.0;
            if (saturation === undefined) saturation = 100.0;
            if (brightness === undefined) brightness = 100.0;

            if (start > end) {
                this.reverse = true;
                this.startH = mod(end, 360);
                this.endH = mod(start, 360);
            } else {
                this.reverse = false;
                this.startH = mod(start, 360);
                this.endH = mod(end, 360);
            }
            this.s = clamp(saturation, 0, 100);
            this.v = clamp(brightness, 0, 100);
        }

        // value in [min,max], or value in [0,1] if min/max omitted
        getColor(value, min, max) {
            let v01;
            if (min === undefined || max === undefined) {
                v01 = value;
            } else if (value < min) {
                v01 = 0.0;
            } else if (value > max) {
                v01 = 1.0;
            } else {
                v01 = (value - min) / (max - min);
            }
            if (this.reverse) v01 = 1.0 - v01;
            return hsvToRgb(((this.endH - this.startH) * v01) + this.startH, this.s, this.v);
        }
    }

    function mod(v, m) {
        return ((v % m) + m) % m;
    }
    function clamp(v, lo, hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    function hsvToRgb(h, s, v) {
        s = s / 100;
        v = v / 100;
        h = mod(h, 360);

        if (s === 0.0) {
            const c = Math.round(v * 255);
            return [c, c, c];
        }

        const hi = Math.floor(h / 60.0) % 6;
        const f = (h / 60.0) - hi;
        const p = v * (1 - s);
        const q = v * (1 - f * s);
        const t = v * (1 - (1 - f) * s);

        let r = 0, g = 0, b = 0;
        switch (hi) {
            case 0: r = v; g = t; b = p; break;
            case 1: r = q; g = v; b = p; break;
            case 2: r = p; g = v; b = t; break;
            case 3: r = p; g = q; b = v; break;
            case 4: r = t; g = p; b = v; break;
            case 5: r = v; g = p; b = q; break;
        }
        return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
    }

    // Port of Form1.HLSColor(hue, lightness, saturation) -> Color
    // NOTE: despite the C# name this is an HSL->RGB conversion (.NET Color's
    // GetHue/GetSaturation/GetBrightness are HSL-based, not HSV).
    function hlsColor(hue, lightness, saturation) {
        let i, min, max;
        if (hue >= 360) {
            i = Math.trunc(hue / 360);
            hue -= i * 360;
        } else if (hue < 0.0) {
            i = Math.trunc(-hue / 360);
            hue += (i + 1) * 360;
        }

        if (lightness <= 0.0) return [0, 0, 0];
        else if (lightness >= 1.0) return [255, 255, 255];

        if (saturation < 0) saturation = 0.0;
        else if (saturation > 1) saturation = 1.0;

        if (lightness <= 0.5) {
            min = Math.trunc(lightness * (1.0 - saturation) * 255 + 0.5);
            max = Math.trunc(lightness * (1.0 + saturation) * 255 + 0.5);
        } else {
            min = Math.trunc((lightness * (1.0 + saturation) - saturation) * 255 + 0.5);
            max = Math.trunc((lightness * (1.0 - saturation) + saturation) * 255 + 0.5);
        }

        if (hue < 60) return [max, Math.trunc(min + (max - min) * hue / 60.0 + 0.5), min];
        else if (hue < 120) return [Math.trunc(max - (max - min) * (hue - 60.0) / 60.0 + 0.5), max, min];
        else if (hue < 180) return [min, max, Math.trunc(min + (max - min) * (hue - 120.0) / 60.0 + 0.5)];
        else if (hue < 240) return [min, Math.trunc(max - (max - min) * (hue - 180.0) / 60.0 + 0.5), max];
        else if (hue < 300) return [Math.trunc(min + (max - min) * (hue - 240.0) / 60.0 + 0.5), min, max];
        else return [max, min, Math.trunc(max - (max - min) * (hue - 300.0) / 60.0 + 0.5)];
    }

    // Port of System.Drawing.Color.GetHue/GetSaturation/GetBrightness (HSL).
    function rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const l = (max + min) / 2;
        if (max === min) return { h: 0, s: 0, l: l };

        const d = max - min;
        const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        let h;
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
            case g: h = (b - r) / d + 2; break;
            default: h = (r - g) / d + 4; break;
        }
        h *= 60;
        return { h, s, l };
    }

    // Port of Form1.getRegionColorBup(regColorNew, burnup): darkens an assembly's
    // base color as a function of local burnup (0 GWd/t = full color, 50+ GWd/t = darkest).
    function getRegionColorBup(rgb, burnup) {
        let factor = burnup / 50;
        if (factor > 1) factor = 1;
        else if (factor < -1) factor = 0;
        const hsl = rgbToHsl(rgb[0], rgb[1], rgb[2]);
        const brightness = (1 - factor) * hsl.l;
        return hlsColor(hsl.h, brightness, hsl.s);
    }

    function rgbToCss(rgb) {
        return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    }

    ICEBURN.Colormap = Colormap;
    ICEBURN.colorUtil = { hlsColor, rgbToHsl, getRegionColorBup, rgbToCss };
})(window.ICEBURN);
