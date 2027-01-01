// What kind of screen the 3D view is on. No 3D imports, so the section can use it before the 3D chunk loads.

/** The app's phone layout starts below this width (the `max-width: 680px` media queries in the stylesheets). */
export const PHONE_SCREEN_QUERY = '(max-width: 680px)';

/**
 * Whether the screen is phone-sized: the section then keeps the stand-in cars and never downloads the car model
 * (spec: "Performance on computers and phones"). Read once when the 3D view opens.
 */
export const isPhoneScreen = (): boolean => globalThis.matchMedia?.(PHONE_SCREEN_QUERY).matches ?? false;
