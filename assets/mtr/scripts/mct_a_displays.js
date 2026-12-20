// JCM 2.2: shared exterior LED and formation LCD, with a small per-car number overlay.
function label(value, cycle) {
    var parts = String(value || '').split('||')[0].split('|');
    for (var i = 0; i < parts.length; i++) {
        var text = parts[(cycle + i) % parts.length].trim();
        if (text) return text;
    }
    return '';
}

function labelPart(value, index) {
    var parts = String(value || '').split('||')[0].split('|');
    var start = index < parts.length ? index : 0;
    for (var i = 0; i < parts.length; i++) {
        var text = parts[(start + i) % parts.length].trim();
        if (text) return text;
    }
    return '';
}

function service(vehicle, cycle) {
    var outOfService = ['', label('回　送|Out of Service', cycle), '', 0];
    if (!vehicle.isOnRoute()) return outOfService;
    var data = vehicle.getMtrVehicle().vehicleExtraData;
    // Before the first platform MTR already knows the route; after the last
    // platform it still knows the previous route. Neither leg carries passengers.
    if (data.getThisPlatformId() == 0 || data.getThisRouteId() == 0) return outOfService;
    var route = label(data.getThisRouteNumber(), cycle);
    var dest = label(data.getThisRouteDestination(), cycle);
    if (!route && !dest) return outOfService;
    return [route, dest, String(Number(vehicle.getDepartureIndex()) + 1), data.getThisRouteColor()];
}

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

// Only check distances at rest. JCM returns -1 when distances are unavailable.
function stopIndexAt(stops, rail) {
    for (var i = 0; i < stops.size(); i++) {
        var distance = stops.get(i).distance;
        if (distance >= 0 && Math.abs(distance - rail) <= 1.2) return i;
    }
    return -1;
}

function stopIndexByPlatform(stops, platformId) {
    for (var i = 0; i < stops.size(); i++) {
        var stop = stops.get(i);
        if (stop.platform && stop.platform.getId() == platformId) return i;
    }
    return -1;
}

function stopName(stop, cycle) {
    return stop && stop.name ? label(stop.name, cycle) : '';
}

// Reuse only the station-name conversion for the current display cycle.
function displayLabel(state, value, cycle) {
    if (state.labelCycle !== cycle) {
        state.labelCycle = cycle;
        state.labelCache = {};
    }
    var key = String(value || '');
    var text = state.labelCache[key];
    if (typeof text !== 'string') {
        text = label(key, cycle);
        state.labelCache[key] = text;
    }
    return text;
}

var lcdStopCount = 6;

function collectStops(stops, start) {
    var names = [];
    for (var i = start; i < stops.size() && names.length < lcdStopCount; i++) {
        var name = stops.get(i).name;
        if (!name) break;
        names.push(String(name));
    }
    return names;
}

// Keep the same route window from arrival until the next station.
function routeStartIndex(stops, data, cycle) {
    var index = stopIndexByPlatform(stops, data.getThisPlatformId());
    if (index >= 0) return index;
    var nextId = data.getNextPlatformId();
    if (nextId != 0) {
        index = stopIndexByPlatform(stops, nextId);
        if (index > 0) return index - 1;
    }
    // Platforms can be unloaded. Match adjacent names to distinguish repeated stops.
    var current = label(data.getThisStationName(), cycle);
    var next = label(data.getNextStationName(), cycle);
    var first = -1;
    for (var i = 0; i < stops.size(); i++) {
        if (!current || stopName(stops.get(i), cycle) !== current) continue;
        if (first < 0) first = i;
        if (i + 1 < stops.size() && stopName(stops.get(i + 1), cycle) === next) return i;
    }
    return first;
}

// At a shared platform JCM may still select the incoming route by distance.
// Only cache stops belonging to the route used for the service and destination.
function lcdRouteStops(vehicle, routeId) {
    var stops = vehicle.getThisRouteStops();
    var route = stops && stops.size() ? stops.get(0).route : null;
    if (route && String(route.getId()) === routeId) return stops;
    var next = vehicle.getNextRouteStops();
    var nextRoute = next && next.size() ? next.get(0).route : null;
    return nextRoute && String(nextRoute.getId()) === routeId ? next : null;
}

// A zero speed alone can also mean a red signal. When JCM lacks stop distances,
// check the rail under the train's front before waiting for the doors to open.
function atTerminalRail(vehicle, rail, incoming, data) {
    if (rail < 0) return false;
    // A platform rail can extend past a red signal. Prefer a known stopping point.
    if (incoming.distance >= 0) return Math.abs(incoming.distance - rail) <= 1.2;
    var path = vehicle.getPathData();
    var index = vehicle.getRailIndex(rail, true);
    if (index < 0 || index >= path.size()) return false;
    var platform = path.get(index).getSavedRailBaseId();
    if (platform == 0) return false;
    if (incoming.platformId && String(platform) === incoming.platformId) return true;
    return String(platform) === String(data.getThisPlatformId()) &&
        label(data.getThisStationName(), 0) === label(incoming.name, 0);
}

// The same first-stop check applies to prefetch and late data after arrival.
function connection(vehicle, data, from, nextId, terminal) {
    if (!nextId || nextId == 0 || String(nextId) === from) return null;
    var stops = lcdRouteStops(vehicle, String(nextId));
    if (!stops || stops.size() < 2 || stopName(stops.get(0), 0) !== label(terminal, 0)) return null;
    return {from: from, to: String(nextId), stops: stops, reversed: vehicle.isReversed(),
        route: String(data.getNextRouteNumber()), destination: String(data.getNextRouteDestination()),
        name: String(data.getNextRouteName()), color: data.getNextRouteColor()};
}

function lcdInfo(vehicle, values, cycle, state) {
    if (!state.mapStops) {
        state.mapStops = [];
        state.mapIndex = 0;
    }
    var data = vehicle.getMtrVehicle().vehicleExtraData;
    var haveRoute = !!values[2];
    var rawRouteId = String(data.getThisRouteId());
    var routeId = haveRoute ? rawRouteId : '';
    var routeKey = haveRoute ? routeId + ':' + vehicle.isReversed() : '';
    var onRoute = vehicle.isOnRoute();
    var atRest = onRoute && vehicle.getSpeedMs() === 0 &&
        !!(data.getThisPlatformId() != 0 || state.incoming || state.atTerminal);
    var dwelling = atRest && (vehicle.getDoorValue() > 0 || vehicle.getElapsedDwellTime() > 0 ||
        (vehicle.isDoorOpening && vehicle.isDoorOpening()));
    var rail = atRest && vehicle.getRailProgress ? vehicle.getRailProgress() : -1;
    // MTR can announce the outgoing service before the train reaches the shared stop.
    // Check arrival against the incoming route before requesting the new stop list.
    var incoming = state.incoming;
    var nextId = data.getNextRouteId ? data.getNextRouteId() : 0;
    var reversed = vehicle.isReversed();
    var blank = rawRouteId === '0' || rawRouteId === '';
    if (!atRest) state.atTerminal = null;
    if (!onRoute) {
        state.incoming = incoming = null;
        state.prefetchedRoute = state.pendingThrough = state.through = null;
    }
    // A zero ID is not a cancellation. A confirmed change of route or direction is.
    var active = state.through;
    if (active) {
        // IDs can flicker even after the first correct update at the terminal.
        // Once on the new route, nextId refers to the following connection.
        var onConnection = rawRouteId === active.to;
        var changed = (!blank && rawRouteId !== active.from) ||
            (nextId != 0 && String(nextId) !== active.to);
        if (active.reversed !== reversed ||
            (onConnection ? !state.atTerminal && haveRoute : changed)) state.through = null;
    }
    var pending = state.pendingThrough;
    if (pending && (pending.reversed !== reversed || (!blank && rawRouteId !== pending.from))) {
        state.pendingThrough = null;
    }
    var prefetched = state.prefetchedRoute;
    if (prefetched && (prefetched.reversed !== reversed ||
        (!blank && rawRouteId !== prefetched.from && rawRouteId !== prefetched.to) ||
        (rawRouteId !== prefetched.to && nextId != 0 && String(nextId) !== prefetched.to))) {
        state.prefetchedRoute = prefetched = null;
    }
    // Service metadata can already describe the terminal at the previous stop.
    // After departure, distances may restart at zero on the connecting route.
    if (incoming && vehicle.getSpeedMs() > 0) incoming.departed = true;
    var atPrevious = incoming && atRest && !incoming.departed && rail >= 0 &&
        incoming.previousDistance >= 0 && Math.abs(rail - incoming.previousDistance) <= 1.2;
    var arrived = incoming && atRest && !atPrevious && (
        atTerminalRail(vehicle, rail, incoming, data) ||
        (dwelling && ((incoming.platformId && incoming.platformId === String(data.getThisPlatformId())) ||
            label(data.getThisStationName(), 0) === label(incoming.name, 0))));
    if (arrived) {
        state.atTerminal = {name: incoming.name, routeKey: state.mapRoute, from: incoming.from, reversed: reversed};
        state.pendingThrough = state.atTerminal;
        state.through = prefetched;
        state.prefetchedRoute = null;
    } else if (incoming && !state.through) {
        if (!prefetched && rawRouteId === incoming.from) {
            state.prefetchedRoute = connection(vehicle, data, incoming.from, nextId, incoming.name);
        }
        return {stations: state.mapStops.map(function (name) { return displayLabel(state, name, cycle); }),
                mapIndex: state.mapIndex, current: !!(atPrevious || dwelling),
                route: label(incoming.route, cycle), destination: label(incoming.destination, cycle),
                color: incoming.color, english: cycle % 2 === 1, reversed: incoming.reversed,
                routeRaw: incoming.route, destRaw: incoming.destination, nameRaw: incoming.routeName};
    }
    // Retry a late connection even after departure, but not after a reversal.
    var terminalStop = state.atTerminal;
    var waiting = terminalStop && terminalStop.reversed === reversed &&
        (blank || terminalStop.routeKey === routeKey);
    var transfer = waiting ? terminalStop : state.pendingThrough;
    if (!state.through && transfer && (blank || rawRouteId === transfer.from)) {
        state.through = connection(vehicle, data, transfer.from, nextId, transfer.name);
    }
    if (state.through) state.pendingThrough = null;
    var through = state.through;
    if (through) {
        haveRoute = true;
        routeId = through.to;
        routeKey = routeId + ':' + vehicle.isReversed();
    }
    if (arrived || routeKey !== state.mapRoute) state.incoming = null;
    var needStops = atRest || routeKey !== state.mapRoute || !state.mapStops.length;
    var stops = through ? through.stops : (haveRoute && needStops ? lcdRouteStops(vehicle, routeId) : null);
    var nearIndex = atRest && stops && rail >= 0 ? stopIndexAt(stops, rail) : -1;
    var stopped = !!(state.atTerminal || dwelling || nearIndex >= 0);
    // MTR can clear the route at the terminal before the doors open.
    var terminal = stopped && !haveRoute && state.mapStops && state.mapStops.length &&
        label(state.mapStops[state.mapStops.length - 1], cycle) === label(data.getThisStationName(), cycle);
    if (terminal) state.mapIndex = state.mapStops.length - 1;
    var stations = [];
    var route = values[0], destination = values[1], color = values[3];
    var routeRaw = data.getThisRouteNumber ? data.getThisRouteNumber() : '';
    var destRaw = data.getThisRouteDestination ? data.getThisRouteDestination() : '';
    var nameRaw = data.getThisRouteName ? data.getThisRouteName() : '';
    if (through) {
        routeRaw = through.route;
        destRaw = through.destination;
        nameRaw = through.name;
        route = label(routeRaw, cycle);
        destination = label(destRaw, cycle);
        color = through.color;
    }
    if (haveRoute || stopped) {
        // Freeze the route window in motion, not the language or the arrow.
        if (stops && (stopped || !state.mapStops.length || routeKey !== state.mapRoute)) {
            var index = nearIndex >= 0 ? nearIndex : routeStartIndex(stops, data, cycle);
            if (through && (state.atTerminal || routeKey !== state.mapRoute)) index = 0;
            else if (waiting && !through) index = stops.size() - 1;
            if (index >= 0) {
                // Once the destination fits, move the marker instead of the station names.
                var start = Math.min(index, Math.max(0, stops.size() - lcdStopCount));
                var nextStops = collectStops(stops, start);
                // Keep the previous full map while the new route only has a partial/single stop.
                if (nextStops.length > 1 || state.mapStops.length <= 1) {
                    state.mapStops = nextStops;
                    state.mapIndex = index - start;
                    state.mapRoute = routeKey;
                    if (state.mapIndex >= state.mapStops.length) {
                        state.mapStops = [];
                        state.mapIndex = 0;
                    }
                    state.incoming = null;
                    if (index === stops.size() - 2 && state.mapStops.length) {
                        var last = stops.get(index + 1);
                        state.incoming = {
                            from: routeId, previousDistance: stops.get(index).distance,
                            departed: !atRest, routeName: String(nameRaw || ''),
                            distance: last.distance, name: String(last.name),
                            platformId: last.platform ? String(last.platform.getId()) : '',
                            route: String(routeRaw || route), destination: String(destRaw || destination),
                            color: color, reversed: reversed
                        };
                        if (!through) state.prefetchedRoute = connection(vehicle, data, routeId, nextId, last.name);
                    }
                }
            }
        }
        stations = state.mapStops.map(function (name) { return displayLabel(state, name, cycle); });
        if (!stations.length) {
            // Do not cache this temporary pair: retry the full list even after departure.
            var current = label(data.getThisStationName(), cycle);
            var next = haveRoute ? label(data.getNextStationName(), cycle) : '';
            if (current) stations.push(current);
            if (next && next !== current) stations.push(next);
        }
    }
    // At the terminal MTR has already cleared the outgoing route.
    if (stopped && !haveRoute && stations.length) {
        route = label(data.getPreviousRouteNumber(), cycle);
        destination = label(data.getPreviousRouteDestination(), cycle) || stations[state.mapIndex];
        color = data.getPreviousRouteColor();
        routeRaw = data.getPreviousRouteNumber ? data.getPreviousRouteNumber() : '';
        destRaw = data.getPreviousRouteDestination ? data.getPreviousRouteDestination() : '';
        nameRaw = data.getPreviousRouteName ? data.getPreviousRouteName() : '';
    }
    return {stations: stations, mapIndex: state.mapIndex, current: stopped, route: route,
            reversed: vehicle.isReversed(),
            destination: destination, color: color, english: cycle % 2 === 1,
            routeRaw: String(routeRaw || ''), destRaw: String(destRaw || ''),
            nameRaw: String(nameRaw || '')};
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
        var red = new java.awt.Color(0xc92632);
        var grey = new java.awt.Color(0x9f9f9f);
        if (moving || (info.current && index > 0)) {
            var greyTip = moving ? arrowTip : Math.round((centers[index - 1] + centers[index]) / 2);
            segment(bandLeft, greyTip, grey);
        }
        if (info.current) {
            segment(index > 0 ? greyTip + gap : bandLeft, arrowTip, red);
            if (arrowTip < tipRight) segment(arrowTip + gap, tipRight, line);
        } else if (moving) {
            var chevronStart = arrowTip + 7, chevronEnd = chevronStart + 27;
            segment(chevronStart, chevronEnd, red);
            segment(chevronEnd + 7, tipRight, line);
        } else {
            segment(bandLeft, tipRight, line);
        }
        g.setTransform(transform);
        for (var i = 0; i < stations.length; i++) {
            var x = pointsLeft ? 1024 - centers[i] : centers[i];
            text(stations[i], x, 302, step - 18, 52, ink);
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
    var wide = id.indexOf('_w_') >= 0;
    var scale = id === 'mct_a_n_tc' ? 1.002476 : 1;
    var texture = 'mtr:mct_a/' + (wide ? 'w' : 'n') + '/alpha.png';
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

function panels(texture, lcd, glow, number, numberGlow, id) {
    var result = [];
    var wide = id.indexOf('_w_') >= 0;
    // Narrow Tc was exported at a slightly different scale.
    var scale = id === 'mct_a_n_tc' ? 1.002476 : 1;
    function point(x, y, z) {
        // JCM's car drawing origin is one block above the OBJ origin.
        return new Vector3f(x * scale, y * scale - 1, z * scale);
    }
    // Match the LCD's base, lit and glow passes in front of the shared screen.
    function numberLayer(image, stage, depth) {
        function corner(tx, ty) {
            return point(s * (depth + 0.0308 * ty), 3.2977 - 0.2092 * ty, left + (right - left) * tx);
        }
        result.push(QuadDrawCall.create().texture(image.identifier).renderType(stage)
            .normal(0, -1, 0)
            .quad(corner(ntx0, nty0), corner(ntx0, nty1), corner(ntx1, nty1), corner(ntx1, nty0))
            .uv(0, 0, 1, 1));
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
            numberLayer(number, 'INTERIOR', 1.1530);
            numberLayer(number, 'LIGHT_2', 1.1527);
            numberLayer(numberGlow, 'LIGHT', 1.1524);
        }
    }
    return result;
}

function create(ctx, state, vehicle) {
    ctx.setDataFetchMode('MANDATORY');
    state.lcd = new GraphicsTexture(2048, 576);
    state.glow = new GraphicsTexture(2048, 576);
    state.carNumbers = {};
    state.carNumberGlows = {};
    state.labelCycle = -1;
    state.labelCache = {};
    state.stoppedAt = -1;
    state.texture = new GraphicsTexture(512, 384);
    state.panels = {};
    state.glass = {};
    state.mapRoute = '';
    state.mapStops = [];
    state.mapIndex = 0;
    state.incoming = null;
    state.atTerminal = null;
    state.pendingThrough = null;
    state.through = null;
    state.prefetchedRoute = null;
}

function render(ctx, state, vehicle) {
    var cycle = Math.floor(Date.now() / 5000);
    var values = service(vehicle, cycle);
    var key = values.join('\n');
    if (key !== state.key) {
        paint(state.texture, values[0], values[1], values[2], values[3]);
        state.key = key;
    }
    var info = lcdInfo(vehicle, values, cycle, state);
    var now = Date.now();
    if (info.current) {
        if (state.stoppedAt < 0) state.stoppedAt = now;
        // While stopped: route map 30 s, then the through-service notice 10 s.
        info.showInfo = ((now - state.stoppedAt) % 40000) >= 30000;
    } else {
        state.stoppedAt = -1;
        info.showInfo = false;
    }
    var lcdKey = JSON.stringify(info);
    var lcdChanged = lcdKey !== state.lcdKey;
    if (lcdChanged) {
        paintLcd(state.lcd, info);
        paintGlow(state.glow, state.lcd);
    }
    var travel = glassTravel(vehicle);
    var cars = ctx.getMyCars();
    for (var i = 0; i < cars.length; i++) {
        var car = cars[i];
        var id = String(vehicle.getVehicleId(car));
        var created = !state.carNumbers[car];
        if (created) {
            state.carNumbers[car] = new GraphicsTexture(carNumberBox.width, carNumberBox.height);
            paintCarNumber(state.carNumbers[car], car + 1);
            state.carNumberGlows[car] = new GraphicsTexture(carNumberBox.width, carNumberBox.height);
            paintGlow(state.carNumberGlows[car], state.carNumbers[car]);
            state.panels[car] = panels(state.texture, state.lcd, state.glow,
                state.carNumbers[car], state.carNumberGlows[car], id);
        }
        var manager = ctx.getCarRenderManager(car);
        var list = state.panels[car];
        for (var j = 0; j < list.length; j++) manager.draw(list[j]);
        var left = vehicle.doorLeftOpen[car] ? travel : 0;
        var right = vehicle.doorRightOpen[car] ? travel : 0;
        var glass = state.glass[car];
        if (!glass || glass.left !== left || glass.right !== right) {
            glass = { left: left, right: right, panes: windowGlass(id, left, right) };
            state.glass[car] = glass;
        }
        for (var k = 0; k < glass.panes.length; k++) manager.draw(glass.panes[k]);
    }
    state.lcdKey = lcdKey;
}

function dispose(ctx, state, vehicle) {
    for (var car in state.carNumbers) {
        if (state.carNumbers[car]) state.carNumbers[car].close();
        if (state.carNumberGlows[car]) state.carNumberGlows[car].close();
    }
    if (state.lcd) state.lcd.close();
    if (state.glow) state.glow.close();
    if (state.texture) state.texture.close();
}
