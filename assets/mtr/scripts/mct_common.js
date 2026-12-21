// Shared display lifecycle and generic helpers for MCT-A / Shinkyu 3050.
// Route observation and transitions belong to mct_route.js; this file only
// manages resources, per-car panels and the common render sequence.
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

// Vehicle geometry helpers shared by LCD, LED and glass panels.
function vehicleWide(id) {
    return CONFIG.wideMode === 'fixed-wide' || String(id || '').indexOf('_w_') >= 0;
}

function vehicleScale(id) {
    return CONFIG.wideMode === 'by-id' && String(id || '') === 'mct_a_n_tc' ? 1.002476 : 1;
}

// Reuse station-name conversion only within the current 5-second display cycle.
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

function commonCreate(ctx, state, vehicle) {
    ctx.setDataFetchMode('ALL');
    state.lcd = new GraphicsTexture(2048, 576);
    state.glow = new GraphicsTexture(2048, 576);
    state.carNumbers = {};
    state.carNumberGlows = {};
    state.labelCycle = -1;
    state.labelCache = {};
    state.stoppedAt = -1;
    state.lcdWasStopped = false;
    state.texture = new GraphicsTexture(512, 384);
    state.panels = {};
    state.key = '';
    state.lcdKey = '';
    if (CONFIG.doorIndicator) state.indicators = {};
    state.glass = {};
    state.route = typeof routeCreate === 'function' ? routeCreate() : null;
    if (CONFIG.convertibleSeat && typeof seatCreate === 'function') {
        seatCreate(ctx, state, vehicle);
    }
}

function drawVehiclePanels(ctx, state, vehicle) {
    var cars = ctx.getMyCars();
    for (var i = 0; i < cars.length; i++) {
        var car = cars[i];
        var id = String(vehicle.getVehicleId(car));
        if (!state.carNumbers[car]) {
            state.carNumbers[car] = new GraphicsTexture(carNumberBox.width, carNumberBox.height);
            paintCarNumber(state.carNumbers[car], car + 1);
            state.carNumberGlows[car] = new GraphicsTexture(carNumberBox.width, carNumberBox.height);
            paintGlow(state.carNumberGlows[car], state.carNumbers[car]);
            state.panels[car] = ledPanels(state.texture, id)
                .concat(lcdPanels(state.lcd, state.glow,
                    state.carNumbers[car], state.carNumberGlows[car], id));
            if (CONFIG.doorIndicator && !state.indicators[car]) {
                state.indicators[car] = {
                    left: [doorIndicator(1, false), doorIndicator(1, true)],
                    right: [doorIndicator(-1, false), doorIndicator(-1, true)]
                };
            }
        }
        var manager = ctx.getCarRenderManager(car);
        if (!manager) continue;
        var list = state.panels[car];
        for (var j = 0; j < list.length; j++) manager.draw(list[j]);
    }
}

function drawGlassAndIndicators(ctx, state, vehicle) {
    var travel = glassTravel(vehicle);
    var cars = ctx.getMyCars();
    for (var i = 0; i < cars.length; i++) {
        var car = cars[i];
        var manager = ctx.getCarRenderManager(car);
        if (!manager) continue;
        var id = String(vehicle.getVehicleId(car));
        var left = vehicle.doorLeftOpen[car] ? travel : 0;
        var right = vehicle.doorRightOpen[car] ? travel : 0;
        if (CONFIG.doorIndicator) {
            if (!state.indicators[car]) {
                state.indicators[car] = {
                    left: [doorIndicator(1, false), doorIndicator(1, true)],
                    right: [doorIndicator(-1, false), doorIndicator(-1, true)]
                };
            }
            var indicators = state.indicators[car];
            var leftLamp = indicators.left[left > 0 ? 1 : 0];
            var rightLamp = indicators.right[right > 0 ? 1 : 0];
            for (var f = 0; f < leftLamp.length; f++) {
                manager.draw(leftLamp[f]);
                manager.draw(rightLamp[f]);
            }
        }
        var glass = state.glass[car];
        if (!glass || glass.left !== left || glass.right !== right) {
            glass = { left: left, right: right, panes: windowGlass(id, left, right) };
            state.glass[car] = glass;
        }
        for (var k = 0; k < glass.panes.length; k++) manager.draw(glass.panes[k]);
    }
}

function commonRender(ctx, state, vehicle) {
    var now = Date.now();
    var cycle = Math.floor(now / 5000);
    var view = routeUpdate(state.route, vehicle);

    updateLcdTextures(state, view, cycle, now);
    updateLedTexture(state, view, cycle);

    if (CONFIG.convertibleSeat && typeof updateSeatTarget === 'function') {
        updateSeatTarget(state.seat, view);
        if (typeof drawSeats === 'function') drawSeats(ctx, state, vehicle);
    }

    drawVehiclePanels(ctx, state, vehicle);
    drawGlassAndIndicators(ctx, state, vehicle);
}

function commonDispose(ctx, state, vehicle) {
    for (var car in state.carNumbers) {
        if (Object.prototype.hasOwnProperty.call(state.carNumbers, car) && state.carNumbers[car]) {
            state.carNumbers[car].close();
        }
        if (Object.prototype.hasOwnProperty.call(state.carNumberGlows, car) && state.carNumberGlows[car]) {
            state.carNumberGlows[car].close();
        }
    }
    if (state.lcd) state.lcd.close();
    if (state.glow) state.glow.close();
    if (state.texture) state.texture.close();
    if (CONFIG.convertibleSeat && state.seat && typeof seatDispose === 'function') {
        seatDispose(ctx, state, vehicle);
    }
}
