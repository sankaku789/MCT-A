// JCM 2.2 vehicle script entry point for MCT-A (narrow and wide bodies).
var CONFIG = {
    wideMode: 'by-id',
    doorIndicator: false,
    textureBase: 'mtr:mct_a/',
    convertibleSeat: false,
    debugRoute: false
};

include(Resources.id('mtr:scripts/mct_common.js'));
include(Resources.id('mtr:scripts/mct_route.js'));
include(Resources.id('mtr:scripts/mct_lcd.js'));
include(Resources.id('mtr:scripts/mct_led.js'));
include(Resources.id('mtr:scripts/mct_glass.js'));

function create(ctx, state, vehicle) {
    commonCreate(ctx, state, vehicle);
}

function render(ctx, state, vehicle) {
    commonRender(ctx, state, vehicle);
}

function dispose(ctx, state, vehicle) {
    commonDispose(ctx, state, vehicle);
}
