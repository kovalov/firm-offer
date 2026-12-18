// A count with the correct word form, such as "1 shop" or "3 shops".

/**
 * Return the count and the word: the singular form for 1, the plural form for all other
 * counts. The plural is the singular with "s", unless the caller gives another plural.
 */
export function countText(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
