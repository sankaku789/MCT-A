// Exterior LED drawing for MCT-A vehicle displays.
var dotFont = Resources.readFont(Resources.id('mtr:fonts/dotgothic16.ttf'));
var displayFont = dotFont ? dotFont.deriveFont(java.awt.Font.BOLD, 96) : fallbackFont;

// Prefer monochrome glyphs for the LED. Keep supplementary characters intact.
var symbolFonts = [new java.awt.Font('Segoe UI Symbol', 0, 96), fallbackFont,
                   new java.awt.Font('Segoe UI Emoji', 0, 96)];

function displayText(text) {
    var styled = new java.text.AttributedString(text);
    var fontKey = java.awt.font.TextAttribute.FONT;
    styled.addAttribute(fontKey, displayFont);
    for (var i = 0; i < text.length;) {
        var cp = java.lang.Character.codePointAt(text, i);
        var end = i + java.lang.Character.charCount(cp);
        if (!displayFont.canDisplay(cp)) {
            for (var j = 0; j < symbolFonts.length; j++) {
                if (symbolFonts[j].canDisplay(cp)) {
                    styled.addAttribute(fontKey, symbolFonts[j], i, end);
                    break;
                }
            }
        }
        i = end;
    }
    return styled.getIterator();
}

// LED content is derived solely from RouteView.  The route-language cycle and
// departure number are applied at render time without querying JCM data.
function updateLedTexture(state, view, cycle) {
    if (typeof cycle !== 'number') cycle = Math.floor(Date.now() / 5000);
    var route = '';
    var dest = '';
    var number = '';
    var color = 0;
    if (!view || view.outOfService) {
        dest = label('回送|Out of Service', cycle);
    } else {
        route = label(view.routeNumberRaw, cycle);
        dest = label(view.destinationRaw, cycle);
        number = view.departureNumber || '';
        color = typeof view.color === 'number' ? view.color : 0;
    }
    var key = [route, dest, number, color].join('\n');
    if (key !== state.key) {
        paint(state.texture, route, dest, number, color);
        state.key = key;
    }
}

function paint(texture, route, dest, number, color) {
    var g = texture.graphics;
    g.setColor(new java.awt.Color(0x101010));
    g.fillRect(0, 0, 512, 384);
    if (route) {
        // Keep the route hue, but limit bright backgrounds for white lettering.
        var r = (color >> 16) & 255, green = (color >> 8) & 255, b = color & 255;
        var brightness = 0.299 * r + 0.587 * green + 0.114 * b;
        var factor = brightness > 145 ? 145 / brightness : 1;
        var rgb = (Math.round(r * factor) << 16) | (Math.round(green * factor) << 8) | Math.round(b * factor);
        g.setColor(new java.awt.Color(rgb));
        g.fillRect(0, 0, 512, 128);
        g.fillRect(0, 256, dest ? 176 : 512, 128);
    }
    g.setColor(java.awt.Color.WHITE);
    g.setFont(displayFont);
    var fm = g.getFontMetrics();
    function fit(text, x, y, width) {
        text = text.replace(/[\uFE0E\uFE0F]/g, '');
        if (!text) return;
        var transform = g.getTransform();
        var layout = new java.awt.font.TextLayout(displayText(text), g.getFontRenderContext());
        var w = layout.getAdvance();
        g.translate(x + width / 2, y + 64);
        g.scale(Math.min(1, (width - 16) / w), 1);
        layout.draw(g, -w / 2, (fm.getAscent() - fm.getDescent()) / 2);
        g.setTransform(transform);
    }
    fit(route || dest, 0, 0, 512);
    fit(number, 0, 128, 256);
    if (route && dest) {
        fit(route, 0, 256, 176);
        fit(dest, 176, 256, 336);
    } else {
        fit(dest || route, 0, 256, 512);
    }
    // Keep the destination and service number LEDs at 80% brightness.
    g.setColor(new java.awt.Color(51 << 24, true));
    g.fillRect(0, 0, 512, 384);
    // 32 LED rows per panel. Translucent gaps keep small text legible at a distance.
    g.setColor(new java.awt.Color(140 << 24, true));
    for (var x = 3; x < 512; x += 4) g.fillRect(x, 0, 1, 384);
    for (var y = 3; y < 384; y += 4) g.fillRect(0, y, 512, 1);
    texture.upload();
}

function ledPanels(texture, id) {
    var result = [];
    var wide = vehicleWide(id);
    var scale = vehicleScale(id);
    function point(x, y, z) {
        // JCM's car drawing origin is one block above the OBJ origin.
        return new Vector3f(x * scale, y * scale - 1, z * scale);
    }
    // Left and right edges as viewed from outside, inset within the bezel.
    function panel(row, lx, lz, rx, rz, bottom, top, nx, ny, nz) {
        result.push(QuadDrawCall.create().texture(texture.identifier).renderType('LIGHT')
            .normal(nx, ny, nz)
            .quad(point(lx, top, lz), point(lx, bottom, lz),
                  point(rx, bottom, rz), point(rx, top, rz))
            .uv(0, row / 3, row === 1 ? 0.5 : 1, (row + 1) / 3));
    }
    var side = wide ? 1.478 : 1.398;
    panel(2, side, 0.274, side, -0.274, 3.086, 3.220, -1, 0, 0);
    panel(2, -side, -0.274, -side, 0.274, 3.086, 3.220, 1, 0, 0);
    var end = /_mc$/.test(id) ? 1 : /_tc$/.test(id) ? -1 : 0;
    if (end) {
        panel(0, -0.394 * end, 9.714 * end, 0.394 * end, 9.714 * end, 3.207, 3.399, 0, 0, -end);
        var x = wide ? 0.86 : 0.78;
        var z = wide ? 9.646 : 9.661;
        panel(1, -(x + 0.144) * end, (z - 0.0274) * end,
                 -(x - 0.144) * end, (z + 0.0274) * end, 3.207, 3.349, 0, 0, -end);
    }
    return result;
}
