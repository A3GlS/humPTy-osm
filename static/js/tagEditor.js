// The relation's tags in the edit view: a few of them to read, and all of them
// with "Edit tags", to change a value, add a tag or take one off. Each is a
// change in the session like any other, with undo.
import { tagEntry } from "./core/history.js"
import { editRows, summaryRows, tagRows } from "./core/tagRows.js"
import { isNeededTag, newKeyProblem, tagChangeProblem, tagValue } from "./engine/tags.js"
import { session } from "./session.js"

const rowsElement = document.getElementById("edit-tags")
const addRow = document.getElementById("edit-tags-add")
const addKey = addRow.querySelector("input[name=tag-key]")
const addValue = addRow.querySelector("input[name=tag-value]")
const addBtn = addRow.querySelector("button")
const problemElement = document.getElementById("edit-tags-problem")
const toggleBtn = document.getElementById("edit-tags-toggle")

let editing = false

const showProblem = (problem) => {
    problemElement.innerText = problem ?? ""
    problemElement.classList.toggle("d-none", !problem)
}

// Gives the tag a value, or takes it off (null). Returns whether it could.
const setTag = (key, value) => {
    const problem = tagChangeProblem(session.tags, key, value)
    showProblem(problem)
    if (problem) return false

    const verb = value === null ? "Remove" : tagValue(session.tags, key) === null ? "Add" : "Change"
    session.commit(tagEntry(`${verb} tag ${key}`, key, value, session))
    return true
}

// --- the rows ---

const element = (tag, className, text = "") => {
    const result = document.createElement(tag)
    result.className = className
    result.innerText = text
    return result
}

const createRow = (key) => {
    const row = document.createElement("tr")
    const valueCell = element("td", "value")
    const text = element("span", "")
    const input = element("input", "form-control form-control-sm")
    const original = element("div", "original")
    const buttonCell = element("td", "tag-button")
    const button = element("button", "btn btn-sm btn-link")
    const icon = element("span", "ph")

    input.type = "text"
    input.spellcheck = false
    input.autocomplete = "off"
    input.setAttribute("aria-label", `Value of ${key}`)
    button.type = "button"
    icon.setAttribute("aria-hidden", "true")
    button.appendChild(icon)
    buttonCell.appendChild(button)
    valueCell.append(text, input, original)
    row.append(element("td", "key", key), valueCell, buttonCell)

    // a value that cannot be is put back: what is on the screen is what is uploaded
    input.onchange = () => {
        if (!session.tags) return
        const value = input.value.trim()
        if (!setTag(key, value)) input.value = tagValue(session.tags, key) ?? ""
        else input.value = value
    }

    button.onclick = () => setTag(key, tagValue(session.tags, key) === null ? tagValue(session.relationTags, key) : null)

    let shown = null // the value in the input, so that what is being typed is left alone
    const update = ({ value, original: before }) => {
        const removed = value === null
        row.className = removed ? "tag-removed" : value !== before ? "tag-changed" : ""

        text.innerText = value ?? before
        text.classList.toggle("d-none", editing && !removed)
        input.classList.toggle("d-none", !editing || removed)
        if (shown !== value) input.value = value ?? ""
        shown = value

        original.innerText = removed ? "" : before === null ? "new" : value !== before ? `was ${before}` : ""

        // no button for a tag that cannot be taken off: the value gets its place
        const needed = editing && isNeededTag(session.tags, key)
        buttonCell.classList.toggle("d-none", !editing || needed)
        valueCell.colSpan = needed ? 2 : 1
        icon.className = `ph ${removed ? "ph-undo" : "ph-x"}`
        button.classList.toggle("text-danger", !removed)
        button.title = removed ? `Put the tag ${key} back` : `Remove the tag ${key}`
        button.setAttribute("aria-label", button.title)
    }

    return { row, update }
}

const nameRow = document.createElement("tr")
const nameCell = element("td", "fw-bold")
nameCell.colSpan = 2
nameRow.appendChild(nameCell)

let shownRows = new Map() // key -> { row, update }

// Rows that stay are kept, not made again: one of them may have the focus.
const render = () => {
    const all = session.tags ? tagRows(session.relationTags, session.tags) : []
    const rows = editing ? editRows(all, session.tags) : summaryRows(all)
    const before = shownRows
    shownRows = new Map(rows.map(({ key }) => [key, before.get(key) ?? createRow(key)]))

    nameCell.innerText = session.nameOrRef
    const wanted = editing || !session.nameOrRef ? [] : [nameRow]
    for (const row of rows) {
        shownRows.get(row.key).update(row)
        wanted.push(shownRows.get(row.key).row)
    }

    for (const child of [...rowsElement.children]) if (!wanted.includes(child)) child.remove()
    for (const [index, row] of wanted.entries()) if (rowsElement.children[index] !== row) rowsElement.insertBefore(row, rowsElement.children[index] ?? null)

    addRow.classList.toggle("d-none", !editing)
    toggleBtn.querySelector(".label").innerText = editing ? "Done" : "Edit tags"
    toggleBtn.querySelector(".ph").className = `ph ${editing ? "ph-checkmark" : "ph-pencil"}`
}

// --- a new tag ---

// Returns false when what was filled in is not a tag that can be added.
const addTag = () => {
    const key = addKey.value.trim()
    const value = addValue.value.trim()
    if (!session.tags || (!key && !value)) return true

    const problem = newKeyProblem(session.tags, key)
    if (problem) {
        showProblem(problem)
        return false
    }
    if (!setTag(key, value)) return false

    addKey.value = ""
    addValue.value = ""
    return true
}

addBtn.onclick = () => {
    if (addTag()) addKey.focus()
}

addRow.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.target === addBtn) return
    e.preventDefault()
    if (e.target === addKey && !addValue.value.trim()) addValue.focus()
    else if (addTag()) addKey.focus()
})

// What was filled in is not forgotten when the user goes on to something else.
addRow.addEventListener("focusout", (e) => {
    if (!addRow.contains(e.relatedTarget) && document.hasFocus()) addTag()
})

// --- the button ---

toggleBtn.onclick = () => {
    if (editing && !addTag()) return
    editing = !editing
    showProblem(null)
    render()
}

const close = () => {
    editing = false
    addKey.value = ""
    addValue.value = ""
    showProblem(null)
}

session.on("load", ({ merge }) => {
    if (!merge) close()
    render()
})

session.on("edit", ({ changes }) => {
    if (changes.tags?.length > 0) render()
})

session.on("clear", () => {
    close()
    render()
})
