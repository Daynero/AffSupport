/**
 * A launch's own «assignee» and «work status» are out of the interface (owner, 2026-12-20).
 *
 * Production, thirty days: of 497 launches not one had an assignee or a work status other than
 * the default — nothing in the interface ever set them, and the only thing left on screen was a
 * filter by a field that is always empty, which answered any choice with an empty list. Who does
 * a launch and how far it is belongs to the task it was started from (089).
 *
 * Hidden, not removed: the columns, the functions and the client calls stay. Set `filterShown`
 * to bring the filter back.
 */
export const launchPeople = { filterShown: false };
