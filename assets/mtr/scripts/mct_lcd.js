// Interior LCD information and drawing for MCT-A vehicle displays.
var fontCache = {};

function uiFont(style, size) {
    var key = style + ':' + size;
    var font = fontCache[key];
    if (!font) {
        font = new java.awt.Font('SansSerif', style, size);
        fontCache[key] = font;
    }
    return font;
}

var fallbackFont = uiFont(1, 96);

// Build the LCD display model exclusively from RouteView.  JCM route data is
// never queried here; station labels are converted at render time so the 5 s
// language cycle stays a presentation concern.
function updateLcdTextures(state, view, cycle, now) {
    if (typeof cycle !== 'number') cycle = Math.floor(Date.now() / 5000);
    if (typeof now !== 'number') now = Date.now();

    var stations = [];
    var routeRaw = view ? view.routeNumberRaw : '';
    var destRaw = view ? view.destinationRaw : '';
    var nameRaw = view ? view.routeNameRaw : '';
    var color = view && typeof view.color === 'number' ? view.color : 0;
    var mapIndex = view ? view.mapIndex : 0;
    var stopped = !!(view && view.stopped);
    var reversed = !!(view && view.displayReversed);
    var outOfService = !view || !!view.outOfService;

    if (outOfService) {
        routeRaw = '';
        nameRaw = '';
        destRaw = '回送|Out of Service';
        color = 0;
        mapIndex = 0;
        stopped = false;
    } else {
        var sourceStops = view.stops || [];
        var start = view.mapStartIndex || 0;
        for (var i = start; i < sourceStops.length && stations.length < 6; i++) {
            var stop = sourceStops[i];
            if (!stop || !stop.name) break;
            stations.push(displayLabel(state, stop.name, cycle));
        }
        if (mapIndex < 0) mapIndex = 0;
        if (mapIndex >= stations.length && stations.length) mapIndex = stations.length - 1;
    }

    var route = label(routeRaw, cycle);
    var destination = label(destRaw, cycle);
    var showInfo = false;
    if (!outOfService && stopped) {
        // One physical stop keeps one timer across route commit and transient
        // API loss; only leaving the stopped state starts a new timer.
        if (state.stoppedAt < 0 || !state.lcdWasStopped) {
            state.stoppedAt = now;
        }
        state.lcdWasStopped = true;
        // While stopped: route map 30 s, then the through-service notice 10 s.
        showInfo = ((now - state.stoppedAt) % 40000) >= 30000;
    } else {
        state.stoppedAt = -1;
        state.lcdWasStopped = false;
    }

    var info = {
        stations: stations,
        mapIndex: mapIndex,
        current: stopped,
        route: route,
        destination: destination,
        color: color,
        english: cycle % 2 === 1,
        reversed: reversed,
        routeRaw: String(routeRaw || ''),
        destRaw: String(destRaw || ''),
        nameRaw: String(nameRaw || ''),
        showInfo: showInfo
    };
    var lcdKey = JSON.stringify(info);
    if (lcdKey !== state.lcdKey) {
        paintLcd(state.lcd, info);
        paintGlow(state.glow, state.lcd);
        state.lcdKey = lcdKey;
    }
}

function paintGlow(texture, lcd) {
    // Full-resolution translucent copy for a crisp, subtle emissive overlay.
    // Copy the entire shared LCD; a cleared corner renders black on LIGHT.
    var g = texture.graphics;
    g.setComposite(java.awt.AlphaComposite.getInstance(java.awt.AlphaComposite.SRC, 0.18));
    g.drawImage(lcd.bufferedImage, 0, 0, null);
    g.setComposite(java.awt.AlphaComposite.SrcOver);
    texture.upload();
}

// Fit long destination names by reducing the font size before any horizontal squeeze.
function fittedText(g, value, center, y, width, size, fill, bold, minSize) {
    if (!value) return;
    var style = bold ? 1 : 0;
    var fitted = size;
    var font = uiFont(style, fitted);
    var fm = g.getFontMetrics(font);
    var w = fm.stringWidth(value);
    if (w > width) {
        var low = minSize, high = size;
        while (low < high) {
            var mid = Math.ceil((low + high) / 2);
            var test = g.getFontMetrics(uiFont(style, mid)).stringWidth(value);
            if (test <= width) low = mid; else high = mid - 1;
        }
        fitted = low;
        font = uiFont(style, fitted);
        fm = g.getFontMetrics(font);
        w = fm.stringWidth(value);
    }
    var transform = g.getTransform();
    g.setFont(font);
    g.setColor(fill);
    g.translate(center, y);
    g.scale(Math.min(1, width / w), 1);
    g.drawString(value, -w / 2, (fm.getAscent() - fm.getDescent()) / 2);
    g.setTransform(transform);
}

function paintInfoScreen(g, info) {
    var black = java.awt.Color.BLACK;
    var white = java.awt.Color.WHITE;
    function draw(value, center, y, width, size, fill, bold) {
        if (!value) return;
        var font = uiFont(bold ? 1 : 0, size);
        var fm = g.getFontMetrics(font);
        var transform = g.getTransform();
        var w = fm.stringWidth(value);
        g.setFont(font);
        g.setColor(fill);
        g.translate(center, y);
        g.scale(Math.min(1, width / w), 1);
        g.drawString(value, -w / 2, (fm.getAscent() - fm.getDescent()) / 2);
        g.setTransform(transform);
    }
    var x = 7, y = 185, w = 1010, h = 384;
    // Top notice bar
    g.setColor(new java.awt.Color(0xbfbfbf));
    g.fillRect(x, y, w, 50);
    draw('発車までしばらくお待ちください。', 512, y + 25, 960, 32, black, false);

    // Via / through-service description (MTR route name)
    var routeName = labelPart(info.nameRaw, 0);
    var routeTypeJa = labelPart(info.routeRaw, 0);
    var routeTypeEn = labelPart(info.routeRaw, 1);
    var destJa = labelPart(info.destRaw, 0);
    var destEn = labelPart(info.destRaw, 1);
    if (!routeName) routeName = routeTypeJa || destJa;
    draw('この電車は ' + routeName, 512, y + 125, 970, 46, black, true);

    // Bottom-left: service type box
    var boxX = 58, boxY = 350, boxW = 380, boxH = 206;
    g.setColor(new java.awt.Color(info.color));
    g.fillRoundRect(boxX, boxY, boxW, boxH, 26, 26);
    draw(routeTypeJa, boxX + boxW / 2, boxY + 70, boxW - 40, 82, white, true);
    draw(routeTypeEn, boxX + boxW / 2, boxY + 152, boxW - 44, 44, white, true);

    // Bottom-right: reserve a separate slot for the suffix so long names cannot overlap it.
    var destLeft = 468, destRight = 826;
    var suffixLeft = 850, suffixRight = 958;
    fittedText(g, destJa, (destLeft + destRight) / 2, 428, destRight - destLeft, 104, black, true, 24);
    fittedText(g, 'ゆき', (suffixLeft + suffixRight) / 2, 450, suffixRight - suffixLeft, 54, black, true, 20);
    draw('for ' + destEn, 660, 520, 390, 34, black, true);
}

function paintLcd(texture, info) {
    // Each half of the texture is a complete screen, ordered by the side in panels().
    for (var side = 0; side < 2; side++) {
        var g = texture.graphics.create(side * 1024, 0, 1024, 576);
        try {
            // Screen-right points toward Mc (+Z) on the +X wall, toward Tc on -X.
            paintLcdSide(g, info, side === 0 ? !info.reversed : info.reversed);
        } finally {
            g.dispose();
        }
    }
    texture.upload();
}

// Car numbers sit in this screen-local box, overlaid per car on all 8 screens.
var carNumberBox = {x: 957, y: 6, width: 64, height: 44};

function paintCarNumber(texture, carNumber) {
    var g = texture.graphics;
    var ink = new java.awt.Color(0x151515);
    var white = java.awt.Color.WHITE;
    var box = carNumberBox;
    g.setRenderingHint(java.awt.RenderingHints.KEY_ANTIALIASING, java.awt.RenderingHints.VALUE_ANTIALIAS_ON);
    g.setColor(ink);
    g.fillRect(0, 0, box.width, box.height);
    var value = String(carNumber);
    var font = uiFont(1, 41);
    var fm = g.getFontMetrics(font);
    var w = fm.stringWidth(value);
    var transform = g.getTransform();
    g.setFont(font);
    g.setColor(white);
    g.translate(989 - box.x, 28 - box.y);
    g.scale(Math.min(1, 56 / w), 1);
    g.drawString(value, -w / 2, (fm.getAscent() - fm.getDescent()) / 2);
    g.setTransform(transform);
    texture.upload();
}

// Pick a readable current-position/arrow color from a small curated palette.
// Candidates use both RGB distance and brightness difference against the route
// color; black is only considered for bright route colors.
var lcdMarkerPalette = [0xe02020, 0x1e6fd9, 0x008a3c, 0xd97700, 0x151515];

function lcdColorChannels(color) {
    var value = Number(color);
    if (!isFinite(value)) value = 0;
    value = value & 0xffffff;
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function lcdRelativeLuminance(color) {
    var channels = lcdColorChannels(color);
    function linear(value) {
        var v = value / 255;
        return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * linear(channels[0]) +
        0.7152 * linear(channels[1]) +
        0.0722 * linear(channels[2]);
}

function lcdColorDistance(a, b) {
    var ca = lcdColorChannels(a), cb = lcdColorChannels(b);
    var dr = ca[0] - cb[0], dg = ca[1] - cb[1], db = ca[2] - cb[2];
    return Math.sqrt(dr * dr + dg * dg + db * db);
}

function routeMarkerColor(routeColor) {
    var routeValue = Number(routeColor);
    if (!isFinite(routeValue)) routeValue = 0;
    routeValue = routeValue & 0xffffff;
    var routeLum = lcdRelativeLuminance(routeValue);
    var brightRoute = routeLum >= 0.35;
    var lumWeight = brightRoute ? 300 : 100;
    var best = lcdMarkerPalette[0];
    var bestScore = -1;
    for (var i = 0; i < lcdMarkerPalette.length; i++) {
        var candidate = lcdMarkerPalette[i];
        if (candidate === routeValue) continue;
        if (candidate === 0x151515 && !brightRoute) continue;
        var score = lcdColorDistance(routeValue, candidate) +
            lumWeight * Math.abs(routeLum - lcdRelativeLuminance(candidate));
        if (score > bestScore) {
            bestScore = score;
            best = candidate;
        }
    }
    return best;
}

function paintLcdSide(g, info, pointsLeft) {
    var stations = info.stations, english = info.english;
    var ink = new java.awt.Color(0x151515);
    var white = java.awt.Color.WHITE;
    var line = new java.awt.Color(info.color);
    g.setRenderingHint(java.awt.RenderingHints.KEY_ANTIALIASING, java.awt.RenderingHints.VALUE_ANTIALIAS_ON);
    function text(value, center, y, width, size, fill) {
        if (!value) return;
        var font = uiFont(1, size);
        var fm = g.getFontMetrics(font);
        var transform = g.getTransform();
        var w = fm.stringWidth(value);
        g.setFont(font);
        g.setColor(fill);
        g.translate(center, y);
        g.scale(Math.min(1, width / w), 1);
        g.drawString(value, -w / 2, (fm.getAscent() - fm.getDescent()) / 2);
        g.setTransform(transform);
    }
    g.setColor(ink);
    g.fillRect(0, 0, 1024, 576);
    g.setColor(white);
    g.fillRect(7, 185, 1010, 384);
    text(english ? 'Car' : '号車', 989, 62, 54, 19, white);
    if (!stations.length) {
        text(info.destination, 512, 92, 844, 90, white);
    } else {
        if (info.route) {
            g.setColor(line);
            g.fillRect(13, 12, 304, 62);
            text(info.route, 165, 42, 288, 55, white);
        }
        if (info.destination) {
            // Separate rows keep the suffix clear of long destination names.
            fittedText(g, info.destination, 165, 115, 300, 58, white, true, 24);
            text(english ? 'for' : 'ゆき', english ? 39 : 288, 169, 54, 22, white);
        }
        var heading = info.current ? (english ? 'Now stopping at' : 'ただいま') : (english ? 'Next' : '次は');
        var headingWidth = english && info.current ? 280 : 176;
        fittedText(g, heading, 353 + headingWidth / 2, 40, headingWidth, 43, white, true, 22);
        var index = info.mapIndex;
        var moving = !info.current && index + 1 < stations.length;
        text(stations[moving ? index + 1 : index], 643, 117, 610, 114, white);

        if (info.showInfo) {
            paintInfoScreen(g, info);
        } else {
        // Only the arrow and band change when leaving the platform.
        var bandLeft = 42, bodyRight = 970, tipRight = 997;
        var top = 344, mid = 376, bottom = 408;
        var step = (bodyRight - bandLeft) / stations.length;
        var centers = [];
        for (var i = 0; i < stations.length; i++) {
            centers.push(Math.round(bandLeft + (i + 0.5) * step));
        }
        var arrowTip = index + 1 < stations.length ?
            Math.round((centers[index] + centers[index + 1]) / 2) : tipRight;
        var gap = 5;
        // Mirror only the paths. Place the labels and dots after restoring the transform.
        var transform = g.getTransform();
        if (pointsLeft) {
            g.translate(1024, 0);
            g.scale(-1, 1);
        }
        // Adjacent segments share the same chevron boundary.
        var segment = function (start, end, color) {
            var tail = start === bandLeft ? start : start - 30;
            var corner = end === tipRight ? bodyRight : end - 30;
            var path = new java.awt.geom.GeneralPath();
            path.moveTo(tail, top);
            path.lineTo(corner, top);
            path.lineTo(end, mid);
            path.lineTo(corner, bottom);
            path.lineTo(tail, bottom);
            path.lineTo(start, mid);
            path.closePath();
            g.setColor(color);
            g.fill(path);
        };
        var markerColor = new java.awt.Color(routeMarkerColor(info.color));
        var passedColor = new java.awt.Color(0xbfbfbf);
        if (moving || (info.current && index > 0)) {
            var greyTip = moving ? arrowTip : Math.round((centers[index - 1] + centers[index]) / 2);
            segment(bandLeft, greyTip, passedColor);
        }
        if (info.current) {
            segment(index > 0 ? greyTip + gap : bandLeft, arrowTip, markerColor);
            if (arrowTip < tipRight) segment(arrowTip + gap, tipRight, line);
        } else if (moving) {
            var chevronStart = arrowTip + 7, chevronEnd = chevronStart + 27;
            segment(chevronStart, chevronEnd, markerColor);
            segment(chevronEnd + 7, tipRight, line);
        } else {
            segment(bandLeft, tipRight, line);
        }
        g.setTransform(transform);
        for (var i = 0; i < stations.length; i++) {
            var x = pointsLeft ? 1024 - centers[i] : centers[i];
            var passedStation = info.current ? i < index : (moving && i <= index);
            text(stations[i], x, 302, step - 18, 52, passedStation ? passedColor : ink);
            if (i <= index && (info.current || moving)) {
                g.setColor(white);
                g.fillOval(x - 10, mid - 10, 20, 20);
            } else {
                g.setColor(white);
                g.fillOval(x - 29, mid - 29, 58, 58);
            }
        }
        }
    }
}

function lcdPanels(lcd, glow, number, numberGlow, id) {
    var result = [];
    var scale = vehicleScale(id);
    function point(x, y, z) {
        // JCM's car drawing origin is one block above the OBJ origin.
        return new Vector3f(x * scale, y * scale - 1, z * scale);
    }
    // Tilted advertising faces above the doors, 3 mm towards the aisle.
    var centers = [-7.2897, -2.4299, 2.4299, 7.2897];
    var box = carNumberBox;
    var ntx0 = box.x / 1024, ntx1 = (box.x + box.width) / 1024;
    var nty0 = box.y / 576, nty1 = (box.y + box.height) / 576;
    for (var s = -1; s <= 1; s += 2) {
        var u = s < 0 ? 0 : 0.5;
        for (var i = 0; i < centers.length; i++) {
            // Keep the car model's own interior panel for shader lighting;
            // only the 17-inch 16:9 LCD screen is drawn by JCM.
            var left = centers[i] + s * (0.335 - 0.188);
            var right = centers[i] + s * (0.335 + 0.188);
            // Keep an opaque copy 1 mm behind the lit screen for views through glass.
            result.push(QuadDrawCall.create().texture(lcd.identifier).renderType('INTERIOR')
                .normal(0, -1, 0)
                .quad(point(s * 1.1546, 3.2977, left), point(s * 1.1854, 3.0885, left),
                      point(s * 1.1854, 3.0885, right), point(s * 1.1546, 3.2977, right))
                .uv(u, 0, u + 0.5, 1));
            result.push(QuadDrawCall.create().texture(lcd.identifier).renderType('LIGHT_2')
                .normal(0, -1, 0)
                .quad(point(s * 1.1536, 3.2977, left), point(s * 1.1844, 3.0885, left),
                      point(s * 1.1844, 3.0885, right), point(s * 1.1536, 3.2977, right))
                .uv(u, 0, u + 0.5, 1));
            result.push(QuadDrawCall.create().texture(glow.identifier).renderType('LIGHT')
                .normal(0, -1, 0)
                .quad(point(s * 1.1533, 3.2977, left), point(s * 1.1841, 3.0885, left),
                      point(s * 1.1841, 3.0885, right), point(s * 1.1533, 3.2977, right))
                .uv(u, 0, u + 0.5, 1));
            // Match the LCD's base, lit and glow passes in front of the shared screen.
            var numberLayer = function (image, stage, depth) {
                function corner(tx, ty) {
                    return point(s * (depth + 0.0308 * ty), 3.2977 - 0.2092 * ty, left + (right - left) * tx);
                }
                result.push(QuadDrawCall.create().texture(image.identifier).renderType(stage)
                    .normal(0, -1, 0)
                    .quad(corner(ntx0, nty0), corner(ntx0, nty1), corner(ntx1, nty1), corner(ntx1, nty0))
                    .uv(0, 0, 1, 1));
            };
            numberLayer(number, 'INTERIOR', 1.1530);
            numberLayer(number, 'LIGHT_2', 1.1527);
            numberLayer(numberGlow, 'LIGHT', 1.1524);
        }
    }
    return result;
}
