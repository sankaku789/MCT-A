// Window glass and door indicator drawing for MCT-A vehicle displays.
// Match the model's R179 sliding doors (11 model units, 16 per block).
function glassTravel(vehicle) {
    var t = vehicle.getDoorValue();
    if (t <= 0) return 0;
    function ease(a, b, start, end) {
        var phase = Math.min(1, (t - start) / (end - start));
        return a + (b - a) * (1 - Math.cos(Math.PI * phase)) / 2;
    }
    if (vehicle.isDoorOpening()) {
        return (t > 0.4 ? ease(10, 10.5, 0.4, 0.6) : ease(-10, 10, -0.4, 0.4)) / 16;
    }
    return (t > 0.2 ? ease(1, 10.5, 0.2, 0.6) : ease(-1.5, 1.5, -0.4, 0.4)) / 16;
}

// Queue the green panes with the LCD instead of the OBJ translucent pass.
// The opaque INTERIOR screen must be drawn before the glass writes depth.
function windowGlass(id, left, right) {
    var wide = vehicleWide(id);
    var scale = vehicleScale(id);
    var texture = CONFIG.textureBase +
        (CONFIG.wideMode === 'by-id' ? (wide ? 'w/' : 'n/') : '') + 'alpha.png';
    var result = [];
    function pane(s, center, halfWidth) {
        var x = s * (wide ? 1.43994 : 1.35994) * scale;
        var top = 2.90307 * scale - 1, bottom = 1.96311 * scale - 1;
        var a = center + s * halfWidth * scale, b = center - s * halfWidth * scale;
        result.push(QuadDrawCall.create().texture(texture).renderType('INTERIOR_TRANSLUCENT')
            .normal(-s, 0, 0)
            .quad(new Vector3f(x, top, a), new Vector3f(x, bottom, a),
                  new Vector3f(x, bottom, b), new Vector3f(x, top, b))
            .uv(0.7, 0.7, 0.8, 0.8));
    }
    for (var s = -1; s <= 1; s += 2) {
        // MTR adds PI to the car yaw for rendering, reversing X from the door probes.
        var travel = s > 0 ? left : right;
        for (var i = -1; i <= 1; i++) pane(s, i * 4.8598 * scale, 0.97996);
        if (!/_tc$/.test(id)) pane(s, -9.1496 * scale, 0.41);
        if (!/_mc$/.test(id)) pane(s, 9.1496 * scale, 0.41);
        for (var j = 0; j < 4; j++) {
            var center = (j - 1.5) * 4.8598 * scale;
            var offset = 0.33999 * scale + travel;
            pane(s, center - offset, 0.19999);
            pane(s, center + offset, 0.19999);
        }
    }
    return result;
}

// The right side of the display as seen from outside is -Z on the +X wall.
function doorIndicator(s, lit) {
    // The body closes the back of the 50 x 110 x 30 mm lens.
    var base = s * 1.479, tip = s * 1.510;
    var a = -s * 0.330, b = -s * 0.380;
    var top = 3.208 - 1, bottom = 3.098 - 1;
    var tl = new Vector3f(tip, top, a), tr = new Vector3f(tip, top, b);
    var bl = new Vector3f(tip, bottom, a), br = new Vector3f(tip, bottom, b);
    var backTL = new Vector3f(base, top, a), backTR = new Vector3f(base, top, b);
    var backBL = new Vector3f(base, bottom, a), backBR = new Vector3f(base, bottom, b);
    // Columns: off/on. Rows: front, sides, top, bottom.
    function face(row, nx, ny, nz, p, q, r, t) {
        var u = lit ? 0.5 : 0;
        return QuadDrawCall.create().texture(CONFIG.textureBase + 'door_indicator.png')
            .renderType(lit ? 'LIGHT' : 'INTERIOR').normal(nx, ny, nz)
            .quad(p, q, r, t).uv(u, row / 4, u + 0.5, (row + 1) / 4);
    }
    return [
        face(0, -s, 0, 0, tl, bl, br, tr),
        face(1, 0, 0, -s, backTL, backBL, bl, tl),
        face(1, 0, 0, s, tr, br, backBR, backTR),
        face(2, 0, -1, 0, backTL, tl, tr, backTR),
        face(3, 0, 1, 0, bl, backBL, backBR, br)
    ];
}
