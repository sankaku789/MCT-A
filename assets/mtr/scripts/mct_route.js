// Route observation, next-route cache and state transitions for MCT-A displays.
// JCM 2.2 stop coordinates and order are treated as observations.  Distances are
// only compared against the active route's own railProgress at a near-zero speed;
// cached next-route distances are never compared with the previous route.
// 80 m approach / 1.2 m stop tolerance and all debounce windows are initial
// values inherited from the previous implementation; tune them from real JCM
// logs without making behavior frame-rate dependent.
var ROUTE_CONFIG = {
    approachDistanceM: 80,
    stopToleranceM: 1.2,
    stopSpeedMs: 0.05,
    departureSpeedMs: 0.5,
    departureMoveM: 2.0,
    departureHoldMs: 150,
    outOfServiceHoldMs: 600,
    changeHoldMs: 250,
    contradictionHoldMs: 300,
    approachAbortHoldMs: 1000,
    runningStopsRefreshMs: 500,
    hiddenRouteRefreshMs: 1000,
    depotEndHoldMs: 1000,
    weakHiddenRouteRefreshMs: 3000,
    limitedStopsWaitMs: 1500
};

function routeText(value) {
    return value == null ? '' : String(value);
}

function routeNormId(value) {
    if (value == null) return '';
    var text = String(value).trim();
    if (!text || text === '0' || text === 'null' || text === 'undefined') return '';
    return text;
}

function routeNormPlatform(value) {
    return routeNormId(value);
}

// MTR's "Hide Route" flag marks a route that must run as 回送.  Where a
// full client route record is available its getHidden() flag is used
// below, but MTR4 does not send that dataset in its periodic sync, so the
// scan usually finds nothing; routeRouteVisibility() is the primary
// verdict.  Route IDs are Java longs and Rhino hands them to scripts as
// doubles, so an id can never be rebuilt from its string form
// (mtr.routeIdMap rejects the rounded value).  IDs are therefore compared
// as normalized strings on both sides, and the set is scanned at most
// once per hiddenRouteRefreshMs so every car shares one lookup.
var routeHiddenState = { ids: null, at: -1 };

function routeReadHiddenRouteIds() {
    if (typeof MTRClientData === 'undefined' || !MTRClientData) return null;
    var routes;
    try {
        var data = MTRClientData.getInstance();
        routes = data ? data.routes : null;
    } catch (e) {
        return null;
    }
    if (!routes) return null;
    var ids = {};
    try {
        var iterator = routes.iterator();
        while (iterator.hasNext()) {
            var route = iterator.next();
            if (!route) continue;
            var hidden = routeSafeCall(route, 'getHidden');
            if (!hidden.ok || hidden.value !== true) continue;
            var id = routeSafeCall(route, 'getId');
            if (!id.ok) continue;
            var key = routeNormId(id.value);
            if (key) ids[key] = true;
        }
    } catch (e) {
        return null;
    }
    return ids;
}

// A failed read keeps the previous flags: a transient API error must not turn
// a hidden route back into a normal service.
function routeIsHidden(routeId, now) {
    var key = routeNormId(routeId);
    if (!key) return false;
    if (typeof now !== 'number') now = Date.now();
    var state = routeHiddenState;
    if (!state.ids || now < state.at || now - state.at >= ROUTE_CONFIG.hiddenRouteRefreshMs) {
        var ids = routeReadHiddenRouteIds();
        if (ids) {
            state.ids = ids;
            state.at = now;
        } else if (!state.ids) {
            return false;
        }
    }
    return !!state.ids[key];
}

// MTR4 never sends the full routes dataset in the periodic nearby-data
// sync (only simplifiedRoutes), and hidden routes are excluded from both,
// so the scan above usually finds nothing on a fresh client; route
// records can still arrive through data-update packets.  The reliable
// client-side signal is JCM's own stop data: JCM requests SimplifiedRoute
// only through SimplifiedRoute.addToList(), which skips route.getHidden(),
// so every stop of a hidden route keeps route == null while a visible
// route's stops carry their route object.  Classify the RAW stops (before
// cloning fills route ids) as:
//   visible    - some stop carries this route id
//   hidden     - stops are fetched (platforms present, JCM does not
//                report the fetch incomplete) yet no stop carries any
//                route at all
//   hiddenWeak - no stop carries any route, but fetch completeness is
//                doubtful (depot/inbound routes legitimately have stops
//                without platforms, so this must not stay unknown forever)
//   unknown    - anything else (list not loaded, stops of another route)
// A hidden verdict additionally needs a sustain window, so a transient
// sync gap cannot turn a visible service into 回送: the strong tier
// needs hiddenRouteRefreshMs and two observations, the weak tier needs
// weakHiddenRouteRefreshMs and three observations, and the weak tier
// also accepts a loaded-but-empty stop list when the route id is absent
// from the client's known simplified-route set.  Candidates are kept per
// vehicle/route and cleared as soon as the route is seen.
//
// JCM 2.2.5 also changed getThisRouteStops()/getNextRouteStops() to use a
// stop-index map into allStops.  getNextRouteStops() dereferences
// stop.route on stops after the current one, so it throws NPE whenever a
// hidden route (whose stop.route is null) occurs later in the depot cycle.
// Visibility is therefore decided from getStops() (allStops) directly as
// well: a non-empty route id present in allStops is visible, and a stop
// with station/platform data but no route proves that hidden-route stops
// are in the vehicle's depot path (any other route id from ExtraData is
// then hidden rather than merely not synced yet).
var routeKnownState = { ids: null, count: 0, at: -1 };

function routeReadKnownRouteIds() {
    if (typeof MTRClientData === 'undefined' || !MTRClientData) return null;
    var known;
    try {
        var data = MTRClientData.getInstance();
        known = data ? data.simplifiedRoutes : null;
    } catch (e) {
        return null;
    }
    if (!known || typeof known.iterator !== 'function') return null;
    var ids = {};
    var count = 0;
    try {
        var iterator = known.iterator();
        while (iterator.hasNext()) {
            var route = iterator.next();
            if (!route) continue;
            var id = routeSafeCall(route, 'getId');
            if (!id.ok) continue;
            var key = routeNormId(id.value);
            if (key && !ids[key]) { ids[key] = true; count++; }
        }
    } catch (e) {
        return null;
    }
    return { ids: ids, count: count };
}

function routeKnownRoutePresent(key, now) {
    var state = routeKnownState;
    if (!state.ids || now < state.at || now - state.at >= ROUTE_CONFIG.hiddenRouteRefreshMs) {
        var read = routeReadKnownRouteIds();
        if (read) {
            state.ids = read.ids;
            state.count = read.count;
            state.at = now;
        } else if (!state.ids) {
            return null;
        }
    }
    if (!state.ids || !state.count) return null;
    return !!state.ids[key];
}

function routeAllStopsContainHiddenStop(allStops) {
    if (!allStops || !allStops.length) return false;
    for (var i = 0; i < allStops.length; i++) {
        var stop = allStops[i];
        if (!stop) continue;
        if (!stop.routeId && (stop.platformId || stop.name)) return true;
    }
    return false;
}

// JCM 2.2.5 getNextRouteStops() scans allStops starting at its next-stop
// index and dereferences stop.route on every stop it visits.  Only hidden
// stops at or after that index can make it throw; hidden stops already
// passed (for example the depot-exit route behind the current service)
// do not.  Mirror the stop-index search (0.5 m overrun tolerance) so the
// API is blocked only while a hidden stop is actually ahead.
function routeAllStopsContainHiddenStopAhead(allStops, railProgress) {
    if (!allStops || !allStops.length) return false;
    var start = 0;
    var firstDistance = allStops[0] ? allStops[0].distance : null;
    if (typeof railProgress === 'number' && typeof firstDistance === 'number' && firstDistance >= 0) {
        while (start < allStops.length) {
            var stop = allStops[start];
            var distance = stop ? stop.distance : null;
            if (typeof distance !== 'number' || !(railProgress > distance + 0.5)) break;
            start++;
        }
    } else {
        // Without distances the JCM stop index cannot be reproduced; keep
        // the conservative whole-list check.
        start = 0;
    }
    for (var i = start; i < allStops.length; i++) {
        var item = allStops[i];
        if (!item) continue;
        // Stop.route is null for both hidden routes and unresolved stops;
        // only route-less stops are dereferenced in getNextRouteStops().
        if (!item.routeId) return true;
    }
    return false;
}

function routeVisibilityFromAllStops(routeId, allStops, obs) {
    var key = routeNormId(routeId);
    if (!key || !allStops || !allStops.length) return 'unknown';
    var sawHiddenStop = false;
    for (var i = 0; i < allStops.length; i++) {
        var stop = allStops[i];
        if (!stop) continue;
        if (stop.routeId) {
            if (stop.routeId === key) return 'visible';
            continue;
        }
        // JCM only knows a Stop's station/platform after the MTRData packet
        // resolves them.  Before that every stop looks route-less, so do not
        // treat unresolvable placeholders as evidence of a hidden route.
        if (stop.platformId || stop.name) sawHiddenStop = true;
    }
    return sawHiddenStop ? 'hidden' : 'unknown';
}

function routeClassifyRouteVisibility(routeId, rawStops, obs) {
    var key = routeNormId(routeId);
    if (!key || !rawStops) return 'unknown';
    if (!rawStops.length) return 'unknown';
    var sawMatching = false;
    var sawAnyRoute = false;
    var sawPlatformMissing = false;
    for (var i = 0; i < rawStops.length; i++) {
        var stop = rawStops[i];
        if (!stop) { sawPlatformMissing = true; continue; }
        if (stop.routeId) {
            sawAnyRoute = true;
            if (stop.routeId === key) sawMatching = true;
        }
        if (!stop.platformId) sawPlatformMissing = true;
    }
    if (sawMatching) return 'visible';
    if (sawAnyRoute) return 'unknown';
    if (sawPlatformMissing || (obs && obs.stopsFullyFetched === false)) return 'hiddenWeak';
    return 'hidden';
}

function routeRouteVisibility(s, obs, routeId, rawStops, kind, now) {
    var key = routeNormId(routeId);
    if (!key) return 'unknown';
    if (typeof now !== 'number') now = obs && typeof obs.now === 'number' ? obs.now : Date.now();
    if (routeIsHidden(key, now)) return 'hidden';
    var verdict = routeClassifyRouteVisibility(key, rawStops, obs);
    if (verdict !== 'visible' && obs) {
        var allStops = obs.allStopsLoaded ? obs.allStops : (obs.vehicle ? routeEnsureAllStops(obs) : null);
        var allVerdict = routeVisibilityFromAllStops(key, allStops, obs);
        if (allVerdict === 'visible') verdict = 'visible';
        else if (allVerdict === 'hidden') verdict = 'hidden';
    }
    if (!s || !s.observation) return (verdict === 'hidden' || verdict === 'hiddenWeak') ? 'candidate' : verdict;
    if (!s.observation.hiddenCandidates) s.observation.hiddenCandidates = {};
    // Hidden-ness is a property of the route, not of the observation
    // direction: sustaining must continue across the next->this handover.
    var candidateKey = key;
    if (verdict === 'visible') {
        delete s.observation.hiddenCandidates[candidateKey];
        return 'visible';
    }
    var tier = null;
    if (verdict === 'hidden') tier = 'strong';
    else if (verdict === 'hiddenWeak') tier = 'weak';
    else if (Array.isArray(rawStops) && rawStops.length === 0 && routeKnownRoutePresent(key, now) === false) tier = 'weak';
    if (!tier) return 'unknown';
    var candidate = s.observation.hiddenCandidates[candidateKey];
    if (!candidate) {
        candidate = {};
        s.observation.hiddenCandidates[candidateKey] = candidate;
        routeLogOnce(s, 'visibility-candidate:' + key, 'route-visibility-candidate', {
            routeId: key,
            tier: tier,
            stopsFullyFetched: obs ? obs.stopsFullyFetched : null,
            rawStopsCount: rawStops ? rawStops.length : -1,
            knownRoutePresent: routeKnownRoutePresent(key, now)
        });
    }
    var firstField = tier + 'First';
    var countField = tier + 'Count';
    if (typeof candidate[firstField] !== 'number') {
        candidate[firstField] = now;
        candidate[countField] = 0;
    }
    candidate[countField]++;
    var sustainMs = tier === 'strong' ? ROUTE_CONFIG.hiddenRouteRefreshMs : ROUTE_CONFIG.weakHiddenRouteRefreshMs;
    var needed = tier === 'strong' ? 2 : 3;
    if (now - candidate[firstField] >= sustainMs && candidate[countField] >= needed) return 'hidden';
    return 'candidate';
}

function routeIsHiddenVerdict(s, obs, routeId, rawStops, kind, now) {
    return routeRouteVisibility(s, obs, routeId, rawStops, kind, now) === 'hidden';
}

// Route numbers are stripped from SimplifiedRoute and normally arrive only
// through VehicleExtraData, whose client copy can stay empty after a chunk
// load until the next stop-index sync.  The client route set read above
// carries the same routes the server synced to this client, so where those
// objects expose a route number it can fill the gap immediately. Route
// IDs are matched as normalized strings for the same reason as hidden IDs,
// and the set is scanned on the same bounded cadence.  A route object
// without a number getter simply contributes nothing.
var routeClientNumberState = { numbers: null, at: -1 };

function routeReadClientRouteNumbers() {
    if (typeof MTRClientData === 'undefined' || !MTRClientData) return null;
    var routes;
    try {
        var data = MTRClientData.getInstance();
        routes = data ? data.routes : null;
    } catch (e) {
        return null;
    }
    if (!routes) return null;
    var numbers = {};
    try {
        var iterator = typeof routes.iterator === 'function' ? routes.iterator() : null;
        var list = iterator ? null : routes;
        var index = 0;
        while (iterator ? iterator.hasNext() : index < list.length) {
            var route = iterator ? iterator.next() : list[index++];
            if (!route) continue;
            var id = routeSafeCall(route, 'getId');
            if (!id.ok) continue;
            var key = routeNormId(id.value);
            if (!key) continue;
            var number = routeSafeCall(route, 'getRouteNumber');
            if (!number.ok) number = routeSafeCall(route, 'getNumber');
            if (!number.ok || number.value == null) continue;
            numbers[key] = routeText(number.value);
        }
    } catch (e) {
        return null;
    }
    return numbers;
}

function routeClientRouteNumber(routeId, now) {
    var key = routeNormId(routeId);
    if (!key) return null;
    if (typeof now !== 'number') now = Date.now();
    var state = routeClientNumberState;
    if (!state.numbers || now < state.at || now - state.at >= ROUTE_CONFIG.hiddenRouteRefreshMs) {
        var numbers = routeReadClientRouteNumbers();
        if (numbers) {
            state.numbers = numbers;
            state.at = now;
        } else if (!state.numbers) {
            return null;
        }
    }
    return Object.prototype.hasOwnProperty.call(state.numbers, key) ? state.numbers[key] : null;
}

function routeFiniteNumber(value) {
    if (value === null || typeof value === 'undefined' || value === '' || typeof value === 'boolean') return null;
    if (typeof value === 'number') return isFinite(value) ? value : null;
    try {
        var number = Number(value);
        return isFinite(number) ? number : null;
    } catch (e) {
        return null;
    }
}

function routeBoolean(value) {
    if (typeof value === 'boolean') return value;
    if (value === null || typeof value === 'undefined') return null;
    try {
        if (typeof value.booleanValue === 'function') return !!value.booleanValue();
    } catch (e) {}
    if (value === 'true') return true;
    if (value === 'false') return false;
    return null;
}

function routeSameStation(a, b) {
    if (a == null || b == null) return false;
    var as = String(a), bs = String(b);
    if (!as || !bs) return false;
    if (as === bs) return true;
    function parts(value) {
        var base = String(value).split('||')[0];
        var raw = base.split('|');
        var out = [];
        for (var i = 0; i < raw.length; i++) {
            var text = String(raw[i]).replace(/^\s+|\s+$/g, '');
            if (text) out.push(text);
        }
        return out;
    }
    var ap = parts(as), bp = parts(bs);
    for (var i = 0; i < ap.length; i++) {
        for (var j = 0; j < bp.length; j++) {
            if (ap[i] === bp[j]) return true;
        }
    }
    return false;
}

function routeErrorType(error) {
    if (!error) return 'Error';
    try {
        if (error.javaClass) return String(error.javaClass);
        if (error.name) return String(error.name);
    } catch (ignored) {}
    return String(error).split(':')[0] || 'Error';
}

function routeSafeCall(obj, name, args) {
    if (!obj || typeof obj[name] !== 'function') {
        return { ok: false, missing: true, value: null, error: null };
    }
    try {
        return { ok: true, missing: false, value: obj[name].apply(obj, args || []), error: null };
    } catch (e) {
        return { ok: false, missing: false, value: null, error: routeErrorType(e) + ':' + routeText(e && e.message ? e.message : e) };
    }
}

function routeProp(obj, name) {
    if (!obj) return { ok: false, value: null };
    try {
        var value = obj[name];
        if (typeof value === 'function') {
            try { value = value.call(obj); } catch (ignored) { return { ok: false, value: null }; }
        }
        return { ok: value !== undefined && value !== null, value: value };
    } catch (e) {
        return { ok: false, value: null };
    }
}

function routeDebugEnabled() {
    return typeof CONFIG !== 'undefined' && CONFIG && CONFIG.debugRoute;
}

function routeFormatValue(value) {
    if (value === null) return 'null';
    if (typeof value === 'undefined') return 'undefined';
    if (typeof value === 'object') {
        try { return JSON.stringify(value); } catch (e) { return String(value); }
    }
    return String(value);
}

function routeLog(s, event, fields) {
    if (!routeDebugEnabled()) return;
    var text = '[mct_route] ' + event;
    if (fields) {
        for (var key in fields) {
            if (Object.prototype.hasOwnProperty.call(fields, key)) {
                text += ' ' + key + '=' + routeFormatValue(fields[key]);
            }
        }
    }
    if (typeof console !== 'undefined' && console && typeof console.log === 'function') {
        console.log(text);
    } else if (typeof print === 'function') {
        print(text);
    }
}

function routeLogState(s, event, extra) {
    if (!routeDebugEnabled()) return;
    var t = s.transition;
    var p = s.pending;
    var obs = s.observation;
    var reliable = obs.lastReliable || {};
    var fields = {
        transitionId: t ? t.id : 0,
        phase: s.phase,
        activeRouteId: s.active ? s.active.routeId : '',
        rawThisRouteId: reliable.routeId || '',
        rawNextRouteId: reliable.nextRouteId || '',
        pendingRouteId: p && p.snapshot ? p.snapshot.routeId : '',
        cacheStatus: p ? p.status : '',
        cacheSource: p ? p.source || '' : '',
        stationCount: p && p.snapshot && p.snapshot.stops ? p.snapshot.stops.length : 0,
        terminalPlatformId: t && t.terminal ? t.terminal.platformId : '',
        terminalStation: t && t.terminal ? t.terminal.stationName : '',
        terminalStopIndex: t && t.terminal ? t.terminal.stopIndex : null,
        terminalDistance: t && t.terminal ? t.terminal.distance : null,
        railProgress: typeof reliable.railProgress === 'number' ? reliable.railProgress : null,
        speed: typeof reliable.speed === 'number' ? reliable.speed : null,
        dwell: typeof reliable.dwell === 'number' ? reliable.dwell : null,
        doorValue: typeof reliable.doorValue === 'number' ? reliable.doorValue : null,
        doorOpening: typeof reliable.doorOpening === 'boolean' ? reliable.doorOpening : null,
        turnback: t ? t.turnback : null,
        baseReversed: t ? t.baseReversed : null,
        baseReversedReliable: t ? t.baseReversedReliable : null,
        targetReversed: t ? t.targetReversed : null,
        actualReversed: typeof reliable.reversed === 'boolean' ? reliable.reversed : obs.knownReversed
    };
    if (extra) {
        for (var key in extra) {
            if (Object.prototype.hasOwnProperty.call(extra, key)) fields[key] = extra[key];
        }
    }
    routeLog(s, event, fields);
}

function routeFormatStopListForLog(stops) {
    if (!stops || !stops.length) return '';
    var parts = [];
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop) continue;
        var flag = stop.turnbackKnown ? (stop.turnbackPlatform ? '!T' : '!F') : '!?';
        parts.push(routeText(stop.name) + '@' + routeText(stop.platformId) + flag);
    }
    return parts.join(',');
}

function routeLogOnce(s, key, event, extra) {
    if (!routeDebugEnabled()) return;
    if (!s.observation.logKeys) s.observation.logKeys = {};
    if (s.observation.logKeys[key]) return;
    s.observation.logKeys[key] = true;
    routeLogState(s, event, extra);
}

function routeLogApiErrors(s, obs) {
    if (!routeDebugEnabled()) return;
    var parts = [];
    for (var i = 0; i < obs.errors.length; i++) {
        parts.push(obs.errors[i].api + ':' + routeErrorType({ name: obs.errors[i].type }));
    }
    var key = parts.join('|');
    if (key !== s.observation.lastErrorKey) {
        s.observation.lastErrorKey = key;
        if (key) routeLogState(s, 'api-errors', { errors: key });
    }
}

function routeCreate() {
    return {
        phase: 'OUT_OF_SERVICE',
        sequence: 0,
        active: null,
        pending: null,
        transition: null,
        // Set when MTR hands over a hidden route.  JCM keeps reporting the
        // previous this-route for a while, so the old route must not be
        // adopted as a new service while the handover is still in progress.
        hiddenHandoff: null,
        progress: {
            stopIndex: 0,
            mapStartIndex: 0,
            stopped: false
        },
        observation: {
            lastReliable: null,
            lastUpdateAt: 0,
            knownReversed: null,
            prevStopped: false,
            prevDeparted: false,
            outSince: null,
            depotSince: null,
            depotTransitionId: 0,
            departureSince: null,
            approachAbortSince: null,
            changeCandidate: null,
            changeCandidateSince: null,
            contradictionId: null,
            contradictionSince: null,
            uncommittedRouteId: null,
            hiddenCandidates: {},
            uncommittedSince: null,
            lastPosition: null,
            sawPriorStop: false,
            sawMotion: false,
            lastErrorKey: '',
            logKeys: {},
            loggedReadyId: 0,
            loggedPartialId: 0,
            thisStopsAt: null,
            thisStopsRouteId: '',
            nextStopsApiFailed: false,
            limitedStopsSince: null
        }
    };
}

function routeReadStop(rawStop, depth) {
    if (!rawStop) return null;
    var nameProp = routeProp(rawStop, 'name');
    var name = nameProp.ok ? routeText(nameProp.value) : '';

    var platform = routeProp(rawStop, 'platform');
    var platformId = '';
    if (platform.ok && platform.value) {
        var platformCall = routeSafeCall(platform.value, 'getId');
        if (platformCall.ok) platformId = routeNormPlatform(platformCall.value);
    }

    var route = routeProp(rawStop, 'route');
    var routeId = '';
    var routeName = null;
    var routeColor = null;
    var routeNumber = null;
    if (route.ok && route.value) {
        var idCall = routeSafeCall(route.value, 'getId');
        if (idCall.ok) routeId = routeNormId(idCall.value);
        var nameCall = routeSafeCall(route.value, 'getName');
        if (nameCall.ok && nameCall.value != null) routeName = routeText(nameCall.value);
        var colorCall = routeSafeCall(route.value, 'getColor');
        if (colorCall.ok) routeColor = routeFiniteNumber(colorCall.value);
        // Route numbers are normally supplied by this/next getters.  Read an
        // optional stop.route number only when that API actually exists.
        var numberCall = routeSafeCall(route.value, 'getNumber');
        if (!numberCall.ok) numberCall = routeSafeCall(route.value, 'getRouteNumber');
        if (numberCall.ok && numberCall.value != null) routeNumber = routeText(numberCall.value);
    }

    var distanceProp = routeProp(rawStop, 'distance');
    var distance = null;
    if (distanceProp.ok) {
        var d = routeFiniteNumber(distanceProp.value);
        if (d !== null && d >= 0) distance = d;
    }

    var destinationProp = routeProp(rawStop, 'destinationName');
    var destinationName = destinationProp.ok ? routeText(destinationProp.value) : '';
    var customDestinationProp = routeProp(rawStop, 'customDestination');
    var customDestination = customDestinationProp.ok ? routeText(customDestinationProp.value) : '';

    var turnbackProp = routeProp(rawStop, 'turnbackPlatform');
    var turnbackKnown = false;
    var turnback = false;
    if (turnbackProp.ok) {
        var turnbackValue = routeBoolean(turnbackProp.value);
        if (turnbackValue !== null) {
            turnbackKnown = true;
            turnback = turnbackValue;
        }
    }

    var roundUpStop = null;
    if (!depth || depth < 1) {
        var roundProp = routeProp(rawStop, 'roundUpRoute');
        if (roundProp.ok && roundProp.value && roundProp.value !== rawStop) {
            roundUpStop = routeReadStop(roundProp.value, (depth || 0) + 1);
        }
    }

    return {
        name: name,
        platformId: platformId,
        routeId: routeId,
        distance: distance,
        destinationName: destinationName,
        customDestination: customDestination,
        turnbackPlatform: turnback,
        turnbackKnown: turnbackKnown,
        routeNumber: routeNumber,
        routeName: routeName,
        routeColor: routeColor,
        roundUpStop: roundUpStop
    };
}

// Convert JCM Java lists or JS arrays into independent JS stop snapshots in one
// frame.  No Java list, stop, route or platform reference is retained.
function snapshotStops(list) {
    if (list == null) return null;
    try {
        var count = 0;
        var isJsArray = Object.prototype.toString.call(list) === '[object Array]';
        if (!isJsArray && typeof list.size === 'function' && typeof list.get === 'function') {
            count = Number(list.size());
        } else if (typeof list.length === 'number') {
            count = Number(list.length);
        } else {
            return null;
        }
        if (!isFinite(count) || count < 0 || count > 100000) return null;
        var result = [];
        for (var i = 0; i < count; i++) {
            var raw = typeof list.get === 'function' ? list.get(i) : list[i];
            result.push(routeReadStop(raw, 0));
        }
        return result;
    } catch (e) {
        return null;
    }
}

function routeCloneStop(stop, routeId, synthesized) {
    if (!stop) return null;
    var copy = {
        name: routeText(stop.name),
        platformId: routeNormPlatform(stop.platformId),
        routeId: routeNormId(routeId),
        // A synthesized shared boundary stop has no trustworthy distance in
        // the next route's coordinate system, so never reuse the old distance.
        distance: synthesized ? null : routeFiniteNumber(stop.distance),
        destinationName: synthesized ? '' : routeText(stop.destinationName),
        customDestination: synthesized ? '' : routeText(stop.customDestination),
        turnbackPlatform: synthesized ? false : !!stop.turnbackPlatform,
        turnbackKnown: synthesized ? false : !!stop.turnbackKnown,
        routeNumber: synthesized ? null : (stop.routeNumber == null ? null : routeText(stop.routeNumber)),
        routeName: synthesized ? null : (stop.routeName == null ? null : routeText(stop.routeName)),
        routeColor: synthesized ? null : routeFiniteNumber(stop.routeColor),
        roundUpStop: null
    };
    if (copy.distance !== null && copy.distance < 0) copy.distance = null;
    return copy;
}

function routeCloneStops(stops, routeId) {
    var out = [];
    if (!stops) return out;
    for (var i = 0; i < stops.length; i++) {
        out.push(routeCloneStop(stops[i], stops[i] && stops[i].routeId ? stops[i].routeId : routeId, false));
    }
    return out;
}

function routeApplyMeta(meta, conflicts, key, value) {
    if (value === null || typeof value === 'undefined') return;
    if (key === 'destination' && typeof value === 'string' && value.length === 0) return;
    if (conflicts[key]) return;
    if (meta[key] === null || typeof meta[key] === 'undefined') {
        meta[key] = value;
        return;
    }
    if (meta[key] !== value) {
        conflicts[key] = true;
        meta[key] = null;
    }
}

function routeMetaFromStopList(stops, routeId) {
    var meta = { routeNumber: null, routeName: null, destination: null, color: null };
    var conflicts = {};
    var lastDestination = '';
    if (!stops) return { meta: meta, conflicts: conflicts };
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop) continue;
        if (stop.routeId && stop.routeId !== routeId) continue;
        if (stop.routeNumber != null) routeApplyMeta(meta, conflicts, 'routeNumber', routeText(stop.routeNumber));
        if (stop.routeName != null) routeApplyMeta(meta, conflicts, 'routeName', routeText(stop.routeName));
        if (stop.routeColor !== null && typeof stop.routeColor === 'number') routeApplyMeta(meta, conflicts, 'color', stop.routeColor);
        if (stop.destinationName) lastDestination = routeText(stop.destinationName);
    }
    if (lastDestination) routeApplyMeta(meta, conflicts, 'destination', lastDestination);
    return { meta: meta, conflicts: conflicts };
}

function routePairMeta(pair) {
    var meta = { routeNumber: null, routeName: null, destination: null, color: null };
    var conflicts = {};
    if (!pair) return { meta: meta, conflicts: conflicts };
    if (pair.routeNumber && pair.routeNumber.ok && pair.routeNumber.value != null) {
        routeApplyMeta(meta, conflicts, 'routeNumber', routeText(pair.routeNumber.value));
    }
    if (pair.routeName && pair.routeName.ok && pair.routeName.value != null) {
        routeApplyMeta(meta, conflicts, 'routeName', routeText(pair.routeName.value));
    }
    if (pair.destination && pair.destination.ok && pair.destination.value != null) {
        var dest = routeText(pair.destination.value);
        if (dest) routeApplyMeta(meta, conflicts, 'destination', dest);
    }
    if (pair.color && pair.color.ok) {
        var color = routeFiniteNumber(pair.color.value);
        if (color !== null) routeApplyMeta(meta, conflicts, 'color', color);
    }
    return { meta: meta, conflicts: conflicts };
}

function routeMetaFillMissing(meta, key, value) {
    if (value === null || typeof value === 'undefined') return;
    if (key === 'destination' && typeof value === 'string' && value.length === 0) return;
    var current = meta[key];
    if (current === null || typeof current === 'undefined' ||
        (typeof current === 'string' && current.length === 0 &&
         typeof value === 'string' && value.length > 0)) {
        meta[key] = value;
    }
}

function routeMetaMatchesStopSignature(meta, stopMeta) {
    if (!meta || !stopMeta) return false;
    // ExtraData names and SimplifiedRoute names may differ only in language
    // parts ('Name|EN' vs 'Name'), and the ExtraData destination may be a
    // custom destination that legitimately differs from the stops'
    // destinationName.  Compare names tolerantly and do not treat a
    // destination mismatch as a conflict when the name already matches.
    var metaName = routeText(meta.routeName);
    var stopName = routeText(stopMeta.routeName);
    var nameMatch = false;
    if (metaName && stopName) {
        if (!routeSameStation(metaName, stopName)) return false;
        nameMatch = true;
    }
    var colorKnown = meta.color !== null && stopMeta.color !== null;
    if (colorKnown && meta.color !== stopMeta.color) return false;
    if (nameMatch) return true;
    // Route name unavailable on one side: require color agreement, plus
    // destination agreement when both destinations are known.
    if (!colorKnown) return false;
    if (meta.destination !== null && stopMeta.destination !== null) {
        return routeSameStation(meta.destination, stopMeta.destination);
    }
    return true;
}

function routeMetaFor(obs, routeId, stops, source) {
    var meta = { routeNumber: null, routeName: null, destination: null, color: null };
    var conflicts = {};
    var stopMeta = stops ? routeMetaFromStopList(stops, routeId).meta :
        { routeNumber: null, routeName: null, destination: null, color: null };
    var strictPairs = [];
    var fallbackPairs = [];
    if (obs) {
        if (obs.thisMeta) {
            var thisPair = routePairMeta(obs.thisMeta).meta;
            if (obs.rawThisRouteId && obs.rawThisRouteId === routeId) strictPairs.push(thisPair);
            else if (routeMetaMatchesStopSignature(thisPair, stopMeta)) fallbackPairs.push(thisPair);
        }
        if (obs.nextMeta) {
            var nextPair = routePairMeta(obs.nextMeta).meta;
            if (obs.rawNextRouteId && obs.rawNextRouteId === routeId) strictPairs.push(nextPair);
            else if (routeMetaMatchesStopSignature(nextPair, stopMeta)) fallbackPairs.push(nextPair);
        }
    }
    for (var i = 0; i < strictPairs.length; i++) {
        routeMergeMetaFields(meta, strictPairs[i], conflicts);
    }
    for (var j = 0; j < fallbackPairs.length; j++) {
        var fallback = fallbackPairs[j];
        routeMetaFillMissing(meta, 'routeNumber', fallback.routeNumber);
        routeMetaFillMissing(meta, 'routeName', fallback.routeName);
        routeMetaFillMissing(meta, 'destination', fallback.destination);
        routeMetaFillMissing(meta, 'color', fallback.color);
    }
    if (stops) {
        // The stop route (SimplifiedRoute) is tied to the target route ID and
        // can safely fill name/color/destinationName, but it has no route number.
        routeMetaFillMissing(meta, 'routeNumber', stopMeta.routeNumber);
        routeMetaFillMissing(meta, 'routeName', stopMeta.routeName);
        routeMetaFillMissing(meta, 'destination', stopMeta.destination);
        routeMetaFillMissing(meta, 'color', stopMeta.color);
        if (meta.destination === null) {
            // The old prefetch accepted a connection when the route stops were
            // valid even if destination metadata was not yet populated.
            var endStop = stops.length ? stops[stops.length - 1] : null;
            if (endStop && endStop.name) meta.destination = endStop.name;
        }
    }
    if (meta.routeNumber === null) {
        var clientNumber = routeClientRouteNumber(routeId, obs && typeof obs.now === 'number' ? obs.now : null);
        if (clientNumber !== null) meta.routeNumber = clientNumber;
    }
    return { meta: meta, conflicts: conflicts };
}

function routeMetadataReady(snapshot) {
    // Route number is deliberately not required: stop routes (SimplifiedRoute)
    // expose no number API, so after a chunk/world reload the number may only
    // arrive later through ExtraData.  Blocking a turnback commit on it left
    // the previous route displayed for the whole next run; the number is
    // filled into the active snapshot by routeMergeActiveFromObservation.
    return !!snapshot &&
        typeof snapshot.destination === 'string' && snapshot.destination.length > 0 &&
        typeof snapshot.color === 'number' && isFinite(snapshot.color);
}

function routeMakeSnapshot(routeId, stops, meta) {
    return {
        routeId: routeNormId(routeId),
        routeNumber: meta && meta.routeNumber !== null && typeof meta.routeNumber !== 'undefined' ? meta.routeNumber : null,
        routeName: meta && meta.routeName !== null && typeof meta.routeName !== 'undefined' ? meta.routeName : null,
        destination: meta && meta.destination !== null && typeof meta.destination !== 'undefined' ? meta.destination : null,
        color: meta && meta.color !== null && typeof meta.color !== 'undefined' ? meta.color : null,
        stops: stops ? stops.slice() : []
    };
}

function routeReadMetaPair(data, prefix) {
    var result = {};
    var fields = {
        routeNumber: prefix + 'RouteNumber',
        destination: prefix + 'RouteDestination',
        routeName: prefix + 'RouteName',
        color: prefix + 'RouteColor'
    };
    for (var key in fields) {
        if (Object.prototype.hasOwnProperty.call(fields, key)) {
            result[key] = routeSafeCall(data, 'get' + fields[key].charAt(0).toUpperCase() + fields[key].slice(1));
        }
    }
    return result;
}

function routeReadList(vehicle, methodName, obs) {
    var call = routeSafeCall(vehicle, methodName);
    if (!call.ok) {
        if (!call.missing && call.error) obs.errors.push({ api: methodName, type: call.error });
        return { ok: false, stops: null };
    }
    if (call.value == null) return { ok: true, stops: [] };
    var snap = snapshotStops(call.value);
    if (snap === null) {
        obs.errors.push({ api: methodName, type: 'InvalidList' });
        return { ok: false, stops: null };
    }
    return { ok: true, stops: snap };
}

function routeReadVehicleData(vehicle, state, now) {
    var obs = {
        now: Date.now(),
        errors: [],
        onRoute: null,
        rawThisRouteId: '',
        rawNextRouteId: '',
        thisPlatformId: '',
        nextPlatformId: '',
        thisStationName: '',
        nextStationName: '',
        thisRouteIdKnown: false,
        nextRouteIdKnown: false,
        thisPlatformKnown: false,
        nextPlatformKnown: false,
        thisStationKnown: false,
        nextStationKnown: false,
        speed: null,
        railProgress: null,
        doorValue: null,
        doorOpening: null,
        dwell: null,
        reversed: null,
        stopsFullyFetched: null,
        departureNumber: '',
        thisMeta: null,
        nextMeta: null,
        thisStops: null,
        nextStops: null,
        allStops: null,
        thisStopsOk: false,
        nextStopsOk: false,
        allStopsOk: false,
        thisStopsLoaded: false,
        nextStopsLoaded: false,
        allStopsLoaded: false,
        vehicle: vehicle,
        state: null,
        now: 0
    };
    if (!vehicle) return obs;
    obs.now = typeof now === 'number' ? now : obs.now;
    obs.state = state || null;
    obs.vehicle = vehicle;

    var onRouteCall = routeSafeCall(vehicle, 'isOnRoute');
    if (!onRouteCall.ok && !onRouteCall.missing && onRouteCall.error) obs.errors.push({ api: 'isOnRoute', type: onRouteCall.error });
    if (onRouteCall.ok) {
        var onRouteValue = routeBoolean(onRouteCall.value);
        if (onRouteValue !== null) obs.onRoute = onRouteValue;
    }

    var speedCall = routeSafeCall(vehicle, 'getSpeedMs');
    if (!speedCall.ok && !speedCall.missing && speedCall.error) obs.errors.push({ api: 'getSpeedMs', type: speedCall.error });
    if (speedCall.ok) {
        var speed = routeFiniteNumber(speedCall.value);
        if (speed !== null && speed >= 0) obs.speed = speed;
    }

    var railCall = routeSafeCall(vehicle, 'getRailProgress');
    if (!railCall.ok && !railCall.missing && railCall.error) obs.errors.push({ api: 'getRailProgress', type: railCall.error });
    if (railCall.ok) {
        var rail = routeFiniteNumber(railCall.value);
        if (rail !== null && rail >= 0) obs.railProgress = rail;
    }

    var doorCall = routeSafeCall(vehicle, 'getDoorValue');
    if (!doorCall.ok && !doorCall.missing && doorCall.error) obs.errors.push({ api: 'getDoorValue', type: doorCall.error });
    if (doorCall.ok) {
        var door = routeFiniteNumber(doorCall.value);
        if (door !== null && door >= 0) obs.doorValue = door;
    }

    var openingCall = routeSafeCall(vehicle, 'isDoorOpening');
    if (!openingCall.ok && !openingCall.missing && openingCall.error) obs.errors.push({ api: 'isDoorOpening', type: openingCall.error });
    if (openingCall.ok) {
        var doorOpeningValue = routeBoolean(openingCall.value);
        if (doorOpeningValue !== null) obs.doorOpening = doorOpeningValue;
    }

    var reversedCall = routeSafeCall(vehicle, 'isReversed');
    if (!reversedCall.ok && !reversedCall.missing && reversedCall.error) obs.errors.push({ api: 'isReversed', type: reversedCall.error });
    if (reversedCall.ok) {
        var reversedValue = routeBoolean(reversedCall.value);
        if (reversedValue !== null) obs.reversed = reversedValue;
    }

    var fetchedCall = routeSafeCall(vehicle, 'isStopsDataFullyFetched');
    if (!fetchedCall.ok && !fetchedCall.missing && fetchedCall.error) obs.errors.push({ api: 'isStopsDataFullyFetched', type: fetchedCall.error });
    if (fetchedCall.ok) {
        var fetchedValue = routeBoolean(fetchedCall.value);
        if (fetchedValue !== null) obs.stopsFullyFetched = fetchedValue;
    }

    var depCall = routeSafeCall(vehicle, 'getDepartureIndex');
    if (!depCall.ok && !depCall.missing && depCall.error) obs.errors.push({ api: 'getDepartureIndex', type: depCall.error });
    if (depCall.ok) {
        var dep = Number(depCall.value);
        if (isFinite(dep) && dep >= 0) obs.departureNumber = String(dep + 1);
    }

    var mtrCall = routeSafeCall(vehicle, 'getMtrVehicle');
    if (!mtrCall.ok && !mtrCall.missing && mtrCall.error) obs.errors.push({ api: 'getMtrVehicle', type: mtrCall.error });
    var mtr = mtrCall.ok ? mtrCall.value : null;
    var data = mtr ? routeProp(mtr, 'vehicleExtraData') : null;
    var extra = data && data.ok ? data.value : null;

    if (extra) {
        var idCall = routeSafeCall(extra, 'getThisRouteId');
        if (!idCall.ok && !idCall.missing && idCall.error) obs.errors.push({ api: 'getThisRouteId', type: idCall.error });
        if (idCall.ok && idCall.value != null) {
            obs.rawThisRouteId = routeNormId(idCall.value);
            obs.thisRouteIdKnown = true;
        }

        var nextIdCall = routeSafeCall(extra, 'getNextRouteId');
        if (!nextIdCall.ok && !nextIdCall.missing && nextIdCall.error) obs.errors.push({ api: 'getNextRouteId', type: nextIdCall.error });
        if (nextIdCall.ok && nextIdCall.value != null) {
            obs.rawNextRouteId = routeNormId(nextIdCall.value);
            obs.nextRouteIdKnown = true;
        }

        var thisPlatform = routeSafeCall(extra, 'getThisPlatformId');
        if (!thisPlatform.ok && !thisPlatform.missing && thisPlatform.error) obs.errors.push({ api: 'getThisPlatformId', type: thisPlatform.error });
        if (thisPlatform.ok && thisPlatform.value != null) {
            obs.thisPlatformId = routeNormPlatform(thisPlatform.value);
            obs.thisPlatformKnown = true;
        }

        var nextPlatform = routeSafeCall(extra, 'getNextPlatformId');
        if (!nextPlatform.ok && !nextPlatform.missing && nextPlatform.error) obs.errors.push({ api: 'getNextPlatformId', type: nextPlatform.error });
        if (nextPlatform.ok && nextPlatform.value != null) {
            obs.nextPlatformId = routeNormPlatform(nextPlatform.value);
            obs.nextPlatformKnown = true;
        }

        var thisStation = routeSafeCall(extra, 'getThisStationName');
        if (!thisStation.ok && !thisStation.missing && thisStation.error) obs.errors.push({ api: 'getThisStationName', type: thisStation.error });
        if (thisStation.ok && thisStation.value != null) {
            obs.thisStationName = routeText(thisStation.value);
            obs.thisStationKnown = true;
        }

        var nextStation = routeSafeCall(extra, 'getNextStationName');
        if (!nextStation.ok && !nextStation.missing && nextStation.error) obs.errors.push({ api: 'getNextStationName', type: nextStation.error });
        if (nextStation.ok && nextStation.value != null) {
            obs.nextStationName = routeText(nextStation.value);
            obs.nextStationKnown = true;
        }

        var dwellCall = routeSafeCall(extra, 'getElapsedDwellTime');
        if (!dwellCall.ok && !dwellCall.missing && dwellCall.error) obs.errors.push({ api: 'getElapsedDwellTime', type: dwellCall.error });
        if (dwellCall.ok) {
            var dwell = routeFiniteNumber(dwellCall.value);
            if (dwell !== null && dwell >= 0) obs.dwell = dwell;
        }

        obs.thisMeta = routeReadMetaPair(extra, 'this');
        obs.nextMeta = routeReadMetaPair(extra, 'next');
        for (var metaKey in obs.thisMeta) {
            if (Object.prototype.hasOwnProperty.call(obs.thisMeta, metaKey) && !obs.thisMeta[metaKey].ok &&
                !obs.thisMeta[metaKey].missing && obs.thisMeta[metaKey].error) {
                obs.errors.push({ api: 'thisMeta.' + metaKey, type: obs.thisMeta[metaKey].error });
            }
        }
        for (var metaKey2 in obs.nextMeta) {
            if (Object.prototype.hasOwnProperty.call(obs.nextMeta, metaKey2) && !obs.nextMeta[metaKey2].ok &&
                !obs.nextMeta[metaKey2].missing && obs.nextMeta[metaKey2].error) {
                obs.errors.push({ api: 'nextMeta.' + metaKey2, type: obs.nextMeta[metaKey2].error });
            }
        }
    }

    return obs;
}

// Stop lists are loaded lazily: next/all lists are needed only for approach,
// terminal and departure decisions. In steady RUNNING, this-route snapshots
// are refreshed at a bounded interval instead of every frame.
function routeEnsureThisStops(obs, force) {
    if (!obs) return null;
    if (obs.thisStopsLoaded) return obs.thisStops;
    var s = obs.state;
    if (!force && s && s.phase === 'RUNNING' && !s.transition && s.observation) {
        var lastAt = s.observation.thisStopsAt;
        if (typeof lastAt === 'number' && lastAt >= 0 &&
            obs.now - lastAt < ROUTE_CONFIG.runningStopsRefreshMs &&
            s.observation.thisStopsRouteId === obs.rawThisRouteId) {
            return null;
        }
    }
    obs.thisStopsLoaded = true;
    var list = routeReadList(obs.vehicle, 'getThisRouteStops', obs);
    obs.thisStopsOk = list.ok;
    obs.thisStops = list.stops;
    if (s && s.observation) {
        s.observation.thisStopsAt = obs.now;
        s.observation.thisStopsRouteId = obs.rawThisRouteId;
    }
    return obs.thisStops;
}

function routeEnsureNextStops(obs) {
    if (!obs) return null;
    if (obs.nextStopsLoaded) return obs.nextStops;
    obs.nextStopsLoaded = true;
    // JCM 2.2.5 getNextRouteStops() scans allStops and dereferences
    // stop.route, so a hidden route anywhere after the next stop raises
    // NullPointerException.  JCM 2.2.2 did not throw and still returned a
    // useful next-route list, so try the API once and only fall back to
    // allStops after it actually fails.  Visible next routes are then
    // recovered by the ALL candidate; hidden next routes are detected from
    // allStops directly.
    var all = routeEnsureAllStops(obs);
    var hasHiddenAhead = routeAllStopsContainHiddenStopAhead(all, obs.railProgress);
    var stateObservation = obs.state && obs.state.observation ? obs.state.observation : null;
    if (hasHiddenAhead && stateObservation && stateObservation.nextStopsApiFailed) {
        obs.nextStopsOk = true;
        obs.nextStops = [];
        return obs.nextStops;
    }
    var list = routeReadList(obs.vehicle, 'getNextRouteStops', obs);
    if (!list.ok && hasHiddenAhead) {
        if (stateObservation) stateObservation.nextStopsApiFailed = true;
        obs.nextStopsOk = true;
        obs.nextStops = [];
        return obs.nextStops;
    }
    if (list.ok && stateObservation) stateObservation.nextStopsApiFailed = false;
    obs.nextStopsOk = list.ok;
    obs.nextStops = list.stops;
    return obs.nextStops;
}

function routeEnsureAllStops(obs) {
    if (!obs) return null;
    if (obs.allStopsLoaded) return obs.allStops;
    obs.allStopsLoaded = true;
    var list = routeReadList(obs.vehicle, 'getStops', obs);
    obs.allStopsOk = list.ok;
    obs.allStops = list.stops;
    return obs.allStops;
}

function routeUpdateObservation(s, obs) {
    var fields = {
        routeId: obs.rawThisRouteId,
        nextRouteId: obs.rawNextRouteId,
        platformId: obs.thisPlatformId,
        nextPlatformId: obs.nextPlatformId,
        stationName: obs.thisStationName,
        nextStationName: obs.nextStationName,
        speed: obs.speed,
        railProgress: obs.railProgress,
        dwell: obs.dwell,
        doorValue: obs.doorValue,
        doorOpening: obs.doorOpening,
        reversed: obs.reversed
    };
    var reliable = obs.onRoute !== null || obs.rawThisRouteId || obs.thisPlatformId || obs.thisStationName ||
        obs.speed !== null || obs.railProgress !== null || obs.reversed !== null;
    if (reliable) {
        s.observation.lastReliable = fields;
        s.observation.lastUpdateAt = obs.now;
    }
    if (typeof obs.reversed === 'boolean') s.observation.knownReversed = obs.reversed;
}

function routeStopMatchesTerminal(stop, terminal) {
    if (!stop || !terminal) return false;
    if (!routeSameStation(stop.name, terminal.stationName)) return false;
    if (terminal.platformId) {
        return !!stop.platformId && stop.platformId === terminal.platformId;
    }
    return true;
}

function routeStopsCompatible(a, b) {
    if (!a || !b) return false;
    var count = Math.min(a.length, b.length);
    for (var i = 0; i < count; i++) {
        var sa = a[i], sb = b[i];
        if (!sa || !sb) return false;
        if (sa.routeId && sb.routeId && sa.routeId !== sb.routeId) return false;
        if (sa.platformId && sb.platformId && sa.platformId !== sb.platformId) return false;
        if (!routeSameStation(sa.name, sb.name)) return false;
    }
    return true;
}

function routeValidateConnection(transition, snapshot, source) {
    if (!transition || !snapshot) return false;
    if (!snapshot.routeId) return false;
    if (transition.expectedNextRouteId && transition.expectedNextRouteId !== snapshot.routeId) return false;
    var stops = snapshot.stops;
    if (!stops || stops.length < 2) return false;
    var terminal = transition.terminal;
    var first = stops[0];
    if (!first || !first.name) return false;
    if (source !== 'LOOP' && !routeSameStation(first.name, terminal.stationName)) return false;
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop || !stop.name) return false;
        if (stop.routeId && stop.routeId !== snapshot.routeId) return false;
    }
    // Legacy compatibility: JCM can report the next route's first stop on a
    // different platform ID at a shared boundary.  Station name and stop order
    // are the connection evidence; do not block display on platform metadata.
    return routeMetadataReady(snapshot);
}

function routeCandidateMatchesTerminal(snapshot, transition) {
    if (!snapshot || !snapshot.stops || !snapshot.stops.length || !transition) return false;
    var first = snapshot.stops[0];
    var terminal = transition.terminal;
    if (!first || !first.name) return false;
    if (!routeSameStation(first.name, terminal.stationName)) return false;
    if (first.routeId && first.routeId !== snapshot.routeId) return false;
    return true;
}

function routeCandidateFromNext(obs, transition) {
    var stops = routeEnsureNextStops(obs);
    if (!stops || !stops.length) return null;
    var target = '';
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop) continue;
        if (stop.routeId) {
            if (!target) target = stop.routeId;
            else if (target !== stop.routeId) return null;
        }
    }
    if (!target && obs.rawNextRouteId) target = obs.rawNextRouteId;
    if (!target) return null;
    if (obs.rawNextRouteId && obs.rawNextRouteId !== target) return null;
    var meta = routeMetaFor(obs, target, stops, 'NEXT');
    var snapshot = routeMakeSnapshot(target, routeCloneStops(stops, target), meta.meta);
    if (!routeCandidateMatchesTerminal(snapshot, transition)) return null;
    return {
        snapshot: snapshot,
        source: 'NEXT',
        truncated: false,
        sameRouteId: target === transition.fromRouteId
    };
}

function routeCandidateFromLoop(s, obs, transition) {
    if (!s.active || !s.active.stops || s.active.stops.length < 2) return null;
    if (!obs.rawNextRouteId || obs.rawNextRouteId !== transition.fromRouteId) return null;
    if (transition.fromRouteId !== s.active.routeId) return null;
    var routeId = s.active.routeId;
    var stops = routeCloneStops(s.active.stops, routeId);
    var meta = routeMetaFor(obs, routeId, stops, 'THIS');
    var snapshot = routeMakeSnapshot(routeId, stops, meta.meta);
    if (!routeMetadataReady(snapshot)) return null;
    return {
        snapshot: snapshot,
        source: 'LOOP',
        truncated: false,
        sameRouteId: true
    };
}

function routeCandidateFromThis(obs, transition) {
    if (!obs.rawThisRouteId || obs.rawThisRouteId === transition.fromRouteId) return null;
    var stops = routeEnsureThisStops(obs);
    if (!stops || !stops.length) return null;
    var target = obs.rawThisRouteId;
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop) return null;
        if (stop.routeId && stop.routeId !== target) return null;
    }
    if (transition.expectedNextRouteId && transition.expectedNextRouteId !== target) {
        // A confirmed connection change is handled with debounce by the caller.
    }
    var meta = routeMetaFor(obs, target, stops, 'THIS');
    var snapshot = routeMakeSnapshot(target, routeCloneStops(stops, target), meta.meta);
    if (!routeCandidateMatchesTerminal(snapshot, transition)) return null;
    return {
        snapshot: snapshot,
        source: 'THIS',
        truncated: false,
        sameRouteId: false
    };
}

function routeAnalyzeAllBoundary(all, index, terminal, fromRouteId) {
    var stop = all[index];
    if (!stop) return null;
    var roundUp = stop.roundUpStop;
    var nextStop = index + 1 < all.length ? all[index + 1] : null;
    var nextId = '';
    var includeRound = false;
    var nextStopChangesRoute = !!(nextStop && nextStop.routeId && nextStop.name &&
        nextStop.routeId !== fromRouteId);
    if (roundUp && roundUp.name && roundUp.routeId) {
        // roundUpRoute belongs to the default current route on some JCM data;
        // prefer a clear route change immediately after the terminal stop.
        if (!(roundUp.routeId === fromRouteId && nextStopChangesRoute)) {
            nextId = roundUp.routeId;
            includeRound = true;
        }
    }
    if (!nextId && nextStopChangesRoute) {
        nextId = nextStop.routeId;
    }
    if (!nextId) return null;

    var collected = [];
    if (includeRound) {
        collected.push(routeCloneStop(roundUp, nextId, false));
    }
    var truncated = false;
    var truncatedReason = '';
    var truncatedAt = -1;
    var truncatedStopName = '';
    var truncatedStopRouteId = '';
    var startIndex = index + 1;
    var skippedBoundaryDuplicate = false;
    for (var j = startIndex; j < all.length; j++) {
        var candidateStop = all[j];
        if (!candidateStop) {
            truncated = true;
            truncatedReason = 'null-stop';
            truncatedAt = j;
            break;
        }
        if (!candidateStop.routeId) {
            truncated = true;
            truncatedReason = 'missing-route-id';
            truncatedAt = j;
            truncatedStopName = candidateStop.name || '';
            break;
        }
        if (candidateStop.routeId !== nextId) break;
        if (!candidateStop.name) {
            truncated = true;
            truncatedReason = 'missing-name';
            truncatedAt = j;
            truncatedStopRouteId = candidateStop.routeId || '';
            break;
        }
        if (!includeRound && collected.length === 0 &&
            !routeSameStation(candidateStop.name, terminal.stationName)) {
            // The connection stop is omitted by this shared boundary.  Add it
            // only because the route ID changes directly at the saved terminal.
            if (!stop.name || !stop.platformId) return null;
            collected.push(routeCloneStop(stop, nextId, true));
        }
        if (includeRound && collected.length === 1 && !skippedBoundaryDuplicate) {
            var first = collected[0];
            if (routeSameStation(first.name, candidateStop.name) &&
                first.platformId && candidateStop.platformId &&
                first.platformId === candidateStop.platformId) {
                skippedBoundaryDuplicate = true;
                continue;
            }
        }
        collected.push(routeCloneStop(candidateStop, nextId, false));
    }
    if (!collected.length) return null;
    return {
        nextId: nextId,
        stops: collected,
        truncated: truncated,
        truncatedReason: truncatedReason,
        truncatedAt: truncatedAt,
        truncatedStopName: truncatedStopName,
        truncatedStopRouteId: truncatedStopRouteId,
        sameRouteId: nextId === fromRouteId,
        explicitBoundary: includeRound || nextId !== fromRouteId
    };
}

function routeCandidateFromAll(s, obs, transition) {
    var all = routeEnsureAllStops(obs);
    if (!all || !all.length || !s.active) return null;
    var activeStops = s.active.stops || [];
    var fromRouteId = transition.fromRouteId;
    var terminal = transition.terminal;
    var candidates = [];

    for (var i = 0; i < all.length; i++) {
        var stop = all[i];
        if (!stop || !stop.routeId || stop.routeId !== fromRouteId) continue;
        if (!routeStopMatchesTerminal(stop, terminal)) continue;

        var score = 0;
        var activeIndex = activeStops.length - 1;
        var allIndex = i;
        while (activeIndex >= 0 && allIndex >= 0) {
            var as = activeStops[activeIndex];
            var bs = all[allIndex];
            if (!as || !bs) break;
            if (as.routeId && bs.routeId && as.routeId !== bs.routeId) break;
            if (as.platformId && bs.platformId && as.platformId !== bs.platformId) break;
            if (!routeSameStation(as.name, bs.name)) break;
            score++;
            activeIndex--;
            allIndex--;
        }
        if (score < 1) continue;

        var boundary = routeAnalyzeAllBoundary(all, i, terminal, fromRouteId);
        if (!boundary) continue;
        candidates.push({ index: i, score: score, boundary: boundary });
    }

    if (!candidates.length) return null;
    var best = candidates[0];
    var tied = false;
    for (var c = 1; c < candidates.length; c++) {
        if (candidates[c].score > best.score) {
            best = candidates[c];
            tied = false;
        } else if (candidates[c].score === best.score) {
            tied = true;
            routeLogOnce(s, 'ambiguous-all:' + transition.id + ':' + best.score + ':' + candidates.length,
                'ambiguous-all-boundary', {
                    transitionId: transition.id,
                    score: best.score,
                    candidates: candidates.length
                });
        }
    }
    if (tied) return null;

    var nextId = best.boundary.nextId;
    var meta = routeMetaFor(obs, nextId, best.boundary.stops, 'ALL');
    var snapshot = routeMakeSnapshot(nextId, best.boundary.stops, meta.meta);
    if (!routeCandidateMatchesTerminal(snapshot, transition)) return null;
    var truncated = best.boundary.truncated;
    if (truncated) {
        var collectedStops = best.boundary.stops;
        var lastStop = collectedStops.length ? collectedStops[collectedStops.length - 1] : null;
        var lastStopName = lastStop ? lastStop.name : '';
        var reachesDestination = !!(meta.meta.destination &&
            ((lastStopName && routeSameStation(lastStopName, meta.meta.destination)) ||
             (lastStop && lastStop.customDestination &&
              routeSameStation(lastStop.customDestination, meta.meta.destination))));
        var recentNames = [];
        for (var n = Math.max(0, collectedStops.length - 8); n < collectedStops.length; n++) {
            recentNames.push(collectedStops[n] ? collectedStops[n].name : '');
        }
        routeLogOnce(s, 'all-tail:' + transition.id, 'all-tail-check', {
            truncatedReason: best.boundary.truncatedReason,
            truncatedAt: best.boundary.truncatedAt,
            truncatedStopName: best.boundary.truncatedStopName,
            truncatedStopRouteId: best.boundary.truncatedStopRouteId,
            lastStopName: lastStopName,
            snapshotDestination: meta.meta.destination,
            reachesDestination: reachesDestination,
            recentStopNames: recentNames.join(',')
        });
        // JCM ALL lists can contain unresolved/trailing routes after the target
        // route's terminal stop.  If the collected sequence already ends at the
        // known destination station, the target route itself is complete.
        if (reachesDestination) truncated = false;
    }
    return {
        snapshot: snapshot,
        source: 'ALL',
        truncated: truncated,
        sameRouteId: nextId === fromRouteId
    };
}

function routeChooseCandidate(s, transition, candidates, obs) {
    var valid = [];
    for (var i = 0; i < candidates.length; i++) {
        var candidate = candidates[i];
        if (!candidate || !candidate.snapshot || !candidate.snapshot.routeId) continue;
        if (candidate.source !== 'LOOP' && !routeCandidateMatchesTerminal(candidate.snapshot, transition)) continue;
        valid.push(candidate);
    }
    if (!valid.length) return null;

    var routeId = valid[0].snapshot.routeId;
    var conflict = false;
    for (var r = 1; r < valid.length; r++) {
        if (valid[r].snapshot.routeId !== routeId) {
            conflict = true;
            break;
        }
    }
    if (conflict && obs) {
        // JCM can report thisRoute as the outgoing connection before/at the
        // terminal and nextRoute as the following one.  Prefer the route that
        // matches the immediate MTR connection ID when lists disagree.
        var immediateId = (obs.rawThisRouteId && obs.rawThisRouteId !== transition.fromRouteId) ?
            obs.rawThisRouteId : obs.rawNextRouteId;
        if (immediateId) {
            var filtered = [];
            for (var f = 0; f < valid.length; f++) {
                if (valid[f].snapshot.routeId === immediateId) filtered.push(valid[f]);
            }
            if (filtered.length) {
                valid = filtered;
                routeId = immediateId;
                conflict = false;
            }
        }
    }
    if (conflict) {
        for (var c = 1; c < valid.length; c++) {
            if (valid[c].snapshot.routeId !== routeId) {
                routeLogOnce(s, 'contradictory-candidates:' + transition.id + ':' + routeId + ':' +
                    valid[c].snapshot.routeId, 'contradictory-candidates', {
                        transitionId: transition.id,
                        routeA: routeId,
                        routeB: valid[c].snapshot.routeId
                    });
                return { conflict: true, candidate: null };
            }
        }
    }

    var priority = { NEXT: 3, THIS: 2, ALL: 1, LOOP: 0 };
    var primary = valid[0];
    for (var p = 1; p < valid.length; p++) {
        var other = valid[p];
        if (!routeStopsCompatible(primary.snapshot.stops, other.snapshot.stops)) {
            routeLogOnce(s, 'contradictory-stop-order:' + transition.id + ':' + routeId + ':' +
                primary.source + ':' + other.source, 'contradictory-stop-order', {
                    transitionId: transition.id,
                    routeId: routeId,
                    sourceA: primary.source,
                    sourceB: other.source
                });
            return { conflict: true, candidate: null };
        }
        if (other.snapshot.stops.length > primary.snapshot.stops.length ||
            (other.snapshot.stops.length === primary.snapshot.stops.length &&
             priority[other.source] > priority[primary.source])) {
            primary = other;
        }
    }

    var meta = { routeNumber: null, routeName: null, destination: null, color: null };
    var conflicts = {};
    var truncated = primary.truncated;
    for (var m = 0; m < valid.length; m++) {
        var metaSource = valid[m].snapshot;
        if (metaSource.routeNumber !== null) routeApplyMeta(meta, conflicts, 'routeNumber', metaSource.routeNumber);
        if (metaSource.routeName !== null) routeApplyMeta(meta, conflicts, 'routeName', metaSource.routeName);
        if (metaSource.destination !== null) routeApplyMeta(meta, conflicts, 'destination', metaSource.destination);
        if (metaSource.color !== null) routeApplyMeta(meta, conflicts, 'color', metaSource.color);
        if (valid[m].snapshot.stops.length >= primary.snapshot.stops.length && !valid[m].truncated) {
            truncated = false;
        }
    }
    var snapshot = routeMakeSnapshot(routeId, routeCloneStops(primary.snapshot.stops, routeId), meta);
    return {
        conflict: false,
        candidate: {
            snapshot: snapshot,
            source: primary.source,
            truncated: truncated,
            sameRouteId: routeId === transition.fromRouteId
        }
    };
}

function routeCachePartialReason(transition, pending) {
    if (!pending || !pending.snapshot || !pending.snapshot.routeId) return 'no-snapshot';
    if (pending.truncated) return 'truncated-tail';
    var snapshot = pending.snapshot;
    if (transition.expectedNextRouteId && transition.expectedNextRouteId !== snapshot.routeId) {
        return 'expected-next-mismatch';
    }
    var stops = snapshot.stops;
    if (!stops || stops.length < 2) return 'too-few-stops';
    var first = stops[0];
    if (!first || !first.name) return 'first-stop-invalid';
    if (!routeSameStation(first.name, transition.terminal.stationName)) return 'first-station-mismatch';
    for (var i = 0; i < stops.length; i++) {
        if (!stops[i] || !stops[i].name) return 'stop-name-missing';
        if (stops[i].routeId && stops[i].routeId !== snapshot.routeId) return 'mixed-route-stops';
    }
    if (!routeMetadataReady(snapshot)) {
        if (typeof snapshot.destination !== 'string' || !snapshot.destination.length) return 'destination-missing';
        if (typeof snapshot.color !== 'number') return 'color-missing';
    }
    return 'valid';
}

function routeCacheStatus(s, transition, pending) {
    if (!pending || !pending.snapshot || !pending.snapshot.routeId) return 'EMPTY';
    if (pending.truncated) return 'PARTIAL';
    if (!routeValidateConnection(transition, pending.snapshot, pending.source)) return 'PARTIAL';
    return 'READY';
}

function routeMergeMetaFields(target, incoming, conflicts) {
    if (!incoming) return;
    if (incoming.routeNumber !== null) routeApplyMeta(target, conflicts, 'routeNumber', incoming.routeNumber);
    if (incoming.routeName !== null) routeApplyMeta(target, conflicts, 'routeName', incoming.routeName);
    if (incoming.destination !== null) routeApplyMeta(target, conflicts, 'destination', incoming.destination);
    if (incoming.color !== null) routeApplyMeta(target, conflicts, 'color', incoming.color);
}

function routeMergeSameRoute(existing, incoming) {
    var oldSnapshot = existing.snapshot;
    var newSnapshot = incoming.snapshot;
    var stops = oldSnapshot.stops.slice();
    var usedIncomingStops = false;
    var preserveReady = existing.status === 'READY';
    if (!preserveReady && routeStopsCompatible(oldSnapshot.stops, newSnapshot.stops) &&
        newSnapshot.stops.length > oldSnapshot.stops.length) {
        stops = routeCloneStops(newSnapshot.stops, oldSnapshot.routeId);
        usedIncomingStops = true;
    }
    var meta = {
        routeNumber: oldSnapshot.routeNumber,
        routeName: oldSnapshot.routeName,
        destination: oldSnapshot.destination,
        color: oldSnapshot.color
    };
    if (meta.routeNumber === null && newSnapshot.routeNumber !== null) meta.routeNumber = newSnapshot.routeNumber;
    if (meta.routeName === null && newSnapshot.routeName !== null) meta.routeName = newSnapshot.routeName;
    if (meta.destination === null && newSnapshot.destination !== null) meta.destination = newSnapshot.destination;
    if (meta.color === null && newSnapshot.color !== null) meta.color = newSnapshot.color;
    var snapshot = routeMakeSnapshot(oldSnapshot.routeId, stops, meta);
    var truncated = existing.truncated ? (usedIncomingStops ? !!incoming.truncated : true) : false;
    if (preserveReady) truncated = false;
    return {
        snapshot: snapshot,
        source: usedIncomingStops ? incoming.source : existing.source,
        truncated: truncated,
        fetchedAt: existing.fetchedAt
    };
}

function routeAcceptPendingCandidate(s, transition, incoming, obs, now) {
    var pending = s.pending;
    if (!pending || pending.transitionId !== transition.id) {
        pending = s.pending = {
            status: 'EMPTY',
            transitionId: transition.id,
            snapshot: null,
            source: null,
            fetchedAt: null,
            truncated: false
        };
    }

    var oldStatus = pending.status;
    var oldRouteId = pending.snapshot ? pending.snapshot.routeId : '';
    var newRouteId = incoming.snapshot.routeId;

    if (oldRouteId && newRouteId !== oldRouteId) {
        // A changed connection is accepted only after the same new target is
        // observed for a time-based debounce.  A transient nextRouteId/raw ID
        // change must not destroy an already validated cache.
        if (s.observation.changeCandidate !== newRouteId) {
            s.observation.changeCandidate = newRouteId;
            s.observation.changeCandidateSince = now;
            routeLogState(s, 'pending-change-observed', { observedRouteId: newRouteId });
            return false;
        }
        if (now - s.observation.changeCandidateSince < ROUTE_CONFIG.changeHoldMs) return false;
        pending.snapshot = incoming.snapshot;
        pending.source = incoming.source;
        pending.truncated = !!incoming.truncated;
        pending.fetchedAt = now;
        transition.expectedNextRouteId = newRouteId;
        s.observation.changeCandidate = null;
        s.observation.changeCandidateSince = null;
        pending.status = routeCacheStatus(s, transition, pending);
        routeLogState(s, 'pending-rebuilt', {
            observedRouteId: newRouteId,
            previousPendingRouteId: oldRouteId,
            status: pending.status
        });
        return true;
    }

    if (!pending.snapshot) {
        pending.snapshot = incoming.snapshot;
        pending.source = incoming.source;
        pending.truncated = !!incoming.truncated;
        pending.fetchedAt = now;
        if (!transition.expectedNextRouteId) transition.expectedNextRouteId = newRouteId;
    } else {
        var merged = routeMergeSameRoute(pending, incoming);
        pending.snapshot = merged.snapshot;
        pending.source = merged.source;
        pending.truncated = merged.truncated;
        if (merged.fetchedAt != null) pending.fetchedAt = merged.fetchedAt;
        if (merged.source !== incoming.source && incoming.source !== pending.source) {
            // The longer validated stop list may come from another source.
            pending.fetchedAt = pending.fetchedAt || now;
        }
    }
    s.observation.changeCandidate = null;
    s.observation.changeCandidateSince = null;
    if (!transition.expectedNextRouteId && newRouteId) transition.expectedNextRouteId = newRouteId;
    pending.status = routeCacheStatus(s, transition, pending);
    if (oldStatus !== pending.status && pending.status === 'READY') {
        routeLogState(s, 'cache-ready', { reason: 'validated' });
    } else if (pending.status !== 'EMPTY' && pending.status !== oldStatus) {
        routeLogState(s, 'cache-status', {
            previousStatus: oldStatus,
            status: pending.status,
            reason: routeCachePartialReason(transition, pending),
            snapshotRouteId: pending.snapshot ? pending.snapshot.routeId : '',
            snapshotRouteNumber: pending.snapshot ? pending.snapshot.routeNumber : null,
            snapshotDestination: pending.snapshot ? pending.snapshot.destination : null,
            snapshotColor: pending.snapshot ? pending.snapshot.color : null
        });
    }
    return true;
}

function routePrefetchNextRoute(s, obs, now) {
    var transition = s.transition;
    if (!transition) return;
    // A hidden next route never builds the metadata that
    // routeCommitNextRoute requires (its stops carry no route), so the
    // handover is detected here from the raw next route id instead and the
    // service ends without waiting for a commit that would never happen.
    // The verdict is accumulated during the approach, but the display only
    // switches once the train has actually arrived, so a still-syncing
    // visible through-route cannot blank the service display early.
    // At a shared terminal platform MTR's ExtraData can already report the
    // upcoming route as thisRouteId while nextRouteId points one route
    // further.  Check both ids rather than assuming hidden is always next.
    var hiddenNextId = '';
    if (obs) {
        var visibilityIds = [];
        if (obs.rawNextRouteId && obs.rawNextRouteId !== transition.fromRouteId) {
            visibilityIds.push(obs.rawNextRouteId);
        }
        if (obs.rawThisRouteId && obs.rawThisRouteId !== transition.fromRouteId &&
            visibilityIds.indexOf(obs.rawThisRouteId) < 0) {
            visibilityIds.push(obs.rawThisRouteId);
        }
        var nextStops = visibilityIds.length ? routeEnsureNextStops(obs) : null;
        for (var vIdx = 0; vIdx < visibilityIds.length; vIdx++) {
            if (routeRouteVisibility(s, obs, visibilityIds[vIdx], nextStops, 'next', now) === 'hidden') {
                hiddenNextId = visibilityIds[vIdx];
                break;
            }
        }
    }
    // Depot entry can clear both IDs at the stop. Keep only a confirmed
    // handoff from this approach, never infer one from missing data alone.
    if (obs && (obs.rawThisRouteId || obs.rawNextRouteId)) {
        transition.confirmedHiddenId = hiddenNextId;
    } else if (obs && transition.arrived && obs.thisRouteIdKnown && obs.nextRouteIdKnown &&
        transition.confirmedHiddenId && !(s.pending && s.pending.snapshot)) {
        hiddenNextId = transition.confirmedHiddenId;
    }
    if (hiddenNextId && transition.arrived) {
        s.hiddenHandoff = { routeId: hiddenNextId, fromRouteId: transition.fromRouteId || '' };
        routeLogState(s, 'hidden-route', {
            hiddenRouteId: hiddenNextId,
            reason: 'next-route-hidden'
        });
        routeEnterOutOfService(s, obs, now, 'hidden-route');
        return;
    }
    if (!s.pending || s.pending.transitionId !== transition.id) {
        s.pending = {
            status: 'EMPTY',
            transitionId: transition.id,
            snapshot: null,
            source: null,
            fetchedAt: null,
            truncated: false
        };
    }

    var candidates = [];
    var nextCandidate = routeCandidateFromNext(obs, transition);
    if (nextCandidate) candidates.push(nextCandidate);
    var allCandidate = routeCandidateFromAll(s, obs, transition);
    if (allCandidate) candidates.push(allCandidate);
    var thisCandidate = routeCandidateFromThis(obs, transition);
    if (thisCandidate) candidates.push(thisCandidate);
    if (!candidates.length) {
        // Some JCM depots repeat the same route ID for a circular service and
        // do not expose a second stop-list copy.  MTR reporting nextRouteId ===
        // currentRouteId at the terminal identifies the next lap.
        var loopCandidate = routeCandidateFromLoop(s, obs, transition);
        if (loopCandidate) {
            candidates.push(loopCandidate);
            routeLogOnce(s, 'loop-candidate:' + transition.id, 'loop-candidate', {
                routeId: loopCandidate.snapshot.routeId,
                stationCount: loopCandidate.snapshot.stops.length
            });
        }
    }

    if (!candidates.length) {
        // A direct return to the depot has no hidden route ID, even on
        // approach. Require the actual end of the full itinerary, not just
        // a missing next-route cache during a through service.
        var last = obs.allStopsOk && obs.allStops && obs.allStops[obs.allStops.length - 1];
        var depotEvidence = transition.arrived && !transition.committed && !s.pending.snapshot &&
            obs.thisRouteIdKnown && !obs.rawThisRouteId && obs.nextRouteIdKnown && !obs.rawNextRouteId &&
            !obs.nextPlatformId && !obs.nextStationName && obs.stopsFullyFetched === true &&
            obs.nextStopsOk && obs.nextStops.length === 0 && last && !last.roundUpStop &&
            last.routeId === transition.fromRouteId && routeStopMatchesTerminal(last, transition.terminal) &&
            typeof last.distance === 'number' && last.distance >= 0 && typeof obs.railProgress === 'number' &&
            Math.abs(last.distance - obs.railProgress) <= ROUTE_CONFIG.stopToleranceM;
        if (!depotEvidence) {
            s.observation.depotSince = null;
            s.observation.depotTransitionId = 0;
        } else if (s.observation.depotTransitionId !== transition.id) {
            s.observation.depotSince = now;
            s.observation.depotTransitionId = transition.id;
        } else if (now - s.observation.depotSince >= ROUTE_CONFIG.depotEndHoldMs) {
            s.depotRouteId = transition.fromRouteId;
            routeEnterOutOfService(s, obs, now, 'end-of-itinerary');
            return;
        }
        routeLogOnce(s, 'no-candidates:' + transition.id, 'no-next-candidates', {
            stopsFullyFetched: obs.stopsFullyFetched,
            idsKnown: obs.thisRouteIdKnown && obs.nextRouteIdKnown,
            lastStation: last && last.name,
            lastRouteId: last && last.routeId,
            lastDistance: last && last.distance,
            lastRoundUp: !!(last && last.roundUpStop),
            nextStopsCount: obs.nextStops ? obs.nextStops.length : 0,
            thisStopsCount: obs.thisStops ? obs.thisStops.length : 0,
            allStopsCount: obs.allStops ? obs.allStops.length : 0,
            nextStopsOk: obs.nextStopsOk,
            thisStopsOk: obs.thisStopsOk,
            allStopsOk: obs.allStopsOk,
            nextMetaRouteName: routePairMeta(obs.nextMeta).meta.routeName,
            thisMetaRouteName: routePairMeta(obs.thisMeta).meta.routeName
        });
        return;
    }
    s.observation.depotSince = null;
    s.observation.depotTransitionId = 0;
    var chosen = routeChooseCandidate(s, transition, candidates, obs);
    if (!chosen || chosen.conflict || !chosen.candidate) {
        routeLogOnce(s, 'candidate-rejected:' + transition.id, 'next-candidate-rejected', {
            candidateCount: candidates.length,
            conflict: !!(chosen && chosen.conflict)
        });
        return;
    }
    routeAcceptPendingCandidate(s, transition, chosen.candidate, obs, now);
}

function routeTerminalStopFromActive(s) {
    if (!s.active || !s.active.stops || !s.active.stops.length) return null;
    var index = s.active.stops.length - 1;
    var stop = s.active.stops[index];
    if (!stop) return null;
    return {
        platformId: stop.platformId || '',
        stationName: stop.name || '',
        stopIndex: index,
        distance: typeof stop.distance === 'number' ? stop.distance : null,
        routeId: s.active.routeId
    };
}

function routeHasDirectionHistory(s) {
    return !!(s.observation.prevStopped || s.observation.prevDeparted ||
        s.observation.sawPriorStop || s.observation.sawMotion);
}

function routeCreateTransition(s, terminal, obs, now, directArrived, beforePhase) {
    s.sequence = (s.sequence || 0) + 1;
    var activeStop = s.active && s.active.stops && s.active.stops[terminal.stopIndex];
    var turnback = null;
    if (activeStop && activeStop.turnbackKnown) turnback = !!activeStop.turnbackPlatform;
    var historyReliable = !(directArrived && !routeHasDirectionHistory(s));
    var baseReversed = typeof obs.reversed === 'boolean' ? obs.reversed : null;
    // A base captured while JCM still reports the incoming route (or no
    // route at all) describes the incoming direction.  One captured after
    // JCM already switched to an outgoing route the script has not adopted
    // yet already describes the outgoing direction, so flipping it at
    // commit would restore the incoming direction; such bases are
    // provisional and may be reconciled from the live value at departure.
    var baseCapturedAfterSwitch = !!(obs && obs.rawThisRouteId && s.active && s.active.routeId &&
        obs.rawThisRouteId !== s.active.routeId);
    var baseReversedReliable = historyReliable && !baseCapturedAfterSwitch && baseReversed !== null;
    var transition = {
        id: s.sequence,
        fromRouteId: s.active ? s.active.routeId : '',
        expectedNextRouteId: null,
        terminal: terminal,
        departedPreviousStop: !!s.observation.prevDeparted || !!directArrived,
        arrived: false,
        committed: false,
        departed: false,
        turnback: turnback,
        baseReversed: baseReversed,
        baseReversedReliable: baseReversedReliable,
        targetReversed: null,
        createdAt: now,
        arrivedAt: null,
        committedAt: null,
        directionHistoryReliable: historyReliable
    };
    s.transition = transition;
    s.pending = {
        status: 'EMPTY',
        transitionId: transition.id,
        snapshot: null,
        source: null,
        fetchedAt: null,
        truncated: false
    };
    s.observation.changeCandidate = null;
    s.observation.changeCandidateSince = null;
    s.observation.departureSince = null;
    s.observation.contradictionId = null;
    s.observation.contradictionSince = null;
    s.observation.uncommittedRouteId = null;
    s.observation.uncommittedSince = null;
    s.observation.approachAbortSince = null;
    routeLogState(s, 'transition-created', {
        fromPhase: beforePhase || s.phase,
        toPhase: directArrived ? 'TERMINAL' : 'APPROACHING',
        terminalPlatformId: terminal.platformId,
        terminalStation: terminal.stationName,
        terminalDistance: terminal.distance,
        departedPreviousStop: transition.departedPreviousStop
    });
    return transition;
}

// JCM's per-stop turnback flag depends on the vehicle path captured when
// stop data was requested, so after a reload it can read false at a genuine
// turnback terminal.  The stop sequence is timing-independent evidence:
// when the outgoing route's stops run back along the incoming stops (in
// reverse order), it is going back the way it came.  Only the immediate
// predecessor needs not match: a skip pattern can differ between the
// directions, so the first outgoing stops may serve stations the incoming
// route skipped before reaching a shared one.
function routeTurnbackFromStopSequence(s, transition) {
    if (!s.active || !s.pending || !s.pending.snapshot) return null;
    var stops = s.active.stops;
    var index = transition.terminal.stopIndex;
    if (!stops || index <= 0 || index >= stops.length) return null;
    var pendingStops = s.pending.snapshot.stops;
    if (!pendingStops || pendingStops.length < 2) return null;
    var first = pendingStops[0];
    if (!first || !first.name || !routeSameStation(first.name, transition.terminal.stationName)) return null;
    var matched = false;
    var lastMatchedIndex = index;
    for (var j = 1; j < pendingStops.length; j++) {
        var outgoing = pendingStops[j];
        if (!outgoing || !outgoing.name) continue;
        var foundHere = false;
        for (var k = lastMatchedIndex - 1; k >= 0; k--) {
            var incoming = stops[k];
            if (!incoming || !incoming.name) continue;
            if (!routeSameStation(outgoing.name, incoming.name)) continue;
            lastMatchedIndex = k;
            matched = true;
            foundHere = true;
            break;
        }
        // An outgoing stop that only matches at or above the last matched
        // incoming index runs forward along the incoming route, not back.
        if (!foundHere) {
            for (var m = index - 1; m >= lastMatchedIndex; m--) {
                var forward = stops[m];
                if (forward && forward.name && routeSameStation(outgoing.name, forward.name)) return false;
            }
        }
    }
    return matched;
}

function routeDetermineTurnback(s, obs, transition) {
    if (!transition) return null;
    if (transition.turnback === true) return true;
    if (routeTurnbackFromStopSequence(s, transition) === true) {
        transition.turnback = true;
        return true;
    }
    if (transition.turnback !== null) return transition.turnback;
    var value = null;
    var activeStop = s.active && s.active.stops && s.active.stops[transition.terminal.stopIndex];
    if (activeStop && activeStop.turnbackKnown) {
        value = !!activeStop.turnbackPlatform;
    }
    var allStops = value === null ? routeEnsureAllStops(obs) : null;
    if (value === null && allStops && allStops.length) {
        var found = [];
        for (var i = 0; i < allStops.length; i++) {
            var stop = allStops[i];
            if (!stop || !stop.turnbackKnown) continue;
            if (transition.terminal.routeId && stop.routeId && stop.routeId !== transition.terminal.routeId) continue;
            if (transition.terminal.platformId && stop.platformId !== transition.terminal.platformId) continue;
            if (!routeSameStation(stop.name, transition.terminal.stationName)) continue;
            found.push(!!stop.turnbackPlatform);
        }
        if (found.length) {
            var first = found[0];
            var same = true;
            for (var j = 1; j < found.length; j++) {
                if (found[j] !== first) same = false;
            }
            if (same) value = first;
        }
    }
    if (value === null && s.pending && s.pending.snapshot && s.pending.snapshot.stops &&
        s.pending.snapshot.stops.length) {
        // The prefetch candidate's first stop is the same physical platform.
        // Its turnback flag can decide when the active terminal stop was
        // synthesized (flag discarded) and ALL stops are unavailable.
        var pendingFirst = s.pending.snapshot.stops[0];
        if (pendingFirst && pendingFirst.turnbackKnown &&
            routeSameStation(pendingFirst.name, transition.terminal.stationName) &&
            (!transition.terminal.platformId || !pendingFirst.platformId ||
             pendingFirst.platformId === transition.terminal.platformId)) {
            value = !!pendingFirst.turnbackPlatform;
        }
    }
    if (value !== null) {
        transition.turnback = value;
    }
    return value;
}

function routeHasDwellEvidence(obs) {
    return (obs.doorValue !== null && obs.doorValue > 0) ||
        obs.doorOpening === true ||
        (obs.dwell !== null && obs.dwell > 0);
}

function routeFindIndexByPlatform(stops, platformId, stationName, hint) {
    if (!platformId) return -1;
    var matches = [];
    var fallback = [];
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop || stop.platformId !== platformId) continue;
        fallback.push(i);
        if (stationName && stop.name && routeSameStation(stop.name, stationName)) matches.push(i);
        else if (!stationName || !stop.name) matches.push(i);
    }
    if (!matches.length) matches = fallback;
    if (!matches.length) return -1;
    if (matches.length === 1) return matches[0];
    if (hint >= 0 && hint < stops.length) {
        var best = matches[0];
        var bestDistance = Math.abs(best - hint);
        for (var m = 1; m < matches.length; m++) {
            var d = Math.abs(matches[m] - hint);
            if (d < bestDistance) {
                best = matches[m];
                bestDistance = d;
            }
        }
        return best;
    }
    return -1;
}

function routeFindIndexByStation(stops, currentName, nextName, hint) {
    if (!currentName) return -1;
    var matches = [];
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop || !routeSameStation(stop.name, currentName)) continue;
        var score = 0;
        if (nextName && i + 1 < stops.length && stops[i + 1] && routeSameStation(stops[i + 1].name, nextName)) score += 10;
        if (hint >= 0) score -= Math.min(5, Math.abs(i - hint)) * 0.1;
        matches.push({ index: i, score: score });
    }
    if (!matches.length) return -1;
    var best = matches[0];
    var tied = false;
    for (var m = 1; m < matches.length; m++) {
        if (matches[m].score > best.score) {
            best = matches[m];
            tied = false;
        } else if (matches[m].score === best.score) {
            tied = true;
        }
    }
    if (tied) return -1;
    return best.index;
}

function routeFindIndexByRail(stops, rail, hint) {
    if (rail === null || typeof rail !== 'number' || rail < 0) return -1;
    var matches = [];
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (!stop || stop.distance === null || typeof stop.distance !== 'number' || stop.distance < 0) continue;
        if (Math.abs(stop.distance - rail) <= ROUTE_CONFIG.stopToleranceM) matches.push(i);
    }
    if (!matches.length) return -1;
    if (matches.length === 1) return matches[0];
    if (hint >= 0 && hint < stops.length) {
        var best = matches[0];
        var bestDistance = Math.abs(best - hint);
        for (var m = 1; m < matches.length; m++) {
            var d = Math.abs(matches[m] - hint);
            if (d < bestDistance) {
                best = matches[m];
                bestDistance = d;
            }
        }
        return best;
    }
    return -1;
}

function routeAnalyzePosition(s, obs) {
    var result = {
        observedIndex: -1,
        platformIndex: -1,
        stationIndex: -1,
        railIndex: -1,
        stoppedIndex: -1,
        stopped: false,
        atRest: false,
        moving: false,
        dwellEvidence: routeHasDwellEvidence(obs)
    };
    if (!s.active || !s.active.stops || !s.active.stops.length) return result;
    var stops = s.active.stops;
    var hint = s.progress && typeof s.progress.stopIndex === 'number' ? s.progress.stopIndex : 0;
    var speedKnown = typeof obs.speed === 'number';
    result.atRest = speedKnown && Math.abs(obs.speed) <= ROUTE_CONFIG.stopSpeedMs;
    result.moving = speedKnown && obs.speed > ROUTE_CONFIG.stopSpeedMs;
    result.platformIndex = routeFindIndexByPlatform(stops, obs.thisPlatformId, obs.thisStationName, hint);
    result.stationIndex = routeFindIndexByStation(stops, obs.thisStationName, obs.nextStationName, hint);
    result.railIndex = routeFindIndexByRail(stops, obs.railProgress, hint);
    if (result.platformIndex >= 0) result.observedIndex = result.platformIndex;
    else if (result.stationIndex >= 0) result.observedIndex = result.stationIndex;
    else if (result.railIndex >= 0) result.observedIndex = result.railIndex;

    if (result.atRest) {
        if (result.platformIndex >= 0) {
            result.stoppedIndex = result.platformIndex;
        } else if (result.railIndex >= 0) {
            result.stoppedIndex = result.railIndex;
        } else if (result.stationIndex >= 0 && result.dwellEvidence) {
            result.stoppedIndex = result.stationIndex;
        }
    }
    result.stopped = result.stoppedIndex >= 0;
    return result;
}

function routeUpdateProgress(s, obs, position, now) {
    if (!s.active || !s.active.stops || !s.active.stops.length) return;
    if (s.transition && s.transition.committed) return;
    var stops = s.active.stops;
    var n = stops.length;
    if (position.stopped && position.stoppedIndex >= 0) {
        var index = Math.max(0, Math.min(n - 1, position.stoppedIndex));
        var previousIndex = s.progress.stopIndex;
        s.progress.stopIndex = index;
        s.progress.stopped = true;
        s.progress.mapStartIndex = Math.min(index, Math.max(0, n - 6));
        if (index !== previousIndex) {
            routeLogState(s, 'progress-updated', {
                previousStopIndex: previousIndex,
                stopIndex: index,
                mapStartIndex: s.progress.mapStartIndex,
                stationName: stops[index] ? stops[index].name : ''
            });
        }
        if (index === n - 2) {
            s.observation.prevStopped = true;
            s.observation.prevDeparted = false;
        } else if (index < n - 2) {
            s.observation.prevStopped = false;
            s.observation.prevDeparted = false;
        }
    } else {
        if (s.observation.prevStopped && s.progress.stopIndex === n - 2 && position.moving) {
            s.observation.prevDeparted = true;
        }
        if (position.observedIndex >= n - 1 && position.moving) {
            s.observation.prevDeparted = true;
        }
        if (position.moving) s.progress.stopped = false;
        // When speed/location observation is missing, preserve the last
        // confirmed stop state instead of treating observation loss as departure.
    }
}

function routeIsArrivalEvidence(s, obs, terminal, position) {
    if (!terminal || obs.speed === null || Math.abs(obs.speed) > ROUTE_CONFIG.stopSpeedMs) return false;
    var platformKnown = !!terminal.platformId;
    var platformMatch = platformKnown && !!obs.thisPlatformId && obs.thisPlatformId === terminal.platformId;
    var platformMismatch = platformKnown && !!obs.thisPlatformId && obs.thisPlatformId !== terminal.platformId;
    if (platformMismatch) return false;
    var stationMatch = !!obs.thisStationName && routeSameStation(obs.thisStationName, terminal.stationName);
    var railAtTerminal = position && position.railIndex === terminal.stopIndex;
    var indexMatch = position && position.observedIndex === terminal.stopIndex && platformKnown && !obs.thisPlatformId;
    var locationMatch = platformMatch || (stationMatch && (!platformKnown || !obs.thisPlatformId)) || railAtTerminal || indexMatch;
    if (!locationMatch) return false;

    // Assumption inherited from JCM 2.2 usage: active-route stop distances and
    // getRailProgress() share a coordinate system.  This must be verified in
    // the real game; unavailable values remain null/-1 and never confirm arrival.
    var distanceKnown = typeof terminal.distance === 'number' && terminal.distance >= 0 &&
        typeof obs.railProgress === 'number' && obs.railProgress >= 0;
    var distanceMatch = distanceKnown &&
        Math.abs(terminal.distance - obs.railProgress) <= ROUTE_CONFIG.stopToleranceM;
    if (distanceKnown && distanceMatch) return true;
    var stoppedBeforeTerminal = position && position.stopped && position.stoppedIndex >= 0 &&
        position.stoppedIndex < terminal.stopIndex;
    if (stoppedBeforeTerminal) return false;
    if (routeHasDwellEvidence(obs)) return true;
    // When JCM stop distances and railProgress use different offsets, require
    // multiple independent location signals instead of trusting one alone.
    if (platformMatch && stationMatch) return true;
    // Reload while stopped at the terminal: a confirmed stop at the terminal
    // index (derived from the platform or rail position) plus a matching
    // platform/station observation is two independent signals even when
    // dwell counters and the other name source are not populated yet.
    if (position && position.stopped && position.stoppedIndex === terminal.stopIndex &&
        (platformMatch || stationMatch)) return true;
    return false;
}

function routeDetectArrival(s, obs, now) {
    var transition = s.transition;
    if (!transition) return false;
    if (transition.arrived) return true;
    var position = s.observation.lastPosition || routeAnalyzePosition(s, obs);
    if (!routeIsArrivalEvidence(s, obs, transition.terminal, position)) return false;

    var fromPhase = s.phase;
    transition.arrived = true;
    transition.arrivedAt = now;
    s.phase = 'TERMINAL';
    s.progress.stopIndex = transition.terminal.stopIndex;
    s.progress.stopped = true;
    if (s.active && s.active.stops) {
        s.progress.mapStartIndex = Math.min(s.progress.stopIndex, Math.max(0, s.active.stops.length - 6));
    }
    routeDetermineTurnback(s, obs, transition);
    routeLogState(s, 'arrived', {
        fromPhase: fromPhase,
        toPhase: 'TERMINAL',
        reason: 'terminal-stop-confirmed',
        terminalPlatformId: transition.terminal.platformId,
        railProgress: obs.railProgress,
        speed: obs.speed,
        dwell: obs.dwell,
        doorValue: obs.doorValue,
        doorOpening: obs.doorOpening
    });
    return true;
}

function routeCommitNextRoute(s, obs, now) {
    var t = s.transition;
    var p = s.pending;
    if (s.phase !== 'TERMINAL' || !t || !t.arrived || t.committed) return false;
    if (!p || p.status !== 'READY' || p.transitionId !== t.id) {
        routeLogOnce(s, 'commit-hold:' + t.id + ':cache-not-ready', 'commit-hold', {
            reason: 'cache-not-ready'
        });
        return false;
    }
    if (s.observation.changeCandidate && p.snapshot &&
        s.observation.changeCandidate !== p.snapshot.routeId) {
        routeLogOnce(s, 'commit-hold:' + t.id + ':pending-change-unconfirmed', 'commit-hold', {
            reason: 'pending-change-unconfirmed'
        });
        return false;
    }
    if (t.turnback === null || t.baseReversed === null) {
        var holdReason = t.turnback === null ? 'turnback-unknown' : 'base-reversed-unknown';
        routeLogOnce(s, 'commit-hold:' + t.id + ':' + holdReason, 'commit-hold', {
            reason: holdReason
        });
        return false;
    }
    if (!routeValidateConnection(t, p.snapshot, p.source)) {
        routeLogOnce(s, 'commit-hold:' + t.id + ':connection-invalid', 'commit-hold', {
            reason: 'connection-invalid'
        });
        return false;
    }

    routeLogOnce(s, 'turnback-detail:' + t.id, 'turnback-detail', {
        incomingRouteId: s.active ? s.active.routeId : '',
        incomingRouteName: s.active ? s.active.routeName : '',
        incomingDestination: s.active ? s.active.destination : '',
        pendingRouteName: p.snapshot.routeName,
        pendingDestination: p.snapshot.destination,
        sequenceTurnback: routeTurnbackFromStopSequence(s, t),
        incomingStops: routeFormatStopListForLog(s.active ? s.active.stops : null),
        pendingStops: routeFormatStopListForLog(p.snapshot.stops)
    });
    s.active = p.snapshot;
    // A hidden next route is switched to exactly like any other next route, but
    // the switch ends the service instead of starting a normal run, so the car
    // shows 回送 from the moment MTR hands over the route.
    var commitStops = obs && p.snapshot.routeId === obs.rawThisRouteId ? routeEnsureThisStops(obs) :
        (obs && p.snapshot.routeId === obs.rawNextRouteId ? routeEnsureNextStops(obs) : null);
    if (routeIsHiddenVerdict(s, obs, p.snapshot.routeId, commitStops,
        p.snapshot.routeId === (obs && obs.rawThisRouteId) ? 'this' : 'next', now)) {
        s.hiddenHandoff = { routeId: p.snapshot.routeId, fromRouteId: t.fromRouteId || '' };
        routeLogState(s, 'hidden-route', {
            committedStatus: p.status,
            cacheSource: p.source || '',
            hiddenRouteId: p.snapshot.routeId,
            reason: 'next-route-hidden'
        });
        routeEnterOutOfService(s, obs, now, 'hidden-route');
        return true;
    }
    s.progress.stopIndex = 0;
    s.progress.mapStartIndex = 0;
    s.progress.stopped = true;
    t.targetReversed = t.turnback ? !t.baseReversed : t.baseReversed;
    t.committed = true;
    t.committedAt = now;
    routeLogState(s, 'committed', {
        committedStatus: p.status,
        cacheSource: p.source || '',
        stationCount: p.snapshot.stops.length,
        reason: t.turnback ? 'turnback' : 'through'
    });
    return true;
}

function routeSyncCommittedDirection(s, obs) {
    var transition = s.transition;
    if (!transition || !transition.committed) return;
    if (typeof transition.targetReversed !== 'boolean' || typeof obs.reversed !== 'boolean') return;
    if (transition.targetReversed === obs.reversed) return;
    // A base captured before JCM switched routes makes the committed
    // target trustworthy: a still-lagging isReversed at departure must not
    // undo it.  Only once the train is confirmed past the terminal stop on
    // the new route may the live value correct a wrong turnback verdict.
    // Provisional bases (reload/direct arrival) reconcile as soon as JCM
    // reports the committed route, as before.
    if (transition.baseReversedReliable === true &&
        !routeHasProgressBeyondTerminal(s.active, obs)) return;
    // JCM isReversed lags the internal route switch around departure, so
    // following it immediately would undo a correct turnback flip (the
    // display reverts as soon as the train departs).  Only reconcile once
    // the observed this-route data proves JCM has actually switched to the
    // committed route; then the live value is the new route's direction
    // and also corrects a provisional target captured at reload.
    if (!obs.rawThisRouteId || !s.active || obs.rawThisRouteId !== s.active.routeId) return;
    var thisStops = routeEnsureThisStops(obs);
    if (!routeStopsPrefixMatches(s.active.stops, thisStops)) return;
    if (transition.fromRouteId === s.active.routeId &&
        !routeHasProgressBeyondTerminal(s.active, obs)) return;
    transition.targetReversed = obs.reversed;
    routeLogState(s, 'turnback-direction-reconciled', {
        targetReversed: transition.targetReversed
    });
}

function routeDetectDeparture(s, obs, now) {
    var transition = s.transition;
    if (!transition || transition.departed || !transition.arrived) return false;
    if (s.phase !== 'TERMINAL') return false;
    var moving = obs.speed !== null && obs.speed > ROUTE_CONFIG.departureSpeedMs;
    if (!moving) {
        s.observation.departureSince = null;
        return false;
    }
    routeSyncCommittedDirection(s, obs);
    var movedAway = false;
    if (transition.terminal.distance !== null && obs.railProgress !== null) {
        movedAway = Math.abs(transition.terminal.distance - obs.railProgress) > ROUTE_CONFIG.departureMoveM;
    }
    var platformChanged = !!transition.terminal.platformId && !!obs.thisPlatformId &&
        obs.thisPlatformId !== transition.terminal.platformId;
    var stationChanged = !!obs.thisStationName &&
        !routeSameStation(obs.thisStationName, transition.terminal.stationName);
    var movedEvidence = movedAway || platformChanged || stationChanged;
    var speedOnly = !movedEvidence && obs.speed !== null && obs.speed > 1.0;
    if (!movedEvidence && !speedOnly) {
        s.observation.departureSince = null;
        return false;
    }
    if (s.observation.departureSince === null) {
        s.observation.departureSince = now;
        return false;
    }
    var hold = movedEvidence ? ROUTE_CONFIG.departureHoldMs : 300;
    if (now - s.observation.departureSince < hold) return false;

    var fromPhase = s.phase;
    transition.departed = true;
    s.phase = 'DEPARTING';
    s.progress.stopped = false;
    s.observation.departureSince = null;
    routeLogState(s, 'departed', {
        fromPhase: fromPhase,
        toPhase: 'DEPARTING',
        reason: movedAway ? 'moved-away' : platformChanged ? 'platform-changed' :
            stationChanged ? 'station-changed' : 'speed-sustained',
        railProgress: obs.railProgress,
        speed: obs.speed
    });
    return true;
}

function routeFindProgressIndex(snapshot, obs, hint) {
    if (!snapshot || !snapshot.stops || !snapshot.stops.length) return 0;
    var stops = snapshot.stops;
    var startHint = typeof hint === 'number' ? hint : 0;
    var index = routeFindIndexByPlatform(stops, obs.thisPlatformId, obs.thisStationName, startHint);
    if (index >= 0) return index;
    index = routeFindIndexByStation(stops, obs.thisStationName, obs.nextStationName, startHint);
    if (index >= 0) return index;
    return 0;
}

function routeStopsPrefixMatches(activeStops, observedStops) {
    if (!activeStops || !observedStops || observedStops.length < 2 || activeStops.length < 2) return false;
    // JCM this-route lists and ALL-derived snapshots can legitimately differ
    // in total length (truncated tails, remaining-stop lists).  Confirmation
    // only needs the overlapping prefix to agree stop by stop.
    var count = Math.min(activeStops.length, observedStops.length);
    for (var i = 0; i < count; i++) {
        var a = activeStops[i], b = observedStops[i];
        if (!a || !b) return false;
        // A missing stop route id is unknown metadata, not a different
        // route; station order is the confirmation evidence here.
        if (b.routeId && a.routeId && b.routeId !== a.routeId) return false;
        // The shared boundary platform can legitimately differ between a
        // prefetch snapshot and JCM's this-route list (see
        // routeValidateConnection), so only later platform ids must agree.
        if (i > 0 && b.platformId && a.platformId && b.platformId !== a.platformId) return false;
        if (!routeSameStation(a.name, b.name)) return false;
    }
    return true;
}

function routeReleaseTransition(s, reason, now, fromPhase) {
    var oldId = s.transition ? s.transition.id : 0;
    s.transition = null;
    s.pending = null;
    s.observation.changeCandidate = null;
    s.observation.changeCandidateSince = null;
    s.observation.departureSince = null;
    s.observation.contradictionId = null;
    s.observation.contradictionSince = null;
    s.observation.uncommittedRouteId = null;
    s.observation.uncommittedSince = null;
    s.observation.approachAbortSince = null;
    s.observation.prevStopped = false;
    s.observation.prevDeparted = false;
    routeLogState(s, 'transition-released', {
        transitionId: oldId,
        releasedTransitionId: oldId,
        fromPhase: fromPhase || '',
        toPhase: s.phase,
        reason: reason,
        time: now
    });
}

function routeFinishHandoff(s, snapshot, obs, now, reason) {
    // Recovery/contradiction handoffs adopt the live route directly; never
    // resurrect a confirmed hidden route as a normal service through them.
    if (routeIsHiddenVerdict(s, obs, obs && obs.rawThisRouteId ? obs.rawThisRouteId : snapshot.routeId,
        routeEnsureThisStops(obs), 'this', now)) {
        s.hiddenHandoff = {
            routeId: obs && obs.rawThisRouteId ? obs.rawThisRouteId : snapshot.routeId,
            fromRouteId: s.transition ? s.transition.fromRouteId || '' : ''
        };
        routeLogState(s, 'hidden-route', { reason: 'handoff-hidden-route' });
        routeEnterOutOfService(s, obs, now, 'hidden-route');
        return;
    }
    var fromPhase = s.phase;
    var index = routeFindProgressIndex(snapshot, obs, 0);
    s.active = snapshot;
    s.phase = 'RUNNING';
    s.progress.stopIndex = index;
    s.progress.mapStartIndex = Math.min(index, Math.max(0, snapshot.stops.length - 6));
    s.progress.stopped = false;
    s.observation.sawPriorStop = false;
    s.observation.sawMotion = false;
    routeReleaseTransition(s, reason, now, fromPhase);
}

function routeHasProgressBeyondTerminal(snapshot, obs) {
    if (!snapshot || !snapshot.stops || snapshot.stops.length < 2) return false;
    for (var i = 1; i < snapshot.stops.length; i++) {
        var stop = snapshot.stops[i];
        if (!stop) continue;
        if (obs.thisPlatformId && stop.platformId && obs.thisPlatformId === stop.platformId) {
            if (!(snapshot.stops[0] && snapshot.stops[0].platformId === obs.thisPlatformId)) return true;
        }
        if (obs.thisStationName && routeSameStation(obs.thisStationName, stop.name) &&
            !(snapshot.stops[0] && routeSameStation(obs.thisStationName, snapshot.stops[0].name))) {
            return true;
        }
    }
    return false;
}

function routeCanReleaseTransition(s, obs, transition) {
    if (!transition || !transition.committed || !transition.departed) return false;
    if (s.phase !== 'DEPARTING' || !s.active) return false;
    if (!obs.rawThisRouteId || obs.rawThisRouteId !== s.active.routeId) return false;
    if (typeof obs.reversed !== 'boolean') return false;
    if (typeof transition.targetReversed !== 'boolean' || obs.reversed !== transition.targetReversed) return false;
    var thisStops = routeEnsureThisStops(obs);
    if (!routeStopsPrefixMatches(s.active.stops, thisStops)) return false;
    if (transition.fromRouteId === s.active.routeId) {
        if (!routeHasProgressBeyondTerminal(s.active, obs)) return false;
    }
    return true;
}

function routeBuildSnapshotFromStopList(obs, routeId, stops, requireMetadata) {
    if (!stops || stops.length < 2) return null;
    if (!routeId) {
        for (var i = 0; i < stops.length; i++) {
            var stop = stops[i];
            if (stop && stop.routeId) {
                if (!routeId) routeId = stop.routeId;
                else if (routeId !== stop.routeId) return null;
            }
        }
    }
    if (!routeId) return null;
    for (var j = 0; j < stops.length; j++) {
        var item = stops[j];
        if (!item || !item.name) return null;
        if (item.routeId && item.routeId !== routeId) return null;
        if (item.platformId && item.platformId === '0') return null;
    }
    var meta = routeMetaFor(obs, routeId, stops, 'THIS');
    var snapshot = routeMakeSnapshot(routeId, routeCloneStops(stops, routeId), meta.meta);
    if (requireMetadata && !routeMetadataReady(snapshot)) return null;
    return snapshot;
}

function routeBuildSnapshotFromThis(obs, requireMetadata) {
    return routeBuildSnapshotFromStopList(obs, obs.rawThisRouteId,
        routeEnsureThisStops(obs), requireMetadata);
}

function routeBuildStartSnapshot(obs) {
    var snapshot = routeBuildSnapshotFromThis(obs, false);
    if (snapshot) return snapshot;
    // At a terminal/chunk reload JCM can advance rawThisRouteId to the outgoing
    // route while getThisRouteStops still holds the incoming route.  Start from
    // that lagging list so the normal arrival/turnback commit can take over.
    var thisStops = routeEnsureThisStops(obs);
    if (thisStops && thisStops.length >= 2) {
        var routeId = '';
        for (var i = 0; i < thisStops.length; i++) {
            var stop = thisStops[i];
            if (stop && stop.routeId) {
                if (!routeId) routeId = stop.routeId;
                else if (routeId !== stop.routeId) return null;
            }
        }
        if (routeId && !(obs.rawThisRouteId && routeId === obs.rawThisRouteId)) {
            var recovered = routeBuildSnapshotFromStopList(obs, routeId, thisStops, false);
            if (recovered) return recovered;
        }
    }
    // If the lagging list is unavailable at a stop, ALL can still provide the
    // incoming terminal boundary stop so the normal next-route commit can run.
    if (!obs.rawThisRouteId || obs.speed === null ||
        Math.abs(obs.speed) > ROUTE_CONFIG.stopSpeedMs) return null;
    if (!obs.thisPlatformId && !obs.thisStationName) return null;
    var all = routeEnsureAllStops(obs);
    if (!all || !all.length) return null;
    var terminal = {
        platformId: obs.thisPlatformId || '',
        stationName: obs.thisStationName || ''
    };
    for (var k = 0; k < all.length; k++) {
        var boundaryStop = all[k];
        if (!boundaryStop || !boundaryStop.routeId) continue;
        if (terminal.platformId) {
            if (!boundaryStop.platformId || boundaryStop.platformId !== terminal.platformId) continue;
        } else if (!terminal.stationName || !routeSameStation(boundaryStop.name, terminal.stationName)) {
            continue;
        }
        var boundary = routeAnalyzeAllBoundary(all, k, terminal, boundaryStop.routeId);
        if (!boundary || boundary.nextId !== obs.rawThisRouteId) continue;
        var boundaryStops = [routeCloneStop(boundaryStop, boundaryStop.routeId, false)];
        var boundaryMeta = routeMetaFor(obs, boundaryStop.routeId, boundaryStops, 'THIS');
        return routeMakeSnapshot(boundaryStop.routeId, boundaryStops, boundaryMeta.meta);
    }
    return null;
}

function routeMergeActiveFromObservation(s, obs) {
    if (!s.active) return;
    var rawMatches = !!obs.rawThisRouteId && obs.rawThisRouteId === s.active.routeId;
    if (rawMatches) {
        var thisStops = routeEnsureThisStops(obs);
        if (thisStops && thisStops.length >= 2) {
            var valid = true;
            for (var i = 0; i < thisStops.length; i++) {
                var stop = thisStops[i];
                if (!stop || !stop.name) { valid = false; break; }
                if (stop.routeId && stop.routeId !== s.active.routeId) { valid = false; break; }
            }
            if (valid && routeStopsCompatible(s.active.stops, thisStops) &&
                thisStops.length >= s.active.stops.length) {
                s.active.stops = routeCloneStops(thisStops, s.active.routeId);
            }
        }
    }
    // Live current-route metadata (especially custom destinations) changes as
    // MTR/JCM advances the platform index.  Update it only from getThisRoute*
    // while the raw route ID matches; an empty/missing temporary value must not
    // overwrite the last known destination, route number or route name.
    if (rawMatches && obs.thisMeta) {
        var liveMeta = routePairMeta(obs.thisMeta).meta;
        if (liveMeta.routeNumber) s.active.routeNumber = liveMeta.routeNumber;
        if (liveMeta.routeName) s.active.routeName = liveMeta.routeName;
        if (liveMeta.destination !== null) s.active.destination = liveMeta.destination;
        if (liveMeta.color !== null) s.active.color = liveMeta.color;
    }
    // Before JCM has synced the raw route ID, the observed stop metadata can
    // still complete a missing route number when it matches this stop list.
    var meta = routeMetaFor(obs, s.active.routeId, s.active.stops, 'THIS');
    routeMetaFillMissing(s.active, 'routeNumber', meta.meta.routeNumber);
    routeMetaFillMissing(s.active, 'routeName', meta.meta.routeName);
    routeMetaFillMissing(s.active, 'destination', meta.meta.destination);
    routeMetaFillMissing(s.active, 'color', meta.meta.color);
}

function routeShouldStartApproach(s, obs, position) {
    if (!s.active || !s.active.stops || s.active.stops.length < 2) return false;
    var terminal = routeTerminalStopFromActive(s);
    if (!terminal || !terminal.stationName) return false;
    var n = s.active.stops.length;
    if (position.stopped && position.stoppedIndex >= 0 && position.stoppedIndex < n - 1) return false;

    var currentPlatformTerminal = terminal.platformId && obs.thisPlatformId &&
        obs.thisPlatformId === terminal.platformId;
    var currentStationTerminal = !!obs.thisStationName &&
        routeSameStation(obs.thisStationName, terminal.stationName);
    if (position.stopped && position.stoppedIndex === n - 1) return true;
    if (currentPlatformTerminal || currentStationTerminal) return true;

    var departed = s.observation.prevDeparted ||
        (s.progress.stopIndex >= n - 2 && position.moving) ||
        position.observedIndex >= n - 1;
    var distanceKnown = terminal.distance !== null && obs.railProgress !== null;
    var distanceNear = distanceKnown &&
        (terminal.distance - obs.railProgress) <= ROUTE_CONFIG.approachDistanceM &&
        (terminal.distance - obs.railProgress) >= -ROUTE_CONFIG.stopToleranceM;
    if (distanceNear && !(position.stopped && position.stoppedIndex < n - 1)) return true;
    // When stop distances are unavailable, use terminal home / station progress.
    if (!distanceKnown && departed && obs.nextStationName &&
        routeSameStation(obs.nextStationName, terminal.stationName)) return true;
    return false;
}

function routeAbortApproachIfNeeded(s, obs, now) {
    var transition = s.transition;
    if (!transition || transition.arrived) {
        s.observation.approachAbortSince = null;
        return false;
    }
    var far = false;
    if (transition.terminal.distance !== null && obs.railProgress !== null) {
        far = (transition.terminal.distance - obs.railProgress) >
            ROUTE_CONFIG.approachDistanceM + 100;
    }
    var position = s.observation.lastPosition;
    var leftTerminalSegment = false;
    if (!far && position && position.stopped && position.stoppedIndex >= 0 &&
        position.stoppedIndex < transition.terminal.stopIndex - 1) {
        leftTerminalSegment = true;
    }
    if (!far && !leftTerminalSegment &&
        (transition.terminal.distance === null || obs.railProgress === null) &&
        position && position.observedIndex >= 0 &&
        position.observedIndex < transition.terminal.stopIndex - 1) {
        leftTerminalSegment = true;
    }
    if (!far && !leftTerminalSegment) {
        s.observation.approachAbortSince = null;
        return false;
    }
    if (s.observation.approachAbortSince === null) {
        s.observation.approachAbortSince = now;
        return false;
    }
    if (now - s.observation.approachAbortSince < ROUTE_CONFIG.approachAbortHoldMs) return false;
    var fromPhase = s.phase;
    s.phase = 'RUNNING';
    routeReleaseTransition(s, 'approach-aborted', now, fromPhase);
    return true;
}

function routeIsOutOfServiceEvidence(s, obs) {
    if (obs.onRoute === false) return true;
    if (obs.onRoute === true) {
        if (s.transition) return false;
        if (s.phase === 'TERMINAL') return false;
        // Only confirmed zero/empty values count; getter failures are unknown
        // observations and must not be treated as service termination.
        if (obs.thisRouteIdKnown && !obs.rawThisRouteId &&
            obs.nextRouteIdKnown && !obs.rawNextRouteId &&
            obs.thisPlatformKnown && !obs.thisPlatformId &&
            obs.thisStationKnown && !obs.thisStationName) {
            routeEnsureThisStops(obs, true);
            if (obs.thisStopsOk && (!obs.thisStops || obs.thisStops.length === 0)) {
                return true;
            }
        }
    }
    return false;
}

function routeEnterOutOfService(s, obs, now, reason) {
    var oldPhase = s.phase;
    var oldId = s.transition ? s.transition.id : 0;
    s.phase = 'OUT_OF_SERVICE';
    s.active = null;
    s.pending = null;
    s.transition = null;
    s.progress = { stopIndex: 0, mapStartIndex: 0, stopped: false };
    s.observation.prevStopped = false;
    s.observation.prevDeparted = false;
    s.observation.sawPriorStop = false;
    s.observation.sawMotion = false;
    s.observation.departureSince = null;
    s.observation.changeCandidate = null;
    s.observation.changeCandidateSince = null;
    s.observation.contradictionId = null;
    s.observation.contradictionSince = null;
    s.observation.uncommittedRouteId = null;
    s.observation.uncommittedSince = null;
    s.observation.approachAbortSince = null;
    s.observation.depotSince = null;
    s.observation.depotTransitionId = 0;
    routeLogState(s, 'out-of-service', {
        transitionId: oldId,
        fromPhase: oldPhase,
        toPhase: 'OUT_OF_SERVICE',
        releasedTransitionId: oldId,
        reason: reason || 'service-ended',
        rawThisRouteId: obs.rawThisRouteId
    });
    if (oldId) {
        routeLog(s, 'cache-released', {
            transitionId: oldId,
            reason: reason || 'service-ended',
            phase: 'OUT_OF_SERVICE'
        });
    }
}

// JCM 2.2.5 getThisRouteStops() maps the next stop index to a route's stop
// list.  At a shared terminal platform that follows a hidden route, the raw
// ExtraData route id can already be the visible outgoing route while the
// stop list still belongs to the hidden incoming route (all stops have
// route == null).  Adopting that mismatch starts RUNNING with the wrong
// stops and the incoming direction before departure.  When all passed stops
// are route-less but allStops resolves this route as visible, wait for the
// stop list to catch up.
// Rebuild a visible route's start snapshot from the complete stop list when
// getThisRouteStops() is still returning the preceding hidden route's stops.
// The shared boundary stop of the visible route may live in the previous
// stop's roundUpStop rather than in allStops itself.
function routeBuildStartSnapshotFromAllStops(obs, routeId) {
    var key = routeNormId(routeId);
    if (!obs || !key) return null;
    var allStops = obs.allStopsLoaded ? obs.allStops : (obs.vehicle ? routeEnsureAllStops(obs) : null);
    if (!allStops || !allStops.length) return null;
    var boundary = null;
    var collected = [];
    for (var i = 0; i < allStops.length; i++) {
        var stop = allStops[i];
        if (!stop) continue;
        if (stop.roundUpStop && stop.roundUpStop.routeId === key) boundary = stop.roundUpStop;
        if (stop.routeId === key) collected.push(stop);
    }
    if (boundary && (!collected.length ||
        boundary.platformId !== collected[0].platformId ||
        !routeSameStation(boundary.name, collected[0].name))) {
        collected.unshift(boundary);
    }
    if (collected.length < 2) return null;
    return routeBuildSnapshotFromStopList(obs, key, collected, false);
}

function routeStartStopsAreHiddenRouteMismatch(obs, routeId, stops) {
    if (!obs || !stops || !stops.length) return false;
    var key = routeNormId(routeId);
    if (!key) return false;
    for (var i = 0; i < stops.length; i++) {
        if (stops[i] && stops[i].routeId) return false;
    }
    var allStops = obs.allStopsLoaded ? obs.allStops : (obs.vehicle ? routeEnsureAllStops(obs) : null);
    if (!allStops || !allStops.length) return false;
    for (var j = 0; j < allStops.length; j++) {
        if (allStops[j] && allStops[j].routeId === key) return true;
    }
    return false;
}

// JCM serves limited StopsData (distance -1, turnback flags forced false)
// until the per-vehicle full stops response arrives.  With distances
// unavailable getThisRouteStops() matches platforms against the mixed
// previous/this/next route lists and can point at the outgoing route's
// stops, causing a vehicle still on the incoming route to be adopted as the
// next route.  Wait briefly for the full response (with a timeout fallback
// for servers that disable stops fetching).
function routeStopsAreLimited(obs, stops) {
    if (!obs || obs.stopsFullyFetched !== false) return false;
    if (!stops || !stops.length) return false;
    for (var i = 0; i < stops.length; i++) {
        var stop = stops[i];
        if (stop && stop.distance !== null) return false;
    }
    return true;
}

function routeStartRunning(s, snapshot, obs, now) {
    // JCM can keep returning the completed route's stops on the depot leg.
    if (s.depotRouteId) {
        if (!obs.rawThisRouteId && !obs.rawNextRouteId && snapshot.routeId === s.depotRouteId) return false;
        s.depotRouteId = null;
    }
    // While a hidden handover is in progress the vehicle may still report the
    // route it just left; adopting that would resurrect the finished service.
    if (s.hiddenHandoff) {
        // Once JCM actually reports the hidden route the handover is over, so a
        // later legit return to fromRouteId is not blocked.
        if (obs && obs.rawThisRouteId === s.hiddenHandoff.routeId) {
            s.hiddenHandoff = null;
        } else if (snapshot.routeId === s.hiddenHandoff.routeId ||
            snapshot.routeId === s.hiddenHandoff.fromRouteId) {
            return false;
        } else {
            s.hiddenHandoff = null;
        }
    }
    // Starting on a hidden route is the same 回送 service, so it must never be
    // adopted as a normal run.  Staying in OUT_OF_SERVICE keeps the display
    // correct until MTR hands over a visible route.  Judge the route JCM
    // actually reports (raw this route) as well as the snapshot, whose id
    // can lag it after a reload; a hidden candidate already blocks
    // adoption here, and the running re-evaluation in routeStep catches
    // anything adopted before the verdict settles.
    var startStops = routeEnsureThisStops(obs);
    if (routeStopsAreLimited(obs, startStops)) {
        if (s.observation.limitedStopsSince === null || typeof s.observation.limitedStopsSince !== 'number') {
            s.observation.limitedStopsSince = now;
        }
        if (now - s.observation.limitedStopsSince < ROUTE_CONFIG.limitedStopsWaitMs) return false;
    } else {
        s.observation.limitedStopsSince = null;
    }
    if (obs && obs.rawThisRouteId) {
        if (routeStartStopsAreHiddenRouteMismatch(obs, obs.rawThisRouteId, startStops)) {
            var rebuilt = routeBuildStartSnapshotFromAllStops(obs, obs.rawThisRouteId);
            if (!rebuilt) return false;
            snapshot = rebuilt;
            startStops = rebuilt.stops;
        }
        var rawVerdict = routeRouteVisibility(s, obs, obs.rawThisRouteId, startStops, 'this', now);
        if (rawVerdict === 'hidden' || rawVerdict === 'candidate') return false;
    }
    var snapshotVerdict = routeRouteVisibility(s, obs, snapshot.routeId, startStops, 'this', now);
    if (snapshotVerdict === 'hidden' || snapshotVerdict === 'candidate') return false;
    s.active = snapshot;
    s.phase = 'RUNNING';
    s.transition = null;
    s.pending = null;
    var index = routeFindProgressIndex(snapshot, obs, 0);
    s.progress = {
        stopIndex: index,
        mapStartIndex: Math.min(index, Math.max(0, snapshot.stops.length - 6)),
        stopped: false
    };
    s.observation.prevStopped = false;
    s.observation.prevDeparted = false;
    s.observation.sawPriorStop = false;
    s.observation.sawMotion = false;
    routeLogState(s, 'running-started', {
        fromPhase: 'OUT_OF_SERVICE',
        toPhase: 'RUNNING',
        reason: 'service-confirmed',
        previousPhase: 'OUT_OF_SERVICE'
    });
}

// JCM isOnRoute is false while railProgress sits at the route's default
// position, which is exactly where a vehicle stands at its origin platform
// after a world/chunk reload.  Adopting the start snapshot then (raw route
// ID matches and the vehicle is stopped at the first stop) keeps the
// service type visible instead of an OUT_OF_SERVICE curtain for that stop.
function routeOriginStartSnapshot(s, obs) {
    if (!obs || obs.onRoute !== false || !obs.rawThisRouteId) return null;
    if (obs.speed === null || Math.abs(obs.speed) > ROUTE_CONFIG.stopSpeedMs) return null;
    var snapshot = routeBuildStartSnapshot(obs);
    if (!snapshot || snapshot.routeId !== obs.rawThisRouteId || !snapshot.stops.length) return null;
    var first = snapshot.stops[0];
    var atFirst = (obs.thisPlatformId && first.platformId && obs.thisPlatformId === first.platformId) ||
        (obs.thisStationName && routeSameStation(obs.thisStationName, first.name));
    return atFirst ? snapshot : null;
}

function routeTryContradictionRecovery(s, obs, now) {
    var transition = s.transition;
    if (!transition || !transition.committed || s.phase !== 'DEPARTING') return false;
    if (!obs.rawThisRouteId || obs.rawThisRouteId === s.active.routeId ||
        obs.rawThisRouteId === transition.fromRouteId) {
        s.observation.contradictionId = null;
        s.observation.contradictionSince = null;
        return false;
    }
    if (obs.onRoute !== true || typeof obs.reversed !== 'boolean') return false;
    var snapshot = routeBuildSnapshotFromThis(obs, true);
    if (!snapshot) return false;
    if (s.observation.contradictionId !== obs.rawThisRouteId) {
        s.observation.contradictionId = obs.rawThisRouteId;
        s.observation.contradictionSince = now;
        return false;
    }
    if (now - s.observation.contradictionSince < ROUTE_CONFIG.contradictionHoldMs) return false;
    routeLogState(s, 'route-contradiction', {
        reason: 'confirmed-other-route',
        displayedRouteId: s.active.routeId,
        actualRouteId: obs.rawThisRouteId,
        rawThisRouteId: obs.rawThisRouteId
    });
    routeFinishHandoff(s, snapshot, obs, now, 'contradiction-recovery');
    return true;
}

function routeTryUncommittedHandoff(s, obs, now) {
    var transition = s.transition;
    if (!transition || transition.committed) return false;
    if (!obs.rawThisRouteId || obs.rawThisRouteId === transition.fromRouteId) {
        s.observation.uncommittedRouteId = null;
        s.observation.uncommittedSince = null;
        return false;
    }
    if (obs.onRoute !== true || typeof obs.reversed !== 'boolean') return false;
    var snapshot = routeBuildSnapshotFromThis(obs, true);
    if (!snapshot) return false;
    if (s.observation.uncommittedRouteId !== obs.rawThisRouteId) {
        s.observation.uncommittedRouteId = obs.rawThisRouteId;
        s.observation.uncommittedSince = now;
        return false;
    }
    if (now - s.observation.uncommittedSince < ROUTE_CONFIG.contradictionHoldMs) return false;
    var expectedId = transition.expectedNextRouteId ||
        (s.pending && s.pending.snapshot ? s.pending.snapshot.routeId : '');
    if (expectedId && expectedId !== obs.rawThisRouteId) {
        routeLogState(s, 'route-contradiction', {
            reason: 'uncommitted-other-route',
            expectedRouteId: expectedId,
            actualRouteId: obs.rawThisRouteId,
            rawThisRouteId: obs.rawThisRouteId
        });
    }
    routeLogState(s, 'uncommitted-handoff', {
        reason: 'continuous-next-route-confirmed',
        previousTransitionId: transition.id,
        actualRouteId: obs.rawThisRouteId,
        rawThisRouteId: obs.rawThisRouteId
    });
    routeFinishHandoff(s, snapshot, obs, now, 'uncommitted-departure');
    return true;
}

function routeDepartingHoldReason(s, obs, transition) {
    if (!obs.rawThisRouteId || obs.rawThisRouteId !== s.active.routeId) return 'raw-route-mismatch';
    if (typeof obs.reversed !== 'boolean') return 'reversed-unknown';
    if (transition.targetReversed !== null && obs.reversed !== transition.targetReversed) return 'direction-not-settled';
    var thisStops = routeEnsureThisStops(obs);
    if (!thisStops || thisStops.length < 2) return 'this-stops-missing';
    if (!routeStopsPrefixMatches(s.active.stops, thisStops)) return 'this-stops-mismatch';
    if (transition.fromRouteId === s.active.routeId && !routeHasProgressBeyondTerminal(s.active, obs)) {
        return 'same-route-progress-unconfirmed';
    }
    return 'unknown';
}

function routeHandleDeparting(s, obs, now) {
    var transition = s.transition;
    if (!transition) return;
    if (transition.committed) {
        if (routeTryContradictionRecovery(s, obs, now)) return;
        if (routeCanReleaseTransition(s, obs, transition)) {
            routeFinishHandoff(s, s.active, obs, now, 'next-route-confirmed');
        } else {
            routeLogOnce(s, 'depart-hold:' + transition.id, 'depart-hold', {
                reason: routeDepartingHoldReason(s, obs, transition),
                activeStopsCount: s.active.stops ? s.active.stops.length : 0,
                thisStopsCount: obs.thisStops ? obs.thisStops.length : 0
            });
        }
        return;
    }
    routeTryUncommittedHandoff(s, obs, now);
}

function routeStep(s, obs, now) {
    routeLogApiErrors(s, obs);
    if (typeof obs.reversed === 'boolean') s.observation.knownReversed = obs.reversed;

    var outEvidence = routeIsOutOfServiceEvidence(s, obs);
    if (outEvidence) {
        if (s.observation.outSince === null) s.observation.outSince = now;
    } else {
        s.observation.outSince = null;
    }
    var outConfirmed = outEvidence && s.observation.outSince !== null &&
        now - s.observation.outSince >= ROUTE_CONFIG.outOfServiceHoldMs;

    if (outConfirmed) {
        if (s.phase !== 'OUT_OF_SERVICE' || s.active || s.transition || s.pending) {
            routeEnterOutOfService(s, obs, now, obs.onRoute === false ? 'on-route-false' : 'no-service-data');
        }
        return;
    }

    if (s.phase === 'OUT_OF_SERVICE') {
        if (obs.onRoute === true) {
            var startSnapshot = routeBuildStartSnapshot(obs);
            if (startSnapshot) routeStartRunning(s, startSnapshot, obs, now);
        } else {
            var originSnapshot = routeOriginStartSnapshot(s, obs);
            if (originSnapshot) routeStartRunning(s, originSnapshot, obs, now);
        }
        return;
    }

    if (!s.active) {
        if (obs.onRoute === true) {
            var recovered = routeBuildStartSnapshot(obs);
            if (recovered) routeStartRunning(s, recovered, obs, now);
        } else {
            var recoveredOrigin = routeOriginStartSnapshot(s, obs);
            if (recoveredOrigin) routeStartRunning(s, recoveredOrigin, obs, now);
        }
        return;
    }

    if (s.transition && s.phase === 'APPROACHING' && !s.transition.arrived &&
        s.transition.baseReversed === null && s.transition.directionHistoryReliable !== false &&
        typeof obs.reversed === 'boolean') {
        s.transition.baseReversed = obs.reversed;
        s.transition.baseReversedReliable = !(obs.rawThisRouteId &&
            s.transition.fromRouteId && obs.rawThisRouteId !== s.transition.fromRouteId);
    }

    if (s.phase === 'DEPARTING' && s.transition && s.transition.committed) {
        // Keep direction aligned with the live vehicle orientation while departing.
        routeSyncCommittedDirection(s, obs);
        routeHandleDeparting(s, obs, now);
        return;
    }

    routeMergeActiveFromObservation(s, obs);
    var position = routeAnalyzePosition(s, obs);
    s.observation.lastPosition = position;
    if (position.moving) s.observation.sawMotion = true;
    if (position.stopped && position.stoppedIndex >= 0 && s.active && s.active.stops &&
        position.stoppedIndex < s.active.stops.length - 1) {
        s.observation.sawPriorStop = true;
    }
    routeUpdateProgress(s, obs, position, now);

    if (s.phase === 'RUNNING' && !s.transition && s.active) {
        // Re-evaluate the running route itself: a hidden route adopted
        // before its verdict settled (depot exit, mid-run load, a commit
        // that raced the sustain window) must still end the service.
        var runningStops = routeEnsureThisStops(obs);
        var runningId = obs.rawThisRouteId || s.active.routeId;
        if (runningStops &&
            routeIsHiddenVerdict(s, obs, runningId, runningStops, 'this', now)) {
            s.hiddenHandoff = { routeId: runningId, fromRouteId: s.active.routeId || '' };
            routeLogState(s, 'hidden-route', { reason: 'running-route-hidden' });
            routeEnterOutOfService(s, obs, now, 'hidden-route');
            return;
        }
    }

    if (s.phase === 'RUNNING') {
        if (s.transition) {
            // Defensive recovery from an inconsistent state.
            s.phase = 'APPROACHING';
        } else {
            var terminal = routeTerminalStopFromActive(s);
            if (!terminal) return;
            if (routeIsArrivalEvidence(s, obs, terminal, position)) {
                var before = s.phase;
                var arrivedTransition = routeCreateTransition(s, terminal, obs, now, true, before);
                arrivedTransition.arrived = true;
                arrivedTransition.arrivedAt = now;
                s.phase = 'TERMINAL';
                s.progress.stopIndex = terminal.stopIndex;
                s.progress.stopped = true;
                s.progress.mapStartIndex = Math.min(terminal.stopIndex,
                    Math.max(0, s.active.stops.length - 6));
                routeDetermineTurnback(s, obs, arrivedTransition);
                routeLogState(s, 'arrived', {
                    fromPhase: 'RUNNING',
                    toPhase: 'TERMINAL',
                    reason: 'missed-approach-direct-arrival',
                    terminalPlatformId: terminal.platformId,
                    railProgress: obs.railProgress,
                    speed: obs.speed,
                    dwell: obs.dwell,
                    doorValue: obs.doorValue,
                    doorOpening: obs.doorOpening
                });
                routePrefetchNextRoute(s, obs, now);
                routeDetermineTurnback(s, obs, arrivedTransition);
                routeCommitNextRoute(s, obs, now);
                return;
            }
            if (routeShouldStartApproach(s, obs, position)) {
                var priorPhase = s.phase;
                routeCreateTransition(s, terminal, obs, now, false, priorPhase);
                s.phase = 'APPROACHING';
                routePrefetchNextRoute(s, obs, now);
                return;
            }
        }
    }

    if (s.phase === 'APPROACHING') {
        routePrefetchNextRoute(s, obs, now);
        if (routeDetectArrival(s, obs, now)) {
            routePrefetchNextRoute(s, obs, now);
            routeCommitNextRoute(s, obs, now);
            return;
        }
        routeAbortApproachIfNeeded(s, obs, now);
        return;
    }

    if (s.phase === 'TERMINAL') {
        var transition = s.transition;
        if (!transition) {
            s.phase = 'RUNNING';
            return;
        }
        if (!transition.committed) {
            routeDetermineTurnback(s, obs, transition);
            if (transition.baseReversed === null && typeof obs.reversed === 'boolean') {
                transition.baseReversed = obs.reversed;
                transition.baseReversedReliable = !(obs.rawThisRouteId &&
                    transition.fromRouteId && obs.rawThisRouteId !== transition.fromRouteId) &&
                    transition.directionHistoryReliable === true;
            }
            routePrefetchNextRoute(s, obs, now);
            routeDetermineTurnback(s, obs, transition);
            var terminalPosition = s.observation.lastPosition;
            var stillStopped = !(terminalPosition && terminalPosition.moving) &&
                s.observation.departureSince === null;
            if (stillStopped) routeCommitNextRoute(s, obs, now);
            // Never commit a missed terminal stop after movement has begun.
        }
        if (!transition.departed) {
            routeDetectDeparture(s, obs, now);
        }
        if (s.phase === 'DEPARTING') routeHandleDeparting(s, obs, now);
        return;
    }

    if (s.phase === 'DEPARTING') {
        routeHandleDeparting(s, obs, now);
    }
}

function routeBuildView(s, obs) {
    var phase = s.phase || 'OUT_OF_SERVICE';
    var active = s.active;
    var transition = s.transition;
    var outOfService = phase === 'OUT_OF_SERVICE' || !active;
    var known = s.observation ? s.observation.knownReversed : null;
    var displayReversed = known === true;
    var targetReversed = typeof known === 'boolean' ? known : null;

    if (transition && transition.committed &&
        (phase === 'TERMINAL' || phase === 'DEPARTING')) {
        if (typeof transition.targetReversed === 'boolean') {
            displayReversed = transition.targetReversed;
            targetReversed = transition.targetReversed;
        }
    }

    var stops = active && active.stops ? active.stops : [];
    var stopIndex = s.progress ? s.progress.stopIndex : 0;
    if (stopIndex < 0 || stopIndex >= stops.length) stopIndex = 0;
    var mapStartIndex = s.progress ? s.progress.mapStartIndex : 0;
    var maxStart = Math.max(0, stops.length - 6);
    if (mapStartIndex < 0 || mapStartIndex > maxStart) mapStartIndex = Math.min(stopIndex, maxStart);
    var mapIndex = stopIndex - mapStartIndex;
    if (mapIndex < 0) mapIndex = 0;

    var departureNumber = '';
    if (!outOfService && obs) {
        if (transition && transition.committed &&
            (phase === 'TERMINAL' || phase === 'DEPARTING')) {
            if (obs.rawThisRouteId && active && obs.rawThisRouteId === active.routeId) {
                departureNumber = obs.departureNumber || '';
            }
        } else {
            departureNumber = obs.departureNumber || '';
        }
    }

    return {
        phase: phase,
        transitionId: transition ? transition.id : 0,
        routeId: active ? active.routeId : '',
        routeNumberRaw: active && active.routeNumber !== null ? routeText(active.routeNumber) : '',
        routeNameRaw: active && active.routeName !== null ? routeText(active.routeName) : '',
        destinationRaw: active && active.destination !== null ? routeText(active.destination) : '',
        color: active && typeof active.color === 'number' ? active.color : 0,
        stops: stops,
        stopIndex: stopIndex,
        mapStartIndex: mapStartIndex,
        mapIndex: mapIndex,
        stopped: outOfService ? false : !!(s.progress && s.progress.stopped),
        displayReversed: !!displayReversed,
        targetReversed: targetReversed,
        departureNumber: departureNumber,
        outOfService: outOfService
    };
}

function routeUpdate(state, vehicle) {
    if (!state) state = routeCreate();
    try {
        var now = Date.now();
        var obs = routeReadVehicleData(vehicle, state, now);
        routeUpdateObservation(state, obs);
        routeStep(state, obs, now);
        return routeBuildView(state, obs);
    } catch (e) {
        if (!state.observation) state.observation = routeCreate().observation;
        var key = 'render:' + routeErrorType(e);
        if (key !== state.observation.lastErrorKey) {
            state.observation.lastErrorKey = key;
            routeLog(state, 'route-error', {
                error: routeText(e && e.message ? e.message : e),
                phase: state.phase
            });
        }
        return routeBuildView(state, null);
    }
}
