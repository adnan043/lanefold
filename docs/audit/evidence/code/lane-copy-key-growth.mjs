// How many "Copy lane" calls in a row (each copy placed right after the source, before the previous copy:
// lane-actions.ts:135 generateKeyBetween(source.position, source.next)) until the key exceeds VarChar(64)?
// Usage: node lane-copy-key-growth.mjs <path to fractional-indexing module>
const {generateKeyBetween} = await import(process.argv[2]);
let source = 'a0', next = 'a1', n = 0, key;
do { key = generateKeyBetween(source, next); next = key; n++; } while (key.length <= 64 && n < 100000);
console.log(`copy #${n} produces a ${key.length}-char key (column VarChar(64); keyOrNull's MAX_KEY_LENGTH 48 is reached at a lower count)`);
