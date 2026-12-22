/**
 * Limits on event dates, shared by the server checks and the create form.
 *
 * Kept free of imports so that the form doesn't pull `rrule` into the browser.
 */
const DAY = 86_400_000;

export const MIN_EVENT_YEAR = 1970;
export const MAX_EVENT_YEAR = 2100;
export const MIN_EVENT_DATE = Date.UTC(MIN_EVENT_YEAR, 0, 1);
export const MAX_EVENT_DATE = Date.UTC(MAX_EVENT_YEAR, 0, 1);

// A long event that repeats is in progress many times over, and every one of
// those instances would be returned.
export const MAX_REPEATING_DAYS = 31;
export const MAX_REPEATING_DURATION = MAX_REPEATING_DAYS * DAY;
