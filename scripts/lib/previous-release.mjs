// @ts-check
// Which published release a new build has to upgrade from.

/** @param {string} version */
const numbers = version => version.split('.').map(Number);

/** @param {string} left @param {string} right */
function compare(left, right) {
  const [a, b] = [numbers(left), numbers(right)];
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * Released versions older than `current`, newest first. Tags that are not a
 * plain `vX.Y.Z` are not releases.
 *
 * @param {string[]} tags
 * @param {string} current
 * @returns {string[]}
 */
export function olderVersions(tags, current) {
  return tags
    .map(tag => /^v(\d+\.\d+\.\d+)$/u.exec(tag.trim())?.[1])
    .filter(version => version !== undefined)
    .filter(version => compare(version, current) < 0)
    .sort((left, right) => compare(right, left));
}

/**
 * The same artifact on another release: the version is in the tag and the name.
 *
 * @param {string} url
 * @param {string} current
 * @param {string} version
 */
export function downloadUrlFor(url, current, version) {
  return url.replaceAll(`v${current}`, `v${version}`);
}
