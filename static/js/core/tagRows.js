// The rows of the tag table in the edit view. No DOM.
import { isNeededTag } from "../engine/tags.js"

// Shown without editing the tags, in this order.
const INTERESTING_KEYS = ["fixme", "note", "from", "via", "to", "network", "operator", "roundtrip"]

// Every tag, in the order the relation has them, then those the user added:
// [{ key, value, original }]. value: as it is now; original: as it is on
// OpenStreetMap; either is null without the tag. A tag that was taken off
// keeps its row, with the value null.
export const tagRows = (relationTags, tags) => {
    const keys = new Set([...Object.keys(relationTags), ...Object.keys(tags)])
    const valueIn = (from, key) => (Object.hasOwn(from, key) ? from[key] : null)
    return [...keys].map((key) => ({ key, value: valueIn(tags, key), original: valueIn(relationTags, key) }))
}

// The rows to show while the tags are being edited: all of them, with the tags
// that cannot be taken off first. tags: as they are now.
export const editRows = (rows, tags) => {
    const needed = rows.filter((row) => isNeededTag(tags, row.key))
    return [...needed, ...rows.filter((row) => !needed.includes(row))]
}

// The few rows to show when the tags are not being edited: the interesting
// ones, and everything the user changed, so that no change goes unseen.
export const summaryRows = (rows) => {
    const byKey = new Map(rows.map((row) => [row.key, row]))
    const interesting = INTERESTING_KEYS.map((key) => byKey.get(key)).filter(Boolean)
    return [...interesting, ...rows.filter((row) => row.value !== row.original && !INTERESTING_KEYS.includes(row.key))]
}
