// Shared by tokenization and emphasis. Match the original Unicode characters
// without normalizing the string, since annotation offsets use its UTF-16 units.
const hyphen = /[-\u00ad\u2010\u2011\u2013]/u.source;
const letters = /\p{Script=Latin}[\p{Script=Latin}\p{M}]*/u.source;
const capitals = /(?:\p{Lu}\p{M}*){2,}/u.source;
const version = /\d+(?:\.\d+)*[\p{Script=Latin}\p{M}\d]*/u.source;
const join = `(?:${hyphen}|['’])`;

// Check numeric model names before ordinary words so GPT-4o stays clickable
// as a single term. The optional lowercase s is a plural, not a new stem.
export const latinWord = `(?:${capitals}${hyphen}?${version}|${letters}${hyphen}${version}|${letters})(?:${join}${letters})*`;
export const acronymPrefix = new RegExp(`^${capitals}(?:s|${version})?(?=$|${join})`, 'u');
export const hyphenParts = new RegExp(`(${hyphen})`, 'u');
