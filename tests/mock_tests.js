'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT_DIR = path.join(ROOT, 'assets', 'mtr', 'scripts');

const ROUTES = {
    101: {
        routeNumber: '普通|Local',
        routeName: '本線|Main Line',
        destination: '終着駅|Terminal',
        color: 0x0088ff
    },
    202: {
        routeNumber: '快速|Rapid',
        routeName: '次線|Next Line',
        destination: '中央駅|Central',
        color: 0x00aa44
    },
    303: {
        routeNumber: '急行|Express',
        routeName: '三線|Third Line',
        destination: '海岸駅|Coast',
        color: 0xaa4400
    },
    404: {
        routeNumber: '区間|Shuttle',
        routeName: '四線|Fourth Line',
        destination: '山麓駅|Foothill',
        color: 0x8844aa
    }
};

const ROUTE_STATIONS = {
    101: {
        names: ['始発|Origin', '中間|Middle', '手前|Before', '終着駅|Terminal'],
        platforms: ['1010', '1011', '1012', '1013']
    },
    202: {
        names: ['終着駅|Terminal', '次一|Next 1', '次二|Next 2', '中央駅|Central'],
        platforms: ['1013', '2021', '2022', '2030']
    },
    303: {
        names: ['中央駅|Central', '海一|Sea 1', '海二|Sea 2', '海岸駅|Coast'],
        platforms: ['2030', '3031', '3032', '3033']
    },
    404: {
        names: ['海岸駅|Coast', '山一|Hill 1', '山二|Hill 2', '山麓駅|Foothill'],
        platforms: ['3033', '4041', '4042', '4043']
    }
};

function makeRouteContext(debug) {
    let now = 100000;
    const logs = [];
    const context = {
        Date: { now: function () { return now; } },
        CONFIG: {
            wideMode: 'fixed-wide',
            doorIndicator: true,
            textureBase: 'mtr:mct_a/',
            convertibleSeat: false,
            debugRoute: !!debug
        },
        console: {
            log: function () {
                logs.push(Array.prototype.slice.call(arguments).join(' '));
            }
        }
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(SCRIPT_DIR, 'mct_route.js'), 'utf8'), context, {
        filename: 'mct_route.js'
    });
    return {
        ctx: context,
        logs: logs,
        now: function () { return now; },
        advance: function (ms) { now += ms; }
    };
}

class JList {
    constructor(items) {
        this._items = items || [];
    }
    size() { return this._items.length; }
    get(index) { return this._items[index]; }
    setItems(items) { this._items = items; }
}

function namedError(type) {
    const error = new Error(type);
    error.name = type;
    return error;
}

function routeObject(routeId, stripped) {
    if (stripped) {
        return { getId: function () { return routeId; } };
    }
    const def = ROUTES[routeId];
    return {
        getId: function () { return routeId; },
        getName: function () { return def.routeName; },
        getColor: function () { return def.color; },
        getNumber: function () { return def.routeNumber; }
    };
}

function platformObject(platformId) {
    return { getId: function () { return platformId; } };
}

function makeStops(routeId, options) {
    options = options || {};
    const defaults = options.names || ROUTE_STATIONS[routeId].names;
    const platforms = options.platforms || ROUTE_STATIONS[routeId].platforms;
    const names = options.names ? options.names.slice() : defaults.slice();
    const route = routeObject(routeId, options.strippedRouteMeta);
    const stops = [];
    for (let i = 0; i < names.length; i++) {
        let platform = platformObject(platforms[i]);
        if (options.platformNullAt === i) platform = null;
        let stopRoute = route;
        if (options.routeNullAt === i || options.routeNullAll) stopRoute = null;
        let distance = options.distances ? options.distances[i] : i * 1000;
        if (options.distanceNullAt === i || distance < 0) distance = null;
        let destinationName = options.strippedRouteMeta ? '' :
            (options.destinationName || ROUTES[routeId].destination);
        if (options.destinationNameAt && options.destinationNameAt[i] !== undefined) {
            destinationName = options.destinationNameAt[i];
        }
        stops.push({
            name: names[i],
            platform: platform,
            route: stopRoute,
            distance: distance,
            destinationName: destinationName,
            turnbackPlatform: options.turnbackAt === i,
            roundUpRoute: null
        });
    }
    return stops;
}

function buildAll(stopsA, stopsB, mode) {
    mode = mode || 'roundUp';
    if (mode === 'none') return [];
    if (mode === 'roundUp') {
        const terminal = stopsA[stopsA.length - 1];
        terminal.roundUpRoute = stopsB[0];
        return stopsA.concat(stopsB.slice(1));
    }
    if (mode === 'adjacent') {
        return stopsA.concat(stopsB.slice(1));
    }
    if (mode === 'duplicate') {
        return stopsA.concat(stopsB);
    }
    if (Array.isArray(mode)) return mode;
    return [];
}

function makeVehicle() {
    const v = {
        onRoute: true,
        speed: 0,
        rail: 0,
        door: 0,
        opening: false,
        dwell: 0,
        reversed: false,
        departureIndex: 0,
        rawThisRouteId: '101',
        rawNextRouteId: '202',
        thisPlatformId: '1010',
        nextPlatformId: '1011',
        thisStationName: '始発|Origin',
        nextStationName: '中間|Middle',
        thisMeta: {
            routeNumber: ROUTES[101].routeNumber,
            destination: ROUTES[101].destination,
            routeName: ROUTES[101].routeName,
            color: ROUTES[101].color
        },
        nextMeta: {
            routeNumber: ROUTES[202].routeNumber,
            destination: ROUTES[202].destination,
            routeName: ROUTES[202].routeName,
            color: ROUTES[202].color
        },
        lists: {
            this: new JList([]),
            next: new JList([]),
            all: new JList([])
        },
        throwOn: {},
        calls: { nextStopIndex: 0, thisStops: 0, nextStops: 0, allStops: 0 }
    };

    function invoke(name, fn) {
        if (v.throwOn[name]) throw namedError(v.throwOn[name]);
        return fn();
    }

    v.isOnRoute = function () { return invoke('isOnRoute', function () { return v.onRoute; }); };
    v.getSpeedMs = function () { return invoke('getSpeedMs', function () { return v.speed; }); };
    v.getRailProgress = function () { return invoke('getRailProgress', function () { return v.rail; }); };
    v.getDoorValue = function () { return invoke('getDoorValue', function () { return v.door; }); };
    v.isDoorOpening = function () { return invoke('isDoorOpening', function () { return v.opening; }); };
    v.getElapsedDwellTime = function () { return invoke('getElapsedDwellTime', function () { return v.dwell; }); };
    v.isReversed = function () { return invoke('isReversed', function () { return v.reversed; }); };
    v.isStopsDataFullyFetched = function () { return invoke('isStopsDataFullyFetched', function () { return v.stopsFullyFetched; }); };
    v.getDepartureIndex = function () { return invoke('getDepartureIndex', function () { return v.departureIndex; }); };
    v.getThisRouteStops = function () { v.calls.thisStops++; return invoke('getThisRouteStops', function () { return v.lists.this; }); };
    v.getNextRouteStops = function () { v.calls.nextStops++; return invoke('getNextRouteStops', function () { return v.lists.next; }); };
    v.getStops = function () { v.calls.allStops++; return invoke('getStops', function () { return v.lists.all; }); };
    v.getNextStopIndex = function (stops) {
        v.calls.nextStopIndex++;
        if (stops !== v.lists.this && stops !== v.lists.next && stops !== v.lists.all) {
            throw new Error('non-JCM-list passed to getNextStopIndex');
        }
        return 0;
    };
    v.getMtrVehicle = function () {
        return invoke('getMtrVehicle', function () {
            return { vehicleExtraData: v.extraData };
        });
    };

    const extra = {};
    function addExtra(getterName, valueFn) {
        extra[getterName] = function () { return invoke(getterName, valueFn); };
    }
    addExtra('getThisRouteId', function () { return v.rawThisRouteId; });
    addExtra('getNextRouteId', function () { return v.rawNextRouteId; });
    addExtra('getThisPlatformId', function () { return v.thisPlatformId; });
    addExtra('getNextPlatformId', function () { return v.nextPlatformId; });
    addExtra('getThisStationName', function () { return v.thisStationName; });
    addExtra('getNextStationName', function () { return v.nextStationName; });
    addExtra('getThisRouteNumber', function () { return v.thisMeta.routeNumber; });
    addExtra('getThisRouteDestination', function () { return v.thisMeta.destination; });
    addExtra('getThisRouteName', function () { return v.thisMeta.routeName; });
    addExtra('getThisRouteColor', function () { return v.thisMeta.color; });
    addExtra('getNextRouteNumber', function () { return v.nextMeta.routeNumber; });
    addExtra('getNextRouteDestination', function () { return v.nextMeta.destination; });
    addExtra('getNextRouteName', function () { return v.nextMeta.routeName; });
    addExtra('getNextRouteColor', function () { return v.nextMeta.color; });
    v.extraData = extra;
    return v;
}

function setMeta(meta, routeId) {
    const def = ROUTES[routeId];
    meta.routeNumber = def.routeNumber;
    meta.destination = def.destination;
    meta.routeName = def.routeName;
    meta.color = def.color;
}

function makeScene(options) {
    options = options || {};
    const stopsA = options.stopsA || makeStops(101, {
        turnbackAt: options.turnbackA ? 3 : -1,
        routeNullAt: options.routeNullAtA,
        platformNullAt: options.platformNullAtA,
        distanceNullAt: options.distanceNullAtA,
        strippedRouteMeta: options.strippedRouteMetaA
    });
    const stopsB = options.stopsB || makeStops(202, {
        turnbackAt: options.turnbackB ? 3 : -1,
        strippedRouteMeta: options.strippedRouteMetaB,
        routeNullAt: options.routeNullAtB,
        platformNullAt: options.platformNullAtB,
        distances: options.distancesB
    });
    const allItems = options.allItems || buildAll(stopsA, stopsB, options.allMode || 'roundUp');
    const vehicle = makeVehicle();
    vehicle.lists.this.setItems(stopsA);
    vehicle.lists.next.setItems(stopsB);
    vehicle.lists.all.setItems(allItems);
    if (options.nextError) vehicle.throwOn.getNextRouteStops = options.nextError;
    if (options.nextMetaMissing) {
        vehicle.nextMeta.routeNumber = null;
        vehicle.nextMeta.destination = null;
        vehicle.nextMeta.routeName = null;
        vehicle.nextMeta.color = null;
    }
    return {
        vehicle: vehicle,
        stopsA: stopsA,
        stopsB: stopsB,
        allItems: allItems
    };
}

function frame(env, state, vehicle, advanceMs) {
    if (advanceMs) env.advance(advanceMs);
    return env.ctx.routeUpdate(state, vehicle);
}

function startRoute(env, state, vehicle) {
    // First frame leaves OUT_OF_SERVICE, second frame observes the origin stop.
    frame(env, state, vehicle, 10);
    return frame(env, state, vehicle, 10);
}

function stopAt(vehicle, stop, speed, rail, extra) {
    extra = extra || {};
    vehicle.speed = speed;
    if (typeof rail === 'number') vehicle.rail = rail;
    vehicle.thisPlatformId = stop && stop.platform ? String(stop.platform.getId()) : '';
    vehicle.thisStationName = stop ? stop.name : '';
    if (extra.nextStation !== undefined) vehicle.nextStationName = extra.nextStation;
    if (extra.departureIndex !== undefined) vehicle.departureIndex = extra.departureIndex;
}

function moving(vehicle, rail, speed, nextStation) {
    vehicle.speed = speed;
    vehicle.rail = rail;
    vehicle.thisPlatformId = '';
    vehicle.thisStationName = '';
    vehicle.nextStationName = nextStation || '';
    vehicle.dwell = 0;
    vehicle.door = 0;
    vehicle.opening = false;
}

function driveToApproach(env, state, scene, options) {
    options = options || {};
    const v = scene.vehicle;
    const stopsA = scene.stopsA;
    startRoute(env, state, v);
    moving(v, 150, 5, '手前|Before');
    frame(env, state, v, 10);
    stopAt(v, stopsA[2], 0, 2000, { nextStation: '終着駅|Terminal' });
    v.dwell = 5;
    v.door = 0;
    frame(env, state, v, 10);
    moving(v, 2050, 5, '終着駅|Terminal');
    frame(env, state, v, 10);
    moving(v, 2950, 5, '終着駅|Terminal');
    return frame(env, state, v, 10);
}

function arriveAtTerminal(env, state, scene, options) {
    options = options || {};
    const v = scene.vehicle;
    stopAt(v, scene.stopsA[scene.stopsA.length - 1], 0, 3000, { nextStation: '' });
    v.dwell = options.dwell !== undefined ? options.dwell : 0;
    v.door = options.door !== undefined ? options.door : 0;
    v.opening = !!options.opening;
    return frame(env, state, v, options.advanceMs || 10);
}

function reassignCurrentRoute(vehicle, routeId, stops, nextId, nextStops, allItems) {
    vehicle.rawThisRouteId = routeId;
    vehicle.rawNextRouteId = nextId || '';
    vehicle.lists.this.setItems(stops || []);
    vehicle.lists.next.setItems(nextStops || []);
    vehicle.lists.all.setItems(allItems || []);
    setMeta(vehicle.thisMeta, routeId);
    if (nextId) setMeta(vehicle.nextMeta, nextId);
}

function json(value) {
    return JSON.stringify(value);
}

const tests = [];
function test(id, name, fn) {
    tests.push({ id: id, name: name, fn: fn });
}

// T01
test('T01', 'normal run and intermediate stop keep the active route', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    let view = startRoute(env, state, v);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeId, '101');
    moving(v, 500, 5, '中間|Middle');
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    stopAt(v, scene.stopsA[1], 0, 1000, { nextStation: '手前|Before' });
    v.dwell = 4;
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.transition, null);
    assert.strictEqual(view.routeId, '101');
    assert.strictEqual(state.active.routeId, '101');
    assert.strictEqual(state.progress.stopIndex, 1);
    assert.strictEqual(view.stopped, true);
    assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
    assert.strictEqual(v.calls.nextStopIndex, 0);
    // JCM custom destinations update as the platform index advances.
    v.thisMeta.destination = '中央方面|Central Area';
    view = frame(env, state, v, 10);
    assert.strictEqual(view.destinationRaw, '中央方面|Central Area');
    assert.strictEqual(state.active.destination, '中央方面|Central Area');
    // A transient missing destination must not overwrite the known value.
    v.thisMeta.destination = '';
    view = frame(env, state, v, 10);
    assert.strictEqual(view.destinationRaw, '中央方面|Central Area');
});

// T02
test('T02', 'signal stop before terminal keeps APPROACHING and does not commit', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    assert.strictEqual(state.phase, 'APPROACHING');
    moving(v, 2940, 0, '終着駅|Terminal');
    v.dwell = 0;
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'APPROACHING');
    assert.strictEqual(state.transition.arrived, false);
    assert.strictEqual(state.transition.committed, false);
    assert.strictEqual(view.routeId, '101');
    assert.strictEqual(state.active.routeId, '101');
});

// T03
test('T03', 'prefetched READY next route stays internal until arrival', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    moving(v, 2960, 3, '終着駅|Terminal');
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'APPROACHING');
    assert.strictEqual(state.pending.status, 'READY');
    assert.strictEqual(state.pending.snapshot.routeId, '202');
    assert.strictEqual(view.routeId, '101');
    assert.strictEqual(state.active.routeId, '101');
});

// T04
test('T04', 'terminal arrival switches LCD/LED data together for through service', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    const view = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.routeNumberRaw, ROUTES[202].routeNumber);
    assert.strictEqual(view.destinationRaw, ROUTES[202].destination);
    assert.strictEqual(view.color, ROUTES[202].color);
    assert.strictEqual(json(view.stops.map(function (s) { return s.name; })),
        json(ROUTE_STATIONS[202].names));
    assert.strictEqual(view.displayReversed, false);
    assert.strictEqual(view.targetReversed, false);
    assert.strictEqual(state.pending.status, 'READY');
});

// T05
test('T05', 'turnback commits next route and target direction once in one frame', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    assert.strictEqual(state.transition.turnback, true);
    const view = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.transition.turnback, true);
    assert.strictEqual(state.transition.baseReversed, false);
    assert.strictEqual(state.transition.targetReversed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.displayReversed, true);
    assert.strictEqual(view.targetReversed, true);
    // No second commit while staying stopped.
    const view2 = frame(env, state, v, 10);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.transition.committedAt, state.transition.committedAt);
    assert.strictEqual(view2.targetReversed, true);

});

// T06
test('T06', 'confirmed stopping position can commit before doors open', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    const view = arriveAtTerminal(env, state, scene, { dwell: 0, door: 0, opening: false });
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(v.door, 0);
    assert.strictEqual(v.opening, false);
});

// T07
test('T07', 'ALL fallback restores the next route when NEXT is empty or throws', function () {
    const variants = [
        { name: 'empty', allMode: 'roundUp', nextError: null, emptyNext: true },
        { name: 'throw', allMode: 'roundUp', nextError: 'NullPointerException', emptyNext: false },
        { name: 'adjacent', allMode: 'adjacent', nextError: null, emptyNext: true },
        { name: 'duplicate', allMode: 'duplicate', nextError: null, emptyNext: true }
    ];
    variants.forEach(function (variant) {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const scene = makeScene({
            allMode: variant.allMode,
            nextError: variant.nextError
        });
        if (variant.emptyNext) scene.vehicle.lists.next.setItems([]);
        const v = scene.vehicle;
        driveToApproach(env, state, scene);
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.phase, 'TERMINAL', variant.name);
        assert.strictEqual(state.pending.status, 'READY', variant.name);
        assert.strictEqual(state.pending.source, 'ALL', variant.name);
        assert.strictEqual(state.transition.committed, true, variant.name);
        assert.strictEqual(view.routeId, '202', variant.name);
        assert.strictEqual(view.stops.length, 4, variant.name);
    });

    // Real-JCM-like shape: at the terminal MTR already reports thisRoute as
    // the outgoing route, nextRoute as the following route, while JCM's
    // getThisRouteStops still lags on the incoming route.  ALL stops still
    // provide the outgoing boundary, and SimplifiedRoute has no route number.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const customDestination = '中央方面|Central Area';
        const stopsA = makeStops(101, { turnbackAt: 3 });
        const stopsB = makeStops(202, { destinationName: customDestination });
        for (let i = 0; i < stopsB.length; i++) {
            stopsB[i].route = {
                getId: function () { return '202'; },
                getName: function () { return ROUTES[202].routeName; },
                getColor: function () { return ROUTES[202].color; }
            };
        }
        stopsB[2].platform = null; // platformIdMap can still be loading
        const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allMode: 'roundUp' });
        const v = scene.vehicle;
        v.rawNextRouteId = '303';
        setMeta(v.nextMeta, 303);
        v.lists.next.setItems([]);
        driveToApproach(env, state, scene);
        assert.strictEqual(state.phase, 'APPROACHING');
        // The ALL candidate is found during approach but must not commit
        // before arrival; its route number may still be missing at this
        // point and is filled after the terminal meta flip below.
        assert.strictEqual(state.transition.committed, false);
        assert.strictEqual(state.pending.snapshot.routeId, '202');
        // Terminal: raw this route flips to the outgoing connection while the
        // JCM wrapper's this-route list is still the old route.
        v.rawThisRouteId = '202';
        v.rawNextRouteId = '303';
        setMeta(v.thisMeta, 202);
        v.thisMeta.destination = customDestination;
        v.lists.this.setItems(stopsA);
        stopAt(v, stopsA[3], 0, 3000, { nextStation: '' });
        v.dwell = 0;
        const view = frame(env, state, v, 10);
        assert.strictEqual(state.phase, 'TERMINAL');
        assert.strictEqual(state.transition.committed, true);
        assert.strictEqual(view.routeId, '202');
        assert.strictEqual(view.destinationRaw, customDestination);
    })();

    // A trailing unresolved route after the collected next route reaches its
    // known destination is not a truncated next-route list.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsA = makeStops(101);
        const stopsB = makeStops(202);
        const all = buildAll(stopsA, stopsB, 'roundUp');
        all.push({
            name: '未解決|Unresolved',
            platform: null,
            route: null,
            distance: null,
            destinationName: '',
            turnbackPlatform: false,
            roundUpRoute: null
        });
        const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allItems: all });
        scene.vehicle.lists.next.setItems([]);
        driveToApproach(env, state, scene);
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.pending.status, 'READY');
        assert.strictEqual(state.transition.committed, true);
        assert.strictEqual(view.routeId, '202');
    })();

    // A null-route stop before the known destination remains PARTIAL.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsA = makeStops(101);
        const stopsB = makeStops(202, {
            names: ['終着駅|Terminal', '次一|Next 1', '次二|Next 2'],
            platforms: ['1013', '2021', '2022']
        });
        const all = buildAll(stopsA, stopsB, 'roundUp');
        all.push({
            name: '未解決|Unresolved',
            platform: null,
            route: null,
            distance: null,
            destinationName: '',
            turnbackPlatform: false,
            roundUpRoute: null
        });
        const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allItems: all });
        scene.vehicle.lists.next.setItems([]);
        driveToApproach(env, state, scene);
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.phase, 'TERMINAL');
        assert.strictEqual(state.pending.status, 'PARTIAL');
        assert.strictEqual(state.transition.committed, false);
        assert.strictEqual(view.routeId, '101');
    })();

    // Legacy leniency: a shared-station boundary with a different platform ID
    // still switches when the connection stop and stop order are valid.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsA = makeStops(101);
        const stopsB = makeStops(202, { platforms: ['DIFF1', '2021', '2022', '2030'] });
        const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allMode: 'duplicate' });
        scene.vehicle.lists.next.setItems([]);
        driveToApproach(env, state, scene);
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.transition.committed, true);
        assert.strictEqual(view.routeId, '202');
    })();
});

// T08
test('T08', 'snapshot survives clearing or mutating the source Java stop list', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    assert.strictEqual(state.pending.status, 'READY');
    const expectedStops = state.pending.snapshot.stops.map(function (s) { return s.name; });
    // Mutate the original Java-like list objects after caching.
    scene.stopsB[0].name = '壊れた駅|Broken';
    scene.stopsB[1].name = '壊れた次駅|Broken Next';
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    moving(v, 2990, 0, '終着駅|Terminal');
    frame(env, state, v, 10);
    assert.strictEqual(state.pending.status, 'READY');
    const view = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(json(view.stops.map(function (s) { return s.name; })), json(expectedStops));
    assert.strictEqual(view.stops[0].name, '終着駅|Terminal');
});

// T09
test('T09', 'partial or null candidates never downgrade READY or shrink stops', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    assert.strictEqual(state.pending.status, 'READY');
    const count = state.pending.snapshot.stops.length;
    v.lists.next.setItems([scene.stopsB[0]]);
    v.lists.all.setItems([]);
    moving(v, 2100, 5, '終着駅|Terminal');
    frame(env, state, v, 10);
    assert.strictEqual(state.pending.status, 'READY');
    assert.strictEqual(state.pending.snapshot.stops.length, count);
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    frame(env, state, v, 10);
    assert.strictEqual(state.pending.status, 'READY');
    assert.strictEqual(state.pending.snapshot.stops.length, count);
});

// T10
test('T10', 'late matching metadata completes PARTIAL cache and enables commit', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsB = makeStops(202, { strippedRouteMeta: true });
    const scene = makeScene({ allMode: 'none', nextMetaMissing: true, stopsB: stopsB });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    assert.strictEqual(state.pending.status, 'PARTIAL');
    assert.strictEqual(state.transition.committed, false);
    // Empty routeNumber is a valid configured value; destination/color complete the cache.
    v.nextMeta.routeNumber = '';
    v.nextMeta.destination = '中央駅|Central';
    v.nextMeta.color = 0x00aa44;
    frame(env, state, v, 10);
    assert.strictEqual(state.pending.status, 'READY');
    assert.strictEqual(state.pending.snapshot.routeNumber, '');
    const view = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.routeNumberRaw, '');
    assert.strictEqual(view.destinationRaw, '中央駅|Central');
});

// T11
test('T11', 'incomplete cache at terminal preserves old display and retries later', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'none' });
    const v = scene.vehicle;
    v.lists.next.setItems([]);
    driveToApproach(env, state, scene);
    const stoppedView = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, false);
    assert.strictEqual(stoppedView.routeId, '101');
    assert.strictEqual(stoppedView.routeNumberRaw, ROUTES[101].routeNumber);
    assert.strictEqual(stoppedView.destinationRaw, ROUTES[101].destination);
    assert.strictEqual(stoppedView.stopped, true);
    // Data arrives while stopped; retry commits without waiting for doors.
    v.lists.next.setItems(scene.stopsB);
    const retryView = frame(env, state, v, 10);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(retryView.routeId, '202');
    assert.strictEqual(retryView.stops.length, 4);

    // If departure happens before the cache is ready, the terminal display is
    // not committed late; continuous new-route data releases into RUNNING.
    const env2 = makeRouteContext();
    const state2 = env2.ctx.routeCreate();
    const scene2 = makeScene({ allMode: 'none' });
    const v2 = scene2.vehicle;
    v2.lists.next.setItems([]);
    driveToApproach(env2, state2, scene2);
    arriveAtTerminal(env2, state2, scene2);
    assert.strictEqual(state2.phase, 'TERMINAL');
    assert.strictEqual(state2.transition.committed, false);
    moving(v2, 3010, 5, '次一|Next 1');
    frame(env2, state2, v2, 10);
    // Cache arriving after movement has started must not commit the old stop late.
    v2.lists.next.setItems(scene2.stopsB);
    frame(env2, state2, v2, 10);
    assert.strictEqual(state2.transition.committed, false);
    assert.strictEqual(state2.active.routeId, '101');
    v2.lists.next.setItems([]);
    frame(env2, state2, v2, 190);
    assert.strictEqual(state2.phase, 'DEPARTING');
    assert.strictEqual(state2.active.routeId, '101');
    v2.rawThisRouteId = '202';
    v2.lists.this.setItems(scene2.stopsB);
    v2.rawNextRouteId = '';
    v2.lists.next.setItems([]);
    v2.lists.all.setItems([]);
    setMeta(v2.thisMeta, 202);
    v2.reversed = false;
    frame(env2, state2, v2, 10);
    assert.strictEqual(state2.phase, 'DEPARTING');
    assert.strictEqual(state2.transition.committed, false);
    frame(env2, state2, v2, 350);
    assert.strictEqual(state2.phase, 'RUNNING');
    assert.strictEqual(state2.active.routeId, '202');
    assert.strictEqual(state2.transition, null);
    assert.strictEqual(state2.pending, null);
});

// T12
test('T12', 'raw current route update before arrival cannot switch active display early', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    v.rawThisRouteId = '202';
    v.lists.this.setItems(scene.stopsB);
    setMeta(v.thisMeta, 202);
    moving(v, 2960, 5, '終着駅|Terminal');
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'APPROACHING');
    assert.strictEqual(state.active.routeId, '101');
    assert.strictEqual(view.routeId, '101');
    assert.strictEqual(state.pending.status, 'READY');
    view = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(state.transition.id, 1);
});

// T13
test('T13', 'committed next route survives raw route ID 0 and old-route flickers', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    v.rawThisRouteId = '0';
    stopAt(v, scene.stopsA[3], 0, 3000);
    let view = frame(env, state, v, 10);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(state.transition.committed, true);
    v.rawThisRouteId = '101';
    view = frame(env, state, v, 10);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(state.transition.committed, true);
});

// T14
test('T14', 'nextRouteId pointing farther does not invalidate committed cache', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.committed, true);
    v.rawNextRouteId = '303';
    setMeta(v.nextMeta, 303);
    const view = frame(env, state, v, 10);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.pending.snapshot.routeId, '202');
});

// T15
test('T15', 'transient isOnRoute false does not clear committed state or cache', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    v.onRoute = false;
    const view = frame(env, state, v, 100);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.pending.status, 'READY');
    assert.strictEqual(view.routeId, '202');
    v.onRoute = true;
    frame(env, state, v, 100);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.active.routeId, '202');
});

// T16
test('T16', 'physical reversal while stopped does not change committed direction', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.targetReversed, false);
    v.reversed = true;
    const view = frame(env, state, v, 10);
    assert.strictEqual(view.displayReversed, false);
    assert.strictEqual(view.targetReversed, false);
    assert.strictEqual(state.transition.targetReversed, false);
    assert.strictEqual(state.transition.committed, true);

    // If physical reversal precedes commit, the safe target already matches the
    // committed target and does not toggle again.
    const env2 = makeRouteContext();
    const state2 = env2.ctx.routeCreate();
    const scene2 = makeScene({ allMode: 'none', turnbackA: true });
    const v2 = scene2.vehicle;
    v2.lists.next.setItems([]);
    driveToApproach(env2, state2, scene2);
    arriveAtTerminal(env2, state2, scene2);
    assert.strictEqual(state2.transition.turnback, true);
    assert.strictEqual(state2.transition.committed, false);
    v2.reversed = true;
    const preView = frame(env2, state2, v2, 10);
    assert.strictEqual(preView.targetReversed, true);
    v2.lists.next.setItems(scene2.stopsB);
    v2.lists.all.setItems(buildAll(scene2.stopsA, scene2.stopsB, 'adjacent'));
    const postView = frame(env2, state2, v2, 10);
    assert.strictEqual(state2.transition.committed, true);
    assert.strictEqual(state2.transition.baseReversed, false);
    assert.strictEqual(state2.transition.targetReversed, true);
    assert.strictEqual(postView.targetReversed, true);
});

// T17
test('T17', 'turnback decision latch survives transient disappearance and restores without retoggle', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'none', turnbackA: true });
    const v = scene.vehicle;
    v.lists.next.setItems([]);
    driveToApproach(env, state, scene);
    const stoppedView = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.turnback, true);
    assert.strictEqual(state.transition.committed, false);
    assert.strictEqual(stoppedView.routeId, '101');
    // Turnback evidence disappears before cache commit.
    scene.stopsA[3].turnbackPlatform = false;
    frame(env, state, v, 10);
    assert.strictEqual(state.transition.turnback, true);
    // Cache arrives; commit uses latched turnback.
    v.lists.next.setItems(scene.stopsB);
    v.lists.all.setItems(buildAll(scene.stopsA, scene.stopsB, 'adjacent'));
    frame(env, state, v, 10);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.transition.targetReversed, true);
    // Evidence disappears again after commit; target remains latched.
    scene.stopsA[3].turnbackPlatform = false;
    const view = frame(env, state, v, 10);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(state.transition.targetReversed, true);
});

// T18
test('T18', 'departure with delayed JCM information keeps committed display in DEPARTING', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    assert.strictEqual(state.phase, 'DEPARTING');
    assert.strictEqual(state.transition.departed, true);
    v.rawThisRouteId = '0';
    v.lists.this.setItems([]);
    v.rawNextRouteId = '303';
    setMeta(v.nextMeta, 303);
    const view = frame(env, state, v, 200);
    assert.strictEqual(state.phase, 'DEPARTING');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.routeNumberRaw, ROUTES[202].routeNumber);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.pending.status, 'READY');
});

// T19
test('T19', 'confirmed next route, direction and stops release transition into RUNNING', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.targetReversed, true);
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    assert.strictEqual(state.phase, 'DEPARTING');
    v.rawThisRouteId = '202';
    v.lists.this.setItems(scene.stopsB);
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    setMeta(v.thisMeta, 202);
    v.reversed = true;
    v.thisPlatformId = '2021';
    v.thisStationName = '次一|Next 1';
    v.speed = 5;
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.transition, null);
    assert.strictEqual(state.pending, null);
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(view.phase, 'RUNNING');
    assert.strictEqual(view.transitionId, 0);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.stopped, false);
});

// T20
test('T20', 'confirmed service end enters OUT_OF_SERVICE and releases cache', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    v.onRoute = false;
    frame(env, state, v, 100);
    assert.strictEqual(state.phase, 'TERMINAL');
    env.advance(600);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(state.transition, null);
    assert.strictEqual(state.pending, null);
    assert.strictEqual(view.outOfService, true);
    assert.strictEqual(view.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(view.routeId, '');
    // Starting a new service after OUT_OF_SERVICE rebuilds RUNNING normally.
    v.onRoute = true;
    reassignCurrentRoute(v, '202', scene.stopsB, '', []);
    v.thisPlatformId = '2021';
    v.thisStationName = '次一|Next 1';
    v.speed = 0;
    v.rail = 1000;
    v.dwell = 2;
    const restarted = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(restarted.routeId, '202');
    assert.strictEqual(restarted.outOfService, false);
});

// T21
test('T21', 'repeated station/platform boundaries choose context and hold on ambiguity', function () {
    // Unique context selects the first boundary whose preceding stops match active route.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsA = makeStops(101);
        const stopsB = makeStops(202);
        const stopsC = makeStops(303);
        const duplicateA = makeStops(101, {
            names: ['別駅|Other', '終着駅|Terminal'],
            platforms: ['1012', '1013']
        });
        const all = buildAll(stopsA, stopsB, 'adjacent')
            .concat(duplicateA)
            .concat([stopsC[1], stopsC[2], stopsC[3]]);
        const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allItems: all });
        scene.vehicle.lists.next.setItems([]);
        driveToApproach(env, state, scene);
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.transition.committed, true);
        assert.strictEqual(view.routeId, '202');
    })();
    // Equal-scoring repeated boundaries are ambiguous and must not commit.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsA = makeStops(101);
        const stopsB = makeStops(202);
        const stopsC = makeStops(303);
        const all = buildAll(stopsA, stopsB, 'adjacent')
            .concat(stopsA)
            .concat([stopsC[1], stopsC[2], stopsC[3]]);
        const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allItems: all });
        scene.vehicle.lists.next.setItems([]);
        driveToApproach(env, state, scene);
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.transition.committed, false);
        assert.strictEqual(view.routeId, '101');
        assert.strictEqual(state.phase, 'TERMINAL');
    })();
});

// T22
test('T22', 'same route ID reuse requires explicit connection evidence and event progress', function () {
    // Ambiguous ALL without explicit boundary does not commit.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsLoop = makeStops(101, {
            names: ['終着駅|Terminal', '周回一|Loop 1', '周回二|Loop 2', '終着駅|Terminal'],
            platforms: ['1013', 'L1', 'L2', '1013']
        });
        const scene = makeScene({ allMode: 'none' });
        scene.vehicle.lists.next.setItems([]);
        scene.vehicle.lists.all.setItems(scene.stopsA.concat(stopsLoop.slice(1)));
        driveToApproach(env, state, scene);
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.phase, 'TERMINAL');
        assert.strictEqual(state.transition.committed, false);
        assert.strictEqual(view.routeId, '101');
    })();
    // A repeating circular route can report nextRouteId === currentRouteId
    // without exposing a second stop-list copy in JCM.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const scene = makeScene({ allMode: 'none' });
        const v = scene.vehicle;
        v.rawNextRouteId = '101';
        v.lists.next.setItems([]);
        v.lists.all.setItems(scene.stopsA);
        driveToApproach(env, state, scene);
        assert.strictEqual(state.pending.status, 'READY');
        assert.strictEqual(state.pending.source, 'LOOP');
        const view = arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.transition.committed, true);
        assert.strictEqual(view.routeId, '101');
        assert.strictEqual(view.stopIndex, 0);
        // After departure, the next station confirms the new lap and releases.
        moving(v, 5050, 5, '中間|Middle');
        frame(env, state, v, 10);
        frame(env, state, v, 200);
        assert.strictEqual(state.phase, 'DEPARTING');
        v.thisPlatformId = '1011';
        v.thisStationName = '中間|Middle';
        frame(env, state, v, 10);
        assert.strictEqual(state.phase, 'RUNNING');
        assert.strictEqual(state.transition, null);
        assert.strictEqual(state.progress.stopIndex, 1);
    })();

    // Explicit NEXT list identifies a new loop trip with the same route ID.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsLoop = makeStops(101, {
            names: ['終着駅|Terminal', '周回一|Loop 1', '周回二|Loop 2', '終着駅|Terminal'],
            platforms: ['1013', 'L1', 'L2', '1013']
        });
        const scene = makeScene({ allMode: 'none', stopsB: stopsLoop });
        scene.vehicle.rawNextRouteId = '101';
        setMeta(scene.vehicle.nextMeta, 101);
        scene.vehicle.lists.next.setItems(stopsLoop);
        driveToApproach(env, state, scene);
        assert.strictEqual(state.pending.status, 'READY');
        arriveAtTerminal(env, state, scene);
        assert.strictEqual(state.transition.committed, true);
        assert.strictEqual(state.active.routeId, '101');
        assert.strictEqual(state.active.stops[1].name, '周回一|Loop 1');
        const eventId = state.transition.id;
        assert.strictEqual(eventId, 1);
        // Departure on the same route ID is not enough to release the event.
        moving(scene.vehicle, 3010, 5, '周回一|Loop 1');
        frame(env, state, scene.vehicle, 10);
        frame(env, state, scene.vehicle, 200);
        assert.strictEqual(state.phase, 'DEPARTING');
        scene.vehicle.lists.this.setItems(stopsLoop);
        let view = frame(env, state, scene.vehicle, 10);
        assert.strictEqual(state.phase, 'DEPARTING');
        assert.notStrictEqual(state.transition, null);
        // Confirmed progress to the next stop releases the old event.
        scene.vehicle.thisPlatformId = 'L1';
        scene.vehicle.thisStationName = '周回一|Loop 1';
        frame(env, state, scene.vehicle, 10);
        assert.strictEqual(state.phase, 'RUNNING');
        assert.strictEqual(state.transition, null);
        assert.strictEqual(state.active.routeId, '101');
        assert.strictEqual(view.routeId, '101');
    })();
});

// T23
test('T23', 'reload while stopped commits next route and reconciles turnback direction on departure', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    // Fresh state (as if chunk reloaded) already stopped at the terminal after reversal.
    v.reversed = true;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.turnback, true);
    assert.strictEqual(state.transition.baseReversed, true);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(view.routeId, '202');
    // Provisional direction while stopped is corrected once departure direction is observable.
    assert.strictEqual(view.targetReversed, false);
    v.rawThisRouteId = '202';
    v.lists.this.setItems(scene.stopsB);
    v.rawNextRouteId = '';
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    setMeta(v.thisMeta, 202);
    moving(v, 3010, 5, '次一|Next 1');
    view = frame(env, state, v, 10);
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
    frame(env, state, v, 200);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(state.transition, null);
});

// T24
test('T24', 'API exceptions, -1 distance and null stop.route do not stop render', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsB = makeStops(202, { routeNullAt: 0, platformNullAt: 0, strippedRouteMeta: true });
    const scene = makeScene({ allMode: 'none', stopsB: stopsB, nextMetaMissing: true });
    const v = scene.vehicle;
    startRoute(env, state, v);
    v.throwOn.getThisRouteNumber = 'NullPointerException';
    v.throwOn.getThisRouteStops = 'NullPointerException';
    v.rail = -1;
    moving(v, 2050, 5, '終着駅|Terminal');
    let view = frame(env, state, v, 10);
    assert.strictEqual(view.routeId, '101');
    // A sustained outage of observation getters is not confirmed OOS.
    ['isOnRoute', 'getThisRouteId', 'getNextRouteId', 'getThisPlatformId',
        'getThisStationName', 'getMtrVehicle', 'getSpeedMs', 'getThisRouteStops']
        .forEach(function (name) { v.throwOn[name] = 'NullPointerException'; });
    frame(env, state, v, 1000);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.active.routeId, '101');
    assert.strictEqual(state.transition, null);
    ['isOnRoute', 'getThisRouteId', 'getNextRouteId', 'getThisPlatformId',
        'getThisStationName', 'getMtrVehicle', 'getSpeedMs'].forEach(function (name) {
        delete v.throwOn[name];
    });
    driveToApproach(env, state, scene);
    v.throwOn.getNextRouteStops = 'NullPointerException';
    v.throwOn.getStops = 'NullPointerException';
    v.rail = -1;
    // Distance unavailable; platform + dwell provides auxiliary arrival evidence.
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 3;
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, false);
    assert.strictEqual(view.routeId, '101');
    const snap = env.ctx.snapshotStops(new JList([stopsB[0]]));
    assert.strictEqual(snap[0].routeId, '');
    assert.ok(state.pending.status === 'PARTIAL' || state.pending.status === 'EMPTY');
    assert.strictEqual(v.calls.nextStopIndex, 0);
});

// T25
test('T25', 'confirmed different real route recovers from conflicting committed cache', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    assert.strictEqual(state.phase, 'DEPARTING');
    const stopsC = makeStops(303);
    v.rawThisRouteId = '303';
    v.lists.this.setItems(stopsC);
    v.rawNextRouteId = '';
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    setMeta(v.thisMeta, 303);
    v.reversed = false;
    moving(v, 2500, 5, '海一|Sea 1');
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'DEPARTING');
    assert.strictEqual(state.active.routeId, '202');
    frame(env, state, v, 350);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.active.routeId, '303');
    assert.strictEqual(state.transition, null);
    assert.strictEqual(state.pending, null);
});

// T26
test('T26', 'consecutive terminal turnbacks advance event IDs and isolate caches', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, { turnbackAt: 3 });
    const stopsB = makeStops(202, { turnbackAt: 3 });
    const stopsC = makeStops(303);
    const scene = makeScene({
        stopsA: stopsA,
        stopsB: stopsB,
        allMode: 'roundUp',
        turnbackA: true
    });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.committed, true);
    const firstId = state.transition.id;
    assert.strictEqual(state.transition.targetReversed, true);
    // Handoff event 1.
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    v.rawThisRouteId = '202';
    v.rawNextRouteId = '303';
    v.lists.this.setItems(stopsB);
    v.lists.next.setItems(stopsC);
    v.lists.all.setItems(buildAll(stopsB, stopsC, 'roundUp'));
    setMeta(v.thisMeta, 202);
    setMeta(v.nextMeta, 303);
    v.reversed = true;
    stopAt(v, stopsB[1], 5, 1050, { nextStation: '次二|Next 2' });
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.transition, null);
    // Event 2 on route 202 to route 303.
    stopAt(v, stopsB[2], 0, 2000, { nextStation: '中央駅|Central' });
    v.dwell = 5;
    frame(env, state, v, 10);
    moving(v, 2050, 5, '中央駅|Central');
    frame(env, state, v, 10);
    moving(v, 2950, 5, '中央駅|Central');
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'APPROACHING');
    assert.strictEqual(state.transition.id, firstId + 1);
    stopAt(v, stopsB[3], 0, 3000, { nextStation: '' });
    v.dwell = 0;
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '303');
    assert.strictEqual(view.routeNumberRaw, ROUTES[303].routeNumber);
    assert.strictEqual(state.pending.snapshot.routeId, '303');
    assert.strictEqual(state.transition.baseReversed, true);
    assert.strictEqual(state.transition.turnback, true);
    assert.strictEqual(state.transition.targetReversed, false);
});

// T27 / T28 are display/module checks loaded in a minimal JCM-like VM below.

function makeDisplayContext(options) {
    options = options || {};
    let now = options.now || 100000;
    const calls = [];
    const context = {
        Date: { now: function () { return now; } },
        CONFIG: null,
        console: { log: function () {} },
        Resources: {
            id: function (name) { return name; },
            readFont: function () { return null; }
        },
        ModelManager: {
            loadModel: function () { return null; },
            upload: function (value) { return value; }
        },
        GraphicsTexture: function GraphicsTexture(w, h) {
            this.width = w;
            this.height = h;
            this.identifier = 'tex' + calls.length;
            this.closed = false;
            this.uploaded = 0;
            this.upload = function () { this.uploaded++; };
            this.close = function () { this.closed = true; };
            this.graphics = {};
        },
        java: {
            awt: {
                Font: function Font(style, size) {
                    this.style = style;
                    this.size = size;
                    this.canDisplay = function () { return true; };
                    this.deriveFont = function () { return this; };
                    this.stringWidth = function (text) { return String(text).length * 8; };
                },
                Color: function Color(value) { this.value = value; },
                AlphaComposite: { getInstance: function () { return {}; }, SRC: 0, SrcOver: 0 },
                RenderingHints: { KEY_ANTIALIASING: 0, VALUE_ANTIALIAS_ON: 0 },
                geom: { GeneralPath: function GeneralPath() {} }
            },
            text: {
                AttributedString: function AttributedString(text) { this.text = text; this.attributes = []; this.addAttribute = function () {}; this.getIterator = function () { return {}; }; },
                TextLayout: function TextLayout() { this.getAdvance = function () { return 10; }; this.draw = function () {}; }
            },
            lang: {
                Character: { codePointAt: function () { return 0; }, charCount: function () { return 1; } }
            }
        },
        QuadDrawCall: {
            create: function () {
                const q = {};
                q.texture = function () { return q; };
                q.renderType = function () { return q; };
                q.normal = function () { return q; };
                q.quad = function () { return q; };
                q.uv = function () { return q; };
                return q;
            }
        },
        Vector3f: function Vector3f(x, y, z) { this.x = x; this.y = y; this.z = z; },
        Matrices: function Matrices() {
            this.translate = function () { return this; };
            this.rotateYDegrees = function () { return this; };
        }
    };
    context.include = function (id) {
        const filename = String(id).replace(/^mtr:scripts\//, '');
        vm.runInContext(fs.readFileSync(path.join(SCRIPT_DIR, filename), 'utf8'), context, {
            filename: filename
        });
    };
    vm.createContext(context);
    return {
        ctx: context,
        calls: calls,
        now: function () { return now; },
        advance: function (ms) { now += ms; }
    };
}

// T27
test('T27', 'MCT-A entrypoint has no seat include/functions and common lifecycle closes resources', function () {
    const env = makeDisplayContext();
    vm.runInContext(fs.readFileSync(path.join(SCRIPT_DIR, 'mct_a_displays.js'), 'utf8'), env.ctx, {
        filename: 'mct_a_displays.js'
    });
    assert.strictEqual(env.ctx.CONFIG.convertibleSeat, false);
    assert.strictEqual(typeof env.ctx.seatCreate, 'undefined');
    assert.strictEqual(typeof env.ctx.seatDispose, 'undefined');
    assert.strictEqual(typeof env.ctx.seatLeftModel, 'undefined');
    // Stub painting/geometry after load while preserving commonRender sequence.
    env.ctx.paintLcd = function () {};
    env.ctx.paintGlow = function () {};
    const carNumbers = [];
    env.ctx.paintCarNumber = function (texture, number) { carNumbers.push(number); };
    env.ctx.paint = function () {};
    env.ctx.windowGlass = function () { return []; };
    env.ctx.doorIndicator = function () { return []; };
    const drawCalls = [];
    env.ctx.QuadDrawCall.create = function () {
        const q = {};
        q.texture = function () { return q; };
        q.renderType = function () { return q; };
        q.normal = function () { return q; };
        q.quad = function () { return q; };
        q.uv = function () { return q; };
        return q;
    };
    const state = {};
    const vehicle = {
        isOnRoute: function () { return false; },
        getMtrVehicle: function () { return { vehicleExtraData: {} }; },
        getSpeedMs: function () { return 0; },
        getRailProgress: function () { return 0; },
        getDoorValue: function () { return 0; },
        isDoorOpening: function () { return false; },
        isReversed: function () { return false; },
        getDepartureIndex: function () { return 0; },
        getThisRouteStops: function () { return new JList([]); },
        getNextRouteStops: function () { return new JList([]); },
        getStops: function () { return new JList([]); },
        getVehicleId: function (car) { return 'mct_a_w_mc'; },
        doorLeftOpen: [false],
        doorRightOpen: [false]
    };
    const ctx = {
        setDataFetchMode: function (mode) { assert.strictEqual(mode, 'ALL'); },
        getMyCars: function () { return [0, 1]; },
        getCarRenderManager: function () {
            return {
                draw: function (obj) { drawCalls.push(obj); },
                drawModel: function () { drawCalls.push('model'); }
            };
        }
    };
    env.ctx.create(ctx, state, vehicle);
    assert.ok(state.lcd && state.glow && state.texture);
    assert.strictEqual(state.seat, undefined);
    env.ctx.render(ctx, state, vehicle);
    assert.ok(state.route.phase === 'OUT_OF_SERVICE');
    assert.strictEqual(json(carNumbers), json([1, 2]));
    assert.strictEqual(state.carNumbers[0].width, env.ctx.carNumberBox.width);
    assert.strictEqual(state.carNumbers[0].height, env.ctx.carNumberBox.height);
    assert.strictEqual(state.carNumbers[0].closed, false);
    env.ctx.dispose(ctx, state, vehicle);
    assert.strictEqual(state.lcd.closed, true);
    assert.strictEqual(state.glow.closed, true);
    assert.strictEqual(state.texture.closed, true);
    assert.strictEqual(state.carNumbers[0].closed, true);
    assert.strictEqual(state.carNumbers[1].closed, true);

});

// T28
test('T28', 'LCD/LED model preserves language cycle, 6-stop window and 30s/10s info timer', function () {
    const env = makeDisplayContext();
    vm.runInContext(fs.readFileSync(path.join(SCRIPT_DIR, 'mct_common.js'), 'utf8'), env.ctx, { filename: 'mct_common.js' });
    vm.runInContext(fs.readFileSync(path.join(SCRIPT_DIR, 'mct_route.js'), 'utf8'), env.ctx, { filename: 'mct_route.js' });
    vm.runInContext(fs.readFileSync(path.join(SCRIPT_DIR, 'mct_lcd.js'), 'utf8'), env.ctx, { filename: 'mct_lcd.js' });
    vm.runInContext(fs.readFileSync(path.join(SCRIPT_DIR, 'mct_led.js'), 'utf8'), env.ctx, { filename: 'mct_led.js' });
    env.ctx.CONFIG = {
        wideMode: 'fixed-wide',
        doorIndicator: true,
        textureBase: 'mtr:mct_a/',
        convertibleSeat: false,
        debugRoute: false
    };
    // Curated palette picks the same contrasting colors as the visual mockups.
    assert.strictEqual(env.ctx.routeMarkerColor(0xc92632), 0x1e6fd9);
    assert.strictEqual(env.ctx.routeMarkerColor(0x1e6fd9), 0xd97700);
    assert.strictEqual(env.ctx.routeMarkerColor(0x00aa00), 0xe02020);
    assert.strictEqual(env.ctx.routeMarkerColor(0xe6b800), 0x151515);
    assert.strictEqual(env.ctx.routeMarkerColor(0xff8c00), 0x1e6fd9);
    assert.strictEqual(env.ctx.routeMarkerColor(0x808080), 0xe02020);
    assert.strictEqual(env.ctx.routeMarkerColor(0x29712f), 0xe02020);
    let lastLcd = null;
    let ledPaint = null;
    let ledPaintCount = 0;
    env.ctx.paintLcd = function (texture, info) { lastLcd = info; };
    env.ctx.paintGlow = function () {};
    env.ctx.paint = function (texture, route, dest, number, color) {
        ledPaint = { route: route, dest: dest, number: number, color: color };
        ledPaintCount++;
    };
    const state = {
        lcd: new env.ctx.GraphicsTexture(2048, 576),
        glow: new env.ctx.GraphicsTexture(2048, 576),
        texture: new env.ctx.GraphicsTexture(512, 384),
        labelCycle: -1,
        labelCache: {},
        stoppedAt: -1,
        lcdWasStopped: false,
        lcdStopKey: '',
        key: '',
        lcdKey: ''
    };
    const stops = [];
    for (let i = 0; i < 8; i++) stops.push({ name: '駅' + i + '|St' + i, platformId: 'p' + i, routeId: 'R1' });
    const view = {
        phase: 'TERMINAL',
        transitionId: 12,
        routeId: '202',
        routeNumberRaw: '快速|Rapid',
        routeNameRaw: '本線|Main Line',
        destinationRaw: '中央駅|Central',
        color: 0x0088ff,
        stops: stops,
        stopIndex: 6,
        mapStartIndex: 2,
        mapIndex: 4,
        stopped: true,
        displayReversed: false,
        targetReversed: false,
        departureNumber: '12',
        outOfService: false
    };
    env.advance(100);
    env.ctx.updateLcdTextures(state, view, 0, env.now());
    assert.strictEqual(lastLcd.stations.length, 6);
    assert.strictEqual(lastLcd.stations[0], '駅2');
    assert.strictEqual(lastLcd.mapIndex, 4);
    assert.strictEqual(lastLcd.route, '快速');
    assert.strictEqual(lastLcd.destination, '中央駅');
    assert.strictEqual(lastLcd.english, false);
    assert.strictEqual(lastLcd.showInfo, false);
    // 5 second language cycle switches to English without changing the window.
    env.ctx.updateLcdTextures(state, view, 1, env.now());
    assert.strictEqual(lastLcd.route, 'Rapid');
    assert.strictEqual(lastLcd.destination, 'Central');
    assert.strictEqual(lastLcd.english, true);
    // 30 s stopped -> info screen, 40 s -> route map again.
    // Commit changes route/transition metadata while the same physical stop continues.
    const committedView = Object.assign({}, view, { routeId: '999', transitionId: 99, phase: 'DEPARTING' });
    env.ctx.updateLcdTextures(state, committedView, 2, env.now());
    env.advance(30000);
    committedView.stopped = true;
    env.ctx.updateLcdTextures(state, committedView, 2, env.now());
    assert.strictEqual(lastLcd.showInfo, true);
    env.advance(10000);
    env.ctx.updateLcdTextures(state, committedView, 3, env.now());
    assert.strictEqual(lastLcd.showInfo, false);
    // When the whole route fits in 6 stops, station names stay fixed (mapStartIndex 0).
    const shortView = Object.assign({}, view, {
        stops: stops.slice(0, 5),
        stopIndex: 4,
        mapStartIndex: 0,
        mapIndex: 4,
        transitionId: 13
    });
    env.ctx.updateLcdTextures(state, shortView, 4, env.now());
    assert.strictEqual(lastLcd.stations.length, 5);
    assert.strictEqual(lastLcd.mapIndex, 4);
    assert.strictEqual(lastLcd.stations[0], '駅0');
    // LED follows the same language cycle and route metadata.
    env.ctx.updateLedTexture(state, view, 0);
    assert.strictEqual(ledPaint.route, '快速');
    assert.strictEqual(ledPaint.dest, '中央駅');
    assert.strictEqual(ledPaint.number, '12');
    assert.strictEqual(ledPaint.color, view.color);
    assert.strictEqual(ledPaintCount, 1);
    env.ctx.updateLedTexture(state, view, 0);
    assert.strictEqual(ledPaintCount, 1);
    env.ctx.updateLedTexture(state, view, 1);
    assert.strictEqual(ledPaint.route, 'Rapid');
    assert.strictEqual(ledPaint.dest, 'Central');
    assert.strictEqual(ledPaintCount, 2);
    const oos = {
        outOfService: true,
        routeNumberRaw: '',
        destinationRaw: '',
        color: 0,
        departureNumber: '99',
        stops: [],
        mapStartIndex: 0,
        mapIndex: 0,
        stopped: false,
        displayReversed: false
    };
    env.ctx.updateLedTexture(state, oos, 0);
    assert.strictEqual(ledPaint.route, '');
    assert.strictEqual(ledPaint.dest, '回送');
    assert.strictEqual(ledPaint.number, '');
    env.ctx.updateLedTexture(state, oos, 1);
    assert.strictEqual(ledPaint.dest, 'Out of Service');
});

// T29
test('T29', 'world-entry type fills from matching metadata and empty type never erases it', function () {
    // World entry: raw route ID is not synced yet, stop routes lack a number API,
    // and only destination/name/color are available at first.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const scene = makeScene({});
        const v = scene.vehicle;
        scene.stopsA.forEach(function (stop) { stop.route.getNumber = undefined; });
        v.rawThisRouteId = '';
        v.thisMeta.routeNumber = null;
        v.thisMeta.destination = null;
        v.thisMeta.routeName = ROUTES[101].routeName;
        v.thisMeta.color = ROUTES[101].color;
        let view = frame(env, state, v, 10);
        assert.strictEqual(state.phase, 'RUNNING');
        assert.strictEqual(view.routeNumberRaw, '');
        assert.strictEqual(view.destinationRaw, ROUTES[101].destination);
        // The route number arrives while the raw route ID is still blank.
        v.thisMeta.routeNumber = ROUTES[101].routeNumber;
        view = frame(env, state, v, 10);
        assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
        assert.strictEqual(view.destinationRaw, ROUTES[101].destination);
    })();
    // A temporary empty route number must not overwrite an established type.
    (function () {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const scene = makeScene({});
        const v = scene.vehicle;
        let view = frame(env, state, v, 10);
        assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
        v.thisMeta.routeNumber = '';
        view = frame(env, state, v, 10);
        assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
        assert.strictEqual(view.destinationRaw, ROUTES[101].destination);
    })();
});

// T31
test('T31', 'chunk reload while stopped at turnback updates route, display and target direction immediately', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    v.reversed = false;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.routeNumberRaw, ROUTES[202].routeNumber);
    assert.strictEqual(view.destinationRaw, ROUTES[202].destination);
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
    assert.strictEqual(view.stopped, true);
});

// T32
test('T32', 'world reload at turnback terminal recovers when raw route ID leads lagging or empty this-route stops', function () {
    function runCase(emptyThisStops) {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const stopsA = makeStops(101, { turnbackAt: 3 });
        const customDestination = '富田|Tomida';
        const stopsB = makeStops(202, { destinationName: customDestination });
        stopsB.forEach(function (stop) {
            stop.route = {
                getId: function () { return '202'; },
                getName: function () { return ROUTES[202].routeName; },
                getColor: function () { return ROUTES[202].color; }
            };
        });
        const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allMode: 'roundUp' });
        const v = scene.vehicle;
        v.rawThisRouteId = '202';
        v.rawNextRouteId = '303';
        v.thisMeta = {
            routeNumber: '普通|Local',
            destination: customDestination,
            routeName: ROUTES[101].routeName,
            color: ROUTES[202].color
        };
        v.nextMeta = { routeNumber: null, destination: null, routeName: null, color: null };
        v.lists.this.setItems(emptyThisStops ? [] : stopsA);
        v.lists.next.setItems([]);
        v.thisPlatformId = String(stopsA[3].platform.getId());
        v.thisStationName = stopsA[3].name;
        v.speed = 0;
        v.rail = 3000;
        v.dwell = 5;
        v.reversed = false;
        const first = frame(env, state, v, 10);
        assert.strictEqual(first.outOfService, false);
        assert.strictEqual(first.phase, 'RUNNING');
        const view = frame(env, state, v, 10);
        assert.strictEqual(state.phase, 'TERMINAL');
        assert.strictEqual(state.transition.committed, true);
        assert.strictEqual(state.active.routeId, '202');
        assert.strictEqual(view.routeId, '202');
        assert.strictEqual(view.outOfService, false);
        assert.strictEqual(view.routeNumberRaw, '普通|Local');
        assert.strictEqual(view.destinationRaw, customDestination);
        assert.strictEqual(view.targetReversed, true);
        assert.strictEqual(view.displayReversed, true);
        assert.strictEqual(view.stops.length, 4);
        assert.strictEqual(view.stops[3].name, ROUTES[202].destination);
    }
    runCase(false);
    runCase(true);
});

// T33
test('T33', 'departure keeps committed turnback direction while isReversed lags, then releases on JCM update', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, { turnbackAt: 3 });
    const stopsB = makeStops(202, { destinationName: '富田|Tomida' });
    const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allMode: 'roundUp' });
    const v = scene.vehicle;
    v.rawThisRouteId = '202';
    v.rawNextRouteId = '303';
    v.thisMeta = {
        routeNumber: '普通|Local',
        destination: '富田|Tomida',
        routeName: ROUTES[101].routeName,
        color: ROUTES[202].color
    };
    v.nextMeta = { routeNumber: null, destination: null, routeName: null, color: null };
    v.lists.this.setItems(stopsA);
    v.lists.next.setItems([]);
    v.thisPlatformId = String(stopsA[3].platform.getId());
    v.thisStationName = stopsA[3].name;
    v.speed = 0;
    v.rail = 3000;
    v.dwell = 5;
    v.reversed = false;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
    // Depart while JCM still reports the incoming direction for a few frames.
    // The committed turnback direction must not revert to the lagging value;
    // the this-route stops still lag on the incoming route here.
    moving(v, 3010, 5, '次一|Next 1');
    view = frame(env, state, v, 10);
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
    view = frame(env, state, v, 20);
    assert.strictEqual(view.targetReversed, true);
    // Once JCM reports the reversed direction, the display follows it immediately.
    v.reversed = true;
    v.lists.this.setItems(stopsB);
    frame(env, state, v, 200);
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
});

// T30
test('T30', 'steady running skips next/all stop lists and throttles this-route snapshots', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeId, '101');
    const firstThis = v.calls.thisStops;
    assert.strictEqual(firstThis, 1);
    assert.strictEqual(v.calls.nextStops, 0);
    assert.strictEqual(v.calls.allStops, 0);
    // Repeated running frames reuse the active snapshot instead of fetching all lists.
    for (let i = 0; i < 5; i++) frame(env, state, v, 20);
    assert.strictEqual(v.calls.thisStops, firstThis);
    assert.strictEqual(v.calls.nextStops, 0);
    assert.strictEqual(v.calls.allStops, 0);
    // The current-route list is refreshed after the steady-running interval.
    env.advance(500);
    frame(env, state, v, 10);
    assert.strictEqual(v.calls.thisStops, firstThis + 1);
    // Approaching the terminal resumes full list observation for connection caching.
    moving(v, 2950, 5, '終着駅|Terminal');
    frame(env, state, v, 10);
    assert.ok(v.calls.nextStops > 0);
    assert.ok(v.calls.allStops > 0);
});

test('LOG', 'debug route logging records transitions with required fields and suppresses repeats', function () {
    const env = makeRouteContext(true);
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'none', turnbackA: true });
    const v = scene.vehicle;
    v.lists.next.setItems([]);
    driveToApproach(env, state, scene);
    arriveAtTerminal(env, state, scene);
    frame(env, state, v, 10);
    frame(env, state, v, 10);
    frame(env, state, v, 10);
    const holds = env.logs.filter(function (line) { return line.indexOf('commit-hold') >= 0; });
    assert.strictEqual(holds.length, 1);
    v.lists.next.setItems(scene.stopsB);
    frame(env, state, v, 10);
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    v.rawThisRouteId = '202';
    v.lists.this.setItems(scene.stopsB);
    v.rawNextRouteId = '';
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    setMeta(v.thisMeta, 202);
    v.reversed = true;
    v.thisPlatformId = '2021';
    v.thisStationName = '次一|Next 1';
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    const text = env.logs.join('\n');
    ['transition-created', 'cache-ready', 'arrived', 'committed', 'departed',
        'transition-released', 'rawThisRouteId=', 'rawNextRouteId=', 'pendingRouteId=',
        'cacheStatus=', 'cacheSource=', 'stationCount=', 'terminalPlatformId=',
        'railProgress=', 'speed=', 'dwell=', 'doorValue=', 'doorOpening=',
        'turnback=', 'baseReversed=', 'targetReversed=', 'actualReversed=', 'reason=']
        .forEach(function (needle) {
            assert.ok(text.indexOf(needle) >= 0, 'missing log field ' + needle);
        });
    assert.ok(text.indexOf('fromPhase=') >= 0 && text.indexOf('toPhase=') >= 0);
});

// T34
test('T34', 'reload stopped at turnback terminal commits on platform evidence alone', function () {
    // Chunk reload while dwelling at the turnback terminal: station name not
    // synced yet, dwell counters zero, and railProgress uses another origin
    // than stop distances.  Arrival must still be recognized from the
    // confirmed stop at the terminal platform.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    stopAt(v, scene.stopsA[3], 0, 9999, { nextStation: '' });
    v.thisStationName = '';
    v.dwell = 0;
    v.door = 0;
    frame(env, state, v, 10);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.routeNumberRaw, ROUTES[202].routeNumber);
    assert.strictEqual(view.targetReversed, true);
});

// T35
test('T35', 'reload turnback commits before next route number arrives, then fills type', function () {
    // At reload the outgoing route number is not exposed yet (nextMeta
    // number null, raw next ID blank, SimplifiedRoute has no number API).
    // The turnback commit must not stall on that; the type fills in once
    // ExtraData catches up, tolerating single-part stop route names.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsB = makeStops(202, { turnbackAt: 3 });
    stopsB.forEach(function (stop) {
        stop.route = {
            getId: function () { return '202'; },
            getName: function () { return '次線'; },
            getColor: function () { return ROUTES[202].color; }
        };
    });
    const scene = makeScene({ stopsB: stopsB, allMode: 'none', turnbackA: true });
    const v = scene.vehicle;
    v.rawNextRouteId = '';
    v.nextMeta.routeNumber = null;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.destinationRaw, ROUTES[202].destination);
    // ExtraData catches up: this route becomes 202 with its number/name.
    v.rawThisRouteId = '202';
    v.rawNextRouteId = '303';
    setMeta(v.thisMeta, 202);
    view = frame(env, state, v, 10);
    assert.strictEqual(view.routeNumberRaw, ROUTES[202].routeNumber);
});

// T36
test('T36', 'reload stopped at origin adopts service even when onRoute is false', function () {
    // At the origin platform railProgress equals the route default position,
    // so JCM reports isOnRoute=false.  The type must still be adopted.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({});
    const v = scene.vehicle;
    v.onRoute = false;
    stopAt(v, scene.stopsA[0], 0, 0, { nextStation: '中間|Middle' });
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.outOfService, false);
    assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
});

// T37
test('T37', 'turnback flag falls back to pending next-route first stop', function () {
    // Active terminal stop lost its turnback flag (synthesized boundary) and
    // ALL stops are unavailable; the pending candidate's first stop (same
    // physical platform) still carries the flag.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    delete stopsA[3].turnbackPlatform;
    const stopsB = makeStops(202, { turnbackAt: 0 });
    const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allMode: 'none' });
    const v = scene.vehicle;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.transition.turnback, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
});

// T38
test('T38', 'reload turnback flips during dwell from stop sequence even when JCM flag reads false', function () {
    // Real-game shape: at reload the stops-data turnback flag at the terminal
    // reads false, yet the outgoing route goes back to the station the train
    // arrived from.  Direction must flip while still stopped, and departure
    // release must tolerate a shorter JCM this-route list.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    const stopsB = makeStops(202, {
        names: ['終着駅|Terminal', '手前|Before', '中間|Middle', '始発|Origin'],
        platforms: ['1013', '1012', '1011', '1010']
    });
    const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allMode: 'none' });
    const v = scene.vehicle;
    stopAt(v, stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    v.reversed = false;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.transition.turnback, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
    // Departure: JCM flips isReversed and its this-route list is shorter
    // than the committed snapshot; release must still complete.
    v.reversed = true;
    v.rawThisRouteId = '202';
    v.lists.this.setItems(stopsB.slice(0, 2));
    moving(v, 3010, 5, '手前|Before');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.displayReversed, true);
});

// T39
function withHiddenRoutes(env, hiddenIds) {
    // Mirror MTR's client route set: Route.getId() values are what getHidden()
    // is read from, and scripts reach them through MTRClientData.getInstance().
    const routes = hiddenIds.map(function (id) {
        return {
            getId: function () { return id; },
            getHidden: function () { return true; }
        };
    });
    routes.push({ getId: function () { return '999'; }, getHidden: function () { return false; } });
    env.ctx.MTRClientData = {
        getInstance: function () {
            return {
                routes: {
                    iterator: function () {
                        let index = 0;
                        const list = routes.slice();
                        return {
                            hasNext: function () { return index < list.length; },
                            next: function () { return list[index++]; }
                        };
                    }
                }
            };
        }
    };
}

test('T39', 'hidden next route ends the service instead of starting a normal run', function () {
    // MTR hands over the next route at the terminal.  When that route has
    // "Hide Route" set it must be switched to exactly like any other next route
    // but end in OUT_OF_SERVICE (回送) rather than a normal RUNNING service.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    withHiddenRoutes(env, ['202']);
    v.reversed = false;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    // The hidden next route was committed, so the service ends immediately.
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(state.transition, null);
    assert.strictEqual(view.outOfService, true);
    assert.strictEqual(view.routeId, '');
    // It must stay out of service while the hidden route is still selected.
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(view.outOfService, true);
});

test('T40', 'starting service on a hidden route stays out of service until it is released', function () {
    // World entry / reload directly on a hidden route: the origin snapshot must
    // not be adopted as a normal run.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    withHiddenRoutes(env, ['101']);
    v.onRoute = true;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(view.outOfService, true);
    // Once MTR hands over a visible route the normal start path takes over.
    withHiddenRoutes(env, []);
    reassignCurrentRoute(v, '202', scene.stopsB, '', []);
    frame(env, state, v, 10);
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.outOfService, false);
});

test('T41', 'a hidden handover does not block a later return to the previous route', function () {
    // Loop operation: 101 (visible) -> 202 (hidden) -> 101 again.  Once JCM
    // reports the hidden route, the handover is over, so returning to 101 must
    // start a normal service again.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    withHiddenRoutes(env, ['202']);
    v.reversed = false;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    // JCM now reports the hidden route itself: the handover is finished.
    v.rawThisRouteId = '202';
    v.lists.this.setItems(scene.stopsB);
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    // MTR then hands the original route back with its flag cleared.
    withHiddenRoutes(env, []);
    reassignCurrentRoute(v, '101', scene.stopsA, '202', scene.stopsB);
    v.speed = 0;
    v.rail = 0;
    v.thisPlatformId = '1010';
    v.thisStationName = '始発|Origin';
    frame(env, state, v, 10);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeId, '101');
    assert.strictEqual(view.outOfService, false);
});

test('T42', 'hidden next route ends the service even when its stop data is empty', function () {
    // Real MTR removes a hidden route from SimplifiedRoute.addToList(), so
    // here JCM exposes no next-route stops or metadata for it.  (In other
    // JCM states a hidden route's stops can exist with every stop route
    // null instead; T47 covers that shape.)  The handover must be detected
    // from the raw next route id instead of waiting for a commit that can
    // never become ready.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    const scene = makeScene({ stopsA: stopsA, stopsB: [], allMode: 'none' });
    const v = scene.vehicle;
    // MTR reports the hidden route as next, but nothing else about it.
    v.rawNextRouteId = '202';
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    withHiddenRoutes(env, ['202']);
    v.reversed = false;
    stopAt(v, stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(view.outOfService, true);
    assert.strictEqual(view.routeId, '');
});

test('T43', 'turnback from stop sequence tolerates a skip-only station before the previous stop', function () {
    // Incoming stops skip a station that the outgoing local route serves
    // first: Terminal -> SkipOnly -> Before -> ...  The outgoing second stop
    // is not the incoming previous stop, but the sequence still runs back
    // along the incoming stops, so the LCD direction must flip.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    const stopsB = makeStops(202, {
        names: ['終着駅|Terminal', '途中|SkipOnly', '手前|Before', '始発|Origin'],
        platforms: ['1013', '2029', '1012', '1010']
    });
    const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allMode: 'none' });
    const v = scene.vehicle;
    v.reversed = false;
    stopAt(v, stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.transition.turnback, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
});

test('T44', 'reliable turnback direction is not undone by lagging isReversed at departure', function () {
    // Normal (non-reload) turnback: the direction captured during the
    // approach is trustworthy.  At departure JCM can switch the raw route
    // id and this-route stops before isReversed flips; that lagging value
    // must not overwrite the committed target or release the transition.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    driveToApproach(env, state, scene);
    let view = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.transition.baseReversed, false);
    assert.strictEqual(view.targetReversed, true);
    // Departure with JCM route data already switched but isReversed lagging.
    v.rawThisRouteId = '202';
    v.lists.this.setItems(scene.stopsB);
    v.rawNextRouteId = '303';
    setMeta(v.thisMeta, 202);
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    view = frame(env, state, v, 200);
    assert.strictEqual(state.transition.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
    assert.notStrictEqual(state.phase, 'RUNNING');
    // Once isReversed catches up the handoff releases with the same direction.
    v.reversed = true;
    frame(env, state, v, 200);
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.displayReversed, true);
    assert.strictEqual(view.targetReversed, true);
});

test('T45', 'provisional reload direction reconciles despite platform and route-id gaps in this stops', function () {
    // Reload after JCM already flipped: the captured base is post-flip, so
    // the provisional target is wrong and must be corrected from the live
    // value at departure.  The observed this-route list may report a
    // different first platform and a missing stop route id; station order
    // alone must be enough to confirm the switch.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp', turnbackA: true });
    const v = scene.vehicle;
    v.reversed = true;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.targetReversed, false);
    const observedB = makeStops(202, {
        platforms: ['9999', '2021', '2022', '2030'],
        routeNullAt: 0
    });
    v.rawThisRouteId = '202';
    v.lists.this.setItems(observedB);
    v.rawNextRouteId = '';
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    setMeta(v.thisMeta, 202);
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.displayReversed, true);
    assert.strictEqual(view.targetReversed, true);
});

test('T46', 'chunk-load type fills from client route data while VehicleExtraData is empty', function () {
    // After a chunk load the client VehicleExtraData copy can stay empty
    // until the next stop-index sync: no raw route id, no this/next meta,
    // and SimplifiedRoute stops carry no route number.  The client route
    // set already synced to this client exposes the number per route id,
    // so the type must be visible from the first frames instead of staying
    // blank until the next station.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({});
    const v = scene.vehicle;
    scene.stopsA.forEach(function (stop) { stop.route.getNumber = undefined; });
    v.rawThisRouteId = '';
    v.rawNextRouteId = '';
    v.thisMeta = { routeNumber: null, destination: null, routeName: null, color: null };
    v.nextMeta = { routeNumber: null, destination: null, routeName: null, color: null };
    const clientRoutes = [{
        getId: function () { return '101'; },
        getHidden: function () { return false; },
        getRouteNumber: function () { return ROUTES[101].routeNumber; }
    }, {
        getId: function () { return '202'; },
        getHidden: function () { return false; },
        getRouteNumber: function () { return ROUTES[202].routeNumber; }
    }];
    env.ctx.MTRClientData = {
        getInstance: function () {
            return {
                routes: {
                    iterator: function () {
                        let index = 0;
                        const list = clientRoutes.slice();
                        return {
                            hasNext: function () { return index < list.length; },
                            next: function () { return list[index++]; }
                        };
                    }
                }
            };
        }
    };
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
    view = frame(env, state, v, 10);
    assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
    // A temporary empty ExtraData number must not erase the filled type.
    v.thisMeta.routeNumber = '';
    view = frame(env, state, v, 10);
    assert.strictEqual(view.routeNumberRaw, ROUTES[101].routeNumber);
});

test('T47', 'hidden next route with stops present but route null ends service instead of running', function () {
    // Real JCM shape for a hidden route: the stop list exists and platforms
    // are fetched, but every stop's route is null.  The verdict needs the
    // sustain window, so the commit may momentarily proceed; departure
    // must still end in OUT_OF_SERVICE instead of a normal run.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsB = makeStops(202, { routeNullAll: true });
    const scene = makeScene({ stopsB: stopsB, allMode: 'none' });
    const v = scene.vehicle;
    v.stopsFullyFetched = true;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    let view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(view.routeId, '202');
    // Staying stopped past the sustain window alone does not switch yet;
    // the handoff gate at departure applies the settled verdict.
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    assert.strictEqual(state.phase, 'TERMINAL');
    v.rawThisRouteId = '202';
    v.lists.this.setItems(stopsB);
    v.rawNextRouteId = '';
    v.lists.next.setItems([]);
    setMeta(v.thisMeta, 202);
    moving(v, 3010, 5, '次一|Next 1');
    frame(env, state, v, 10);
    frame(env, state, v, 200);
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(view.outOfService, true);
});

test('T48', 'depot exit on a hidden route stays out of service until a visible route is handed over', function () {
    // 出庫: the vehicle starts on a hidden depot-exit route.  Its stops are
    // fetched with platforms but every stop route is null, so the route
    // must never be adopted as a normal service.  When MTR hands over the
    // visible service route, adoption proceeds normally.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    const hiddenStops = makeStops(101, { routeNullAll: true });
    const scene = makeScene({ stopsA: stopsA, allMode: 'none' });
    const v = scene.vehicle;
    v.lists.this.setItems(hiddenStops);
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    v.rawThisRouteId = '901';
    v.rawNextRouteId = '101';
    v.stopsFullyFetched = true;
    moving(v, 100, 5, '始発|Origin');
    frame(env, state, v, 10);
    frame(env, state, v, 10);
    frame(env, state, v, 1200);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    // Handover to the visible service route.
    v.rawThisRouteId = '101';
    v.rawNextRouteId = '202';
    v.lists.this.setItems(stopsA);
    v.lists.next.setItems(scene.stopsB);
    setMeta(v.thisMeta, 101);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeId, '101');
    assert.strictEqual(view.outOfService, false);
});

test('T49', 'running route re-evaluates to out of service when its stops carry no route', function () {
    // A hidden route adopted before the verdict settled (or handed over
    // while already running) must still end the service once the stop
    // data sustain confirms it, instead of running forever.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    startRoute(env, state, v);
    assert.strictEqual(state.phase, 'RUNNING');
    const hiddenStops = makeStops(202, { routeNullAll: true });
    v.stopsFullyFetched = true;
    v.rawThisRouteId = '202';
    v.rawNextRouteId = '';
    v.lists.this.setItems(hiddenStops);
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    setMeta(v.thisMeta, 202);
    moving(v, 1500, 5, '中間|Middle');
    frame(env, state, v, 10);
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(view.outOfService, true);
});

test('T50', 'visible route adopts even when client simplified routes are empty', function () {
    // Absence from the client simplified-route set alone must never block
    // a visible route: at chunk load that set can be empty while JCM stop
    // data already carries the stop routes.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({});
    const v = scene.vehicle;
    scene.stopsA.forEach(function (stop) { stop.route.getNumber = undefined; });
    v.thisMeta.routeNumber = null;
    const emptySet = {
        iterator: function () {
            return {
                hasNext: function () { return false; },
                next: function () { return null; }
            };
        }
    };
    env.ctx.MTRClientData = {
        getInstance: function () { return { routes: emptySet, simplifiedRoutes: emptySet }; }
    };
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(view.routeId, '101');
    assert.strictEqual(view.outOfService, false);
});

function makeKnownRoutesClientData(knownIds) {
    function setOf(routes) {
        return {
            iterator: function () {
                let index = 0;
                const list = routes.slice();
                return {
                    hasNext: function () { return index < list.length; },
                    next: function () { return list[index++]; }
                };
            }
        };
    }
    return {
        getInstance: function () {
            return {
                routes: setOf([]),
                simplifiedRoutes: setOf(knownIds.map(function (id) {
                    return { getId: function () { return id; } };
                }))
            };
        }
    };
}

test('T51', 'inbound route stops without platforms reach out of service via the weak tier', function () {
    // Depot/inbound routes legitimately have stops without platforms and
    // JCM may never report the fetch fully complete, so the strong tier
    // stays unknown forever.  The weak tier (all stop routes null, route
    // absent from the known simplified set) must settle it after the
    // longer sustain window instead.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'roundUp' });
    const v = scene.vehicle;
    env.ctx.MTRClientData = makeKnownRoutesClientData(['101']);
    startRoute(env, state, v);
    assert.strictEqual(state.phase, 'RUNNING');
    const weakStops = makeStops(202, { routeNullAll: true });
    weakStops.forEach(function (stop) { stop.platform = null; });
    v.stopsFullyFetched = false;
    v.rawThisRouteId = '202';
    v.rawNextRouteId = '';
    v.lists.this.setItems(weakStops);
    v.lists.next.setItems([]);
    v.lists.all.setItems([]);
    setMeta(v.thisMeta, 202);
    moving(v, 1500, 5, '中間|Middle');
    frame(env, state, v, 10);
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    assert.strictEqual(state.phase, 'RUNNING');
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
});

test('T52', 'inbound handover with empty stop list ends service via the weak tier', function () {
    // Inbound/depot routes can also expose no stop list at all on the
    // client.  With the known simplified-route set present and the raw
    // next route absent from it, the sustained weak verdict must end the
    // service at the terminal instead of waiting for a commit that can
    // never be built.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    const scene = makeScene({ stopsA: stopsA, stopsB: [], allMode: 'none' });
    const v = scene.vehicle;
    env.ctx.MTRClientData = makeKnownRoutesClientData(['101']);
    v.stopsFullyFetched = true;
    stopAt(v, stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    frame(env, state, v, 1000);
    frame(env, state, v, 1000);
    assert.strictEqual(state.phase, 'TERMINAL');
    const view = frame(env, state, v, 1100);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(view.outOfService, true);
});

test('T53', 'JCM 2.2.5 hidden next route is detected from allStops despite getNextRouteStops NPE', function () {
    // JCM 2.2.5 iterates allStops inside getNextRouteStops and dereferences
    // stop.route; a hidden route stop (route == null) makes the call throw.
    // Visibility must come from getStops() instead, where hidden stops keep
    // route == null while visible stops carry their route id.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsB = makeStops(202, { routeNullAll: true });
    const scene = makeScene({ stopsB: stopsB, allMode: 'roundUp' });
    const v = scene.vehicle;
    v.throwOn.getNextRouteStops = 'NullPointerException';
    v.stopsFullyFetched = true;
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    frame(env, state, v, 600);
    frame(env, state, v, 600);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    assert.strictEqual(view.outOfService, true);
    assert.strictEqual(v.calls.nextStops, 1);
});

test('T54', 'visible next route still commits from allStops when JCM 2.2.5 getNextRouteStops throws', function () {
    // A hidden route later in the same depot cycle makes getNextRouteStops
    // throw even when the immediate next route is visible.  The visible
    // connection must still be recovered from allStops.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    const stopsB = makeStops(202, {});
    const hiddenStops = makeStops(303, { routeNullAll: true });
    const allItems = buildAll(stopsA, stopsB, 'roundUp').concat(hiddenStops.slice(1));
    const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allItems: allItems });
    const v = scene.vehicle;
    v.throwOn.getNextRouteStops = 'NullPointerException';
    v.stopsFullyFetched = true;
    driveToApproach(env, state, scene);
    const view = arriveAtTerminal(env, state, scene);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(v.calls.nextStops, 1);
});

test('T59', 'direct depot entry ends service at the last stop even without route IDs on approach', function () {
    for (const mode of ['depot', 'limited', 'error', 'next-platform']) {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const scene = makeScene({ allMode: 'adjacent', stopsB: [], nextMetaMissing: true });
        const v = scene.vehicle;
        v.stopsFullyFetched = mode !== 'limited';
        v.rawThisRouteId = v.rawNextRouteId = '';
        v.thisPlatformId = v.thisStationName = '';
        v.nextPlatformId = mode === 'next-platform' ? '2021' : '';
        if (mode === 'error') v.throwOn.getNextRouteId = 'NullPointerException';
        moving(v, 2946, 11, '');
        assert.strictEqual(startRoute(env, state, v).outOfService, false);
        assert.strictEqual(state.phase, 'APPROACHING');
        moving(v, 3000, 0, '');
        frame(env, state, v, 2000);
        v.opening = true;
        v.door = 1;
        assert.strictEqual(frame(env, state, v, 1200).outOfService, mode === 'depot', mode);
        moving(v, 3010, 5, '');
        if (mode === 'depot') {
            assert.strictEqual(frame(env, state, v, 2000).outOfService, true);
            v.rawThisRouteId = '202';
            v.lists.this.setItems(makeStops(202, {}));
            assert.strictEqual(frame(env, state, v, 10).routeId, '202');
        }
    }
});

test('T60', 'transiently missing next route at a turnback does not end service', function () {
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const scene = makeScene({ allMode: 'adjacent' });
    const v = scene.vehicle;
    v.stopsFullyFetched = true;
    driveToApproach(env, state, scene);
    v.lists.next.setItems([]);
    v.rawThisRouteId = v.rawNextRouteId = '';
    v.nextPlatformId = v.nextStationName = '';
    stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    assert.strictEqual(frame(env, state, v, 10).outOfService, false);
    assert.strictEqual(frame(env, state, v, 500).outOfService, false);
    v.rawThisRouteId = v.rawNextRouteId = '202';
    v.nextPlatformId = '2023';
    v.lists.next.setItems(scene.stopsB);
    const view = frame(env, state, v, 10);
    assert.strictEqual(view.outOfService, false);
    assert.strictEqual(view.routeId, '202');
});

test('T58', 'depot arrival with cleared IDs retains only a confirmed hidden handoff', function () {
    for (const mode of ['confirmed', 'candidate', 'error', 'replaced']) {
        const env = makeRouteContext();
        const state = env.ctx.routeCreate();
        const scene = makeScene({ stopsB: makeStops(202, { routeNullAll: true }), allMode: 'roundUp' });
        const v = scene.vehicle;
        env.ctx.MTRClientData = makeKnownRoutesClientData(['101']);
        v.stopsFullyFetched = true;
        v.throwOn.getNextRouteStops = 'NullPointerException';
        driveToApproach(env, state, scene);
        assert.strictEqual(frame(env, state, v, mode === 'candidate' ? 10 : 2000).outOfService, false);
        if (mode === 'replaced') {
            v.rawNextRouteId = '303';
            frame(env, state, v, 10);
        }
        v.rawThisRouteId = '';
        v.rawNextRouteId = '';
        if (mode === 'error') v.throwOn.getThisRouteId = 'NullPointerException';
        stopAt(v, scene.stopsA[3], 0, 3000, { nextStation: '' });
        v.dwell = 5;
        assert.strictEqual(frame(env, state, v, 10).outOfService, mode === 'confirmed', mode);
        assert.strictEqual(frame(env, state, v, 5000).outOfService, mode === 'confirmed', mode);
    }
});

test('T55', 'turnback after a hidden depot route is passed uses getNextRouteStops again and flips direction', function () {
    // JCM 2.2.5 only throws from getNextRouteStops while scanning a hidden
    // stop ahead of the next stop index.  Once the hidden depot-exit route
    // is behind the vehicle, the API must be tried again; latching the
    // failure would drop the NEXT candidate at the next turnback and can
    // leave the committed direction unflipped.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    state.observation.nextStopsApiFailed = true;
    const hiddenStops = makeStops(303, { routeNullAll: true, distances: [0, 1000, 2000, 2500] });
    const stopsA = makeStops(101, { turnbackAt: 3 });
    const stopsB = makeStops(202, {});
    const allItems = hiddenStops.concat(buildAll(stopsA, stopsB, 'roundUp'));
    const scene = makeScene({ stopsA: stopsA, stopsB: stopsB, allItems: allItems });
    const v = scene.vehicle;
    v.stopsFullyFetched = true;
    v.reversed = false;
    stopAt(v, stopsA[3], 0, 3000, { nextStation: '' });
    v.dwell = 5;
    frame(env, state, v, 10);
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'TERMINAL');
    assert.strictEqual(state.transition.committed, true);
    assert.strictEqual(state.pending.source, 'NEXT');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.targetReversed, true);
    assert.strictEqual(view.displayReversed, true);
});

test('T56', 'visible route adopts immediately from allStops while getThisRouteStops still holds a hidden route stop list', function () {
    // Hidden -> visible handover at a shared terminal: ExtraData already
    // names the visible outgoing route, but JCM 2.2.5 getThisRouteStops()
    // still returns the hidden incoming route's stops (route == null).
    // Rebuild the visible route stops from allStops and adopt while stopped
    // so the destination sign changes before departure.
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsB = makeStops(202, {});
    const hiddenStops = makeStops(202, { routeNullAll: true });
    hiddenStops.forEach(function (stop) {
        stop.name = '回送|Deadhead ' + stop.name;
        stop.platform = platformObject('H' + (stop.platform ? stop.platform.getId() : ''));
    });
    // JCM full stops data drops the duplicate shared boundary stop from
    // allStops and attaches the visible route's first stop as roundUpRoute.
    hiddenStops[hiddenStops.length - 1].roundUpRoute = stopsB[0];
    const allItems = hiddenStops.concat(stopsB.slice(1));
    const scene = makeScene({ stopsA: makeStops(101, {}), stopsB: stopsB, allItems: allItems });
    const v = scene.vehicle;
    v.rawThisRouteId = '202';
    v.rawNextRouteId = '';
    v.thisPlatformId = '';
    v.thisStationName = '';
    v.thisMeta.routeNumber = ROUTES[202].routeNumber;
    v.thisMeta.destination = ROUTES[202].destination;
    v.thisMeta.routeName = ROUTES[202].routeName;
    v.thisMeta.color = ROUTES[202].color;
    v.lists.this.setItems(hiddenStops);
    v.lists.next.setItems([]);
    v.stopsFullyFetched = true;
    v.reversed = true;
    moving(v, 1500, 0, '次一|Next 1');
    const view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.active.routeId, '202');
    assert.strictEqual(view.routeId, '202');
    assert.strictEqual(view.destinationRaw, ROUTES[202].destination);
    assert.strictEqual(view.displayReversed, true);
    assert.strictEqual(json(state.active.stops.map(function (stop) { return stop.name; })),
        json(ROUTE_STATIONS[202].names));
});

test('T57', 'start adoption waits out limited JCM stops data instead of adopting the next route', function () {
    // JCM's limited StopsData has distance -1 and can map getThisRouteStops
    // to the next route while the vehicle is still on the incoming route.
    // Wait for the full stops response instead of starting service with
    // the outgoing route (which loses the turnback transition/direction).
    const env = makeRouteContext();
    const state = env.ctx.routeCreate();
    const stopsA = makeStops(101, {});
    const stopsB = makeStops(202, {});
    const limitedB = makeStops(202, {});
    limitedB.forEach(function (stop) { stop.distance = null; });
    const limitedA = makeStops(101, {});
    limitedA.forEach(function (stop) { stop.distance = null; });
    const scene = makeScene({
        stopsA: stopsA,
        stopsB: stopsB,
        allItems: limitedA.concat(limitedB)
    });
    const v = scene.vehicle;
    v.stopsFullyFetched = false;
    v.rawThisRouteId = '101';
    v.rawNextRouteId = '202';
    v.lists.this.setItems(limitedB);
    v.lists.next.setItems([]);
    frame(env, state, v, 10);
    frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'OUT_OF_SERVICE');
    assert.strictEqual(state.active, null);
    // Full stops data arrives before the wait timeout: adopt the incoming route.
    v.stopsFullyFetched = true;
    v.lists.this.setItems(stopsA);
    v.rawNextRouteId = '202';
    v.lists.next.setItems(stopsB);
    let view = frame(env, state, v, 10);
    view = frame(env, state, v, 10);
    assert.strictEqual(state.phase, 'RUNNING');
    assert.strictEqual(state.active.routeId, '101');
    assert.strictEqual(view.routeId, '101');
});

let failed = 0;
for (const item of tests) {
    try {
        item.fn();
        console.log(item.id + ' PASS ' + item.name);
    } catch (error) {
        failed++;
        console.error(item.id + ' FAIL ' + item.name);
        console.error(error && error.stack ? error.stack : error);
    }
}
console.log('\n' + (tests.length - failed) + '/' + tests.length + ' tests passed');
if (failed) process.exit(1);
