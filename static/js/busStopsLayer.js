// The stops on the map: draws those of the session, and turns clicks on them
// into changes.
import { clearBusStopsPopup, entryExitText, markEntryExit, showContextMenu } from "./busStopsContext.js"
import { entryExitEntry, stopEntry } from "./core/history.js"
import { entryExitInEffect, isStopMember, stopElement } from "./core/stops.js"
import { stopLabel } from "./core/text.js"
import { memberSegmentBoxes, visibleStops } from "./core/visibility.js"
import { setMapHandlers, showStops } from "./mapView.js"
import { session } from "./session.js"

// A spatial index of the surroundings of the route (see visibility.js), for
// showing the stops near it. It follows the ways on the route.
let surroundings = null

const indexSurroundings = () => {
    if (!session.ways) {
        surroundings = null
        return
    }

    surroundings = rbush()
    surroundings.load(memberSegmentBoxes(session.ways))
}

// Shown are the member stops, and the others near a member way.
const draw = () => {
    const isNearRoute = (latLng) =>
        surroundings.search({ minX: latLng[0], minY: latLng[1], maxX: latLng[0], maxY: latLng[1] }).length > 0

    const shown = session.stops && surroundings ? visibleStops(session.stops, isNearRoute) : []

    // the pins show the vehicle of the route: route=bus, trolleybus or tram
    showStops(shown, session.tags?.[session.tags.type])
}

const redrawAll = () => {
    clearBusStopsPopup()
    indexSurroundings()
    draw()
}

session.on("load", redrawAll)
session.on("clear", redrawAll)

session.on("edit", ({ changes }) => {
    if (changes.stops.length > 0 || changes.entryExit?.length > 0) clearBusStopsPopup()
    if (changes.ways.length > 0) indexSurroundings()
    // the tags say which vehicle the pins show
    if (changes.ways.length > 0 || changes.stops.length > 0 || changes.tags?.length > 0) draw()
})

const stopAt = (index) => (session.stops?.[index] ? stopElement(session.stops[index]) : null)

// The choice in effect at a stop on the route, as its popup marks it: read
// from the route's members, which have the roles the engine gave; without a
// route, the user's own choice if there is one.
const entryExitOf = (collection) => entryExitInEffect(collection, session.route?.members) ?? collection.entryExit ?? null

// the stop whose popup offers the choices, while it may be open
let choicesFor = null

// A new route can change the choice in effect: the popup follows it.
session.on("route", () => {
    if (choicesFor === null) return
    const collection = session.stops?.[choicesFor]
    if (collection && isStopMember(collection)) markEntryExit(entryExitOf(collection))
    else {
        clearBusStopsPopup()
        choicesFor = null
    }
})

setMapHandlers({
    stopClick: (index) => {
        const stop = stopAt(index)
        if (!stop) return

        const collection = session.stops[index]
        const member = !stop.member
        session.commit(stopEntry(`${member ? "Add" : "Remove"} ${stopLabel(collection)}`, collection, member))
    },
    stopContextMenu: (index, latLng) => {
        const stop = stopAt(index)
        if (!stop) return

        // a stop on the route offers the choice of entry and exit
        const collection = session.stops[index]
        const entryExit = isStopMember(collection)
            ? {
                  choice: entryExitOf(collection),
                  choose: (choice) => {
                      session.commit(entryExitEntry(`Set ${stopLabel(collection)} to ${entryExitText(choice).toLowerCase()}`, collection, choice))
                  },
              }
            : null
        choicesFor = entryExit ? index : null
        showContextMenu(latLng, stop, entryExit)
    },
})
